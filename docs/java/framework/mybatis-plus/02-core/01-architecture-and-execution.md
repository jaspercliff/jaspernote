# 架构与执行流程

> 示例源码：`dataAccess/mybatis-plus-demo` 的 `com/jasper/mp/MybatisPlusApplication.java`、`config/MybatisPlusConfig.java`、`config/MybatisPlusPropertiesConfig.java`、`demo/ConfigAndMetadataDemo.java`、`entity/MpUser.java`。原生 MyBatis 的执行链见 [MyBatis 系列](../../mybatis/index.md)。

## 1. 启动入口：自动装配与 Mapper 注册

```java
@SpringBootApplication
@MapperScan("com.jasper.mp.mapper")
public class MybatisPlusApplication {

    public static void main(String[] args) {
        SpringApplication.run(MybatisPlusApplication.class, args);
    }
}
```

`@SpringBootApplication` 触发 `mybatis-plus-spring-boot3-starter` 的 `MybatisPlusAutoConfiguration`：`MybatisPlusProperties` 绑定 `mybatis-plus.*`，并装配 `SqlSessionFactory`、全局 `GlobalConfig`、`IdentifierGenerator`、自定义 `MetaObjectHandler` 等 Bean。`@MapperScan` 则由 mybatis-spring 把包内接口注册成 `MapperFactoryBean`，生成 JDK 动态代理；接口单独标 `@Mapper` 时可省略它。

`config` 包提供了三种常见的「定制装配」写法，都会被自动装配识别：

| 配置类 | 作用 | 注入容器的对象 |
|---|---|---|
| `MybatisPlusConfig` | 插件链、PG 序列主键生成器、雪花 ID 参数 | `MybatisPlusInterceptor`、`IKeyGenerator`、`IdentifierGenerator` |
| `MybatisPlusPropertiesConfig` | `MybatisPlusPropertiesCustomizer`，等价于 yml | `MybatisPlusPropertiesCustomizer` |
| `CustomSqlInjector` | 继承 `DefaultSqlInjector` 追加通用方法 | `ISqlInjector` |
| `AutoFillHandler` | 实现 `MetaObjectHandler` | `MetaObjectHandler` |

:::tip 优先级
实体注解（`@TableId` / `@TableField` / `@TableLogic`）> 全局 `DbConfig` > MP 默认值。`MpUser` 用 `@TableId(AUTO)` 覆盖了全局 `ASSIGN_ID`，见 [全局配置](../01-basics/03-global-configuration.md)。
:::

`ConfigAndMetadataDemo.run()` 展示了如何在运行期观察这些装配结果：

```java
TableInfo info = TableInfoHelper.getTableInfo(MpUser.class);
log.info("TableInfo: 表名={}, 主键列={}, 主键属性={}, 主键策略={}, 逻辑删除={}, 自动 resultMap={}, 字段数={}",
        info.getTableName(), info.getKeyColumn(), info.getKeyProperty(), info.getIdType(),
        info.isWithLogicDelete(), info.isAutoInitResultMap(), info.getFieldList().size());
log.info("插件链（顺序即执行顺序）：{}", interceptor.getInterceptors().stream()
        .map(p -> p.getClass().getSimpleName())
        .collect(Collectors.joining(" -> ")));
log.info("已注册 TableInfo 数量：{}", TableInfoHelper.getTableInfos().size());
```

## 2. 元数据到 MappedStatement：启动期生成

MP 不改写 MyBatis 内核，而是补上「通用 SQL 由谁生成」这一环：

```mermaid
flowchart LR
    A["@TableName 实体<br/>MpUser"] -->|"TableInfoHelper 解析注解/字段"| B["TableInfo<br/>表名/主键/字段/逻辑删除"]
    B -->|"DefaultSqlInjector.getMethodList"| C["AbstractMethod 实例列表"]
    C -->|"injectMappedStatement()"| D["MappedStatement<br/>statementId = 接口全名.方法名"]
    D --> E["MyBatis Configuration"]
    F["@MapperScan 注册 BaseMapper"] -->|"接口方法声明"| D
    E --> G["SqlSessionFactory"]
```

| 阶段 | 核心类 | 产物 |
|---|---|---|
| 元数据解析 | `TableInfoHelper` | `TableInfo`（`getFieldList()`、`getKeyColumn()`、`isWithLogicDelete()`） |
| 方法清单 | `DefaultSqlInjector` / `CustomSqlInjector` | `List<AbstractMethod>`（十多个通用方法） |
| SQL 生成 | `AbstractMethod.injectMappedStatement` | `SqlSource` + `MappedStatement` |
| 注册 | MyBatis `Configuration.addMappedStatement` | 与手写 XML/注解同等的 statement |

关键结论：**`BaseMapper` 接口里没有 SQL，SQL 在 Spring 容器启动时生成并注册**。所以接口方法名必须与注入方法的 `methodName` 完全一致；自定义注入器的写法见 [SQL 注入器](04-sql-injector.md)。

:::warning 解析时机
`TableInfo` 缓存在静态表中（`TableInfoHelper.getTableInfos()`），运行期改注解或改全局配置都不会重新生成 SQL，必须重启应用。
:::

## 3. 一次查询的执行链路

下图是 `userMapper.selectById(id)` 的实际经过层次（插件链细节见 [插件体系](03-plugin-system.md)）：

```mermaid
sequenceDiagram
    participant App as 业务代码
    participant Proxy as MapperProxy / MapperMethod
    participant MP as MybatisPlusInterceptor
    participant Inner as InnerInterceptor 链
    participant Exe as MyBatis Executor
    participant SH as StatementHandler / ParameterHandler
    participant DB as JDBC / PostgreSQL
    participant RH as ResultSetHandler

    App->>Proxy: selectById(id)
    Proxy->>Proxy: 按 statementId 找 MappedStatement
    Proxy->>Exe: query(ms, param, rowBounds)
    Exe->>MP: 执行被插件代理的 Executor.query
    MP->>Inner: beforeQuery(executor, ms, param, rowBounds, boundSql)
    Note over Inner: 租户/动态表名/数据权限改写 SQL<br/>逻辑删除条件已在 MappedStatement 里
    Inner-->>MP: 返回（可继续或中断）
    MP->>Exe: invocation.proceed() → CachingExecutor / BaseExecutor
    Exe->>SH: prepare + parameterize
    SH->>DB: 绑定参数并执行 SQL
    DB-->>SH: ResultSet
    SH->>RH: handleResultSets
    RH-->>App: Java 实体（自动 resultMap 处理 TypeHandler）
```

要点：

- `MapperProxy` 仍是 JDK 动态代理，`MapperMethod` 按返回类型决定 `selectOne` / `selectList`；这部分与原生 MyBatis 完全相同。
- MP 的改写入口是 **`Executor` 上的原生插件** `MybatisPlusInterceptor`，它在 `query` 前把 `BoundSql` 交给各 `InnerInterceptor`；分页插件还会在同一入口先查 count 再改 `LIMIT`。
- 逻辑删除不是插件追加的，而是 `AbstractMethod` 在生成 SQL 时就写进了 `WHERE is_deleted = 0`（`@TableLogic` 见 [乐观锁与逻辑删除](../03-advanced/02-optimistic-lock-and-logic-delete.md)）。
- 自定义 TypeHandler 依赖 `@TableName(autoResultMap = true)` 才会生成 resultMap，见 [枚举与类型处理器](../03-advanced/05-enum-and-type-handler.md)。

## 4. 写链路：填充、乐观锁与逻辑删除改写

以 `MpUser`（`@Version version` + `@TableLogic isDeleted` + 四个 `@TableField(fill=...)`）为例：

```mermaid
flowchart TD
    A["insert(entity)"] --> B["MetaObjectHandler.insertFill<br/>createdAt/updatedAt/createBy/updateBy"]
    B --> C["@TableId 策略生成/回填主键<br/>AUTO 由数据库回填"]
    C --> D["INSERT mp_user ..."]
    E["updateById(entity)"] --> F["MetaObjectHandler.updateFill<br/>updatedAt/updateBy"]
    F --> G["OptimisticLockerInnerInterceptor<br/>SET version = version + 1<br/>WHERE id = ? AND version = ?"]
    G --> H["影响行数 0 → 版本冲突"]
    I["deleteById(id)"] --> J["SQL 改写为<br/>UPDATE ... SET is_deleted = 1<br/>WHERE id = ? AND is_deleted = 0"]
```

`OptimisticLockDemo` 用两次读取同一行验证版本冲突：第一次 `updateById(first)` 影响 1 行，基于旧值的 `stale` 再更新影响 0 行；`update(entity, wrapper)` 同样带版本校验。`LogicDeleteDemo` 则确认删除后 `selectById` 为 `null`、数据库 `is_deleted = 1`，而手写 XML 的 `selectIncludingDeleted()` 与注入器的 `selectAllDemo()` 仍能查到该行。

:::warning 手写 SQL 不参与这些改写
注解/XML SQL 不会自动追加 `@Version`、`@TableLogic`、租户条件，也不会触发 `MetaObjectHandler`。需要并发控制就在 SQL 里显式写 `version`，见 [自定义 SQL 与 XML](../04-integration/02-custom-sql-and-xml.md)。
:::

## 5. 与原生 MyBatis 执行链的差异

| 维度 | 原生 MyBatis | MyBatis-Plus（本模块） |
|---|---|---|
| SQL 来源 | XML `<select>` / `@Select` 手写 | 启动期 `AbstractMethod` 根据 `TableInfo` 生成，另有手写 SQL |
| 配置入口 | `mybatis-config.xml`、`SqlSessionFactoryBuilder` | `application.yml` + starter 自动装配 |
| Mapper 注册 | `@MapperScan` / `<mapper>` | 同样是 `@MapperScan`，但接口可只 `extends BaseMapper<T>` |
| 参数与结果 | `#{}`、`resultMap` 手写 | Wrapper 生成 `#{ew.paramNameValuePairs...}`；`autoResultMap` 自动处理 TypeHandler |
| 插件 | `@Intercepts` 拦截四大对象，注册 `Interceptor` | `MybatisPlusInterceptor` 也是原生插件，内部再走 `InnerInterceptor` 链；两者共存 |
| 逻辑删除 | 无，自己写 `WHERE` | `AbstractMethod` 生成 SQL 时追加条件，`DELETE` 改 `UPDATE` |
| 乐观锁 | 无 | `OptimisticLockerInnerInterceptor` 改写 `UPDATE` |
| 一级/二级缓存 | `CachingExecutor` / `localCache` | 完全沿用，无改动 |

:::tip 排错顺序
先确认 `BaseMapper` 被 `@MapperScan` 扫到 → `TableInfoHelper.getTableInfo()` 非空 → `Configuration.getMappedStatement()` 存在 → 再看插件链顺序。常见报错 `Invalid bound statement (not found)` 多为前两步缺失。
:::

## 6. 核心对象关系与关键对象一览

![MP 核心对象关系类图](./assets/mp-core.svg)

| 对象 | 创建时机 | 关注点 |
|---|---|---|
| `MybatisPlusProperties` | 配置绑定 | `mapperLocations`、`globalConfig` |
| `GlobalConfig` / `DbConfig` | 自动装配 | 主键策略、逻辑删除、字段策略、SqlRunner 开关 |
| `TableInfo` | 启动期解析实体 | 表名、主键列、字段列表、逻辑删除标记 |
| `AbstractSqlInjector` | 作为 Bean 替换默认实现 | 决定注入哪些 `AbstractMethod` |
| `MappedStatement` | `injectMappedStatement()` | 与接口方法一一对应 |
| `MybatisPlusInterceptor` | 作为 Bean 注册 | 持有 `List<InnerInterceptor>`，运行期改写 SQL |

分层的实际落点（Controller → Service → Repository → Mapper）见 [Service 与 Repository 分层](../05-layering-and-source/01-service-and-repository.md)；源码阅读路线见 [源码导读](../05-layering-and-source/02-source-guide.md)。

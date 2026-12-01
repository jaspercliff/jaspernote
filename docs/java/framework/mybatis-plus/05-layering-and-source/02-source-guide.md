# 源码导读

> 源码：`dataAccess/mybatis-plus-demo`（MyBatis-Plus **3.5.17** + MyBatis 3.5.19）：`demo/ConfigAndMetadataDemo.java`、`demo/AdvancedTopicDemo.java`、`config/MybatisPlusConfig.java`、`config/MybatisPlusPropertiesConfig.java`、`config/CustomSqlInjector.java`、`config/SelectAllMethod.java`。断点只给**类名#方法名**，不列行号——按 IDE 全局搜索定位即可，行号随小版本变化。

阅读目标：把「谁在什么时候生成了什么」和「一次调用经过了哪些类」两条链分开看。启动期生成 SQL，运行期只执行已生成的 SQL。

## 1. 两条链的总体地图

```mermaid
flowchart LR
    subgraph BOOT["启动期（生成 SQL）"]
        A["MybatisPlusAutoConfiguration"] --> B["MybatisPlusProperties / GlobalConfig"]
        B --> C["TableInfoHelper / TableInfo"]
        C --> D["DefaultSqlInjector / AbstractMethod"]
        D --> E["MappedStatement → Configuration"]
        E --> F["SqlSessionFactory"]
    end
    subgraph RUN["运行期（执行 SQL）"]
        G["Controller / Service / Repository"] --> H["MapperProxy / MapperMethod"]
        H --> I["MybatisPlusInterceptor / InnerInterceptor"]
        I --> J["MyBatis Executor / StatementHandler"]
        J --> K[("PostgreSQL")]
    end
    F -. "提供 SqlSession" .-> H
```

| 阶段 | 核心类 | 本模块可见入口 | 产物 |
|---|---|---|---|
| 自动装配 | `MybatisPlusAutoConfiguration` | `@MapperScan` + starter | `SqlSessionFactory` / `SqlSessionTemplate` |
| 配置绑定 | `MybatisPlusProperties` / `GlobalConfig` | `MybatisPlusPropertiesConfig` | 主键策略、逻辑删除、字段策略 |
| 元数据 | `TableInfoHelper` / `TableInfo` | `ConfigAndMetadataDemo` | 表名 / 主键 / 字段列表 |
| SQL 注入 | `DefaultSqlInjector` / `AbstractMethod` | `CustomSqlInjector` / `SelectAllMethod` | 通用方法的 `MappedStatement` |
| 插件改写 | `MybatisPlusInterceptor` / `InnerInterceptor` | `MybatisPlusConfig` | 改写后的 `BoundSql` |
| 执行 | `MapperProxy` / `MapperMethod` → `Executor` | `MpUserMapper` 调用 | JDBC 结果 |

## 2. 启动链断点（按类名#方法名搜索）

| 顺序 | 断点位置 | 观察什么 |
|---|---|---|
| 1 | `MybatisPlusAutoConfiguration#sqlSessionFactory` | starter 创建工厂时传入的 `MybatisPlusConfiguration`；`@MapperScan` 的 `MapperFactoryBean` 已注册 |
| 2 | `MybatisPlusPropertiesCustomizer#customize` | 本模块 `MybatisPlusPropertiesConfig` 覆盖 `banner` / `enableSqlRunner` / `DbConfig`；yml 与 Customizer 合流结果 |
| 3 | `TableInfoHelper#initTableInfo` | 每个实体被解析的时机；此时 `@TableName` / `@TableId` / `@TableLogic` 落成 `TableInfo` |
| 4 | `DefaultSqlInjector#getMethodList` | 父类返回的通用方法清单；本模块 `CustomSqlInjector` 在此追加 `InsertBatchSomeColumn` 与 `SelectAllMethod` |
| 5 | `AbstractMethod#injectMappedStatement` | SQL 文本拼装与 `addSelectMappedStatementForTable`；本模块 `SelectAllMethod` 覆盖了它 |
| 6 | `MybatisPlusInterceptor#intercept` | 运行期入口（非启动期）：在此观察 `InnerInterceptor` 链与改写前后的 `BoundSql` |

:::tip 条件断点
在 `DefaultSqlInjector#getMethodList` 上设置条件 `mapperClass == com.jasper.mp.mapper.MpUserMapper.class`，避免被十几个 Mapper 反复命中；在 `AbstractMethod#injectMappedStatement` 上按方法名为 `selectList` 过滤，可定位单条通用 SQL 的生成。
:::

## 3. TableInfo 元数据：不进源码也能看

`ConfigAndMetadataDemo.run()` 是运行期查看元数据的现成入口：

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

| 字段 | 取值来源 | 影响 |
|---|---|---|
| `tableName` / `keyColumn` | `@TableName` / `@TableId` > `DbConfig` | 决定通用 SQL 的表名与主键列 |
| `fieldList` | 实体字段扫描 + `@TableField` | 决定 INSERT / UPDATE / WHERE 参与列 |
| `isWithLogicDelete` | `@TableLogic` / `logic-delete-field` | 决定 `AbstractMethod` 是否追加 `is_deleted = 0` |
| `isAutoInitResultMap` | `@TableName(autoResultMap = true)` | 为 `true` 才生成 resultMap，自定义 `TypeHandler` 才能生效 |

:::warning 解析只做一次
`TableInfo` 缓存在 `TableInfoHelper` 的静态表中；运行期修改配置或注解不会重新生成 SQL，必须重启。实体注解优先级高于全局 `DbConfig`，见 [全局配置](../01-basics/03-global-configuration.md)。
:::

## 4. 运行链断点：从代理到 Executor

```mermaid
sequenceDiagram
    participant App as Repository 调用
    participant PX as MapperProxy / MapperMethod
    participant MP as MybatisPlusInterceptor
    participant IN as InnerInterceptor 链
    participant EX as MyBatis Executor
    participant DB as JDBC / PostgreSQL
    App->>PX: lambdaUpdate().setDecrBy(...).update()
    PX->>PX: 按 statementId 定位 MappedStatement
    PX->>EX: update(ms, param)
    EX->>MP: 被插件代理的 Executor.update
    MP->>IN: beforeUpdate(...)
    IN-->>MP: 返回改写后的 SQL
    MP->>EX: invocation.proceed()
    EX->>DB: PreparedStatement 执行
```

| 断点 | 关注点 |
|---|---|
| `MapperProxy#invoke` | 接口方法 → `MapperMethod`；确认 statementId 是 `接口全名.方法名` |
| `MapperMethod#execute` | 按返回类型分派 `selectOne` / `selectList` / `update` |
| `MybatisPlusInterceptor#intercept` | `BoundSql` 改写前后的 SQL 文本 |
| `InnerInterceptor#beforeQuery` / `#beforeUpdate` | 各插件依次改写的时机与顺序 |
| `CachingExecutor#query` / `BaseExecutor#query` | 一级缓存命中、事务内会话复用 |

:::tip 逻辑删除不在插件链
`WHERE is_deleted = 0` 是 `AbstractMethod` 生成 SQL 时写进去的，不经过 `InnerInterceptor`；手写注解 / XML SQL 因此绕过它。细节见 [乐观锁与逻辑删除](../03-advanced/02-optimistic-lock-and-logic-delete.md)。
:::

## 5. JSqlParser 与解析缓存：本模块的实际状态

事实必须说清：`demo/AdvancedTopicDemo.java` 只在 `run()` 里以文字索引提到「3.5.9+ SQL 解析插件独立成 `mybatis-plus-jsqlparser` 模块，可设置 `JsqlParserGlobal.setJsqlParseCache(Caffeine 缓存)` 复用解析结果」。全模块**没有 import、没有调用 `JsqlParserGlobal`，也没有配置任何解析缓存**——分页 / 租户 / 动态表名 / 数据权限插件内部正常解析 SQL，但解析缓存入口只是被提及、未被使用。

:::warning 不要把索引当成已启用能力
排查解析性能问题时，先确认依赖 `mybatis-plus-jsqlparser` 与 `JsqlParserGlobal` 的实际配置；本模块的说明文字不构成「已开启缓存」的证据。插件清单与顺序见 [插件体系](../02-core/03-plugin-system.md)。
:::

本模块 `MybatisPlusConfig` 的插件顺序（顺序即执行顺序）为：`TenantLineInnerInterceptor` → `DynamicTableNameJsqlParserInnerInterceptor` → `DataPermissionInterceptor` → `OptimisticLockerInnerInterceptor` → `BlockAttackInnerInterceptor` → `PaginationInnerInterceptor`（`DbType.POSTGRE_SQL`、`maxLimit = 500L`、`overflow = true`、`optimizeJoin = true`，放最后）。

## 6. 阅读路线建议

1. 先跑 `ConfigAndMetadataDemo`，对照 `TableInfo` 字段找到实体注解与全局配置的落点。
2. 读 `TableInfoHelper#initTableInfo` → `TableInfo`，理解「元数据先于 SQL 存在」。
3. 读 `CustomSqlInjector#getMethodList` 与 `SelectAllMethod#injectMappedStatement`，亲手跟一条 SQL 从拼接到注册，见 [SQL 注入器](../02-core/04-sql-injector.md)。
4. 读 `MybatisPlusInterceptor` + `MybatisPlusConfig` 的插件顺序，再看分页 / 租户改写，见 [架构与执行流程](../02-core/01-architecture-and-execution.md)。
5. 最后回到原生 MyBatis 的 `MapperProxy` → `Executor` → `StatementHandler`，MP 没有改这一层，见 [MyBatis 系列](../../mybatis/index.md)。

## 7. 现象 → 源码入口排查表

| 现象 | 首选源码入口 | 检查点 |
|---|---|---|
| Wrapper 条件丢失 | `AbstractMethod#injectMappedStatement` → `Wrapper#getSqlSegment` | `${ew.customSqlSegment}` 是否写在注解 / XML SQL 中；`apply/last/inSql` 是否拼错；Lambda 是否缺 `-parameters` |
| 分页不生效 | `PaginationInnerInterceptor#beforeQuery` | `Page` 是否为首参、插件是否注册且排最后、`maxLimit` 与方言 `DbType.POSTGRE_SQL` |
| 逻辑删除被绕过 | `TableInfoHelper#initTableInfo` → `AbstractMethod` | `isWithLogicDelete` 是否为 `true`；SQL 是否手写（手写不追加条件） |
| TypeHandler 未生效 | `TableInfo` 的 `isAutoInitResultMap` | 是否 `@TableName(autoResultMap = true)`、`@TableField(typeHandler=...)`；泛型处理器是否被全局扫描误注册为 `Object` |
| 插件顺序错误 | `MybatisPlusInterceptor#intercept` + `MybatisPlusConfig` | 改写类插件先于分页；`getInterceptors()` 打印顺序是否与 `addInnerInterceptor` 一致 |

:::tip 排错顺序
`TableInfoHelper.getTableInfo(Xxx.class)` 非空 → `Configuration#getMappedStatement` 存在 → 插件链顺序正确 → 再看 SQL 与参数。`Invalid bound statement (not found)` 基本都在前两步。分层职责见 [Service 与 Repository 分层](01-service-and-repository.md)。
:::

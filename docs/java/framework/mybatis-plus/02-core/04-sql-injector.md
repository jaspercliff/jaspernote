# SQL 注入器

> 示例源码：`dataAccess/mybatis-plus-demo` 的 `config/CustomSqlInjector.java`、`config/SelectAllMethod.java`、`mapper/MpUserMapper.java`、`demo/CustomSqlDemo.java`、`demo/LogicDeleteDemo.java`、`demo/AutoFillDemo.java`。

## 1. 扩展点与注入时机

`BaseMapper` 的方法在源码里没有 SQL；`AbstractSqlInjector` 在 Spring 启动阶段读 `TableInfo`，为每个 Mapper 生成并注册 `MappedStatement`。业务调用时只是按 statementId 取现成 SQL，不再做生成。

```mermaid
sequenceDiagram
    participant Boot as Spring 容器启动
    participant Auto as MybatisPlusAutoConfiguration
    participant Inj as CustomSqlInjector (Bean)
    participant TI as TableInfoHelper
    participant AM as AbstractMethod 列表
    participant Cfg as MyBatis Configuration
    participant App as 业务调用

    Boot->>Auto: 装配 ISqlInjector
    Auto->>Inj: 发现自定义 Bean，替换 DefaultSqlInjector
    Inj->>Auto: inject() 触发注入流程
    loop 每个 Mapper / 实体
        Auto->>TI: getTableInfo(实体类)
        TI-->>Inj: TableInfo（表名/主键/字段）
        Inj->>Inj: getMethodList() 返回通用 + 自定义方法
        Inj->>AM: injectMappedStatement(mapperClass, modelClass, tableInfo)
        AM->>Cfg: addMappedStatement(ms) 注册 statementId
    end
    App->>Cfg: userMapper.selectAllDemo() / insertBatchSomeColumn(list)
    Cfg-->>App: 执行已注册的 SQL
```

| 阶段 | 类 | 说明 |
|---|---|---|
| 发现扩展 | `ISqlInjector` / `AbstractSqlInjector` | 容器内自定义 Bean 即替换默认实现 |
| 提供方法清单 | `DefaultSqlInjector.getMethodList` | `super.getMethodList(...)` 返回十多个通用方法 |
| 生成 SQL | `AbstractMethod.injectMappedStatement` | 用 `SqlSource` 承载动态 SQL |
| 注册 | `Configuration.addMappedStatement` | statementId = `接口全名.方法名` |

:::warning 时机固定
注入只发生在启动期。`TableInfo`、字段策略、注入方法列表在运行期修改都不会生效；接口里声明了方法却没有对应 statement，调用时报 `Invalid bound statement (not found)`。
:::

## 2. 自定义注入器：CustomSqlInjector

`config/CustomSqlInjector.java` 原文：

```java
@Component
public class CustomSqlInjector extends DefaultSqlInjector {

    @Override
    public List<AbstractMethod> getMethodList(Configuration configuration, Class<?> mapperClass, TableInfo tableInfo) {
        List<AbstractMethod> methods = super.getMethodList(configuration, mapperClass, tableInfo);
        methods.add(new InsertBatchSomeColumn(field ->
                !field.isLogicDelete()
                        && field.getFieldFill() == FieldFill.DEFAULT
                        && !"password".equals(field.getProperty())
                        // @Version 字段同样交给数据库默认值（0），避免批量插入时写入 null 违反 NOT NULL
                        && !"version".equals(field.getProperty())));
        methods.add(new SelectAllMethod());
        return methods;
    }
}
```

要点：

- `@Component` 注册为 Bean 即完成替换，不需要额外配置；先调 `super.getMethodList(...)` 保留内置通用方法。
- `InsertBatchSomeColumn` 是扩展包提供的 `AbstractMethod` 实现，生成**一条 INSERT 多 VALUES** 的真批量 SQL，而不是循环单条 `insert`。
- 字段过滤由 `TableFieldInfo` 谓词决定：哪些字段进入批量 INSERT 的列清单。
- 接口只声明方法，`MpUserMapper` 中对应两行没有任何 SQL 注解：

```java
List<MpUser> selectAllDemo();
int insertBatchSomeColumn(@Param("list") List<MpUser> list);
```

## 3. 自定义 AbstractMethod：SelectAllMethod

`config/SelectAllMethod.java` 原文：

```java
public class SelectAllMethod extends AbstractMethod {

    public SelectAllMethod() {
        super("selectAllDemo");
    }

    @Override
    public MappedStatement injectMappedStatement(Class<?> mapperClass, Class<?> modelClass, TableInfo tableInfo) {
        // 带一个恒真 WHERE，既演示自定义 SQL，也不会被防全表插件误判为危险查询
        String sql = "SELECT " + tableInfo.getAllSqlSelect()
                + " FROM " + tableInfo.getTableName()
                + " WHERE " + tableInfo.getKeyColumn() + " > 0";
        SqlSource sqlSource = createSqlSource(configuration, sql, modelClass);
        return addSelectMappedStatementForTable(mapperClass, methodName, sqlSource, tableInfo);
    }
}
```

| 步骤 | 作用 |
|---|---|
| `super("selectAllDemo")` | 方法名必须与 Mapper 接口声明完全一致 |
| `tableInfo.getAllSqlSelect()` | 按字段策略生成查询列（含 TypeHandler 映射信息） |
| `createSqlSource(...)` | 生成 MyBatis `SqlSource`，后续与手写 SQL 无差别 |
| `addSelectMappedStatementForTable(...)` | 注册带 resultMap 的 select statement |

:::tip 为什么带 `WHERE id > 0`
恒真条件只为演示；同时避免被 `BlockAttackInnerInterceptor` 判为危险的全表操作。真实项目不要注入无条件的全表查询方法。插件见 [插件体系](03-plugin-system.md)。
:::

## 4. 批量插入为什么排除 version 与自动填充字段

`CustomSqlInjector` 的过滤条件逐项含义：

| 过滤条件 | 被排除的字段（以 `MpUser` 为例） | 原因 |
|---|---|---|
| `!field.isLogicDelete()` | `isDeleted` | 交给 DB 默认值 `0`，表示未删除 |
| `field.getFieldFill() == FieldFill.DEFAULT` | `createdAt`、`updatedAt`、`createBy`、`updateBy` | 批量 INSERT **不触发** `MetaObjectHandler` |
| `!"password".equals(...)` | `password` | `insertStrategy = NEVER`，不入库 |
| `!"version".equals(...)` | `version` | 批量 INSERT **不做乐观锁初始化** |

:::warning NOT NULL 冲突的根因
`AutoFillHandler.insertFill()` 只在单条 `insert()` 链路里由 `MetaObjectHandler` 调用；批量插入走的是注入器生成的静态 SQL，既没有填充回调，也没有 `@Version` 初始值处理。如果把 `null` 显式写进 `created_at` / `updated_at` / `version`，会撞上 schema 的 `NOT NULL DEFAULT 0 / now()` 约束。排除这些列后由数据库填默认值即可。自动填充机制见 [自动填充与字段策略](../03-advanced/03-auto-fill-and-field-strategy.md)。
:::

`CustomSqlDemo` 的真实调用与观察点：

```java
log.info("注入器自定义方法 selectAllDemo 行数 = {}", userMapper.selectAllDemo().size());
List<MpUser> batch = List.of(
        DemoEntity.user("demo_batch_1", 50),
        DemoEntity.user("demo_batch_2", 51),
        DemoEntity.user("demo_batch_3", 52));
log.info("InsertBatchSomeColumn 影响行数 = {}（一条 INSERT 三个 VALUES）",
        userMapper.insertBatchSomeColumn(batch));
```

本模块不使用 MP `IService`，批量场景直接用注入器方法，分层见 [Service 与 Repository 分层](../05-layering-and-source/01-service-and-repository.md)。

## 5. 注入方法与手写 SQL 的差异

注入器生成的 SQL 属于「MP 通用方法」，与注解/XML 手写 SQL 的处理链不同：

| 能力 | 注入器生成的通用方法 | 手写 `@Select`/XML SQL |
|---|---|---|
| 逻辑删除 `is_deleted = 0` | 生成时自动追加（`@TableLogic`） | **不自动追加** |
| 乐观锁 `version` 校验 | `updateById` 经插件改写 | **不自动追加**，需显式写条件 |
| 自动填充 | 单条 insert/update 触发 `MetaObjectHandler` | **不触发** |
| 多租户 / 数据权限 | 经 `InnerInterceptor` 改写 | 同样会被改写（除非 `@InterceptorIgnore`） |
| 自定义方法 `selectAllDemo` | 静态 SQL，**不带逻辑删除条件** | 同左 |

`LogicDeleteDemo` 用同一条逻辑删除记录对比三种读法：`selectById` 返回 `null`，而 XML 的 `selectIncludingDeleted()` 与注入器的 `selectAllDemo()` 都仍能查到；`selectIncludingDeleted` 方法本身在 XML 里手写。详见 [乐观锁与逻辑删除](../03-advanced/02-optimistic-lock-and-logic-delete.md)、[自定义 SQL 与 XML](../04-integration/02-custom-sql-and-xml.md)。

:::warning 别混用预期
给注入器加自定义方法时，要自己决定是否需要 `@TableLogic` / `@Version` / 字段策略。`SelectAllMethod` 明确保留了「查到已删除数据」的行为，这是有意为之的演示，不是 bug。
:::

## 6. 其他内置注入方法索引

均在 `com.baomidou.mybatisplus.extension.injector.methods` 包，本模块**未使用**，仅作索引：

| 方法类 | 用途 | 何时考虑 |
|---|---|---|
| `InsertBatchSomeColumn` | 真批量插入，可选字段过滤 | 本模块已注入并使用 |
| `Upsert` | `INSERT ... ON CONFLICT DO UPDATE` | PG/MySQL 的幂等写入 |
| `LogicDeleteByIdWithFill` | 逻辑删除时带字段填充 | `deleteById(id, true)` 之外的填充场景 |
| `AlwaysUpdateSomeColumnById` | 强制更新指定列（含 null） | 需要覆盖 `FieldStrategy.NOT_NULL` 时 |

## 7. 排错速查

| 现象 | 排查点 |
|---|---|
| `Invalid bound statement` | 接口方法名与 `super("...")` 是否一致；注入器 Bean 是否被覆盖 |
| 批量插入报 `NOT NULL` | 字段过滤是否漏排除填充列 / version / 逻辑删除列 |
| 批量插入后时间为 null | 批量不触发 `MetaObjectHandler`，检查是否改回显式写入 |
| 注入方法查到已删除数据 | 自定义静态 SQL 未追加 `@TableLogic` 条件 |
| 通用方法突然消失 | 自定义 `getMethodList` 忘记调 `super` |

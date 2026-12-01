# 多租户、动态表名与数据权限

三个插件都在 SQL 执行前改写语句：租户加 `tenant_id` 条件、动态表名替换物理表名、数据权限加部门过滤。它们共用一条原则——**改写类插件必须排在分页等消费类插件之前**。示例取自 java-lab 的 `dataAccess/mybatis-plus-demo`。

> 源码：`config/MybatisPlusConfig.java`、`plugin/DemoTenantLineHandler.java`、`plugin/DemoTenantContext.java`、`plugin/DemoTableNameHandler.java`、`plugin/DemoDataPermissionHandler.java`、`demo/PluginDemo.java`、`mapper/MpTenantOrderMapper.java`、`mapper/MpDeptDataMapper.java`、`entity/*.java`、`db/migration/V1__create_mp_schema.sql`。

## 1. 插件链与顺序

```java
// config/MybatisPlusConfig.java
interceptor.addInnerInterceptor(new TenantLineInnerInterceptor(new DemoTenantLineHandler()));
interceptor.addInnerInterceptor(new DynamicTableNameJsqlParserInnerInterceptor(new DemoTableNameHandler()));
interceptor.addInnerInterceptor(new DataPermissionInterceptor(new DemoDataPermissionHandler()));
interceptor.addInnerInterceptor(new OptimisticLockerInnerInterceptor());
interceptor.addInnerInterceptor(new BlockAttackInnerInterceptor());
interceptor.addInnerInterceptor(pagination);   // 分页放最后
```

| 顺序 | 插件 | 角色 |
|---|---|---|
| 1 | `TenantLineInnerInterceptor` | 改写：追加 tenant_id |
| 2 | `DynamicTableNameJsqlParserInnerInterceptor` | 改写：替换表名 |
| 3 | `DataPermissionInterceptor` | 改写：追加权限条件 |
| 4 | `OptimisticLockerInnerInterceptor` | 更新处理 |
| 5 | `BlockAttackInnerInterceptor` | 防护：拦截无 WHERE 更新/删除 |
| 6 | `PaginationInnerInterceptor` | 消费：追加 LIMIT + count |

:::warning
1~3 是**改写类**，必须先跑；6 是**消费类**，后跑。若分页在前，count 和 limit 会作用在改写前的 SQL 上，出现「分页后再加租户条件」导致结果错位。完整讨论见 [插件体系](../02-core/03-plugin-system.md)。
:::

## 2. 多租户：TenantLineInnerInterceptor

### 2.1 Handler 原文

```java
// plugin/DemoTenantLineHandler.java
public class DemoTenantLineHandler implements TenantLineHandler {

    @Override
    public Expression getTenantId() {
        return new LongValue(DemoTenantContext.get());
    }

    @Override
    public String getTenantIdColumn() {
        return "tenant_id";
    }

    @Override
    public boolean ignoreTable(String tableName) {
        return !"mp_tenant_order".equalsIgnoreCase(tableName);
    }
}
```

三个方法分别回答：租户值是什么、列名是什么、哪些表**不需要**过滤。这里用精确表名控制作用范围，只处理 `mp_tenant_order`：

`MpTenantOrder` 用 `@TableName("mp_tenant_order")`，其中 `tenantId` 字段插入时不设置，由插件自动补齐。

:::tip
生产环境通常用白名单：`ignoreTable` 对系统表（如 `sys_` 前缀）返回 true，对业务表返回 false。本例反过来用「只对一张表生效」是为了不污染其它演示表，思路一致。
:::

### 2.2 上下文与 INSERT 补值

`DemoTenantContext` 用 `ThreadLocal<Long> CURRENT = ThreadLocal.withInitial(() -> 1L)` 保存租户值，提供 `get/set/clear` 三个方法。

`PluginDemo` 验证了三件事：

| 操作 | 结果 |
|---|---|
| `insert` 时不 set tenantId | 插件自动写入当前租户值（默认 1） |
| `selectList(null)` | 自动带 `tenant_id = 1`，只看当前租户 |
| `DemoTenantContext.set(2L)` 后再查 | 看到租户 2 的数据，租户 1 的不可见 |

INSERT 的自动补值是 `TenantLineInnerInterceptor` 在 SQL 解析后往列名和 VALUES 里插入了 `tenant_id` 列，与 `MetaObjectHandler` 无关。

### 2.3 方法级绕过

```java
// mapper/MpTenantOrderMapper.java
@InterceptorIgnore(tenantLine = "true")
@Select("SELECT id, tenant_id, subject, amount FROM mp_tenant_order ORDER BY id")
List<MpTenantOrder> selectAllIgnoreTenant();
```

`@InterceptorIgnore(tenantLine = "true")` 让这个方法跳过租户过滤，`PluginDemo` 用它对比「过滤前/后」的行数。

## 3. 动态表名：DynamicTableNameJsqlParserInnerInterceptor

```java
// plugin/DemoTableNameHandler.java
@Override
public String dynamicTableName(String sql, String tableName) {
    if ("mp_shard_log".equalsIgnoreCase(tableName)) {
        return "mp_shard_log_2026";
    }
    return tableName;
}
```

实体映射到**逻辑表** `mp_shard_log`，插件在执行前把 SQL 里的表名替换为**物理表** `mp_shard_log_2026`。V1 同时建了 `mp_shard_log`（逻辑表）与 `mp_shard_log_2026`（物理表）两张表便于对比。

`PluginDemo` 用 `JdbcTemplate` 直查两张表的行数，再通过 Mapper 查询验证 SQL 已被改写。生产常见做法是拼接 ThreadLocal 中的年月，例如 `mp_order_202611`，实现按月分表。

:::warning
动态表名只改 SQL 里的表名，不改实体元数据。`@TableName` 上的值保持逻辑名，不要写成物理名，否则插件无法匹配。
:::

## 4. 数据权限：DataPermissionInterceptor

```java
// plugin/DemoDataPermissionHandler.java
@Override
public Expression getSqlSegment(Expression where, String mappedStatementId) {
    if (!mappedStatementId.contains("MpDeptDataMapper")) {
        return where;
    }
    try {
        Expression permission = CCJSqlParserUtil.parseCondExpression("dept_id IN (10, 20)");
        return where == null ? permission : new AndExpression(where, permission);
    } catch (Exception e) {
        throw new IllegalStateException("构造数据权限表达式失败", e);
    }
}
```

要点：

1. **按 mappedStatementId 限定范围**：只对 `MpDeptDataMapper` 的方法追加条件，其它 Mapper 不受影响。
2. **JSqlParser 构造表达式**：`parseCondExpression` 把字符串解析成 `Expression`，再用 `AndExpression` 与原 WHERE 合并；原 WHERE 为 null 时直接用权限表达式。
3. **实体无需感知**：`MpDeptData` 里没有权限字段标注，条件由插件统一加。

`MpDeptDataMapper.selectAllIgnoreDataPermission()` 上标注 `@InterceptorIgnore(dataPermission = "true")`，对应注解 SQL `SELECT id, dept_id, title FROM mp_dept_data ORDER BY id`。

:::warning
`parseCondExpression("dept_id IN (10, 20)")` 里的 `10, 20` 是演示写死的部门 id。生产代码应从登录态拼出真实部门集合，并**用参数化占位**而不是字符串拼接，避免 SQL 注入。
:::

## 5. 改写流程图

```mermaid
flowchart TB
    Q["业务调用 Mapper"] --> T["TenantLineInnerInterceptor<br/>追加 tenant_id"]
    T --> D["DynamicTableNameInnerInterceptor<br/>替换物理表名"]
    D --> P["DataPermissionInterceptor<br/>追加 dept_id 条件"]
    P --> O["OptimisticLocker / BlockAttack"]
    O --> G["PaginationInnerInterceptor<br/>LIMIT + COUNT"]
    G --> DB[(PostgreSQL)]
    I["@InterceptorIgnore<br/>方法级跳过"] -.->|"tenantLine / dataPermission"| T
    I -.-> P
```

## 6. 生产风险提示

| 风险 | 后果 | 对策 |
|---|---|---|
| 新表未纳入 `ignoreTable` 白名单 | 被误加 `tenant_id`，SQL 报列不存在 | 上线前检查所有表的过滤/忽略策略 |
| 遗漏租户过滤的手写 SQL | 跨租户数据泄露 | 手写 SQL 显式带租户条件，或用 `@InterceptorIgnore` 标注例外 |
| `ThreadLocal` 未清理 | 线程池复用导致串租户 | 在 `finally` 里调用 `DemoTenantContext.clear()`，如 `PluginDemo` 所示 |
| 权限 id 字符串拼接 | SQL 注入 | 用参数化占位，只拼可信的结构片段 |

`BlockAttackInnerInterceptor` 拦截无 WHERE 的 UPDATE/DELETE，是这套改写链的最后一道防线；它与原生 MyBatis Interceptor 的共存方式见 [插件体系](../02-core/03-plugin-system.md)。物理删除的绕过写法见 [乐观锁与逻辑删除](02-optimistic-lock-and-logic-delete.md)。

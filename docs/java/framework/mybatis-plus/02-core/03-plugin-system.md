# 插件体系

> 示例源码：`dataAccess/mybatis-plus-demo` 的 `config/MybatisPlusConfig.java`、`plugin/*.java`、`mapper/MpTenantOrderMapper.java`、`mapper/MpDeptDataMapper.java`、`demo/PluginDemo.java`、`build.gradle.kts`。原生插件机制见 [MyBatis 系列](../../mybatis/index.md)。

## 1. 两套插件机制

![插件链类图](./assets/interceptor-chain.svg)

`MybatisPlusInterceptor` 本身就是一个 MyBatis 原生 `Interceptor`（拦截 `Executor.query/update`），内部再按注册顺序执行 `List<InnerInterceptor>`。两者不是替代关系，而是嵌套关系。

| 层 | 接口 / 实现 | 作用 |
|---|---|---|
| 原生层 | `Interceptor` + `@Intercepts/@Signature` | 拦截四大对象；本模块 `SqlCostInterceptor` 统计所有 SQL 次数与耗时 |
| MP 层 | `MybatisPlusInterceptor` | 原生插件入口，委派给 `InnerInterceptor` 链 |
| 改写类 Inner | `TenantLineInnerInterceptor` / `DynamicTableNameJsqlParserInnerInterceptor` / `DataPermissionInterceptor` | 追加租户条件、逻辑表名→物理表名、部门/角色权限 |
| 防护/分页 Inner | `OptimisticLockerInnerInterceptor` / `BlockAttackInnerInterceptor` / `PaginationInnerInterceptor` | `@Version` 自增、拦截无 WHERE 全表 UPDATE/DELETE、count + 物理分页 |

## 2. 插件链配置原文

`config/MybatisPlusConfig.java` 的 `@Bean`（顺序即执行顺序）：

```java
@Bean
public MybatisPlusInterceptor mybatisPlusInterceptor() {
    MybatisPlusInterceptor interceptor = new MybatisPlusInterceptor();

    // 1. 多租户：只对 mp_tenant_order 追加 tenant_id 条件
    interceptor.addInnerInterceptor(new TenantLineInnerInterceptor(new DemoTenantLineHandler()));

    // 2. 动态表名：把逻辑表 mp_shard_log 改写成物理表 mp_shard_log_2026
    interceptor.addInnerInterceptor(new DynamicTableNameJsqlParserInnerInterceptor(new DemoTableNameHandler()));

    // 3. 数据权限：只对 MpDeptDataMapper 追加 dept_id 过滤
    interceptor.addInnerInterceptor(new DataPermissionInterceptor(new DemoDataPermissionHandler()));

    // 4. 乐观锁：updateById / update(entity, wrapper) 时校验并自增 version
    interceptor.addInnerInterceptor(new OptimisticLockerInnerInterceptor());

    // 5. 防全表更新与删除
    interceptor.addInnerInterceptor(new BlockAttackInnerInterceptor());

    // 6. 分页插件放最后：指定方言为 PostgreSQL；maxLimit 限制单页最大条数，overflow 超页回到首页
    PaginationInnerInterceptor pagination = new PaginationInnerInterceptor(DbType.POSTGRE_SQL);
    pagination.setMaxLimit(500L);
    pagination.setOverflow(true);
    pagination.setOptimizeJoin(true);
    interceptor.addInnerInterceptor(pagination);

    return interceptor;
}
```

同一配置类还注册两个主键相关 Bean：`IKeyGenerator postgreKeyGenerator()` 返回 `new PostgreKeyGenerator()`（`@KeySequence` 依赖它），`IdentifierGenerator identifierGenerator()` 返回 `new DefaultIdentifierGenerator(1L, 1L)`（自定义雪花 workerId/dataCenterId），详见 [主键策略](../03-advanced/01-id-strategy.md)。

## 3. 顺序原则：为什么分页放最后

```mermaid
flowchart LR
    A["SQL 进入插件链"] --> B["SQL 改写类<br/>租户 → 动态表名 → 数据权限"]
    B --> C["乐观锁 / 防全表更新删除"]
    C --> D["分页：count + LIMIT"]
    D --> E["Executor 执行最终 SQL"]
```

:::warning 顺序放错的两个后果
1. **总数错误**：分页插件先执行 `count(*)`，后续租户/权限条件才追加，总数会包含其他租户的数据。
2. **改写失效**：先拼好 `LIMIT` 再改表名/追加 WHERE，SQL 解析树可能已固定，`count` 与 `limit` 作用在改写前的 SQL 上。

因此顺序固定为：**SQL 改写类 → 乐观锁/防护 → 分页最后**。
:::

| 配置项 | 取值 | 效果 |
|---|---|---|
| `DbType.POSTGRE_SQL` | 方言 | 生成 `LIMIT ? OFFSET ?`，见 [分页](../03-advanced/04-pagination.md) |
| `maxLimit` | `500L` | 单页最大条数，防止一次拉全表 |
| `overflow` | `true` | 超页回到首页，而不是返回空列表 |
| `optimizeJoin` | `true` | count 时优化 join 语句 |

运行期可用 `interceptor.getInterceptors().stream().map(p -> p.getClass().getSimpleName()).toList()` 检查实际顺序（`ConfigAndMetadataDemo` / `PluginDemo` 都打印了它）。

## 4. `@InterceptorIgnore` 方法级绕过

改写类插件是全局的，个别方法要「看全量数据」时在 Mapper 方法上加注解：

```java
public interface MpTenantOrderMapper extends BaseMapper<MpTenantOrder> {

    @InterceptorIgnore(tenantLine = "true")
    @Select("SELECT id, tenant_id, subject, amount FROM mp_tenant_order ORDER BY id")
    List<MpTenantOrder> selectAllIgnoreTenant();
}
```

```java
public interface MpDeptDataMapper extends BaseMapper<MpDeptData> {

    @InterceptorIgnore(dataPermission = "true")
    @Select("SELECT id, dept_id, title FROM mp_dept_data ORDER BY id")
    List<MpDeptData> selectAllIgnoreDataPermission();
}
```

`PluginDemo` 中的效果对照：

| 调用 | 结果 |
|---|---|
| `tenantOrderMapper.selectList(null)` | 只看到当前租户（`DemoTenantContext` 默认租户 1） |
| `selectAllIgnoreTenant()` | 绕过租户条件，看到全部租户订单 |
| `deptDataMapper.selectList(null)` | `dept_id IN (10, 20)` 范围内的数据 |
| `selectAllIgnoreDataPermission()` | 绕过部门过滤 |
| `logMapper.update(null, 无 WHERE 的 wrapper)` | 被 `BlockAttackInnerInterceptor` 抛异常拦截 |

:::warning 绕过有风险
`@InterceptorIgnore` 只应出现在后台导出、数据修复等受控入口；用户可触达的接口绕过租户/权限等于越权。典型 handler 实现见 `plugin/DemoTenantLineHandler.java`（`ignoreTable` 白名单）、`plugin/DemoDataPermissionHandler.java`（按 `mappedStatementId` 限定）。多租户细节见 [多租户动态表名与数据权限](../03-advanced/06-tenant-dynamic-table-and-data-permission.md)。
:::

## 5. 原生插件与 MP 插件共存

`plugin/SqlCostInterceptor.java` 用经典 `@Intercepts` 写法，注册为 `@Component` 后被 `MybatisPlusAutoConfiguration` 自动 setPlugins：

```java
@Intercepts({
        @Signature(type = Executor.class, method = "query",
                args = {MappedStatement.class, Object.class, RowBounds.class, ResultHandler.class}),
        @Signature(type = Executor.class, method = "update",
                args = {MappedStatement.class, Object.class})
})
@Component
public class SqlCostInterceptor implements Interceptor {

    private final AtomicLong count = new AtomicLong();
    private final AtomicLong totalCostMillis = new AtomicLong();

    @Override
    public Object intercept(Invocation invocation) throws Throwable {
        long start = System.nanoTime();
        try {
            return invocation.proceed();
        } finally {
            count.incrementAndGet();
            totalCostMillis.addAndGet((System.nanoTime() - start) / 1_000_000);
        }
    }
}
```


| 维度 | 原生 `Interceptor` | MP `InnerInterceptor` |
|---|---|---|
| 注册 | `@Bean` / `@Component` 返回 `Interceptor` | 通过 `MybatisPlusInterceptor.addInnerInterceptor` |
| 拦截点 | 四大对象方法，靠 `@Signature.args` 精确匹配 | 由 `MybatisPlusInterceptor` 在 `query/update` 内回调 |
| SQL 解析 | 自己解析 `BoundSql` | 可复用 jsqlparser 的 AST（`beforeQuery` 参数） |
| 顺序 | `InterceptorChain.pluginAll`，后注册在外层 | `List` 顺序即执行顺序；两者叠加互不冲突 |

:::tip 别忘 `invocation.proceed()`
原生插件忘记调用会吞掉整条执行链；MP 内部插件若「中断」查询（如分页 count 后短路），是有意为之。
:::

## 6. 3.5.9+ 的 jsqlparser 依赖

`build.gradle.kts` 显式引入独立模块：

```kotlin
implementation(libs.mybatis.plus)
implementation(libs.mybatis.plus.jsqlparser)  // 3.5.17
```

:::warning 漏引时静默失效
3.5.9 起分页、租户、动态表名、数据权限等依赖 SQL 解析的插件拆到 `mybatis-plus-jsqlparser`，不再由 starter 传递。漏引时应用正常启动，但改写类插件不生效——表现为「租户条件没加上」「分页返回全量」。类名也带 `JsqlParser` 后缀，如 `DynamicTableNameJsqlParserInnerInterceptor`。
:::

## 7. 排错速查

| 现象 | 排查点 |
|---|---|
| 分页总数偏大 / 租户条件未加 | 插件顺序；`ignoreTable` 是否误判；是否标了 `@InterceptorIgnore` |
| 动态表名未改 / 无 WHERE 更新没被拦 | 表名大小写、jsqlparser 依赖、防护插件是否被移除 |
| 手写 SQL 没有乐观锁 | 不经过 `InnerInterceptor` 实体改写，见 [SQL 注入器](04-sql-injector.md) |

# 插件机制

MyBatis 插件基于 **JDK 动态代理 + 责任链**：在四大核心对象创建后，用代理把它们包起来，方法调用先经过插件逻辑。示例来自 `java-lab` 的 `com.jasper.mb.plugin` 包。

## 1. 执行链路

```mermaid
flowchart LR
    A["调用 Executor.query"] --> B["StatementStagePlugin<br/>(后注册, 最外层)"]
    B --> C["SqlCostPlugin<br/>(先注册, 最内层)"]
    C --> D["真实 Executor"]
    D --> C --> B --> A
```

- `InterceptorChain.pluginAll(target)` 按注册顺序依次包装，**最后注册的插件在最外层，最先执行前置逻辑**；后置逻辑则相反。
- 插件必须调用 `invocation.proceed()` 才会继续链条；忘记调用会吞掉 SQL 执行。
- 一个插件可用多个 `@Signature` 拦截多个方法。

## 2. 注解说明

```java
@Intercepts({
        @Signature(
                type = Executor.class,
                method = "query",
                args = {MappedStatement.class, Object.class, RowBounds.class, ResultHandler.class}),
        @Signature(
                type = Executor.class,
                method = "update",
                args = {MappedStatement.class, Object.class})
})
```

| 注解 / 属性 | 含义 |
|---|---|
| `@Intercepts` | 声明拦截哪些方法，可放多个 `@Signature` |
| `@Signature.type` | 被拦截接口，只能是四大核心接口之一 |
| `@Signature.method` | 方法名，必须完全一致 |
| `@Signature.args` | 参数类型数组，**顺序、个数必须与接口定义一致** |

`Executor.query` 有 4 参和 6 参两个重载，写错 `args` 不会报错，只会静默失效——这是最常见的「插件没生效」原因。

## 3. 四个可拦截接口

| 接口 | 常用拦截方法 | 模块实现 / 用途 |
|---|---|---|
| `Executor` | `query` / `update` | `SqlCostPlugin`：打印 BoundSql、统计耗时与调用次数 |
| `StatementHandler` | `prepare` / `parameterize` | `StatementStagePlugin`：统计 prepare 次数，验证一级缓存命中 |
| `ParameterHandler` | `setParameters` | 参数加密、统一脱敏 |
| `ResultSetHandler` | `handleResultSets` | 结果脱敏、统一包装 |

四大对象的职责与类结构见 [四大核心对象](02-four-core-objects.md)。

## 4. 自定义插件示例（模块实际代码）

```java
@Intercepts({
        @Signature(type = Executor.class, method = "query",
                args = {MappedStatement.class, Object.class, RowBounds.class, ResultHandler.class}),
        @Signature(type = Executor.class, method = "update",
                args = {MappedStatement.class, Object.class})
})
public class SqlCostPlugin implements Interceptor {

    private static final String PROPERTY_SLOW_THRESHOLD = "slowThresholdMs";
    private static final String DEFAULT_SLOW_THRESHOLD = "0";
    private static final String SLOW_FLAG = "SLOW";
    private static final String OK_FLAG = "OK";
    private static final String WHITESPACE_REGEX = "\\s+";
    private static final Logger LOG = LoggerFactory.getLogger(SqlCostPlugin.class);

    private long slowThresholdMs;

    @Override
    public Object intercept(Invocation invocation) throws Throwable {
        Object[] args = invocation.getArgs();
        MappedStatement ms = (MappedStatement) args[0];
        BoundSql boundSql = ms.getBoundSql(args[1]);
        long start = System.nanoTime();
        try {
            return invocation.proceed();
        } finally {
            long costMs = (System.nanoTime() - start) / 1_000_000;
            String sql = boundSql.getSql().replaceAll(WHITESPACE_REGEX, " ").trim();
            String flag = costMs >= slowThresholdMs ? SLOW_FLAG : OK_FLAG;
            LOG.info("[{}] id={} cost={}ms sql={}", flag, ms.getId(), costMs, sql);
        }
    }

    @Override
    public Object plugin(Object target) {
        return Plugin.wrap(target, this); // JDK 动态代理，不要自己手写
    }

    @Override
    public void setProperties(Properties properties) {
        this.slowThresholdMs = Long.parseLong(
                properties.getProperty(PROPERTY_SLOW_THRESHOLD, DEFAULT_SLOW_THRESHOLD));
    }
}
```

注册（`mybatis-config.xml`，顺序决定包装层级）：

```xml
<plugins>
    <plugin interceptor="com.jasper.mb.plugin.SqlCostPlugin">
        <property name="slowThresholdMs" value="0"/>
    </plugin>
    <plugin interceptor="com.jasper.mb.plugin.StatementStagePlugin">
        <property name="label" value="stage"/>
    </plugin>
</plugins>
```

Spring Boot 中用 `@Bean` 返回 `Interceptor` 实例即可被自动注册。

## 5. StatementStagePlugin 的典型用途

拦截 `StatementHandler.prepare(Connection, Integer)` 统计 SQL 准备次数：

```java
@Intercepts(@Signature(type = StatementHandler.class,
        method = "prepare", args = {Connection.class, Integer.class}))
public class StatementStagePlugin implements Interceptor {

    private static final AtomicInteger PREPARE_COUNT = new AtomicInteger();

    @Override
    public Object intercept(Invocation invocation) throws Throwable {
        PREPARE_COUNT.incrementAndGet();
        return invocation.proceed();
    }
}
```

模块用它验证：同一会话连续查两次只 prepare 一次（一级缓存命中）；跨 namespace 脏读时 prepare 仍为 0（二级缓存命中）。

## 6. 分页插件

java-lab 的 mybatis 模块没有引入 PageHelper，分页演示走 [分页](../03-advanced/04-pagination.md) 中的 `RowBounds` / Cursor / 物理 LIMIT。若项目使用 PageHelper：

1. `PageHelper.startPage(pageNum, pageSize)` 后必须紧跟 Mapper 查询，中间不要插入其他查询。
2. 用 `PageInfo` 包装返回值，不要重复分页。
3. 异常分支调用 `PageHelper.clearPage()` 清理 ThreadLocal。
4. 与自定义插件混用时注意 `pluginAll` 顺序。

## 7. 注意事项

- 插件是全局的，会影响所有 Mapper，改动 SQL 前要评估全部调用方。
- 不要在插件里做耗时操作（远程调用、大对象构造），它就在主链路上。
- 需要改 SQL 时优先拦截 `StatementHandler.prepare`，此时 SQL 已生成但还未发送到数据库。
- 模块把统计状态放在静态原子类中仅用于测试断言；生产应使用日志 + 指标采集。

# 重试、限流、隔离与超时

> 示例取自 java-lab 纯 Java 模块 `resilience4J/src/main/java/com/jasper/` 下的 `retry/RetryDemo.java`、`retry/RetryDecoDemo.java`、`rateLimiter/RateLimiterDemo.java`、`rateLimiter/RateLimiterEventDemo.java`、`rateLimiter/CacheRateLimiterRegistryStore.java`、`bulkhead/SemaphoreBulkheadDemo.java`、`bulkhead/ThreadPoolBulkheadDemo.java`、`timeLimiter/TimeLimiterDemo.java`，测试 `src/test/java/com/jasper/RetryTest.java`；Spring Boot 侧对照 `spring-boot/resilience4j-boot` 的 `TestAnnoController.java`、`TestDecoController.java`、`config/ResilienceConfig.java`。
>
> 版本：Resilience4j 2.4.0 + Spring Boot 3.5.16 + Java 21。两模块是教学 demo：Controller 返回裸 `String`，未用 `ApiResult` / `IEnum` / MapStruct / `common-trace-spring-boot-starter` / Flyway；工程化补齐见 [Spring Boot 集成与工程实践](04-spring-boot-integration.md)。熔断状态机见 [熔断器](02-circuit-breaker.md)。

## 1. Retry：异常重试、按结果重试与单测断言

原文名称均为字面量 `"backend"`，下面提取为常量（改进写法）：
```java
private static final String BACKEND = "backend";
private static final Duration BACKOFF_BASE = Duration.ofMillis(500);
RetryConfig config = RetryConfig.custom()
        .maxAttempts(3)                            // 含首次调用的总次数
        .waitDuration(Duration.ofMillis(1000))     // 固定间隔（本例被覆盖）
        .ignoreExceptions(BusinessException.class) // 不重试、不计数
        .intervalFunction(IntervalFunction.ofExponentialBackoff(BACKOFF_BASE, 2.0))
        .failAfterMaxAttempts(true)                // 耗尽后抛异常，默认 false
        .build();
Retry retry = RetryRegistry.of(config).retry(BACKEND);
String result = retry.executeSupplier(supplier);   // 2.4.0 直接执行入口
```

| 配置项 | demo 值 | 语义 |
|---|---|---|
| `maxAttempts` | 3 | 总尝试次数，不是「首次 + 3 次重试」 |
| `waitDuration` | 1000ms | 固定间隔，2.4.0 内部转成 `intervalBiFunction` |
| `intervalFunction` | `ofExponentialBackoff(500ms, 2.0)` | 500ms、1000ms、2000ms…… |
| `failAfterMaxAttempts` | true | 耗尽抛 `MaxRetriesExceededException`，且 cause 为 `null` |

`ignoreExceptions` 优先于 `retryExceptions`（源码 Javadoc 明确）；demo 注释掉的 `retryExceptions(IOException.class, TimeoutException.class)` 与 ignore 共存时不会重试 `BusinessException`。

:::warning 间隔只生效一个
2.4.0 的 `waitDuration(...)` 委托给 `intervalBiFunction(...)`，而 `intervalFunction(...)` 会把它置空，**最后调用者生效**。RetryDemo 先写 1000ms 再写指数退避，实际按 500ms、1000ms 等待——原代码如此；改进写法是二选一。
:::

`RetryDecoDemo` 用泛型配置让 `retryOnResult` 按返回值判定（HTTP 500 不抛异常也要重试）：

```java
private static final String BACKEND = "backend";
private static final int HTTP_500 = 500;   // 原代码直接写 500 / 200
record Response(int status, String message) { }
RetryConfig<Response> config = RetryConfig.<Response>custom()
        .maxAttempts(3).retryOnResult(r -> r.status() == HTTP_500).build();
Response result = Retry.decorateSupplier(
        RetryRegistry.of(config).retry(BACKEND), supplier).get();
```

:::warning 泛型必须写在配置上
`RetryConfig.<Response>custom()` 让 lambda 拿到 `Response`；写成 `RetryConfig.custom()` 时参数是 `Object`，`status()` 无法编译。demo 前两次返回 500、第三次 200，因此不会触发重试耗尽。
:::

`RetryTest` 用 `CheckedSupplier` 承接受检异常、`waitDuration(ZERO)` 免等待、Mockito 断言调用次数（`"id"` / `"BAM!"` 均为原代码字面量）：
```java
private static final String RETRY_ID = "id";
private static final String MSG = "BAM!";
when(service.sayHelloWorld()).thenThrow(new WebServiceException(MSG));
Retry retry = Retry.of(RETRY_ID, RetryConfig.custom()
        .maxAttempts(3).waitDuration(Duration.ZERO).build());
CheckedSupplier<String> call = Retry.decorateCheckedSupplier(retry, service::sayHelloWorld);
WebServiceException ex = assertThrows(WebServiceException.class, call::get);
assertEquals(MSG, ex.getMessage());
verify(service, times(3)).sayHelloWorld();   // 首次 + 2 次重试
```

`failAfterMaxAttempts` 默认 `false`，耗尽抛出的是**原始业务异常**，测试才能断言 `WebServiceException`。2.4.0 另有 `retry.executeCheckedSupplier(cs)`（`throws Throwable`）；`executeSupplier(s)` 即 `decorateSupplier(this, s).get()`，`decorateSupplier` 形态可挂进 `Decorators` 链。

## 2. RateLimiter：令牌桶三要素与动态调参

```java
private static final String BACKEND = "backend";    // 原代码字面量
private static final Duration REFRESH = Duration.ofSeconds(3);
private static final int PERMITS = 1;
private static final Duration TIMEOUT = Duration.ofMillis(100);
RateLimiterConfig config = RateLimiterConfig.custom()
        .limitRefreshPeriod(REFRESH)   // 每 3 秒刷新许可
        .limitForPeriod(PERMITS)       // 每周期 1 个许可
        .timeoutDuration(TIMEOUT)      // 最多等 100ms
        .build();
RateLimiter limiter = RateLimiterRegistry.of(config).rateLimiter(BACKEND);
String s = limiter.executeSupplier(rawServiceCall);  // 拿不到许可抛 RequestNotPermitted
```

| 要素 | 含义 | 设为 0 的后果 |
|---|---|---|
| `limitRefreshPeriod` | 令牌桶刷新周期 | 不允许为 0 |
| `limitForPeriod` | 每周期补充的许可数 | 永久拒绝 |
| `timeoutDuration` | 许可不足时最多等待 | **不等待，超限立即拒绝** |

:::warning demo 的循环只跑一次
`RateLimiterDemo.execute()` 把 `try` 包在 `for (i < 3)` 外层：第一次拿到许可、第二次被限流抛异常后直接跳出，第三次没执行——原代码如此。要观察三次结果应把 `try/catch` 放进循环体。
:::

`changeLimitForPeriod`（demo 在两个刷新周期之间把 1 改为 2）：**不影响当前周期**已发放/已消耗的许可，新值从下一个刷新周期生效；源码注释还说明新的 `timeoutDuration` **不影响已在等待许可的线程**。改完配额立即压测看到的仍是旧值，至少等一个周期。

`RateLimiterEventDemo` 两级监听：Registry 层 `onEntryAdded` / `onEntryRemoved`，实例层 `onSuccess` / `onFailure`；并通过 `withRegistryStore(new CacheRateLimiterRegistryStore())` 接入自定义存储。

| `CacheRateLimiterRegistryStore` | 真实实现 |
|---|---|
| 动机 | 默认 Registry 永久持有实例直到应用关闭；多租户 / 动态网关按 tenantId、routeId 创建海量实例会内存膨胀 |
| 驱逐 | Caffeine `expireAfterAccess(30min)` + `maximumSize(10000)` + `recordStats()` |
| 原子创建 | `cache.asMap().computeIfAbsent(key, mappingFunction)`，借 `ConcurrentMap` 语义保证同名实例只创建一次，令牌桶状态不分裂；自己写 `get` + `putIfAbsent` 会竞态。demo 的 `putIfAbsent` / `find` / `remove` / `replace` 同样基于该视图或 `getIfPresent` |

| 维度 | RateLimiter | Bulkhead |
|---|---|---|
| 控制对象 | 单位时间请求数（速率） | 同时进行的调用数（并发） |
| 模型 | 令牌桶，按周期补充 | 信号量计数 / 线程池 + 有界队列 |
| 拒绝条件 | 许可耗尽且等待超时 | 并发满且等待超时 / 队列满 |
| 异常 | `RequestNotPermitted` | `BulkheadFullException` |
| 用途 | 保护下游 QPS、第三方配额 | 防止线程池打满、隔离故障域 |

## 3. Bulkhead：信号量隔离与线程池隔离

```java
private static final String BACKEND = "backend";   // 原代码字面量
BulkheadConfig config = BulkheadConfig.custom()
        .maxConcurrentCalls(2).maxWaitDuration(Duration.ofMillis(500)).build();
Bulkhead backend = BulkheadRegistry.of(config).bulkhead(BACKEND);
String result = backend.executeSupplier(supplier); // 满且超时抛 BulkheadFullException
```

yml 的 `bulkhead.configs.default.max-wait-duration: 0ms` 表示**不等待、直接拒绝**，与 demo 的 500ms 不同；`TestDecoController.bulkhead()` 用 `getMetrics().getAvailableConcurrentCalls()` 读剩余额度。

```java
private static final String BACKEND = "backend";   // 原代码字面量
ThreadPoolBulkheadConfig config = ThreadPoolBulkheadConfig.custom()
        .maxThreadPoolSize(2).coreThreadPoolSize(2).queueCapacity(2) // 2 执行 + 2 排队
        .keepAliveDuration(Duration.ofSeconds(20)).build();
ThreadPoolBulkhead backend = ThreadPoolBulkheadRegistry.of(config).bulkhead(BACKEND);
CompletionStage<String> result = backend.executeSupplier(supplier);
result.whenComplete((value, throwable) -> log.info("Result: {}", value));
```

`ThreadPoolBulkheadDemo` 的类注释写得很直白：「默认就是基于信号量的实现，不是线程池隔离」。`TestDecoController.threadPoolBulkhead()` 用 `getMetrics().getActiveThreadCount()` 读活跃线程，并以 `withThreadPoolBulkhead(...).get().toCompletableFuture().join()` 取结果。

| 维度 | 信号量 `Bulkhead` | 线程池 `ThreadPoolBulkhead` |
|---|---|---|
| 执行线程 / 返回 | 调用方线程（Tomcat），`T` | 独立线程池，`CompletionStage<T>` |
| 满时行为 | 等 `maxWaitDuration` 后抛 `BulkheadFullException` | 队列满立即抛 |
| 关键参数 | `maxConcurrentCalls`、`maxWaitDuration` | core/max pool、`queueCapacity`、`keepAliveDuration` |

:::warning 注解式只覆盖信号量
`TestAnnoController` 的 `@Bulkhead(name = "test")` 是信号量；`@Bulkhead(type = THREADPOOL)` 在示例里**未使用**。yml 虽配了 `thread-pool-bulkhead.configs.default`，线程池隔离仍要走 `Decorators.withThreadPoolBulkhead`，见 [Spring Boot 集成与工程实践](04-spring-boot-integration.md)。
:::

## 4. TimeLimiter：异步等待上限与取消语义

```java
private static final String BACKEND = "backend";   // 原代码字面量
private static final Duration TIMEOUT = Duration.ofMillis(500);
private static final int ANSWER = 42;              // 原代码写 42
TimeLimiterConfig config = TimeLimiterConfig.custom()
        .cancelRunningFuture(true).timeoutDuration(TIMEOUT).build();
TimeLimiter limiter = TimeLimiterRegistry.of(config).timeLimiter(BACKEND);
ScheduledExecutorService scheduler = Executors.newScheduledThreadPool(1);
Supplier<CompletionStage<Integer>> supplier = () ->
        CompletableFuture.supplyAsync(() -> { Thread.sleep(600); return ANSWER; });
try {
    Integer r = limiter.executeCompletionStage(scheduler, supplier).toCompletableFuture().get();
} catch (Exception e) {
    if (e.getCause() instanceof TimeoutException) { /* 查询超时 */ }
} finally { scheduler.shutdownNow(); }
```

500ms 超时早于 600ms 睡眠，走超时分支。Spring 侧调度器由 `ResilienceConfig.timeLimiterScheduler()` 提供：`Executors.newScheduledThreadPool(2)`，标 `@Bean(destroyMethod = "shutdown")`；`TestDecoController` 用 `@Resource` 注入并配合 `Decorators.ofCompletionStage(...).withTimeLimiter(...)`。

| 误区 | 事实 |
|---|---|
| `cancel-running-future: true` 会杀掉业务线程 | 只取消底层 `Future` 的引用/状态，不中断执行中的线程；生产要给 `RestClient` 自身设连接/读取超时 |
| supplier 会感知取消 | `TimeLimiterDemo` 的 `catch (InterruptedException e) { // nothing }` 吞掉中断，原代码如此；改进写法用 `Thread.currentThread().interrupt()` |
| `TimeUnit.SECONDS.sleep(3000)` 是 3 秒 | 是 **3000 秒**。`TestAnnoController.timeLimiter()` 的真实代码，降级返回后线程仍占用约 50 分钟；改为 `MILLISECONDS.sleep(300)` |

异常常被包一层：`get()` 给 `ExecutionException`（cause 为 `TimeoutException`），`join()` 给 `CompletionException`；`TestDecoController.unwrap()` 的 while 循环在 `CompletionException` / `ExecutionException` 且 cause 非空时持续取 cause，再按 `CallNotPermittedException` / `RequestNotPermitted` / `TimeoutException` / `BulkheadFullException` 分派。直接 `instanceof TimeoutException` 会漏判。

## 5. Fallback 的定位与两种写法

`TestAnnoController` 的类注释划清边界：**Fallback 处理单次调用异常；熔断控制一段时间内调用结果的状态**。熔断打开后请求根本没到下游，Fallback 只是把 `CallNotPermittedException` 转成友好结果。编程式写法是 `Decorators...withFallback(this::fallback)`（收 `Throwable`，内部先 `unwrap`），声明式写法是 `@CircuitBreaker(fallbackMethod = "fallback")` 等注解（按异常类型重载），签名规则见 [Spring Boot 集成与工程实践](04-spring-boot-integration.md) 第 3 节。

```mermaid
flowchart LR
    A["请求"] --> B["装饰器链<br/>Retry/CB/RL/BH/TL"]
    B -- 成功 --> C["业务结果"]
    B -- 单次异常 --> D["Fallback 就地兜底"]
    B -- 连续失败 --> E["CircuitBreaker OPEN"]
    E -- 后续请求被拒 --> D
```

Fallback 放最外层才能兜住所有装饰器异常；放内层会让外层把兜底值误记为成功。

## 6. 避坑速查

| 坑 | 正确做法 |
|---|---|
| `waitDuration` 与 `intervalFunction` 双写 / `retryOnResult` 漏写泛型 | 二选一，2.4.0 最后调用者生效；`RetryConfig.<Response>custom()` |
| `try` 包住限流循环 / 改配额立即验证 | `try/catch` 放进循环体；等一个刷新周期 |
| 默认 Registry 不驱逐实例 | 自定义 `RegistryStore`（Caffeine 30 分钟） |
| 注解配线程池隔离 / `SECONDS.sleep(3000)` | 走 `Decorators.withThreadPoolBulkhead`；改 MILLISECONDS |
| 直接 `instanceof TimeoutException` | 先拆 `CompletionException` / `ExecutionException` |

继续阅读：[Spring Boot 集成与工程实践](04-spring-boot-integration.md)；熔断状态机见 [熔断器](02-circuit-breaker.md)。

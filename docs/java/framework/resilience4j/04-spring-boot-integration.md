# Spring Boot 集成与工程实践

> 示例取自 java-lab `spring-boot/resilience4j-boot`：`build.gradle.kts`、`src/main/resources/application.yml`、`resilience4j.yml`、`controller/TestAnnoController.java`、`controller/TestDecoController.java`、`config/ResilienceConfig.java`、`config/RecordFailurePredicate.java`、`config/CircuitBreakerEventConfig.java`、`config/HttpClientConfig.java`、`exchange/ProducerRandomClient.java`、`req/test.js`、`req/testDecobulkhead.js`；工程规范范本见 `docs/java/framework/mybatis-plus/04-integration/01-spring-boot-integration.md`。
>
> 版本：Resilience4j 2.4.0 + Spring Boot 3.5.16 + Java 21。两个模块是教学 demo：Controller 返回裸 `String`，未用 `ApiResult` / `IEnum` / MapStruct / `common-trace-spring-boot-starter` / Flyway。本篇按「依赖 → 配置 → 注解 → Decorators → 可观测性 → 工程规范 → 排错」组织；组件算法见 [重试、限流、隔离与超时](03-core-components.md)。

## 1. 依赖：五类依赖各司其职

`build.gradle.kts` 原文（注释保留）：

```kotlin
dependencies {
    implementation(libs.spring.boot.starter.web)
//    When used with Spring Boot, it is necessary to include AOP.
    implementation(libs.resilience4j.spring.boot3)
    implementation(libs.spring.boot.starter.aop)
    implementation(libs.resilience4j.all) // Optional, only required when you want to use the Decorators class
    implementation(libs.spring.boot.starter.actuator)
    implementation(libs.spring.boot.admin.starter.client)
    implementation(platform(libs.bom.alibaba))
    implementation(platform(libs.bom.springcloud))
    implementation(libs.openfeign)
}
```

| 依赖 | 作用 |
|---|---|
| `resilience4j-spring-boot3` 2.4.0 | 自动装配 Registry、yml 绑定、声明式注解 |
| `spring-boot-starter-aop` | 注解生效前提，依赖行注释已明确写出 |
| `resilience4j-all` | 仅 `Decorators` 需要；只用注解可以去掉，demo 因 `TestDecoController` 保留 |
| `actuator` + `admin starter client` | 端点暴露与 Spring Boot Admin 注册 |
| `openfeign` | **引入但代码未使用**；`ProducerRandomClient` 是 `@GetExchange("/absolute?rate=50")` 的 HTTP Interface，由 `HttpClientConfig` 用 `RestClient` + `HttpServiceProxyFactory` 建代理 |

## 2. 两份 yml：`configs.default` 与 `instances` 继承

`application.yml` 关键项（扁平化表示，原文为层级 YAML）：

```yaml
spring.config.import: 'classpath:resilience4j.yml'
spring.boot.admin.client.url: http://localhost:18080
management.endpoints.web.exposure.include: "*"
management.endpoint.health.show-details: ALWAYS
management.health.circuitbreakers.enabled: true
management.health.ratelimiters.enabled: false
management.metrics.distribution.percentiles-histogram.resilience4j.circuitbreaker.calls: true
```

`resilience4j.yml` 全量解读：每个组件都在 `configs` 下定义命名模板，`instances.*.base-config` 继承模板；同名实例由 Registry 按名复用，注解的 `name` 就是实例名。

| 段 | `configs` 模板关键值 | `instances` |
|---|---|---|
| `circuitbreaker` | `default`：COUNT_BASED / 窗口 10 / 最少 5 次 / 失败率 50% / OPEN 5s / 半开 3 次 / `eventConsumerBufferSize: 10` / `register-health-indicator: true` / `recordFailurePredicate` / record + ignore 异常列表 | `test`、`backendB`，均 `base-config: default` |
| `ratelimiter` | `defaultSharedConfig`：3 请求 / 3s / 100ms / health indicator | `test`、`backendB` |
| `timelimiter` | `default`：2s、`cancel-running-future: true` | `test`、`backendB` |
| `retry` | `default`：3 次 / 500ms / 指数退避倍数 2 / 最大 5s / 三类 retry-exceptions | `test`、`backendB` |
| `bulkhead` | `default`：并发 5、`max-wait-duration: 0ms`（不等待直接拒绝） | `test`、`backendB` |
| `thread-pool-bulkhead` | `default`：max 4 / core 2 / queue 2 | 仅 `backendB`，键名写作 `baseConfig` |

:::warning 命名风格与版本陷阱
`slidingWindowType` / `waitDurationInOpenState` / `automaticTransitionFromOpenToHalfOpenEnabled` / `baseConfig` 是 camelCase，`sliding-window-size` 等是 kebab-case——**原文如此**，Spring relaxed binding 都能绑定，新配置应统一为 kebab-case。首行 `resilience4j.thread.type: virtual` 的注释写明「Starting with Resilience4j 3」，2.4.0 的内部调度器不会切虚拟线程；`slow-call-duration-threshold: 2` 缺单位，应补成 `2s`。
:::

## 3. 声明式注解：5 种与 fallback 重载

`TestAnnoController` 的五个端点，注解 `name` 都指向 `instances` 中的 `test`：

| 注解 | 端点 | 触发失败 | fallback 重载 |
|---|---|---|---|
| `@CircuitBreaker` | `/test/circuitBreaker` | 下游 500 或熔断 OPEN | `fallback(HttpServerErrorException.InternalServerError)`、`fallback(CallNotPermittedException)` |
| `@RateLimiter` | `/test/rateLimiter` | `RequestNotPermitted` | `fallback(RequestNotPermitted)` |
| `@Retry` | `/test/retry`（前 2 次抛 `IOException`，第 3 次成功并重置 counter） | 重试耗尽 | `fallback(IOException)` |
| `@TimeLimiter` | `/test/timeLimiter`（返回 `CompletableFuture<String>`） | `TimeoutException` | `CompletableFuture<String> fallback(TimeoutException)`，返回 `completedFuture` |
| `@Bulkhead` | `/test/bulkhead/{param}` | `BulkheadFullException` | `fallback(BulkheadFullException)` |

`fallbackMethod` 签名规则：

| 规则 | 说明 |
|---|---|
| 同类、同名 | 方法必须与注解方法在同一个类里；demo 的 fallback 全是 `private`，可见性不限 |
| 参数 | 原方法参数 + 异常对象；异常类型决定命中哪个重载 |
| 返回类型 | 与原方法一致；`@TimeLimiter` 原方法返回 `CompletableFuture<T>`，fallback 也必须返回 `CompletableFuture<T>` |
| 匹配失败 | 异常类型接不住实际抛出的异常时，运行期报「找不到 fallback」 |

:::warning 两条边界
注解依赖 AOP 代理，**同类内部自调用绕过代理，注解不生效**。`@Bulkhead(type = THREADPOOL)` 在两个 Controller 中均未使用：`TestAnnoController` 的 `@Bulkhead` 只覆盖信号量，线程池隔离走 `Decorators.withThreadPoolBulkhead`，即使 yml 配了 `thread-pool-bulkhead` 段也一样。
:::

## 4. 编程式 Decorators：顺序即语义

`TestDecoController` 从 Registry 按 `BACKEND_B` 取实例，手写构造器注入六个 Registry（原代码如此；工程规范应改 `@RequiredArgsConstructor` + `final`）。`retry()` 端点原文主干：

```java
private static final String BACKEND_B = "backendB"; // 原代码已提取为常量
return Decorators.ofSupplier(randomClient::absolute)
        .withRetry(retry)                    // 内层：先重试
        .withCircuitBreaker(circuitBreaker)  // 外层：重试后仍失败才计入熔断
        .withFallback(this::fallback)        // 最外层兜住所有异常
        .get();
```

```mermaid
flowchart LR
    A["请求"] --> F["Fallback 最外层"] --> CB["CircuitBreaker"] --> R["Retry"] --> D[("下游")]
    R -- 重试耗尽仍失败 --> CB
    CB -- 失败计数 / OPEN --> F
```

`withX` 每调用一次就包一层，**最后写的在最外层**：`retry()` 的执行路径是 Fallback → CB → Retry → 下游，因此重试后的最终结果才计入熔断。其余端点：`circuitBreaker()` 用 `withCircuitBreaker` + `withFallback`；`rateLimiter()` 用 `withRateLimiter`；`execute()` 的链式顺序是 `withCircuitBreaker` → `withBulkhead` → `withRetry`；`timeLimiter()` 用 `Decorators.ofCompletionStage(...).withTimeLimiter(timeLimiter, timeLimiterScheduler).get().toCompletableFuture().join()`；`threadPoolBulkhead()` 用 `withThreadPoolBulkhead` 后同样 `join()`。

`fallback(Throwable)` 先 `unwrap` 再按 `CallNotPermittedException` / `RequestNotPermitted` / `TimeoutException` / `BulkheadFullException` 分派；`unwrap` 的 while 循环持续剥离 `CompletionException` / `ExecutionException`（原因见 [重试、限流、隔离与超时](03-core-components.md) 第 4 节）。

| 维度 | 声明式注解 | `Decorators` 链式 |
|---|---|---|
| 组合顺序 | 多注解嵌套顺序依赖 AOP 切面顺序，不宜假设 | 链式调用显式表达，重试/熔断先后可控 |
| 线程池隔离 | 不支持（注解仅信号量） | `withThreadPoolBulkhead` |
| 自调用 | 被代理绕过 | 无代理限制 |
| 配置来源 | yml `instances` + 注解 `name` | Registry 按名取实例 + 代码 |
| 样板代码 | 少 | 每个调用点手写组合 |

## 5. 可观测性与压测

| 入口 | 来源 | 用途 |
|---|---|---|
| `/actuator/health` | `register-health-indicator: true` + `management.health.circuitbreakers.enabled: true` | 把熔断状态接入健康检查；SBA / Prometheus 可观察 |
| `/actuator/circuitbreakerevents` | `resilience4j.yml` 注释给出的地址，`eventConsumerBufferSize: 10` | 查看最近熔断事件 |
| `percentiles-histogram.resilience4j.circuitbreaker.calls: true` | `application.yml` | 调用耗时百分位直方图 |
| Spring Boot Admin client | `spring.boot.admin.client.url: http://localhost:18080` | 实例注册与状态看板 |

| 脚本 | 内容 | 用途 |
|---|---|---|
| `req/test.js` | k6 `vus: 100`，打 `/test/bulkhead/1`，断言 200 且 body 含「触发并发隔离降级」 | 验证注解式信号量在并发下触发 fallback |
| `req/testDecobulkhead.js` | k6 `vus: 10, iterations: 10`，打 `/testDeco/threadPoolBulkhead`（信号量行被注释） | 验证线程池隔离的 `BulkheadFullException` 分派 |
| `req/test.http` / `testDeco.http` | 两组 GET 清单 | 逐端点手工冒烟 |

:::tip 压测脚本细节
`test.js` 的 `duration: '30s'` 被注释，原注释写「建议加上持续时间，避免脚本瞬间执行完」；正式压测要补 `duration` 或 `iterations`，并调高 yml 中的 `max-concurrent-calls` 才能稳定复现降级。
:::

## 6. 工程规范补齐（demo 未使用）

| demo 现状 | 生产规范 |
|---|---|
| `TestDecoController` 手写六参数构造器 | 统一 `@RequiredArgsConstructor` + `private final` 注入（`TestAnnoController` 已用 Lombok） |
| Controller 返回裸 `String` | `ApiResult<T>` 全局包装，错误码走 `IEnum`；由 common-web starter 的 `ApiResultResponseAdvice` 兜底 |
| 无 VO 转换 | MapStruct `@Mapper(componentModel = "spring")`，**禁止 `BeanUtils.copyProperties`**（无编译期检查） |
| 无 traceId | 接 `common-trace-spring-boot-starter`，写入 MDC 由 `ApiResult` 带出 |
| 无 Flyway | Resilience4j 的规则全部在内存/yaml，**本身无 DDL 需求**；Flyway 规范适用于同库其他有表模块，不为本模块硬造迁移脚本 |
| 注解内字面量 `"test"` / `"fallback"` | 提取为 `private static final String` 常量 |

一段按规范整理的 Controller（非 demo 原文；`ApiResult.success` 来自 common-web starter，用法见 [MyBatis-Plus 集成笔记](../mybatis-plus/04-integration/01-spring-boot-integration.md)）：

```java
@RestController
@RequestMapping("/api/order")
@RequiredArgsConstructor
public class OrderResilienceController {
    private static final String BACKEND_NAME = "orderBackend";
    private static final String FALLBACK_METHOD = "stockFallback";
    private static final String STOCK_UNAVAILABLE = "库存服务暂不可用";

    private final StockClient stockClient;

    @GetMapping("/stock")
    @CircuitBreaker(name = BACKEND_NAME, fallbackMethod = FALLBACK_METHOD)
    public ApiResult<String> stock(@RequestParam String sku) {
        return ApiResult.success(stockClient.queryStock(sku));
    }

    private ApiResult<String> stockFallback(String sku, CallNotPermittedException ex) {
        return ApiResult.success(STOCK_UNAVAILABLE);
    }
}
```

## 7. 排错清单

| 现象 | 原因与修复 |
|---|---|
| 注解完全不生效 | 缺 `spring-boot-starter-aop`；或同类内部自调用绕过代理；或注解方法非 public |
| fallback 找不到 | 方法不在同类、参数没带异常、返回类型不一致；`@TimeLimiter` 漏写 `CompletableFuture` 返回 |
| 限流没起作用 | 把 `RateLimiter` 当并发隔离用（应改 `Bulkhead`）；`timeout-duration: 0ms` 是立即拒绝而非无限等待 |
| 超时后线程仍在跑 | `cancel-running-future: true` 不中断业务线程；`TimeUnit.SECONDS.sleep(3000)` 是 3000 秒，下游调用要自带超时 |
| 事件监听漏掉运行期新建实例 | `CircuitBreakerEventConfig` 在 `@PostConstruct` 遍历 `getAllCircuitBreakers()`，只覆盖启动期已有实例；改在 Registry 的 `onEntryAdded` 中注册监听 |
| `@Retry` 与 `@CircuitBreaker` 结果反直觉 | 注解嵌套顺序不由源码书写顺序保证；需要「先重试再由熔断统计」时显式用 `Decorators`（见第 4 节） |
| 配了线程池隔离却仍是信号量 | 注解式不覆盖线程池，改走 `Decorators.withThreadPoolBulkhead` |

继续阅读：[重试、限流、隔离与超时](03-core-components.md)、[熔断器](02-circuit-breaker.md)、[快速开始与整体架构](01-quick-start-and-architecture.md)。

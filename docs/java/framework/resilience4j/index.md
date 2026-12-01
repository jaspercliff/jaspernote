# Resilience4j 知识地图

Resilience4j 是轻量级容错库：以函数式装饰器为核心，按需组合限流、重试、熔断、隔离、超时与降级，不引入额外运行时依赖。本组笔记按「整体认知 → 熔断 → 其他组件 → 工程落地」组织。

> 版本：Resilience4j 2.4.0 + Spring Boot 3.5.16 + Java 21。示例取自 `java-lab` 两个真实模块：
>
> - `resilience4J`（`com.jasper.*`）：纯 Java 编程式 API，逐组件拆解算法语义与事件模型；
> - `spring-boot/resilience4j-boot`：Spring Boot 3 集成，声明式注解 + `Decorators` + yml + Actuator。
>
> 两个模块都是教学/验证型 demo：Controller 直接返回 `String`，未使用 `ApiResult` / `IEnum` / MapStruct / `common-trace-spring-boot-starter`，也没有 Flyway 脚本。落地时的工程化补齐写法见 [Spring Boot 集成与工程实践](04-spring-boot-integration.md)。

## 一、六大组件速览

| 组件 | 解决什么 | 触发后的典型异常 | 模块示例 |
|---|---|---|---|
| `CircuitBreaker` | 下游持续失败时快速失败，给恢复窗口 | `CallNotPermittedException` | `circuitBreaker/CountBasedCircuitBreakerDemo`、`TestAnnoController` |
| `Retry` | 瞬时故障自动重试 | 重试耗尽抛出原始异常 | `retry/RetryDemo`、`RetryTest` |
| `RateLimiter` | 限制单位时间请求数 | `RequestNotPermitted` | `rateLimiter/RateLimiterDemo` |
| `Bulkhead` | 限制并发占用，防止雪崩 | `BulkheadFullException` | `bulkhead/SemaphoreBulkheadDemo`、`ThreadPoolBulkheadDemo` |
| `TimeLimiter` | 限制异步调用等待时间 | `TimeoutException`（常包在 `CompletionException` 里） | `timeLimiter/TimeLimiterDemo` |
| `Fallback` | 最终失败时返回兜底结果 | 无（替代异常） | `@CircuitBreaker(fallbackMethod=...)`、`Decorators.withFallback` |

## 二、笔记导航

| 主题 | 核心内容 |
|---|---|
| [快速开始与整体架构](01-quick-start-and-architecture.md) | 依赖、装饰器模型、核心类图、Registry 复用语义、最小可运行示例 |
| [熔断器](02-circuit-breaker.md) | 状态机、滑动窗口、慢调用率、异常分类、事件与可观测性 |
| [重试、限流、隔离与超时](03-core-components.md) | 四类组件的 API、配置、动态调参、`retryOnResult`、两种 Bulkhead |
| [Spring Boot 集成与工程实践](04-spring-boot-integration.md) | yml 配置、声明式注解、`Decorators` 组合顺序、Fallback 签名、工程规范与排错 |

## 三、装饰器组合关系

```mermaid
flowchart LR
    A["请求"] --> F["Fallback<br/>最终兜底"]
    F --> CB["CircuitBreaker<br/>熔断状态控制"]
    CB --> RL["RateLimiter<br/>速率限制"]
    RL --> BH["Bulkhead<br/>并发隔离"]
    BH --> RT["Retry<br/>瞬时故障重试"]
    RT --> TL["TimeLimiter<br/>异步超时"]
    TL --> DB[("下游服务")]
```

组合顺序影响语义：`Retry` 放内层让失败被重试后再计入熔断，`Fallback` 放最外层兜住所有装饰器的异常。模块 `TestDecoController` 的 `retry()` 端点就是「先重试、仍失败再由熔断器统计」的真实写法。

## 四、常见面试/排错速查

| 问题 | 答案索引 |
|---|---|
| 声明式注解为什么没生效？ | [Spring Boot 集成与工程实践](04-spring-boot-integration.md)（AOP 依赖、代理调用、方法签名） |
| `CircuitBreaker.of()` 同名两次是同一个实例吗？ | [快速开始与整体架构](01-quick-start-and-architecture.md)（Registry 复用 vs 独立实例） |
| OPEN 后会自动变 HALF_OPEN 吗？ | [熔断器](02-circuit-breaker.md)（两种切换方式） |
| `recordExceptions` 与自定义 Predicate 谁优先？ | [熔断器](02-circuit-breaker.md) |
| `fallbackMethod` 为什么找不到？ | [Spring Boot 集成与工程实践](04-spring-boot-integration.md)（参数签名匹配规则） |
| TimeLimiter 超时后业务线程会停止吗？ | [重试、限流、隔离与超时](03-core-components.md) |
| 限流并发数与速率有什么区别？ | [重试、限流、隔离与超时](03-core-components.md)（Bulkhead vs RateLimiter） |
| 线程池隔离在注解里怎么写？ | [Spring Boot 集成与工程实践](04-spring-boot-integration.md)（注解式只覆盖信号量，线程池走 Decorators） |

## 五、与 Spring Cloud CircuitBreaker 的关系

Resilience4j 本身是库；Spring Cloud 的 `spring-cloud-starter-circuitbreaker-resilience4j` 是把它包装成统一的 `CircuitBreaker` 抽象，供 Feign / RestTemplate 等组件透明接入。java-lab 另有 `spring-cloud/cloud-circuitbreaker-resilience4j` 模块演示这一层，本组笔记聚焦 Resilience4j 本身；上面的依赖清单中虽引入了 OpenFeign，但示例模块并未使用。

# 熔断器

> 示例取自 java-lab 两个真实模块。纯 Java 侧：`resilience4J/src/main/java/com/jasper/circuitBreaker/` 下的 `BackendService.java`、`CountBasedCircuitBreakerDemo.java`、`TimeBasedCircuitBreakerDemo.java`、`CircuitBreakerEventDemo.java`、`DefaultDemo.java`；Spring Boot 侧：`spring-boot/resilience4j-boot/src/main/resources/resilience4j.yml`、`application.yml`、`config/RecordFailurePredicate.java`、`config/CircuitBreakerEventConfig.java`、`controller/TestAnnoController.java`。
>
> 版本：Resilience4j 2.4.0 + Spring Boot 3.5.16 + Java 21。`BackendService.doSomething()` 固定 `Thread.sleep(1500)`，这是理解下文慢调用配置的关键前提。两模块是教学 demo，Controller 直接返回 `String`，未使用 `ApiResult` / `IEnum` / MapStruct / `common-trace-spring-boot-starter` / Flyway；整体定位见 [快速开始与整体架构](01-quick-start-and-architecture.md)。

## 1. 状态机：三态与转换条件

```mermaid
stateDiagram-v2
    [*] --> CLOSED
    CLOSED --> OPEN: 失败率≥failureRateThreshold 且 调用数≥minimumNumberOfCalls
    OPEN --> HALF_OPEN: 等待 waitDurationInOpenState 到期（请求触发或后台调度）
    HALF_OPEN --> CLOSED: 探测请求全部成功
    HALF_OPEN --> OPEN: 探测失败率超阈值 或 超过 maxWaitDurationInHalfOpenState
    OPEN --> CLOSED: reset() 手动重置
```

| 状态 | 行为 | demo 中对应配置 |
|---|---|---|
| `CLOSED` | 正常放行，滑动窗口持续记录结果 | 默认初始状态 |
| `OPEN` | 拒绝请求，直接抛 `CallNotPermittedException` | `failureRateThreshold(50)` / `waitDurationInOpenState(3000ms 或 5s)` |
| `HALF_OPEN` | 放少量探测请求，按探测结果决定恢复或再次熔断 | `permittedNumberOfCallsInHalfOpenState(2 或 3)` |

`minimumNumberOfCalls` 是「是否有资格判断失败率」的闸门：调用数不足时，即使失败率 100% 也不会打开熔断。这也是 `CountBasedCircuitBreakerDemo` 前 4 次故意失败的原因——正好凑齐 `slidingWindowSize(4)` 与 `minimumNumberOfCalls(4)`。

## 2. OPEN → HALF_OPEN 的两种切换方式

`resilience4j.yml` 的注释把默认行为写得很直白：若没有新请求进来，断路器会一直停在 `OPEN`；只有当新请求恰好到达时，Resilience4j 才在这一瞬间检查等待时间并顺便切到 `HALF_OPEN`。

| 方式 | 配置 | 触发者 | 特点 |
|---|---|---|---|
| 请求触发（默认） | 不设置或 `false` | 下一个到达的请求 | 无后台线程；没有流量时状态不会变 |
| 后台调度 | `automaticTransitionFromOpenToHalfOpenEnabled: true` | 后台 `ScheduledExecutorService` | 到期即自动切换，与是否有请求无关 |

`CountBasedCircuitBreakerDemo` 与 `CircuitBreakerEventDemo` 都开启了自动切换；前者在第 5 次调用前 `Thread.sleep(3500)`，等 `waitDurationInOpenState(3000ms)` 过期后再看半开探测效果。

```yaml
# resilience4j.yml（节选，circuitbreaker.configs.default 下）
waitDurationInOpenState: 5s
automaticTransitionFromOpenToHalfOpenEnabled: true
maxWaitDurationInHalfOpenState: 0
```

:::warning `maxWaitDurationInHalfOpenState` 的含义
它限制「停留在 HALF_OPEN 等探测请求」的最长时间：超时仍未凑够 `permittedNumberOfCallsInHalfOpenState` 指定数量的请求，断路器会放弃等待、强制回到 `OPEN`。`0` 表示不限制（demo 的注释：一般不用设置），不要把它当成 OPEN 的等待时长。
:::

## 3. 滑动窗口：COUNT_BASED 与 TIME_BASED

`readme.md` 提示：基于访问数量的滑动窗口由 N 个元素的**循环数组**实现。两种窗口的真实配置如下。

`CountBasedCircuitBreakerDemo`（截取的原文参数，常量按本笔记规范提取；原代码用字符串字面量 `"backendA"`）：

```java
private static final String BACKEND_A = "backendA";

CircuitBreakerConfig config = CircuitBreakerConfig.custom()
        .slidingWindowType(CircuitBreakerConfig.SlidingWindowType.COUNT_BASED)
        .slidingWindowSize(4)                                   // 最近 4 次调用
        .minimumNumberOfCalls(4)                                // 满 4 次才开始算失败率
        .failureRateThreshold(50)
        .waitDurationInOpenState(Duration.ofMillis(3000))
        .automaticTransitionFromOpenToHalfOpenEnabled(true)
        .permittedNumberOfCallsInHalfOpenState(2)
        .build();
CircuitBreaker circuitBreaker = CircuitBreakerRegistry.of(config).circuitBreaker(BACKEND_A);
```

`TimeBasedCircuitBreakerDemo`（原代码名字为 `"timeBasedService"`）：

```java
private static final String TIME_BASED_SERVICE = "timeBasedService";

CircuitBreakerConfig config = CircuitBreakerConfig.custom()
        .slidingWindowType(CircuitBreakerConfig.SlidingWindowType.TIME_BASED)
        .slidingWindowSize(5)                     // 窗口为 5 秒
        .minimumNumberOfCalls(3)                  // 5 秒内至少 3 次调用
        .failureRateThreshold(50)
        .waitDurationInOpenState(Duration.ofSeconds(3))
        .build();
```

`resilience4j.yml` 的 `resilience4j.circuitbreaker.configs.default` 下（生产风格配置）：

```yaml
slidingWindowType: COUNT_BASED # TIME_BASED
sliding-window-size: 10
minimum-number-of-calls: 5
```

| 维度 | COUNT_BASED | TIME_BASED |
|---|---|---|
| `slidingWindowSize` 单位 | 调用次数 | 秒 |
| 统计依据 | 最近 N 次调用 | 最近 N 秒内的调用 |
| 适用场景 | 流量稳定、按请求粒度控制 | 流量波动大、关注时间窗口内的健康度 |
| demo 参数 | 4 次 / 最少 4 次 | 5 秒 / 最少 3 次 |

:::tip 窗口大小与最小调用数要配套
`slidingWindowSize(4) + minimumNumberOfCalls(4)` 表示必须攒满一个完整窗口；若把最小值设得比窗口还大，断路器永远不会触发。yml 里是 `10 + 5`，窗口未填满也能判断。
:::

## 4. 慢调用：两段式阈值

慢调用不是「超时」，而是「耗时超过阈值仍算一次调用，并按占比统计」：

| 阶段 | 配置 | demo 值 | 含义 |
|---|---|---|---|
| 定义慢 | `slowCallDurationThreshold` | `2s` / `1s` / yml 的 `2` | 单次调用耗时超过它即记为慢调用 |
| 判断熔断 | `slowCallRateThreshold` | `60` | 慢调用占比达到 60% 触发熔断 |

`BackendService.doSomething()` 固定睡眠 1500ms：`CountBasedCircuitBreakerDemo` 阈值设为 `Duration.ofSeconds(2)`，1500ms **不算**慢调用（主要演示失败率）；`CircuitBreakerEventDemo` 阈值设为 `Duration.ofSeconds(1)`，同样的 1500ms **算**慢调用，用来触发 `onSlowCallRateExceeded` 事件。

:::warning yml 中裸写的 `2` 要补单位
`resilience4j.yml` 原文是 `slow-call-duration-threshold: 2`（无单位），容易被误读成 2 秒。工程配置应显式写成 `slow-call-duration-threshold: 2s`，与 `waitDurationInOpenState: 5s` 的写法保持一致。
:::

## 5. 异常分类：Predicate / record / ignore

`DefaultDemo` 展示列表式配置（改进写法，原代码注释中也保留在同一文件）：

```java
private static final String BACKEND_A = "backendA";

CircuitBreakerConfig config = CircuitBreakerConfig.custom()
        .recordExceptions(IOException.class, TimeoutException.class) // 记为失败
        .ignoreExceptions(BusinessException.class)                   // 既不记失败也不记成功
        .build();
```

`config/RecordFailurePredicate.java` 是断言式配置（真实代码）：

```java
public class RecordFailurePredicate implements Predicate<Throwable> {
    @Override
    public boolean test(Throwable throwable) {
        return !(throwable instanceof BusinessException); // true 表示计为失败
    }
}
```

| 方式 | 配置入口 | 语义 |
|---|---|---|
| `recordExceptions` | Java Config / yml `recordExceptions` | 命中列表计为失败 |
| `ignoreExceptions` | Java Config / yml `ignoreExceptions` | 命中列表不参与统计 |
| `recordFailurePredicate` | yml `recordFailurePredicate: com.jasper.config.RecordFailurePredicate` | 自定义判定，返回 true 计为失败 |

:::warning 三者优先级
`RecordFailurePredicate` 的类注释写明「断言会优先于 `recordExceptions` 和 `ignoreExceptions` 配置，通常使用一个就好」。yml 里同时配了三者，实际以断言为准；不要期望列表再补充断言的遗漏。
:::

## 6. 事件与可观测性

`CircuitBreakerEventDemo` 对单个实例注册了 9 类监听（`onEvent` 收尾统一转给环形缓冲），并在 Registry 层监听实例增删：

| 监听 | 含义 |
|---|---|
| `onSuccess` | 调用被记作成功 |
| `onError` | 异常被记作失败 |
| `onIgnoredError` | 异常被忽略，不计入统计 |
| `onFailureRateExceeded` | 失败率达到或超过阈值（且满足最小调用数） |
| `onSlowCallRateExceeded` | 慢调用率超过阈值 |
| `onCallNotPermitted` | 熔断打开，请求被拒绝 |
| `onStateTransition` | 状态转换，可读取 `getFromState()` / `getToState()` |
| `onReset` | 调用 `reset()` 后复位 |
| `onEvent` | 通用订阅，这里交给 `CircularEventConsumer` |

```java
private static final int EVENT_BUFFER_SIZE = 10;
CircularEventConsumer<CircuitBreakerEvent> eventConsumer =
        new CircularEventConsumer<>(EVENT_BUFFER_SIZE); // 原代码直接写 10
circuitBreaker.getEventPublisher()
        .onStateTransition(event -> log.info("transition={}", event.getStateTransition()))
        .onEvent(eventConsumer);
```

Registry 级事件用 `circuitBreakerRegistry.getEventPublisher().onEntryAdded(...).onEntryRemoved(...)`；`CircuitBreakerEventConfig` 则在 `@PostConstruct` 里遍历 `registry.getAllCircuitBreakers()`，为每个实例补一个 `onStateTransition` 监听。

| 观测入口 | 配置来源 | 用途 |
|---|---|---|
| `/actuator/circuitbreakerevents` | `resilience4j.yml` 注释中给出的地址 | 查看最近的熔断事件 |
| `eventConsumerBufferSize: 10` | `resilience4j.yml` | 决定事件 API 能读到多少条历史 |
| `register-health-indicator: true` | `resilience4j.yml` + `management.health.circuitbreakers.enabled: true` | 把熔断状态接入 `/actuator/health` |
| `percentiles-histogram.resilience4j.circuitbreaker.calls: true` | `application.yml` | 打开熔断器调用耗时的百分位直方图 |
| `management.endpoints.web.exposure.include: "*"` | `application.yml` | 暴露上述 actuator 端点 |

## 7. 避坑速查

| 坑 | 现象 | 正确做法 |
|---|---|---|
| 把半开当成已恢复 | 探测请求失败后立即回到 `OPEN` | 半开只放少量探测请求；失败率超阈值或探测超时都会重新熔断 |
| 手写 `catch` 吞掉异常 | 下游一直失败却永远不熔断 | 用 `executeSupplier` / `Decorators` 包住完整调用，让装饰器看到异常 |
| 混淆 Fallback 与熔断边界 | 把降级当成状态控制 | `TestAnnoController` 注释：Fallback 处理单次调用异常，熔断控制一段时间内的调用结果 |
| 只看失败率不看最小调用数 | 1 次失败就以为会熔断 | 先满足 `minimumNumberOfCalls`，再判断 `failureRateThreshold` |
| OPEN 后迟迟不半开 | 没有请求进来时状态不变 | 开 `automaticTransitionFromOpenToHalfOpenEnabled` 走后台调度 |
| 混用断言与异常列表 | 列表配置看似失效 | 断言优先，二选一 |
| 裸写时长数值 | `slow-call-duration-threshold: 2` 单位不明 | 显式带单位写 `2s` |
| 误读 `maxWaitDurationInHalfOpenState` | 当成 OPEN 的等待时间 | 它限制 HALF_OPEN 下等探测请求的最长时间，`0` 为不限制 |

继续阅读：[重试、限流、隔离与超时](03-core-components.md)、[Spring Boot 集成与工程实践](04-spring-boot-integration.md)；MyBatis 系列同类机制笔记见 [MyBatis](../mybatis/index.md)。

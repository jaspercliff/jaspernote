# 快速开始与整体架构

> 示例取自 java-lab 两个真实模块：`resilience4J`（纯 Java，`com.jasper.*`）与 `spring-boot/resilience4j-boot`（Spring Boot 3）。源码：`resilience4J/readme.md`、`resilience4J/build.gradle.kts`、`resilience4J/umls/InMemoryCircuitBreakerRegistry.uml`、`src/main/java/com/jasper/circuitBreaker/DefaultDemo.java`、`CountBasedCircuitBreakerDemo.java`，以及 boot 模块 `build.gradle.kts`、`src/main/resources/application.yml`、`resilience4j.yml`、`controller/TestAnnoController.java`、`controller/TestDecoController.java`、`config/ResilienceConfig.java`。
>
> 版本：Resilience4j 2.4.0、Spring Boot 3.5.16、Java 21（见 `gradle/libs.versions.toml`）。两个模块都是教学/验证型 demo：Controller 直接返回 `String`，未使用 `ApiResult` / `IEnum` / MapStruct / `common-trace-spring-boot-starter`，也没有 Flyway 脚本；工程化补齐见 [Spring Boot 集成与工程实践](04-spring-boot-integration.md)。本篇建立「依赖 → 装饰器模型 → 核心类图 → Registry 复用 → 最小可运行示例」的心智模型。

## 1. 依赖与版本

纯 Java 侧 `resilience4J/build.gradle.kts` 原文：

```kotlin
dependencies {
    implementation(libs.resilience4j.all)
    implementation(libs.resilience4j.consumer)
    implementation(libs.caffeine)
}
```

Spring Boot 侧 `resilience4j-boot/build.gradle.kts` 原文（注释保留）：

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

| alias | 实际坐标 | 版本 | 作用 |
|---|---|---|---|
| `resilience4j.all` | `io.github.resilience4j:resilience4j-all` | 2.4.0 | 聚合六种组件与 `Decorators`，纯 Java 侧主入口 |
| `resilience4j.consumer` | `io.github.resilience4j:resilience4j-consumer` | 2.4.0 | `CircularEventConsumer` 等事件消费工具 |
| `caffeine` | `com.github.ben-manes.caffeine:caffeine` | 3.2.3 | demo 中供缓存型 Registry 存储使用 |
| `resilience4j.spring.boot3` | `io.github.resilience4j:resilience4j-spring-boot3` | 2.4.0 | 自动装配、声明式注解、`resilience4j.yml` 配置绑定 |
| `spring.boot.starter.aop` | `org.springframework.boot:spring-boot-starter-aop` | 3.5.16 | 注解走 AOP 代理的必要条件 |

:::warning 两个依赖误解
1. 只引 starter 不引 AOP：`@CircuitBreaker` 等注解不会生效，只有 yml 与 Registry 装配可用——starter 依赖行的注释已明确写出。
2. `resilience4j-all` 在 boot 模块被标注为 "only required when you want to use the Decorators class"；只用声明式注解时可以去掉它，示例模块因 `TestDecoController` 保留了它。
:::

:::warning `thread.type: virtual` 在 2.4.0 不生效
`resilience4j.yml` 首行写了 `resilience4j.thread.type: virtual`，其注释是 "Starting with Resilience4j 3 you can switch the internal schedulers to Java virtual thread"。这是 3.x 特性，当前 2.4.0 的内部调度器不会切换为虚拟线程；不要据此认为 demo 已经用上虚拟线程。
:::

## 2. 装饰器模型：一切都是高阶函数

Resilience4j 把每个组件做成高阶函数（装饰器），可包在函数式接口、Lambda、方法引用上并叠加；相比 Hystrix 的类继承模型，它按需组合、无额外运行时依赖。readme 的定位：「CircuitBreaker 失败太多直接断路，Retry 失败了再试几次」。

下图是典型嵌套顺序示意（实际端点按需选取若干装饰器）：靠近调用方的装饰器在外层，Fallback 放最外层兜住全部异常，Retry 放在 CircuitBreaker 内层让重试后的结果才计入熔断统计。

```mermaid
flowchart LR
    A["调用方"] --> FB["Fallback<br/>最外层兜底"]
    FB --> CB["CircuitBreaker<br/>统计重试后的结果"]
    CB --> RL["RateLimiter<br/>限制单位时间请求数"]
    RL --> BH["Bulkhead<br/>限制并发占用"]
    BH --> RT["Retry<br/>瞬时故障重试"]
    RT --> TL["TimeLimiter<br/>异步等待超时"]
    TL --> D[("下游服务")]
```

```java
// TestDecoController.retry() 主干（真实 demo 中 fallback 文案是内联字符串）
String result = Decorators.ofSupplier(randomClient::absolute)
        .withRetry(retry)                    // 先重试
        .withCircuitBreaker(circuitBreaker)  // 重试后仍失败的结果才计入熔断
        .withFallback(this::fallback)        // 最外层兜住所有异常
        .get();
```

| 组件 | 一句话职责 | 超过阈值时的典型异常 |
|---|---|---|
| `CircuitBreaker` | 下游持续失败时快速失败并给恢复窗口 | `CallNotPermittedException` |
| `Retry` | 瞬时故障按策略重试 | 重试耗尽抛出原始异常 |
| `RateLimiter` | 限制单位时间通过的请求数 | `RequestNotPermitted` |
| `Bulkhead` | 限制并发占用，防止雪崩 | `BulkheadFullException` |
| `TimeLimiter` | 限制异步调用等待时间 | `TimeoutException`（常包在 `CompletionException` 中） |
| `Fallback` | 最终失败时返回兜底结果 | 无（替代异常） |

:::tip 组合顺序不是随意的
`TestDecoController.retry()` 把 `withRetry` 放在 `withCircuitBreaker` 内层，注释写明「先尝试重试，重试仍然失败，再由熔断器根据失败情况决定是否打开」；`withFallback` 放最外层，才能兜住前面所有装饰器的异常。其余组件的逐项配置见 [重试、限流、隔离与超时](03-core-components.md)。
:::

## 3. 核心类图

![Resilience4j 核心类图](./assets/resilience4j-core.svg)

图中四条关键关系来自 `umls/InMemoryCircuitBreakerRegistry.uml` 的真实源码扫描结果：

| 关系 | 含义 |
|---|---|
| `CircuitBreakerRegistry` ──▷ `Registry` | 专用接口继承公共 Registry 契约 |
| `AbstractRegistry` ──▷ `Registry` | 抽象基类实现公共契约，承载通用实现 |
| `InMemoryCircuitBreakerRegistry` ──▷ `AbstractRegistry` | 具体类复用基类行为 |
| `InMemoryCircuitBreakerRegistry` ──▷ `CircuitBreakerRegistry` | 具体类实现专用接口 |

其余 Registry（`RetryRegistry`、`RateLimiterRegistry`、`BulkheadRegistry` 等）与上面同构：继承 `AbstractRegistry`、实现各自专用接口。配置类与组件实例一一对应，但配置类是独立对象，不继承公共 Config 基类。`Decorators` 是把实例串成调用链的工具类，不是组件实例本身。

## 4. Registry 的按名复用语义

`readme.md` 给出的读源码四步（也是理解 Registry 的最佳顺序）：

| 步骤 | 类型 | 要看什么 |
|---|---|---|
| 1 | `io.github.resilience4j.core.Registry` | 公共接口暴露的基本能力：按名存取、默认配置、事件发布 |
| 2 | `io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry` | 专用接口在公共契约之上增加了什么 |
| 3 | `io.github.resilience4j.core.registry.AbstractRegistry` | 公共实现与扩展点 |
| 4 | `...internal.InMemoryCircuitBreakerRegistry` | 内存存储与缓存的具体实现 |

`DefaultDemo` 同时展示了两种创建方式，语义完全不同（示例名称提取为常量；原代码直接写字符串字面量 `"backendA"` / `"testName"`）：

```java
private static final String BACKEND_A = "backendA";
private static final String TEST_NAME = "testName";

CircuitBreakerRegistry registry = CircuitBreakerRegistry.ofDefaults();
CircuitBreaker cb = registry.circuitBreaker(BACKEND_A);   // 按名查找或创建，重复调用复用同一实例

CircuitBreaker cb1 = CircuitBreaker.of(TEST_NAME, config); // 每次调用都 new 一个独立实例
CircuitBreaker cb2 = CircuitBreaker.of(TEST_NAME, config); // 名字相同，但状态互不共享
```

| 维度 | `registry.circuitBreaker(name)` | `CircuitBreaker.of(name, config)` |
|---|---|---|
| 实例数 | 同名复用，注册表内唯一 | 每次调用产生新实例 |
| 状态共享 | 共享滑动窗口与状态机 | 各自独立统计 |
| 适用场景 | Spring 注入、跨请求共享熔断状态 | 一次性测试或需要完全隔离的实例 |
| 线程安全 | `AbstractRegistry` 内部用 `ConcurrentHashMap` 保证线程安全与原子创建 | 实例自身保证状态安全 |

:::warning 同名不等于同一实例
`cb1` 与 `cb2` 名字都是 `TEST_NAME`，但失败计数互不相通；若误用 `of()` 替换 Registry 获取方式，会看到「明明已经熔断，为什么另一个地方还在正常调用」的假象。
:::

## 5. 最小编程式示例

来自 `CountBasedCircuitBreakerDemo` 的主干（常量与异常捕获按本笔记规范整理；原代码字符串 `"backendA"` 是字面量）：

```java
private static final String BACKEND_A = "backendA";

CircuitBreakerConfig config = CircuitBreakerConfig.custom()
        .failureRateThreshold(50)
        .minimumNumberOfCalls(4)
        .build();
CircuitBreakerRegistry registry = CircuitBreakerRegistry.of(config);
CircuitBreaker circuitBreaker = registry.circuitBreaker(BACKEND_A);

try {
    String result = circuitBreaker.executeSupplier(backendService::doSomething);
} catch (CallNotPermittedException e) {
    // 熔断器 OPEN：请求在调用下游之前就被拒绝
}
```

要点：`executeSupplier` 同时完成「权限检查 → 执行 → 记录结果 → 更新状态机」；`CallNotPermittedException` 表示被熔断拦截，与业务异常要分开处理。完整状态机与滑动窗口配置见 [熔断器](02-circuit-breaker.md)。

## 6. 最小声明式示例

来自 `TestAnnoController.failureWithFallback()`（注解的 `name` 与 `fallbackMethod` 提取为常量，原代码写的是字面量 `"test"` 与 `"fallback"`）：

```java
private static final String BACKEND_NAME = "test";
private static final String FALLBACK_METHOD = "fallback";

@GetMapping("circuitBreaker")
@CircuitBreaker(name = BACKEND_NAME, fallbackMethod = FALLBACK_METHOD)
public String failureWithFallback() {
    return "absolute:" + randomClient.absolute();
}

private String fallback(HttpServerErrorException.InternalServerError ex) { ... } // 业务异常
private String fallback(CallNotPermittedException ex) { ... }                    // 熔断打开
```

两个重载分别匹配「下游返回 500」和「熔断器已打开直接拒绝」两类失败，是 Fallback 与熔断边界的真实样例。Fallback 方法的参数、返回值与可见性规则见 [Spring Boot 集成与工程实践](04-spring-boot-integration.md)。

| 写法 | 入口 | 优点 | 代价 |
|---|---|---|---|
| 编程式 | `executeSupplier` / `decorateSupplier` | 控制精确，无代理限制 | 每个调用点都要装饰 |
| 声明式 | `@CircuitBreaker` 等注解 | 代码侵入小，配置集中在 yml | 依赖 AOP 代理，易被同类内部调用绕过 |
| `Decorators` 链式 | `Decorators.ofSupplier(...)` | 组合顺序显式，线程池隔离只能用这条路 | 需要手写组合代码 |

## 7. 导航

- 状态机、滑动窗口、慢调用、事件：继续读 [熔断器](02-circuit-breaker.md)。
- 其余四组件的 API 与配置：[重试、限流、隔离与超时](03-core-components.md)。
- yml、注解细节与工程化规范：[Spring Boot 集成与工程实践](04-spring-boot-integration.md)。
- MyBatis 系列的同类「架构与执行流程」写法：[MyBatis](../mybatis/index.md)。

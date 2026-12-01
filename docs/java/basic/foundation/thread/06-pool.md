---
sidebar_position: 6
---

# 第六阶段 · 线程池

线程池是 JUC 落地生产的核心组件：**复用线程降低创建/销毁开销、控制并发规模、提供任务排队与拒绝、统一监控治理**。
本阶段按"体系 → 参数与流程 → Worker → 队列 → 拒绝 → Future → CompletableFuture → 调优 → 关闭"展开。

## 1. Executor 体系与 execute / submit

- `Executor`：顶层函数式接口，只有 `void execute(Runnable)`，职责单一——**提交即返回**。
- `ExecutorService`：继承 Executor，增加 `submit`（返回 `Future`）、`invokeAll/invokeAny` 与生命周期方法。
- `ScheduledExecutorService`：扩展定时/周期任务能力。
- `ThreadPoolExecutor`：最核心的实现类，生产环境应**直接构造它**，而非用 `Executors` 工厂。
- `FutureTask`：`Future` 的标准实现，同时是 `Runnable`，是 `submit` 的底层包装。
- `CompletableFuture`：实现 `Future + CompletionStage`，支持链式异步编排。

```plantuml
@startuml
interface Executor {
  +execute(Runnable): void
}
interface ExecutorService extends Executor {
  +submit(Callable<T>): Future<T>
  +submit(Runnable): Future<?>
  +shutdown(): void
  +shutdownNow(): List<Runnable>
  +awaitTermination(...): boolean
}
interface CompletionStage<T>
interface Future<T> {
  +get(): T
  +cancel(boolean): boolean
  +isDone(): boolean
}
class ThreadPoolExecutor {
  -corePoolSize: int
  -maximumPoolSize: int
  -workQueue: BlockingQueue<Runnable>
  -handler: RejectedExecutionHandler
  +execute(Runnable): void
  +runWorker(Worker): void
  +getPoolSize(): int
  +getActiveCount(): int
  +getCompletedTaskCount(): long
}
class Worker {
  -firstTask: Runnable
  +run(): void
}
class FutureTask<T> {
  -callable: Callable<T>
  -outcome: Object
  +run(): void
  +get(): T
}
class CompletableFuture<T> {
  +supplyAsync(...): CompletableFuture<U>
  +runAsync(...): CompletableFuture<Void>
  +thenApply(...): CompletableFuture<U>
  +thenAccept(...): CompletableFuture<Void>
  +exceptionally(...): CompletableFuture<T>
  +allOf(...): CompletableFuture<Void>
  +anyOf(...): CompletableFuture<Object>
}

ExecutorService <|.. ThreadPoolExecutor
ThreadPoolExecutor *-- Worker
ExecutorService ..> Future : 创建
CompletionStage <|.. CompletableFuture
Future <|.. FutureTask
Future <|.. CompletableFuture
FutureTask ..|> Runnable
@enduml
```

⚠️ **面试高频**：`Executors.newFixedThreadPool` / `newSingleThreadExecutor` 使用**无界** `LinkedBlockingQueue`，`newCachedThreadPool` / `newScheduledThreadPool` 线程数可达 `Integer.MAX_VALUE`——均有 OOM 风险，生产应显式构造 `ThreadPoolExecutor`。

> 对应代码：`pool/ExecutorServiceDemo.java`

## 2. execute 与 submit

| 维度 | `execute(Runnable)` | `submit(Callable/Runnable)` |
| --- | --- | --- |
| 返回值 | `void` | `Future<T>`，可 `get()` 取结果 |
| 异常去向 | 直接抛到工作线程，触发 `UncaughtExceptionHandler`，Worker 退出由线程池补充 | 被 `FutureTask` 捕获存入 `outcome`，工作线程无感知；调用 `get()` 时抛 `ExecutionException` |
| 底层实现 | 直接把 Runnable 交给 Worker | 先包装成 `FutureTask` 再走 `execute` |
| 取消能力 | 无 | `cancel(true/false)` |
| 适用 | 不需要结果、异常由全局处理器兜底 | 需要结果、需要感知异常、需要取消 |

⚠️ **面试高频**：submit 的任务"吞异常"不是异常消失了，而是被封装进 Future；**不调用 `get()` 就永远看不到异常**。

> 对应代码：`pool/ExecuteVsSubmitDemo.java`、`pool/ExecutorServiceDemo.java`

## 3. ThreadPoolExecutor 七大核心参数与执行流程

| 参数 | 含义 | 决策要点 |
| --- | --- | --- |
| `corePoolSize` | 核心线程数（空闲也不销毁，除非设置超时） | 决定长期并发能力，按任务类型估算 |
| `maximumPoolSize` | 最大线程数 | 仅当**有界队列**满时才可能达到；无界队列下形同虚设 |
| `keepAliveTime` | 非核心线程空闲存活时间 | 超过后收缩到 core；设置 `allowCoreThreadTimeOut(true)` 也可回收核心线程 |
| `unit` | keepAliveTime 的时间单位 | `TimeUnit.SECONDS/MILLISECONDS` 等 |
| `workQueue` | 存放待执行任务的阻塞队列 | 有界/无界直接决定 max 与拒绝策略是否生效 |
| `threadFactory` | 线程工厂 | 统一命名、设置守护/优先级/异常处理器 |
| `handler` | 拒绝策略 | 队列与最大线程都饱和时的兜底动作 |

**执行流程（高频必背）**：

```mermaid
flowchart TD
    A[execute / submit 提交任务] --> B{workerCount < corePoolSize?}
    B -- 是 --> C[创建核心 Worker 执行任务]
    B -- 否 --> D{workQueue 能入队?}
    D -- 是 --> E[任务入队等待空闲 Worker 取走]
    D -- 否 --> F{workerCount < maximumPoolSize?}
    F -- 是 --> G[创建非核心 Worker 执行任务]
    F -- 否 --> H[触发 RejectedExecutionHandler 拒绝]
    E --> I[getTask 从队列取任务]
    C --> J[runWorker 执行任务]
    G --> J
    I --> J
    J --> K[执行结束，继续下一轮 getTask]
```

⚠️ **面试高频**：顺序是"先核心、再队列、后最大、最后拒绝"。很多同学误以为"先扩到最大再入队"——恰恰相反，**队列是第二站**，只有队列满了才会创建非核心线程。这正是无界队列会让 `maximumPoolSize` 失效的原因。

**七大参数决策路径**：

```mermaid
flowchart LR
    S[任务类型] --> CPU{CPU 密集?}
    CPU -- 是 --> C1[corePoolSize ≈ Ncpu 或 Ncpu+1]
    CPU -- 否 --> IO{IO 密集?}
    IO -- 是 --> I1[corePoolSize ≈ 2 × Ncpu]
    IO -- 否 --> M[混合: 拆池 / 按 Ncpu×1+WT/ST 估算再压测]
    C1 --> Q{峰值是否有突发?}
    I1 --> Q
    M --> Q
    Q -- 峰值平缓 --> Q1[有界队列 + core=max，拒绝策略兜底]
    Q -- 峰值陡增 --> Q2[有界队列 + max>core 弹性扩容]
    Q1 --> R[ThreadFactory 命名 + 监控告警]
    Q2 --> R
```

> 对应代码：`pool/ThreadPoolExecutorDemo.java`

## 4. 工作线程 Worker 与 runWorker 循环

Worker 是 `ThreadPoolExecutor` 的内部类，**继承 AQS 并实现 Runnable**：

- 构造时绑定 `firstTask` 与底层线程，AQS 独占锁用于标记"Worker 是否正在执行任务"，防止在任务执行中被并发中断。
- `runWorker(worker)` 是核心循环：先跑 `firstTask`，之后 `while (task != null || (task = getTask()) != null)` 不断取任务。
- `getTask()` 在队列空时阻塞：`take()`（核心线程）或 `poll(keepAliveTime)`（非核心线程）；后者超时返回 `null`，Worker 退出。
- 执行前后加锁/解锁，`finally` 走 `processWorkerExit` 清理统计并按需补充 Worker；任务抛异常时线程会退出并由线程池补新线程。

```mermaid
stateDiagram-v2
    [*] --> 创建: addWorker 构造 Worker(firstTask)
    创建 --> 运行: thread.start → runWorker
    运行 --> 取任务: firstTask 执行完毕
    取任务 --> 运行: getTask 取到队列任务
    取任务 --> 等待: 队列空 → take / poll 阻塞
    等待 --> 运行: 新任务入队被唤醒
    等待 --> 销毁: 非核心线程 poll 超时返回 null
    运行 --> 销毁: 任务异常 / runWorker finally 退出
    销毁 --> [*]: processWorkerExit 清理并按需补充 Worker
```

⚠️ **面试高频**：`execute()` 提交的任务抛异常会导致该 Worker 死亡，线程池随后**补一个新 Worker**；`submit()` 的异常被 `FutureTask` 吞入 `outcome`，Worker 不会因此退出。

> 对应代码：`pool/ThreadPoolExecutorDemo.java`

## 5. BlockingQueue 在线程池中的角色

队列决定"任务暂存位置"，也直接决定其他参数是否生效：

| 队列类型 | 容量 | 对参数的影响 | 典型来源 |
| --- | --- | --- | --- |
| `LinkedBlockingQueue()`（无界） | 近似无限 | 任务永远能入队 → `maximumPoolSize` 与 `keepAliveTime` **失效**，线程数停在 core | `newFixedThreadPool` / `newSingleThreadExecutor` |
| `ArrayBlockingQueue(n)`（有界） | 固定 n | 队列满后才会创建非核心线程至 max，再满触发拒绝 | 生产推荐 |
| `LinkedBlockingQueue(n)`（有界） | 固定 n | 同有界语义，链表结构吞吐略有差异 | 可指定容量使用 |
| `SynchronousQueue` | 0（不存任务） | 每个提交必须直接交给线程，来了就扩线程 → 易创建过多线程 | `newCachedThreadPool` |
| `PriorityBlockingQueue` | 无界 | 按优先级出队；与 `DiscardOldestPolicy` 搭配会丢**最高优先级**任务，慎用 | 优先级场景 |

⚠️ **面试高频**：无界队列下提交速度长期大于处理速度，任务堆积会 OOM；有界队列 + 合适拒绝策略才是生产形态。

> 对应代码：`pool/ThreadPoolExecutorDemo.java`（同一批任务对比有界/无界队列下 `getPoolSize()` 的差异）

## 6. 四种拒绝策略与自定义策略

当"线程数已达 max 且队列已满"时触发 `RejectedExecutionHandler`：

| 策略 | 行为 | 适用场景 / 风险 |
| --- | --- | --- |
| `AbortPolicy`（默认） | 抛 `RejectedExecutionException` | 快速失败，调用方必须捕获；适合不能丢任务的场景 |
| `CallerRunsPolicy` | 由**提交者线程**自己运行该任务 | 天然背压：提交变慢，给线程池喘息；但会拖慢业务线程 |
| `DiscardPolicy` | 静默丢弃，无任何通知 | 任务丢失且无感知，仅适合可丢弃的心跳/埋点 |
| `DiscardOldestPolicy` | 丢弃队首最老任务，再重试提交当前任务 | 可能丢关键旧任务；优先级队列下会丢最高优先级 |
| 自定义 | 实现接口：告警、落库、重试、转 MQ | **生产推荐**，保证可追溯与兜底 |

⚠️ **面试高频**：`CallerRunsPolicy` 是唯一"不丢任务且不抛异常"的内建策略，但它的代价是**让提交方线程变慢**，常用于 Web 请求的限流背压。

> 对应代码：`pool/RejectPolicyDemo.java`

## 7. Future 与 FutureTask

| 方法 | 语义 |
| --- | --- |
| `V get()` | 阻塞等待结果；任务异常时抛 `ExecutionException`，被取消时抛 `CancellationException` |
| `V get(timeout, unit)` | 限时等待，超时抛 `TimeoutException`（**不取消任务**） |
| `boolean cancel(boolean mayInterruptIfRunning)` | `true` 尝试中断运行中任务；`false` 只取消未开始的任务 |
| `boolean isDone()` | 非阻塞查询是否完成（含正常完成、异常、取消） |
| `boolean isCancelled()` | 是否被成功取消 |

- `FutureTask` 同时实现 `Runnable` 与 `Future`，既能交给线程池 `submit`，也能直接 `new Thread(futureTask).start()`。
- 状态流转：`NEW → COMPLETING → NORMAL / EXCEPTIONAL`，取消则 `NEW → CANCELLED / INTERRUPTING → INTERRUPTED`。

⚠️ **面试高频**：`cancel(true)` 只是**发出中断请求**，任务是否退出取决于任务代码是否检查中断标志；`get()` 超时也只是调用方提前返回，后台任务仍在跑。

> 对应代码：`pool/FutureDemo.java`

## 8. CompletableFuture 异步编排

`CompletableFuture = Future + CompletionStage`，把"阻塞 get"变为"完成即回调"。

| 类别 | 常用方法 | 说明 |
| --- | --- | --- |
| 启动 | `supplyAsync(Supplier)` / `runAsync(Runnable)` | 有返回值 / 无返回值；不传 Executor 时用 `ForkJoinPool.commonPool()` |
| 串行转换 | `thenApply(Function)` | 接收上一步结果并转换成新结果 |
| 消费 | `thenAccept(Consumer)` / `thenRun(Runnable)` | 消费结果 / 不关心结果，返回 `CompletableFuture<Void>` |
| 扁平化 | `thenCompose(Function<T, CompletionStage<U>>)` | 类似 `flatMap`，避免嵌套 Future |
| 并行组合 | `thenCombine(other, BiFunction)` | 两阶段都完成后合并结果 |
| 异常处理 | `exceptionally` / `handle` / `whenComplete` | 异常兜底 / 统一处理结果+异常 / 只做副作用不改结果 |
| 聚合 | `allOf(...)` / `anyOf(...)` | 全部完成 / 任一完成；allOf 本身无结果，需逐个 `join()` |
| 终结 | `join()` / `get()` | join 不抛受检异常（抛 `CompletionException`） |

典型链式编排：

```java
CompletableFuture<Integer> cf = CompletableFuture
        .supplyAsync(() -> loadFromDb(), pool)     // 异步取数
        .thenApply(v -> enrich(v))                 // 转换
        .exceptionally(ex -> fallbackValue());     // 异常兜底
cf.thenAccept(v -> sendToClient(v));               // 非阻塞消费
```

⚠️ **面试高频**：`thenApply/thenAccept` 系列默认在上一步完成的**同一线程**执行；若指定 `...Async` 版本则交给线程池。生产建议**显式传入自定义 Executor**，避免污染 commonPool。

> 对应代码：`pool/CompletableFutureDemo.java`

## 9. 线程池参数调优

`Ncpu = Runtime.getRuntime().availableProcessors()`；核心经验公式：

| 场景 | 公式 | 说明 |
| --- | --- | --- |
| CPU 密集型 | `Ncpu` 或 `Ncpu + 1` | 线程过多只会增加上下文切换；+1 用于抵消偶发缺页/暂停 |
| IO 密集型 | `2 × Ncpu`（经验起点） | 大部分时间在等 IO，可多开线程掩盖等待 |
| 通用估算 | `Ncpu × (1 + WT / ST)` | `WT`=等待时间，`ST`=计算时间；比值越大线程越多 |
| 混合任务 | 拆分不同线程池 | 按任务特性隔离，避免互相拖累 |

**实测思路**：

1. 以公式为起点设定 `corePoolSize`，`max` 设为 `core` 的 1.5～2 倍或按峰值突发量估算。
2. 用有界队列 + 监控指标（`getActiveCount`、`getQueue().size()`、任务排队耗时）做压测。
3. 观察 CPU 利用率与吞吐：CPU 没打满且队列常空 → 可加线程；CPU 100% 且上下文切换高 → 应减线程。
4. 逐步调参直至吞吐/延迟达标，并设置拒绝策略与告警兜底。

⚠️ **面试高频**：不要背死公式——`2*Ncpu` 只是经验起点，真实值要靠"公式估算 + 压测验证"，并关注队列积压与拒绝次数。

> 对应代码：`pool/ThreadPoolMonitorDemo.java`（采集监控指标用于调参）

## 10. 监控与优雅关闭

**关闭方式对比**：

| 方法 | 新任务 | 已提交任务 | 正在执行的任务 | 返回值 |
| --- | --- | --- | --- | --- |
| `shutdown()` | 拒绝 | 继续执行完 | 不中断 | `void` |
| `shutdownNow()` | 拒绝 | 不执行，返回未执行任务列表 | `interrupt()` 尝试中断 | `List<Runnable>` |

- `awaitTermination(timeout, unit)`：阻塞等待线程池进入 `TERMINATED`，用于确认关闭完成；常与 `shutdown()` 搭配。
- 监控指标：`getPoolSize()`、`getActiveCount()`、`getQueue().size()`、`getCompletedTaskCount()`、`getTaskCount()`、`isShutdown()`、`isTerminated()`。
- 自定义 `ThreadFactory` 统一命名（如 `order-pool-1`），是生产可观测性的基本要求；也可设置守护线程与 UncaughtExceptionHandler。
- 推荐关闭模板：`shutdown()` → `awaitTermination()` → 超时再 `shutdownNow()`。

⚠️ **面试高频**：线程池不会自动关闭，非守护线程会阻止 JVM 退出；示例/应用退出前必须显式关闭，且**任务代码要响应中断**，`shutdownNow()` 才能真正生效。

> 对应代码：`pool/ThreadPoolMonitorDemo.java`、`pool/ExecuteVsSubmitDemo.java`

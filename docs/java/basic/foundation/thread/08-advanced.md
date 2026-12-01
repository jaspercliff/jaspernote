---
sidebar_position: 8
---

# 第八阶段 · 高级并发与 JVM

> 前七个阶段解决"**写对**并发"，本阶段解决"并发**跑得快**、出问题**查得出**"。
> 主线：分治与工作窃取 → 虚拟线程 → 结构化并发 → 可观测性（Thread Dump / JFR）→ 死锁与性能。

## 1. ForkJoinPool 与分治思想

**分治（Divide and Conquer）**：把大任务递归拆成子任务，并行执行后合并结果。适合可拆分的 CPU 密集型计算（求和、排序、矩阵、并行流）。

ForkJoinPool 与 ThreadPoolExecutor 的定位差异：

| 维度 | ThreadPoolExecutor | ForkJoinPool |
| --- | --- | --- |
| 任务队列 | 所有线程共享一个阻塞队列 | 每个工作线程一个双端队列（deque） |
| 任务类型 | 独立任务为主 | 可拆分任务（fork/join） |
| 调度 | 中心化取任务，竞争集中 | 工作窃取，竞争分散 |
| 适用 | 通用异步、IO 任务 | CPU 密集型分治计算 |
| 默认线程数 | 自定义 | CPU 核数（parallelism） |

**两个核心动作**：

- `fork()`：把子任务**异步**提交到当前线程队列，立即返回，不阻塞。
- `join()`：阻塞等待结果；若目标任务已被别的线程窃取，当前线程会**帮忙执行**被窃取链上的任务，而不是空等。
- `compute()`：在当前线程**同步**执行并返回结果——与 fork 的关键区别是"是否换线程/是否阻塞等待"。

**两类任务**：

```plantuml
@startuml
abstract class ForkJoinTask<V> {
  +fork(): ForkJoinTask<V>
  +join(): V
  +compute(): V
  +invoke(): V
}
abstract class RecursiveTask<V>
abstract class RecursiveAction
class SumTask
class IncrementAction
class ForkJoinPool {
  +invoke(task: ForkJoinTask<T>): T
  +getStealCount(): long
}
ForkJoinTask <|-- RecursiveTask
ForkJoinTask <|-- RecursiveAction
RecursiveTask <|-- SumTask
RecursiveAction <|-- IncrementAction
ForkJoinPool ..> ForkJoinTask : submit / invoke
@enduml
```

- `RecursiveTask<V>`：有返回值，`compute()` 返回 V；`SumTask` 分治求和。
- `RecursiveAction`：无返回值，`compute()` 返回 void；`IncrementAction` 并行数组自增。
- 递归拆分的终止条件必须是**任务粒度阈值**（如区间长度小于 THRESHOLD 就直接算），否则无限拆分。

⚠️ **面试/实战高频**：
- `parallelStream()` 和未指定线程池的 `CompletableFuture` 默认共用**同一个 commonPool**。若某个模块用 commonPool 跑慢 IO（查库、RPC），会把公共池占满，导致其他模块也被拖垮。生产环境务必给耗时任务**指定独立线程池**。
- commonPool 默认线程数是 `CPU 核数 - 1`，专门匹配 CPU 密集计算；用它跑 IO 密集任务会线程饥饿。
- fork 出去的任务别忘了 join；异常在 `join()` 处重新抛出。

> 对应代码：`advanced/ForkJoinPoolDemo.java`（含 RecursiveTask 求和、RecursiveAction 自增、pool 指标打印）

## 2. Work Stealing 工作窃取

工作窃取是 ForkJoinPool 的调度核心：**每个工作线程维护自己的双端队列，自己从头部取任务；队列空了就从其他线程队列的尾部"偷"任务**。

```mermaid
flowchart LR
    subgraph P[ForkJoinPool]
        W1[工作线程 W1]
        W2[工作线程 W2]
        Q1[(双端队列 Q1<br/>A / B / C)]
        Q2[(双端队列 Q2<br/>空)]
    end
    W1 -->|"头部 pop：自己执行"| Q1
    Q1 -->|"拆出的子任务 push 到尾部"| W1
    W2 -.->|"空闲：从 Q1 尾部 steal"| Q1
```

**为什么头尾分离**：

- 工作线程从**头部**取（最老的、通常粒度最大的任务），窃取者从**尾部**取（最新拆出的任务）。
- 两端操作减少线程间的队列竞争；窃取大任务还能减少后续再次窃取的通信次数。
- 当某线程因 IO 或锁等待而"卡住"时，它的队列任务会被其他线程接手，**提高 CPU 利用率**。

**如何观察**：ForkJoinPool 提供 `getStealCount()`（累计窃取次数）、`getParallelism()`、`getActiveThreadCount()`、`getQueuedTaskCount()`。demo 中 `stealCount` 大于 0 即说明实际发生了窃取；若始终为 0 通常是任务粒度太细或并行度不够，**不代表机制不存在**。

⚠️ 工作窃取适合**任务可独立拆分、无强顺序依赖**的场景；若任务间频繁共享可变状态，窃取的收益会被同步开销抵消。

> 对应代码：`advanced/ForkJoinPoolDemo.java`（`printPoolMetrics`）

## 3. Java 21 虚拟线程（Virtual Threads）

虚拟线程在 **JDK 21 正式发布（JEP 444）**，可直接使用，无需 `--enable-preview`。

**背景**：传统平台线程与 OS 内核线程 **1:1 映射**，创建需预留 MB 级栈、切换涉及系统调用。高并发 IO 场景下线程数很快耗尽，过去只能靠线程池（调参困难）或响应式编程（调试困难）缓解。

**模型**：虚拟线程由 JVM 调度，采用 **M:N** 映射——大量虚拟线程（M）挂载在少量平台线程（Carrier Thread，N）上。

```mermaid
flowchart LR
    subgraph VT[海量虚拟线程 M]
        V1[虚拟线程 V1]
        V2[虚拟线程 V2]
        V3[虚拟线程 V3]
    end
    subgraph S[JVM 调度器 ForkJoinPool]
        FJ[(调度队列)]
    end
    subgraph CT[少量载体线程 N]
        C1[Carrier-1]
        C2[Carrier-2]
    end
    V1 -->|"mount 挂载"| C1
    V2 -->|"mount 挂载"| C2
    V3 -->|"排队等待挂载"| FJ
    V1 -.->|"IO 阻塞 → unmount 卸载，状态存入堆"| FJ
    FJ -.->|"IO 完成 → 重新挂载"| C2
```

**挂载 / 卸载**：

1. **Mount**：JVM 把虚拟线程分配给一个载体线程执行。
2. **Unmount**：遇到 `Thread.sleep()`、阻塞 IO 时，虚拟线程状态保存到堆内存并让出载体线程，载体线程立即执行别的虚拟线程。
3. **Remount**：IO 完成后，调度器把保存的状态重新挂载到任意可用载体线程上继续。

**类关系**：

```plantuml
@startuml
class Thread {
  +ofVirtual(): Builder.OfVirtual
  +startVirtualThread(task): Thread
  +isVirtual(): boolean
}
interface ExecutorService <<AutoCloseable>>
class VirtualThread
class VirtualThreadPerTaskExecutor
class CarrierThread <<平台线程>>
class ForkJoinPool
Thread <|-- VirtualThread
Thread <|-- CarrierThread
ExecutorService <|.. VirtualThreadPerTaskExecutor
VirtualThreadPerTaskExecutor ..> VirtualThread : 每任务创建一个
ForkJoinPool --> CarrierThread : 作为载体池
VirtualThread ..> CarrierThread : mount / unmount
@enduml
```

**三种常用创建方式**：

```java
// 1）最简单：启动一个虚拟线程
Thread vt = Thread.startVirtualThread(() -> System.out.println("hello"));

// 2）可配置名称、unstarted 后再 start
Thread named = Thread.ofVirtual().name("vt-", 0).unstarted(task);
named.start();

// 3）生产推荐：每个任务一个虚拟线程，用 try-with-resources 自动关闭
try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
    executor.submit(task);
} // close() 会 shutdown 并等待所有任务完成
```

**对比**：

| 维度 | 平台线程 | 虚拟线程 |
| --- | --- | --- |
| 映射 | 1:1 绑定内核线程 | M:N，JVM 调度 |
| 栈 | 固定、MB 级、不可扩容 | 初始几百字节，按需增长 |
| 创建成本 | 高（系统调用） | 极低（可创建百万级） |
| 阻塞 IO | 载体/线程被占住 | 自动卸载，载体线程复用 |
| 默认值 | 由线程池管理 | 守护线程、NORMAL 优先级 |
| 适用 | CPU 密集型 | **IO 密集型**（DB/HTTP/文件） |

⚠️ **面试/实战高频**：
- **不要池化虚拟线程**。虚拟线程廉价且生命周期短，正确姿势是"一个并发任务一个虚拟线程"；池化反而会剥夺其弹性并引入排队。需要限流时限的是**业务并发**（Semaphore），不是线程本身。
- 虚拟线程**不提升单次计算速度**，提升的是**并发吞吐**；CPU 密集型任务用虚拟线程没有收益。
- **Pinning（钉住）**：在 `synchronized` 块/方法内或执行 native 方法时发生阻塞，虚拟线程无法卸载，会占住载体线程。高并发 IO 代码应优先用 `ReentrantLock`；JDK 21 之后该限制在持续改善。
- `ThreadLocal` 在百万级虚拟线程下内存风险会被放大；谨慎使用，必要时用 ScopedValue（JDK 25 正式）。
- 虚拟线程默认是守护线程，主线程结束不会等待它——需要用 `join()` 或执行器的 `close()` 保证完成。

> 对应代码：`advanced/VirtualThreadDemo.java`

## 4. 结构化并发（Structured Concurrency，预览特性）

**结构化并发**把一组并发子任务当作一个"工作单元"管理：生命周期被限定在同一个作用域内，作用域退出时所有子任务都被保证完成或取消，异常能跨任务传播——避免"任务泄漏""忘记取消""异常丢失"等手写并发的常见坑。

API 形态（以 JDK 21 预览版为例）：

```java
// 预览 API：编译/运行需 --enable-preview
try (var scope = StructuredTaskScope.open()) {
    var user = scope.fork(() -> findUser(id));     // 子任务 1
    var order = scope.fork(() -> loadOrder(id));   // 子任务 2
    scope.join();                                   // 等待全部子任务
    return new Response(user.get(), order.get());
} // scope.close() 保证所有子任务被取消/等待，不会泄漏
```

**版本演进（全部为预览特性）**：

| JDK 版本 | JEP | 状态 | 关键变化 |
| --- | --- | --- | --- |
| 21 | JEP 453 | **第一次预览** | 引入 `StructuredTaskScope`、`ShutdownOnFailure`、`ShutdownOnSuccess` |
| 22 | JEP 462 | **第二次预览** | API 微调，fork/join 语义细化 |
| 23 | JEP 477 | **第三次预览** | 进一步简化与增强 |
| 24 | JEP 489 | **第四次预览** | 引入 `StructuredTaskScope.open()` 与可配置 joiner |
| 25 | 持续演进 | **预览** | 与 ScopedValue 等协同，仍未转正 |

⚠️ **版本准确性**：结构化并发在 JDK 21~25 **始终是预览特性**，API 在版本间有破坏性变化。
- 在 Java 21 源码中使用它会**编译失败**，必须显式开启 `--enable-preview`（编译和运行都要加），且预览特性不保证跨版本兼容。
- 因此本阶段只写笔记讲解，**不提供参与编译的 Java 源码文件**。
- 生产环境等正式版（JEP 转正）后再引入；当前可用 `ExecutorService + try-with-resources + CompletableFuture` 手动实现类似语义。

## 5. Thread Dump 分析与线程状态

**线程转储（Thread Dump）**是某一时刻 JVM 所有线程状态的快照，用于排查死锁、CPU 飙高、线程堆积、假死。

**获取方式**：

```bash
# 命令行（最常用）
jstack <pid>                  # 打印线程快照
jcmd <pid> Thread.print       # 等价方式，JDK 7+ 推荐
jstack -l <pid>               # 附加锁信息

# 排查 CPU 100% 的标准流程
top                           # 找高 CPU 进程 PID
top -H -p <pid>               # 找高 CPU 线程 TID
# 把 TID 转 16 进制，在 jstack 输出里定位对应线程栈（JDK 17+ 输出已带 nid/ tid，更易匹配）
```

**程序内获取**：`ManagementFactory.getThreadMXBean().dumpAllThreads(true, true)`，返回 `ThreadInfo[]`（含锁监视器与同步器信息）。

**转储中重点看状态**：

| 状态 | 含义 | 转储关键词 | 关注点 |
| --- | --- | --- | --- |
| BLOCKED | 等 synchronized 监视器锁 | `waiting to lock` / `locked by` | 谁持锁不放、锁竞争 |
| WAITING | 无限期等待条件 | `parking to wait for` / `waiting on` | 谁该唤醒它、是否漏 notify |
| TIMED_WAITING | 限时等待 | `sleeping` / `waiting on condition` | 超时设置是否合理 |
| RUNNABLE | 执行中或等 CPU | 停在具体业务栈帧 | 大量 RUNNABLE 可能是 CPU 瓶颈 |

```mermaid
stateDiagram-v2
    [*] --> RUNNABLE
    RUNNABLE --> BLOCKED: 竞争 synchronized 监视器
    BLOCKED --> RUNNABLE: 获得监视器锁
    RUNNABLE --> WAITING: wait / park / join
    WAITING --> RUNNABLE: notify / unpark
    RUNNABLE --> TIMED_WAITING: sleep(t) / wait(t)
    TIMED_WAITING --> RUNNABLE: 超时或被唤醒
```

⚠️ **面试/实战高频**：
- **BLOCKED 与 WAITING 的区别**：BLOCKED 是"进不了 synchronized 门口"；WAITING 是"已经进了门但主动让出等条件"，两者诊断方向完全不同。
- `jstack` 是**单次快照**，偶发问题要连续抓几次（或配合 JFR）；一次快照看不到时序。
- 看到 `waiting to lock <0x...>` 和 `locked by ...` 成对出现，配合 `findDeadlockedThreads` 可还原等待环。
- 大量线程停在 `ForkJoinPool.commonPool` 的同一个 IO 栈，说明公共池被 IO 任务占满。

> 对应代码：`advanced/ThreadDumpDemo.java`（构造各状态线程并用 ThreadMXBean 打印字段）

## 6. 死锁排查与规避

**死锁的四个必要条件（缺一不可）**：

1. **互斥**：资源一次只能被一个线程占用。
2. **请求保持**：持有资源的同时请求新资源，且不释放已有的。
3. **不可剥夺**：已获得的资源不能被强行抢占。
4. **循环等待**：存在线程—资源的环形等待链。

```mermaid
flowchart LR
    T1[线程 T1] -->|"请求 / 等待"| LB[锁 B]
    LB -->|"被持有"| T2[线程 T2]
    T2 -->|"请求 / 等待"| LA[锁 A]
    LA -->|"被持有"| T1
```

**检测手段**：

```java
ThreadMXBean bean = ManagementFactory.getThreadMXBean();
long[] ids = bean.findDeadlockedThreads();  // 检测监视器 + 可拥有同步器构成的环
for (ThreadInfo info : bean.getThreadInfo(ids, true, true)) {
    // info.getLockName() / getLockOwnerName() → 还原"谁等谁"
}
```

命令行：`jstack <pid>` 检测到死锁时会直接输出 `Found one Java-level deadlock:` 并打印环。

**规避策略**：

| 策略 | 破坏的条件 | 做法 |
| --- | --- | --- |
| 按序加锁 | 循环等待 | 全局定义锁顺序，所有线程按同一顺序获取 |
| tryLock 超时 | 请求保持 | 拿不到就释放已持有的锁、回退重试 |
| 缩小锁粒度 | 互斥范围 | 只锁真正共享的数据，避免锁住整个流程 |
| 避免持锁调用外部 | 请求保持 | 锁内不调用 DB/RPC/回调等可能阻塞的代码 |
| 死锁检测 + 恢复 | 兜底 | 定时 `findDeadlockedThreads`，发现后中断/重启任务 |

⚠️ **面试/实战高频**：
- `synchronized` 死锁**无法被 interrupt 唤醒**，`Thread.stop()` 已废弃——预防远比事后恢复重要。
- `tryLock(timeout)` 必须放在 `try/finally` 里 `unlock()`，否则锁泄漏。
- 排查线上死锁时先用 jstack 拿到现场，再改代码；不要直接重启，否则证据丢失。
- 死锁 demo 中把死锁线程设为**守护线程**，保证 JVM 仍能正常退出；也可用 `jstack` 在运行时观察。

> 对应代码：`advanced/DeadlockDetectDemo.java`（findDeadlockedThreads 检测 + 按序加锁 + tryLock 超时三种规避）

## 7. JFR 与 JMC

**JFR（JDK Flight Recorder）**是内建在 JVM 中的**低开销事件记录器**，像飞机的黑匣子，持续记录 JVM 与应用的运行事件；**JMC（JDK Mission Control）**是分析 JFR 录制文件的图形化工具。

**何时用 JFR**：

- 线上偶发问题（卡顿、GC 长暂停、锁竞争）——jstack 是单点快照，JFR 是**时间序列**，能看到"什么时候发生、持续多久、谁在参与"。
- 性能回归对比、容量评估、无侵入持续诊断（默认开销约 1%~2%，生产可长期开启）。

**常用命令**：

```bash
# 启动时开启
java -XX:StartFlightRecording=duration=60s,filename=app.jfr,settings=profile -jar app.jar

# 运行时动态开启
jcmd <pid> JFR.start name=rec settings=profile duration=60s filename=rec.jfr
jcmd <pid> JFR.check                       # 查看录制状态
jcmd <pid> JFR.dump name=rec filename=snap.jfr  # 导出当前片段
jcmd <pid> JFR.stop name=rec

# 用 JMC 打开 rec.jfr 分析
```

**事件类型**：

- **JDK 内置事件**：`ThreadStart`/`ThreadEnd`、`MonitorEnter`/`MonitorWait`、`JavaException`、`GarbageCollection`/`GCPhasePause`、`ExecutionSample`（方法采样）、`SocketRead`/`SocketWrite`、`FileRead`/`FileWrite` 等。
- **自定义事件**：继承 `jdk.jfr.Event`，用 `@Label`/`@Description` 标注字段，运行时 `event.commit()`；通过 `.jfc` 配置文件开关事件。

⚠️ 默认 `default` 配置采样较少；分析 CPU 热点要用 `settings=profile` 开启方法采样。模块化项目使用 `jdk.jfr` 需在 `module-info.java` 中 `requires jdk.jfr`（普通classpath项目无需额外依赖）。

> 本节以概念与命令讲解为主；`jdk.jfr` 自定义事件 demo 可在需要时补充。

## 8. 并发性能分析

**三个核心指标**：

| 指标 | 含义 | 观测方式 |
| --- | --- | --- |
| 吞吐量 | 单位时间完成的请求/任务数 | 压测 QPS/TPS、JFR 事件计数 |
| 延迟 | 单个请求耗时 | P50/P95/P99，而非平均值 |
| 竞争 | 锁/资源争用程度 | 锁持有时间、上下文切换、等待线程数、JFR `JavaMonitorEnter` |

**分析思路**：

1. **先量后优**：用数据定位瓶颈，不靠猜测；区分 CPU 密集型（线程数≈核数）与 IO 密集型（可用虚拟线程放大并发）。
2. **Amdahl 定律**：加速比受限于串行部分；盲目加线程收益递减。
3. **看等待链**：大量 BLOCKED → 锁竞争；大量 WAITING 且栈停在 IO → 下游慢；大量 RUNNABLE 且栈停在计算 → CPU 瓶颈。
4. **基准测试要规范**：微基准用 JMH，避免用裸 `System.nanoTime()` 循环（JIT 预热、死代码消除、测量开销都会污染结果）。

**常见性能陷阱**：

| 陷阱 | 现象 | 对策 |
| --- | --- | --- |
| 锁粒度过粗 | 线程多但几乎串行 | 减小临界区、分段锁、无锁结构 |
| 线程数远超核数（CPU 密集） | 上下文切换开销大 | 线程数控制在核数附近 |
| commonPool 被 IO 占满 | 无关模块一起变慢 | 为 IO 任务指定独立线程池 |
| 伪共享 False Sharing | 不同线程改同一缓存行的相邻变量 | 填充/缓存行对齐（`@Contended`） |
| 虚拟线程 pinning | 载体线程被占，吞吐不升 | 避免在 synchronized 内阻塞 |
| 池化虚拟线程 | 弹性丧失、排队 | 每任务一虚拟线程，用 Semaphore 限流 |
| 锁护送 Convoy | 持有锁线程被挂起，队列排队 | 缩短持锁时间、避免锁内阻塞 |

⚠️ **面试/实战高频**："线程数是不是越多越好"——答：CPU 密集≈核数，IO 密集可用虚拟线程大幅提高并发，但受限于下游容量；线程过多只会增加上下文切换与内存开销。

## 阶段总结

```mermaid
flowchart LR
    A[分治 ForkJoin] --> B[Work Stealing 提利用率]
    B --> C[虚拟线程 解 IO 并发]
    C --> D[结构化并发 管生命周期]
    D --> E[Thread Dump / JFR 可观测]
    E --> F[死锁规避 + 性能调优]
```

- 想拆分并行计算 → ForkJoinPool；想提 IO 并发 → 虚拟线程。
- 并发写对了 → 用 Thread Dump / JFR 验证跑得对不对、快不快。
- 出问题先抓现场（jstack / JFR），再谈修复；死锁靠设计预防，不靠事后抢救。

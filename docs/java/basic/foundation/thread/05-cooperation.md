---
sidebar_position: 5
---

# 第五阶段 · 线程协作与并发工具

锁解决的是「互斥」，协作工具解决的是「**等待与通知**」：一个线程需要等某个条件成立再继续，另一个线程负责把条件改成成立并通知它。

本阶段从最底层的 `wait/notify` 出发，到 Lock 体系里的 `Condition`，再到 JUC 四大同步工具（CountDownLatch / CyclicBarrier / Semaphore / Exchanger），最后落到阻塞原语 `LockSupport` 和一切并发工具的基石 `AQS`。

## 1. wait / notify / notifyAll

三者是 `java.lang.Object` 的 **final 方法**，只能在 `synchronized` 代码块/方法中、已持有该对象监视器时调用，否则抛 `IllegalMonitorStateException`。

| 方法 | 作用 | 关键语义 |
| --- | --- | --- |
| `wait()` | 当前线程等待 | **释放锁**，进入 WaitSet；被唤醒后回到 EntryList 重新竞争锁 |
| `wait(timeout)` | 限时等待 | 超时自动返回，避免永久挂起 |
| `notify()` | 唤醒一个等待者 | **随机**唤醒 WaitSet 中一个线程；不释放锁 |
| `notifyAll()` | 唤醒全部等待者 | 全部回到 EntryList 重新竞争锁 |

经典协作流程（生产者-消费者）：

```mermaid
sequenceDiagram
    participant C as 消费者线程
    participant M as 共享对象 Monitor
    participant P as 生产者线程

    C->>M: synchronized 进入，while 条件不满足
    M-->>C: wait 释放锁，进入 WaitSet 等待
    P->>M: synchronized 进入，写入共享数据
    P->>M: notifyAll 唤醒全部等待者
    M-->>C: 回到 EntryList 重新竞争锁
    C->>M: 拿到锁后 while 再次检查条件
    C->>M: 取走数据并 notifyAll 唤醒生产者
```

⚠️ **高频面试点**：

1. **必须放在 while 里，不能放 if**。被唤醒后条件可能已被其他线程再次改变；还可能存在**虚假唤醒**（JVM 允许无通知地唤醒线程）。`while` 保证醒来后重新检查条件。
2. **wait 释放锁，notify 不释放锁**。notify 只是把线程从 WaitSet 移到 EntryList，真正释放锁要等同步块执行完。
3. **notify 只随机唤醒一个**，无法指定；多数场景应优先用 `notifyAll()`，否则被唤醒的不是目标线程时会导致「信号丢失」式死锁。
4. `wait()` 的底层队列是 **WaitSet（等待队列）**，等的是**条件**；synchronized 竞争失败的线程进的是 **EntryList（同步队列）**，等的是**锁**。二者完全不同。

### wait vs sleep

| 维度 | `wait()` | `sleep()` |
| --- | --- | --- |
| 所属类 | `Object` | `Thread`（静态方法） |
| 使用前提 | **必须**在 synchronized 内 | 任意位置 |
| 是否释放锁 | **释放** | **不释放** |
| 唤醒方式 | `notify/notifyAll` 或超时 | 超时自动醒 |
| 中断响应 | 抛 `InterruptedException` 并清除标记 | 抛 `InterruptedException` 并清除标记 |
| 线程状态 | WAITING / TIMED_WAITING | TIMED_WAITING |

> 对应代码：`cooperation/WaitNotifyDemo.java`（有界缓冲区 + 1 生产者 2 消费者；所有 wait 带超时兜底）

## 2. Condition 精准唤醒

`Condition` 是 JUC 对 `wait/notify` 的替代，由 `ReentrantLock.newCondition()` 创建，底层依赖 AQS 的 `ConditionObject`。

- `await()` ↔ `wait()`：释放锁并等待，被唤醒后重新竞争锁。
- `signal()` ↔ `notify()`：唤醒一个等待者。
- `signalAll()` ↔ `notifyAll()`：唤醒全部等待者。
- 同样要求**持有锁**才能调用，同样需要用 `while` 检查条件，同样支持带超时的 `await(timeout, unit)`。

⚠️ **核心价值是「精准唤醒」**：一把 `ReentrantLock` 可以创建多个 Condition，每个 Condition 有**独立的等待队列**。例如 `notFull` 队列只放生产者，`notEmpty` 队列只放消费者；`notEmpty.signalAll()` 只会唤醒消费者，不会像 `notifyAll` 那样把生产者也一锅端地唤醒。

| 维度 | wait / notify | Condition |
| --- | --- | --- |
| 依赖的锁 | synchronized 内置锁 | `ReentrantLock`（可中断、可超时、可公平） |
| 等待队列 | 一个对象只有一个 WaitSet | 一把锁可建多个 Condition，队列相互独立 |
| 唤醒精度 | 随机唤醒，无法分组 | `signal/signalAll` 只作用于本 Condition 队列 |
| 中断 | 支持 | `await()` 支持，`lock.lockInterruptibly()` 也支持 |

> 对应代码：`cooperation/ConditionDemo.java`（notFull / notEmpty 双 Condition 生产消费）

## 3. CountDownLatch 一次性计数器

内部基于 **AQS 共享模式**：构造时给定计数 `N`（写入 `state`），每次 `countDown()` 用 CAS 把 state 减 1；state 归零后唤醒所有在 `await()` 上排队的线程。

```mermaid
flowchart TD
    A["new CountDownLatch(N)"] --> B["AQS state = N"]
    B --> C["工作线程调用 countDown()<br/>CAS 将 state 减 1"]
    C --> D{"state 归零？"}
    D -->|否，继续等待| C
    D -->|是| E["unpark 所有 await 等待线程"]
    E --> F["await() 返回，主线程继续向下执行"]
```

⚠️ **高频面试点**：

- **一次性**：count 归零后不能再重置，再调用 `await()` 会立即返回。需要复用用 `CyclicBarrier`。
- `countDown()` 必须放在 **`finally`** 里，否则某个任务抛异常会让主线程永久等待。
- `await(timeout, unit)` 返回 `boolean`，可用于超时降级；生产代码不要裸调无参 `await()`。
- 两个经典用法：**一等多**（主线程等 N 个任务完成）、**发令枪**（计数为 1 的 latch 让 N 个任务同时起跑）。

> 对应代码：`cooperation/CountDownLatchDemo.java`（startGate 发令枪 + doneLatch 汇总等待）

## 4. CyclicBarrier 可复用屏障

让一组线程**互相等待**，直到所有线程都到达屏障点才一起放行；最后一个到达的线程会先执行构造时传入的 **barrierAction（屏障动作）**，再打开屏障。放行后自动重置，可循环使用。

```mermaid
flowchart LR
    A["线程 A/B/C 各自执行阶段任务"] --> B["调用 barrier.await()<br/>计数减 1 并挂起"]
    B --> C{"所有线程都到达？ parties 归零"}
    C -->|否| B
    C -->|是| D["最后一个到达的线程执行 barrierAction"]
    D --> E["打开屏障，唤醒全部线程"]
    E --> F["计数重置为 parties<br/>进入下一阶段复用"]
```

⚠️ **高频面试点**：

- **可复用**是它和 CountDownLatch 的本质区别；适合「多阶段并行计算，每阶段结束汇总」。
- **barrierAction 由最后一个到达的线程执行**，且在执行时其他线程仍被阻塞；动作结束后才一起放行。
- **屏障破损（broken）**：任一等待线程被中断或超时，所有等待者都会收到 `BrokenBarrierException`，屏障需 `reset()` 才能再用。
- `await()` 返回 int 表示「自己是第几个到达的」，0 代表最后一个（可执行汇总）。

> 对应代码：`cooperation/CyclicBarrierDemo.java`（3 个 worker 连跑 2 阶段，屏障动作执行 2 次）

## 5. Semaphore 信号量限流

信号量维护一组许可（permits）：`acquire()` 消费一个许可，许可为 0 时线程进入 AQS **共享队列**排队；`release()` 归还许可并唤醒等待者。本质是「限流阀门」，典型场景：数据库连接池、停车位、接口并发配额。

```mermaid
flowchart TD
    A["new Semaphore(permits, fair)"] --> B["AQS state = permits"]
    B --> C["acquire() / tryAcquire()<br/>CAS 将 state 减 1"]
    C --> D{"state > 0？"}
    D -->|是| E["获得许可，访问受限资源"]
    D -->|否| F["入 AQS 共享队列，park 阻塞"]
    G["release() 归还许可<br/>CAS 将 state 加 1"] --> H["唤醒队首等待线程"]
    H --> C
    E --> G
```

**公平性**：

- `new Semaphore(permits, true)`：公平模式，按等待先后 **FIFO** 发放许可，由 AQS 的 `hasQueuedPredecessors()` 判断是否有前驱在排队；吞吐略低但不会饥饿。
- `new Semaphore(permits)`：默认**非公平**模式，后来线程可「插队」抢许可；吞吐更高，但极端情况下可能造成线程长期饥饿。

⚠️ **高频面试点**：

- `release()` 必须放在 `finally`，否则许可泄漏会让后续线程永久阻塞。
- `new Semaphore(0)` 可用作「异步事件信号」：先 `await` 阻塞，事件回调里 `release` 放行。
- `tryAcquire(timeout, unit)` 返回 boolean，适合做超时降级，避免无限等待。
- Semaphore 与 `synchronized` 的区别：Semaphore 不绑定对象监视器、可指定许可数、可中断/超时、可公平。

> 对应代码：`cooperation/SemaphoreDemo.java`（3 许可限制 8 线程并发，实测峰值并发）

## 6. Exchanger 两线程数据交换

`Exchanger<V>` 提供一个**同步点**：两个线程各自调用 `exchange(data)` 交出数据，第二个线程到达时两者数据互换并各自返回。它**只能成对使用**，但对象可以**反复交换**。

```mermaid
sequenceDiagram
    participant A as 线程 A
    participant E as Exchanger 同步点
    participant B as 线程 B

    A->>E: exchange(数据 A)，等待搭档
    B->>E: exchange(数据 B)，到达即配对
    E-->>A: 返回数据 B
    E-->>B: 返回数据 A
    Note over A,B: 可重复进行下一轮交换
```

典型场景：遗传算法交换染色体、流水线两 worker 交换中间产物、双缓冲区的填充/消费角色互换。

⚠️ 若搭档线程不到达，`exchange()` 会一直阻塞；生产代码应使用 `exchange(data, timeout, unit)` 并设置超时。

> 对应代码：`cooperation/ExchangerDemo.java`（两线程连续交换 3 轮）

## 7. LockSupport 阻塞原语

`LockSupport` 是 `park/unpark` 的封装，是 AQS 和所有 JUC 锁的底层阻塞原语。每个线程关联一个**许可（permit）**。

```mermaid
stateDiagram-v2
    state "无许可" as NoPermit
    state "有许可" as Permit
    [*] --> NoPermit
    NoPermit --> Permit: unpark 发放许可
    Permit --> NoPermit: park 消费许可并立即返回
    NoPermit --> NoPermit: park 阻塞等待
    Permit --> Permit: 重复 unpark 不累积（最多 1 个）
```

**许可语义要点**：

1. **不需要锁**：与 `wait/notify` 不同，park/unpark 可在任意位置调用，不要求持有监视器。
2. **许可最多一个**：连续多次 `unpark` 不会累积，第二次 `park` 仍会阻塞。
3. **先 unpark 后 park 不死锁**：许可会「记账」，线程稍后 park 时直接消费并立即返回——这是与 `wait/notify` 最大的区别（notify 若早于 wait 会丢失信号）。
4. **中断不抛异常**：被中断时 park 立即返回，但**保留中断标记**；`wait` 被中断则抛 `InterruptedException` 并清除标记。
5. **精准唤醒**：`unpark(thread)` 可唤醒指定线程，而 `notify` 只能随机唤醒。
6. `park(Object blocker)` 记录阻塞对象，可用 `getBlocker(thread)` 在线程 dump 中诊断。

| 维度 | `Object.wait()` | `LockSupport.park()` |
| --- | --- | --- |
| 使用前提 | 必须在 synchronized 内 | 任意位置 |
| 是否释放锁 | 释放 | 不涉及锁 |
| 唤醒方式 | notify/notifyAll（随机/全部） | unpark(指定线程) |
| 信号先后 | notify 早于 wait 会**丢失** | 先 unpark 后 park **不会丢失** |
| 中断 | 抛异常、清除标记 | 静默返回、保留标记 |

⚠️ park 也可能**虚假唤醒**（线程调度原因返回），所以通常要放在 `while (条件不成立)` 循环里反复检查。

> 对应代码：`cooperation/LockSupportDemo.java`（基本 park/unpark、先 unpark、许可不累积、中断唤醒四场景）

## 8. AQS 原理与自定义锁

`AbstractQueuedSynchronizer`（AQS）是 JUC 的基石，`ReentrantLock`、`Semaphore`、`CountDownLatch`、`ReentrantReadWriteLock`、`FutureTask` 底层都基于它。

### 8.1 核心模型：state + CLH 队列

- **state**：`volatile int`，由子类定义语义（锁的持有没有、剩余许可数、倒计数值），通过 `getState/setState/compareAndSetState` 读写。
- **CLH 队列**：竞争失败的线程被包装成 Node 挂入一个**FIFO 双向队列**；head 是已获得锁节点的哨兵，tail 指向队尾；**前驱节点负责唤醒后继**，避免全部线程被唤醒的惊群效应。

```mermaid
flowchart TB
    subgraph AQS["AbstractQueuedSynchronizer"]
        S["volatile int state<br/>子类定义语义"]
        H["head 哨兵节点<br/>已获得资源的线程"]
        N1["Node 线程 A<br/>WAITING"]
        N2["Node 线程 B<br/>WAITING"]
        N3["Node 线程 C<br/>WAITING"]
        T["tail 队尾"]
    end
    S -->|"CAS 修改状态"| H
    H <--> N1
    N1 <--> N2
    N2 <--> N3
    N3 <--> T
    T -.->|"新线程入队 CAS tail"| N3
```

### 8.2 两种模式

| 模式 | 钩子方法 | 含义 | 典型实现 |
| --- | --- | --- | --- |
| **独占（Exclusive）** | `tryAcquire` / `tryRelease` | 同一时刻只允许一个线程持有 | `ReentrantLock`、`ReentrantReadWriteLock.WriteLock` |
| **共享（Shared）** | `tryAcquireShared` / `tryReleaseShared` | 多个线程可同时获取 | `Semaphore`、`CountDownLatch`、`ReadLock` |

⚠️ **AQS 是模板方法模式**：`acquire()/release()` 的排队、阻塞、唤醒流程由 AQS 写死，子类只需实现 `tryAcquire()/tryRelease()` 等钩子决定「能不能拿到/释放资源」。自定义同步器时不要覆盖 `acquire()`。

### 8.3 AQS / Condition / Lock 类关系

```plantuml
@startuml
skinparam classAttributeIconSize 0

interface Lock {
  +lock()
  +unlock()
  +tryLock()
  +lockInterruptibly()
}

interface Condition {
  +await()
  +signal()
  +signalAll()
}

abstract class AbstractQueuedSynchronizer {
  +getState()
  +setState(int)
  +compareAndSetState(int,int)
  +acquire(int)
  +release(int)
  +acquireShared(int)
  +releaseShared(int)
  +getQueueLength()
}

class ReentrantLock {
  -sync: Sync
  +lock()
  +unlock()
  +newCondition(): Condition
}

class Sync
class NonfairSync
class FairSync
class ConditionObject
class MyLock {
  +lock()
  +unlock()
}

Lock <|.. ReentrantLock
Lock <|.. MyLock
AbstractQueuedSynchronizer <|-- Sync
Sync <|-- NonfairSync
Sync <|-- FairSync
AbstractQueuedSynchronizer <|-- MyLock
Condition <|.. ConditionObject
ReentrantLock *-- Sync
ReentrantLock o-- ConditionObject : newCondition()

note right of MyLock
  极简独占锁：
  tryAcquire 用 CAS 把 state 0->1
  tryRelease 把 state 复位为 0
  排队与阻塞完全交给 AQS
end note
@enduml
```

### 8.4 极简自定义锁 MyLock

```java
static final class MyLock extends AbstractQueuedSynchronizer {
    @Override
    protected boolean tryAcquire(int arg) {
        return compareAndSetState(0, 1);   // CAS：0 未锁 -> 1 已锁
    }
    @Override
    protected boolean tryRelease(int arg) {
        setState(0);                       // 复位
        return true;                       // true 才会唤醒后继节点
    }
    void lock()   { acquire(1); }
    void unlock() { release(1); }
}
```

⚠️ 这个 `MyLock` 是**不可重入**的极简教学实现：它不记录持有线程，同一线程再次 `lock()` 会把自己阻塞死。生产环境请直接用 `ReentrantLock`。

> 对应代码：`cooperation/AqsMyLockDemo.java`（4 线程各累加 1000 次，用普通 int 验证互斥，并观察 CLH 队列长度）

## 9. 高频对比速查

### 9.1 三种阻塞方式

| 维度 | `wait/notify` | `Condition` | `park/unpark` |
| --- | --- | --- | --- |
| 层次 | Object 内置 | Lock 体系 | 底层原语 |
| 是否需锁 | synchronized 内 | 持有 ReentrantLock | 不需要 |
| 唤醒对象 | 随机/全部 | 按 Condition 精准唤醒 | 指定线程 |
| 许可机制 | 无 | 无 | 有，最多 1 个，可提前发放 |

### 9.2 三大同步工具

| 维度 | CountDownLatch | CyclicBarrier | Semaphore |
| --- | --- | --- | --- |
| 计数方向 | 递减到 0 | 递减到 0 后**自动重置** | 可减可加 |
| 是否可复用 | ❌ 一次性 | ✅ 可循环 | ✅ 可循环 |
| 等待主体 | 一个或多个线程等**别人**完成 | 一组线程**互相等** | 线程等**许可** |
| 典型场景 | 主线程等所有任务收尾 | 多阶段并行计算后汇总 | 资源限流/连接池 |
| AQS 模式 | 共享 | 共享（+Condition） | 共享 |

### 9.3 ⚠️ 面试高频清单

1. `wait/notify` 为什么必须配 `while`？→ 虚假唤醒 + 条件被其他线程改变。
2. `wait` 与 `sleep` 是否释放锁？→ wait 释放，sleep 不释放。
3. `notify` 与 `notifyAll` 选哪个？→ 多数场景 `notifyAll`；精准分组唤醒用 `Condition`。
4. CountDownLatch 与 CyclicBarrier 区别？→ 一次性 vs 可复用；等别人 vs 互相等。
5. 为什么 `park` 可以先 `unpark` 后 `park` 不死锁？→ 许可会记账，最多存 1 个；而 `notify` 早于 `wait` 会丢失信号。
6. AQS 的两条腿是什么？→ `volatile int state` + FIFO CLH 双向队列；模板方法 + 子类钩子。
7. 自定义同步器应该重写什么？→ `tryAcquire/tryRelease`（或 Shared 版本），不要动 `acquire/release`。

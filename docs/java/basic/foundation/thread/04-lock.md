---
sidebar_position: 4
---

# 第四阶段 · 锁机制

锁解决的是并发下的**原子性、可见性、有序性**问题。本阶段从 JVM 内置的 `synchronized` 出发，深入 Monitor 与锁升级，再过渡到 JUC 的 `ReentrantLock`、公平性、可重入性，最后讲解乐观锁、CAS 与 ABA。

## 1. synchronized 三种使用方式

`synchronized` 是 JVM 内置的互斥锁，**锁的是对象**，不是代码。三种写法对应三种锁对象：

| 使用方式 | 语法示例 | 锁对象 | 影响范围 |
| --- | --- | --- | --- |
| 实例方法 | `synchronized void m()` | 当前实例 `this` | 同一对象的所有同步实例方法互斥 |
| 静态方法 | `static synchronized void m()` | 类的 `Class` 对象（`Xxx.class`） | 全局唯一，所有实例线程互斥 |
| 同步代码块 | `synchronized(obj) {}` | 括号中显式指定的对象 | 粒度最细，只对代码块互斥 |

⚠️ **高频面试点**：
- 一个线程访问对象的 `synchronized` 实例方法时，其他线程**仍可访问**该对象的非同步方法。
- 静态同步方法锁的是 `Class` 对象，与实例方法锁的 `this` **不是同一把锁**，二者互不阻塞。
- `synchronized` 是可重入的（见第 7 节）；发生异常时 JVM 会自动释放锁。

> 对应代码：`lock/SynchronizedUsageDemo.java`（用三种方式保护计数器，结果均与期望一致）

## 2. synchronized 底层原理

`synchronized` 的互斥语义由**对象监视器 Monitor** 实现，字节码层面分两种情况：

| 同步形式 | 字节码表现 | 说明 |
| --- | --- | --- |
| 同步代码块 | `monitorenter` / `monitorexit` 指令对 | 进入时执行 `monitorenter`（Monitor 计数 +1），退出执行 `monitorexit`（计数 -1） |
| 同步方法 | 无上述指令，方法访问标志含 `ACC_SYNCHRONIZED` | JVM 调用方法时隐式获取 Monitor，本质相同 |

```java
// javap -c 反编译同步代码块可见：
// 0: aload_1
// 1: dup
// 2: astore_2
// 3: monitorenter      // 获取 Monitor
// ...
// 9: aload_2
// 10: monitorexit      // 释放 Monitor
```

Monitor 内部用计数器记录重入次数：同一线程每进入一次 +1，每退出一次 -1，归零才真正释放锁，因此天然支持重入。

> 对应代码：`lock/SynchronizedUsageDemo.java`（类注释详细说明字节码原理）

## 3. 对象监视器 Monitor 结构

每个 Java 对象都关联一个 Monitor，其核心由三部分组成：

```mermaid
flowchart TB
    subgraph Monitor["Monitor（每个 Java 对象一个）"]
        Owner["Owner<br/>持有锁的线程（唯一）"]
        EntryList["EntryList 同步队列<br/>竞争锁失败的线程"]
        WaitSet["WaitSet 等待队列<br/>调用 wait() 的线程"]
    end

    Owner -->|"调用 wait()：释放锁并进入"| WaitSet
    WaitSet -->|"被 notify/notifyAll 唤醒<br/>转回同步队列重新竞争"| EntryList
    EntryList -->|"竞争成功成为新 Owner"| Owner
    Owner -->|"同步块执行结束：释放锁"| EntryList
```

| 组成 | 含义 | 对应线程状态 |
| --- | --- | --- |
| Owner | 当前持有锁的线程，同一时刻只有一个 | RUNNABLE |
| EntryList（同步队列） | 竞争锁失败，在此等待锁释放 | BLOCKED |
| WaitSet（等待队列） | 调用 `wait()` 释放锁后，等待条件满足 | WAITING / TIMED_WAITING |

⚠️ **高频面试点 —— 两种队列辨析**：
- **同步队列（EntryList）**：等的是**锁**，锁释放后由 JVM 唤醒竞争。
- **等待队列（WaitSet）**：等的是**条件**，必须由 `notify()`/`notifyAll()` 唤醒，唤醒后先回到同步队列。
- `wait()` 会**释放锁**；`notify()` **不会立即释放锁**，要等临界区执行完；`sleep()` 不释放锁。

> 对应代码：`lock/MonitorDemo.java`（用线程状态展示 EntryList→Owner→WaitSet→EntryList 的迁移）

## 4. 锁升级机制（重点：偏向锁的历史演进）

JDK 6 之后，JVM 为 `synchronized` 引入了**锁升级**，目的是在无竞争/低竞争时减少重量级锁的开销。锁只能单向升级，不能降级。

```mermaid
flowchart LR
    A["加锁"] --> B{"是否有竞争？"}
    B -->|"无竞争（历史机制）"| C["偏向锁<br/>CAS 记录线程 ID"]
    B -->|"有竞争"| D
    C -->|"出现第二个线程竞争"| D["轻量级锁<br/>CAS + 自旋"]
    D -->|"自旋成功"| E["执行同步块"]
    D -->|"自旋失败/膨胀"| F["重量级锁<br/>内核态互斥"]
    F --> E
```

各级锁对比：

| 锁状态 | 实现方式 | 适用场景 | 特点 |
| --- | --- | --- | --- |
| 偏向锁（**历史机制**） | 在对象头 Mark Word 中 CAS 记录偏向线程 ID，该线程再次进入无需任何同步操作 | 单线程反复访问同步块 | 消除无竞争下的同步开销 |
| 轻量级锁 | 线程 CAS 将 Mark Word 替换为锁记录指针；失败则自旋重试 | 竞争少、同步块执行快 | 用户态自旋，避免阻塞 |
| 重量级锁 | 依赖 Monitor + 操作系统互斥量（Mutex），竞争线程阻塞挂起 | 竞争激烈、同步块耗时 | 涉及用户态/内核态切换，开销最大 |

### ⚠️ 偏向锁的版本演进（必背，切勿写成现状）

偏向锁是一项**历史机制**，JDK 后续版本已逐步废弃并移除：

| JDK 版本 | 偏向锁状态 |
| --- | --- |
| JDK 6 | 引入偏向锁，默认开启 |
| JDK 15 | **默认禁用**（可通过 `-XX:+UseBiasedLocking` 手动开启，但已标记废弃） |
| JDK 18 | **彻底移除**，相关 JVM 参数被忽略，代码中不再有偏向锁逻辑 |

> 结论：在 JDK 18+ 中，`synchronized` 的锁升级实际上是「**无锁 → 轻量级锁 → 重量级锁**」。面试若说"偏向锁是现状"，属于知识过时。

**锁消除与锁粗化**（JIT 编译器优化，可简述）：
- **锁消除**：逃逸分析发现某段同步代码不可能被多线程共享（如局部 `StringBuffer`），直接去掉锁。
- **锁粗化**：发现一串连续的加锁/解锁操作锁的是同一对象，合并为一次大锁，减少频繁切换。

> 对应代码：`lock/SynchronizedUsageDemo.java`、`lock/MonitorDemo.java`（原理见类注释与笔记）

## 5. ReentrantLock

`ReentrantLock` 是 JDK 层面的可重入互斥锁，基于 AQS 实现，提供更灵活的能力：

| 方法 | 行为 | 注意 |
| --- | --- | --- |
| `lock()` | 阻塞式获取锁 | ⚠️ 必须在 `finally` 中 `unlock()` |
| `unlock()` | 释放锁 | 获取几次就要释放几次 |
| `tryLock()` | 立即尝试，失败返回 `false` | 不阻塞；成功才需要 `unlock()` |
| `tryLock(timeout, unit)` | 限时等待，超时返回 `false` | 避免永久阻塞 |
| `lockInterruptibly()` | 等待期间可响应中断 | 抛 `InterruptedException` |

⚠️ **黄金范式**：
```java
lock.lock();
try {
    // 临界区
} finally {
    lock.unlock();  // 保证异常时锁一定释放
}
```
若忘记在 `finally` 释放，异常会导致锁永久无法释放，造成死锁。

> 对应代码：`lock/ReentrantLockDemo.java`（四种加锁方式完整演示）

## 6. 公平锁与非公平锁

通过构造器指定：`new ReentrantLock(true)` 公平，`new ReentrantLock(false)`（默认）非公平。

```mermaid
flowchart TD
    A["线程请求锁"] --> B{"锁是否空闲？"}
    B -->|"空闲"| C["公平：只有队列头的线程能获取<br/>非公平：新线程也可直接抢"]
    B -->|"被占用"| D["进入同步队列等待"]
    C --> E["获取成功"]
```

| 维度 | 公平锁 `true` | 非公平锁 `false`（默认） |
| --- | --- | --- |
| 分配顺序 | FIFO，先到先得 | 允许插队抢占 |
| 线程饥饿 | 不会饥饿 | 可能饥饿 |
| 吞吐量 | 较低（维护队列、频繁切换） | 较高（减少挂起/唤醒） |
| 适用场景 | 必须保证先来后到 | 大多数场景，默认推荐 |

⚠️ **高频面试点**：默认选择非公平锁——公平性带来的性能损耗通常不值得；`synchronized` 本身是**非公平**的。

> 对应代码：`lock/FairLockDemo.java`（按编号启动线程，打印实际获取顺序）

## 7. 可重入锁

**可重入**：同一线程已持有锁时，再次请求同一把锁可直接进入，不会自我死锁。

| 锁 | 可重入实现 | 重入计数观察 |
| --- | --- | --- |
| `synchronized` | JVM Monitor 计数器，进入 +1，退出 -1 | 无公开 API，靠 JVM 维护 |
| `ReentrantLock` | AQS 的 `state` 字段 | `getHoldCount()` 可查看 |

⚠️ 不可重入会导致死锁：外层方法持锁 → 调用内层方法再次请求同一把锁 → 自己阻塞自己。可重入锁避免了这一问题。

> 对应代码：`lock/ReentrancyDemo.java`（外层持锁调用内层，验证计数为 2 且不死锁）

## 8. 乐观锁与悲观锁

这是两种**并发控制思想**，不是某个具体类：

| 维度 | 悲观锁 | 乐观锁 |
| --- | --- | --- |
| 核心假设 | 并发冲突一定会发生 | 并发冲突很少发生 |
| 做法 | 先加锁，再操作，独占资源 | 不加锁直接更新，检测冲突后重试 |
| 典型实现 | `synchronized`、`ReentrantLock`、`SELECT ... FOR UPDATE` | CAS（`AtomicInteger`）、版本号机制 |
| 适用场景 | 写多读少、冲突频繁 | 读多写少、冲突稀少 |
| 缺点 | 阻塞/唤醒有上下文切换开销 | 冲突严重时重试开销大 |

⚠️ 乐观锁不"加锁"，但并非万能：冲突频繁时 CAS 自旋会大量消耗 CPU，此时悲观锁反而更合适。

> 对应代码：`lock/OptimisticVsPessimisticDemo.java`（同一并发任务两种实现的对比）

## 9. CAS 与 ABA 问题

### CAS 流程

CAS（Compare And Swap）是无锁原子操作，涉及三个操作数：内存位置 V、预期值 A、新值 B。仅当 V == A 时才把 V 改为 B，否则重试。

```mermaid
flowchart TD
    A["读取内存位置 V 的当前值"] --> B["比较 V 是否等于预期值 A"]
    B -->|"相等"| C["原子写入新值 B，成功返回"]
    B -->|"不相等"| D["说明被其他线程修改<br/>重新读取 / 重试或失败返回"]
    D --> A
```

- 底层依赖 CPU 的 `cmpxchg` 指令保证原子性，`AtomicInteger`、`AtomicReference` 等均基于此。
- ⚠️ CAS 三大问题：**ABA 问题**、**自旋开销大**、**只能保证一个共享变量的原子操作**。

### ABA 问题与解决

**ABA**：一个值从 A 改为 B 又改回 A，CAS 检查时仍以为是 A，误判为"没被改过"。

```mermaid
sequenceDiagram
    participant T1 as 线程1
    participant V as 共享值
    participant T2 as 线程2
    T1->>V: 读取到 A，准备 CAS(A→C)
    T2->>V: CAS(A→B)
    T2->>V: CAS(B→A)
    T1->>V: CAS(A→C) 成功（误以为值未变）
    Note over T1,V: 普通引用无法识别中间变化
```

**解决**：使用 `AtomicStampedReference`，给值附加**版本号（时间戳）**。值相同但版本号不同，CAS 依然失败。

```java
AtomicStampedReference<String> ref = new AtomicStampedReference<>("A", 1);
// 另一个线程：A(1) → B(2) → A(3)，值回到 A 但版本号已变
// 当前线程 CAS：期望值 A、期望版本 1 → 实际版本为 3，失败！
```

⚠️ **高频面试点**：`AtomicStampedReference` 通过「值 + 版本号」双重比较解决 ABA；`AtomicMarkableReference` 则用布尔标记（只看是否被改过，不关心改了几次）。

> 对应代码：`lock/CasAbaDemo.java`（分别用 `AtomicReference` 与 `AtomicStampedReference` 演示 A→B→A）

## 10. 锁体系类关系

```plantuml
@startuml
skinparam classAttributeIconSize 0

package "JVM 内置锁" {
    class "Object（每个对象关联一个 Monitor）" as Obj
    class "synchronized" as Sync
    class "Monitor" as Monitor
    Sync ..> Monitor : 由 Monitor 实现
    Obj "1" --> "1" Monitor : 关联
    Monitor : Owner
    Monitor : EntryList（同步队列）
    Monitor : WaitSet（等待队列）
}

package "JUC 显式锁" {
    interface Lock {
        +lock()
        +unlock()
        +tryLock()
        +lockInterruptibly()
    }
    abstract class AQS {
        #state: int
        #同步队列
    }
    class ReentrantLock {
        -sync: Sync
        +ReentrantLock(fair: boolean)
        +getHoldCount(): int
    }
    class NonfairSync
    class FairSync

    Lock <|.. ReentrantLock
    ReentrantLock --> AQS : 组合 Sync 继承
    AQS <|-- NonfairSync
    AQS <|-- FairSync
    ReentrantLock o-- NonfairSync
    ReentrantLock o-- FairSync
}

package "原子类（无锁 CAS）" {
    class AtomicInteger
    class AtomicReference
    class AtomicStampedReference
    AtomicInteger ..> AQS : 基于 CAS（非 AQS，底层 Unsafe）
    AtomicStampedReference --|> AtomicReference : 附加版本号
}

note bottom of ReentrantLock
  true = 公平锁
  false = 非公平锁（默认）
end note
@enduml
```

## 11. 面试高频速记

| 考点 | 一句话结论 |
| --- | --- |
| ⚠️ synchronized 锁对象 | 实例方法锁 this，静态方法锁 Class，代码块锁指定对象 |
| ⚠️ 偏向锁现状 | 历史机制，JDK 15 默认禁用、JDK 18 已移除；现代是"轻量→重量" |
| ⚠️ 同步队列 vs 等待队列 | 前者等锁（BLOCKED），后者等条件（WAITING），唤醒后从等待队列回同步队列 |
| ⚠️ wait vs sleep | wait 释放锁且需在同步块中调用，sleep 不释放锁 |
| ⚠️ unlock 位置 | 必须放 finally，否则异常导致死锁 |
| ⚠️ 默认公平性 | ReentrantLock 与 synchronized 默认都是非公平锁 |
| ⚠️ CAS 三大问题 | ABA、自旋开销、只能保证单个变量原子性 |
| ⚠️ ABA 解决 | AtomicStampedReference 用「值 + 版本号」双重比较 |

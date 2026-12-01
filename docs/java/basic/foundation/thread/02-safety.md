---
sidebar_position: 2
---

# 第二阶段 · 线程安全问题

## 1. 什么是线程安全

**线程安全**的核心是 **正确性**：当多个线程交替访问同一个共享资源时，程序的执行结果始终与"单线程串行执行"一致——结果正确、可预测，不因线程调度时序的变化而改变。

> 经典定义（《Java 并发编程实战》）：当多个线程访问某个类时，不管运行时环境采用何种调度方式，这个类都能表现出正确的行为，且调用方无需任何额外同步，就称这个类是线程安全的。

判定一个场景是否线程安全，看三件事：

| 判定维度 | 说明 | 不满足的后果 |
| --- | --- | --- |
| 是否有共享状态 | 多个线程访问同一份可变数据 | 无共享则天然安全（如局部变量） |
| 是否原子 | 复合操作是否不可分割 | 丢失更新、数据不一致 |
| 是否可见/有序 | 修改能否及时被其他线程看到、是否按序执行 | 读到过期值、半初始化对象 |

⚠️ **面试高频**："i++ 是线程安全的吗""如何判断一个类是否线程安全"——答法要落到"共享 + 原子性/可见性/有序性"三个要素上。

> 对应代码：`safety/RaceConditionDemo.java`

## 2. 竞态条件（Race Condition）

**竞态条件**：多个线程对同一共享数据执行"先检查、后动作（check-then-act）"时，检查结果与真正使用结果之间被其他线程插入了修改，导致检查失效、结果出错。

最典型的取款逻辑：

```java
if (balance >= amount) {   // 检查：余额是否足够
    balance -= amount;      // 动作：扣减
}
```

两步之间若被其他线程插入，就可能"超额取款"：

```mermaid
sequenceDiagram
    participant A as 线程A
    participant B as 线程B
    participant M as 账户余额(100)
    A->>M: 读取余额=100（检查通过）
    B->>M: 读取余额=100（检查通过）
    A->>M: 写回 100-10=90
    B->>M: 写回 100-10=90
    Note over M: 两次取款却只扣了一次 → 余额错误
```

⚠️ **面试高频**：竞态条件本身不是 bug，多个线程"竞争"是常态；只有**结果依赖线程执行时序且不正确**时才构成问题。修复方式是把 check 和 act 合并为原子操作。

> 对应代码：`safety/RaceConditionDemo.java`（无保护版本稳定复现超取）

## 3. 临界区（Critical Section）

**临界区**：访问共享资源、必须**互斥执行**的代码段。同一时刻只允许一个线程进入，离开后释放给下一个线程。

上例中，用 `synchronized` 包裹取款逻辑后，这段代码就成为临界区：

```java
private synchronized void withdrawSafe(int amount) {
    if (balance >= amount) {
        balance -= amount;
    }
}
```

临界区的四个要求：

| 要求 | 含义 |
| --- | --- |
| 互斥 | 同一时刻最多一个线程进入 |
| 有限等待 | 任何线程不能无限期被挡在门外 |
| 有空让进 | 临界区空闲时应允许等待线程进入 |
| 让权等待 | 等待的线程应释放 CPU，而非忙等 |

`synchronized` 进入时获取对象监视器锁，退出时释放，同时保证临界区内操作的原子性与可见性。

> 对应代码：`safety/RaceConditionDemo.java`（`withdrawSafe` 方法）

## 4. 原子性、可见性、有序性

Java 内存模型（JMM）围绕三大特性定义线程安全：

| 特性 | 含义 | 被破坏的典型后果 | 保障手段 |
| --- | --- | --- | --- |
| **原子性** | 操作不可分割，要么全做要么全不做 | `i++` 丢失更新 | `synchronized` / `Lock` / CAS 原子类 |
| **可见性** | 一个线程修改后，其他线程立即可见 | 线程读到过期数据、死循环 | `volatile` / `synchronized` / `Lock` |
| **有序性** | 程序按代码书写顺序执行 | 半初始化对象"逸出" | `volatile` / happens-before 规则 |

### 4.1 可见性与 JMM

线程对共享变量的读写并非直接操作主内存，而是先加载到各自的**工作内存**（寄存器、缓存）：

```mermaid
flowchart LR
    M[主内存<br/>共享变量]
    subgraph TA[线程 A]
        A1[工作内存 A]
    end
    subgraph TB[线程 B]
        B1[工作内存 B]
    end
    M -- 读取 --> A1
    M -- 读取 --> B1
    A1 -- 普通写: 何时刷回不确定 --> M
    A1 -- volatile 写: 立即刷新 --> M
    M -- volatile 读: 令其他线程缓存失效 --> B1
```

`volatile` 的两层语义：
- 写一个 volatile 变量，JMM 立即把该线程工作内存中的值刷新到主内存。
- 读一个 volatile 变量，JMM 把该线程工作内存中的对应缓存置为无效，重新从主内存读取。

### 4.2 有序性与 DCL 单例

编译器和 CPU 为优化性能可能**重排序**指令。双重检查锁定（DCL）单例必须给 `instance` 加 `volatile`：

```java
private static volatile Singleton instance;   // 必须 volatile
```

因为 `instance = new Singleton()` 分三步：① 分配内存 → ② 初始化对象 → ③ 将引用赋值给 instance。若重排序为 ①③②，另一个线程可能在② 尚未执行时就看到 `instance != null`，拿到**半初始化对象**。

⚠️ **面试高频**：`volatile` 能保证原子性吗？——**不能**（除单次读/写外）。`volatile` 只保证可见性和有序性；复合操作仍需 `synchronized` 或 CAS。

> 对应代码：`safety/AtomicityVisibilityOrderingDemo.java`

## 5. i++ 为什么不是线程安全

`i++` 看似一条语句，实际是**读-改-写**三步：

```text
读取当前值 → 加 1 → 写回新值
```

三步不是原子的，线程交错执行就会导致**丢失更新（lost update）**：

```mermaid
sequenceDiagram
    participant T1 as 线程1
    participant T2 as 线程2
    participant V as value=0
    T1->>V: 读 value=0
    T2->>V: 读 value=0
    T1->>V: 写 value=1
    T2->>V: 写 value=1
    Note over V: 两次自增应为 2，实际为 1
```

三种实现对比：

| 实现 | 结果 | 原理 | 特点 |
| --- | --- | --- | --- |
| 无保护 `value++` | ❌ 小于期望 | 读-改-写非原子，交错时丢失更新 | 最快但错误 |
| `synchronized` | ✅ 正确 | 把三步包成临界区，互斥执行 | 重量级（JDK 6 后已大量优化） |
| `AtomicInteger` | ✅ 正确 | CAS（Compare-And-Swap）原子自增 | 无锁，高竞争下有自旋开销 |

⚠️ **面试高频**：CAS 的 ABA 问题怎么解决？——用带版本号的 `AtomicStampedReference`。

> 对应代码：`safety/IncrementRaceDemo.java`（8 线程 × 50 万次，稳定复现不一致）

## 6. 共享变量与线程隔离

判断变量是否线程安全，先看它"共享"还是"隔离"：

| 形态 | 存储位置 | 是否共享 | 线程安全 |
| --- | --- | --- | --- |
| 实例字段 | 堆（随对象） | 是 | 需同步 |
| 静态字段 | 方法区/堆（随类） | 是 | 需同步 |
| 局部变量 | 虚拟机栈帧 | 否 | 天然安全 |
| 每个线程独立 new 的对象 | 堆（但引用独立） | 否 | 天然安全 |
| `ThreadLocal` | 各线程自己的 `ThreadLocalMap` | 否 | 天然安全（注意清理） |

结论：**没有共享就没有竞态**。能用局部变量或不可变对象解决的问题，就不要引入共享可变状态。

> 对应代码：`safety/SharedVsIsolatedDemo.java`

## 7. ThreadLocal 原理与应用

### 7.1 基本用法

| API | 作用 |
| --- | --- |
| `set(T value)` | 为当前线程设置副本 |
| `get()` | 读取当前线程的副本，无副本时返回初始值 |
| `remove()` | 删除当前线程的副本，**用完必须调用** |
| `withInitial(Supplier)` | 声明带初始值的 ThreadLocal |

典型场景：保存用户上下文、事务 ID、TraceId 等"每个线程一份"的数据，避免层层传参。

### 7.2 底层结构

每个 `Thread` 持有一个 `threadLocals`（`ThreadLocalMap`），Map 的 **key 是 ThreadLocal 实例的弱引用**，**value 是当前线程的副本（强引用）**：

```plantuml
@startuml
class Thread {
  -threadLocals: ThreadLocalMap
  -inheritableThreadLocals: ThreadLocalMap
}
class "ThreadLocal<T>" as ThreadLocal {
  +set(value: T): void
  +get(): T
  +remove(): void
  +withInitial(s): ThreadLocal<T>
}
class ThreadLocalMap {
  -table: Entry[]
}
class Entry {
  -key: weakref ThreadLocal
  -value: Object
}
Thread "1" *-- "1" ThreadLocalMap : 持有
ThreadLocalMap "1" *-- "*" Entry : 包含
Entry "*" o-- "1" ThreadLocal : key(弱引用)
ThreadLocal ..> ThreadLocalMap : 以自身为 key 存取
@enduml
```

同一个 `static final ThreadLocal` 实例，在不同线程中通过各自的 Map 映射到不同 value，这就是"同一份逻辑、每线程独立副本"。

### 7.3 线程池复用导致的脏数据

线程池会复用线程，上一个任务 `set` 后忘记 `remove`，下一个任务直接 `get` 就会读到遗留数据：

```mermaid
flowchart TD
    A[任务A: set 后未 remove] --> B[线程归还线程池]
    B --> C[任务B: 未 set 直接 get<br/>读到脏数据]
    D[任务C: try-finally 中 remove] --> E[线程归还线程池]
    E --> F[任务D: 未 set 直接 get<br/>读到初始值 null]
```

标准范式——**谁 set，谁在 finally 中 remove**：

```java
try {
    CONTEXT.set(value);
    // 业务处理
} finally {
    CONTEXT.remove();
}
```

### 7.4 内存泄漏

⚠️ **面试高频**：ThreadLocal 为什么会内存泄漏？

`ThreadLocalMap` 的 Entry 中，key 是**弱引用**、value 是**强引用**：

- 当 ThreadLocal 实例被 GC 后，key 变为 `null`，但 value 仍被 Entry 强引用。
- 线程池中的线程长期存活，Entry 又一直挂在线程的 `threadLocals` 上，value 便始终无法回收。

```mermaid
flowchart LR
    TL[ThreadLocal 实例] -. 弱引用 .-> K[Entry.key]
    K -. GC 后变为 null .-> X[key=null]
    V[Entry.value<br/>强引用] --> R[被线程长期持有 → 无法回收]
    X --- V
```

**规避措施**：
- 用完立即 `remove()`，这是最有效的手段。
- ThreadLocal 声明为 `static final`，避免实例被意外回收后产生 key=null 的 Entry。
- 极端场景可考虑 `InheritableThreadLocal` 的传递风险，或改用显式参数传递。

> 对应代码：`safety/ThreadLocalDemo.java`

## 8. 面试高频速查

| 问题 | 一句话回答 |
| --- | --- |
| ⚠️ 什么是线程安全 | 多线程交替访问下结果仍与串行一致，正确且可预测 |
| ⚠️ i++ 为何不安全 | 读-改-写三步非原子，交错导致丢失更新 |
| ⚠️ 三大特性 | 原子性（不可分割）、可见性（及时看到）、有序性（禁止重排序） |
| ⚠️ volatile 能保证原子性吗 | 不能，只保证可见性与有序性；复合操作需锁或 CAS |
| ⚠️ 什么是竞态条件 | check-then-act 中检查结果被其他线程插入修改而失效 |
| ⚠️ 什么是临界区 | 访问共享资源、必须互斥执行的代码段 |
| ⚠️ ThreadLocal 内存泄漏原因 | key 弱引用被 GC 后 value 强引用仍被线程持有 |
| ⚠️ ThreadLocal 与线程池 | 线程复用会串数据，务必 try-finally remove |

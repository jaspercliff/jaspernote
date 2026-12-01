---
sidebar_position: 3
---

# 第三阶段 · Java 内存模型（JMM）

> 配套代码：`java-basic/foundation/src/main/java/jasper/thread/jmm/`

JMM（Java Memory Model）不是真实的硬件结构，而是一套**抽象规范**：它定义了线程与主内存之间的交互规则，
是理解 `volatile`、`synchronized`、`final` 以及一切并发工具底层原理的钥匙。
本站另有更偏硬件视角的补充笔记：`jvm/jmm/cpuCache.md`、`jvm/jmm/memoryInteraction.md`、`jvm/jmm/memoryBarrier.md`。

## 1. 什么是 JMM（内存模型抽象）

```mermaid
flowchart TD
    HW[CPU / 缓存 / 主存 等真实硬件] -->|抽象映射| JMM[JMM 抽象模型]
    JMM --> MM[主内存：所有线程共享]
    JMM --> WM[工作内存：每个线程私有副本]
    JMM --> HB[happens-before：可见性与有序性的判定依据]
    JMM --> BAR[内存屏障： volatile / synchronized 的底层实现]
```

JMM 要解决的核心问题是：**当多个线程同时读写共享变量时，一个线程什么时候能看到另一个线程的修改？**
它从三个维度描述并发：

| 特性 | 含义 | 典型保障手段 |
| --- | --- | --- |
| **原子性** | 一个操作不可被中断，要么全做要么全不做 | `synchronized`、原子类（CAS） |
| **可见性** | 一个线程修改共享变量后，其他线程能立即看到 | `volatile`、`synchronized`、final |
| **有序性** | 禁止特定指令重排序，保证操作间顺序 | `volatile`（内存屏障）、`synchronized` |

> ⚠️ **面试高频**：JMM 是**抽象规范**，描述的是线程间的**可见性/顺序**契约；
> 它不规定具体硬件如何实现，JVM 只需在各种硬件上呈现出符合规范的行为即可。

## 2. 主内存与工作内存

```mermaid
flowchart LR
    M[(主内存<br/>共享变量)]

    subgraph T1[线程 1]
        W1[工作内存<br/>变量副本]
        C1[线程 1 计算]
    end

    subgraph T2[线程 2]
        W2[工作内存<br/>变量副本]
        C2[线程 2 计算]
    end

    M -- "read → load" --> W1
    W1 -- use --> C1
    C1 -- assign --> W1
    W1 -- "store → write" --> M

    M -- "read → load" --> W2
    W2 -- use --> C2
    C2 -- assign --> W2
    W2 -- "store → write" --> M
```

- **主内存**：所有线程共享，存放实例变量、静态变量、数组元素（对应堆与方法区）。
- **工作内存**：每个线程私有，保存该线程用到的共享变量副本（对应寄存器、CPU 缓存的抽象）。
- 线程**不能直接读写主内存**，所有操作都在工作内存进行；线程间传递变量**必须经过主内存**。

JMM 定义了 8 种原子操作来完成交互：

| 操作 | 作用对象 | 含义 |
| --- | --- | --- |
| `lock` / `unlock` | 主内存 | 作用于变量，标识某变量被某线程独占 / 释放 |
| `read` / `write` | 主内存 | 把变量从主内存读到工作内存 / 把工作内存的值写回主内存 |
| `load` / `store` | 工作内存 | 把 `read` 到的值放入副本 / 把副本值传给主内存以便 `write` |
| `use` / `assign` | 工作内存 | 线程使用副本值参与计算 / 把计算结果赋给副本 |

> ⚠️ 可见性问题正来源于此：写线程修改了副本却未 `store/write` 回主内存，或读线程一直 `use` 旧的副本，
> 就会彼此「看不见」。对应代码：`jmm/JmmMemoryDemo.java`。

## 3. happens-before 先行发生原则

**A happens-before B** 表示：A 的影响对 B 可见，且 A 的执行顺序排在 B 之前。
它是判断数据竞争与线程安全的根本依据，也是 `volatile` / `synchronized` 语义的统一表述。

| 规则 | 内容 |
| --- | --- |
| ① 程序次序规则 | 单线程内，书写在前的操作 hb 书写在后的操作 |
| ② volatile 变量规则 | 对 volatile 变量的写 hb 后续对该变量的读 |
| ③ 管程锁定规则 | 对同一锁的 unlock hb 后续的 lock |
| ④ 线程启动规则 | `Thread.start()` hb 该线程的每一个动作 |
| ⑤ 线程终止规则 | 线程所有操作 hb 对它的终止检测（`join()` 返回 / `isAlive()` 为 false） |
| ⑥ 对象终结规则 | 对象初始化完成 hb 它的 `finalize()` 开始（finalize 已废弃，了解即可） |
| ⑦ 传递性 | A hb B 且 B hb C，则 A hb C |

**传递性是实战中最重要的推理工具**，它让「普通变量的可见性」可以借助 volatile 搭桥实现：

```mermaid
flowchart LR
    A["普通写 data = 1"] -->|程序次序| B["volatile 写 flag = true"]
    B -->|"volatile 变量规则"| C["volatile 读 flag = true"]
    C -->|程序次序| D["普通读 data"]
    A -.->|"传递性：A hb D"| D
```

> ⚠️ **面试高频**：`data` 是普通变量，但借助 volatile 标志 `flag` 的传递性，
> 读线程读到 `flag = true` 后**必然**能读到 `data = 1`。这是很多并发工具（如 `CountDownLatch`、队列）的设计基础。
> 对应代码：`jmm/HappensBeforeDemo.java`。

## 4. volatile 原理

`volatile` 是轻量级的线程同步机制，提供两大语义：

| 语义 | 表现 | 底层 |
| --- | --- | --- |
| **可见性** | 写后立即刷回主内存；读时工作内存副本失效、重新从主内存加载 | 写后插入屏障强制刷新，读前插入屏障强制重新加载 |
| **有序性** | 禁止把 volatile 写之前的普通写重排到其后；禁止把 volatile 读之后的普通读重排到其前 | 编译/运行时插入内存屏障 |
| ❌ **原子性** | **不保证**复合操作（如 `i++`）原子性 | `i++` 是「读-改-写」三步，volatile 无法合并 |

### 4.1 volatile 读写与内存屏障

```mermaid
flowchart TD
    subgraph WR["写线程：volatile 写"]
        direction TB
        A[普通写 A] --> B[StoreStore 屏障]
        B --> C[volatile 写 flag]
        C --> D[StoreLoad 屏障]
    end

    subgraph RD["读线程：volatile 读"]
        direction TB
        E[volatile 读 flag] --> F[LoadLoad 屏障]
        F --> G[LoadStore 屏障]
        G --> H[普通读 B]
    end
```

- 写 volatile 时插入 **StoreStore + StoreLoad**：保证前面的普通写在 volatile 写之前完成，且 volatile 写立即对其他线程可见。
- 读 volatile 时插入 **LoadLoad + LoadStore**：保证 volatile 读之后的普通读写不会被提前到 volatile 读之前。

### 4.2 volatile 不保证原子性

`volatile int count; count++;` 在多线程下仍会丢失更新，因为 `++` 分解为「读 → 改 → 写」三步，
volatile 只能保证每一步的读写可见，无法阻止多个线程交错执行。
修复方案：`synchronized` 或 `AtomicInteger`（CAS）。

> ⚠️ **面试高频**：`volatile` 适合「一个线程写、多个线程读」的状态标志（如 `stop`），
> 或作为「发布/就绪」信号；**绝不能**用 `volatile` 保证 `i++`、检查再执行（check-then-act）等复合操作的原子性。
> 对应代码：`jmm/VolatileVisibilityDemo.java`。

## 5. 内存屏障（Memory Barrier）

内存屏障是 CPU/JVM 层面的一组**指令**，用来禁止特定方向的指令重排序，并强制刷新/失效缓存。
JMM 通过把四种屏障插入到 volatile 读写、锁操作中，把抽象规则落地为具体行为。

| 屏障类型 | 含义 | 典型场景 |
| --- | --- | --- |
| **LoadLoad** | 保证 `Load1; LoadLoad; Load2` 中 Load1 先于 Load2 及其后续读 | volatile 读之后 |
| **StoreStore** | 保证 `Store1; StoreStore; Store2` 中 Store1 先于 Store2 及其后续写 | volatile 写之前 |
| **LoadStore** | 保证 `Load1; LoadStore; Store2` 中 Load1 先于 Store2 及其后续写 | volatile 读之后 |
| **StoreLoad** | 保证 `Store1; StoreLoad; Load2` 中 Store1 先于 Load2 及其后续读 | volatile 写之后（最重量级） |

- `volatile` 写 = 前面插入 **StoreStore** + 后面插入 **StoreLoad**。
- `volatile` 读 = 后面插入 **LoadLoad** + **LoadStore**。
- `synchronized` 的 lock/unlock 在语义上等价于获取/释放时应具备的屏障组合。

> ⚠️ 四种屏障中 **StoreLoad 开销最大**（需排空写缓冲），是理解 volatile 写比读更「贵」的关键。
> 对应代码：`jmm/VolatileVisibilityDemo.java`、`jmm/JmmMemoryDemo.java`（屏障与 volatile 读写配合）。

## 6. 指令重排序与 as-if-serial

### 6.1 什么是重排序

编译器和处理器为了提升性能，会在不改变**单线程执行结果**的前提下调整指令顺序：

| 阶段 | 说明 |
| --- | --- |
| 编译器优化重排序 | JIT 编译期在不改变单线程语义下重排语句 |
| 指令级并行重排序 | CPU 对无依赖指令并行执行 |
| 内存系统重排序 | 由于缓存/写缓冲，读写看起来「乱序」 |

**as-if-serial 语义**：不管怎么重排，**单线程**程序的结果不能被改变。
因此**存在数据依赖**的操作不会被重排，只有**无依赖**的操作才可能被重排。

### 6.2 多线程下的重排序现象

经典实验：线程1 执行 `a=1; x=b;`，线程2 执行 `b=1; y=a;`。
由于线程内两步无依赖，可能被重排，从而出现 `x=0 且 y=0` 的结果。
单线程看不出问题，多线程下却破坏了有序性。

### 6.3 DCL 单例的双重检查锁问题

```java
// ❌ 错误：instance 未加 volatile
if (instance == null) {                    // 第一次检查
    synchronized (Singleton.class) {
        if (instance == null) {            // 第二次检查
            instance = new Singleton();    // 可能被重排，发布半初始化对象
        }
    }
}
```

`new Singleton()` 实际分三步：**① 分配内存 → ② 初始化对象 → ③ 把引用赋值给 instance**。
第 ②、③ 步在无同步时可能被重排为 ① → ③ → ②，导致其他线程在第一次检查时看到 `instance != null`，
却拿到一个**字段尚未初始化的「半对象」**。

```mermaid
sequenceDiagram
    participant T1 as 线程1（写）
    participant M as 主内存
    participant T2 as 线程2（读）
    T1->>M: 1. 分配内存
    T1->>M: 3. 把引用赋给 instance（重排提前）
    T2->>M: 读 instance != null
    T2->>M: 读 instance.field → 默认值（半对象）
    T1->>M: 2. 初始化 field（实际在后）
```

**正确写法**：用 `volatile` 修饰实例引用。volatile 写的 StoreStore 屏障禁止「初始化」被重排到「赋值」之后，
从而杜绝半对象发布。

> ⚠️ **面试高频**：DCL 的引用必须加 `volatile`；或改用**静态内部类 / 枚举单例**等更简单的线程安全写法。
> 对应代码：`jmm/ReorderDemo.java`。

## 7. 可见性与有序性（三大特性总结）

| 特性 | 问题来源 | 保障关键字/工具 |
| --- | --- | --- |
| 原子性 | 线程切换导致指令交错 | `synchronized`、Lock、CAS 原子类 |
| 可见性 | 工作内存副本未及时刷新/失效 | `volatile`、`synchronized`、final、内存屏障 |
| 有序性 | 编译器/处理器指令重排序 | `volatile`（内存屏障）、`synchronized`（happens-before） |

三者并非孤立：`synchronized` 同时保证原子性 + 可见性 + 有序性；`volatile` 保证可见性 + 有序性，但**不保证原子性**；
`final` 保证「正确构造对象」的可见性。

## 8. final 的内存语义

### 8.1 final 域的重排序规则

| 场景 | 规则 |
| --- | --- |
| 写 final 域 | JMM 禁止把 final 域的写重排序到构造函数之外，保证构造完成时 final 域已正确赋值 |
| 读 final 域 | 在同一线程内，读对象引用与读该对象 final 域之间不能重排；只要对象被**正确构造**，其他线程即使无同步拿到引用，也**必定**看到 final 域的初始化值 |

与之相对，**普通域**没有该保证：在「发布引用后读者读取」的数据竞争下，普通域可能仍是默认值 `0`。

### 8.2 this 逸出（破坏 final 语义的前提）

⚠️ final 的可见性保证以「**对象被正确构造**」为前提。若在构造期间让 `this` 引用逸出
（如注册到全局监听器、在构造函数中 `new Thread(...).start()`），读者可能看到 final 域尚未赋值的「半构造对象」。

```java
// ❌ 错误：构造函数未结束就发布 this
public EscapeDemo() {
    id = 99;
    GlobalListener.register(this); // this 逸出
}
```

> ⚠️ **面试高频**：final 域天然支持安全发布，是不可变对象（Immutable Object）线程安全的基石；
> 但前提是构造期间禁止 `this` 逸出。对应代码：`jmm/FinalSemanticsDemo.java`。

## 9. 对象的安全发布

**发布**是让对象引用对多线程可见；**安全发布**则保证读者看到的是**完整初始化**的对象状态。

| 发布方式 | 原理 | 适用 |
| --- | --- | --- |
| 静态初始化器 | JVM 保证类初始化线程安全 | `static final` 单例字段 |
| volatile 引用 | volatile 写刷回主内存，读重新加载 | 状态标志、一次性发布 |
| AtomicReference | CAS 保证原子 + 可见 | 需原子更新的引用 |
| final 域 / 不可变对象 | final 语义保证初始化值可见 | 不可变配置、值对象 |
| synchronized 同步块 | 监视器锁 unlock hb 后续 lock | 读写都在同一锁内 |
| 线程安全容器 | ConcurrentHashMap 等 put/get 建立 hb | 缓存、注册表 |

> ⚠️ **面试高频**：不要用普通引用发布可变对象；要么用上述安全发布方式，要么把对象做成不可变（final 域）。
> 对应代码：`jmm/SafePublicationDemo.java`。

## 10. 类关系总览

```plantuml
@startuml
title 第三阶段 · JMM 示例类关系

class JmmMemoryDemo <<final>> {
  +main(args)
  -demoVolatileInteraction()
  -demoPlainInteraction()
}
class HappensBeforeDemo <<final>> {
  +main(args)
  -programOrderRule()
  -volatileRule()
  -monitorLockRule()
  -transitivityRule()
}
class VolatileVisibilityDemo <<final>> {
  +main(args)
  -demoVisibility()
  -demoOrdering()
  -demoAtomicity()
}
class ReorderDemo <<final>> {
  +main(args)
  -demoAsIfSerial()
  -demoReorderPhenomenon()
  -demoDcl()
}
class FinalSemanticsDemo <<final>> {
  +main(args)
  -demoFinalFieldVisibility()
  -demoThisEscape()
}
class SafePublicationDemo <<final>> {
  +main(args)
  -demoUnsafePublication()
  -demoVolatilePublication()
  -demoSynchronizedPublication()
  -demoFinalFieldPublication()
}

JmmMemoryDemo ..> HappensBeforeDemo : 可见性问题 → HB 规则
HappensBeforeDemo ..> VolatileVisibilityDemo : volatile 规则 → 两大语义
VolatileVisibilityDemo ..> ReorderDemo : 有序性 → 重排序 / DCL
ReorderDemo ..> FinalSemanticsDemo : 发布 → final 语义
FinalSemanticsDemo ..> SafePublicationDemo : final → 安全发布

class UnsafeSingleton
class SafeSingleton
ReorderDemo *-- UnsafeSingleton
ReorderDemo *-- SafeSingleton
@enduml
```

## 11. 面试高频点速查

| 考点 | 一句话结论 |
| --- | --- |
| ⚠️ JMM 本质 | 抽象规范，定义线程与主内存的交互与可见性契约，非真实硬件 |
| ⚠️ volatile 保证 | 可见性 + 有序性，**不保证原子性** |
| ⚠️ happens-before 传递性 | 普通写可借助 volatile 读写搭桥，对后续读可见 |
| ⚠️ DCL 为什么加 volatile | 禁止「初始化」与「赋值引用」重排，避免半对象发布 |
| ⚠️ volatile 不保证 i++ | `++` 是读-改-写三步复合操作，需用 CAS/锁 |
| ⚠️ final 语义 | 正确构造的对象，final 域对其他线程必可见；禁止 this 逸出 |
| ⚠️ 安全发布 | 静态初始化 / volatile / final / 锁 / 安全容器，避免普通引用发布可变对象 |
| ⚠️ 内存屏障 | volatile 写=StoreStore+StoreLoad；读=LoadLoad+LoadStore；StoreLoad 最重 |

---
sidebar_position: 7
---

# 第七阶段 · JUC 并发集合

普通集合（`HashMap`/`ArrayList`/`LinkedList`）在多线程下是不安全的：`HashMap` 并发扩容可能死循环，`ArrayList` 并发写会丢数据，迭代器还可能抛 `ConcurrentModificationException`。`java.util.concurrent` 提供了一组线程安全容器，本阶段按 **Map → List → 无锁 Queue → BlockingQueue 家族** 逐类拆解。

## 0. 并发集合继承体系

```plantuml
@startuml
skinparam classAttributeIconSize 0

interface Collection
interface List
interface Map
interface ConcurrentMap
interface Queue
interface BlockingQueue
interface Delayed

class ConcurrentHashMap
class CopyOnWriteArrayList
class ConcurrentLinkedQueue
class ArrayBlockingQueue
class LinkedBlockingQueue
class DelayQueue
class PriorityBlockingQueue
class DelayedTask

Collection <|-- List
Collection <|-- Map
Collection <|-- Queue
Map <|-- ConcurrentMap
Queue <|-- BlockingQueue

ConcurrentMap <|.. ConcurrentHashMap
List <|.. CopyOnWriteArrayList
Queue <|.. ConcurrentLinkedQueue
BlockingQueue <|.. ArrayBlockingQueue
BlockingQueue <|.. LinkedBlockingQueue
BlockingQueue <|.. DelayQueue
BlockingQueue <|.. PriorityBlockingQueue

Delayed <|.. DelayedTask
DelayQueue o-- DelayedTask

note right of ConcurrentHashMap
  JDK7: Segment 分段锁 + HashEntry
  JDK8: Node + CAS + synchronized
end note

note right of DelayedTask
  DelayQueueDemo 内部静态类
  实现 getDelay / compareTo
end note
@enduml
```

## 1. ConcurrentHashMap

### 1.1 JDK 7 → JDK 8 结构演进

| 维度 | JDK 7 | JDK 8+ |
| --- | --- | --- |
| 整体结构 | Segment[] + HashEntry[] + 链表 | Node[] + 链表 / 红黑树 |
| 锁的粒度 | 锁一个 Segment（一段） | 锁一个桶的头节点（一个 bin） |
| 并发度 | 由 `concurrencyLevel` 决定 Segment 数，构造后不可变 | ≈ 数组长度，扩容后自动提升 |
| 冲突严重时的查找 | 链表 O(n) | 链表超过 8 且数组 ≥ 64 转红黑树，O(log n) |
| 扩容 | 段内独立扩容 | 多线程协同迁移（ForwardingNode） |

⚠️ **面试高频**：JDK 8 的 `concurrencyLevel` 构造参数**只是初始容量提示**，不再决定并发度；真正并发度是桶数组长度。

### 1.2 CAS + synchronized 的 put 流程

```mermaid
flowchart TD
    A[put key value] --> B{目标桶为空?}
    B -- 是 --> C[CAS 空桶 casTabAt<br/>成功即插入]
    C -- CAS 失败 --> B
    B -- 否 --> D{桶头是 ForwardingNode?}
    D -- 是 --> E[当前线程协助扩容 transfer]
    D -- 否 --> F[synchronized 锁住桶头节点]
    F --> G[遍历桶: 链表尾插 / 红黑树插入]
    G --> H[addCount 计数并判断是否超阈值]
    H --> I{需要扩容?}
    I -- 是 --> J[多线程 CAS 抢迁移区间<br/>协同搬桶]
    I -- 否 --> K[结束]
```

要点：

- **读操作完全无锁**：`tabAt()` 用 volatile 读保证可见性。
- **空桶写用 CAS**：无冲突时不加锁，开销极低。
- **非空桶用 synchronized**：只锁桶头，不同桶互不阻塞；锁粗化到整个 Map 的 `Hashtable` 形成鲜明对比。
- **扩容可协同**：其它线程遇到 ForwardingNode 会一起搬运，缩短扩容停顿。

### 1.3 为什么不允许 null key / null value

⚠️ 核心原因是**消除二义性**：`get(key)` 返回 `null` 只能表示「不存在」。如果允许 null value，就无法区分「key 不存在」和「key 存在但值为 null」；并发下 `containsKey` + `get` 两步并非原子，仍会误判。null key 同理无法参与正常的 hash 分桶与 CAS 空桶判定（源码用 ReservationNode 表示正在计算中的桶）。Demo 中 `put(null, ...)` 与 `put(key, null)` 都会立即抛 `NullPointerException`。

### 1.4 复合操作的原子性

⚠️ `get` + `put` 这类「检查再写入」在并发下会**丢失更新**。`ConcurrentHashMap` 重写/提供了原子复合方法：

- `putIfAbsent(k, v)`：不存在才放入，返回旧值（或 null）。
- `compute(k, (k, old) -> ...)`：对同一 key 的整个计算过程持有桶锁，天然原子。
- `computeIfAbsent` / `merge`：分别用于懒加载与累加。

Demo 用 4 个线程各累加 10000 次：`compute` 结果精确等于 40000，手写 `get+put` 结果通常小于 40000。

> 对应代码：`collection/ConcurrentHashMapDemo.java`

## 2. CopyOnWriteArrayList

### 2.1 写时复制原理

```mermaid
flowchart TD
    A[写线程 add 元素] --> B[复制当前数组得到新数组]
    B --> C[在新数组上完成修改]
    C --> D[volatile 写: 引用指向新数组]
    D --> E[读线程无锁, 读到的始终是不可变数组]
    E --> F[迭代器持有旧数组引用<br/>弱一致性, 不抛 ConcurrentModificationException]
```

- 内部维护一个 `volatile Object[] array`。
- **读**：直接访问数组，无锁、无竞争，性能接近普通 ArrayList。
- **写**：`ReentrantLock` 串行化 → 复制整数组 → 修改 → 替换引用。写操作之间互斥。

### 2.2 弱一致性与迭代器

⚠️ 迭代器是创建那一刻的**快照**：遍历期间其它线程新增的元素看不到，但也**不会抛 ConcurrentModificationException**（不同于 ArrayList 的 fail-fast）。Demo 对照了两者：COW 迭代器安全走完，ArrayList 迭代器并发修改时抛 `ConcurrentModificationException`。

### 2.3 适用场景

⚠️ **只适合读多写少**：每次写都要复制整个数组，写频繁或数组很大时开销极高。典型场景：事件监听器列表、配置快照、黑白名单（极少变更、高频读取）。

> 对应代码：`collection/CopyOnWriteArrayListDemo.java`

## 3. ConcurrentLinkedQueue

- 基于 Michael-Scott 算法的**无锁**单向链表队列，head/tail 通过 CAS 推进，线程挂起不会阻塞其他线程。
- 高并发下没有锁竞争，吞吐优于加锁队列；适合「多生产者 - 多消费者」的高频收发。
- ⚠️ **无界**：`offer` 永远成功、`poll` 空时返回 null，没有容量背压。生产长期快于消费会导致内存耗尽，需业务侧限流。
- Demo：4 个生产者 + 4 个消费者并发 offer/poll，消费总数精确等于生产总数，验证 CAS 不丢不重。

> 对应代码：`collection/ConcurrentLinkedQueueDemo.java`

## 4. BlockingQueue 体系总览

### 4.1 操作四象限

```mermaid
flowchart TD
    A[操作无法满足<br/>队列满 / 队列空] --> B{选择哪种失败策略?}
    B -->|抛异常| C[add / remove / element<br/>IllegalStateException / NoSuchElementException]
    B -->|返回特殊值| D[offer / poll / peek<br/>false / null]
    B -->|无限阻塞| E[put / take<br/>一直等待直到可操作<br/>可响应中断]
    B -->|超时阻塞| F[offer e t u / poll t u<br/>超时后返回 false / null]
```

| 策略 | 插入 | 移除 | 检查 | 失败表现 |
| --- | --- | --- | --- | --- |
| 抛异常 | `add(e)` | `remove()` | `element()` | 抛异常 |
| 返回特殊值 | `offer(e)` | `poll()` | `peek()` | false / null |
| 无限阻塞 | `put(e)` | `take()` | — | 线程挂起等待 |
| 超时阻塞 | `offer(e,t,u)` | `poll(t,u)` | — | 超时后 false / null |

⚠️ 生产环境优先用 `put/take` 或其超时版本做流量削峰；`add/remove` 抛异常要捕获处理，`offer/poll` 的返回值**必须检查**，否则会静默丢消息。阻塞方法通过中断退出，应恢复中断标记而非吞掉。

> 对应代码：`collection/BlockingQueueOverviewDemo.java`

## 5. ArrayBlockingQueue

- **数组实现、容量固定**：构造时指定容量，之后不可变；`remainingCapacity()` 可查剩余空间。
- **单锁**：入队、出队共用一把 `ReentrantLock`，配合 `notFull` / `notEmpty` 两个 Condition；⚠️ 生产与消费不能真正并行，高并发下锁竞争是瓶颈。
- **FIFO**：按入队顺序出队，Demo 用生产者-消费者按下标校验顺序一致性。

> 对应代码：`collection/ArrayBlockingQueueDemo.java`

## 6. LinkedBlockingQueue

- **链表实现**：默认构造容量 `Integer.MAX_VALUE`（无界），也可显式指定容量变成有界。
- **双锁分离**：`putLock` 管入队、`takeLock` 管出队，⚠️ 生产与消费可真正并行，吞吐高于 ArrayBlockingQueue；代价是链表节点有额外内存开销。

| 维度 | ArrayBlockingQueue | LinkedBlockingQueue |
| --- | --- | --- |
| 底层结构 | 定长数组 | 单向链表 |
| 容量 | 必须指定、固定 | 可选，默认无界 |
| 锁策略 | 单锁（put/take 共用） | 双锁分离（putLock/takeLock） |
| 生产消费并行 | 不能 | 可以 |
| 内存 | 紧凑、预分配 | 每元素一个节点 |

> 对应代码：`collection/LinkedBlockingQueueDemo.java`

## 7. DelayQueue

- **延迟队列**：元素必须实现 `Delayed` 接口，重写 `getDelay(TimeUnit)`（剩余延迟 ≤ 0 才算到期）与 `compareTo`（按到期时间排序）。
- 内部用 `PriorityQueue` 存储；只有到期元素才能被 `take/poll` 取出，`take()` 在未到期时阻塞，`poll()` 立即返回 null。
- ⚠️ 典型场景：订单超时关闭、缓存过期清理、延迟重试。Demo 按「长、短、中」插入，出队顺序却是「短、中、长」，验证按到期时间而非插入顺序。

> 对应代码：`collection/DelayQueueDemo.java`

## 8. PriorityBlockingQueue

- **无界优先级阻塞队列**：二叉堆数组实现，按自然序或 `Comparator` 出队，⚠️ **不是 FIFO**。
- `put` 永不因容量阻塞（无界）；只有 `take` 在空队列时阻塞。
- ⚠️ 无界意味着生产过快可能 OOM；同优先级元素顺序不保证稳定，迭代遍历也不保证有序。
- Demo 演示自然序（1,2,3,4,5）、反转序、无界 put 与 take 阻塞唤醒。

> 对应代码：`collection/PriorityBlockingQueueDemo.java`

## 9. 选型速查表

| 集合 | 底层结构 | 有界性 | 并发策略 | 典型场景 |
| --- | --- | --- | --- | --- |
| ConcurrentHashMap | 数组 + 链表/红黑树 | 无界 | CAS + synchronized（分桶） | 高并发读写 Map、缓存 |
| CopyOnWriteArrayList | volatile 数组 | 无界 | 写时复制（读无锁） | 读多写少、监听器列表 |
| ConcurrentLinkedQueue | CAS 链表 | 无界 | 全无锁 | 高并发收发、无背压队列 |
| ArrayBlockingQueue | 定长数组 | 有界 | 单锁 | 固定容量、内存敏感的生产消费 |
| LinkedBlockingQueue | 链表 | 可选有界 | 双锁分离 | 高吞吐生产消费、默认无界 |
| DelayQueue | 堆 + Delayed | 无界 | 锁 + 条件等待 | 定时任务、延迟队列 |
| PriorityBlockingQueue | 二叉堆 | 无界 | 锁 + 条件等待 | 按优先级处理任务 |

⚠️ 选型口诀：要 Map 用 CHM；读多写少用 COW；无背压高并发用 CLQ；要流量削峰用 BlockingQueue——内存敏感选 Array，吞吐优先选 Linked；按时间选 DelayQueue，按优先级选 PriorityBlockingQueue。

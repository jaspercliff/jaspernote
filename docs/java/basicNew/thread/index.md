---
---

# thread 多线程

## 学习路线总览

```mermaid
flowchart LR
    S1[第一阶段<br/>线程基础] --> S2[第二阶段<br/>线程安全问题]
    S2 --> S3[第三阶段<br/>JMM]
    S3 --> S4[第四阶段<br/>锁机制]
    S4 --> S5[第五阶段<br/>线程协作与工具]
    S5 --> S6[第六阶段<br/>线程池]
    S6 --> S7[第七阶段<br/>JUC 并发集合]
    S7 --> S8[第八阶段<br/>高级并发与 JVM]
```

| 阶段 | 主题 | 核心关键词 | 笔记 |
| --- | --- | --- | --- |
| 一 | 线程基础 | 进程/线程、创建方式、生命周期、六大状态、start/run、sleep/yield/join、daemon | [入门基础](./01-basic.md) |
| 二 | 线程安全 | 竞态条件、临界区、三大特性、i++、线程隔离、ThreadLocal | [线程安全问题](./02-safety.md) |
| 三 | JMM | 主内存/工作内存、happens-before、volatile、内存屏障、重排序、final 语义 | [Java 内存模型](./03-jmm.md) |
| 四 | 锁机制 | synchronized、Monitor、锁升级、ReentrantLock、公平锁、CAS、ABA | [锁机制](./04-lock.md) |
| 五 | 线程协作与工具 | wait/notify、Condition、CountDownLatch、CyclicBarrier、Semaphore、Exchanger、LockSupport、AQS | [线程协作与并发工具](./05-cooperation.md) |
| 六 | 线程池 | ThreadPoolExecutor、七大参数、Worker、BlockingQueue、拒绝策略、Future、CompletableFuture、优雅关闭 | [线程池](./06-pool.md) |
| 七 | JUC 并发集合 | ConcurrentHashMap、CopyOnWriteArrayList、ConcurrentLinkedQueue、各类 BlockingQueue | [JUC 并发集合](./07-collection.md) |
| 八 | 高级并发与 JVM | ForkJoinPool、工作窃取、虚拟线程、结构化并发、Thread Dump、死锁排查、JFR/JMC | [高级并发与 JVM](./08-advanced.md) |



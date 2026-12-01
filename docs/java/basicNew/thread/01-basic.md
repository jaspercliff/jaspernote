---
---

# 第一阶段 · 线程基础

## 1. 进程与线程


- 进程：**进程**是程序的一次执行,操作系统分配资源的基本单位。一个 Spring Boot 服务通常对应一个 JVM 进程，拥有独立的堆内存、文件描述符、网络连接等资源。
- 线程：**线程**是进程内的执行单元,CPU 调度的基本单位。同一 JVM 内的线程共享堆、方法区（元空间）等进程资源，但各自拥有独立的程序计数器、虚拟机栈和本地方法栈。

例如，一次 HTTP 请求可能由 Tomcat 工作线程处理；它又可能调用线程池执行异步任务。线程共享同一个 UserService 单例及缓存，因此共享数据必须考虑并发安全。


| 维度 | 进程 | 线程 |
| --- | --- | --- |
| 地址空间 | 独立，进程间隔离 | 共享所属进程的地址空间 |
| 资源拥有 | 拥有资源（内存、文件句柄） | 几乎不拥有资源，共享进程资源 |
| 调度切换 | 开销大（切换页表、上下文） | 开销小（仅切换寄存器、栈） |
| 崩溃影响 | 一个进程崩溃不影响其他进程 | 一个线程崩溃可能导致整个进程退出 |

线程独占：**程序计数器、虚拟机栈、本地方法栈**；线程共享：**堆、方法区（元空间）、常量池**。

[code] com.jasper.thread.basic.ProcessAndThreadDemo

## 2. Java 线程的创建方式

```mermaid
flowchart TD
    A[Java 并发任务执行方式]

    A --> B[直接创建线程]
    A --> C[任务提交与线程管理]
    A --> D[异步任务编排]

    B --> B1[继承 Thread]
    B --> B2[实现 Runnable]
    B --> B3[Callable + FutureTask]
    B --> B4[Java 21 虚拟线程]

    C --> C1[ExecutorService]
    C --> C2[线程池]
    C --> C3[虚拟线程执行器]

    D --> D1[CompletableFuture]
    D1 --> D2[thenApply]
    D1 --> D3[thenAccept]
    D1 --> D4[thenCompose / thenCombine]
```

| 方式                    | 返回值      | 异常处理           | 特点              |
| --------------------- | -------- | -------------- | --------------- |
| 继承 Thread             | 不支持      | 不能直接抛出受检异常     | 任务与线程耦合，受单继承限制  |
| 实现 Runnable           | 不支持      | 不能直接抛出受检异常     | 任务与线程解耦         |
| Callable + FutureTask | 支持       | 支持受检异常         | `get()` 会阻塞等待结果 |
| ExecutorService       | 取决于提交的任务 | 通过 Future 获取异常 | 线程管理与任务执行分离     |
| CompletableFuture     | 支持       | 支持异常阶段处理       | 异步任务编排          |
| 虚拟线程                  | 取决于任务    | 取决于任务接口        | 轻量级线程，适合大量阻塞型任务 |

**本质**：Java 创建线程只有一种方式——构造 `Thread` 对象并调用 `start()`。Runnable/Callable 只是"任务"的不同封装形态。

```plantuml
@startuml

interface Runnable {
    +run(): void
}

interface Callable<T> {
    +call(): T
}

interface Future<T> {
    +get(): T
}

interface Executor {
    +execute(command: Runnable): void
}

interface ExecutorService {
    +submit(task: Runnable): Future<?>
    +submit(task: Callable<T>): Future<T>
}

class Thread {
    -target: Runnable
    +start(): void
    +run(): void
}

class FutureTask<T> {
    -callable: Callable<T>
    +run(): void
    +get(): T
}

class CompletableFuture<T> {
    +supplyAsync(): CompletableFuture<T>
    +thenApply(): CompletableFuture<U>
    +thenAccept(): CompletableFuture<Void>
}

Runnable <|.. Thread
Runnable <|.. FutureTask
Callable --> FutureTask : 包装
Future <|.. FutureTask
Future <|.. CompletableFuture

Executor <|-- ExecutorService
ExecutorService ..> Runnable : 执行任务
Thread o-- Runnable : target

@enduml
```

[code] com.jasper.thread.basic.CreateThreadDemo

## 3. Thread 常见 API

### **1. Thread 静态方法**

| 方法                | 作用             | 说明           |
| ----------------- | -------------- | ------------ |
| `currentThread()` | 获取当前执行的线程      | 返回当前线程对象     |
| `sleep(long)`     | 让当前线程休眠指定时间    | 不释放已持有的锁     |
| `yield()`         | 提示线程调度器让出 CPU  | 仅为调度提示，不保证让出 |
| `interrupted()`   | 检查当前线程是否被中断    | 返回中断标记，并清除标记 |
| `activeCount()`   | 获取当前线程组中的活跃线程数 | 返回估计值，不保证精确  |

### **2. Thread 实例方法**

| 方法                | 作用          | 说明                                                                   |
| ----------------- | ----------- | -------------------------------------------------------------------- |
| `start()`         | 启动线程        | JVM 调度新线程执行 `run()`                                                  |
| `run()`           | 定义线程执行任务    | 直接调用只是普通方法调用                                                         |
| `join()`          | 等待指定线程执行结束  | 调用线程进入等待状态                                                           |
| `interrupt()`     | 向线程发送中断请求   | 设置中断标记，或唤醒可中断阻塞中的线程                                                  |
| `isInterrupted()` | 检查指定线程是否被中断 | 不清除中断标记                                                              |
| `setName()`       | 设置线程名称      | 便于日志排查和线程定位                                                          |
| `getState()`      | 获取线程状态      | 返回 `NEW`、`RUNNABLE`、`BLOCKED`、`WAITING`、`TIMED_WAITING`、`TERMINATED` |
| `isAlive()`       | 判断线程是否存活    | 已启动且尚未终止返回 `true`                                                    |
| `isDaemon()`      | 判断是否为守护线程   | 守护线程不会阻止 JVM 正常退出                                                    |
| `setPriority()`   | 设置线程优先级     | 范围为 1～10，仅作为调度提示                                                     |

### **3. 已废弃的线程方法**

| 方法          | 原作用      | 废弃原因                      |
| ----------- | -------- | ------------------------- |
| `stop()`    | 强制终止线程   | 可能在对象状态不完整时释放锁，导致数据不一致    |
| `suspend()` | 暂停线程     | 暂停时可能持有锁，导致其他线程永久等待       |
| `resume()`  | 恢复被暂停的线程 | 与 `suspend()` 配合使用，容易引发死锁 |

**推荐替代方式：**

- `stop()` → 使用 `interrupt()` 实现协作式中断。
- `suspend()` / `resume()` → 使用 `wait()` / `notify()` 或 `Lock` / `Condition` 实现线程协调。

### **4. 容易混淆的 API**

| 对比                                   | 区别                            |
| ------------------------------------ | ----------------------------- |
| `start()` vs `run()`                 | 前者启动新线程，后者是普通方法调用             |
| `sleep()` vs `wait()`                | 前者不释放锁，后者会释放对应监视器锁            |
| `interrupted()` vs `isInterrupted()` | 前者检查并清除当前线程中断标记，后者只检查指定线程，不清除 |
| `join()` vs `sleep()`                | 前者等待指定线程结束，后者只让当前线程休眠         |


[code] com.jasper.thread.basic.ThreadApiDemo

## 4. 线程生命周期与六大状态

```mermaid
stateDiagram-v2
    [*] --> NEW: new Thread()
    NEW --> RUNNABLE: start()
    RUNNABLE --> BLOCKED: 竞争 synchronized 锁失败
    BLOCKED --> RUNNABLE: 获取到监视器锁
    RUNNABLE --> WAITING: wait()/join()/park()
    WAITING --> RUNNABLE: notify()/notifyAll()/unpark()
    RUNNABLE --> TIMED_WAITING: sleep(t)/wait(t)/parkNanos()
    TIMED_WAITING --> RUNNABLE: 超时/被唤醒
    TIMED_WAITING --> BLOCKED: 超时后竞争锁
    RUNNABLE --> TERMINATED: run() 执行结束
    TERMINATED --> [*]
```

**状态辨析（高频面试点）**：

- **BLOCKED**：等待**对象监视器锁**（进入 synchronized 代码块/方法）。
- **WAITING**：主动等待**某个条件**，需其他线程显式唤醒（wait/join/LockSupport.park）。
- **TIMED_WAITING**：带超时时间的等待，超时后自动返回 RUNNABLE。
- 调用 `wait()` 会**释放锁**，而 `sleep()` / `yield()` **不释放锁**。

[code] com.jasper.thread.basic.ThreadStateDemo

## 5. start() 与 run() 的区别

- `start()`：启动**新线程**，由 JVM 自动回调 `run()`，真正实现并发。
- `run()`：普通方法调用，在**当前线程**同步执行，不开启新线程。
- `start()` 只能调用一次，重复调用抛 `IllegalThreadStateException`。

[code] com.jasper.thread.basic.StartVsRunDemo

## 6. sleep()、yield()、join()

| 方法 | 状态变化 | 是否释放锁 | 说明 |
| --- | --- | --- | --- |
| `sleep(long)` | RUNNABLE → TIMED_WAITING | 否 | 休眠指定时间，被中断抛 `InterruptedException` |
| `yield()` | RUNNABLE → RUNNABLE | 否 | 提示调度器让出 CPU，**不保证生效**，业务代码基本不用 |
| `join()` | 调用方 WAITING | — | 等待目标线程结束，底层是 `wait()`，用于编排执行顺序 |

[code] com.jasper.thread.basic.SleepYieldJoinDemo

## 7. daemon 守护线程

守护线程是"服务线程"：当 JVM 中**只剩守护线程**时，虚拟机直接退出，不等待其执行完毕。典型场景：GC 线程、心跳监测、后台清理。

```java
Thread daemon = new Thread(task);
daemon.setDaemon(true);   // 必须在 start() 之前
daemon.start();
```

- ❌ 不能承载必须完成的关键任务（如写库、消息投递），JVM 退出时会被强制中断。
- ❌ 默认线程池用的是非守护线程，需要守护语义必须自定义 `ThreadFactory`。

[code] com.jasper.thread.basic.DaemonThreadDemo



## 8. 线程中断

InterruptedException是Java中的一个异常，它是Exception的一个子类，
用来指示线程在等待、睡眠，或者是占用的状态中被中断。在多线程编程中，这个异常主要用于指示一个线程希望另一个线程停止正在进行的操作。
当一个线程处于阻塞状态（例如，调用了Thread.sleep(long millis)方法进入睡眠，或者等待某个同步的资源 join），
其他线程可以通过调用这个线程的interrupt()方法来请求中断这个阻塞状态。被中断的线程在其阻塞调用中会抛出InterruptedException，从而提前结束这个阻塞状态
``` java

        Thread worker1 =
                new Thread(() -> {
                    try {
                        System.out.println("开始休眠");

                        Thread.sleep(10000);

                        System.out.println("休眠结束");
                    } catch (InterruptedException e) {
                        // 当线程处于 sleep()、wait()、join() 等可中断阻塞操作时，收到中断请求
                        // 阻塞操作被打断。
                        // 抛出 InterruptedException。
                        // 中断标记会被清除
                        System.out.println("线程休眠被中断");
                        System.out.println(Thread.currentThread().isInterrupted());
                    }
                });

        worker1.start();

        Thread.sleep(1000);

        worker1.interrupt();

        worker1.join();

```
### interrupted()

如果一个线程的run方法是一个无限循环，并且没有执行sleep等抛出InterruptedException的方法，

那么调用interrupt就不会使得线程中断，但是调用interrupt方法会设置线程的中断标志，此时调用interrupted（）方法会返回true

``` java

        Thread worker =
                new Thread(
                        () -> {
                            while (!Thread.currentThread().isInterrupted()) {
                                // 模拟持续工作
                            }

                            System.out.println("工作线程检测到中断，准备退出");
                        },
                        "interrupt-worker");

        worker.start();

        // interrupt()：设置目标线程的中断标记 如果线程没有检查中断标记，它仍然会继续执行
        worker.interrupt();

```

- `interrupted()` 是一个静态方法，用于检查当前线程是否被中断。
- 它会返回当前线程的中断状态（`true` 或 `false`）。
- **最重要的是，调用 `interrupted()` 方法会清除线程的中断状态**。也就是说，如果线程被中断（中断状态为`true`），调用 `interrupted()` 之后，线程的中断状态会被重置为`false`。
- 这个方法实际上检查的是调用该方法的线程的中断状态，而不是创建 `Thread` 对象的线程的中断状态。

```java
public class TestInterrupted {
    public static void main(String[] args) {
        // 中断当前线程（这里是main线程）
        Thread.currentThread().interrupt();
        
        // 检查并清除中断状态
        System.out.println("Is interrupted? " + Thread.interrupted()); // true
        // 再次检查中断状态
        System.out.println("Is interrupted again? " + Thread.interrupted()); // false
    }
}
```

### `isInterrupted()`

- `isInterrupted()` 是一个实例方法，用于检查调用该方法的线程对象是否被中断。
- 它也会返回线程的中断状态（`true` 或 `false`）。
- 与 `interrupted()` 不同，**调用 `isInterrupted()` 方法** **不会清除线程的中断状态**。无论调用前后，线程的中断状态都保持不变。

```java

        // interrupt()：设置目标线程的中断标记 如果线程没有检查中断标记，它仍然会继续执行
        worker.interrupt();

        // isInterrupted()：查询目标线程中断标记，不清除标记
        System.out.printf("目标线程中断标记：%b%n", worker.isInterrupted());

```

#### 总结

- 使用 `interrupted()` 检查并清除当前线程的中断状态。
- 使用 `isInterrupted()` 检查调用此方法的线程对象(某个线程 具体的thread实例)的中断状态，而不影响中断状态标志。
- 选择哪个方法取决于你是否需要清除中断状态以及你是在检查当前线程还是其他线程的中断状态。

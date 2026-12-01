# 线程模型

目标：严格区分 Redis 进程里的三类线程——**命令执行线程（单线程）/ 网络 IO 线程（6.0+）/ 后台 BIO 线程**。这是理解「Redis 是单线程吗」这个问题的关键，也是本节最重要的内容。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 命令执行线程 | 唯一，执行命令、过期删除、事件循环主体 |
| 网络 IO 线程 | 6.0+ 可配，负责 socket 读写与协议解析，不执行命令 |
| 后台 BIO 线程 | 异步执行 close/fsync/lazy free，避免阻塞主线程 |
| 单线程的含义 | 仅指「命令执行」，不是整个进程只有一个线程 |
| 配置项 | `io-threads`、`io-threads-do-reads` |
| Linux 观察 | `top -H -p`、`strace -p`、`ss -lntp` |
| Valkey 对照 | `bio_close_file` 后台线程异步关闭文件描述符 |

## 三类线程全景

```mermaid
flowchart TD
    subgraph NET[网络 IO 线程组 6.0+ io-threads 可配]
        IO1[IO 线程 1<br/>socket 读 / 协议解析]
        IO2[IO 线程 2<br/>socket 读 / 协议解析]
        IO3[IO 线程 N<br/>结果写回 socket]
    end

    subgraph MAIN[命令执行线程 唯一]
        EV[事件循环 epoll_wait]
        EXEC[执行命令 GET/SET/...]
        EXPIRE[过期删除 惰性+定期]
        TIME[时间事件 serverCron]
    end

    subgraph BIO[后台 BIO 线程 固定]
        BF[关闭文件 close]
        BA[AOF fsync]
        BL[惰性释放 lazy free]
    end

    CLIENT[客户端连接] --> IO1
    IO1 --> EV
    IO2 --> EV
    EV --> EXEC
    EXEC --> EXPIRE
    EXEC --> TIME
    EXEC --> IO3
    IO3 --> CLIENT
    EXEC -.异步任务.-> BIO
    BF -.-> BA
    BA -.-> BL

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef main fill:#e6f4ea,stroke:#2f855a,stroke-width:1px,color:#1a202c;
    classDef bio fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class CLIENT,IO1,IO2,IO3 light;
    class EV,EXEC,EXPIRE,TIME main;
    class BF,BA,BL bio;
```

图中三条分区要记牢：

- **网络 IO 线程**：只做「把字节流读进来、按 RESP 解析成命令」以及「把执行结果写回 socket」。它们**不执行任何命令**。
- **命令执行线程**：唯一的那个线程，串行的 `GET`/`SET`/`INCR` 都在这里跑。这是「Redis 单线程」的真正含义。
- **后台 BIO 线程**：处理那些「做起来慢但可以异步」的脏活，比如关闭大文件、fsync、释放大对象，避免拖慢主线程。

## 一、命令执行线程：唯一的单线程

Redis 从 1.0 到 7.x，**命令执行始终是单线程**。所有客户端的命令到这里排队，一条执行完才处理下一条。

为什么敢用单线程还这么快？

1. **纯内存操作**：命令本身是纳秒/微秒级的，CPU 根本不是瓶颈，多线程切换反而亏。
2. **没有锁竞争**：单线程天然没有竞态条件，不需要给数据结构加锁，Dict、跳表等实现可以极简高效。
3. **没有上下文切换**：不会被操作系统在不同核之间来回调度。
4. **IO 多路复用**：用一个线程就能处理成千上万的连接（见 [事件循环](event-loop.md)）。

代价也很直接：**一条慢命令会阻塞所有人**。这就是为什么生产禁用 `KEYS`、慎用 `SUNION` 大集合、`SLOWLOG` 要定期看。一个 `KEYS *` 跑 2 秒，这 2 秒内所有请求都排队。

## 二、网络 IO 线程：6.0 才引入

Redis 6.0 引入多 IO 线程，目的是解决**网络 IO 成为瓶颈**的问题——当客户端连接非常多、进出数据量很大时，单线程读写 socket 会吃满 CPU。

```conf
io-threads 4              # IO 线程数，通常设为 CPU 核数（不含主线程）
io-threads-do-reads yes   # 是否让 IO 线程参与读和解析，默认 no（只负责写回）
```

要强调两点：

1. **IO 多线程不改变命令执行的单线程本质**。它只把「读 socket + 解析协议 + 写回结果」并行化，命令本身仍在主线程串行执行。所以 6.0 之后「Redis 是多线程的」这个说法是错的——准确说是「网络 IO 多线程 + 命令执行单线程」。
2. **默认不开启读**。默认 `io-threads-do-reads no`，IO 线程只负责把结果写回；要连读和解析一起并行，需要显式设 `yes`。多数场景默认值就够，线程数不是越多越好（太多上下文切换反而变慢）。

判断是否需要开 IO 线程：单核 CPU 打满且瓶颈在网络（大量连接、大 value），开 4~8 个有收益；否则保持默认。

## 三、后台 BIO 线程：异步干慢活

BIO（Background IO）线程长期存在，负责把「慢但可以异步」的操作从主线程挪走。Redis 有三类 BIO 任务：

| BIO 线程 | 职责 | 为什么需要异步 |
| --- | --- | --- |
| `BIO_CLOSE_FILE` | 异步 `close()` 文件描述符 | 关闭大文件可能阻塞很久（如 AOF rewrite 后关旧文件） |
| `BIO_AOF_FSYNC` | 异步 `fsync()` AOF | 刷盘慢，放到独立线程避免主线程卡住 |
| `BIO_LAZY_FREE` | 异步释放大对象内存 | `UNLINK`、大 key 删除时释放内存可能很慢（4.0+ lazy free） |

### Valkey 的 bio_close_file 后台线程

你研究过的 Valkey `bio_close_file` 就是这套机制里的第一类。它的存在原因很具体：当进程要关闭一个很大的文件（比如刚 rewrite 完的 AOF 文件、或者加载了大量数据后的文件描述符）时，内核回收相关资源可能耗时明显；如果放在主线程做，会造成请求卡顿。

于是 Redis/Valkey 把 `close(fd)` 包装成一个 BIO 任务投递给 `bio_close_file` 线程，主线程只管投递、不等结果。这样：

- 主线程从不因为 `close()` 被阻塞；
- 文件描述符的回收由后台线程慢慢完成；
- 这类「不紧急但很慢」的操作统一收敛到 BIO 线程管理。

这个设计思想和 lazy free 是一样的：**能异步就异步，别让单线程主线程碰慢操作**。理解这一点，就理解了 Redis 单线程模型能扛住高吞吐的另一半原因——真正慢的活早就分流到后台了。

## Linux 实操：把三类线程对上号

### 1. `top -H -p <PID>` 看线程

```bash
# 先拿 PID
redis-cli INFO server | grep process_id

# -H 显示线程（不是进程），能看到主线程、IO 线程、BIO 线程
top -H -p <PID>
```

在线程列表里你会看到：

- 一个占用 CPU 最高的线程，通常是**命令执行主线程**（事件循环 + 命令执行都在这）。
- 若干 `io-thread` 线程（6.0+，开了 IO 线程才有）。
- 几个 `bio-*` 线程（close / fsync / lazy free）。

### 2. `strace -p <TID> -f -tt` 看系统调用

```bash
# 跟踪主线程，应该大量看到 epoll_wait
strace -p <主线程TID> -tt -f

# 跟踪 BIO close 线程，能看到 close/fdatasync 等调用
strace -p <bio线程TID> -tt -f
```

主线程典型调用序列：

```text
epoll_wait(...)      # 等待事件
read(...)            # 读请求（或由 IO 线程读）
... 执行命令 ...
epoll_wait(...)
```

这直接印证了事件循环模型：主线程阻塞在 `epoll_wait`，有事件才醒来处理。

### 3. `ss -lntp` 看端口与连接

```bash
ss -lntp | grep 6379                 # 监听端口与持有进程
ss -antp '( dport = :6379 or sport = :6379 )' | head   # 相关连接
```

能确认监听 socket、Established 连接数，理解 IO 线程面对的连接规模。

## 常见误区澄清

| 误区 | 正确理解 |
| --- | --- |
| 「Redis 是单线程的」 | 只有**命令执行**是单线程；网络 IO 有 IO 线程，慢活有 BIO 线程 |
| 「6.0 之后 Redis 是多线程的」 | IO 多线程不等于命令多线程，命令仍串行 |
| 「单线程所以慢」 | 纯内存 + 无锁 + IO 多路复用，单线程反而极快；慢的是慢命令和慢操作 |
| 「开了 io-threads 命令就并发了」 | 不会，命令依旧串行；IO 线程只并行化网络读写 |

## 观察点与练习

1. `top -H -p <PID>` 数出主线程、IO 线程、BIO 线程各几个，和 `io-threads` 配置对照。
2. 用 `strace -p` 跟踪主线程，确认它阻塞在 `epoll_wait`；跑一条 `KEYS *` 看它如何被长时间占用。
3. 开 `io-threads 4` 前后用 `redis-benchmark` 压测，观察多连接场景的吞吐变化。
4. 用 `UNLINK` 删除一个大 key，配合 `strace` 跟踪 BIO lazy free 线程，观察内存释放被异步化。

## 配套代码

- `GET /api/redis/info` → `InspectionService`，`INFO server` 段落含 `process_id`、`redis_version`；`INFO clients` 看连接数。
- `application.yml` 的 `lettuce.pool.max-active: 16` 是客户端侧的连接池，和 Redis 服务端 IO 线程配合，减少反复建连的开销。
- Java 应用的一条命令，最终经 Lettuce → TCP → 服务端 IO 线程解析 → 主线程执行 → IO 线程写回，把这条链路和上面的线程图对照起来看。

## 深入阅读

- [事件循环与 IO 多路复用](event-loop.md) — 主线程内部如何运转
- [过期删除与内存淘汰](expiration-and-eviction.md) — 后台与主线程各自的内存回收工作

下一步：[事件循环与 IO 多路复用](event-loop.md)。

# 事件循环与 IO 多路复用

目标：讲清 Redis 主线程内部的运转方式——Reactor 模式如何用 `epoll` 同时监听大量连接，文件事件与时间事件如何被同一个循环调度，以及客户端与服务端之间用什么协议（RESP）通信。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| Reactor 模式 | 事件驱动，一个线程监听多个连接，就绪才处理 |
| IO 多路复用 | `select`/`poll`/`epoll`，Redis 默认用 `epoll` |
| 文件事件 | socket 可读/可写 → 连接应答、命令请求、命令回复 |
| 时间事件 | `serverCron` 定时任务：过期清理、渐进式 rehash、BGSAVE 等 |
| 事件循环 | `ae.c` 的 `aeMain`，单线程循环处理上述两类事件 |
| RESP 协议 | Redis Serialization Protocol，行文本 + 类型前缀 |

## Reactor 模式：一个线程管所有连接

如果给每个客户端连接分配一个线程，1 万个连接就是 1 万个线程，光上下文切换就吃不消。Reactor 的做法是：

1. 用一个**事件循环线程**阻塞在 `epoll_wait` 上，监听所有连接的 socket。
2. 某个 socket 就绪（可读/可写）时，`epoll_wait` 返回就绪事件列表。
3. 线程按事件类型调用对应的处理器：可读就读请求，可写就写回复。
4. 处理完继续回到 `epoll_wait` 等待下一批事件。

这样**一个线程就能服务成千上万连接**，且只在连接真正有数据时才干活——这就是 IO 多路复用的「多路」含义。

## IO 多路复用与 epoll

Redis 的事件循环封装在 `ae.c`（ae = event loop）里，底层对不同平台选用不同实现：

- Linux：`epoll`
- macOS/BSD：`kqueue`
- Solaris：`evport`
- 兜底：`select`

生产都是 Linux，所以重点看 `epoll`。它相比 `select`/`poll` 的优势：

| 维度 | select/poll | epoll |
| --- | --- | --- |
| 每次调用要传入的 fd | 全部 fd 集合，内核遍历 | 只在 `epoll_ctl` 时注册一次 |
| 就绪检测复杂度 | O(n) | O(1)（回调就绪队列） |
| fd 数量限制 | select 有 1024 限制 | 无硬限制 |
| 大量空闲连接 | 每次都全量扫描，低效 | 空闲连接不触发回调，高效 |

用 `strace -p <主线程TID>` 可以直接看到主线程反复调用 `epoll_wait`——这是事件循环最直接的证据。

## 事件循环主流程

```mermaid
flowchart TD
    A[aeMain 事件循环开始] --> B[aeProcessEvents 处理事件]
    B --> C{最近时间事件是否到期}
    C -- 是 --> D[执行时间事件 serverCron]
    C -- 否 --> E[计算 epoll_wait 超时时间]
    D --> E
    E --> F[epoll_wait 阻塞等待文件事件]
    F --> G{有就绪事件}
    G -- 无 --> C
    G -- 有 --> H[分派事件处理器]

    H --> I{事件类型}
    I -- 连接可读 新建连接 --> J[acceptTcpHandler 创建 client]
    I -- 客户端可读 --> K[readQueryFromClient 读请求并解析]
    I -- 客户端可写 --> L[writevToClient 写回结果]

    K --> M[processCommand 执行命令]
    M --> N[命令结果放入输出缓冲]
    N --> O[注册可写事件 等下次循环写回]
    O --> C
    J --> C
    L --> C

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef green fill:#e6f4ea,stroke:#2f855a,stroke-width:1px,color:#1a202c;
    classDef warn fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class A,B,C,E,F,G,H,I light;
    class D,J,K,M,N,O green;
    class L warn;
```

从图中看出事件循环的几个要点：

- 一个循环里**先处理到期的时间事件，再阻塞等文件事件**。
- `epoll_wait` 的超时时间由「最近一个时间事件还有多久到期」决定，保证定时任务不会被无限期的 IO 等待饿死。
- 文件事件就绪后分派给不同处理器：新连接走 `accept`，请求走 `read`，回复走 `write`。
- 命令执行结果先放进输出缓冲，通过注册**可写事件**在后续循环写回，不在读事件里同步写。

## 文件事件详解

Redis 把 socket 的就绪状态抽象成文件事件，主要三类：

| 事件 | 触发条件 | 处理器 |
| --- | --- | --- |
| 连接应答 | 监听 socket 可读（有新连接） | `acceptTcpHandler` → 创建 client 结构 |
| 命令请求 | 客户端 socket 可读 | `readQueryFromClient` → 读数据、解析 RESP、执行命令 |
| 命令回复 | 客户端 socket 可写 | `sendReplyToClient` → 把输出缓冲写回 socket |

6.0 之后，读数据和写回这两步可由 IO 线程并行完成，但**解析出命令后仍交回主线程执行**（见 [线程模型](thread-model.md)）。

## 时间事件详解

Redis 的时间事件主要是 `serverCron`，默认每 100ms 执行一次（`hz` 配置控制频率）。它负责：

1. **过期 key 清理**：从过期字典抽样删除，配合惰性删除（见 [过期删除与内存淘汰](expiration-and-eviction.md)）。
2. **渐进式 rehash**：Dict 扩容/缩容时搬迁一小部分数据，避免一次性阻塞。
3. **触发后台任务**：检查 `save` 规则是否命中、触发 BGSAVE/BGREWRITEAOF、清理过期客户端连接。
4. **统计更新**：更新 `INFO` 里的各种指标、`server.unixtime` 缓存。

`serverCron` 跑在主线程，所以它做的是「抽样、分批」这种轻量活，重活（如真正写 RDB）交给子进程。

## RESP 协议：客户端与服务端怎么说话

RESP（Redis Serialization Protocol）是 Redis 客户端与服务端之间的通信协议。特点：

- **二进制安全**、实现简单、人类可读（大部分情况）。
- 每种数据类型用首字节的类型前缀标识：

| 类型 | 前缀 | 示例 | 含义 |
| --- | --- | --- | --- |
| 简单字符串 | `+` | `+OK\r\n` | 状态回复 |
| 错误 | `-` | `-ERR unknown command\r\n` | 错误回复 |
| 整数 | `:` | `:100\r\n` | 整数回复 |
| 批量字符串 | `$` | `$3\r\nfoo\r\n` | 二进制安全的字符串 |
| 数组 | `*` | `*2\r\n$3\r\nfoo\r\n$3\r\nbar\r\n` | 命令或批量回复 |

客户端发送命令就是一个 RESP 数组。例如 `SET k v` 实际发出：

```text
*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$1\r\nv\r\n
```

理解 RESP 的价值：

- Pipeline 本质就是把多条 RESP 命令**打包一次发送**，减少 RTT（见 [Pipeline 与 Pub/Sub、Stream](../06-advanced/pipeline-pubsub-stream.md)）。
- 主从复制传输写命令时用的也是 RESP 格式（命令流）。
- 自己写客户端或调试协议时，可以用 `telnet`/`nc` 直接发 RESP 文本。

```bash
# 用 nc 手动发一条 PING，观察 RESP 回复
printf 'PING\r\n' | nc 127.0.0.1 6379
# 返回 +PONG
```

## 单线程事件循环的利与弊

**利**：

- 无锁、无上下文切换，代码路径极短，内存操作快到瓶颈在网络而非 CPU。
- 事件驱动，空闲连接几乎不消耗资源。

**弊**：

- **任何耗时操作都会阻塞整个循环**。慢查询、大 key 删除、大量过期清理、fork 都可能让所有请求排队。
- 多核利用率低（命令执行用不满多核），所以 6.0 才把网络 IO 分出去，用多核缓解网络瓶颈。

一个具体例子：`KEYS *` 会遍历整个键空间，主线程被占住几秒，期间 `epoll_wait` 都没机会调用，所有客户端的请求堆在缓冲区里——这就是生产禁用 `KEYS` 的根本原因，不是「性能差一点」而是「卡死所有人」。

## 观察点与练习

1. `strace -p <主线程TID>` 观察 `epoll_wait`、`accept`、`read` 的调用序列，把系统调用和事件循环的流程图对上。
2. 用 `nc` 手动发 RESP 命令，观察 `+OK`、`:1`、`$3\r\nfoo` 等回复格式。
3. `INFO stats` 看 `total_net_input_bytes`/`total_net_output_bytes`，结合 RESP 理解流量构成。
4. 跑一条慢命令（如大集合 `SUNION`）的同时 `redis-cli PING`，感受单线程被阻塞后其他请求的延迟。

## 配套代码

- `GET /api/redis/info` → `InspectionService`：`INFO stats` 段落的 `instantaneous_ops_per_sec` 就是事件循环的吞吐指标。
- 客户端侧：Lettuce 基于 Netty，本身就是 Reactor + epoll 模型，和服务端的事件循环呼应。`application.yml` 里 Lettuce 连接池配置正是为了减少连接建立开销。

## 深入阅读

- [线程模型](thread-model.md) — 事件循环运行在哪个线程
- [过期删除与内存淘汰](expiration-and-eviction.md) — `serverCron` 中的过期清理逻辑

下一步：[过期删除与内存淘汰](expiration-and-eviction.md)。

# 04 持久化

目标：说清 Redis 宕机后数据为什么还在、RDB 与 AOF 如何落盘、fork 与 Copy-on-Write 到底发生了什么，并能根据业务对「恢复速度」和「数据丢失窗口」的取舍做配置。

Redis 是内存数据库，进程一退出内存数据就没了。持久化就是把内存里的状态写到磁盘，重启时再读回来。它不保证「绝对不丢」，所有方案都是在 **性能、恢复速度、丢失窗口** 三者之间权衡。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 持久化方式 | RDB 快照、AOF 日志、两者混合（4.0+） |
| RDB | 时间点快照、`SAVE`/`BGSAVE`、二进制紧凑文件、恢复快 |
| AOF | 写命令日志、`appendfsync` 三档、可读文本、丢失少 |
| fork + COW | 主进程 `fork()` 子进程、页表复制、写时复制、主进程仍可服务 |
| AOF rewrite | 文件膨胀后重写成最小命令集、`BGREWRITEAOF` |
| 混合持久化 | `aof-use-rdb-preamble`，AOF 前半段 RDB + 后半段增量命令 |
| 宕机恢复 | 优先加载 AOF，再退回 RDB；`aof-load-truncated` 容错 |
| 关键风险 | fork 阻塞、COW 内存暴涨导致 OOM、fsync 阻塞 |

## 三种方式对比

| 维度 | RDB | AOF | 混合（推荐） |
| --- | --- | --- | --- |
| 落盘内容 | 某一时刻的全量数据快照 | 每条写命令追加 | RDB 快照 + 之后的增量命令 |
| 文件格式 | 二进制，紧凑 | 文本（RESP 协议），较大 | 前半二进制 + 后半文本 |
| 恢复速度 | 快（直接载入内存） | 慢（逐条重放命令） | 快（大部分走 RDB） |
| 数据丢失 | 一个快照周期内的数据 | 取决于 `appendfsync`，最多 1 秒 | 最多 1 秒 |
| 磁盘占用 | 小 | 大，需 rewrite 抑制 | 中 |
| 对性能影响 | fork 瞬间阻塞 + COW 内存开销 | fsync 的磁盘 IO 压力 | 兼顾 |

结论：**生产默认开混合持久化**。RDB 用于快速恢复和主从全量同步，AOF 用于把丢失窗口压到秒级。

## fork + Copy-on-Write 全景

RDB 和 AOF rewrite 都不在主进程里直接写大文件，而是 `fork()` 一个子进程来做。核心目的是让主进程在持久化期间继续处理请求。

```mermaid
flowchart TD
    A[主进程收到 BGSAVE] --> B[调用 fork]
    B --> C[OS 复制页表 短暂阻塞主进程]
    C --> D[子进程获得 fork 瞬间的内存镜像]
    D --> E[子进程遍历数据写 RDB 文件]
    E --> F[写完退出 通知主进程]

    C --> G[主进程恢复处理请求]
    G --> H{客户端是否写数据}
    H -- 只读 --> I[主从共享同一物理页 无额外开销]
    H -- 写 key --> J[触发缺页异常 Page Fault]
    J --> K[内核复制该页 COW 主进程改新页]
    K --> L[子进程仍看到 fork 瞬间的旧页]
    L --> E

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef warn fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class A,B,C,D,E,F,G,I light;
    class H,J,K,L warn;
```

要记住三件事：

1. **主进程在快照期间能处理请求**。这是 fork 的意义，快照看的是 fork 那一刻的一致性视图，后续写入不影响它。
2. **阻塞只发生在 fork 复制页表那一刻**，数据量越大页表越大，阻塞越久；之后靠 COW 把写入的页复制出去。
3. **COW 有内存代价**。如果快照期间写流量很大，大量页被复制，内存可能翻倍，触发 OOM。所以要预留内存，并监控 `latest_fork_usec`。

## 配置速查

```conf
# ---- RDB ----
save 900 1                      # 900 秒内有 1 次写就触发 BGSAVE
save 300 10
save 60 10000
stop-writes-on-bgsave-error yes # bgsave 失败后禁写，避免 silently 丢数据
rdbcompression yes              # 对字符串压缩，省磁盘费 CPU
rdbchecksum yes                 # 文件尾 CRC64 校验
dbfilename dump.rdb
dir /data

# ---- AOF ----
appendonly yes
appendfilename "appendonly.aof"
appendfsync everysec            # always / everysec / no
auto-aof-rewrite-percentage 100
auto-aof-rewrite-min-size 64mb
aof-load-truncated yes          # 末尾损坏时尽量加载
aof-use-rdb-preamble yes        # 混合持久化（Redis 4.0+ 默认开）
```

配套 `infra-redis/docker-compose.yml` 的关键参数：

```yaml
command: >
  redis-server
  --appendonly yes
  --appendfsync everysec
  --save 900 1
  --save 300 10
  --save 60 10000
  --maxmemory 256mb
  --maxmemory-policy allkeys-lru
```

## 观察点与练习

1. `INFO persistence` 看 `rdb_last_bgsave_status`、`aof_last_write_status`、`latest_fork_usec`，判断持久化是否健康。
2. 手动 `BGSAVE` 前后用 `ls -lh /data` 看 RDB 文件变化；`STRACE` 观察子进程写盘（见 [05 线程模型](../05-core-principles/thread-model.md)）。
3. 只开 RDB 时杀掉进程，丢失最后一个快照周期的数据；开启 AOF 后重复，丢失窗口降到秒级。
4. 关闭 `aof-use-rdb-preamble` 观察 AOF 文件变成纯文本、体积变大、恢复变慢，再理解混合持久化的价值。

## 配套代码

`infra-redis` 对应入口：

- `GET /api/redis/info`、`/api/redis/slowlog` → `InspectionService`，其中 `INFO` 的 `persistence` 段落是 Java 侧观察持久化的入口。
- `infra-redis/docker-compose.yml` 即本页的单机 RDB + AOF 实验环境，Redis 7.4。

这一步没有额外的 Java 代码：持久化是服务端行为，客户端不感知，验证靠 `redis-cli` 与 `INFO`。

## 持久化对性能的影响

持久化不是免费的，主要代价来自两处：

| 代价 | 来自 | 表现 | 缓解 |
| --- | --- | --- | --- |
| fork 阻塞 | 复制页表 | 数据量越大页表越大，阻塞越久 | 控制单实例内存、看 `latest_fork_usec` |
| COW 内存 | 写时复制 | 快照期间写流量大时内存接近翻倍 | 预留内存、避免大实例高峰 bgsave |
| fsync 磁盘 IO | AOF 刷盘 | `always` 吞吐低、`everysec` 偶发卡顿 | 用 `everysec`、rewrite 期间调 `no-appendfsync-on-rewrite` |
| 磁盘空间 | AOF 膨胀 | 文件无限增长 | 自动 rewrite + 混合持久化 |

一个简单的取舍原则：

- **追求恢复快**：RDB 权重高，适合允许丢几分钟数据、但要尽快恢复的场景。
- **追求丢得少**：AOF `everysec` + 混合持久化，最多丢 1 秒。
- **两者都要**：生产默认组合，RDB 冷备 + AOF 热备。

```bash
# 一次典型的持久化健康检查
INFO persistence
# rdb_last_bgsave_status:ok
# rdb_bgsave_in_progress:0
# latest_fork_usec:532
# aof_enabled:1
# aof_last_bgrewrite_status:ok
# aof_last_write_status:ok
# aof_current_size:1048576
```

`latest_fork_usec` 如果达到几百毫秒甚至秒级，说明 fork 阻塞已经明显，要考虑拆分实例或降低写压力。

## 深入阅读

- [RDB 快照细节](rdb.md) — fork/COW 的边界、配置项与失败风险
- [AOF 日志细节](aof.md) — `appendfsync` 三档与 fsync 语义
- [AOF rewrite 与宕机恢复](rewrite-and-recovery.md) — 重写触发条件与启动加载顺序

下一步：[05 核心原理](../05-core-principles/index.md)。

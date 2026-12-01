# AOF 日志

目标：理解 AOF 是「写命令日志」，讲清 `appendfsync` 三档对数据安全与性能的影响，知道为什么必须 rewrite，以及混合持久化如何兼顾恢复速度和丢失窗口。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 本质 | 记录每条写命令，重启时重放恢复数据 |
| 写入链路 | 执行写命令 → `aof_buf` → `write()` 到 Page Cache → `fsync()` 落盘 |
| `appendfsync` | `always` / `everysec` / `no` 三档，安全与性能的取舍 |
| AOF rewrite | 文件膨胀后重写成最小命令集，`BGREWRITEAOF` |
| 混合持久化 | `aof-use-rdb-preamble`，RDB 头 + 增量 AOF |
| 容错加载 | `aof-load-truncated` 处理末尾损坏 |
| 多文件 | Redis 7.0+ 多部分 AOF（base + incr + manifest） |

## 写入链路：从 aof_buf 到磁盘

AOF 不是直接 `write + fsync` 那么简单，中间有缓冲和操作系统 Page Cache：

1. **执行命令**：Redis 在主线程里执行写命令，同时把命令按 RESP 协议格式追加到内存缓冲区 `aof_buf`。
2. **`write()`**：按 `appendfsync` 策略，把 `aof_buf` 的内容 `write()` 到内核的 Page Cache。此时数据还在内存，没真正落盘。
3. **`fsync()` / `fdatasync()`**：按策略强制把 Page Cache 刷到物理磁盘。到这一步才算真正持久化。

关键认识：**`write()` 快，`fsync()` 慢**。快与慢的分界就是 `appendfsync` 的配置。

```mermaid
flowchart LR
    A[执行写命令] --> B[aof_buf 内存缓冲]
    B --> C{appendfsync 策略}
    C -- always --> D[每次 write 后立即 fsync]
    C -- everysec --> E[每秒 write+fsync 一次]
    C -- no --> F[只 write 由 OS 决定何时刷盘]
    D --> G[Page Cache]
    E --> G
    F --> G
    G --> H[fsync 落盘]

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef warn fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class A,B,C,G,H light;
    class D,E,F warn;
```

## appendfsync 三档

| 取值 | 刷盘时机 | 崩溃丢失 | 性能 | 适用 |
| --- | --- | --- | --- | --- |
| `always` | 每条命令 `write` 后立即 `fsync` | 最多丢 1 条命令 | 最慢，磁盘 IO 压力大 | 数据绝对不能丢，且写入量小 |
| `everysec` | 每秒 `fsync` 一次 | 最多丢 1 秒数据 | 折中，生产默认 | 绝大多数场景 |
| `no` | 只 `write`，由 OS 调度刷盘 | 取决于 OS，可能丢很多 | 最快 | 对丢失不敏感 |

选择建议：

- **`everysec` 是默认且推荐值**。它在「最多丢 1 秒」和性能之间取得平衡，崩溃时只丢最后一秒的写入。
- `always` 看似最强，但每条命令都 `fsync`，吞吐会显著下降；而且很多情况下丢一条与丢一秒的业务影响差别不大，却付出巨大性能代价。
- `no` 让操作系统决定刷盘（通常 30 秒左右一次），丢失窗口不可控，仅适合缓存类可重建数据。

配套 `infra-redis/docker-compose.yml` 用的就是中间档：

```yaml
command: >
  redis-server
  --appendonly yes
  --appendfsync everysec
```

## 为什么必须 rewrite

AOF 只追加、不修改，同一个 key 被反复写会产生大量冗余命令：

```text
SET counter 1
SET counter 2
SET counter 3
...
```

重放时只有最后一条有意义，但文件里存了 N 条。如果不治理，AOF 会无限膨胀，带来两个问题：

1. 磁盘占用越来越大。
2. 重启重放时间越来越长，恢复慢。

**rewrite（重写）** 就是解决这个：fork 一个子进程，把当前内存里的数据状态反向生成**最少的一组写入命令**，写成一个新的 AOF 文件，然后替换旧文件。上面三条 `SET` 会被合并成一条 `SET counter 3`。

触发方式：

```bash
BGREWRITEAOF                  # 手动后台重写（推荐）
CONFIG SET auto-aof-rewrite-percentage 100
CONFIG SET auto-aof-rewrite-min-size 64mb
```

rewrite 期间的新写入怎么处理？

- 主进程继续服务，新命令照常写**旧 AOF 文件**保证数据安全。
- 同时把新命令也写进一块 **AOF rewrite buffer**。
- 子进程写完新 AOF 后，主进程把 rewrite buffer 里的增量追加到新文件末尾，再原子替换旧文件。

这和 RDB 的 fork + COW 是同一种思路：**用 fork 获得一致性视图，主进程不停服，增量数据用缓冲区补**。

## 混合持久化

Redis 4.0 引入 `aof-use-rdb-preamble`（默认 `yes`），重写后的 AOF 文件结构变成：

```text
[ RDB 格式的全量快照 ][ 重写期间的增量 AOF 命令 ]
```

含义：

- rewrite 时，子进程先把内存数据以 **RDB 二进制格式**写进新文件开头——这部分恢复快、体积小。
- rewrite 之后的新命令，继续以 **AOF 文本格式**追加在后面——这部分保证丢失窗口小。

这样同时拿到 RDB 的「恢复快」和 AOF 的「丢失少」。所以生产推荐：**AOF 开 `everysec` + 混合持久化**。

关掉混合持久化（`aof-use-rdb-preamble no`）后，AOF 是纯文本命令流，可人工阅读但体积大、恢复慢，一般只在需要人工排查命令时临时用。

## 关键配置

| 配置 | 默认值 | 含义 |
| --- | --- | --- |
| `appendonly` | `no` | 是否开启 AOF；生产开 `yes` |
| `appendfilename` | `appendonly.aof` | AOF 主文件名 |
| `appenddirname` | `appendonlydir` | 多部分 AOF 目录（7.0+） |
| `appendfsync` | `everysec` | 见上表三档 |
| `no-appendfsync-on-rewrite` | `no` | rewrite 期间主进程是否暂停 fsync；设 `yes` 可减少卡顿但崩溃时可能多丢数据 |
| `auto-aof-rewrite-percentage` | `100` | 相对上次 rewrite 体积增长 100% 触发 |
| `auto-aof-rewrite-min-size` | `64mb` | 体积下限，避免小文件频繁 rewrite |
| `aof-load-truncated` | `yes` | 文件末尾损坏时尽力加载，保证服务能起 |
| `aof-use-rdb-preamble` | `yes` | 混合持久化开关 |
| `aof-timestamp-enabled` | `no` | 是否在 AOF 中插入时间戳标记，用于精确恢复 |

`no-appendfsync-on-rewrite` 值得单独说：rewrite 子进程在疯狂写磁盘，主进程此时若还坚持每秒 `fsync`，会争抢 IO 导致几十毫秒甚至几秒的卡顿。设 `yes` 时主进程只 `write` 不 `fsync`，牺牲一点安全性换稳定。是否开启取决于你对「rewrite 期间多丢一点」的容忍度。

## 观察点与练习

1. `INFO persistence` 看 `aof_enabled`、`aof_last_write_status`、`aof_last_bgrewrite_status`、`aof_current_size`、`aof_base_size`。
2. 反复 `SET` 同一个 key，观察 `aof_current_size` 增长；执行 `BGREWRITEAOF` 后看体积回落，理解 rewrite 的效果。
3. 对比 `aof-use-rdb-preamble yes/no` 下重写后 AOF 文件的内容：`yes` 时开头是二进制 RDB 头，`no` 时是纯文本命令。
4. 把 `appendfsync` 分别设为三档，用 `redis-benchmark` 压测写吞吐，直观感受 `always` 的性能代价。

## 配套代码

AOF 同样是服务端行为，Java 侧没有直接开关。相关入口：

- `GET /api/redis/info` → `InspectionService`，返回信息中的 `persistence` 段落含 AOF 状态。
- `infra-redis/docker-compose.yml` 的 `--appendonly yes --appendfsync everysec` 即本页实验配置，数据落在 `lab-redis-data` 卷中。

要验证 AOF 效果，最直接的方式是写几条数据后 `docker restart lab-redis`，再读回 key——数据能恢复就说明 AOF 生效。

## 深入阅读

- [AOF rewrite 与宕机恢复](rewrite-and-recovery.md) — 重写触发条件、启动加载顺序与损坏文件处理

下一步：[AOF rewrite 与宕机恢复](rewrite-and-recovery.md)。

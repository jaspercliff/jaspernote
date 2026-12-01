# AOF rewrite 与宕机恢复

目标：把 rewrite 的触发条件与执行过程讲透，并给出 Redis 启动时的完整加载顺序——宕机后到底先用 RDB 还是 AOF、文件损坏怎么办、混合文件如何加载。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| rewrite 触发 | 手动 `BGREWRITEAOF` + 自动 `auto-aof-rewrite-*` 两条件 |
| rewrite 流程 | fork 子进程写新文件 + rewrite buffer 补增量 + 原子替换 |
| 启动加载顺序 | 有 AOF 优先 AOF，否则加载 RDB |
| 混合文件加载 | 先读 RDB 头，再重放后面的 AOF 增量 |
| 损坏处理 | `aof-load-truncated` 决定末尾损坏时是否绕过 |
| 数据校验 | CRC64（RDB）、AOF 末尾完整性检查 |
| 备份策略 | 定期 RDB 冷备 + AOF 保证秒级恢复 |

## AOF rewrite 触发条件

自动 rewrite 要**同时满足**两个条件：

```conf
auto-aof-rewrite-percentage 100   # 当前 AOF 体积比上次 rewrite 后增长 100%
auto-aof-rewrite-min-size 64mb    # 且当前体积至少 64mb，避免小文件频繁重写
```

公式上，当 `aof_current_size > aof_base_size * (1 + percentage/100)` 且 `aof_current_size > min-size` 时触发。其中 `aof_base_size` 是上次 rewrite 完成时的文件大小。

手动触发：

```bash
BGREWRITEAOF       # 后台重写，生产用这个
```

## rewrite 执行流程

```mermaid
sequenceDiagram
    participant C as 客户端
    participant M as 主进程
    participant S as 子进程
    participant F as 磁盘文件

    C->>M: BGREWRITEAOF
    M->>M: fork 子进程
    M->>S: 传递 fork 瞬间内存视图
    Note over M: 主进程继续服务
    C->>M: 新的写命令
    M->>F: 写旧 AOF 文件（数据安全）
    M->>M: 同时写入 AOF rewrite buffer
    S->>F: 按内存状态写新 AOF（最小命令集）
    S->>M: 写完发信号
    M->>F: 把 rewrite buffer 增量追加到新 AOF
    M->>F: 原子替换旧 AOF 文件
    Note over F: 新 AOF = fork 时刻全量 + 期间增量
```

几个要点：

- **fork 瞬间**子进程拿到一致性视图，之后主进程的写入通过 COW 隔离，子进程看不到也不需要看。
- 主进程在 rewrite 期间**不阻塞**，新命令同时写旧 AOF（保安全）和 rewrite buffer（补增量）。
- 子进程按当前内存数据**反向生成最小命令集**，比如把一个包含 100 个元素的 Set 写成一条 `SADD`，而不是重放历史的 100 条 `SADD`。
- 最后**原子替换**文件，任何时刻磁盘上都有一份完整可用的 AOF。

rewrite 期间的内存代价：rewrite buffer 会累积这段时间的写命令。如果写入量极大，buffer 也会膨胀，需要留意内存水位。

## 宕机恢复：启动加载顺序

Redis 启动时的数据恢复流程是固定的：

```mermaid
flowchart TD
    A[Redis 启动] --> B{appendonly 是否开启}
    B -- 是 --> C{AOF 文件是否存在}
    C -- 存在 --> D[加载 AOF]
    C -- 不存在 --> E[加载 RDB]
    B -- 否 --> E

    D --> F{AOF 是否混合格式}
    F -- 是 --> G[先读 RDB 头载入内存]
    G --> H[重放后续 AOF 增量命令]
    F -- 否 --> H
    H --> I[恢复完成 对外服务]

    E --> J{RDB 文件是否存在}
    J -- 存在 --> K[CRC64 校验后载入内存]
    J -- 不存在 --> L[空库启动]
    K --> I
    L --> I

    D --> M{末尾是否损坏}
    M -- 是且 aof-load-truncated yes --> N[截断损坏部分 尽量加载]
    N --> I
    M -- 是且 aof-load-truncated no --> O[启动失败 打印错误]

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef warn fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class A,B,C,D,E,F,G,H,I,J,K,L light;
    class M,N,O warn;
```

关键结论：

1. **AOF 优先**。只要 `appendonly yes` 且 AOF 文件存在，就加载 AOF，不再看 RDB——因为 AOF 数据更新更全。
2. **混合文件分两段加载**：先按 RDB 格式把二进制头载入内存（快），再逐条重放后面的 AOF 增量命令（保证秒级数据）。
3. **纯 AOF 文件逐条重放**，因此比 RDB 慢；数据量越大、命令越多，恢复越久。
4. **RDB 加载有 CRC64 校验**，损坏会拒绝加载；AOF 末尾若被截断，则由 `aof-load-truncated` 决定。

## 文件损坏的处理

### RDB 损坏

RDB 文件尾有 CRC64 校验和。加载时如果校验失败，Redis 拒绝启动并打印错误。处理办法：

- 换一个最近的备份 RDB；
- 用 `redis-check-rdb` 检查；
- 如果开了 AOF，直接删掉损坏的 RDB 让 AOF 接管（前提 AOF 完好）。

### AOF 损坏

异常断电可能让 AOF 最后一条命令写了一半，导致文件末尾不完整。

```conf
aof-load-truncated yes   # 默认：忽略末尾损坏部分，能加载多少加载多少
aof-load-truncated no    # 严格：发现损坏就启动失败，需人工修复
```

生产默认 `yes` 是为了可用性——丢掉最后半条命令总比整个服务起不来强。Redis 会打印警告告诉你截断了多长，事后要排查断电原因。

修复工具：

```bash
redis-check-aof --fix appendonly.aof    # 截断到最后一个完整命令
```

Redis 7.0+ 的多部分 AOF（multi-part AOF）把 base、incr、manifest 分文件存储，重写时不再整体覆盖，抗损坏能力更强。

## 备份与恢复建议

1. **RDB 做冷备**：定时把 `dump.rdb` 复制到远端（如对象存储），保留多个时间点。它体积小、恢复快，适合灾难恢复。
2. **AOF 做热备**：开 `appendonly yes` + `everysec` + 混合持久化，保证单机故障最多丢 1 秒。
3. **两者配合**：AOF 负责日常秒级恢复，RDB 负责跨机房冷备和主从全量同步。
4. **定期演练**：真正去恢复一次，验证备份可用，不要等真出事才发现文件损坏。
5. **预留内存**：为 fork + COW 和 rewrite buffer 留足内存，避免持久化时 OOM（见 [05 内存淘汰](../05-core-principles/expiration-and-eviction.md)）。

## 观察点与练习

1. 写数据 → `BGSAVE` 得到 RDB → 开启 AOF 继续写 → 杀进程重启，用 `INFO persistence` 确认加载的是 AOF 还是 RDB。
2. 手动截断 AOF 文件末尾几个字节，分别在 `aof-load-truncated yes/no` 下重启，观察启动行为差异。
3. 用 `redis-check-rdb dump.rdb`、`redis-check-aof --fix` 体验损坏检查与修复。
4. 对比「只开 RDB」与「RDB + AOF 混合」两种配置下，杀进程重启后丢失的数据量。

## 配套代码

本页是纯服务端机制，没有新增 Java 代码。可复用的观察入口：

- `GET /api/redis/info` → `InspectionService` → 解析 `persistence` 段落，监控 `aof_last_bgrewrite_status`、`rdb_last_bgsave_status` 做告警。
- `infra-redis/docker-compose.yml` 数据卷 `lab-redis-data` 保存 RDB/AOF 文件；`docker compose down` 再 `up` 可验证恢复。

## 深入阅读

- [RDB 快照](rdb.md) — fork/COW 机制回顾
- [AOF 日志](aof.md) — `appendfsync` 三档与混合持久化

下一步：[05 核心原理](../05-core-principles/index.md)。

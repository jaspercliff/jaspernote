# RDB 快照

目标：理解 RDB 是「某一时刻的全量快照」，掌握 `SAVE`/`BGSAVE` 的区别，讲清 fork 子进程 + Copy-on-Write 的机制，并知道为什么快照期间主进程还能服务请求。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 本质 | 时间点快照，把某瞬间的数据集整体写成一个二进制文件 |
| 两种触发 | `SAVE` 主进程阻塞写；`BGSAVE` fork 子进程后台写 |
| 自动触发 | `save m n` 配置、主从全量同步、优雅退出 |
| fork + COW | 页表复制、共享物理页、写时复制 |
| 主进程是否阻塞 | 只在 fork 复制页表瞬间阻塞，之后正常服务 |
| 文件格式 | 二进制紧凑，带 CRC64 校验，版本号兼容 |
| 风险 | 快照窗口丢数据、fork 失败、COW 导致 OOM |
| 适用场景 | 快速恢复、备份、主从全量同步 |

## 触发方式

```bash
SAVE        # 主进程直接写 RDB，期间阻塞所有命令，生产禁用
BGSAVE      # fork 子进程后台写，主进程继续服务（推荐）
LASTSAVE    # 上次成功快照的 Unix 时间戳
```

自动触发的三种情况：

1. 配置文件里的 `save m n` 规则命中，例如 `save 900 1` 表示 900 秒内至少 1 次写。
2. 从节点首次接入主节点，主节点执行 `BGSAVE` 生成 RDB 做全量同步（见 [07 主从复制](../07-high-availability/replication.md)）。
3. 收到 `SIGTERM` 优雅退出时，会再存一次最终快照。关闭 Valkey 时在日志里能看到：

```text
* Saving the final RDB snapshot before exiting.
* DB saved on disk
# Valkey is now ready to exit, bye bye...
```

`SAVE` 与 `BGSAVE` 的关键差别：**前者在主线程里同步写盘，写多大就阻塞多久；后者把活交给子进程**。生产环境只用 `BGSAVE`。

## fork + Copy-on-Write 机制

`BGSAVE` 的完整链路：

1. 主进程调用 `fork()`，内核创建一个子进程。
2. 子进程拿到主进程在 fork 那一刻的**页表副本**，因此拥有同一份「内存镜像」的视图。
3. 两个进程的虚拟地址映射到**同一批物理页**，此时不复制实际数据，只复制页表，所以 fork 很快（但页表大时仍有毫秒级阻塞）。
4. 内核把这些共享页标记为**只读**。主进程若只读数据，双方相安无事。
5. 客户端发来写命令（如 `SET k v`），主进程修改数据触发**缺页异常（Page Fault）**。内核发现该页被 COW 标记，于是分配新的物理页、复制原内容、更新主进程页表为可写，再执行写入。
6. 子进程看到的仍是 fork 瞬间的旧页，把它遍历写出成 RDB 文件，写完退出。

```mermaid
flowchart TD
    A[主进程调用 fork] --> B[内核复制页表 标记共享页只读]
    B --> C[子进程获得 fork 瞬间内存镜像]
    B --> D[主进程继续处理客户端请求]

    C --> E[子进程遍历旧数据]
    E --> F[写 dump.rdb]
    F --> G[写完退出]

    D --> H{写命令到达}
    H -- 修改数据 --> I[触发 Page Fault]
    I --> J[内核分配新物理页 复制内容]
    J --> K[主进程页表改为可写 写入新页]
    K --> L[子进程视图不变 仍读旧页]
    L --> E

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef warn fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class A,B,C,D,E,F,G light;
    class H,I,J,K,L warn;
```

### 为什么快照期间主进程能处理请求

因为子进程写的是**fork 时刻的一致性视图**，它和主进程之后的数据写入互相隔离：主进程写的数据通过 COW 进入新页，子进程看不到也不需要看。所以：

- 主进程**只在 fork 复制页表那一瞬间阻塞**，之后正常读写。
- 快照文件反映的是 fork 那一刻的数据，不包含快照期间的新写入——这正是「时间点快照」的含义。
- 新写入的数据要等下一次快照（或 AOF）才能落盘。

### 页表与 COW 的代价

- **页表**：虚拟地址到物理地址的映射表。fork 复制的是页表，不是全量数据，所以快；但数据量大时页表本身也大，复制会造成毫秒到秒级阻塞（`INFO persistence` 的 `latest_fork_usec` 可观测）。
- **COW 内存翻倍**：写流量越大，被复制的页越多，内存占用越接近翻倍。如果系统判断剩余内存不足以支撑 COW，fork 会直接失败。
- **OOM 风险**：fork 后主进程疯狂写入导致大量 COW，可能触发 OOM，子进程甚至主进程被 kill。这是大实例用 RDB 的主要隐患。

## 关键配置

| 配置 | 默认值 | 含义与建议 |
| --- | --- | --- |
| `save m n` | `3600 1 300 100 60 10000` | 触发 BGSAVE 的规则；生产可关闭自动快照，交给 AOF + 定时 `BGSAVE` |
| `stop-writes-on-bgsave-error` | `yes` | 快照失败后禁写，避免「以为存上了其实没存」；排障完再手动恢复 |
| `rdbcompression` | `yes` | 对字符串做 LZF 压缩，省磁盘但费 CPU |
| `rdbchecksum` | `yes` | 文件尾 CRC64 校验，加载时验证完整性 |
| `rdb-version-check` | `strict` | 遇到更高版本 RDB 时的严格程度 |
| `dbfilename` | `dump.rdb` | 快照文件名 |
| `dir` | `./` | 快照与 AOF 的存放目录 |
| `rdb-del-sync-files` | `no` | 主从同步后是否删除临时 RDB 文件 |

## RDB 文件格式（了解即可）

一个 RDB 文件大致由这几部分组成：

- 文件头：魔数 `REDIS` + 版本号。
- 数据区：按数据库编号依次记录每个 key 的类型、编码、过期时间、key 和 value。
- 文件尾：CRC64 校验和。

因为是二进制且经过压缩，RDB 比同等数据的 AOF 小得多，载入时直接反序列化进内存，所以恢复快。这也是主从全量同步选择 RDB 而不是 AOF 的原因。

## 观察点与练习

1. 执行 `BGSAVE` 后立即 `INFO persistence`，关注 `rdb_bgsave_in_progress`、`rdb_changes_since_last_save`、`latest_fork_usec`。
2. 写入 100 万 key 后执行 `BGSAVE`，用 `top -H -p <PID>` 观察子进程线程，理解 fork 出来的独立进程（见 [05 线程模型](../05-core-principles/thread-model.md)）。
3. 用 `CONFIG SET save ""` 关闭自动快照，观察 `rdb_changes_since_last_save` 一直增长，再手动 `BGSAVE` 归零。
4. 把 `stop-writes-on-bgsave-error` 打开，把 `dir` 改成不可写目录触发 `BGSAVE` 失败，验证写命令被拒绝的行为（实验后记得还原）。

## 配套代码

本阶段没有新增 Java 代码——RDB 是纯服务端行为。`infra-redis` 里与持久化观察相关的仍是 `InspectionService`：

- `GET /api/redis/info` 返回的 `Properties` 中包含 `persistence` 段落，可提取 `rdb_last_bgsave_status` 等指标做监控告警。
- `infra-redis/docker-compose.yml` 通过 `--save 900 1 ...` 开启 RDB，并把数据卷挂到 `lab-redis-data`，重启容器可验证快照恢复。

生产建议：**不要把 RDB 当唯一持久化**，因为它必然存在快照窗口的数据丢失。下一页看 AOF 如何补齐这个窗口。

## RDB 的适用场景

虽然生产不能只靠 RDB，但它有不可替代的价值：

1. **灾难恢复**：体积小、恢复快，适合做异地冷备，定时把 `dump.rdb` 传到对象存储。
2. **主从全量同步**：主节点 fork 子进程生成 RDB 发给从节点，比发送 AOF 命令流快得多（见 [07 主从复制](../07-high-availability/replication.md)）。
3. **允许丢数据的缓存**：数据可从数据库重建，丢一个快照周期无所谓，用 RDB 最省事。
4. **停机维护**：优雅退出时自动存一次，重启快速恢复。

不适合只用 RDB 的场景：金融、订单等不允许丢几分钟数据的业务——必须用 AOF 或混合持久化。

RDB 文件是单个紧凑二进制文件，便于拷贝、归档和跨版本迁移（注意 `rdb-version-check` 的版本兼容设置），这也是它适合作冷备的另一个原因。

`SAVE` 命令虽然会阻塞主线程，但在停机维护、且确认没有其他客户端写入时，用它生成最后一次快照反而更简单可控——不用等 fork、不用考虑 COW 内存。生产运行中则永远用 `BGSAVE`。

判断一次 fork 是否健康，除了看 `latest_fork_usec`，还要结合系统内存：`INFO memory` 的 `used_memory` 若已接近物理内存，fork 后 COW 几乎没有余量，风险很高。大实例（几十 GB）尤其要谨慎安排快照时机，必要时改用 AOF + 低频 RDB，或直接拆分实例。这样既保留 RDB 的冷备能力，又把 fork 的冲击控制在可接受范围。

一份 RDB 文件保存的是某个确定时刻的完整数据集，这个「时间点」语义也让它在主从全量同步时成为天然的数据基线。

## 深入阅读

- [AOF 日志](aof.md) — 把丢失窗口压到秒级
- [AOF rewrite 与宕机恢复](rewrite-and-recovery.md) — 文件膨胀治理与启动加载顺序

下一步：[AOF 日志](aof.md)。

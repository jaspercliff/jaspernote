# 主从复制

目标：讲清 Redis 主从如何同步数据——PSYNC 的全量与部分复制、`replication ID`/`offset`/`backlog` 三个核心概念，以及为什么复制是异步的、会带来什么不一致。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 主从模型 | 一主多从，`replicaof` 建立复制关系 |
| 全量复制 | PSYNC `?-1`，主节点 bgsave 发 RDB + 缓存期间写命令 |
| 部分复制 | PSYNC `<runid> <offset>`，断线重连后补发缺失数据 |
| replication ID | 标识数据集版本，主节点重启/切换后改变 → 触发全量 |
| offset | 复制流字节偏移，主从各自维护，差值即缺失量 |
| replication backlog | 固定大小环形缓冲区，决定能部分复制的窗口 |
| 异步复制 | 主节点写后立即返回，再异步同步给从节点 |
| 读写分离 | 主写从读，存在复制延迟导致的不一致 |

## 搭建一主两从

用 docker-compose 起一个主节点 + 两个从节点（关键片段）：

```yaml
services:
  redis-master:
    image: redis:7.4-alpine
    container_name: redis-master
    command: redis-server --appendonly yes --repl-backlog-size 10mb
    ports:
      - "6379:6379"

  redis-slave-1:
    image: redis:7.4-alpine
    container_name: redis-slave-1
    command: redis-server --replicaof redis-master 6379 --replica-read-only yes
    ports:
      - "6380:6379"
    depends_on:
      - redis-master

  redis-slave-2:
    image: redis:7.4-alpine
    container_name: redis-slave-2
    command: redis-server --replicaof redis-master 6379 --replica-read-only yes
    ports:
      - "6381:6379"
    depends_on:
      - redis-master
```

或用命令动态建立/断开复制关系：

```bash
REPLICAOF redis-master 6379    # 设为从节点，同时清空本地数据
REPLICAOF NO ONE               # 提升为主节点
```

观察：

```bash
redis-cli -p 6379 INFO replication   # 主：role:master，connected_slaves:2
redis-cli -p 6380 INFO replication   # 从：role:slave，master_host，master_repl_offset
```

## 复制流程：PSYNC

Redis 2.8 之前用 `SYNC`（只能全量），2.8 之后用 **PSYNC**（Partial Sync，支持部分复制）。从节点启动时根据本地状态发送不同的 PSYNC 命令。

### 全量复制

场景：从节点第一次接入，或断线太久 backlog 覆盖不了缺失数据。

```mermaid
sequenceDiagram
    participant S as 从节点
    participant M as 主节点

    S->>M: PSYNC ? -1（首次，无 runid/offset）
    M->>M: 判定全量复制
    M->>M: bgsave fork 子进程生成 RDB
    Note over M: fork 期间及发送期间的新写命令<br/>存入 replication buffer
    M->>S: 发送 RDB 文件
    S->>S: 清空旧数据 载入 RDB
    M->>S: 发送 replication buffer 中的写命令流
    S->>S: 执行命令流 追上主节点
    Note over S,M: 全量同步完成 进入持续增量同步
```

关键点：

1. 主节点 `bgsave` fork 子进程生成 RDB（复用持久化的 fork + COW 机制，见 [04 RDB](../04-persistence/rdb.md)）。
2. 生成和发送 RDB 期间的写命令不能丢，先缓存在 **replication buffer（复制缓冲区）**，等 RDB 发完再以 RESP 命令流发给从节点。
3. 从节点先清空本地数据再载入 RDB，保证和主节点一致。
4. 主节点还可通过 `repl-diskless-sync yes` 走无盘同步：不落磁盘，直接把 RDB 数据流通过网络发给从节点。

### 部分复制

场景：从节点短暂断线重连，且缺失的数据还在 backlog 里。

```mermaid
sequenceDiagram
    participant S as 从节点
    participant M as 主节点

    S->>M: PSYNC <runid> <offset>（重连）
    M->>M: 校验 runid 是否匹配 + offset 是否仍在 backlog 内
    alt 匹配且在范围内
        M-->>S: CONTINUE <offset>
        M->>S: 从 offset 处补发 backlog 中的缺失命令
        S->>S: 执行缺失命令 追上主节点
    else 不匹配或已超出范围
        M-->>S: FULLRESYNC <runid> <offset>
        Note over S,M: 退回全量复制流程
    end
```

部分复制只补发「断线期间缺失的那一小段」，比全量快得多，是主从稳定性的关键。

## 三个核心概念

### replication ID（runid）

一个标识数据集版本的随机字符串。从节点连接主节点时带上上次同步的 runid：

- runid **匹配**：主从数据同源，可尝试部分复制。
- runid **改变**（主节点重启、发生切换）：说明「物是人非」，必须全量复制。

主节点重启后 runid 会变，这是为什么重启主节点会导致所有从节点全量同步。

### offset（复制偏移）

主节点每产生一个字节的复制流，offset 就加 1。主从各自维护：

- 主节点 `master_repl_offset`：已发送给从节点的字节位置。
- 从节点 `slave_repl_offset`：已接收并应用的字节位置。

两者差值就是「从节点落后多少」。差值在 backlog 范围内 → 可部分复制；超出了 → 全量。

```bash
INFO replication | grep offset
# master_repl_offset:1234567
# slave_repl_offset:1234560
```

### replication backlog（复制积压缓冲区）

主节点上的一块**固定大小的环形缓冲区**（默认 1MB，可配 `repl-backlog-size`），保存最近的复制流字节。作用：

- 从节点断线重连时，主节点在 backlog 里找从节点 offset 之后的数据，能找到就部分复制。
- 环形覆盖：新数据不断写入，旧的被覆盖。断线越久、写入越多，越容易被覆盖，最终只能全量。

```conf
repl-backlog-size 10mb     # 按写入速率和预期断线时长估算
repl-backlog-ttl 3600      # 没有从节点后多久释放 backlog
```

**如何估算 backlog 大小**：`写入速率 × 可接受的最大断线时长`。比如每秒 1MB、希望断线 10 分钟还能部分复制，就需要 600MB。设太小会频繁全量同步。

## 异步复制与一致性

Redis 主从复制是**异步**的：

1. 客户端写主节点，主节点执行完**立即返回 OK**。
2. 主节点之后再异步把写命令传播给从节点。

这意味着：

- 写操作在主节点返回成功时，从节点**可能还没收到**。
- 如果此时主节点宕机，这部分数据可能丢失（取决于从节点是否已经收到）。
- 从节点数据总是**短暂落后**于主节点，存在读写分离时的「读不到刚写的数据」问题。

三个相关配置（了解）：

```conf
min-replicas-to-write 1        # 至少 1 个从节点在线才允许写
min-replicas-max-lag 10        # 从节点延迟不超过 10 秒才算在线
```

这两个配置能让主节点在从节点全部掉线时**拒绝写入**，牺牲可用性换一致性，减少「写了但没地方同步」的数据丢失。生产按业务取舍。

### 读写分离的注意点

- 写主读从，从节点默认 `replica-read-only yes`，只读。
- 对「读己之写」要求高的场景（刚写完立刻读），应该读主节点，别读从节点——因为复制延迟可能让你读到旧值。
- 从节点故障不影响写，但会影响读容量。

## 观察点与练习

1. 搭一主两从，主节点写 1000 个 key，从节点 `DBSIZE` 验证同步；`INFO replication` 对比 offset。
2. kill 一个从节点，主节点继续写，重启从节点，观察它走部分复制（日志里 `Partial resynchronization accepted`）还是全量（`Full resync`）。
3. 把 `repl-backlog-size` 设成很小（如 64kb），从节点断线期间大量写入，重连后观察退回全量复制。
4. 用 `MONITOR` 或从节点日志观察主节点发送的命令流，理解 RESP 命令流同步。
5. 配 `min-replicas-to-write 1`，停掉所有从节点后写入，验证主节点拒绝写。

## 配套代码

高可用多节点**没有对应 Java 代码**。客户端侧（如 `infra-redis` 的 Lettuce 连接）如果直连主节点，切换到 Sentinel/Cluster 时只需改连接配置：

- 直连主从：`spring.data.redis.host` 指向主节点地址。
- Sentinel：配置哨兵节点地址，由客户端向 Sentinel 查询当前主节点（见 [Sentinel](sentinel.md)）。
- Cluster：配置集群种子节点，客户端自己路由（见 [Cluster](cluster.md)）。

复制是服务端机制，Java 代码不感知其细节。

## 深入阅读

- [Sentinel](sentinel.md) — 基于主从复制实现自动故障转移
- [04 RDB](../04-persistence/rdb.md) — 全量复制复用的 fork + COW

下一步：[Sentinel](sentinel.md)。

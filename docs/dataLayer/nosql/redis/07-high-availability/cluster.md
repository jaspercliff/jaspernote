# Cluster 集群

目标：讲清 Redis Cluster 如何把数据分布到多个节点——16384 哈希槽与 CRC16 计算、MOVED 与 ASK 重定向的区别、Gossip 协议，以及如何扩缩容。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 数据分片 | 16384 个哈希槽，每个主节点负责一部分槽 |
| 槽位计算 | `CRC16(key) % 16384`，hash tag 控制同槽 |
| 节点角色 | 主节点负责读写与槽，从节点冗余与故障转移 |
| MOVED | 永久性重定向，槽已迁移到别的节点 |
| ASK | 临时性重定向，槽迁移过程中的临时跳转 |
| Gossip | 节点间交换状态，故障检测与配置传播 |
| 扩缩容 | `add-node` + `reshard` 迁移槽 |
| 限制 | 跨槽多键操作被禁止（CROSSSLOT） |

## 搭建三主三从

Cluster 需要至少 3 个主节点。用 docker-compose 起 6 个节点（关键片段）：

```yaml
services:
  redis-6379:
    image: redis:7.4-alpine
    command: >
      redis-server
      --cluster-enabled yes
      --cluster-config-file nodes.conf
      --cluster-node-timeout 5000
      --appendonly yes
      --port 6379
      --cluster-announce-ip 192.168.1.10
      --cluster-announce-port 6379
      --cluster-announce-bus-port 16379
    ports:
      - "6379:6379"
      - "16379:16379"
  # redis-6380 ... redis-6384 同理，端口递增
```

必须用 `--cluster-announce-ip` 通告宿主机可达 IP，否则集群总线连不通、`--cluster create` 会失败。集群总线端口 = 数据端口 + 10000（如 16379），用于节点间 Gossip 通信。

创建集群：

```bash
redis-cli --cluster create \
  192.168.1.10:6379 192.168.1.10:6380 192.168.1.10:6381 \
  192.168.1.10:6382 192.168.1.10:6383 192.168.1.10:6384 \
  --cluster-replicas 1
```

`--cluster-replicas 1` 表示每个主节点配 1 个从节点，自动分配槽位。查看：

```bash
redis-cli -p 6379 cluster nodes
redis-cli -p 6379 cluster info
```

## 哈希槽：数据如何分布

Cluster 不用一致性哈希环，而是把键空间划分成 **16384 个固定槽位**：

```text
slot = CRC16(key) % 16384
```

每个主节点负责一部分连续槽位，例如三主：

- 节点 A：0 ~ 5460
- 节点 B：5461 ~ 10922
- 节点 C：10923 ~ 16383

键落在哪个槽，就由哪个节点负责读写。

### 为什么是 16384

- 槽位信息要在节点间通过心跳传播，16384 个槽用 bitmap 表示只需 2KB，越小越省带宽。
- 16384 足够分散，主节点数增加到几百个时仍能均匀分配。
- 太小（如 1024）容易在节点多时槽分布不均；太大则心跳包过大。

### hash tag：让多个 key 落到同一槽

如果 key 包含 `{...}`，只对花括号里的内容做 CRC16：

```text
user:{1001}:profile 和 user:{1001}:account
→ 都按 "1001" 计算，落到同一槽
```

这是 Cluster 下做多键操作（MULTI、Lua、`MGET`）的前提——把相关的 key 用相同 hash tag 归到同一槽。

### CROSSSLOT 限制

Cluster 只保证**单槽内的多键操作**。跨槽会报错：

```bash
SUNION user:{1}:followers user:{2}:followers
# (error) CROSSSLOT Keys in request don't hash to the same slot
```

原因：跨槽意味着跨节点，需要节点间协调和网络传输，复杂且慢，Cluster 直接禁止。MULTI/EXEC、Lua 脚本也要求所有 key 在同一槽。

## MOVED 与 ASK 重定向

客户端连任意节点发命令，如果该 key 的槽不属于这个节点，节点会返回重定向错误，告诉客户端去哪个节点。

### MOVED：永久重定向

槽已经**稳定地**属于另一个节点。客户端收到后更新本地槽位映射，以后直接连目标节点。

```text
GET name
(error) MOVED 5798 192.168.1.11:6380
```

含义：「`name` 属于槽 5798，那个槽现在由 192.168.1.11:6380 负责，以后直接找它。」

### ASK：临时重定向

槽**正在迁移中**（reshard 过程中）。客户端收到后，**这次**临时连目标节点问一次，但**不更新**本地映射，下次还按原映射发。

```text
(error) ASK 5798 192.168.1.11:6380
```

### 为什么要区分

```mermaid
flowchart TD
    A[客户端向节点 X 发命令] --> B{key 的槽属于 X 吗}
    B -- 是 --> C[节点 X 执行命令]
    B -- 否 --> D{槽是否在迁移中}
    D -- 否 已稳定归属 --> E[返回 MOVED 目标节点]
    D -- 是 正在迁移 --> F[返回 ASK 目标节点]

    E --> G[客户端更新本地槽位映射]
    G --> H[后续直接连目标节点]

    F --> I[客户端本次临时连目标节点]
    I --> J[发送 ASKING 后执行]
    J --> K[不更新映射 下次仍按原路由]

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef green fill:#e6f4ea,stroke:#2f855a,stroke-width:1px,color:#1a202c;
    classDef warn fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class A,B,C light;
    class E,G,H green;
    class F,I,J,K warn;
    class D warn;
```

- **MOVED 是永久的**：槽的归属已经确定，客户端必须更新路由表，否则每次都多一次跳转。
- **ASK 是临时的**：槽还在迁移，可能马上迁完归属就变了。如果此时更新映射，迁移结束后反而错了。所以只临时跳一次，等收到 MOVED 再真正更新。
- 迁移过程中，客户端先向目标节点发 `ASKING`，再发实际命令——`ASKING` 告诉目标节点「我知道这个槽还在迁移，破例让我查一次」。

`redis-cli -c` 的 `-c` 就是开启 cluster 模式，自动处理 MOVED/ASK 跳转，无需手动干预。

## Gossip 协议

Cluster 节点之间通过**集群总线**（端口 = 数据端口 + 10000）用 Gossip 协议交换信息：

- 每个节点周期性随机挑几个节点发送 PING，携带自己知道的部分节点状态。
- 收到 PING 的节点回复 PONG，信息像流言一样在集群中扩散。
- 交换的内容包括：节点身份、槽位分配、主从关系、节点是否下线（PFAIL/FAIL 标记）。

Gossip 的作用：

1. **故障检测**：节点 A 连不上 B，先标记 B 为 PFAIL（可能下线），通过 Gossip 传播；当多数主节点都认为 B 下线，标记为 FAIL 并广播，触发故障转移。
2. **配置传播**：槽位分配变化、新节点加入等信息通过 Gossip 扩散到全集群。
3. **状态收敛**：无需中心节点，各节点最终对集群状态达成一致。

故障转移：主节点 FAIL 后，它的从节点中数据最新的那个通过选举（类似 Raft，需要多数主节点投票）被提升为新主，接管槽位。这点和 Sentinel 类似，但**不需要部署 Sentinel**——Cluster 自带故障转移。

## 扩缩容

### 加入新主节点

```bash
redis-cli --cluster add-node 192.168.1.10:6385 192.168.1.10:6379
```

新节点默认**没有槽位**，需要 reshard 从现有节点迁移一部分槽给它：

```bash
redis-cli --cluster reshard 192.168.1.10:6385
# 交互式输入：迁移多少槽、目标节点 ID、从哪些节点迁移
```

槽迁移时对应 key 也一起迁移，迁移期间的读写靠 MOVED/ASK 保证不中断。

### 加入新从节点

```bash
redis-cli --cluster add-node 192.168.1.10:6386 192.168.1.10:6379 \
  --cluster-slave --cluster-master-id <主节点ID>
```

### 删除节点

```bash
redis-cli --cluster del-node 192.168.1.10:6385 <节点ID>
```

删主节点前必须先把它的槽迁走（`reshard`），否则数据丢失。

## Cluster 的局限

- **不支持跨槽多键操作**（CROSSSLOT），需要 hash tag 规划 key。
- **不支持多数据库**，只有 db0（SELECT 无效）。
- **从节点不提供读写**（默认只读，可作读扩展但不推荐）。
- 客户端必须支持 Cluster 协议（Jedis/Lettuce/Redisson 都支持）。

## 观察点与练习

1. 搭三主三从，`cluster nodes` 看槽位分配，确认三个主节点各占约 5461 个槽。
2. 用 `redis-cli -c` 写不同 key，观察自动跳转；去掉 `-c` 看 MOVED 错误。
3. 用 hash tag 写两个 key，`CLUSTER KEYSLOT user:{1001}:profile` 验证同槽。
4. reshard 迁移槽的过程中，用客户端观察 ASK 重定向（Timing 很难抓，可结合日志理解）。
5. kill 一个主节点，观察其从节点自动提升为新主、槽位接管。

## 配套代码

高可用多节点**没有对应 Java 代码**。客户端接入 Cluster 只需改配置：

```yaml
spring:
  data:
    redis:
      cluster:
        nodes: 192.168.1.10:6379,192.168.1.10:6380,192.168.1.10:6381
```

业务代码无需改。注意：Cluster 下 `AdvancedFeatureService` 的 Lua 脚本和 MULTI 必须保证所有 key 在同一槽（用 hash tag），否则报 CROSSSLOT。

## 深入阅读

- [主从复制](replication.md) — Cluster 节点间的复制基础
- [Sentinel](sentinel.md) — 另一种故障转移方案

下一步：[08 缓存专题](../08-cache/index.md)。

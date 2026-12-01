# 07 高可用与分布式

目标：讲清 Redis 如何从单机走向高可用与水平扩容——主从复制解决数据冗余，Sentinel 解决自动故障转移，Cluster 解决单机容量与写入瓶颈。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 主从复制 | 一主多从、`replicaof`、PSYNC 全量/部分复制、offset/backlog |
| 异步复制 | 主节点写后立即返回，再异步同步给从节点，存在短暂不一致 |
| Sentinel | 监控、主观/客观下线、Leader 选举、自动故障转移、客户端发现 |
| Cluster | 16384 哈希槽、CRC16、MOVED/ASK 重定向、Gossip、扩缩容 |
| 数据分布 | 槽位计算、hash tag、CROSSSLOT 限制 |
| 故障转移 | Sentinel 主从切换 vs Cluster 节点选举 |

## 三个方案解决什么问题

```mermaid
flowchart LR
    A[单机 Redis<br/>容量与单点瓶颈] --> B[主从复制<br/>数据冗余 读写分离]
    B --> C[Sentinel<br/>自动故障转移]
    B --> D[Cluster<br/>水平分片 多主]

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef green fill:#e6f4ea,stroke:#2f855a,stroke-width:1px,color:#1a202c;
    class A light;
    class B green;
    class C,D green;
```

| 方案 | 解决 | 不解决 | 典型规模 |
| --- | --- | --- | --- |
| 主从复制 | 数据冗余、读扩展 | 主节点故障需人工切换 | 1 主 N 从 |
| Sentinel | 主节点故障时自动切换 | 单机容量上限、写性能 | 1 主 N 从 + 奇数哨兵 |
| Cluster | 水平分片、写扩展、自动故障转移 | 跨槽多键操作受限 | 多主多从 |

演进关系：**Sentinel 是主从的「自动化补丁」，Cluster 是真正分布式方案**。两者都要先理解主从复制。

## 学习顺序建议

1. 先搭建一主两从，观察 `INFO replication`、数据同步、读写分离。
2. 再叠加三个 Sentinel，kill 主节点观察日志里的 `+sdown`/`+odown`/`+switch-master`。
3. 最后搭三主三从 Cluster，观察槽位分配、`MOVED` 重定向、扩容 reshard。

## 观察点与练习

1. 一主两从写数据，从节点读验证；`INFO replication` 看 `role`、`master_repl_offset`。
2. kill 主节点，Sentinel 日志里追踪故障转移全过程。
3. Cluster 下用 `redis-cli -c` 写入不同 key，观察自动跳转与槽位计算。

## 配套代码

高可用多节点**没有对应的 Java 代码**——客户端只需改连接地址（Sentinel 配哨兵地址、Cluster 配集群节点），`infra-redis` 的单机服务不用改。本阶段笔记给出可直接搭建的 docker-compose 配置片段。

## 三方案关键机制对照

| 维度 | 主从 + Sentinel | Cluster |
| --- | --- | --- |
| 数据分布 | 全量副本，所有节点数据相同 | 分片，每主只存一部分槽 |
| 写扩展 | 不扩展，只有主节点能写 | 扩展，多主并行写 |
| 容量上限 | 受单机内存限制 | 理论可水平扩展 |
| 故障检测 | Sentinel 的 SDOWN/ODOWN | Cluster 节点 Gossip + PFAIL/FAIL |
| 故障转移 | Sentinel 选 Leader 提升从节点 | 从节点选举，无需额外组件 |
| 客户端路由 | 连 Sentinel 查主节点 | 客户端计算槽位 + MOVED/ASK 重定向 |
| 多键操作 | 支持（单实例内） | 跨槽受限，需 hash tag |
| 部署复杂度 | 一主多从 + 3 个 Sentinel | 至少 3 主 3 从 |

结论：

- 数据量不大、想简单高可用 → **主从 + Sentinel**。
- 数据量大、写压力大、要水平扩容 → **Cluster**。

## 一致性与可用性权衡

Redis 的设计取向是 **AP（可用性优先）**，复制与故障转移都带来短暂的不一致窗口，要心里有数：

| 场景 | 不一致表现 | 原因 |
| --- | --- | --- |
| 主从复制 | 从节点读到旧值 | 异步复制，主节点写后立即返回 |
| 主节点宕机 | 已确认的写可能丢失 | 数据还没同步到从节点 |
| Sentinel 切换 | 切换瞬间短暂不可写 | 选举 + 提升需要时间 |
| Cluster 迁移 | 槽迁移中 ASK 跳转 | 数据正在跨节点搬移 |

缓解手段：

- `min-replicas-to-write` / `min-replicas-max-lag`：从节点不足时主节点拒绝写，牺牲可用性换一致性。
- 对「读己之写」要求高的场景读主节点。
- 业务层接受「最终一致」，用版本号/时间戳处理冲突。

## 选型建议

1. **先问数据量**：单实例内存能装下吗？装得下就不急着上 Cluster。
2. **再问写压力**：单个主节点扛得住吗？扛得住就用主从 + Sentinel。
3. **明确故障转移需求**：能接受人工切换吗？不能就上 Sentinel 或 Cluster。
4. **评估 key 设计**：大量多键操作且无法用 hash tag 归槽，Cluster 会很别扭。

不要一上来就学 Cluster——它是分布式方案，复杂度远高于主从。先把复制和 Sentinel 吃透，理解「故障转移」是怎么回事，再学 Cluster 的槽位与重定向。

## 常见坑

| 坑 | 后果 | 规避 |
| --- | --- | --- |
| Sentinel 用 2 个节点 | 无法达成多数，故障转移卡死 | 用奇数个，至少 3 个 |
| Sentinel 配容器内网 IP | 客户端拿到后连不上 | 配 `announce-ip` 为宿主机可达地址 |
| backlog 太小 | 断线重连频繁全量同步 | 按写入速率 × 断线时长估算 |
| 认为主从复制是强一致 | 读到旧值、故障时丢数据 | 接受最终一致，关键读走主节点 |
| Cluster 跨槽多键 | CROSSSLOT 报错 | 用 hash tag 规划 key |
| Cluster 从节点当写节点 | 只读，写入被拒 | 写走主节点 |

## 关键配置速查

```conf
# 主从
replicaof <host> <port>
replica-read-only yes
repl-backlog-size 10mb
min-replicas-to-write 1
min-replicas-max-lag 10

# Sentinel
sentinel monitor <name> <ip> <port> <quorum>
sentinel down-after-milliseconds <name> 5000
sentinel failover-timeout <name> 60000

# Cluster
cluster-enabled yes
cluster-node-timeout 5000
cluster-announce-ip <ip>
cluster-replicas 1        # --cluster create 参数
```

## 学习建议

严格按「复制 → Sentinel → Cluster」顺序来：Sentinel 建立在复制之上，Cluster 又复用了复制做节点间同步。跳过复制直接学 Cluster，会被 PSYNC、offset、槽位迁移等概念绕晕。每一节都先用 docker-compose 搭起来，再对着 `INFO` 和日志验证原理，比纯读文档有效得多。

## 面试高频问题

1. **主从复制是全量还是增量？** 首次接入或断线太久走全量（PSYNC `?-1`），短暂断线走部分复制（PSYNC `<runid> <offset>`）。
2. **offset / backlog 有什么用？** offset 标记复制进度，backlog 保存最近复制流，用来判断断线后能否部分复制。
3. **Sentinel 如何判定主节点下线？** 单个哨兵 PING 不通标记 SDOWN，达到 quorum 个哨兵认同才标记 ODOWN。
4. **MOVED 和 ASK 区别？** MOVED 是槽归属已定的永久重定向，客户端更新路由；ASK 是迁移中的临时跳转，不更新路由。
5. **Cluster 为什么是 16384 个槽？** 心跳用 bitmap 传播只需 2KB，既够分散又不占太多带宽。
6. **为什么主从复制会丢数据？** 异步复制——主节点写后立即返回，宕机时还没同步到从节点的写就丢了。

## 深入阅读

- [主从复制](replication.md) — PSYNC、offset、backlog
- [Sentinel](sentinel.md) — 下线判定与故障转移
- [Cluster](cluster.md) — 哈希槽、重定向、Gossip、扩缩容

下一步：[主从复制](replication.md)。

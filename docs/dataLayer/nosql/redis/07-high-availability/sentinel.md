# Sentinel 哨兵

目标：讲清 Sentinel 如何监控主从、如何判定主节点下线（SDOWN/ODOWN）、如何选举 Leader 并完成故障转移，以及客户端如何通过 Sentinel 发现当前主节点。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 四大职责 | 监控、通知、自动故障转移、配置提供（服务发现） |
| 部署 | 奇数个 Sentinel（通常 3 个），`sentinel monitor` 配置 |
| 主观下线 SDOWN | 单个哨兵认为主节点不可达 |
| 客观下线 ODOWN | 达到 quorum 的哨兵都认为主节点下线 |
| Leader 选举 | 类 Raft 投票，过半数当选，负责执行故障转移 |
| 新主选举 | 按优先级、复制 offset、runid 挑选从节点 |
| 故障转移 | 提升新主、重配其他从节点、通知客户端 |
| 客户端发现 | 客户端连 Sentinel 查询当前主节点地址 |

## 搭建三 Sentinel

基于上一页的一主两从，再起三个 Sentinel（关键片段）：

```yaml
services:
  sentinel-1:
    image: redis:7.4-alpine
    container_name: sentinel-1
    command: >
      redis-sentinel
      --sentinel announce-ip 192.168.1.10
      --sentinel announce-port 26379
      --sentinel monitor mymaster 192.168.1.10 6379 2
      --sentinel down-after-milliseconds mymaster 5000
      --sentinel failover-timeout mymaster 60000
    ports:
      - "26379:26379"
  # sentinel-2 / sentinel-3 同理，端口 26380 / 26381，配置相同
```

`sentinel monitor mymaster <ip> <port> <quorum>` 的四个参数：

- `mymaster`：监控的主节点逻辑名，随便起。
- `<ip> <port>`：主节点地址。**容器内要写宿主机可达的 IP / announce-ip**，不能写容器内网地址，否则客户端拿到后连不上。
- `quorum`：判定客观下线所需的哨兵票数，通常设为哨兵数的一半取整加 1（3 个哨兵设 2）。

```bash
redis-cli -p 26379 SENTINEL get-master-addr-by-name mymaster   # 查询当前主节点
redis-cli -p 26379 SENTINEL masters                           # 查看监控状态
```

## 四大职责

1. **监控**：周期性 PING 主节点和从节点，检查是否存活。
2. **通知**：节点异常时通过 API 通知管理员或其他程序。
3. **自动故障转移**：主节点挂了，自动把一个从节点提升为主，其他从节点改指向新主。
4. **配置提供**：作为客户端服务发现的权威来源，客户端连 Sentinel 获取当前主节点地址。

## 下线判定：SDOWN 与 ODOWN

### 主观下线（SDOWN）

单个 Sentinel 在 `down-after-milliseconds`（如 5000ms）内 PING 不通主节点，就把它标记为**主观下线**。注意「主观」二字：可能只是这个哨兵自己的网络断了，不代表主节点真挂了。

```text
+sdown master mymaster 192.168.1.10 6379
```

### 客观下线（ODOWN）

标记 SDOWN 后，这个哨兵会向其他哨兵询问：「你们看主节点还活着吗？」如果投票的哨兵中达到 **quorum** 个都认为主节点下线，则标记为**客观下线**，正式启动故障转移流程。

```text
+odown master mymaster 192.168.1.10 6379 #quorum 2/2
```

区分：

- SDOWN 是**单个哨兵的判断**，针对主节点和从节点都可以。
- ODOWN 是**多个哨兵的共识**，只针对主节点（从节点不需要故障转移）。
- quorum 决定「是否客观下线」，Leader 选举决定「谁来动手」，两者票数规则不同。

## 故障转移全流程

```mermaid
flowchart TD
    A[Sentinel 定期 PING 主节点] --> B{PING 超时}
    B -- 是 --> C[标记主观下线 SDOWN]
    C --> D[询问其他 Sentinel 达成共识]
    D --> E{票数达到 quorum}
    E -- 否 --> F[等待其他哨兵意见]
    E -- 是 --> G[标记客观下线 ODOWN]
    G --> H[Sentinel 之间选举 Leader]
    H --> I[类 Raft 投票 过半数当选]
    I --> J[Leader 挑选最优从节点]
    J --> K[提升从节点为新主 REPLICAOF NO ONE]
    K --> L[其他从节点改指向新主]
    L --> M[通知客户端新主地址]
    M --> N[旧主恢复后降为从节点]

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef green fill:#e6f4ea,stroke:#2f855a,stroke-width:1px,color:#1a202c;
    classDef warn fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class A,B,C,D,F light;
    class G,H,I,J,K,L,M,N green;
    class E warn;
```

### Leader 选举

主节点客观下线后，哨兵们要选出一个 Leader 来执行故障转移（避免多个哨兵同时动手造成混乱）：

- 使用**类 Raft 协议**：每个哨兵都可以成为候选者，向其他哨兵拉票。
- 规则：候选者获得的票数**超过半数**（3 个里至少 2 票）才当选。
- 如果一轮没选出（如平票），等待一段时间后重新选举。
- 只有 Leader 能执行后续的从节点提升与重配。

### 新主节点挑选规则

Leader 从健康的从节点中挑一个提升，依次比较：

1. **排除失联太久的从节点**：断开时间超过阈值（`down-after-milliseconds`）的淘汰，数据太旧。
2. **看优先级**：`replica-priority`（默认 100），值越小优先级越高；设为 0 表示永不参与选举。
3. **看复制进度**：`replication offset` 越大（数据越新）越优先。
4. **看 runid**：前面都相同，按运行 ID 字典序选一个（保底手段）。

### 故障转移后的收尾

- 被选中的从节点执行 `REPLICAOF NO ONE` 成为新主。
- 其他从节点执行 `REPLICAOF <新主>` 改指向新主，并从新主同步数据。
- Leader 通过发布订阅通知客户端新主地址。
- 旧主恢复后会收到 `REPLICAOF <新主>`，自动降为从节点（这就是为什么重启旧主不会抢回主位）。

## 客户端服务发现

客户端不应该写死主节点地址，而要连 Sentinel 查询：

1. 启动时连接一组 Sentinel，用 `SENTINEL get-master-addr-by-name mymaster` 拿到当前主节点地址。
2. 连接主节点读写。
3. 订阅 Sentinel 的 `+switch-master` 频道，故障时收到新主地址，自动重连。

主流客户端（Jedis、Lettuce、Redisson）都内置了 Sentinel 支持：配置哨兵地址列表和 master 名，客户端自动完成发现与切换。

```yaml
# Spring Boot 配置 Sentinel 示意（客户端侧）
spring:
  data:
    redis:
      sentinel:
        master: mymaster
        nodes: 192.168.1.10:26379,192.168.1.11:26380,192.168.1.12:26381
```

## 关键配置

```conf
sentinel monitor mymaster 192.168.1.10 6379 2   # 主节点 + quorum
sentinel down-after-milliseconds mymaster 5000   # 多久 PING 不通判 SDOWN
sentinel failover-timeout mymaster 60000         # 故障转移超时
sentinel parallel-syncs mymaster 1               # 同时向新主同步的从节点数
sentinel auth-pass mymaster <password>           # 主节点密码
sentinel announce-ip / announce-port             # 对外通告地址，容器必配
```

`parallel-syncs` 控制故障转移后同时有几个从节点向新主同步。设太大会让新主瞬间承受大量全量同步，设小则同步慢。

## 日志关键词

故障转移时 Sentinel 日志会依次出现：

| 关键词 | 含义 |
| --- | --- |
| `+sdown` | 主观下线 |
| `+odown` | 客观下线 |
| `+new-epoch` | 配置纪元递增，防止旧配置干扰 |
| `+try-failover` | 开始故障转移 |
| `+elected-leader` | 选出 Leader |
| `+selected-slave` | 选中从节点 |
| `+promoted-slave` | 从节点提升为主 |
| `+switch-master` | 切换完成（最重要） |
| `+tilt` | 系统时钟异常，进入自保模式 |

## 观察点与练习

1. 搭三 Sentinel，kill 主节点，用 `redis-cli -p 26379 MONITOR` 或 tail 日志追踪 `+sdown` → `+odown` → `+switch-master` 全过程。
2. 故障转移后用 `SENTINEL get-master-addr-by-name mymaster` 确认新主地址，观察旧主恢复后变成从节点。
3. 把 quorum 设大（如 3），只让部分哨兵存活，观察无法达成 ODOWN、故障转移不发生。
4. 用客户端连接 Sentinel，主节点切换后验证客户端自动重连到新主。

## 配套代码

高可用多节点**没有对应 Java 代码**。`infra-redis` 默认直连单机；接入 Sentinel 时只需把 `application.yml` 的 `spring.data.redis` 改为 sentinel 配置（见上），业务代码（`AdvancedFeatureService` 等）无需改动——这是客户端封装的好处。

## 深入阅读

- [主从复制](replication.md) — Sentinel 依赖的底层机制
- [Cluster](cluster.md) — 不需要 Sentinel 的分布式方案

下一步：[Cluster](cluster.md)。

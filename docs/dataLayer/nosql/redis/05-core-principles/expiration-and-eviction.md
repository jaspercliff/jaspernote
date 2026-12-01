# 过期删除与内存淘汰

目标：讲清 Redis 如何回收内存——过期的 key 怎么删（惰性 + 定期）、内存满了怎么淘汰（LRU/LFU 等策略），以及大 key 和慢查询为什么在单线程模型下尤其危险。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 过期删除 | 惰性删除 + 定期删除组合 |
| 惰性删除 | 访问 key 时才检查过期，过期则删 |
| 定期删除 | `serverCron` 抽样检查过期字典，分批删除 |
| 内存淘汰 | `maxmemory` 达上限时按 `maxmemory-policy` 淘汰 |
| 淘汰策略 | noeviction / volatile-* / allkeys-*（LRU、LFU、random、ttl） |
| LRU vs LFU | 最近最少用 vs 最不经常用，采样近似实现 |
| 大 key | 删除阻塞、网络传输慢、fork COW 代价高 |
| 慢查询 | `SLOWLOG`、慢命令阻塞单线程 |

## 过期删除：惰性 + 定期

给 key 设置过期时间后，Redis **不会**到点立刻启动删除任务，而是两种机制配合：

### 1. 惰性删除（被动）

当客户端**访问**一个 key 时，Redis 先检查它是否过期：

- 已过期 → 立即删除，返回不存在（如 `GET` 返回 nil）。
- 未过期 → 正常返回。

好处是「只在碰到时才做」，成本低；坏处是如果过期 key 永远没人访问，它会一直占着内存。

### 2. 定期删除（主动）

`serverCron` 每隔一段时间（默认 100ms 一次，由 `hz` 控制）主动清理：

1. 从**过期字典**里随机抽取一批 key（默认 20 个，`ACTIVE_EXPIRE_CYCLE_KEYS_PER_LOOP`）。
2. 删除其中已过期的。
3. 如果这一批里过期比例超过 25%，说明过期 key 还很多，**继续下一轮抽样**，直到比例降下来或达到时间上限（默认不超过 25ms）。
4. 时间到了就停止，避免一次删太多阻塞主线程。

这是典型的「抽样 + 分批 + 限时长」策略：在主线程里做，但不能做太久。

```mermaid
flowchart TD
    A[key 设置过期时间] --> B[写入过期字典 expires]
    B --> C{过期后是否被访问}
    C -- 是 --> D[惰性删除 访问时检查并删除]
    C -- 否 --> E[定期删除路径]

    E --> F[serverCron 每 100ms]
    F --> G[从过期字典随机抽 20 个 key]
    G --> H[删除其中已过期的]
    H --> I{过期比例超 25% 且未超时长}
    I -- 是 --> G
    I -- 否 --> J[本轮结束 等下次 serverCron]

    D --> K[释放内存]
    J --> L{内存是否达 maxmemory}
    L -- 是 --> M[触发内存淘汰]
    L -- 否 --> N[正常服务]

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef green fill:#e6f4ea,stroke:#2f855a,stroke-width:1px,color:#1a202c;
    classDef warn fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class A,B,C,E,F,G,H,J,L,N light;
    class D,K,M green;
    class I warn;
```

### 为什么两种都要

- 只靠惰性：没人访问的过期 key 永远不删，内存泄漏。
- 只靠定期：要么删不及时浪费内存，要么扫太狠阻塞主线程。
- 两者结合：访问时兜底、后台抽样清理，且用「限时 25ms」保护主线程。

### 一个坑：过期 key 太多导致延迟

如果短时间内大量 key 同时过期，定期删除会反复抽样多轮（每轮 25ms），主线程被持续占用，客户端请求延迟上升。所以设置 TTL 时建议**加随机抖动**，把过期时间打散，避免集中过期。这正是 `infra-redis` 里 `RedisDemoProperties.Cache.jitterMaxSeconds` 的用途。

## 内存淘汰：maxmemory 与策略

当 `used_memory` 达到 `maxmemory`，Redis 按 `maxmemory-policy` 淘汰 key 腾出空间。

```conf
maxmemory 256mb
maxmemory-policy allkeys-lru
```

配套 `infra-redis/docker-compose.yml` 正是这个配置（`--maxmemory 256mb --maxmemory-policy allkeys-lru`）。

### 八种策略

| 策略 | 含义 | 适用 |
| --- | --- | --- |
| `noeviction` | 不淘汰，写入直接报错 | 默认；不允许丢数据的场景 |
| `volatile-lru` | 从设了过期时间的 key 里淘汰最近最少用的 | 缓存 + 部分持久数据混用 |
| `allkeys-lru` | 从所有 key 里淘汰最近最少用的 | 纯缓存场景（推荐） |
| `volatile-lfu` | 设了过期时间的 key 中淘汰最不经常用的 | 有热点区分且带 TTL |
| `allkeys-lfu` | 所有 key 中淘汰最不经常用的 | 热点稳定、长期缓存 |
| `volatile-random` | 设了过期时间的 key 中随机淘汰 | 少用 |
| `allkeys-random` | 所有 key 中随机淘汰 | 少用 |
| `volatile-ttl` | 设了过期时间的 key 中淘汰剩余 TTL 最短的 | 想优先淘汰快过期的 |

记忆方法：

- `volatile-*` 只看**设了过期时间**的 key；`allkeys-*` 看**所有** key。
- 纯缓存用 `allkeys-lru` 或 `allkeys-lfu`；允许丢数据换可用性。
- 缓存和持久化数据混用时才用 `volatile-*`，保证不淘汰没设 TTL 的业务数据。
- `noeviction` 是默认，内存满了写命令会报错——别在缓存场景用默认配置。

### LRU 与 LFU 的近似实现

Redis **没有**用精确的 LRU/LFU 链表（那需要额外内存和维护成本），而是**随机采样 + 近似**：

- **LRU**：每个 key 记录一个 24bit 的「上次访问时间戳」（精度到秒）。淘汰时随机抽 N 个 key（`maxmemory-samples`，默认 5），淘汰其中最久没访问的。抽样的 N 越大越接近精确 LRU，但开销越高。
- **LFU**（4.0+）：用 4bit 计数器记录访问频率（0~15），按分钟衰减，配合「上次访问时间」做二级排序。淘汰时抽样选访问频率最低的。

因为是近似，偶尔会误淘汰热点 key，但在采样数足够（如 10）时效果已很接近精确算法，且内存/CPU 开销可控。

### 淘汰触发时机

每次执行写命令导致内存超限时，主线程会同步执行淘汰，直到降到 `maxmemory` 以下。所以淘汰过程本身也会带来延迟——`maxmemory` 设得太贴近实际用量，会频繁触发淘汰。生产要留一定水位余量。

## 大 key 与慢查询

在单线程模型下，下面两类问题尤其致命：

### 大 key

「大」不只是 value 字节数大，还包括集合元素多（一个 Set 几百万成员）。危害：

1. **删除阻塞**：直接 `DEL` 大 key，释放内存可能耗时很久，阻塞主线程。用 `UNLINK`（lazy free）异步删除，交给 BIO 线程（见 [线程模型](thread-model.md)）。
2. **网络传输慢**：大 value 读写占用大量带宽，IO 线程和主线程都被拖慢。
3. **fork COW 代价高**：大 key 所在的页在持久化期间被修改，COW 复制开销大。
4. **数据倾斜**：Cluster 模式下大 key 会集中在一个槽位，导致节点负载不均。

排查：

```bash
redis-cli --bigkeys          # 扫描各类型最大的 key
redis-cli --memkeys          # 按内存占用扫描（4.0+）
```

治理：拆分大 key（如把一个大 Hash 按业务维度拆成多个）、压缩 value、用 `UNLINK` 删除。

### 慢查询

用 `SLOWLOG` 定位：

```bash
CONFIG SET slowlog-log-slower-than 10000   # 超过 10ms 记录（微秒单位）
CONFIG SET slowlog-max-len 128             # 保留条数
SLOWLOG GET 10                             # 看最近 10 条
SLOWLOG RESET                              # 清空
```

常见慢命令与替代：

| 慢操作 | 原因 | 替代 |
| --- | --- | --- |
| `KEYS *` | 遍历全键空间，阻塞主线程 | `SCAN` 分批 |
| `SORT` 大集合 | 排序耗时 | 业务侧排序或预计算 |
| `SUNION`/`SINTER` 大集合 | 集合运算耗时 | 离线计算，或控制集合大小 |
| 一次性 `DEL` 大 key | 释放内存阻塞 | `UNLINK` |
| `LRANGE 0 -1` 超大 List | 返回数据量大 | 分页 |

## 观察点与练习

1. `INFO memory` 看 `used_memory`、`maxmemory`、`evicted_keys`，观察淘汰是否发生。
2. 把 `maxmemory` 设小、`maxmemory-policy` 设为 `allkeys-lru`，持续写入，观察 `evicted_keys` 增长。
3. 设置一批带不同 TTL 的 key，`INFO stats` 看 `expired_keys`，验证惰性 + 定期删除。
4. 给一批 key 设置同一时刻过期，观察延迟抖动；加上随机抖动后对比。
5. 用 `SLOWLOG GET` 找出项目里的慢命令，用 `--bigkeys` 找出大 key。

## 配套代码

- `GET /api/redis/info`、`/api/redis/slowlog` → `InspectionService`：`INFO memory` 的 `evicted_keys`、`INFO stats` 的 `expired_keys` 配合 `SLOWLOG` 是 Java 侧排查内存与慢查询的入口。
- 抖动参数来自 `RedisDemoProperties.Cache.jitterMaxSeconds`（配 `application.yml` 的 `redis-demo.cache.jitter-max-seconds: 30`），用于打散 TTL，避免集中过期。
- 大 key 治理：删除时用 `UNLINK` 而非 `DEL`，对应 Lettuce 的 `unlink` 方法。

## 深入阅读

- [线程模型](thread-model.md) — lazy free 与 BIO 线程
- [事件循环](event-loop.md) — `serverCron` 在事件循环中的位置

下一步：[06 事务与高级特性](../06-advanced/index.md)。

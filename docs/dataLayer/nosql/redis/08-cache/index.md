# 08 缓存专题

目标：能说清缓存穿透、击穿、雪崩的成因与对策，掌握 Cache Aside 的读写顺序与一致性边界，识别热 Key / 大 Key 并用工程手段化解。

缓存的本质是**用空间换时间**：把热点数据放在比 DB 快得多的 Redis 里。收益是吞吐和延迟，代价是一致性、复杂度和额外的故障面。这一阶段讨论的就是"代价"部分。

## 知识清单

| 知识点 | 具体内容 | 笔记 |
| --- | --- | --- |
| 缓存收益与代价 | 命中率、延迟、回源压力 vs 一致性、运维复杂度 | 本页 |
| 缓存穿透 | 查询不存在的数据，缓存和 DB 都没有 | [穿透/击穿/雪崩](penetration-breakdown-avalanche.md) |
| 缓存击穿 | 单个热点 Key 过期，瞬间流量打到 DB | [穿透/击穿/雪崩](penetration-breakdown-avalanche.md) |
| 缓存雪崩 | 大量 Key 同时过期或 Redis 宕机 | [穿透/击穿/雪崩](penetration-breakdown-avalanche.md) |
| Cache Aside | 读：先缓存后 DB 回填；写：先 DB 后删缓存 | [一致性](consistency.md) |
| 双写与延迟双删 | 不一致场景、适用边界、最终一致性 | [一致性](consistency.md) |
| 热 Key / 大 Key | 发现方式、危害、拆分与本地缓存 | [热 Key 与大 Key](hot-and-big-key.md) |
| 缓存预热与降级 | 启动预热、定时刷新、兜底与熔断 | [热 Key 与大 Key](hot-and-big-key.md) |

## 一个读请求的决策路径

任何缓存问题都可以还原成"缓存这一层有没有挡住请求"。先建立这个心智模型，再去看三类故障：

```mermaid
flowchart TD
    A[读请求 key] --> B{Redis 命中?}
    B -->|是| C[直接返回 cached]
    B -->|否| D{Bloom/空值标记存在?}
    D -->|不存在| E[穿透防护拦截<br/>直接返回空]
    D -->|可能存在| F[查 DB]
    F --> G{DB 有数据?}
    G -->|否| H[写短 TTL 空值标记<br/>防穿透]
    G -->|是| I[回填缓存<br/>TTL + 随机抖动]
    I --> C
    H --> J[返回空]
```

三类问题就落在这条链路的不同位置：

- **穿透**：DB 也没有数据，请求每次都穿过缓存层 → 卡在 `G → H`。
- **击穿**：数据热门，`B`  miss 的瞬间大量请求同时挤到 `F`。
- **雪崩**：大批 Key 在同一时刻从 `B` 掉到 `F`，或整层 Redis 不可用。

## 命中率与回源：先量化再优化

不要凭感觉调缓存，先看指标：

```bash
INFO stats
# keyspace_hits / keyspace_misses 可算命中率
# expired_keys / evicted_keys 看过期与淘汰压力

INFO commandstats   # 各命令调用次数与耗时
SLOWLOG GET 10      # 慢命令，见 01 基础
```

| 指标 | 含义 | 恶化时先查 |
| --- | --- | --- |
| 命中率 = hits / (hits+misses) | 缓存挡住多少请求 | Key 设计、TTL、预热 |
| 回源 QPS | miss 后打到 DB 的量 | 穿透、击穿、雪崩 |
| expired_keys / evicted_keys | 过期与内存淘汰频率 | TTL 集中、maxmemory 偏小 |
| 大 Value / 慢命令 | 网络与主线程阻塞 | 大 Key、KEYS、HGETALL |

命中率不是越高越好：为了 1% 的命中率加一层复杂逻辑，往往不如把它花在治理大 Key 上。

## 四类问题的对策速查

| 问题 | 一句话成因 | 首选对策 | 备选 |
| --- | --- | --- | --- |
| 穿透 | 查不存在的数据 | Bloom 过滤器 | 空值缓存 + 短 TTL、参数校验 |
| 击穿 | 单个热点 Key 失效 | 逻辑过期（不物理删除） | 互斥锁重建、热点 Key 永不过期 |
| 雪崩 | 大面积 Key 同时失效 | TTL 加随机抖动 | 多级缓存、熔断降级、集群高可用 |
| 一致性 | 缓存与 DB 两份数据 | Cache Aside（先 DB 后删缓存） | 订阅 binlog、延迟双删 |

对策的共同思路只有两条：**让请求不要同时涌向 DB**（拦、错峰、排队），以及**让缓存失效后还有退路**（空值、本地缓存、兜底）。

## 什么时候不该用缓存

缓存不是默认答案，以下场景用了反而更糟：

| 场景 | 原因 | 建议 |
| --- | --- | --- |
| 强一致要求（余额、库存扣减） | 两份数据无法保证原子一致 | 直接走 DB 主库，不缓存 |
| 写多读少 | 每次写都要删缓存，命中率极低 | 先优化 DB，再考虑缓存 |
| 数据集很小、访问均匀 | 收益覆盖不了运维成本 | 直接查 DB |
| 计算极便宜且 DB 足够快 | 多一层网络反而更慢 | 实测后再决定 |
| 无法接受任何旧值 | 最终一致性不满足 | 用锁 / 事务串行化 |

判断顺序：**先测 DB 是否真的是瓶颈，再决定加缓存**。缓存引入的是复杂度，不是免费的性能。

## 缓存的分层位置

一个请求可能经过多层缓存，越靠近用户越快，但数据也越容易旧：

```mermaid
flowchart LR
    U[用户] --> CDN[浏览器 / CDN 缓存]
    CDN --> L1[应用本地缓存<br/>Caffeine]
    L1 --> L2[Redis 分布式缓存]
    L2 --> DB[(DB + 索引)]
    L2 -.回源.-> DB
```

| 层 | 优点 | 代价 |
| --- | --- | --- |
| 本地缓存 | 无网络、最快 | 多实例不一致、占应用内存 |
| Redis | 共享、容量大、可持久化 | 网络 RT、需要运维 |
| DB | 权威数据源 | 最慢，扛不住高并发 |

生产上常见的组合是"本地缓存挡热点 + Redis 挡常规读 + DB 兜底"，这正是 [雪崩对策](penetration-breakdown-avalanche.md) 里多级缓存的思路。

## 命中率实验怎么设计

1. 先清空相关 key，用 `INFO stats` 记录初始 `keyspace_hits` / `keyspace_misses`。
2. 用固定 id 连续请求 100 次，再看这两个计数：第一次 miss，后 99 次应为命中。
3. 换 100 个随机不存在的 id，观察 miss 是否全部穿透到 DB——这就是空值缓存 / Bloom 的用武之地。
4. 把 TTL 调到 1 秒后重复，看 miss 如何随过期回升。

不要用 `FLUSHALL` 清理实验数据（会清掉其他业务），按 `RedisKeys` 前缀用 `SCAN` + `UNLINK` 定点清理。

## 本阶段最容易踩的坑

- 把"缓存雪崩"当成万能名词：先分清是穿透、击穿还是整层不可用，对策完全不同。
- TTL 写死同一个值：批量写入时统一过期是雪崩最常见的起因，加随机抖动成本极低。
- 空值缓存 TTL 太长：数据刚创建却长时间查不到，短 TTL（如 60s）更稳。
- 用 `KEYS` 清理实验数据：生产会阻塞主线程，用 `SCAN` + `UNLINK`。
- 追求强一致：接受最终一致性并设计兜底，比堆复杂机制更实际。
- 忽略大 Key：一个 10MB 的 String 足以让网络和存储层都出问题，见 [热 Key 与大 Key](hot-and-big-key.md)。

## 配套代码

`infra-redis` 的第八阶段实现：

| 类 | 作用 | 端点 |
| --- | --- | --- |
| `CacheService` | Cache Aside 读/写、空值缓存、TTL 随机抖动 | `GET /api/redis/cache/aside`、`POST /api/redis/cache/invalidate` |
| `BloomFilterService` | Bitmap 版教学布隆过滤器 | `POST /api/redis/cache/bloom/add`、`GET /api/redis/cache/bloom/exists` |
| `RedisConfig` | `jsonRedisTemplate`（String key + Jackson value）、Lua 脚本 Bean | — |
| `RedisDemoProperties` | `redis-demo.cache.*` 阈值（TTL、空值 TTL、抖动上限） | — |
| `CacheScenario` | `PENETRATION/BREAKDOWN/AVALANCHE` 场景枚举 | — |

阈值全部来自 `application.yml` 的 `redis-demo` 前缀（`default-ttl-seconds: 300`、`null-value-ttl-seconds: 60`、`jitter-max-seconds: 30`），业务代码里不写魔法值。枚举 `CacheScenario` 与 `LockMode` 都实现 `IEnum<String>`，提供 `getCode()` / `getDesc()`。

## 观察点与练习

1. 用 `GET /api/redis/cache/aside?id=not-exist` 连续请求，观察返回中的 `source` 字段，再用 `SCAN` 看 `lab:redis:product:*:null` 是否写入。
2. `INFO stats` 对比命中前后的 `keyspace_hits` / `keyspace_misses`，亲手算一次命中率。
3. 把 `jitter-max-seconds` 调成 0 再批量写缓存，用 `TTL` 观察过期时间是否整齐——这就是雪崩的温床。
4. `MONITOR` 观察一次 miss 请求实际发出的命令序列（GET → 查库 → SET），对照 [一致性](consistency.md) 的时序图。

下一步：[穿透/击穿/雪崩](penetration-breakdown-avalanche.md)，逐个拆解三类故障。返回：[Redis 学习路线](../index.md)。

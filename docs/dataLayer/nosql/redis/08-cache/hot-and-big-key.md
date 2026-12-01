# 热 Key、大 Key 与缓存预热降级

目标：能发现热 Key 和大 Key，说清它们的危害，并给出拆分、本地缓存、异步删除等可落地的方案。

穿透/击穿/雪崩讲的是"请求量"，这一篇讲的是"数据本身"。Key 太热会把单分区打满，Key 太大则会阻塞主线程——两者都会让Redis 从"加速器"变成"瓶颈"。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 热 Key 发现 | `MONITOR`、`--hotkeys`、业务埋点、慢日志 |
| 热 Key 危害 | 单分区 CPU/带宽打满、连接排队、缓存击穿放大 |
| 热 Key 治理 | 拆分副本 + 随机后缀、本地缓存、读写分离 |
| 大 Key 发现 | `--bigkeys`、`MEMORY USAGE`、RDB 离线分析 |
| 大 Key 危害 | 网络阻塞、主线程卡顿、迁移/删除慢、集群倾斜 |
| 大 Key 治理 | 拆字段/拆集合、分页、压缩、`UNLINK` 异步删除 |
| 缓存预热 | 启动时加载、定时刷新、布隆过滤器预热 |
| 缓存降级 | 本地缓存兜底、默认值、熔断回源 |

## 热 Key

### 发现方式

| 方式 | 做法 | 适用 |
| --- | --- | --- |
| `redis-cli --hotkeys` | 基于 `OBJECT FREQ`（LFU）采样统计 | 临时排查，需要 `maxmemory-policy` 为 LFU |
| `MONITOR` | 实时打印所有命令，客户端聚合统计 | 短时间调试，生产禁长期开 |
| 业务埋点 | 在热点接口记录 Key 访问次数 | 最准，能结合业务语义 |
| `INFO commandstats` + 慢日志 | 看命令分布与耗时异常 | 辅助定位 |

```bash
redis-cli --hotkeys -h 127.0.0.1 -p 6379
redis-cli --bigkeys -h 127.0.0.1 -p 6379   # 顺带能看大 Key
OBJECT FREQ lab:redis:product:1001          # LFU 计数，越大越热
```

`MONITOR` 的性能损耗很大，只在排障窗口开启，见 [01 基础](../01-basic/index.md)。

### 危害

- **单点过热**：Cluster 下 Key 落在固定槽位，一个热点会把某个分片的 CPU、带宽打满，其他分片闲着。
- **放大击穿**：热 Key 一失效，瞬间回源量极大（见 [穿透/击穿/雪崩](penetration-breakdown-avalanche.md)）。
- **连接排队**：单线程处理该 Key 的命令，慢命令会拖住同一实例上的其他请求。

### 治理方案

**方案一：拆分副本。** 把一个 Key 复制成 N 份（`key:1` ~ `key:N`），读的时候随机选一份，把压力分散到不同槽位。写的时候要更新全部分片，适合"读多写少"的热点数据。

**方案二：本地缓存。** 在应用进程内加一层 Caffeine / Guava，热 Key 命中本地就不访问 Redis。注意本地缓存的失效要有短 TTL + 主动通知，否则各实例数据不一致。这正是 [雪崩对策](penetration-breakdown-avalanche.md) 中"多级缓存"的思路。

**方案三：逻辑过期 + 用户线程分摊重建**（击穿治理复用），避免所有人在同一时刻回源。

## 大 Key

### 定义与发现

大 Key 没有绝对标准，经验阈值：

| 类型 | 参考阈值 |
| --- | --- |
| String | value > 10 KB |
| Hash / Set / ZSet / List | 元素数 > 5000（或总大小 > 10 MB） |
| 单个对象序列化后 | > 10 KB 就要警惕 |

```bash
redis-cli --bigkeys                      # 扫描全库，给出各类最大的 Key
MEMORY USAGE lab:redis:key               # 单个 Key 的内存字节数
STRLEN lab:redis:key                     # String 长度
HLEN / LLEN / SCARD / ZCARD <key>        # 集合元素数
```

`--bigkeys` 用 `SCAN` 遍历，不会阻塞服务，但只给抽样结果；精确分析可以对 RDB 做离线分析（如 redis-rdb-tools）。

### 危害

- **网络阻塞**：一次 `GET` 大 Key 返回几 MB，占满带宽，拖慢其他请求。
- **主线程卡顿**：删除、序列化、遍历大 Key 都是主线程操作，`DEL` 一个千万级元素的集合会明显卡顿。
- **集群倾斜 / 迁移失败**：大 Key 无法在槽位间平滑迁移，扩容时成为热点和瓶颈。
- **过期删除慢**：惰性删除遇到大 Key 也是一次大工作量。

### 治理方案

**拆。** 大 Hash 按业务字段拆成多个小 Key，或按用户 ID 分片；大 List 按时间切段；大 Set 拆成多个子集再合并。配套代码里 `DataTypeService.saveUser` 用 Hash 存用户资料，字段多时就要考虑拆分。

**分页 / 增量。** 用 `HSCAN` / `SSCAN` / `ZSCAN` 替代 `HGETALL` / `SMEMBERS`，避免一次取全量。

**拆分示例：** 把一个巨大的用户资料 Hash 按业务维度拆成多个小 Key，读的时候按需取，而不是一次拉全部字段。

```java
// 大 Hash 拆分：base/ext 分开存，避免单 key 字段过多
redisTemplate.opsForHash().putAll("lab:redis:user:1001:base", baseFields);
redisTemplate.opsForHash().putAll("lab:redis:user:1001:ext", extFields);
// 只读需要的字段
redisTemplate.opsForHash().multiGet("lab:redis:user:1001:base", List.of("name", "age"));
```

拆分后要注意：跨分片的原子更新失去了单 Key 的天然原子性，需要 Lua 或多 key 事务来保证，见 [06 高级特性](../06-advanced/index.md)。

**异步删除。** 删除大 Key 用 `UNLINK` 代替 `DEL`：`DEL` 同步释放内存，可能阻塞主线程；`UNLINK` 把回收丢到后台线程，立即返回。

```bash
UNLINK lab:redis:big:key         # 异步删除，推荐
DEL lab:redis:big:key            # 同步删除，大 Key 会阻塞
```

Redis 4.0+ 还提供 `LAZYFREE` 相关配置，让 `FLUSHDB` / `FLUSHALL` 与过期删除也走异步释放。注意：`UNLINK` 只是"不阻塞主线程"，内存释放仍是渐进的，瞬间大量 `UNLINK` 也会堆积后台任务。

## 缓存预热与降级

### 预热

缓存刚启动或大促开始前，主动把热点数据加载进 Redis，避免开服瞬间所有请求回源：

1. **启动预热**：应用启动后跑一次批量加载，或由独立任务从 DB 加载到 Redis。
2. **定时刷新**：对热点 Key 用定时任务续期 TTL，避免到期瞬间的击穿。
3. **布隆过滤器预热**：先把全量有效 id 灌进 Bloom，再开放流量，让无效 id 从入口就被拦截。

```java
// CacheService：回填时 TTL + 随机抖动，既预热又避免整批同时过期
long ttl = properties.cache().defaultTtlSeconds()
        + ThreadLocalRandom.current().nextLong(properties.cache().jitterMaxSeconds());
redisTemplate.opsForValue().set(key, json, Duration.ofSeconds(ttl));
```

### 降级

当 Redis 不可用或回源压力过大时，要有明确的退路：

| 层级 | 降级手段 |
| --- | --- |
| 本地缓存 | 用进程内缓存顶一小段时间（短 TTL） |
| 默认值 / 兜底 | 返回降级内容（如"服务繁忙"默认页），不查 DB |
| 熔断 | Redis 或 DB 连续失败时熔断，直接返回，保护后端 |
| 限流 | 用令牌桶限制回源 QPS，见 [限流实现](../10-projects/lock-and-limiter.md) |

降级是"有损可用"，比"整体不可用"好。关键是**提前写好开关**，而不是故障发生时临时改代码。

## 配套代码与观察点

- `CacheService`：TTL + 抖动回填、空值短 TTL，体现"预热时也要错峰"。
- `RedisConfig`：`jsonRedisTemplate` 用 Jackson 序列化，value 比 JDK 序列化紧凑，能缓解大 Key 的体积问题；见 [序列化](../09-java-integration/redistemplate.md)。
- `InspectionService`：`/api/redis/info`、`/api/redis/slowlog`，用于观察内存水位与慢命令。
- `RedisDemoProperties`：`redis-demo.cache.default-ttl-seconds: 300`、`jitter-max-seconds: 30`。

### 观察点

1. 构造一个 1MB 的 String，分别用 `DEL` 和 `UNLINK` 删除，用 `SLOWLOG GET` 对比主线程耗时。
2. `INFO memory` 看 `used_memory_human` 与 `maxmemory_human`，理解大 Key 对内存水位的影响。
3. 给一个 Key 制造高频读，用 `--hotkeys` 或 `OBJECT FREQ` 确认它能被识别出来。
4. 思考：本地缓存解决了热 Key 的读压力，但带来什么新问题？（多实例不一致、本地内存占用）

下一步：[09 Java 整合](../09-java-integration/index.md)，看 Java 客户端如何与 Redis 通信。返回：[08 缓存专题](index.md)。

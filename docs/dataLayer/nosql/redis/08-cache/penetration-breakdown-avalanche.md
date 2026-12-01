# 穿透、击穿与雪崩

目标：对每一类问题都能回答"是什么 / 为什么 / 怎么解"，并能根据现场现象选对对策，而不是把所有异常都叫"缓存雪崩"。

## 知识清单

| 问题 | 是什么 | 为什么发生 | 首选解法 |
| --- | --- | --- | --- |
| 穿透 Penetration | 请求的数据缓存和 DB 都不存在 | 业务查了不存在的 id、恶意构造参数 | 空值缓存、Bloom 过滤器、参数校验 |
| 击穿 Breakdown | 单个热点 Key 失效瞬间，大量请求同时回源 | 热点 Key 过期、偶发被淘汰 | 逻辑过期、互斥锁重建 |
| 雪崩 Avalanche | 大面积 Key 同时失效或缓存层整体不可用 | TTL 集中、缓存服务宕机 | TTL 随机化、多级缓存、熔断降级 |

三者的关键区别：**穿透的数据从来不存在，击穿只坏在一个热点 Key，雪崩坏在一大片 Key 或整层服务**。

## 缓存穿透

### 是什么 / 为什么

客户端请求一个**根本不存在**的 key：缓存 miss，DB 也查不到，于是每次请求都"穿透"缓存层直击 DB。如果有人用随机 id 刷接口，DB 会被无效查询拖垮。

```bash
GET lab:redis:product:no-such-id   # (nil)
# 没有空值缓存时，下一次同样的请求还是会查 DB
```

### 怎么解

**方案一：空值缓存。** DB 查不到时，也在 Redis 写一个短 TTL 的空标记，后续相同 key 直接命中缓存。代价是占内存、且空值期间新增数据不可见，所以 TTL 要短。

```java
// CacheService#getProduct：DB 为空时写短 TTL 空标记
Product product = loadFromDb(id);
if (product == null) {
    redisTemplate.opsForValue().set(
            key + RedisKeys.CACHE_NULL_SUFFIX,   // <key>:null
            RedisKeys.EMPTY,
            Duration.ofSeconds(properties.cache().nullValueTtlSeconds()) // 60s
    );
    return new ValueResponse(id, RedisKeys.EMPTY, RedisDefaults.SOURCE_NULL_CACHE);
}
```

配套代码里空标记写在 `<key>:null` 上，TTL 为 `null-value-ttl-seconds: 60`。要让空值缓存真正挡住回源，**读路径必须先判断这个标记**（或直接用同一个 key 缓存空值），否则标记写了但没人读——这是改造示例时最容易漏掉的一点。

**方案二：布隆过滤器。** 在缓存之前加一层概率结构：不存在的数据一定被判为不存在，直接返回；可能存在才放行去查缓存和 DB。空间远小于 Set，代价是**有假阳性**（可能误判存在，但绝不会误判不存在）。

```mermaid
flowchart TD
    A[请求 id] --> B{参数合法?}
    B -->|否| X[直接拒绝]
    B -->|是| C{Bloom 判定存在?}
    C -->|一定不存在| Y[返回空<br/>不查缓存不查库]
    C -->|可能存在| D{Redis 命中?}
    D -->|是| E[返回缓存值]
    D -->|否| F[查 DB]
    F -->|有数据| G[回填缓存 + 返回]
    F -->|无数据| H[写短 TTL 空标记 + 返回空]
```

`BloomFilterService` 用 Bitmap 实现教学版布隆过滤器：三个固定哈希种子 `{31, 131, 1319}` 把元素映射到 `1<<20` 个 bit 位，`BLOOM_ADD` / `BLOOM_EXISTS` 两个 Lua 脚本保证多 bit 操作的原子性。

```java
// BloomFilterService：add 与 exists 用同一组固定种子，保证偏移一致
public boolean mightExist(String name, String element) {
    String key = RedisKeys.PREFIX + "bloom" + RedisKeys.SEPARATOR + name;
    Long result = redisTemplate.execute(bloomExistsScript, List.of(key), (Object) offsets(element));
    return result != null && result == 1L;
}
```

```bash
POST /api/redis/cache/bloom/add     {"name":"product","element":"1001"}
GET  /api/redis/cache/bloom/exists?name=product&element=1001
```

生产环境请换 **RedisBloom 模块**（`BF.ADD` / `BF.EXISTS`），教学版只用于理解原理：它不支持删除，且需要按预估数据量调 bit 位数与哈希函数个数来控制误判率。

## 缓存击穿

### 是什么 / 为什么

某个**非常热点**的 Key 恰好过期（或被淘汰），这一瞬间成千上万的请求同时 miss，全部涌向 DB。与穿透不同，这个 Key 在 DB 里是有数据的，只是"重建缓存"的动作被并发放大了。

### 怎么解

**方案一：互斥锁重建。** 只允许一个线程去查 DB 并回填，其余线程短暂等待后重试缓存。强一致、不返回旧值，但会有等待，锁要有超时防止死锁。

```mermaid
flowchart TD
    A[热点 Key miss] --> B{抢到重建锁?}
    B -->|否| C[短暂 sleep 后重查缓存]
    C --> D{命中?}
    D -->|否| B
    B -->|是| E[查 DB]
    E --> F[回填缓存 + 设 TTL]
    F --> G[释放锁]
    G --> H[返回数据]
```

**方案二：逻辑过期（生产更常用）。** 缓存里的 value 带一个"逻辑过期时间"，物理上永不过期。读到逻辑过期时，抢锁的线程异步重建，其余线程**先返回旧值**。好处是不阻塞用户，代价是短暂读到旧数据——对大多数业务可接受。

```text
value = { "data": {...}, "expireAt": 1710000000000 }
读：expireAt 未到 → 直接返回
   expireAt 已到 → 抢锁→返回旧值 + 异步重建；未抢到 → 直接返回旧值
```

选择建议：能容忍短暂旧值就用逻辑过期（用户体验好）；要求"绝不能返回过期数据"才用互斥锁。

## 缓存雪崩

### 是什么 / 为什么

**大量 Key 在同一时间段集中过期**，或 **Redis 实例整体宕机**，导致请求几乎全部涌向 DB。前者是"错峰没做好"，后者是"没有降级退路"。

常见成因：

1. 批量写入时用了同一个固定 TTL，比如启动时把全量商品都设成 300 秒。
2. 缓存服务宕机、网络分区、连接池耗尽。
3. 大 Key 触发阻塞或内存淘汰风暴，把热点一起挤出去。

### 怎么解

**方案一：TTL 随机化（最基础，必做）。** 在基础 TTL 上加一个随机抖动，把过期时刻打散：

```java
// CacheService#getProduct：回填缓存时加随机抖动防雪崩
long ttl = properties.cache().defaultTtlSeconds()
        + ThreadLocalRandom.current().nextLong(properties.cache().jitterMaxSeconds());
redisTemplate.opsForValue().set(key, json, Duration.ofSeconds(ttl));
```

`default-ttl-seconds: 300` + `jitter-max-seconds: 30` 意味着 TTL 落在 `[300, 330)` 秒，同一批 Key 不会再同一秒消失。

**方案二：多级缓存 + 熔断降级。** 本地缓存（Caffeine / Guava）作为 Redis 之前的第二层；Redis 不可用时用本地缓存或兜底默认值顶住，并熔断回源，给 DB 留喘息。

```mermaid
flowchart TD
    A[读请求] --> B[本地缓存 Caffeine]
    B -->|命中| Z[返回]
    B -->|miss| C{Redis 可用?}
    C -->|不可用| D[熔断/降级<br/>返回兜底值或空]
    C -->|可用且命中| E[回填本地缓存 → 返回]
    C -->|可用但 miss| F[查 DB]
    F --> G[回填 Redis + 本地缓存]
    G --> Z
    D --> Z
```

**方案三：高可用部署。** 主从 + 哨兵或 Cluster 避免单点故障，见 [07 高可用](../07-high-availability/index.md)。这一条解决的是"Redis 挂了"，前两条解决的是"Redis 还在但挡不住"。

## 三者对比与选择

| 现象 | 优先怀疑 | 验证手段 | 优先对策 |
| --- | --- | --- | --- |
| 大量请求查同一个不存在的 id | 穿透 | `INFO stats` 看 miss 飙升、DB 慢查询 | Bloom + 空值缓存 |
| 某个热点 Key 过期后 DB 瞬时打满 | 击穿 | 监控该 Key 的 TTL 与 QPS 尖刺 | 逻辑过期 / 互斥锁 |
| 大批 Key 同时失效或 Redis 不可用 | 雪崩 | `expired_keys` 尖刺、`INFO server` 可用性 | 随机 TTL + 多级缓存 |

## 配套代码

- `CacheService`：空值缓存 + TTL 抖动（`GET /api/redis/cache/aside`）。
- `BloomFilterService` + `RedisLuaScripts.BLOOM_ADD/BLOOM_EXISTS`：Bitmap 布隆过滤器（`/api/redis/cache/bloom/add|exists`）。
- `CacheScenario`：三类问题的枚举标识（实现 `IEnum<String>`）。
- `RedisDemoProperties`：`redis-demo.cache.*` 阈值，含 `logical-expire-seconds`，供逻辑过期实验使用。

## 观察点

1. 穿透：先关掉 Bloom 和空值缓存，压测不存在的 id，看 DB QPS；再打开，对比效果。
2. 击穿：给一个热点 Key 设 5 秒 TTL，用脚本持续访问，在过期瞬间观察 DB 查询次数是否出现尖刺。
3. 雪崩：把 `jitter-max-seconds` 改成 0，批量写 100 个 Key，`TTL` 命令确认它们是否同一秒过期。
4. 布隆过滤器要理解"假阳性"：它可能说一个不存在的元素"可能存在"，但绝不会把存在的元素判为不存在。

下一步：[一致性](consistency.md)，看缓存与 DB 之间如何取舍一致性。

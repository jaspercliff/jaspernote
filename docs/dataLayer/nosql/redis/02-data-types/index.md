# 02 核心数据类型

目标：掌握 Redis 9 种常用数据类型的命令、适用场景与编码边界，能在建模时选对结构、避开 big key。

Redis 对外暴露的是**数据类型**（String/Hash/List/Set/ZSet 等），内部由**底层数据结构**实现（SDS、Dict、Quicklist、Listpack、Skiplist、Intset）。同一个类型在不同数据规模下会切换编码，见 [03 底层数据结构](../03-data-structures/index.md)。

## 知识清单

| 类型 | 一句话定位 | 核心命令 | 主要场景 | 底层编码（Redis 7/8） |
| --- | --- | --- | --- | --- |
| [String](string.md) | 最基础的键值对，可存文本/数字/二进制 | SET、GET、INCR、MSET | 缓存、计数器、分布式锁 | int / embstr / raw |
| [Hash](hash.md) | 字段-值的映射，适合对象 | HSET、HGET、HGETALL | 用户资料、配置项 | listpack → hashtable |
| [List](list.md) | 有序、可重复、两端操作快 | LPUSH、RPOP、LRANGE | 消息队列、时间线 | quicklist（节点为 listpack） |
| [Set](set.md) | 无序、去重、支持集合运算 | SADD、SINTER、SISMEMBER | 标签、共同好友、抽奖 | intset → hashtable |
| [ZSet](zset.md) | 每个成员带分数、按分数排序 | ZADD、ZRANGE、ZRANK | 排行榜、延迟队列 | listpack → skiplist + dict |
| [Bitmap](bitmap.md) | 基于 String 的位操作 | SETBIT、BITCOUNT、BITOP | 签到、活跃用户统计 | String（raw） |
| [HyperLogLog](hyperloglog.md) | 概率去重计数，约 12KB | PFADD、PFCOUNT | 大数据量 UV | String（稀疏/稠密） |
| [GEO](geo.md) | 地理位置存取与附近搜索 | GEOADD、GEOSEARCH | 附近的人、门店检索 | ZSet（Geohash 编码） |
| [Stream](stream.md) | 可持久化的消息流，支持消费组 | XADD、XREADGROUP、XACK | 消息队列、事件溯源 | radix tree + listpack |

## 建议学习顺序

```mermaid
flowchart LR
    A[String] --> B[Hash] --> C[List] --> D[Set] --> E[ZSet]
    E --> F[Bitmap] --> G[HyperLogLog] --> H[GEO] --> I[Stream]
```

1. **String → Hash**：最常用，先建立"键的设计"意识（冒号分层、TTL、big key）。
2. **List → Set → ZSet**：理解三种集合语义的差异（有序可重复 / 无序去重 / 按分数排序）。
3. **Bitmap → HyperLogLog**：它们不是独立类型，而是基于 String 的特殊用法，重点看"省内存"的代价。
4. **GEO → Stream**：GEO 是 ZSet 的一层封装；Stream 是功能最复杂的类型，需要消费组与确认机制，放到最后。

## 怎么选：决策速查

| 需求 | 首选 | 原因 |
| --- | --- | --- |
| 缓存对象、存 JSON | String | 最简单，配合 TTL |
| 需要按字段部分读写对象 | Hash | 省去整个对象反序列化 |
| FIFO / LIFO 队列、最新列表 | List | 两端 O(1) 推入弹出 |
| 去重、交并差 | Set | 天然去重，集合运算 O(N) |
| 按分数排序、取 TopN | ZSet | 有序且支持范围查询 |
| 二值状态、按天签到 | Bitmap | 1 字节存 8 个状态 |
| 海量去重计数且允许误差 | HyperLogLog | 固定约 12KB，误差约 0.81% |
| 附近位置搜索 | GEO | 封装 Geohash + ZSet |
| 需要消息确认、重试、多消费者 | Stream | 消费组 + Pending 列表 |

## 通用注意点

- **Key 命名**：统一用冒号分层，如 `lab:redis:user:1001`，配套代码集中在 `RedisKeys`。
- **设置 TTL**：缓存类 key 一律设过期时间，`SET key value EX seconds` 或 `EXPIRE`，避免内存泄漏。
- **警惕 big key**：String 超过 10KB、集合元素/字段过万都要拆分；`redis-cli --bigkeys` 可巡检。
- **编码切换**：小对象用紧凑编码省内存，超过阈值转为哈希/跳表，阈值由 `*-max-listpack-*` 配置控制。
- **禁用 KEYS**：生产环境用 `SCAN` 遍历，见 [01 基础](../01-basic/index.md)。

## 命令速查表

| 需求 | String | Hash | List | Set | ZSet |
| --- | --- | --- | --- | --- | --- |
| 写入 | SET key value | HSET key field value | LPUSH / RPUSH key v | SADD key member | ZADD key score member |
| 读取 | GET key | HGET key field | LINDEX key n | SISMEMBER key m | ZSCORE key m |
| 批量读 | MGET k1 k2 | HMGET key f1 f2 | LRANGE key 0 -1 | SMEMBERS key | ZRANGE key 0 -1 |
| 删除 | DEL key | HDEL key field | LREM key n v | SREM key m | ZREM key m |
| 计数 | INCR key | HINCRBY key f n | LLEN key | SCARD key | ZCARD key |
| 范围/遍历 | GETRANGE | HSCAN | LRANGE | SSCAN | ZRANGEBYSCORE |

## 阶段验收标准

学完本阶段后，应能回答：

1. 缓存一个用户对象，什么时候用 String、什么时候用 Hash？
2. 为什么计数要用 `INCR`，而不是"GET 到 Java 里加一再 SET"？
3. List 做消息队列有什么致命缺陷？Stream 如何解决？
4. 签到场景为什么用 Bitmap 而不是 Set？
5. UV 统计为什么用 HyperLogLog？误差量级是多少？
6. GEO 的底层是什么类型？删除 GEO 成员用什么命令？
7. `ZADD GT` 与 `ZINCRBY` 有什么区别？

## 实验准备

```bash
docker compose -f infra-redis/docker-compose.yml up -d
docker exec -it lab-redis redis-cli

PING                         # PONG
FLUSHDB                      # 仅实验环境可用！生产禁止
```

实验中的 key 统一用 `lab:redis:` 前缀（见 `RedisKeys.PREFIX`），方便用 `SCAN` 批量清理，也避免和他人数据冲突。

## 常见建模反例

| 反例 | 问题 | 改进 |
| --- | --- | --- |
| 把整个用户表存成一个大 Hash | big key，删除与迁移阻塞 | 按用户 ID 拆 key |
| 用 `LRANGE 0 -1` 读消息队列 | 全量拉取，网络与客户端内存压力 | 限制数量，改用 `LPOP` / `BLPOP` |
| 用户 ID 直接作 Bitmap offset | ID 稀疏浪费内存 | 映射到连续序号 |
| 用 Set 统计千万级 UV | 内存爆炸 | 改用 HyperLogLog |
| 用 List 做需要 ACK 的消息队列 | 消费崩溃即丢消息 | 改用 Stream 消费组 |
| key 不设 TTL | 内存只涨不降 | 写入时带 `EX` |

## 阶段自测

1. 用一条命令实现"仅当 key 不存在时写入并设置 30 秒过期"。
2. 设计一个只保留最近 100 条的动态列表，写出写入命令。
3. 用 ZSet 实现延迟队列：写出"写入 10 秒后执行的任务"和"取出到期任务"的命令。
4. 两个 500 万成员的 Set 求交集有什么风险？如何规避？

## 类型选型实战题

先自己想答案，再看提示：

1. **存储商品详情**（读多写少、整体返回给前端）→ 用 String 存 JSON，一次 `GET` 即可，配合 `jsonRedisTemplate`。
2. **用户在线状态**（每个用户一个布尔值，用户 ID 连续）→ 用 Bitmap，`SETBIT key userId 1`，内存最省。
3. **接口日调用量**（高并发累加）→ 用 String + `INCR`，原子且无需加锁。
4. **两个用户群体的交集**（推荐"可能认识的人"）→ 用 Set + `SINTER`。
5. **游戏积分榜**（按分数降序取前 20）→ 用 ZSet + `ZREVRANGE 0 19 WITHSCORES`。
6. **订单超时未支付**（30 分钟后关闭）→ 用 ZSet + score=到期时间戳，或 Stream + 延迟消费。
7. **统计全站日活**（上千万用户，只要数量）→ 用 HyperLogLog，固定 12KB。
8. **附近 3 公里的充电桩** → 用 GEO + `GEOSEARCH BYRADIUS 3 km ASC COUNT 20`。

## 一次完整调用链

以 `GET /api/redis/types/string/get?key=k1` 为例：

```text
浏览器
  → DataTypeController.getString(key)        // HTTP 入口，路径常量来自 RedisEndpoints
  → DataTypeService.getString(key)           // 业务方法
  → StringRedisTemplate.opsForValue().get()  // Spring Data Redis API
  → Lettuce 客户端发送 GET 命令              // 网络传输，见 09 Java 整合
  → Redis 服务端查 Dict → 找到 redisObject   // 见 03 底层数据结构
  → 返回 SDS 中的字节 → 反序列化成 Java String
```

这条链路把阶段 02（命令语义）、03（底层结构）、09（Java 客户端）串在一起。学习每个类型时，最好都能走一遍这个过程，而不是只记几个命令。

## 配套代码

`infra-redis` 的 `DataTypeService`（`com.jasper.redis.service.DataTypeService`）与 `DataTypeController` 提供全部类型的 HTTP 入口，路径前缀 `/api/redis/types/*`，路径常量集中在 `RedisEndpoints`。

| 类型 | 端点 | 方法 |
| --- | --- | --- |
| String | `/api/redis/types/string/set`、`/get`、`/incr` | `setString` / `getString` / `increment` |
| Hash | `/api/redis/types/hash/save`、`/get` | `saveUser` / `getUser` |
| List | `/api/redis/types/list/push`、`/range` | `pushList` / `rangeList` |
| Set | `/api/redis/types/set/add`、`/common` | `addSet` / `commonSet` |
| ZSet | `/api/redis/types/zset/add`、`/top` | `addRank` / `topRank` |
| Bitmap | `/api/redis/types/bitmap/sign`、`/count` | `sign` / `countSign` |
| HyperLogLog | `/api/redis/types/hll/add`、`/count` | `addUv` / `countUv` |
| GEO | `/api/redis/types/geo/add`、`/nearby` | `addGeo` / `nearby` |
| Stream | `AdvancedFeatureService.produce` / `.consume` | 见 [Stream](stream.md) |

下一步：[String](string.md)，按上面顺序逐个学习；想先看内部原理可跳到 [03 底层数据结构](../03-data-structures/index.md)。

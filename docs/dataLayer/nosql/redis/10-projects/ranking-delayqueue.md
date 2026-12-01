# 排行榜与延迟队列

目标：掌握 ZSet 的两个经典用法——按分数排序取 TopN，以及把"到期时间"当分数做延迟队列，并理解 Lua 原子搬运的必要性。

这两个场景看似无关，本质都是 **ZSet 的 score 有业务含义**：排行榜里 score 是积分，延迟队列里 score 是到期时间戳。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 排行榜 | `ZADD` 加分，`ZREVRANGE WITHSCORES` 取 TopN |
| 同分排序 | ZSet 同分按 member 字典序，需要拼接时间戳打破平局 |
| 分页与 TopN | 大榜用分页，避免一次取全量 |
| 延迟队列 | score = 到期毫秒时间戳，`ZRANGEBYSCORE` 取到期任务 |
| Lua 原子搬运 | 到期的成员从 ZSet 移到 List，一步完成 |
| 与 Stream 对比 | Stream 有消费组和 ACK，延迟队列更轻量 |

## 排行榜：ZSet 按分数排序

ZSet 每个 member 关联一个 double 类型 score，Redis 内部用跳表 + 字典实现，插入和范围查询都是对数复杂度，见 [02 核心数据类型](../02-data-types/index.md) 与 [03 底层数据结构](../03-data-structures/index.md)。

```java
// DataTypeService#addRank / topRank
public boolean addRank(String board, String member, double score) {
    return Boolean.TRUE.equals(redisTemplate.opsForZSet()
            .add(RedisKeys.key(RedisKeys.ZSET_RANK, board), member, score));
}

public List<RankItem> topRank(String board, long topN) {
    Set<TypedTuple<String>> tuples = redisTemplate.opsForZSet()
            .reverseRangeWithScores(RedisKeys.key(RedisKeys.ZSET_RANK, board), 0, topN - 1);
    long[] rank = {1};
    return tuples.stream()
            .map(t -> new RankItem(t.getValue(), t.getScore(), rank[0]++))
            .toList();
}
```

对应的命令：

```bash
ZADD lab:redis:rank:game 100 user:1
ZADD lab:redis:rank:game 250 user:2
ZREVRANGE lab:redis:rank:game 0 9 WITHSCORES     # 取前 10 名和分数
ZREVRANK lab:redis:rank:game user:1              # 查某用户排名（0 基于）
ZSCORE lab:redis:rank:game user:1                # 查某用户分数
ZINCRBY lab:redis:rank:game 10 user:1            # 加分
```

```bash
POST /api/redis/types/zset/add   {"board":"game","member":"user:1","score":100}
GET  /api/redis/types/zset/top?board=game&topN=10
```

`topRank` 用 `reverseRangeWithScores`（分数从高到低），并从 1 开始生成名次。

### 同分与工程细节

- **同分排序**：ZSet 中 score 相同的成员按 member 的字典序排列。如果业务要求"先达到者排前面"，可以把 score 设计成带时间戳的小数偏移：

```java
// 积分相同则先达到者排前：用极小的小数部分打破平局
double score = points + (1 - System.currentTimeMillis() / 1e13);
redisTemplate.opsForZSet().add(rankKey, member, score);
```

注意 double 只有约 15 位有效数字，偏移不能影响主分数的比较。
- **分页**：榜单很大时用 `ZREVRANGE key start end` 分段取，别一次拉全量（大 Key 问题，见 [热 Key 与大 Key](../08-cache/hot-and-big-key.md)）。
- **精度**：score 是 double，超过 2^53 的整数会丢精度，一般业务远达不到。
- **实时性**：`ZADD` 是 O(log N)，高频加分没问题；但更新榜单展示要考虑读多写少时的多级缓存。

## 延迟队列：ZSet 当"时间轴"

把任务的**到期毫秒时间戳**作为 score 写入 ZSet，就得到一条按时间排序的任务轴：

```java
// DistributionService#enqueue
public void enqueue(String id, String payload, long delaySeconds) {
    double score = System.currentTimeMillis() + delaySeconds * 1000D;
    redisTemplate.opsForZSet().add(RedisKeys.DELAY_QUEUE, payload, score);
}
```

消费端定时扫描"分数 ≤ 当前时间"的成员，把它们移到就绪 List 供业务处理：

```bash
ZRANGEBYSCORE lab:redis:delay -inf <now> LIMIT 0 20
```

```mermaid
flowchart LR
    A[生产者 enqueue] -->|ZADD score=now+delay| B[(延迟 ZSet)]
    B -->|定时 pollDueTasks| C{Lua: score ≤ now?}
    C -->|否| B
    C -->|是| D[ZREM 从 ZSet 移除]
    D --> E[RPUSH 到就绪 List]
    E --> F[消费者 LPOP 处理]
```

### 为什么搬运必须原子

如果拆成两步：先 `ZRANGEBYSCORE` 读出到期任务，再 `ZREM` + `RPUSH`，多个消费者实例会**同时读到同一批任务**，造成重复消费。Lua 脚本把"查询 + 删除 + 入队"合成一次原子执行：

```java
// RedisLuaScripts.DELAY_POLL
public static final String DELAY_POLL = """
        local ready = redis.call('zrangebyscore', KEYS[1], '-inf', ARGV[1], 'limit', 0, ARGV[2])
        for i, member in ipairs(ready) do
            redis.call('zrem', KEYS[1], member)
            redis.call('rpush', KEYS[2], member)
        end
        return ready
        """;
```

```java
// DistributionService#pollDueTasks
Object result = redisTemplate.execute(delayPollScript,
        List.of(RedisKeys.DELAY_QUEUE, RedisKeys.DELAY_READY),
        String.valueOf(System.currentTimeMillis()),
        String.valueOf(properties.delayQueue().pollBatchSize()));   // 20
```

```bash
POST /api/redis/distribution/delay/enqueue   {"id":"t1","payload":"order-1001","delaySeconds":5}
GET  /api/redis/distribution/delay/poll
```

### 局限与改进

| 局限 | 说明 | 改进 |
| --- | --- | --- |
| 定时轮询开销 | 没有到期任务时空跑 | 按 `poll-interval-millis: 1000` 控制频率；或结合 Keyspace 通知 |
| 消费者崩溃 | 从就绪 List 取出后未处理完，任务可能丢失 | 处理完再 ACK；或搬回 ZSet 重试 |
| 重复 member | `ZADD` 相同 member 会覆盖 score | payload 里带唯一任务 ID，避免业务冲突 |
| 单机单点 | Redis 宕机队列不可用 | 主从 + 哨兵，见 [07 高可用](../07-high-availability/index.md) |

需要**消费组、ACK、重试、多消费者负载均衡**时，优先用 **Stream**（`XADD` / `XREADGROUP` / `XACK`），见 [Stream](../dataType/stream.md)；ZSet 方案胜在简单直观，适合量级不大、能容忍上述局限的场景。

## 配套代码与观察点

- `DataTypeService`：`addRank` / `topRank`，key 前缀 `RedisKeys.ZSET_RANK`，返回 `RankItem`（value、score、rank）。
- `DistributionService`：`enqueue` / `pollDueTasks`，key 为 `RedisKeys.DELAY_QUEUE` 与 `DELAY_READY`。
- `RedisLuaScripts.DELAY_POLL`：原子搬运脚本，返回 Lua 数组，`resultType` 必须是 `List.class`（用 `Object.class` 会导致 Java 侧拿到空数据，详见 [09 序列化踩坑](../09-java-integration/redistemplate.md)）。
- `RedisDemoProperties`：`delay-queue.poll-batch-size: 20`、`poll-interval-millis: 1000`。

### 观察点

1. `ZADD` 三个同分成员，用 `ZRANGE ... WITHSCORES` 看它们的顺序，验证"同分按 member 字典序"。
2. 入队一个 `delaySeconds=5` 的任务，立刻 `poll` 返回空；5 秒后再 `poll`，观察 ZSet 减少、就绪 List 增加。
3. `MONITOR` 观察一次 `poll`：确认是 `EVAL` 一条命令完成 ZRANGEBYSCORE + ZREM + RPUSH。
4. 同时启动两个消费者调用 `poll`，验证不会重复拿到同一任务（Lua 原子性）。

下一步：[源码阅读](source-reading.md)，沿着调用链看这些能力在 Redis 内部如何实现。返回：[10 实战与源码](index.md)。

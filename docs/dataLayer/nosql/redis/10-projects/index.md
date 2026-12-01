# 10 实战与源码

目标：把前面分散的知识落成四个可运行的工程能力（锁、限流、排行榜、延迟队列），并按一条可执行的路线读 Redis 源码。

这一阶段不再引入新概念，而是把已有知识组合起来。每个实战都对应 Redis 的一个核心能力：原子性（Lua）、有序集合（ZSet）、过期与内存（TTL）。

## 知识清单

| 知识点 | 具体内容 | 笔记 |
| --- | --- | --- |
| 分布式锁 | SET NX EX + 随机 token + Lua 安全释放 | [锁与限流](lock-and-limiter.md) |
| 可重入锁 | Redisson RLock + 看门狗续期 | [锁与限流](lock-and-limiter.md) |
| 令牌桶限流 | Lua 原子读写，避免定时线程 | [锁与限流](lock-and-limiter.md) |
| 排行榜 | ZSet 分数排序、TopN | [排行榜与延迟队列](ranking-delayqueue.md) |
| 延迟队列 | ZSet score = 到期时间 + Lua 原子搬运 | [排行榜与延迟队列](ranking-delayqueue.md) |
| 源码阅读 | 启动 → 网络 → 命令 → 结构 → 持久化 → 复制 | [源码阅读](source-reading.md) |

## 四个实战的能力地图

```mermaid
flowchart TD
    A[Redis 核心能力] --> B[Lua 原子执行]
    A --> C[SET NX EX]
    A --> D[ZSet 有序集合]
    A --> E[TTL 过期]
    B --> F[安全释放锁 / 令牌桶限流 / 延迟任务搬运]
    C --> G[简单互斥锁]
    D --> H[排行榜 / 延迟队列]
    E --> I[锁租期 / 队列到期判定]
    F --> J[业务能力]
    G --> J
    H --> J
    I --> J
```

四者共享一条设计原则：**多步操作必须原子**。这也是为什么配套代码把锁释放、限流计数、延迟搬运都写成 Lua 脚本，而不是在 Java 里分两次调用。

## 配套代码总览

`infra-redis` 的第十阶段能力集中在 `DistributionService` 与 `DataTypeService`：

| 能力 | 类 / 方法 | 端点 |
| --- | --- | --- |
| SET NX 锁 + 释放 | `DistributionService.acquireBySetNx` / `release` | `POST /api/redis/distribution/lock/acquire`、`/lock/release` |
| Redisson 可重入锁 | `DistributionService.acquireByRedisson` | `/api/redis/distribution/lock/acquire`（`mode=REDISSON`） |
| 令牌桶限流 | `DistributionService.rateLimit` | `GET /api/redis/distribution/rate-limit` |
| 延迟队列 | `DistributionService.enqueue` / `pollDueTasks` | `POST /api/redis/distribution/delay/enqueue`、`GET /delay/poll` |
| 排行榜 | `DataTypeService.addRank` / `topRank` | `POST /api/redis/types/zset/add`、`GET /types/zset/top` |

基础设施：

- `RedisLuaScripts`：5 个脚本常量，`RELEASE_LOCK` / `RATE_LIMIT` / `DELAY_POLL` / `BLOOM_ADD` / `BLOOM_EXISTS`。
- `RedisConfig`：脚本注册为 `DefaultRedisScript` Bean，调用处按 `RedisBeans` 常量注入。
- `RedisDemoProperties`：租期、等待时间、限流容量/速率、拉取批量等阈值来自 `application.yml` 的 `redis-demo` 前缀。
- `LockMode`：`SET_NX` / `REDISSON` 枚举，实现 `IEnum<String>`。

## 环境准备与运行

配套代码在 `java-lab-temp/infra-redis`，Spring Boot 3 + Java 21，服务端口 18112，Redis 用 Docker 起在 6379：

```bash
# 起 Redis（RDB + AOF 都开）
docker compose up -d
docker exec -it lab-redis redis-cli

# 启动应用
./mvnw -pl infra-redis -am spring-boot:run
```

用 curl 做一轮冒烟：

```bash
# 加锁 → 释放
curl -X POST 'localhost:18112/api/redis/distribution/lock/acquire' \
  -H 'Content-Type: application/json' -d '{"lockName":"order","mode":"SET_NX"}'
curl -X POST 'localhost:18112/api/redis/distribution/lock/release' \
  -H 'Content-Type: application/json' -d '{"lockName":"order","token":"<上一步返回的 token>"}'

# 限流、排行榜、延迟队列
curl 'localhost:18112/api/redis/distribution/rate-limit?resource=order'
curl -X POST 'localhost:18112/api/redis/types/zset/add' \
  -H 'Content-Type: application/json' -d '{"board":"game","member":"user:1","score":100}'
curl 'localhost:18112/api/redis/types/zset/top?board=game&topN=10'
curl -X POST 'localhost:18112/api/redis/distribution/delay/enqueue' \
  -H 'Content-Type: application/json' -d '{"id":"t1","payload":"order-1001","delaySeconds":5}'
curl 'localhost:18112/api/redis/distribution/delay/poll'
```

响应统一是 `com.jasper.result.ApiResult`，业务结果在 `data` 字段里。这些接口是教学实现，用来观察行为，不要直接当生产代码用。

## Lua 脚本工程化三步走

四个实战里反复出现同一个模式，掌握它比背下某个脚本更重要：

| 步骤 | 位置 | 作用 |
| --- | --- | --- |
| 1. 脚本常量 | `RedisLuaScripts` | 文本集中定义，key / 参数全走 KEYS / ARGV |
| 2. 注册 Bean | `RedisConfig` | `DefaultRedisScript` 绑定脚本与 resultType |
| 3. 调用执行 | Service | `@Qualifier` 注入，`redisTemplate.execute(script, keys, args)` |

好处：

- 脚本只在一处维护，业务层只关心传参；
- `resultType` 统一配置，避免每次调用都写类型转换；
- `@Qualifier` + `RedisBeans` 常量消除多 Bean 注入歧义。

新增一个原子操作时照这三步加脚本即可，不需要引入新框架。

## 每个实战的验收标准

| 实战 | 做到什么算过关 |
| --- | --- |
| SET NX 锁 | 并发只有一个成功；token 错误时释放返回 0 且锁仍在 |
| Redisson 锁 | 同一线程可重入两次；业务超时锁自动续期不被抢走 |
| 令牌桶 | 突发流量被削平；空桶后按 refill 速率逐步恢复放行 |
| 排行榜 | 分数变化后排名实时更新；TopN 顺序与分数一致 |
| 延迟队列 | 未到期任务不被消费；一次 poll 不会重复搬运同一任务 |
| 源码阅读 | 能画出一条 SET 命令从 socket 到落盘的调用链 |

验收标准让"我好像懂了"变成"我能验证它确实对"。

## 阶段自检

学完这一阶段，你应该能不看笔记回答下列问题：

| 问题 | 答案要点 |
| --- | --- |
| 为什么释放锁要用 Lua？ | 校验 token 与删除必须原子，拆两步会误删别人的锁 |
| 令牌桶为什么不需要定时线程？ | 用上次补充时间戳按需计算增量 |
| ZSet 为什么能做排行榜和延迟队列？ | score 分别代表积分和到期时间戳 |
| 延迟搬运为什么要原子？ | 否则多个消费者会拿到同一任务 |
| Redisson 看门狗解决什么？ | 业务未结束前自动续期，防止锁提前释放 |
| 源码从哪里开始读？ | `server.c` 的 `main` → 事件循环 → 网络 → 命令执行 |

答不上来的条目直接回到对应笔记重读，再回来看这张表。能讲清楚这六条，说明"知识 → 工程能力"的转化已经完成：不再只是知道命令，而是能判断某个场景下该用哪条命令、如何组合、出问题往哪查。

## 建议学习顺序

1. 先读 [锁与限流](lock-and-limiter.md)：理解 Lua 原子性最直观的例子。
2. 再读 [排行榜与延迟队列](ranking-delayqueue.md)：看 ZSet 一个结构如何支撑两种业务。
3. 最后读 [源码阅读](source-reading.md)：带着"Lua 为什么原子""ZSet 为什么有序"的问题去看实现。

## 观察点与练习

1. 用 `MONITOR` 观察一次完整的加锁 → 释放流程，确认 Lua 脚本以 `EVAL` 形式一次发出。
2. 把 `redis-demo.rate-limit.capacity` 调小，压测限流端点，观察拒绝率变化。
3. 给排行榜灌 100 个成员，用 `ZRANGE ... REV WITHSCORES` 对照 `topRank` 的返回。
4. 用 `ZRANGEBYSCORE` 手动模拟一次延迟任务的到期搬运，再对照 `DELAY_POLL` 脚本。

下一步：[锁与限流](lock-and-limiter.md)。返回：[Redis 学习路线](../index.md)。

# Redis 学习路线

按 **基础 → 数据结构 → 持久化 → 核心原理 → 高可用 → 缓存 → Java 整合 → 源码与实践** 的顺序学习。
不要一上手就学 Cluster、哨兵或缓存框架，先弄清 Redis 为什么快、数据如何存储、命令如何执行。

配套代码：[java-lab-temp/infra-redis](https://github.com/)（Spring Boot 3 + Java 21，端口 18112）。
本页下方「历史主题笔记」是早期按主题组织的记录，新笔记按 10 阶段目录编排，两者并存。

## 阶段导航

| 阶段 | 主题 | 核心问题 |
| --- | --- | --- |
| [01 基础](01-basic/index.md) | 安装、配置、redis-cli、Key 管理 | 如何独立部署并管理一个 Redis 实例 |
| [02 核心数据类型](02-data-types/index.md) | String/Hash/List/Set/ZSet/Bitmap/HLL/GEO/Stream | 每种结构解决什么问题、怎么选 |
| [03 底层数据结构](03-data-structures/index.md) | SDS/Dict/Quicklist/Listpack/Skiplist/Intset | 数据类型背后真正的存储结构 |
| [04 持久化](04-persistence/index.md) | RDB/AOF/混合持久化/fork/COW | 宕机后如何恢复数据 |
| [05 核心原理](05-core-principles/index.md) | 单线程/IO 多线程/事件循环/过期删除/内存淘汰 | Redis 为什么快、内存如何回收 |
| [06 事务与高级特性](06-advanced/index.md) | MULTI/WATCH/Lua/Pipeline/PubSub/Functions | 如何保证多命令的原子性与批量性能 |
| [07 高可用与分布式](07-high-availability/index.md) | 主从/哨兵/Cluster/故障转移 | 单点故障与水平扩容如何解决 |
| [08 缓存专题](08-cache/index.md) | 穿透/击穿/雪崩/一致性/热点 Key | 缓存系统的典型故障与对策 |
| [09 Java 整合](09-java-integration/index.md) | Jedis/Lettuce/RedisTemplate/Redisson | Java 客户端如何与 Redis 通信 |
| [10 实战与源码](10-projects/index.md) | 分布式锁/限流/排行榜/延迟队列/源码阅读 | 把知识串成工程能力 |

## 学习原则

1. **先命令，后结构**：没弄清 ZSet 的使用场景，不要直接钻 Skiplist 源码。
2. **Linux 原理穿插**：IO 多路复用、fork、Copy-on-Write、线程模型要结合 `top`/`strace`/`ss` 观察。
3. **Java 整合放最后**：不要只会用 `RedisTemplate`，要知道它最终如何通过客户端与 Redis 通信。

## 时间与实验环境

每天 1～2 小时，约 5～6 周：基础 2 天、数据类型 5 天、底层结构 5 天、持久化 3 天、
核心原理 5 天、高级功能 3 天、高可用 5 天、缓存专题 5 天、Java 整合 5 天，项目与源码持续。

- **Docker**：跑主从、Sentinel、Cluster 多节点实验。
- **本机 Linux**：用 `top -H`、`strace`、`ss` 观察进程、线程与网络。
- **Valkey**：作为兼容实现对照，第一遍以 Redis 官方文档为主，不并行学两套源码。

## 官方资料

- [Redis 文档](https://redis.io/docs/latest/)
- [Redis University](https://university.redis.io/)
- [Redis 源码](https://github.com/redis/redis)
- [Redis Persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)
- [Replication / Sentinel / Cluster](https://redis.io/docs/latest/operate/oss_and_stack/management/)

## 历史主题笔记（按主题组织）

- [安装与通用命令](deploy/install.md)、[常见通用命令](basic/commonCommand.md)
- 数据类型：[string](dataType/string.md)、[hash](dataType/hash.md)、[list](dataType/list.md)、
  [set](dataType/set.md)、[sortedset](dataType/sortedSet.md)、[stream](dataType/stream.md)、
  [bitmap](dataType/bitmap.md)、[bloomfilter](dataType/bloomfilter.md)、[geo](dataType/geo.md)、
  [hyperloglog](dataType/hyperoglog.md)
- 部署：[persistence](deploy/persistence.md)、[replication](deploy/replication.md)、
  [sentinel](deploy/sentinel.md)、[cluster](deploy/cluster.md)
- Java：[jedis](java/jedis/index.md)、[spring-data-redis](java/springdataredis/index.md)
- 编程能力：[lua](programmability/luascript/index.md)、[function](programmability/function/index.md)
- 问题实战：[缓存穿透](problem/cachePenetration.md)、[缓存击穿](problem/cacheBreakdown.md)、
  [缓存雪崩](problem/cacheAvalanche.md)、[分布式锁](problem/distributedLock.md)、
  [消息队列](problem/mq.md)、[全局 ID](problem/globalId.md)、[超卖](problem/oversell.md)
- 其他：[事务](transaction.md)、[Pipeline](pipeline.md)、[发布订阅](pubsub/pubsub.md)、
  [多字段聚合](mult.md)、[优化](optimization.md)、[规范](spec.md)

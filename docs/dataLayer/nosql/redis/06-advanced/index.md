# 06 事务与高级特性

目标：讲清 Redis 如何保证「多条命令的原子性」以及「批量操作的性能」——事务（MULTI/EXEC/WATCH）、Lua 脚本、Functions、Pipeline、Pub/Sub、Stream 各自解决什么问题、有什么边界。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 事务 | MULTI / EXEC / DISCARD，命令入队后一次性执行 |
| WATCH | 乐观锁，监视 key 是否被其他客户端改动 |
| 与 MySQL 事务区别 | 无回滚、无隔离级别、不满足完整 ACID |
| Lua 脚本 | 服务端原子执行读-改-写，`EVAL`/`EVALSHA` |
| Functions | 7.0+ 脚本管理新方式，支持命名、持久化、加载 |
| Pipeline | 批量发送减少 RTT，非原子 |
| Pub/Sub | 发布订阅，消息不堆积、无 ACK |
| Stream | 消息可持久化、消费组、ACK、_pending 列表 |

## 先分清「原子性」和「性能」两类需求

| 需求 | 方案 | 是否原子 |
| --- | --- | --- |
| 一组操作要么全做要么全不做 | MULTI/EXEC、Lua、Functions | 是 |
| 批量读写压低网络往返 | Pipeline | 否（只是打包发送） |
| 消息通信 | Pub/Sub（实时丢弃）、Stream（可堆积可 ACK） | 各有语义 |

最容易混淆的是 **Pipeline vs 事务 vs Lua**：

- **Pipeline** 只优化网络，把多条命令一次发过去，服务端仍是一条条执行，中间可能被别的客户端插入命令。
- **MULTI/EXEC** 保证这一组命令连续执行不被插入，但**出错不回滚**。
- **Lua** 把逻辑放进服务端执行一次，天然原子且能做「读-改-写」判断，功能最强。

## 事务与 Lua 的关系

Redis 事务能力较弱（不支持回滚），实际生产中：

- 简单的「批量执行」用 MULTI/EXEC。
- 需要「根据读到的值做判断」的原子操作（如分布式锁解锁、限流、延迟队列）用 Lua——这也是本项目 `RedisLuaScripts` 的选择。
- 7.0+ 新项目可考虑 Functions 管理脚本。

## 消息方案怎么选

| 维度 | Pub/Sub | Stream 消费组 |
| --- | --- | --- |
| 消息是否堆积 | 不堆积，离线订阅者收不到 | 持久化，可回溯 |
| ACK 确认 | 无 | 有，未确认进 pending 列表 |
| 消费进度 | 无 | 每个消费者独立记录 |
| 可靠性 | 低，适合实时通知 | 高，适合消息队列 |
| 典型场景 | 配置变更广播、实时推送 | 订单队列、异步任务 |

需要「至少一次投递」语义就选 Stream 消费组；只是「通知一下、错过无所谓」用 Pub/Sub。

## 观察点与练习

1. 用 `redis-cli` 手动跑一遍 MULTI/EXEC，观察 `QUEUED` 与 EXEC 的批量返回。
2. 两个客户端配合，用 `WATCH` 演示乐观锁冲突导致的 EXEC 返回 nil。
3. 对比「逐条 SET 1000 次」与「Pipeline 一次发 1000 条」的耗时差。
4. 对比 Pub/Sub 与 Stream：发布时消费者离线，Pub/Sub 丢失、Stream 上线后可续消费。

## 配套代码

`infra-redis` 对应入口（HTTP 前缀 `/api/redis/advanced`）：

- `POST /api/redis/advanced/transaction` → `AdvancedFeatureService.transaction()`（MULTI/EXEC）
- `POST /api/redis/advanced/pipeline` → `AdvancedFeatureService.pipeline()`
- `POST /api/redis/advanced/lua?key=&delta=` → `AdvancedFeatureService.luaIncr()`
- `POST /api/redis/advanced/pubsub/publish?message=` → `AdvancedFeatureService.publish()`
- `POST /api/redis/advanced/stream/produce`、`GET /api/redis/advanced/stream/consume` → Stream 生产/消费

Lua 脚本常量集中在 `RedisLuaScripts`（release lock / rate limit / delay poll / bloom），阈值来自 `RedisDemoProperties`。详见下面两页。

## 三种原子性方案对比

| 方案 | 原子范围 | 能否条件判断 | 回滚 | 网络往返 | 适用 |
| --- | --- | --- | --- | --- | --- |
| MULTI/EXEC | 一组命令连续执行 | 不能 | 无 | 1 次（EXEC 批量） | 简单批量写 |
| WATCH + MULTI | 乐观锁检查后连续执行 | 有限（冲突重试） | 无 | 多次 | 低并发读-改-写 |
| Lua / Functions | 整个脚本原子执行 | 能（if/循环） | 无 | 1 次 | 分布式锁、限流、复杂原子操作 |

共同点：**都不支持回滚**。Redis 事务的「原子」是「不被插入」而不是「全成功或全回滚」，这是和 MySQL 事务最大的认知差异。

一个判断流程：

1. 只是把一批命令打包、不在乎中途被插入 → **Pipeline**。
2. 要这批命令连续执行、但不需要条件判断 → **MULTI/EXEC**。
3. 要「读到的值决定怎么做」的原子操作 → **Lua**（或 7.0+ 的 Functions）。
4. Lua 在服务端串行执行，没有客户端竞态，反而是高并发读-改-写最稳的方案。

## 常见坑

| 坑 | 后果 | 规避 |
| --- | --- | --- |
| 把 MULTI/EXEC 当 MySQL 事务 | 执行错误后以为会回滚，数据错乱 | 接受「无回滚」，复杂逻辑用 Lua |
| Lua 脚本里写长循环 | 阻塞主线程，全实例延迟 | 脚本要短，避免大范围遍历 |
| Lua 里写死 key | Cluster 路由错误、脚本难复用 | key 走 `KEYS`、参数走 `ARGV` |
| Pub/Sub 当消息队列 | 订阅者离线丢消息 | 用 Stream 消费组 |
| Stream 用 `XRANGE` 轮询当消费 | 无进度、无 ACK、重复消费 | 用 `XREADGROUP` + `XACK` |
| Pipeline 一次发太多 | 输出缓冲区暴涨 | 分批，每批几百到几千条 |

## 关键命令速查

```bash
MULTI / EXEC / DISCARD              # 事务：入队 / 执行 / 放弃
WATCH key / UNWATCH                 # 乐观锁监视 / 取消
EVAL script numkeys key... arg...   # 执行 Lua
EVALSHA sha1 numkeys key... arg...  # 按 SHA 复用脚本
SCRIPT LOAD / EXISTS / FLUSH        # 脚本管理
FUNCTION LOAD / FCALL / LIST        # 7.0+ 函数
XADD stream * field value           # Stream 追加消息
XGROUP CREATE stream group 0        # 创建消费组
XREADGROUP GROUP g c COUNT n STREAMS stream >
XACK stream group id                # 确认消息
XPENDING stream group               # 查看未确认消息
PUBLISH channel msg / SUBSCRIBE channel
```

## 学习建议

先区分「原子性」和「性能」两条主线，再逐项深入：

1. 把 MULTI/EXEC/WATCH 跑一遍，亲眼看到 `QUEUED` 和 EXEC 批量返回，理解它「连续但不回滚」的语义。
2. 用 Lua 写一个原子扣减脚本，体会「读-改-写」放服务端的好处，再对照 `RedisLuaScripts` 里的真实脚本。
3. 用 `redis-benchmark -P` 对比 Pipeline 开关的吞吐，理解 RTT 优化的实际效果。
4. 分别用 Pub/Sub 和 Stream 实现同一通知场景，对比订阅者离线后的行为差异。

## 原理与配置的对应

| 配置 / 命令 | 背后的机制 |
| --- | --- |
| `lua-time-limit` | Lua 脚本最长执行时间，超时只打警告不强制中断（脚本已开始就跑完） |
| `EVALSHA` + `SCRIPT LOAD` | 用 SHA 复用脚本缓存，避免每次传输正文 |
| `FUNCTION LOAD` | 脚本命名并持久化，重启不丢，7.0+ |
| `repl-backlog-size` 与 Lua | 脚本里的写命令同样进复制流，影响从节点同步 |
| `XADD` / `XREADGROUP` | Stream 消费组的进度与 ACK 机制 |

理解「Lua 脚本作为一个命令在单线程里整体执行」，就能明白为什么它天然原子、也为什么脚本不能写太长。

## 面试高频问题

1. **Redis 事务和 MySQL 事务有什么不同？** Redis 不支持回滚，只保证一组命令连续执行不被插入；执行阶段出错只跳过出错命令，前面的不撤销。
2. **Pipeline 为什么快？** 减少 RTT——把多条命令一次发送、一次返回。服务端执行速度没变，且不是原子的。
3. **Pipeline 和 MULTI/EXEC 区别？** 前者只优化网络、不保证连续执行；后者保证连续执行、但不省 RTT。可组合使用。
4. **Lua 脚本为什么原子？** 整个脚本作为一条命令在主线程执行，期间不处理其他请求，能做「读-改-写」判断。
5. **Pub/Sub 和 Stream 区别？** Pub/Sub 消息不堆积、无 ACK；Stream 持久化、可堆积、有消费组和 ACK。
6. **WATCH 是悲观锁还是乐观锁？** 乐观锁——提交时检查 key 是否被改，冲突则 EXEC 返回 nil，由客户端重试。

## 深入阅读

- [事务、Lua 与 Functions](transaction-lua.md) — 原子性的三种实现
- [Pipeline、Pub/Sub 与 Stream](pipeline-pubsub-stream.md) — 批量性能与消息模型

下一步：[事务、Lua 与 Functions](transaction-lua.md)。

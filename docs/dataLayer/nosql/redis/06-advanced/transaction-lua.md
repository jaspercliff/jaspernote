# 事务、Lua 与 Functions

目标：讲清 MULTI/EXEC/WATCH 的工作方式与边界，理解它和 MySQL 事务的本质区别，掌握 Lua 为什么能保证原子性，并了解 7.0+ 的 Functions。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| MULTI/EXEC | 命令入队，EXEC 时连续执行 |
| DISCARD | 清空队列，放弃事务 |
| WATCH | 乐观锁，监视 key 是否被改动 |
| 与 MySQL 区别 | 无回滚、无隔离级别、非完整 ACID |
| 事务错误 | 入队错误 → 整个不执行；执行错误 → 跳过继续，不回滚 |
| Lua 原子性 | 脚本作为一个整体在服务端执行，期间不被插入命令 |
| EVALSHA | 用脚本 SHA 复用缓存，减少传输 |
| Functions | 7.0+ 命名、持久化、可管理的脚本 |

## MULTI/EXEC 基本用法

```bash
MULTI              # 开启事务，返回 OK
SET a 1            # 返回 QUEUED，命令入队不执行
INCR b             # QUEUED
GET a              # QUEUED
EXEC               # 一次性执行队列里的命令，返回结果数组
```

```text
1) OK
2) (integer) 1
3) "1"
```

- `MULTI` 之后客户端进入事务状态，后续命令**先入队**不执行，统一返回 `QUEUED`。
- `EXEC` 时服务端把队列里的命令**连续执行**，中间不会插入其他客户端的命令，最后一次性返回结果数组。
- `DISCARD` 清空队列并退出事务状态。

```mermaid
sequenceDiagram
    participant C as 客户端
    participant R as Redis 主线程
    participant O as 其他客户端

    C->>R: MULTI
    R-->>C: OK
    C->>R: SET a 1
    R-->>C: QUEUED（入队不执行）
    C->>R: INCR b
    R-->>C: QUEUED
    Note over O: 其他客户端的命令此时不会插入执行
    O->>R: SET x 9
    C->>R: EXEC
    R->>R: 连续执行 SET a 1 / INCR b
    R-->>C: [OK, 1]
    Note over R: EXEC 期间命令序列不被打断
```

## WATCH 乐观锁

`WATCH` 用于解决「读-改-写」的并发冲突：

```bash
WATCH balance          # 监视 balance
GET balance            # 读到 100
MULTI
DECRBY balance 30      # 入队
EXEC                   # 若 balance 从 WATCH 后没被改过，执行成功
```

- 如果在 `WATCH` 之后、`EXEC` 之前，被监视的 key 被**其他客户端修改**，`EXEC` 会返回 **nil**（事务取消），客户端需要重试。
- 这是**乐观锁**：不加锁，提交时检查版本，冲突就放弃。
- `UNWATCH` 取消监视；`EXEC` 之后所有 WATCH 自动失效。

适用场景：库存扣减、余额变更等「基于读到的值做修改」且并发不高的场景。高并发下冲突频繁，重试成本高，更适合用 Lua 把判断放到服务端。

## 与 MySQL 事务的本质区别

这是本节的重点。Redis 事务**不是** MySQL 那种 ACID 事务：

| 维度 | MySQL 事务 | Redis 事务 |
| --- | --- | --- |
| 原子性 | 失败可回滚（ROLLBACK） | **无回滚**，执行阶段出错也继续，前面的不撤销 |
| 一致性 | 约束保证 | 只保证命令连续执行，不保证业务一致 |
| 隔离性 | 有隔离级别（RC/RR 等） | 串行执行，但 EXEC 期间不被打断即算隔离 |
| 持久性 | redo log 保证 | 取决于 RDB/AOF 配置 |
| 执行时机 | 语句实时执行 | MULTI 后先入队，EXEC 才执行 |
| 错误语义 | 错误即回滚（取决于引擎） | 两类错误，见下 |

关键结论：**Redis 事务只保证「一组命令连续执行不被插入」，不保证「全成功或全回滚」**。不要把它当数据库事务用。

### 两类错误要分清

1. **入队错误**：命令本身语法错（如 `SETX a 1`）。在 EXEC 之前就能发现，EXEC 时会**取消整个事务**，所有命令都不执行。
2. **执行错误**：命令语法对但运行出错（如对 String 执行 `INCR`、对 List 执行 `HGET`）。这种错误在 EXEC 时才发生，Redis 会**跳过这条命令继续执行后面的**，前面的操作**不回滚**。

```bash
MULTI
SET msg hello       # 成功
LPUSH msg world     # 类型错误，EXEC 时这条失败
GET msg             # 仍会执行
EXEC
# 1) OK
# 2) (error) WRONGTYPE ...
# 3) "hello"
```

这种「错了也继续、不回滚」的行为，是 Redis 事务和 MySQL 事务最大的认知差异。

## Lua 脚本：服务端原子执行

Lua 脚本是解决「读-改-写」原子性的标准方案：

```bash
EVAL "return redis.call('incrby', KEYS[1], ARGV[1])" 1 counter 5
```

为什么原子？因为 Redis 把整个脚本作为**一个命令**在主线程执行，执行期间不会去处理其他客户端请求。脚本里的多条 `redis.call` 是一个不可分割的整体。

```mermaid
flowchart LR
    A[客户端发送 EVAL 脚本] --> B[主线程加载脚本]
    B --> C[脚本内执行 redis.call 读]
    C --> D[脚本内执行 redis.call 改]
    D --> E[脚本内执行 redis.call 写]
    E --> F[返回脚本结果]
    C -.执行期间其他命令排队.-> G[其他客户端等待]

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef warn fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class A,B,F light;
    class C,D,E warn;
    class G warn;
```

Lua 相比 MULTI/EXEC 的优势：

- 能做**条件判断**（if/else），MULTI/EXEC 只能顺序执行。
- 读-改-写都在服务端，避免客户端多次往返和竞态。
- 执行期间完全独占主线程，语义更强。

需要注意：

- **脚本要短**。Lua 脚本跑得久会阻塞主线程（和慢命令一样），严禁在脚本里做长循环或大范围遍历。
- `EVALSHA`：第一次用 `EVAL` 上传脚本，Redis 缓存后返回 SHA，后续用 `EVALSHA <sha>` 调用，避免每次传脚本正文，省带宽。缓存丢失时用 `SCRIPT EXISTS` 判断、`SCRIPT LOAD` 重新加载。
- key 和参数一律通过 `KEYS`/`ARGV` 传入，**不要在脚本里写死 key**——这是 Cluster 正确路由和脚本复用的前提。

### 项目里的 Lua 实践

`infra-redis` 的 `RedisLuaScripts` 集中定义了几个典型脚本，都是「读-改-写」原子场景：

```java
// 比较 token 后删除：解决「误删别人锁」
public static final String RELEASE_LOCK = """
        if redis.call('get', KEYS[1]) == ARGV[1] then
            return redis.call('del', KEYS[1])
        else
            return 0
        end
        """;
```

- `RELEASE_LOCK`：先比对 token 再删除，避免 A 的锁过期后被 B 持有，A 却误删了 B 的锁。
- `RATE_LIMIT`：令牌桶限流，读上次 refill 时间戳、补令牌、扣减、写回，一气呵成。
- `DELAY_POLL`：把到期的 ZSET 成员原子移到就绪 List。
- `BLOOM_ADD` / `BLOOM_EXISTS`：基于 Bitmap 的简化布隆过滤器，多个 bit 位一次操作。

这些脚本都遵循「`KEYS` 传 key、`ARGV` 传参数、逻辑放服务端」的原则。调用入口是 `AdvancedFeatureService.luaIncr()`（`POST /api/redis/advanced/lua`）。

## Functions（Redis 7.0+）

Functions 是 Lua 脚本的「工程化升级」：

- 脚本用 `FUNCTION LOAD` 加载并**命名**，长期保存在服务端，重启后仍在（持久化到 RDB/AOF）。
- 通过 `FCALL` 按名字调用，不用每次传脚本正文。
- 支持库（`FUNCTION LOAD ... LIBRARY`）、版本管理、按名字删除（`FUNCTION DELETE`）。

```bash
FUNCTION LOAD "lua functions.load('mylib', function(keys, args) return redis.call('get', keys[1]) end)"
FCALL mylib 1 mykey
FUNCTION LIST
```

对比 EVAL/EVALSHA：

| 维度 | EVAL/EVALSHA | Functions |
| --- | --- | --- |
| 脚本生命周期 | 缓存，重启丢失 | 持久化，重启仍在 |
| 调用方式 | 传 SHA 或正文 | 按名字 `FCALL` |
| 管理 | 弱 | 有 LIST/DELETE/LOAD 等管理命令 |
| 版本 | Redis 全版本 | 7.0+ |

新项目优先用 Functions 管理复用脚本；老项目或简单场景 `EVALSHA` 足够。

## 观察点与练习

1. 手动执行 MULTI/EXEC，观察 `QUEUED` 与 EXEC 的批量返回。
2. 两个 `redis-cli` 配合：客户端 A `WATCH` 一个 key，客户端 B 改这个 key，A 再 EXEC，观察返回 nil。
3. 演示入队错误与执行错误的区别：前者 EXEC 取消整个事务，后者只跳过出错命令。
4. 用 `EVAL` 执行一个包含 if 判断的原子扣减脚本，再用 `EVALSHA` 复用，观察 `NOSCRIPT` 与 `SCRIPT LOAD`。
5. 调用 `POST /api/redis/advanced/lua?key=xxx&delta=5`，追踪到 `AdvancedFeatureService` 与 `RedisLuaScripts`。

## 配套代码

- `POST /api/redis/advanced/transaction` → `AdvancedFeatureService.transaction()`，用 `SessionCallback` 里的 `multi()` / `exec()` 实现（注意 `SessionCallback` 的 `execute` 是泛型方法，必须用匿名类不能 lambda）。
- `POST /api/redis/advanced/lua` → `AdvancedFeatureService.luaIncr()`，用 `DefaultRedisScript` 执行 `INCR_SCRIPT`。
- 脚本常量与阈值：`RedisLuaScripts`、`RedisDemoProperties`（锁租期 `lease-seconds`、限流 `capacity`/`refill-per-second` 来自 `application.yml`）。

## 深入阅读

- [Pipeline、Pub/Sub 与 Stream](pipeline-pubsub-stream.md) — 批量性能与消息模型

下一步：[Pipeline、Pub/Sub 与 Stream](pipeline-pubsub-stream.md)。

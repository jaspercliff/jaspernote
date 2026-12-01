# 分布式锁与限流实现

目标：手写一个生产可用的 SET NX 锁（含安全释放），理解令牌桶限流为什么必须用 Lua，并能说清 Redisson 锁的补位价值。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| SET NX EX | 原子加锁：key 不存在才设置，同时带过期时间 |
| token | 随机 UUID，标识锁的持有者，防误删 |
| Lua 安全释放 | GET 比较 token 一致才 DEL，两步合一原子 |
| 锁过期 | 业务超时导致锁提前释放，需要续期或看门狗 |
| Redisson RLock | 可重入 + 看门狗，解决复杂场景 |
| 令牌桶 | Hash 存 tokens/ts，按时间差补充，Lua 原子扣减 |

## SET NX 加锁

加锁只有一条命令，关键是**同时设置随机 token 和过期时间**：

```java
// DistributionService#acquireBySetNx
String key = RedisKeys.key(RedisKeys.LOCK, lockName);
String token = UUID.randomUUID().toString();
Boolean ok = redisTemplate.opsForValue().setIfAbsent(
        key, token, Duration.ofSeconds(properties.lock().leaseSeconds())); // SET NX EX
```

对应 Redis 命令：

```bash
SET lab:redis:lock:order <uuid> NX EX 10
# NX：仅当 key 不存在时设置，保证互斥
# EX 10：租期 10s，客户端崩溃也能自动释放
```

为什么 token 必须是随机的：如果 value 是固定值，线程 A 持有锁但业务超时，锁过期后线程 B 加锁成功；A 执行完直接 `DEL`，删掉的是 B 的锁。随机 token 让"谁加的锁谁能删"可校验。

## 安全释放：Lua 校验 + 删除

释放锁要两步："读 token 比对" + "删除"。在 Java 里分两次调用会有竞态：比对通过后、删除前，锁可能已过期并被别人重新加锁，此时删除的还是别人的锁。

```mermaid
sequenceDiagram
    participant A as 线程A(持锁)
    participant B as 线程B
    participant R as Redis
    participant L as Lua 脚本
    A->>R: SET lock tokenA NX EX 10
    Note over A: 业务执行超过 10s，锁过期
    B->>R: SET lock tokenB NX EX 10（成功）
    A->>L: EVAL RELEASE_LOCK(lock, tokenA)
    L->>R: GET lock
    R-->>L: tokenB
    L->>L: tokenB != tokenA → 返回 0，不删
    Note over B,R: B 的锁得以保留
    B->>L: EVAL RELEASE_LOCK(lock, tokenB)
    L->>R: GET lock == tokenB → DEL → 返回 1
```

脚本本身只有几行，但保证了"校验 + 删除"在 Redis 内部一次执行完，不会被其他命令插入：

```java
// RedisLuaScripts.RELEASE_LOCK
public static final String RELEASE_LOCK = """
        if redis.call('get', KEYS[1]) == ARGV[1] then
            return redis.call('del', KEYS[1])
        else
            return 0
        end
        """;
```

```java
// DistributionService#release
Long result = redisTemplate.execute(releaseLockScript, List.of(key), token);
boolean released = result != null && result == 1L;
```

Lua 在 Redis 中是**单线程原子执行**的：脚本执行期间不会被其他客户端命令打断，这是它比"Java 里两次调用"安全的根本原因，见 [06 高级特性](../06-advanced/index.md)。

## 锁过期的其他对策

SET NX + Lua 解决了误删，但没解决"业务没跑完锁就过期"：

| 方案 | 做法 | 代价 |
| --- | --- | --- |
| 租期给足 | `leaseSeconds` 设得大于业务最坏耗时 | 太长则崩溃后锁释放慢 |
| 定时续期 | 业务线程定期 `EXPIRE` 续租（校验 token 后再续） | 要自己写后台线程 |
| Redisson 看门狗 | 内置续期，默认 30s 租期、每 10s 续一次 | 引入 Redisson 依赖 |

可重入、公平锁、联锁等更复杂的需求，直接用 Redisson，见 [Redisson](../09-java-integration/redisson.md)。不要把生产系统建立在"自己写的不可重入锁"上。

## 令牌桶限流

限流要解决的问题：单位时间内只允许 N 次请求。令牌桶比固定窗口更平滑：桶里预先放 `capacity` 个令牌，按 `refillPerSecond` 速率补充，每次请求扣 1 个，扣不到就拒绝。

**为什么必须 Lua**：补充令牌、判断余额、扣减、写回是四步，如果分开执行，并发请求会同时读到"还有 1 个令牌"然后全部放行。

```java
// RedisLuaScripts.RATE_LIMIT（核心逻辑）
local bucket = redis.call('hmget', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(bucket[1])
local ts = tonumber(bucket[2])
if tokens == nil then
    tokens = capacity; ts = now
else
    local elapsed = math.max(0, now - ts) / 1000
    tokens = math.min(capacity, tokens + elapsed * refill)
    ts = now
end
local allowed = 0
if tokens >= 1 then tokens = tokens - 1; allowed = 1 end
redis.call('hset', KEYS[1], 'tokens', tokens, 'ts', ts)
return allowed
```

关键点：

- 用**上次补充时间戳 `ts`** 计算增量，不需要定时线程去刷令牌——"懒补充"是它能纯 Lua 实现的前提。
- `math.min(capacity, ...)` 限制桶容量，避免长期空闲后令牌无限累积。
- 时间由客户端传入 `ARGV[3]`（毫秒），多机时钟差异会带来误差，要求不高时可接受；严格场景用 `TIME` 命令在服务端取时间。
- 返回 `1` 放行、`0` 拒绝，`resultType` 设为 `Long.class`。

```java
// DistributionService#rateLimit
Long allowed = redisTemplate.execute(rateLimitScript, List.of(key),
        String.valueOf(properties.rateLimit().capacity()),        // 10
        String.valueOf(properties.rateLimit().refillPerSecond()),  // 2
        String.valueOf(System.currentTimeMillis()));
boolean pass = allowed != null && allowed == 1L;
```

```bash
GET /api/redis/distribution/rate-limit?resource=order
```

参数来自 `application.yml`：`capacity: 10`、`refill-per-second: 2`。桶 key 由 `RedisKeys.RATE_LIMIT` 加资源名拼出，不同资源互不干扰。

## 配套代码与观察点

- `DistributionService`：加锁 / 释放 / 限流 / 延迟队列，统一 `@RequiredArgsConstructor` + `final` 注入。
- `RedisLuaScripts`：5 个脚本常量，全部通过 `KEYS` / `ARGV` 传参，不写死 key。
- `RedisConfig`：脚本注册为 Bean，`DefaultRedisScript` 指定 `resultType`。
- `RedisDemoProperties`：`lock.lease-seconds: 10`、`lock.wait-seconds: 3`、`rate-limit.capacity: 10`、`refill-per-second: 2`。
- `LockMode`：`SET_NX` / `REDISSON` 选择实现，实现 `IEnum<String>`。

### 观察点

1. `MONITOR` 看一次 `release`：确认是 `EVAL` 一条命令，而不是 `GET` + `DEL` 两条。
2. 故意把 token 传错，观察 `release` 返回 0 且锁仍在——验证防误删。
3. 把租期改成 1 秒、业务 sleep 2 秒，复现"锁提前过期"，再看 Redisson 看门狗如何避免。
4. 连续快速请求限流端点，观察前若干次放行、触顶后拒绝、等待后逐步恢复放行。

下一步：[排行榜与延迟队列](ranking-delayqueue.md)。返回：[10 实战与源码](index.md)。

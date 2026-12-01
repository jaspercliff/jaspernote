# Redisson 分布式对象与锁

目标：理解 Redisson 如何把 Redis 包装成 Java 分布式对象，掌握 `RLock` 的可重入与看门狗机制，知道什么时候该用它而不是手写 SET NX。

RedisTemplate 让你"发命令"，Redisson 让你"用分布式数据结构"。它基于 Netty，提供同步、异步、RxJava 三套 API，最常用的是分布式锁和分布式集合。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| Redisson 定位 | 基于 Netty 的 Redis 客户端 + 分布式对象服务 |
| `RLock` | 可重入、可重试、看门狗自动续期 |
| 看门狗 | 默认 30s 租期，每 10s 续期，解锁或客户端关闭时停止 |
| 分布式对象 | `RBucket`、`RMap`、`RList`、`RRateLimiter`、`RSemaphore` |
| 与 SET NX 对比 | 手写锁要自己解决误删/过期/续期，Redisson 内置 |
| 使用注意 | 锁名要唯一、避免锁长期占用、合理设置等待与租期 |

## 为什么需要 Redisson

手写 `SET key value NX EX 10` 锁要解决三个问题（见 [分布式锁](../10-projects/lock-and-limiter.md)）：

1. **误删**：必须校验 value（token）才能删，用 Lua 保证原子；
2. **过期**：业务没执行完锁就过期，需要续期；
3. **重入**：同一线程再次加锁会死锁，需要计数。

Redisson 把这些都封装好了：

```java
RLock lock = redissonClient.getLock("lab:redis:lock:order");
boolean ok = lock.tryLock(3, 10, TimeUnit.SECONDS);  // 等待 3s，租期 10s
try {
    if (ok) {
        // 临界区
    }
} finally {
    if (ok) lock.unlock();
}
```

## 可重入锁与看门狗

`RLock` 默认支持可重入：同一个线程可以多次 `lock()`，内部用 Hash 结构记录线程 ID 和重入次数，解锁时计数递减到 0 才真正删除 key。

**看门狗（Watch Dog）** 解决"业务没跑完锁就过期"：

```mermaid
sequenceDiagram
    participant T as 业务线程
    participant R as Redisson
    participant S as Redis
    T->>R: tryLock(wait, lease)
    R->>S: HSET 锁 + PEXPIRE 30s
    R->>R: 启动看门狗定时任务
    loop 每 10s（租期 1/3）
        R->>S: PEXPIRE 续期到 30s
    end
    T->>R: unlock()
    R->>S: 校验线程 ID + DEL
    R->>R: 停止看门狗
```

要点：

- 不指定 `leaseTime` 时，Redisson 用默认 30s 租期，看门狗每 10s（租期 1/3）续一次。
- **显式指定 `leaseTime` 会禁用看门狗**——锁到期就是到期，业务没跑完风险自负。
- 客户端崩溃时看门狗随进程停止，锁靠 TTL 自动释放，不会永久死锁。
- `unlock()` 必须放在 `finally`，且只能解自己持有的锁（内部校验线程 ID）。

## 常用分布式对象

```java
// 分布式值
RBucket<String> bucket = redissonClient.getBucket("lab:redis:bucket");
bucket.set("value", Duration.ofMinutes(5));

// 分布式 Map / 集合
RMap<String, String> map = redissonClient.getMap("lab:redis:map");
map.put("k", "v");
RList<String> list = redissonClient.getList("lab:redis:list");
RScoredSortedSet<String> rank = redissonClient.getScoredSortedSet("lab:redis:rank");
rank.add(100, "user:1");   // 对应 ZSet 排行榜

// 分布式限流 / 信号量
RRateLimiter limiter = redissonClient.getRateLimiter("lab:redis:limiter");
limiter.tryAcquire();      // 服务端令牌桶
RSemaphore semaphore = redissonClient.getSemaphore("lab:redis:semaphore");
semaphore.acquire();
```

| 对象 | 对应 Redis 结构 | 典型用途 |
| --- | --- | --- |
| `RBucket` | String | 分布式值、缓存对象 |
| `RMap` | Hash | 分布式配置、共享状态 |
| `RList` / `RSet` | List / Set | 分布式列表、去重集合 |
| `RScoredSortedSet` | ZSet | 排行榜、延迟队列 |
| `RRateLimiter` | Lua + Hash | 分布式限流 |
| `RSemaphore` / `RPermitExpirableSemaphore` | Lua + String | 分布式信号量 |

这些对象用起来像本地 Java 集合，但每次操作都是一次远程调用——不要把它们当本地 `HashMap` 高频遍历，否则 RT 累积会很慢。

## 与 SET NX 锁的对比

| 维度 | SET NX + Lua | Redisson RLock |
| --- | --- | --- |
| 误删防护 | 自己写 Lua 校验 token | 内置线程 ID 校验 |
| 续期 | 自己做定时续期 | 看门狗自动 |
| 可重入 | 不支持，需自己实现 | 原生支持 |
| 等待/公平 | 自己轮询 | 支持等待时间、公平锁 |
| 依赖与复杂度 | 只用 RedisTemplate，轻量 | 多一个 RedissonClient |
| 适用 | 简单互斥、低频临界区 | 复杂业务、长事务、需要可重入 |

配套代码用 `LockMode` 枚举把两种实现放在同一个入口：

```java
public LockResult acquire(String lockName, LockMode mode) {
    if (mode == LockMode.REDISSON) {
        return acquireByRedisson(lockName);   // redissonClient.getLock(...).tryLock(...)
    }
    return acquireBySetNx(lockName);           // SET NX EX + 随机 token
}
```

```bash
POST /api/redis/distribution/lock/acquire   {"lockName":"order","mode":"REDISSON"}
POST /api/redis/distribution/lock/release   {"lockName":"order","token":"..."}
```

`LockMode` 实现 `IEnum<String>`，提供 `SET_NX` 和 `REDISSON` 两个 code，方便接口层展示与校验。

## 使用注意

1. **锁名要唯一且带业务前缀**：统一用 `RedisKeys.key(RedisKeys.LOCK, name)` 生成 `lab:redis:lock:*`，避免不同业务撞锁。
2. **临界区尽量短**：锁持有时间越长，并发越低，看门狗续期失败风险越大。
3. **明确是否需要看门狗**：业务固定很短就指定 `leaseTime`；耗时不确定就依赖默认看门狗。
4. **RedissonClient 是重量级对象**：全局单例复用，不要每次加锁都 `Redisson.create()`。
5. **不要混用锁机制**：同一个锁名不要一会儿 SET NX、一会儿 RLock，两套实现互不知道对方存在。

## 配套代码与观察点

- `DistributionService`：`acquireByRedisson` 用 `tryLock(waitSeconds, leaseSeconds, TimeUnit.SECONDS)`，参数来自 `RedisDemoProperties`。
- `RedisConfig`：`RedisConnectionFactory` 由 Spring Boot 3 自动配置；`RedissonClient` 由工程统一注入。
- `LockMode`：`SET_NX` / `REDISSON` 枚举，实现 `IEnum<String>`。

### 观察点

1. `MONITOR` 观察 Redisson 加锁、续期、解锁发出的命令（HSET / PEXPIRE / EVAL），理解看门狗的代价。
2. 模拟业务超时，对比"指定 leaseTime"和"依赖看门狗"两种情况下锁是否提前释放。
3. 同一线程连续两次 `lock()` 再 `unlock()` 两次，验证可重入；少 unlock 一次会怎样？（锁不会释放）

下一步：[10 实战与源码](../10-projects/index.md)，把锁、限流、排行榜、延迟队列串成工程能力。返回：[09 Java 整合](index.md)。

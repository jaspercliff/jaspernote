# Jedis、Lettuce 与 Redisson

目标：说清三种客户端的线程模型与适用边界，能根据场景选型，而不是"项目里用什么我就用什么"。

三者不是简单的新旧替代关系：Jedis 和 Lettuce 是**Redis 协议客户端**（解决"怎么发命令"），Redisson 在此之上提供**分布式对象与服务**（解决"怎么用 Redis 做分布式系统"）。

## 知识清单

| 客户端 | 通信模型 | 线程安全 | 异步 | 特色 | 典型场景 |
| --- | --- | --- | --- | --- | --- |
| Jedis | 同步阻塞，直连 | 否（连接池每线程一连接） | 弱 | 简单、API 贴近命令 | 简单应用、命令行式调用 |
| Lettuce | Netty + NIO | 是（连接可共享） | 强（CompletableFuture/Reactive） | 共享连接、Pipeline 友好 | Spring Boot 3 默认、高并发 |
| Redisson | Netty + 异步 | 是 | 强（同步/异步/RxJava） | 分布式锁、RLock/RMap/RRateLimiter | 分布式对象、复杂协调 |

## 类关系总览

下图把 Spring Data Redis 的抽象和三个客户端放在一张图里：上层是 `RedisTemplate` → `RedisConnectionFactory` → `RedisConnection` 的抽象链，底层分别由 Jedis、Lettuce 实现；Redisson 走另一条线，直接提供分布式对象。

![Java Redis 客户端类关系](../assets/java-clients-class.svg)

> 类图源文件：`assets/java-clients-class.puml`，修改后用 `plantuml -tsvg assets/java-clients-class.puml` 重新生成。

## Jedis：简单直接的同步客户端

Jedis 一个连接对应一个线程，**本身不是线程安全的**，所以要用连接池：

```java
// Jedis 典型用法（伪代码）：从池借还
try (Jedis jedis = pool.getResource()) {
    jedis.set("lab:redis:key", "value");
    String value = jedis.get("lab:redis:key");
}
```

要点：

- 同步阻塞：每条命令等 Redis 响应，吞吐受限于连接数和 RT。
- 连接池是标配（`max-active`、`max-idle`、`max-wait`），池耗尽会抛异常或阻塞。
- API 与 Redis 命令几乎一一对应，学习成本低。
- 在 Spring Data Redis 中对应 `JedisConnectionFactory` / `JedisTemplate`（已逐渐让位给 Lettuce）。

如果项目里切换到 Jedis，连接池参数这样配置：

```yaml
spring:
  data:
    redis:
      jedis:
        pool:
          max-active: 16    # 最大连接数，约等于峰值并发
          max-idle: 8
          min-idle: 2
          max-wait: 2s      # 池耗尽时最多等多久
```

`max-wait` 到点仍拿不到连接就抛异常，比无限等待更容易定位问题。

## Lettuce：Netty 驱动的异步客户端

Lettuce 基于 Netty，一个连接可以**被多个线程共享**，天然支持同步、异步、反应式三种调用方式：

```java
// 同步
redisTemplate.opsForValue().get("key");
// 异步
CompletableFuture<String> future = asyncStringCommands.get("key");
// 反应式（Spring WebFlux）
Mono<String> mono = reactiveStringCommands.get("key");
```

要点：

- **连接共享**：不需要"每线程一连接"，连接数是连接级别而非并发级别，资源占用更低。
- **Netty 事件循环**：I/O 在事件循环线程上完成，业务线程不阻塞。
- **Pipeline 友好**：批量命令能自然合并（见 [06 高级特性](../06-advanced/index.md)）。
- Spring Boot 3 的 `spring-boot-starter-data-redis` **默认使用 Lettuce**：自动配置注册的是 `LettuceConnectionFactory`，要切 Jedis 需排除 Lettuce 依赖并引入 Jedis。

配套代码在 `application.yml` 里配置了 Lettuce 连接池：

```yaml
spring:
  data:
    redis:
      host: ${REDIS_HOST:localhost}
      port: ${REDIS_PORT:6379}
      timeout: 3s
      lettuce:
        pool:
          enabled: true
          max-active: 16
          max-idle: 8
          min-idle: 2
          max-wait: 2s
```

注意：`timeout: 3s` 是命令超时，超过就抛异常；连接池参数决定能并发多少条命令。两者要一起调。

## Redisson：分布式对象服务

Redisson 不只是协议客户端，它把 Redis 封装成 Java 里的分布式对象：

```java
RLock lock = redissonClient.getLock("lab:redis:lock:order");
lock.tryLock(3, 10, TimeUnit.SECONDS);   // 等待 3s，租约 10s（看门狗自动续期）
try {
    // 临界区
} finally {
    lock.unlock();
}

RBucket<String> bucket = redissonClient.getBucket("lab:redis:bucket");
bucket.set("value", Duration.ofMinutes(5));
RMap<String, String> map = redissonClient.getMap("lab:redis:map");
RRateLimiter limiter = redissonClient.getRateLimiter("lab:redis:limiter");
```

| 对象 | 作用 |
| --- | --- |
| `RLock` | 可重入锁、公平锁、联锁、读写锁，带看门狗续期 |
| `RBucket` / `RMap` | 分布式值 / Map，支持 TTL 与监听 |
| `RList` / `RSet` / `RScoredSortedSet` | 分布式集合，对应 List/Set/ZSet |
| `RRateLimiter` / `RSemaphore` | 分布式限流 / 信号量 |
| `RTopic` | 发布订阅 |

配套代码 `DistributionService` 同时注入 `StringRedisTemplate`（SET NX 锁、令牌桶）和 `RedissonClient`（可重入锁），由 `LockMode` 枚举选择实现，见 [分布式锁](../10-projects/lock-and-limiter.md)。

## 怎么选

| 需求 | 推荐 |
| --- | --- |
| Spring Boot 项目、通用缓存读写 | Lettuce（Spring Data Redis 默认），用 `RedisTemplate` / `StringRedisTemplate` |
| 只要简单同步调用、依赖越少越好 | Jedis + 连接池 |
| 分布式锁、分布式 Map、限流器 | Redisson |
| 反应式栈（WebFlux） | Lettuce 的 Reactive API |
| 需要少量 Lua + 通用命令 | Spring Data Redis 的 `execute` / `RedisScript` |

实践建议：**通用缓存用 RedisTemplate，分布式协调用 Redisson**。不要为了用 Redisson 把简单缓存也改成 `RBucket`，增加认知负担；也不要用 `RedisTemplate` 手写可重入锁与看门狗，那是在重复造轮子且容易出错。

## 配套代码与观察点

- `application.yml`：`spring.data.redis.lettuce.pool.*` 连接池配置；端口 18112。
- `RedisConfig`：`jsonRedisTemplate` 注入 `RedisConnectionFactory`（Spring Boot 3 自动配置出 `LettuceConnectionFactory`）。
- `RedissonConfig`：显式构造 `RedissonClient`，见下方踩坑说明。
- `DistributionService`：`LockMode.REDISSON` 分支用 `RedissonClient.getLock()`。
- `RedisDemoProperties`：锁租期、等待时间、重试间隔。

### 踩坑：Redisson starter 与空密码 Redis

`redisson-spring-boot-starter` 的 `RedissonAutoConfigurationV2` 会用自己的 `RedissonConnectionFactory`
**覆盖** Spring Boot 的 `LettuceConnectionFactory`，并且当 `spring.data.redis.password` 为空字符串时仍会发 `AUTH`，
对没设密码的 Redis 报 `ERR AUTH <password> called without any password configured`，应用直接启动失败。

infra-redis 的处理：在启动类 `@SpringBootApplication(exclude = RedissonAutoConfigurationV2.class)`，
改由 `RedissonConfig` 显式 `Redisson.create(config)`——**只有密码非空才 `setPassword`**，
`RedisTemplate` / `StringRedisTemplate` 继续走 Boot 的 Lettuce 自动配置。两套客户端共用同一地址，互不干扰。

### 观察点

1. 启动时加日志打印 `connectionFactory.getClass()`，确认 Spring Boot 3 给的是 `LettuceConnectionFactory`。
2. 把 `max-active` 调成 1 并发压测，观察连接等待/超时的表现，理解连接池的意义。
3. 对比 Jedis 的 `getResource()` 与 Lettuce 共享连接：后者不需要"每线程一连接"，这也是它省资源的原因。
4. 去掉 `RedissonAutoConfigurationV2` 的排除，在无密码 Redis 上重启，复现上面的 AUTH 启动失败。

下一步：[RedisTemplate 与序列化](redistemplate.md)，看 Spring Data Redis 的核心抽象。返回：[09 Java 整合](index.md)。

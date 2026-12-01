# 09 Java 整合

目标：理解 Java 应用从 `RedisTemplate` 到 Redis Server 的完整调用链，能配置序列化、选对客户端，并用 Redisson 处理分布式协调。

前面 8 阶段讲的是 Redis 本身；从这一阶段开始，视角切回 Java 应用：我们写的每一行 `opsForValue().set()` 最终都变成一条 RESP 协议命令发到 Redis。

## 知识清单

| 知识点 | 具体内容 | 笔记 |
| --- | --- | --- |
| 客户端对比 | Jedis 同步连接池、Lettuce Netty 共享、Redisson 分布式对象 | [客户端对比](clients.md) |
| Spring Data Redis 核心类 | ConnectionFactory → Connection → Template → Serializer | [RedisTemplate 与序列化](redistemplate.md) |
| 序列化选型 | String / JSON / JDK，为什么不用 JDK | [RedisTemplate 与序列化](redistemplate.md) |
| Spring Boot 3 自动配置 | 默认注入 `LettuceConnectionFactory` | 本页 + [客户端对比](clients.md) |
| Redisson | RLock 可重入锁、看门狗、分布式对象 | [Redisson](redisson.md) |
| 工程落地 | 分布式锁、限流、排行榜、延迟队列 | [10 实战与源码](../10-projects/index.md) |

## 完整调用链

```mermaid
flowchart TD
    A[Controller / Service] --> B[RedisTemplate / StringRedisTemplate]
    B --> C{操作类型}
    C -->|普通命令| D[opsForValue / opsForHash / opsForZSet]
    C -->|Lua 脚本| E[DefaultRedisScript.execute]
    D --> F[RedisSerializer<br/>key/value 序列化]
    E --> F
    F --> G[RedisConnectionFactory<br/>Spring Boot 3 = LettuceConnectionFactory]
    G --> H[RedisConnection<br/>LettuceConnection]
    H --> I[Netty 事件循环<br/>RESP 协议编解码]
    I --> J[(Redis Server)]
```

记住这条链，遇到问题时就知道该往哪一层查：

- 数据乱码 → `RedisSerializer`
- 连接耗尽 / 超时 → 连接池 + `RedisConnectionFactory`
- 命令慢 → 服务端（见 [05 核心原理](../05-core-principles/index.md)）或大 Key（见 [热 Key 与大 Key](../08-cache/hot-and-big-key.md)）
- 多步操作不原子 → Lua 脚本（见 [06 高级特性](../06-advanced/index.md)）

## 依赖与自动配置

配套模块基于 Spring Boot 3 + Java 21，引入 `spring-boot-starter-data-redis` 后：

- 自动配置注册 **`LettuceConnectionFactory`**（Spring Boot 3 的默认选择）；
- 自动提供 `StringRedisTemplate`；
- `RedisTemplate<Object,Object>` 默认 JDK 序列化，需要手动配置成 JSON，见 [RedisTemplate 与序列化](redistemplate.md)。

```yaml
spring:
  data:
    redis:
      host: ${REDIS_HOST:localhost}
      port: ${REDIS_PORT:6379}
      password: ${REDIS_PASSWORD:}
      database: ${REDIS_DATABASE:0}
      timeout: 3s
      lettuce:
        pool:
          enabled: true
          max-active: 16
          max-idle: 8
          min-idle: 2
          max-wait: 2s
```

`redis-demo` 前缀下的阈值（TTL、租期、限流容量等）不放在 Spring 配置里，而是收敛到 `RedisDemoProperties` record，业务代码只读它。

## 常见故障的分层排查

| 现象 | 先看哪一层 | 常用手段 |
| --- | --- | --- |
| value 是 `\xac\xed` 开头 | 序列化器 | 配置 String key + JSON value |
| `Could not get a resource from the pool` | 连接池 | 调大 `max-active`，排查慢命令占用 |
| `Read timed out` | 网络 / 服务端 | `INFO commandstats`、慢日志、大 Key |
| 命令执行了但数据不对 | KEYS/ARGV 或 Lua 逻辑 | `MONITOR` 看实际发出的命令 |
| 多步操作偶发不一致 | 原子性 | 改用 Lua 脚本一次执行 |
| 换实例后数据丢失 | 持久化 / 高可用 | 见 [04 持久化](../04-persistence/index.md)、[07 高可用](../07-high-availability/index.md) |

排查顺序严格遵循上面的调用链：**从业务层往服务端走**，先排除自己的序列化与配置问题，再怀疑 Redis 本身。

## 依赖与版本注意

- Spring Boot 3 对应 Spring Data Redis 3.x，使用 Jakarta 命名空间；从 Boot 2 迁移时注意包名变化。
- `spring-boot-starter-data-redis` 默认带 Lettuce；要切 Jedis 需排除 Lettuce 依赖，否则两个连接工厂冲突。
- Java 21 的虚拟线程与 Lettuce 的 Netty 事件循环是两套线程模型，别在事件循环线程里做阻塞操作。
- Redis 7+ 的命令元数据在 `commands.def`，老版本在 `redis.c`；读源码时注意版本差异，见 [源码阅读](../10-projects/source-reading.md)。

## 三种客户端的定位

| 客户端 | 定位 | 在配套代码里的位置 |
| --- | --- | --- |
| Lettuce | 底层协议客户端、Spring Boot 3 默认 | `RedisConfig` 注入 `RedisConnectionFactory` |
| Jedis | 同步协议客户端，了解即可 | 历史笔记 [Jedis](../java/jedis/index.md) |
| Redisson | 分布式对象与锁 | `DistributionService` 的 `LockMode.REDISSON` 分支 |

三者不是非此即彼：通用缓存用 `RedisTemplate`（底层是 Lettuce），分布式协调用 Redisson，两者可以共存于同一个应用。

## 配套代码

| 类 | 作用 |
| --- | --- |
| `RedisConfig` | `jsonRedisTemplate`（String key + Jackson value）、5 个 Lua 脚本 Bean |
| `RedisDemoProperties` | `redis-demo.*` 阈值，`record` 定义 |
| `RedisBeans` / `RedisKeys` / `RedisEndpoints` | Bean 名、key 前缀、HTTP 路径常量 |
| `CacheService` / `DistributionService` | 缓存与分布式能力的业务实现 |
| `LockMode` / `CacheScenario` | 实现 `IEnum<String>` 的场景枚举 |

Controller 统一用 `@RequiredArgsConstructor` + `final` 注入，响应统一包装为 `com.jasper.result.ApiResult`，见 `CacheController` / `DistributionController`。

## 一次写请求经过了什么

以 `POST /api/redis/cache/invalidate` 为例：Controller 接收参数 → Service 更新 DB → `StringRedisTemplate.delete(key)` → 用 String 序列化器序列化 key → 取 `RedisConnection` → Netty 编码成 RESP → 发送 `DEL` → 读响应。

```mermaid
sequenceDiagram
    participant C as Controller
    participant S as CacheService
    participant D as DB
    participant T as StringRedisTemplate
    participant R as Redis
    C->>S: updateProduct(Product)
    S->>D: UPDATE
    D-->>S: 成功
    S->>T: delete(key)
    T->>T: StringRedisSerializer 序列化 key
    T->>R: DEL lab:redis:product:1001
    R-->>T: 1
    T-->>C: ApiResult 成功
```

注意"先 DB 后删缓存"的顺序，理由见 [一致性](../08-cache/consistency.md)。链路上每一步失败都要能观测：DB 更新失败不会删缓存（安全），删缓存失败要重试或补偿（否则持续读到旧值）。

## 工程约定

- Controller 用 `@RequiredArgsConstructor` + `final` 字段注入，依赖不可变、便于测试。
- 响应统一包装 `com.jasper.result.ApiResult`，异常由 `GlobalExceptionHandler` 转成统一错误码。
- HTTP 路径集中在 `RedisEndpoints`，Bean 名集中在 `RedisBeans`，key 前缀集中在 `RedisKeys`，不在业务代码里内联字符串。
- 阈值集中在 `RedisDemoProperties`，改 `application.yml` 即可调参，不写魔法值。

## 观察点与练习

1. 在 `RedisConfig` 打日志确认 `connectionFactory` 的实际类型，验证 Spring Boot 3 默认给的是 Lettuce。
2. `redis-cli` 里 `GET` 一个由 `jsonRedisTemplate` 写入的 key，确认是 JSON 而不是 `\xac\xed` 开头的二进制。
3. 用 `MONITOR` 观察一次 `opsForValue().set()` 实际发出的 RESP 命令（SET ... EX ...）。
4. 对比 `StringRedisTemplate` 手写 JSON 与 `jsonRedisTemplate` 直接塞对象两种方式，理解各自的适用场景。
5. 故意把 `spring.data.redis.timeout` 改成 1ms，观察超时异常从调用链的哪一层抛出。
6. 用 `MONITOR` 同时观察一次写请求和一次读请求，确认"先 DB 后删缓存"与"miss 回填"的命令顺序。

下一步：[客户端对比](clients.md)，逐个拆解 Jedis / Lettuce / Redisson。返回：[Redis 学习路线](../index.md)。

# RedisTemplate 与序列化

目标：理清 `RedisConnectionFactory → RedisConnection → RedisTemplate → RedisSerializer` 的关系，能配置出一套生产可用的序列化方案，并说清为什么不用 JDK 序列化。

`RedisTemplate` 是 Spring Data Redis 给业务层的门面；它背后要经过连接工厂拿连接、经过序列化器把 Java 对象变成 Redis 可存的字节。大多数"存进去乱码、取出来类型转换失败"的问题都出在序列化这一层。

## 知识清单

| 类 / 概念 | 作用 |
| --- | --- |
| `RedisConnectionFactory` | 连接工厂，由 Spring Boot 自动配置（Lettuce） |
| `RedisConnection` | 一次物理连接，封装底层客户端命令 |
| `RedisTemplate<K,V>` | 高层模板，提供 `opsForXxx` 与 `execute` |
| `StringRedisTemplate` | key/value 都用 String 序列化的特化模板 |
| `RedisSerializer` | Java 对象 ↔ Redis 字节的转换策略 |
| `DefaultRedisScript` | Lua 脚本封装，绑定结果类型 |

## 核心类关系与调用链

```mermaid
flowchart LR
    A[业务代码] --> B[RedisTemplate / StringRedisTemplate]
    B --> C[RedisSerializer<br/>key/value 序列化]
    B --> D[RedisConnectionFactory]
    D --> E[RedisConnection<br/>LettuceConnection]
    E --> F[(Redis Server)]
    B --> G[DefaultRedisScript<br/>Lua execute]
    G --> E
```

一次 `opsForValue().set(key, value)` 的链路是：`RedisTemplate` 用 keySerializer 序列化 key、valueSerializer 序列化 value，从工厂取 `RedisConnection`，调用 `SET`，最后归还连接。

## RedisTemplate vs StringRedisTemplate

| | `RedisTemplate<Object,Object>` | `StringRedisTemplate` |
| --- | --- | --- |
| key 序列化 | 默认 JDK | String（UTF-8） |
| value 序列化 | 默认 JDK | String（UTF-8） |
| 适合 | 需要直接存对象（配置好 JSON 后） | key/value 都是字符串、手动 JSON |
| 可读性 | 依赖序列化配置 | 命令行 `GET` 直接可读 |

配套代码两条路线都用到了：

- `CacheService` / `BloomFilterService` / `DistributionService` / `DataTypeService` 用 `StringRedisTemplate`，value 里的 JSON 由 `ObjectMapper` 手动序列化——简单可控，`redis-cli` 里能直接看懂。
- `RedisConfig` 另外注册了一个 `jsonRedisTemplate`：`String` 做 key 序列化、Jackson 做 value 序列化，适合"想直接塞对象"的场景。

## 序列化选型

Spring Data Redis 常见序列化器：

| 序列化器 | 结果 | 优点 | 缺点 |
| --- | --- | --- | --- |
| `JdkSerializationRedisSerializer` | 二进制 | 开箱即用、支持任意 Serializable 对象 | 不可读、体积大、跨语言差、类结构变更易反序列化失败 |
| `StringRedisSerializer` | UTF-8 字符串 | 简单、可读 | 只适合字符串 |
| `GenericJackson2JsonRedisSerializer` | JSON（带类型信息） | 可读、跨语言、兼容性强 | 带 `@class` 字段，体积略大 |
| `Jackson2JsonRedisSerializer<T>` | JSON（指定类型） | 紧凑、无类型字段 | 每种类型要配一个 |

**为什么生产不推荐 JDK 序列化：**

1. **不可读**：`redis-cli` 里是一串 `\xac\xed\x00\x05...`，排障困难。
2. **体积大**：Java 序列化带类元数据，比 JSON 大不少，放大网络与内存成本。
3. **耦合类结构**：改了类的字段或包名，旧缓存反序列化会失败；跨语言服务根本读不了。
4. **安全风险**：反序列化不可信数据存在 gadget chain 风险，必须避免让 Redis 数据成为攻击入口。

推荐组合：**key 用 String，value 用 JSON**（业务侧手动 ObjectMapper 或 `GenericJackson2JsonRedisSerializer`）。

## 配套代码：RedisConfig

```java
@Bean(RedisBeans.JSON_REDIS_TEMPLATE)
public RedisTemplate<String, Object> jsonRedisTemplate(RedisConnectionFactory connectionFactory) {
    RedisTemplate<String, Object> template = new RedisTemplate<>();
    template.setConnectionFactory(connectionFactory);
    StringRedisSerializer stringSerializer = new StringRedisSerializer();
    GenericJackson2JsonRedisSerializer jsonSerializer = new GenericJackson2JsonRedisSerializer();
    template.setKeySerializer(stringSerializer);
    template.setHashKeySerializer(stringSerializer);
    template.setValueSerializer(jsonSerializer);
    template.setHashValueSerializer(jsonSerializer);
    template.afterPropertiesSet();
    return template;
}
```

要点：

- **key 和 hash key 一律 String**，保证命令行可读、key 命名统一（`RedisKeys` 的 `lab:redis:*`）。
- `setHashKeySerializer` / `setHashValueSerializer` 别忘了，否则 Hash 的 field 仍走默认 JDK 序列化。
- `afterPropertiesSet()` 必须在所有 setter 之后调用，让模板校验并初始化。
- Bean 名用 `RedisBeans.JSON_REDIS_TEMPLATE` 常量，多处引用不写字符串字面量；`StringRedisTemplate` 由 Spring Boot 自动配置提供。

## 操作视图与 Lua 执行

`RedisTemplate` 按数据类型提供视图：

```java
redisTemplate.opsForValue().set(key, value, Duration.ofSeconds(ttl)); // String
redisTemplate.opsForHash().putAll(key, map);                          // Hash
redisTemplate.opsForList().rightPush(key, value);                     // List
redisTemplate.opsForZSet().add(key, member, score);                   // ZSet
redisTemplate.opsForHyperLogLog().add(key, value);                    // HLL
```

需要多命令原子时走 `execute` + `DefaultRedisScript`：

```java
// RedisConfig 注册脚本 Bean
@Bean(RedisBeans.LOCK_SCRIPT)
public DefaultRedisScript<Long> releaseLockScript() {
    DefaultRedisScript<Long> script = new DefaultRedisScript<>();
    script.setScriptText(RedisLuaScripts.RELEASE_LOCK);
    script.setResultType(Long.class);   // 必须与实际返回类型一致
    return script;
}

// 调用处按 Bean 名注入，只传 KEYS/ARGV
@Qualifier(RedisBeans.LOCK_SCRIPT)
private final DefaultRedisScript<Long> releaseLockScript;
Long result = redisTemplate.execute(releaseLockScript, List.of(key), token);
```

`resultType` 要与脚本返回值匹配：返回整数用 `Long.class`（Lua number → Long），返回 Lua table/数组用 `List.class`（`DefaultRedisScript<List<Object>>`，见 `DELAY_POLL` 脚本）。key 与参数一律通过 `KEYS` / `ARGV` 传入，不写死在脚本里——这是 Redis Cluster 正确路由的前提。

## 序列化配置检查清单

上线前逐条核对，能避开绝大多数"存进去取不出来"的问题：

- [ ] key / hash key 用 `StringRedisSerializer`，命令行可读。
- [ ] value / hash value 用 JSON 序列化器，不用 JDK 默认。
- [ ] 所有 setter 之后调用了 `afterPropertiesSet()`。
- [ ] 自定义模板用独立 Bean 名（`RedisBeans.JSON_REDIS_TEMPLATE`），不与自动配置的 `StringRedisTemplate` 混淆。
- [ ] Lua 脚本的 `resultType` 与脚本返回类型一致（整数 → `Long.class`，**Lua table/数组 → `List.class`**）。
- [ ] 多个同类型 Bean 用 `@Qualifier` 指定，避免注入歧义。
- [ ] 旧数据用了别的序列化方式时，做好迁移或双读，不要直接换序列化器。

## 实战踩坑（infra-redis 真实修复记录）

这三个坑都能编译通过、甚至能启动，只有在真实调用时才暴露，属于"看代码看不出来"的类型：

### 1. 两个模板混用导致反序列化失败

`StringRedisTemplate` 写入的明文（如 `SET k1 hello`），若用 `jsonRedisTemplate`（`GenericJackson2JsonRedisSerializer`）去读，
Jackson 会尝试把 `hello` 当 JSON 解析并抛 `SerializationException`。
**规则**：同一个 key 的读写必须用同一个模板 / 同一种序列化器。
`AdvancedFeatureService.pipeline()` 因此从 `jsonRedisTemplate` 改成 `redisTemplate`（StringRedisTemplate）——Pipeline 批量读的正是 String 写入的明文。

### 2. `resultType = Object.class` 让 Lua 数组返回空

`DELAY_POLL` 脚本返回 Lua table（`return ready`）。若 `DefaultRedisScript<Object>` 用 `Object.class` 做 resultType，
脚本执行器按单值反序列化，Java 侧拿到 `null` → 接口返回 `[]`，但 Redis 里数据其实已经被搬到 ready 列表，**现象极具迷惑性**。
**规则**：Lua 返回数组时 resultType 必须是 `List.class`（`DefaultRedisScript<List<Object>>`），`List.class` 是 `Class<List>`，
需经 `(Class<List<Object>>) (Class<?>) List.class` 中转才能匹配泛型。

### 3. 布隆过滤器的多 ARGV 不能整体强转

`execute(script, keys, args...)` 的 varargs 若传入 `(Object) String[]`，Spring 会把整个数组当成**一个**参数去序列化，
触发 `ClassCastException: String[] cannot be cast to String`。
**规则**：多个 ARGV 要用 `Object[]` 展开传入，让 Java varargs 逐个展开，不要用 `(Object)` 把数组包成单值。

## 配套代码与观察点

- `RedisConfig`：`jsonRedisTemplate` + 五个 `DefaultRedisScript` Bean（LOCK / RATE_LIMIT / DELAY_POLL / BLOOM_ADD / BLOOM_EXISTS）。
- `RedisBeans`：Bean 名称常量，避免多个同类型 Bean 注入歧义。
- `CacheService`：`StringRedisTemplate` + `ObjectMapper` 手动 JSON，TTL 来自 `RedisDemoProperties`。
- `RedisKeys`：key 前缀与分隔符集中定义。

### 观察点

1. `redis-cli GET lab:redis:product:1001`：能直接看到 JSON，说明 String 序列化生效；换成 JDK 序列化就是乱码。
2. 把 `GenericJackson2JsonRedisSerializer` 临时换成 JDK 序列化，观察 value 的体积（`MEMORY USAGE`）与可读性变化。
3. 故意把某个脚本的 `resultType` 设错，看类型转换异常在哪里抛出，理解为什么要匹配。
4. 确认 Spring Boot 3 自动配置注入的是 `LettuceConnectionFactory`（见 [客户端对比](clients.md)）。

下一步：[Redisson 分布式对象与锁](redisson.md)。返回：[09 Java 整合](index.md)。

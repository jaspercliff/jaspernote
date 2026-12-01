# 缓存一致性

目标：理解 Cache Aside 为什么是"先 DB 后删缓存"，能说清双写乱序、延迟双删的适用边界，并接受"工程上追求的是最终一致性"。

缓存和 DB 是两份数据，只要允许并发更新，就**不存在免费强一致**。工程师要做的是选一个代价可控的方案，而不是幻想两者永远一致。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| Cache Aside 读 | 先读缓存，miss 再查 DB 回填 |
| Cache Aside 写 | 先更新 DB，再删除缓存 |
| 为什么删而不是更新 | 并发写乱序、计算成本、幂等 |
| 双写不一致 | 两个写线程交错，缓存留下旧值 |
| 延迟双删 | 先删 → 改 DB → sleep → 再删，解决读线程回填旧值 |
| 强一致方案 | 分布式锁、串行化、订阅 binlog |
| 一致性模型 | 最终一致性为主，强一致成本高 |

## Cache Aside 标准流程

这是最常用、也最该先记住的模式：

- **读**：先查缓存；命中直接返回；miss 查 DB，查到后回填缓存并返回。
- **写**：先更新 DB，**成功后再删除缓存**（不是更新缓存）。

### 读时序

```mermaid
sequenceDiagram
    participant C as Client
    participant R as Redis
    participant D as DB
    C->>R: GET key
    alt 缓存命中
        R-->>C: value
    else 缓存 miss
        R-->>C: nil
        C->>D: SELECT
        D-->>C: 数据
        C->>R: SET key value EX ttl
        C-->>C: 返回数据
    end
```

### 写时序

```mermaid
sequenceDiagram
    participant C as Client
    participant D as DB
    participant R as Redis
    C->>D: UPDATE（先改库）
    D-->>C: 成功
    C->>R: DEL key（后删缓存）
    R-->>C: 完成
    Note over C,R: 下一次读会 miss → 从 DB 回填最新值
```

顺序不能反：**先删缓存再更新 DB** 时，删完到更新完成之间进来的读请求会把旧值回填进缓存，之后 DB 更新了，缓存却停留在旧值上，直到 TTL 到期。先更新 DB 再删缓存，最坏情况只是删除失败导致短暂旧值，重试删除即可补救。

## 为什么是删除缓存，而不是更新缓存

很多人的第一反应是"DB 改了就把新值也写进缓存"，但这个做法问题更多：

1. **并发写乱序**：线程 A 改 DB 成 v1，线程 B 改 DB 成 v2；如果 B 先写缓存 v2、A 后写缓存 v1，缓存留下的是旧值 v1，而 DB 是 v2。删除缓存是幂等操作，重复删不会乱序。
2. **计算成本**：缓存里的值可能是多表 JOIN、聚合后的结果，更新一次就要重算一次；删掉让下次读时按需重建，避免"写多读少"场景白白计算。
3. **写失败的数据污染**：更新缓存可能把还没提交的事务数据写进去；删缓存配合"先 DB 后删"可以避免。

代价是删除后短时间内必然有一次 miss 和回源，这是用一次可控的回源换一致性。

## 双写不一致：最经典的交错场景

看一个真实会发生的交错：

```mermaid
sequenceDiagram
    participant A as 写线程A(改v2)
    participant B as 读线程B
    participant D as DB
    participant R as Redis
    A->>D: UPDATE 成 v2
    B->>R: GET key（此时还是 v1）
    R-->>B: v1（旧值）
    A->>R: DEL key
    B->>D: 用 v1 回填？否——B 读的是缓存，直接返回 v1
    A-->>A: 完成
    Note over A,R: 关键风险：B 在 A 删缓存之前读到旧值，<br/>若 B 的回源回填发生在 A 删除之后，就会把 v1 写回缓存
```

更精确地说，出问题需要同时满足：**读线程在写线程更新 DB 前读到旧值、读线程回填缓存发生在写线程删除缓存之后**。这是一个"极小概率但确实存在"的窗口，通常由网络抖动放大。

常见处置：

| 场景 | 处置 |
| --- | --- |
| 缓存删除失败 | 重试 + 记录失败日志；或删除消息进 MQ 异步补偿 |
| 读写交错回填旧值 | 延迟双删 |
| 要求严格顺序 | 对同一 key 的读写加分布式锁（见 [分布式锁](../10-projects/lock-and-limiter.md)） |
| 数据变更频繁且读多 | 订阅 binlog（Canal / Debezium）统一删缓存，解耦业务代码 |

## 延迟双删

做法分三步：

1. 先删除缓存；
2. 更新 DB；
3. sleep 一小段时间（如 500ms）后，**再删一次缓存**。

第二次删除的目的是清掉"在读线程回源过程中被回填的旧值"。sleep 时间要覆盖一次读请求 + 主从同步延迟。

```java
// CacheService#updateProduct：标准 Cache Aside 写路径
public void updateProduct(Product product) {
    jdbcTemplate.update(CacheSql.UPDATE_PRODUCT,
            product.name(), product.price(), product.stock(), product.id());
    redisTemplate.delete(RedisKeys.key(RedisKeys.CACHE_PRODUCT, product.id())); // 先 DB 后删缓存
}

// 延迟双删（示意）：删除 → 更新 DB → 延迟再删
redisTemplate.delete(key);
jdbcTemplate.update(...);
Thread.sleep(properties.lock().retryIntervalMillis()); // 示例取 100ms，生产按业务延迟调整
redisTemplate.delete(key);
```

**适用边界，必须讲清楚：**

- 只解决"读线程回填旧值"，解决不了"DB 主从延迟导致读到旧库"——那需要走主库或等待同步。
- sleep 是拍脑袋的估计值，太长拖慢写请求，太短没效果；对一致性要求高的系统应改用 binlog 订阅。
- 两次删除之间仍存在窗口，所以它仍然是**最终一致**，不是强一致。
- 业务能容忍短暂旧值时，简单"先 DB 后删缓存 + 重试"往往就够了，不必上延迟双删。

## 最终一致，而不是强一致

判断一个方案是否够用的标准不是"理论完美"，而是：

- 旧值最多存在多久？（由 TTL 和删缓存成功率决定）
- 业务能否容忍？（价格可以短暂旧，库存/余额通常不行）
- 补救成本多高？（MQ 补偿、binlog 订阅、人工修缓存）

对库存、账户这类**不能读到旧值**的数据，正确做法是**不缓存**或只缓存极短时间，并走 DB 主库；不要试图用缓存模式去强撑强一致。

## 配套代码与观察点

- `CacheService`（`GET /api/redis/cache/aside`、`POST /api/redis/cache/invalidate`）：读路径回填 + 写路径先 DB 后删缓存。
- `RedisDemoProperties`：`default-ttl-seconds` 决定旧值最长存活时间；延迟双删的间隔可复用 `lock.retry-interval-millis` 做实验。
- `RedisKeys.CACHE_PRODUCT` / `CACHE_NULL_SUFFIX`：key 命名规则，避免删错 key。

### 观察点

1. `MONITOR` 下执行一次写请求，确认命令顺序是 `UPDATE`（DB）→ `DEL`（Redis），而不是反过来。
2. 手动删缓存失败（注释掉 delete 一行），观察旧值要等多久 TTL 才消失——这就是"最终一致"的时间上界。
3. 用两个线程并发模拟读旧值 + 写更新，复现回填旧值，再体验延迟双删的效果。

下一步：[热 Key 与大 Key](hot-and-big-key.md)，处理缓存的规模问题。

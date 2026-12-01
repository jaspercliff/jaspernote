# Pipeline、Pub/Sub 与 Stream

目标：讲清 Pipeline 为什么快（减少 RTT 而非服务端执行更快、且不原子），以及 Pub/Sub 与 Stream 消费组的本质差别（消息是否堆积、是否有 ACK）。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| Pipeline | 批量发送命令，一次网络往返，非原子 |
| RTT | 往返时延，Pipeline 优化的就是它 |
| Pipeline vs 事务 | Pipeline 不保证连续执行；事务保证但不省 RTT |
| Pub/Sub | 发布订阅，基于频道，消息不持久化、不堆积 |
| Stream | 可持久化消息队列，支持消费组、ACK、pending |
| 消费组 | `XGROUP CREATE`、`XREADGROUP`、`XACK`、`XPENDING` |
| 项目实现 | `AdvancedFeatureService` 的 pipeline/publish/produce/consume |

## Pipeline：快在 RTT，不在执行

默认情况下，客户端每发一条命令都要等服务端回复才发下一条。N 条命令就是 N 个往返（RTT）。如果客户端和服务端跨机房，一个 RTT 几毫秒，1000 条命令就要几秒——大部分时间花在等网络，而不是执行命令。

Pipeline 的做法：客户端把多条命令**攒起来一次性发出去**，服务端逐条处理并把结果攒起来一次性返回。N 条命令的 RTT 从 N 次降到 1 次。

```mermaid
sequenceDiagram
    participant C as 客户端
    participant R as Redis

    Note over C,R: 普通模式：每条命令一个 RTT
    C->>R: SET a 1
    R-->>C: OK
    C->>R: SET b 2
    R-->>C: OK
    C->>R: SET c 3
    R-->>C: OK
    Note over C,R: 3 次往返

    Note over C,R: Pipeline 模式：一次往返
    C->>R: SET a 1 + SET b 2 + SET c 3（打包发送）
    R->>R: 逐条执行
    R-->>C: [OK, OK, OK]（打包返回）
    Note over C,R: 1 次往返
```

关键澄清：

1. **服务端执行速度没变**。Pipeline 不优化命令执行，只是省掉网络等待。命令仍是一条条串行执行（单线程）。
2. **非原子**。Pipeline 里的命令之间，可能插入其他客户端的命令。它和 MULTI/EXEC 是两件事，不要混淆。
3. **搭配事务**：`MULTI + Pipeline` 可以同时获得「一次往返」和「连续执行」，两者互补。
4. **批量大小要适中**。一次发太多命令会让客户端和服务端的输出缓冲区占用大量内存，建议分批（如每批几百到几千条）。

### 项目实现

`AdvancedFeatureService.pipeline()`：

```java
public List<Object> pipeline(List<String> keys) {
    SessionCallback<Object> callback = new SessionCallback<>() {
        @Override
        public <K, V> Object execute(RedisOperations<K, V> operations) {
            keys.forEach(key ->
                operations.opsForValue().get((K) RedisKeys.key(RedisKeys.STRING, key)));
            return null;
        }
    };
    return jsonRedisTemplate.executePipelined(callback);
}
```

`executePipelined` 让回调里的多条 `get` 走 Pipeline，结果按命令顺序返回。对应 `POST /api/redis/advanced/pipeline`。

## Pub/Sub：实时广播，消息不堆积

Pub/Sub 是基于频道的发布/订阅模型：

```bash
SUBSCRIBE order channel      # 订阅频道
PUBLISH order "new order"    # 发布消息，返回收到消息的订阅者数量
PSUBSCRIBE order:*           # 模式订阅
```

特点：

- ** fire-and-forget**：消息发给当前在线的订阅者，发完就忘。
- **不持久化、不堆积**：订阅者离线期间的消息直接丢失，上线后收不到历史消息。
- **无 ACK**：没有确认机制，订阅者处理失败也不会重投。
- 适合「通知」语义：配置变更广播、缓存失效通知、实时推送。

项目实现：`AdvancedFeatureService.publish()` 用 `redisTemplate.convertAndSend()`，对应 `POST /api/redis/advanced/pubsub/publish?message=`，默认频道是 `RedisKeys.CHANNEL_ORDER`。接收端需要另起一个 `MessageListener` 容器监听。

## Stream：可持久化的消息队列

Stream 是 Redis 5.0 引入的数据结构，弥补 Pub/Sub 不可靠的短板：

```bash
XADD mystream * id 1 body "hello"   # 追加消息，* 自动生成 ID
XRANGE mystream - +                 # 读取全部历史消息
XLEN mystream                       # 消息数量
```

特点：

- **消息持久化**：写在 Stream 里，重启后仍在（受持久化策略保护）。
- **可堆积**：消费者离线，消息留在 Stream 里，上线后继续消费。
- **消费组**：多个消费者分组协作，各自记录消费进度。
- **ACK 机制**：消费后 `XACK` 确认，未确认的消息进 pending 列表，可重新投递。

### 消费组核心命令

```bash
XGROUP CREATE mystream g1 0         # 创建消费组 g1，从第一条开始
XREADGROUP GROUP g1 c1 COUNT 10 STREAMS mystream >   # c1 消费 10 条新消息
XACK mystream g1 <message-id>       # 确认处理完成
XPENDING mystream g1                # 查看未确认消息（pending 列表）
XCLAIM mystream g1 c2 60000 <id>    # 把超时未确认的消息转给 c2
```

> 表示「只读从未投递过的新消息」；用 `0` 可读自己的 pending 列表重试。

流程：

```mermaid
flowchart TD
    A[生产者 XADD 消息到 Stream] --> B[消息持久化在 Stream 中]
    B --> C[消费组 g1 按 > 读取新消息]
    C --> D[消费者 c1 处理消息]
    D --> E{处理成功}
    E -- 是 --> F[XACK 确认 从 pending 移除]
    E -- 否 --> G[不 ACK 消息留在 pending]
    G --> H[XPENDING 查看未确认]
    H --> I[XCLAIM 超时消息转给其他消费者重试]

    classDef light fill:#e8f4fd,stroke:#2c5282,stroke-width:1px,color:#1a202c;
    classDef green fill:#e6f4ea,stroke:#2f855a,stroke-width:1px,color:#1a202c;
    classDef warn fill:#fff4e5,stroke:#c05621,stroke-width:1px,color:#1a202c;
    class A,B,C,D light;
    class F green;
    class G,H,I warn;
```

### 项目实现

`AdvancedFeatureService` 的 Stream 部分：

```java
public String produce(StreamMessage message) {
    RecordId id = redisTemplate.opsForStream().add(
            RedisKeys.STREAM_MQ,
            Map.of(RedisStreamFields.ID, message.id(),
                   RedisStreamFields.BODY, message.body()));
    return id == null ? RedisKeys.EMPTY : id.getValue();
}

public List<MapRecord<String, Object, Object>> consume() {
    return redisTemplate.opsForStream().range(RedisKeys.STREAM_MQ, Range.unbounded());
}
```

`produce` 用 `XADD`，`consume` 用 `XRANGE` 读全部历史。对应 `POST /api/redis/advanced/stream/produce` 与 `GET /api/redis/advanced/stream/consume`。

注意：项目里的 `consume` 是演示用的全量读取，**消费组（`XREADGROUP` + `XACK`）在笔记里讲，代码未实现**——生产中应改用消费组而非 `XRANGE` 轮询。

## Pub/Sub 与 Stream 消费组对比

| 维度 | Pub/Sub | Stream 消费组 |
| --- | --- | --- |
| 消息堆积 | 不堆积，离线丢失 | 持久化，可堆积可回溯 |
| ACK | 无 | 有（pending 列表 + XACK） |
| 消费进度 | 无 | 每个消费组独立记录 |
| 失败重投 | 不支持 | 支持（XCLAIM 认领超时消息） |
| 多消费者协作 | 所有订阅者都收到同一条 | 组内竞争消费，一条只给一个消费者 |
| 可靠性 | 低 | 高，至少一次投递 |
| 典型场景 | 实时通知、广播 | 任务队列、订单流、异步解耦 |

一句话选择：**能丢的通知用 Pub/Sub，不能丢的队列用 Stream 消费组。**

## 观察点与练习

1. 用 `redis-benchmark -P 16` 对比 `-P 1` 的吞吐，直观感受 Pipeline 对 RTT 的优化。
2. 先 `SUBSCRIBE` 再 `PUBLISH` 观察收到消息；取消订阅后再 `PUBLISH`，重新订阅收不到历史消息——理解 Pub/Sub 不堆积。
3. 用 `XADD` 写几条消息，创建消费组，两个消费者 `XREADGROUP` 竞争消费，观察一条消息只被一个消费者拿到。
4. 消费后不 `XACK`，用 `XPENDING` 看消息留在 pending，再用 `XCLAIM` 转给另一个消费者。
5. 调用 `POST /api/redis/advanced/pipeline` 与 `POST /api/redis/advanced/stream/produce`，追踪到 `AdvancedFeatureService`。

## 配套代码

- `POST /api/redis/advanced/pipeline` → `AdvancedFeatureService.pipeline()`（`executePipelined`）。
- `POST /api/redis/advanced/pubsub/publish?message=` → `AdvancedFeatureService.publish()`（`convertAndSend`）。
- `POST /api/redis/advanced/stream/produce`、`GET /api/redis/advanced/stream/consume` → `produce()` / `consume()`（`opsForStream`）。
- 所有 key 名集中在 `RedisKeys`（如 `STREAM_MQ`、`CHANNEL_ORDER`），避免魔法字符串。

## 深入阅读

- [事务、Lua 与 Functions](transaction-lua.md) — 原子性的实现

下一步：[07 高可用与分布式](../07-high-availability/index.md)。

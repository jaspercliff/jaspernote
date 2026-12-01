# Stream

目标：掌握 Stream 的写入、读取、消费组与确认机制，理解它相比 List 做消息队列的优势。

Stream 是 Redis 5.0 引入的类型，是一个**可持久化、可追加、支持多消费者分组**的消息日志。每条消息有唯一 ID 和多个 field-value。底层用 Radix Tree + Listpack 实现。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 写入 | XADD、XSETID |
| 读取 | XRANGE、XREVRANGE、XLEN、XREAD |
| 删除 | XDEL、XTRIM |
| 消费组 | XGROUP CREATE、XREADGROUP、XACK、XCLAIM、XPENDING |
| 信息 | XINFO STREAM / GROUPS / CONSUMERS |
| 本质 | Radix Tree 索引 + Listpack 存消息 |
| 场景 | 消息队列、事件溯源、异步任务 |
| 陷阱 | Pending 泄漏、XTRIM 非精确、消费组 cursor、消息积压 |

## 核心命令

### 写入消息

```bash
XADD mystream * name alice action login
# 返回消息 ID，如 "1730000000000-0"
# * 表示由 Redis 自动生成 ID：<毫秒时间戳>-<同毫秒内序号>
```

ID 由两部分组成：`<毫秒时间戳>-<序列号>`，全局递增且可比较。也可以指定 ID：

```bash
XADD mystream 1730000000000-0 k1 v1    # 必须严格大于现有 ID
```

### 读取历史

```bash
XRANGE mystream - +                 # 读全部（- 最小，+ 最大）
XRANGE mystream - + COUNT 10        # 最多 10 条
XREVRANGE mystream + - COUNT 10     # 倒序读最新 10 条
XLEN mystream                       # 消息数量
```

`XRANGE` 用于回溯历史，不做阻塞等待。它也是本页末尾"配套代码"里 `consume()` 使用的命令。

### 删除与裁剪

```bash
XDEL mystream 1730000000000-0       # 删除单条消息，返回删除数量
XTRIM mystream MAXLEN 1000          # 裁剪到最多 1000 条
XTRIM mystream MAXLEN ~ 1000        # ~ 表示近似裁剪，性能更好
```

`MAXLEN ~` 近似裁剪内部按节点整块删除，比精确裁剪快很多，适合高吞吐场景，但条数可能略超上限。

### 阻塞读取（非分组）

```bash
XREAD BLOCK 5000 STREAMS mystream $
# $ 表示只读新消息；0 表示从历史开始读
```

`XREAD` 不会记录消费位置，适合简单场景；需要"谁读了、谁确认"时用消费组。

### 消费组

消费组是 Stream 做消息队列的核心：

```bash
XGROUP CREATE mystream mygroup $ MKSTREAM
# 创建组，从 $（当前最新）开始消费；MKSTREAM 在流不存在时创建

XREADGROUP GROUP mygroup consumer1 COUNT 10 BLOCK 5000 STREAMS mystream >
# consumer1 读取 10 条未消费消息，> 表示读新消息
# 返回后消息进入该消费者的 Pending 列表

XACK mystream mygroup 1730000000000-0
# 确认消息处理完成，从 Pending 列表移除

XPENDING mystream mygroup
# 查看待确认消息数量、消费者分布

XCLAIM mystream mygroup consumer2 60000 1730000000000-0
# 把超过 60 秒未确认的消息转交给 consumer2（故障转移）
```

消费流程如下：

```mermaid
sequenceDiagram
    participant P as 生产者
    participant S as Redis Stream
    participant G as 消费组 mygroup
    participant C as 消费者 consumer1

    P->>S: XADD mystream * field value
    S-->>P: 返回消息 ID
    C->>G: XREADGROUP GROUP mygroup consumer1 COUNT 10 STREAMS mystream >
    G-->>C: 返回消息（进入 Pending）
    C->>C: 处理业务逻辑
    C->>G: XACK mystream mygroup <ID>
    G-->>S: 从 Pending 移除，记录消费位点
```

**Pending 列表**是 Stream 相比 List 的关键优势：消息被读走后并未删除，只有 `XACK` 才真正确认；消费者崩溃后消息仍在 Pending，可被 `XCLAIM` 转给其他消费者重试。

## 底层结构

Stream 用 **Radix Tree（压缩前缀树）** 按消息 ID 索引，每个节点内部用 **Listpack** 紧凑存放该 ID 段的消息 field-value。Radix Tree 让按 ID 范围查找高效，Listpack 让单条消息的存储紧凑。大消息或大量 field 时 Listpack 会升级为 Hashtable，详见 Redis 源码 `t_stream.c`（学习顺序上放到 [10 实战与源码](../10-projects/index.md)）。

## 典型应用场景

1. **消息队列**：多生产者、多消费者分组、ACK 确认、失败重试，比 List 可靠。
2. **异步任务**：下单后写 Stream，worker 异步处理。
3. **事件溯源**：Stream 保留完整事件历史，`XRANGE` 可回放。
4. **日志收集**：各服务写入统一 Stream，消费者分组处理。

## 与 List / PubSub 对比

| 维度 | List | Pub/Sub | Stream |
| --- | --- | --- | --- |
| 消息持久化 | 是 | 否（订阅者离线即丢） | 是 |
| 消费确认 | 无 | 无 | 有（XACK + Pending） |
| 多消费者分组 | 无 | 广播 | 有（消费组） |
| 消息回溯 | 有限 | 不支持 | 支持（XRANGE） |
| 复杂度 | 简单 | 简单 | 较高 |

结论：简单队列用 List；广播且允许丢失用 Pub/Sub；需要可靠投递、重试、回溯用 Stream。

## 关键陷阱

- **Pending 泄漏**：消费者读了但不 `XACK`，消息永远留在 Pending，内存持续增长。要监控 `XPENDING`，并为超时消息做 `XCLAIM`。
- **XTRIM 非精确**：`MAXLEN ~` 是近似值，不能作为严格容量上限；精确裁剪要去掉 `~` 但更耗性能。
- **消费组 cursor**：`XGROUP CREATE` 用 `$` 只消费新消息，用 `0` 消费历史；建组时选错会漏消息。
- **消息积压**：消费速度跟不上生产速度会积压，监控 `XLEN` 与 `XPENDING`。
- **ID 必须递增**：手动指定 ID 时若小于现有最大 ID 会报错；一般让 Redis 用 `*` 自动生成。
- **XDEL 不释放内存**：删除消息只是打标记，节点内存要等整节点空了才回收；控制流长度靠 `XTRIM`。

## 观察点与练习

1. 用 `XADD mystream * k v` 写 3 条消息，`XRANGE mystream - +` 观察 ID 格式与顺序。
2. 创建消费组并用 `XREADGROUP` 读取，执行 `XPENDING` 看消息进入 Pending；再 `XACK` 后确认 Pending 清零。
3. 两个消费者读同一组的不同消息，模拟一个消费者不 ACK，用 `XCLAIM` 把超时消息转交另一个消费者。
4. 写大量消息后用 `XTRIM MAXLEN ~ 100`，对比 `XLEN` 是否精确等于 100。

## 配套代码

`infra-redis` 的 `AdvancedFeatureService`（`com.jasper.redis.service.AdvancedFeatureService`，属第六阶段高级特性，Stream 在阶段 02 只做入门，完整消费组在 [06 高级](../06-advanced/index.md)）：

- `produce(StreamMessage message)` → `opsForStream().add(...)`，对应 `XADD`，字段为 `id`、`body`，key 前缀 `RedisKeys.STREAM_MQ`。
- `consume()` → `opsForStream().range(RedisKeys.STREAM_MQ, Range.unbounded())`，对应 `XRANGE`，读取全部历史消息。

HTTP 入口由 `AdvancedController` 提供：

- `POST /api/redis/advanced/stream/produce`（常量 `RedisEndpoints.STREAM_PRODUCE_SUFFIX`）
- `GET /api/redis/advanced/stream/consume`（常量 `RedisEndpoints.STREAM_CONSUME_SUFFIX`）

消息体为 `model/StreamMessage(id, entryId, body)`。演示代码用 `XRANGE` 读历史；生产应增加消费组创建、`XREADGROUP`、`XACK` 的逻辑。

下一步：进入 [03 底层数据结构](../03-data-structures/index.md)，理解这些类型背后真正的存储结构。

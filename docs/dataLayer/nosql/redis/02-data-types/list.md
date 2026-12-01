# List

目标：掌握 List 的两端操作、阻塞弹出与定长裁剪，理解它为什么适合队列而不适合随机访问。

Redis List 是**有序、可重复**的序列，两端推入/弹出是 O(1)，按索引访问是 O(N)。底层由 Quicklist 实现（双向链表 + Listpack 节点），见 [Quicklist / Listpack](../03-data-structures/quicklist-listpack.md)。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 两端推入 | LPUSH、RPUSH、LPUSHX、RPUSHX |
| 两端弹出 | LPOP、RPOP、BLPOP、BRPOP |
| 范围读取 | LRANGE、LINDEX、LLEN |
| 修改与删除 | LSET、LREM、LTRIM |
| 阻塞与移动 | BLPOP、BRPOP、LMOVE、BLMOVE |
| 编码 | quicklist（Redis 3.2+，节点为 listpack） |
| 场景 | 消息队列、最新列表、任务队列 |
| 陷阱 | 随机访问 O(N)、big key、LRANGE 大范围、误用为队列的可靠性 |

## 核心命令

### 推入与弹出

```bash
LPUSH queue a           # 左端推入，返回列表长度
RPUSH queue b           # 右端推入
LPOP queue              # 从左端弹出，返回元素；空列表返回 nil
RPOP queue              # 从右端弹出

LPUSHX queue c          # 仅当 key 存在时才左推（不存在则不创建）
RPUSHX queue d          # 同理
```

组合方式决定数据结构语义：

- `LPUSH` + `RPOP` → 队列（FIFO）
- `LPUSH` + `LPOP` → 栈（LIFO）
- `LPUSH` + `LTRIM` → 定长最新列表（如最新 100 条动态）

### 范围读取

```bash
LRANGE queue 0 -1       # 全部元素（0 到 -1）
LRANGE queue 0 9        # 前 10 个
LINDEX queue 0          # 按索引取，O(N)，越靠后越慢
LLEN queue              # 长度
```

`LRANGE 0 -1` 会返回全部元素，**大列表上等于一次全量拉取**，生产应限制范围。

### 修改与裁剪

```bash
LSET queue 0 new        # 按下标修改，O(N)
LREM queue 0 "a"        # 删除 count 个值为 a 的元素（0 表示全部）
LTRIM queue 0 99        # 只保留下标 0~99，常和 LPUSH 搭配做定长列表
```

### 阻塞弹出

消费者不需要轮询，阻塞直到有元素或超时：

```bash
BLPOP queue 5           # 左端阻塞弹出，最多等 5 秒；0 表示无限等待
BRPOP queue 5           # 右端阻塞弹出
BLMOVE src dst LEFT RIGHT 5  # 阻塞地把元素从 src 移到 dst（Redis 6.2+）
```

`BLPOP` 返回两个值：key 与元素。多个客户端阻塞在同一 list 上时，先阻塞的先拿到元素（FIFO 公平性）。

### 元素移动

```bash
LMOVE src dst LEFT RIGHT   # 原子地从 src 弹出并推入 dst（Redis 6.2+）
```

适合"待处理 → 处理中 → 已完成"的状态迁移，比"LPOP + RPUSH"两条命令原子性更好。

## 编码：quicklist

Redis 3.2 起 List 统一用 **quicklist**：一个双向链表，每个节点内部是一段连续内存的 **listpack**（Redis 7 之前是 ziplist）。

```bash
RPUSH list a b c
OBJECT ENCODING list     # "quicklist"
```

相关配置：

```bash
CONFIG GET list-max-listpack-size   # 默认 -2，表示每个节点约 8KB
CONFIG GET list-compress-depth      # 默认 0，不压缩
```

设计意图：纯链表内存碎片多、指针开销大；纯连续数组两端插入要搬移元素。Quicklist 折中——**两端操作 O(1)，节点内连续内存省空间**。配置 `-2` 时可按大小自动切分节点，`-5` 等正数表示按元素个数限制。

> 历史上 Redis 3.2 之前小 List 用 ziplist，超过阈值转 linkedlist。**Redis 7/8 已统一为 quicklist + listpack**，旧资料里的 ziplist/linkedlist 转换只对老版本成立。

## 典型应用场景

1. **消息队列（简单版）**：生产者 `RPUSH`，消费者 `BLPOP`。优点是简单；缺点是没有确认机制，消费者崩溃会丢消息——需要可靠投递时用 [Stream](stream.md)。
2. **最新列表**：`LPUSH news:feed <id>` + `LTRIM news:feed 0 99`，只保留最近 100 条，天然定长。
3. **任务队列**：`LPUSH` 入队，多个 worker `BRPOP` 争抢。
4. **栈**：`LPUSH` + `LPOP` 实现后进先出。

## 关键陷阱

- **随机访问慢**：`LINDEX`、`LSET`、`LRANGE` 都是 O(N)，越靠后的元素遍历越长。需要频繁按下标访问时，List 不是合适选择。
- **big key**：一个 List 塞入百万元素会成为 big key，删除/迁移/全量读取都很慢。对策：分桶、定长裁剪、按时间拆 key。
- **LRANGE 0 -1**：调试方便，生产禁止在大列表上使用。
- **消息会丢**：List 做队列没有 ACK，消费者取出后崩溃消息就没了；也没有消费组、重试、Pending 机制。可靠场景用 Stream。
- **阻塞连接占用**：`BLPOP` 超时时间设太长（或 0）会长期占用连接，客户端池要留足连接数。

## 观察点与练习

1. 分别用 `LPUSH+RPOP` 和 `LPUSH+LPOP` 观察元素顺序，验证队列与栈的差异。
2. 写 200 个元素，对比 `LINDEX list 0` 与 `LINDEX list 199` 的执行时间（可用 `TIME` 前后对比，感受 O(N)）。
3. 开两个客户端同时 `BLPOP queue 0`，只在一个客户端 `RPUSH`，观察哪个客户端先拿到。
4. 循环 `LPUSH` + `LTRIM 0 9`，确认列表始终只有 10 个元素。

## 命令复杂度速查

| 命令 | 复杂度 | 说明 |
| --- | --- | --- |
| LPUSH / RPUSH / LPOP / RPOP | O(1) | 两端操作，quicklist 的强项 |
| BLPOP / BRPOP | O(1) + 等待 | 阻塞期间不占 CPU |
| LLEN | O(1) | 直接读 quicklist.count |
| LINDEX / LSET | O(N) | 需遍历到下标位置 |
| LRANGE | O(N+M) | N 为定位开销，M 为返回元素数 |
| LREM | O(N) | 全表扫描匹配值 |
| LTRIM | O(N) | 与裁剪掉的元素数相关 |

## 定长队列的正确写法

"最新 N 条"类需求必须同时写入和裁剪，否则列表会无限增长：

```bash
LPUSH news:feed "post:1001"
LTRIM news:feed 0 99        # 两条命令之间有极短窗口，并发下可能多留几条
```

要求严格定长时用 Lua 把两条命令合成一个原子操作（见 [06 高级](../06-advanced/index.md)）。同理，"取出任务"若用 `LPOP` 后再处理，崩溃会丢消息——可靠场景用 Stream 的 `XREADGROUP` + `XACK`。

## Java 实操片段

```java
// 对应 DataTypeService.pushList：右端入队
redisTemplate.opsForList().rightPush("lab:redis:queue:mail", "job:1");

// 左端阻塞消费，超时 5 秒
List<String> popped = redisTemplate.opsForList()
        .leftPop("lab:redis:queue:mail", Duration.ofSeconds(5));

// 定长列表：写入后裁剪
redisTemplate.opsForList().leftPush("lab:redis:feed", "post:1001");
redisTemplate.opsForList().trim("lab:redis:feed", 0, 99);
```

`leftPop` 带超时的版本底层就是 `BLPOP`；不带超时的是 `LPOP`。阻塞调用会占用一个连接，别在少量连接池里大量并发阻塞。

## 配套代码

`infra-redis` 的 `DataTypeService`：

- `pushList(queue, value)` → `opsForList().rightPush(...)`，对应 `RPUSH`，key 前缀 `RedisKeys.LIST_QUEUE`。
- `rangeList(queue)` → `opsForList().range(key, 0, -1)`，对应 `LRANGE 0 -1`，返回空列表而非 null。

HTTP 入口：

- `POST /api/redis/types/list/push?queue=...&value=...`
- `GET /api/redis/types/list/range?queue=...`

配套代码目前演示的是"入队 + 全量读取"，生产写法应加上定长裁剪与阻塞消费，对应命令 `LTRIM` / `BLPOP`。

下一步：[Set](set.md)；底层结构见 [Quicklist / Listpack](../03-data-structures/quicklist-listpack.md)。

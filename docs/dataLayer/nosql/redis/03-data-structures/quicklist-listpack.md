# Quicklist 与 Listpack

目标：理解 Redis List 的底层 Quicklist（双向链表 + Listpack 节点），以及 Listpack 为什么能取代 ziplist。

Quicklist 是 Redis 3.2 起 List 的唯一底层实现：一个**双向链表**，每个节点内部持有一段连续内存的 **Listpack**。它兼顾了"两端 O(1) 操作"与"连续内存省空间"。Redis 7 起，Hash/ZSet 的小对象编码也从 ziplist 换成了 Listpack。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| Quicklist | 双向链表，节点是 quicklistNode |
| Listpack | 连续内存、无指针、支持双向遍历的紧凑列表 |
| 设计取舍 | 链表碎片多 vs 数组插入搬移，Quicklist 折中 |
| 关键配置 | list-max-listpack-size、list-compress-depth |
| 编码 | List 恒为 quicklist；Hash/ZSet 小对象也用 listpack |
| 版本 | Redis 7 用 listpack 取代 ziplist |
| 陷阱 | 索引访问 O(N)、节点过大、压缩深度影响 CPU |

## 为什么是"链表 + 连续数组"

两种朴素方案的缺陷：

- **纯双向链表**：每个元素一个节点 + 前后指针，内存碎片多、指针开销大，小元素场景空间利用率很低。
- **纯连续数组（ziplist/listpack）**：省内存，但在中间插入/删除要搬移元素，两端扩容也要 realloc 大块内存。

Quicklist 的折中：**外层用双向链表保证两端 push/pop O(1)，内层每个节点是一段连续 Listpack 保证内存紧凑**。每个节点存多个元素，节点数远少于元素数。

```c
typedef struct quicklist {
    quicklistNode *head;   // 头节点
    quicklistNode *tail;   // 尾节点
    unsigned long count;   // 全部元素数
    unsigned int len;      // 节点数
    int fill;              // 节点大小限制（对应 list-max-listpack-size）
    unsigned int compress; // 压缩深度
} quicklist;

typedef struct quicklistNode {
    struct quicklistNode *prev;
    struct quicklistNode *next;
    unsigned char *entry;  // 指向 listpack
    unsigned int sz;       // listpack 字节大小
    unsigned int count;    // listpack 内元素个数
} quicklistNode;
```

![Quicklist 与 Listpack 结构类图](../assets/quicklist.svg)

## Listpack 的结构

Listpack 是一段连续内存，每个 entry 的布局是：

```text
+----------+-----------+--------+
| encoding | data      | backlen|
+----------+-----------+--------+
```

- `encoding`：编码类型与长度（整数或字符串）。
- `data`：实际数据。
- `backlen`：本 entry 的总字节长度，放在**末尾**。

`backlen` 放在末尾是 Listpack 相比 ziplist 的关键改进：从后往前遍历时，先读末尾的 backlen 就能知道前一个 entry 的起点，避免了 ziplist 的级联更新问题。ziplist 用 `prevlen` 记录前一个 entry 的长度，当前一个 entry 从 &lt;254 字节增长到 ≥254 字节时，prevlen 要从 1 字节变 5 字节，连锁导致后续所有 entry 都要改——这就是著名的**级联更新**。Listpack 的 backlen 描述的是自己，插入/修改不影响邻居，彻底消除了这个问题。

## 关键配置

```bash
CONFIG GET list-max-listpack-size   # 默认 -2
CONFIG GET list-compress-depth      # 默认 0
```

`list-max-listpack-size` 控制每个节点的大小：

| 值 | 含义 |
| --- | --- |
| -1 | 每个节点最多 4KB |
| -2（默认） | 每个节点最多 8KB |
| -3 ~ -5 | 分别 16KB / 32KB / 64KB |
| 正数 n | 每个节点最多 n 个元素 |

> 注意：以 `CONFIG GET` 和实际观察为准；重点是"负数按字节、正数按元素个数"，具体映射以当前版本为准。

`list-compress-depth` 控制两端不压缩的节点数：默认 0 表示不压缩；设为 1 表示头尾各 1 个节点不压缩、中间节点用 LZF 压缩，适合"两端热、中间冷"的队列场景。压缩节省内存但增加 CPU 开销。

## 编码与版本

```bash
RPUSH list a b c
OBJECT ENCODING list          # "quicklist"（恒为此值）
```

List **不再有 ziplist ↔ linkedlist 的转换**——自 3.2 起统一是 quicklist。所谓"小 List 用 ziplist、大 List 转 linkedlist"是 3.2 之前的老结论。

Hash 和 ZSet 的小对象编码在 Redis 7 也换成了 listpack：

```bash
HSET small f1 v1
OBJECT ENCODING small         # Redis 7+: "listpack"；Redis 6: "ziplist"
```

配置名也随之从 `hash-max-ziplist-*` / `zset-max-ziplist-*` 改为 `hash-max-listpack-*` / `zset-max-listpack-*`。**不要把 ziplist 当成 Redis 7/8 的现状**。

## 典型应用场景

Quicklist 支撑了 List 的所有操作：

- `LPUSH` / `RPUSH`：在头/尾节点插入，节点空间不足时新建节点，O(1)。
- `LPOP` / `RPOP`：从端节点弹出，节点空了就释放节点，O(1)。
- `LRANGE` / `LINDEX`：从 head 或 tail 遍历到目标位置，O(N)。
- `LTRIM`：裁剪掉两端节点或节点内的元素。

Hash/ZSet 的小对象用 listpack，则体现在 `HGETALL`、`ZRANGE` 等操作上——小对象顺序遍历快，超大对象才转 hashtable/skiplist。

## 关键陷阱

- **索引访问 O(N)**：`LINDEX`、`LSET` 要遍历节点，越靠后越慢，List 不适合随机访问。
- **节点过大**：`list-max-listpack-size` 设得太大，单个节点内部插入/删除要搬移更多元素；太小则节点数多、指针开销上升。用默认值通常最稳。
- **压缩的 CPU 成本**：`list-compress-depth > 0` 时，访问中间节点要解压，热数据放两端。
- **级联更新是老问题**：ziplist 的级联更新在 listpack 中已消除；看到相关资料要判断版本。
- **big key**：一个 List 百万元素时节点数很多，删除和全量读取依旧很慢，见 [List](../02-data-types/list.md)。

## 观察点与练习

1. `RPUSH list a b c`，`OBJECT ENCODING list` 确认恒为 quicklist（与 Hash/ZSet 的编码切换不同）。
2. 用 `CONFIG GET list-max-listpack-size` 查看当前配置，理解负数按字节、正数按元素的含义。
3. 对比 `LPUSH` 百万元素与 `LINDEX list 999999` 的耗时，直观感受两端 O(1) 与索引 O(N)。
4. 用 `OBJECT ENCODING` 对比 Redis 6 与 Redis 7 小 Hash 的编码（ziplist vs listpack），建立版本意识。

## 常用操作与复杂度

| 操作 | 复杂度 | 底层动作 |
| --- | --- | --- |
| LPUSH / RPUSH | O(1) | 在端节点的 listpack 头部/尾部插入；空间不足则新建节点 |
| LPOP / RPOP | O(1) | 从端节点弹出；节点空了释放节点 |
| LINDEX / LSET | O(N) | 从 head 或 tail 遍历到目标节点 |
| LRANGE | O(N+M) | 定位起点 + 返回 M 个元素 |
| LREM | O(N) | 遍历所有节点匹配值 |
| LTRIM | O(N) | 删除两端节点或节点内元素 |
| LLEN | O(1) | 读 quicklist.count |

Quicklist 保存的是 `count`（总元素数），所以 `LLEN` 不需要遍历，这也是它比老结构高效的地方之一。

## Listpack entry 的编码类型

Listpack 的 `encoding` 字段用首字节的高位区分整数与字符串：

| 编码前缀 | 含义 | 占用 |
| --- | --- | --- |
| `0xxxxxxx` | 7 位无符号整数 | 1 字节 |
| `110xxxxx` | 13 位整数 | 2 字节 |
| `1110xxxx` | 16/24/32/64 位整数 | 3~9 字节 |
| `10xxxxxx` | 6 位字符串长度 | 1 字节 + 数据 |
| `11110000` | 32 位字符串长度 | 5 字节 + 数据 |

短整数和短字符串用极少的字节编码，这是 listpack 比普通数组省内存的关键。`backlen` 用 1~5 字节变长编码记录整个 entry 的长度，便于反向遍历。

## 压缩深度示例

```bash
CONFIG SET list-compress-depth 1
# 头节点 1 个 + 尾节点 1 个不压缩，中间节点用 LZF 压缩
RPUSH queue a b c d e f g h   # 访问两端快，访问中间需解压
```

典型场景是消息队列：生产者/消费者只碰两端，中间积压的消息可以压缩省内存。但 `LRANGE` 读取中间元素时要解压，CPU 开销上升。**默认 0（不压缩）是通用选择**，只有明确"两端热、中间冷"才调大。

## 配套代码

Quicklist/Listpack 是 Redis 内部实现，Java 侧无直接对应类。可对照 `infra-redis` 的：

- `DataTypeService.pushList` / `rangeList`：List 两端推入与范围读取的入口，服务端由 quicklist 支撑。
- `config/RedisConfig`：序列化后的字节作为 List 元素存入 quicklist 节点内的 listpack。

下一步：[Skiplist](skiplist.md)；回到总览见 [03 底层数据结构](index.md)。

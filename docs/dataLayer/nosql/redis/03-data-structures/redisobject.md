# RedisObject

目标：理解 Redis 对象的统一外壳 RedisObject，掌握 type、encoding、refcount、lru/ldt 字段的含义。

Redis 中每一个值对象（字符串、列表、哈希、集合等）在服务端都被包装成一个 `redisObject`。它把"逻辑类型"与"底层编码"解耦，是理解"类型与结构非一一对应"的关键。

## 知识清单

| 字段 | 位数/大小 | 含义 |
| --- | --- | --- |
| type | 4 bit | 对象逻辑类型：String/List/Set/ZSet/Hash/Stream |
| encoding | 4 bit | 底层编码：int/embstr/raw/quicklist/listpack/skiplist/dict/intset 等 |
| lru / ldt | 24 bit | LRU 时间戳或 LFU 计数（配合内存淘汰） |
| refcount | 4 字节 | 引用计数，用于对象共享与内存回收 |
| ptr | 8 字节 | 指向底层数据结构的指针 |
| 总计 | 16 字节 | 紧凑设计，减少内存开销 |

## 结构

```c
typedef struct redisObject {
    unsigned type:4;        // 类型
    unsigned encoding:4;    // 编码
    unsigned lru:24;        // LRU 时间 / LFU 计数
    int refcount;           // 引用计数
    void *ptr;              // 指向底层结构
} robj;
```

![RedisObject 结构类图](../assets/redisobject.svg)

关键设计：**type 与 encoding 分离**。type 是稳定的对外语义（用户看到的 `TYPE` 命令结果），encoding 是可变的内部实现（用户通过 `OBJECT ENCODING` 观察）。同一个 type 可以对应多种 encoding，这正是阶段 02 各类型"小对象用紧凑结构、大对象换高效结构"的实现基础。

## type 与 encoding

```bash
SET n 100
TYPE n                  # string
OBJECT ENCODING n       # int

RPUSH list a b c
TYPE list               # list
OBJECT ENCODING list    # quicklist

HSET user:1 name jasper
TYPE user:1             # hash
OBJECT ENCODING user:1  # listpack（Redis 7+）
```

| type（TYPE 输出） | 可能的 encoding（OBJECT ENCODING 输出） |
| --- | --- |
| string | int、embstr、raw |
| list | quicklist |
| set | intset、hashtable |
| zset | listpack、skiplist |
| hash | listpack、hashtable |
| stream | stream（radix tree + listpack） |

`OBJECT ENCODING` 是验证"类型与结构非一一对应"的最直接手段：**不要靠记忆判断编码，实测为准**。配置阈值、数据规模、Redis 版本都会影响结果。

## 各字段详解

### type（4 bit）

取值是 `OBJ_STRING`、`OBJ_LIST`、`OBJ_SET`、`OBJ_ZSET`、`OBJ_HASH`、`OBJ_STREAM` 等常量。4 bit 最多 16 种类型，足够使用。

`TYPE key` 返回的就是这个字段，它决定客户端对该 key 能执行哪些命令（对 String 执行 `HGET` 会报 WRONGTYPE）。

### encoding（4 bit）

取值如 `OBJ_ENCODING_INT`、`OBJ_ENCODING_EMBSTR`、`OBJ_ENCODING_RAW`、`OBJ_ENCODING_QUICKLIST`、`OBJ_ENCODING_LISTPACK`、`OBJ_ENCODING_SKIPLIST`、`OBJ_ENCODING_HT`、`OBJ_ENCODING_INTSET`。

encoding 由 redisObject 创建时根据数据规模和类型决定，并在数据变化时可升级（见各类型笔记）。4 bit 同样够用。

### lru / ldt（24 bit）

同一块 24 位字段，含义取决于内存淘汰策略：

- **LRU**：记录对象最后一次被访问的时间戳（精度为秒级的相对时钟），配合 `maxmemory-policy allkeys-lru` / `volatile-lru`。
- **LFU**：拆成 16 bit 访问频率 + 8 bit 上次递减时间，配合 `allkeys-lfu` / `volatile-lfu`，通过 `OBJECT FREQ key` 观察。

学习淘汰策略时再看细节，见 [05 核心原理](../05-core-principles/index.md)。

### refcount（4 字节）

引用计数用于内存管理：

- 对象被创建时 `refcount = 1`；被多处引用时递增。
- `refcount` 归零时释放对象及其底层结构。
- Redis 会共享小整数对象（0~9999）的字符串表示：多个 key 指向同一个 redisObject，节省内存。

```bash
SET a 100
SET b 100
OBJECT REFCOUNT a        # 可能为 2（共享整数对象），具体看版本与配置
OBJECT IDLETIME a        # 空闲秒数
OBJECT FREQ a            # LFU 策略下的访问频率
```

注意：当内存淘汰策略是 LRU/LFU 时，共享对象会互相干扰访问信息，因此这类策略下 Redis 不共享整数对象，`OBJECT REFCOUNT` 通常是 1。**不要依赖具体的共享行为**，重点理解引用计数用于内存回收的思想。

### ptr（8 字节）

指向底层数据结构：可能是 SDS、quicklist、dict、skiplist、intset 等。对 embstr 编码，ptr 指向与 redisObject 连续分配的那块 SDS；对 int 编码，整数直接存在 ptr 字段本身，不额外分配内存。

## 为什么是 16 字节

| 字段 | 占用 |
| --- | --- |
| type + encoding + lru | 4 + 4 + 24 bit = 4 字节 |
| refcount | 4 字节 |
| ptr | 8 字节 |
| **合计** | **16 字节** |

16 字节能对齐到 64 位架构的缓存行，分配和访问都高效。用位域压缩 type/encoding/lru 是典型的"用少量位换大量对象内存节省"的设计——Redis 里每个值都有这个开销，省 1 字节就是省数百万字节。

## 典型应用场景

理解 redisObject 能解释很多现象：

- `TYPE` 与 `OBJECT ENCODING` 输出不同：前者是逻辑类型，后者是物理编码。
- `OBJECT IDLETIME` / `OBJECT FREQ`：读取 lru/lfu 字段，用于调试淘汰策略。
- `MEMORY USAGE`：包含 redisObject 的 16 字节固定开销 + 底层结构内存。
- 相同值的小整数共享：refcount 机制在起作用。

## 关键陷阱

- **编码会变，TYPE 不变**：对 String 追加内容后 encoding 可能从 embstr 变 raw，但 TYPE 始终是 string。
- **编码升级不可逆**：见各类型笔记的阈值说明。
- **refcount 行为受策略影响**：LRU/LFU 下整数对象不共享，别死记"0~9999 一定共享"。
- **位域细节因版本而异**：核心是理解"type/encoding 分离 + 16 字节紧凑布局"，不要纠结某个版本字段的精确位数。
- **不要用 OBJECT 命令做业务逻辑**：`OBJECT ENCODING/IDLETIME/REFCOUNT` 是调试工具，生产代码不应依赖其结果做判断。

## 观察点与练习

1. 分别写整数、短串、长串，用 `TYPE` 和 `OBJECT ENCODING` 对比，理解 type 不变而 encoding 变化。
2. 用 `MEMORY USAGE` 查看不同编码 key 的内存占用差异，感受 16 字节固定开销与底层结构成本。
3. 用 `OBJECT IDLETIME` 观察空闲时间；配置 `maxmemory-policy allkeys-lfu` 后用 `OBJECT FREQ` 观察访问频率。
4. 思考：为什么 `OBJECT ENCODING` 不直接暴露给业务代码？（提示：编码是服务端实现细节，可能随版本变化）

## OBJECT 命令速查

| 命令 | 作用 | 典型用途 |
| --- | --- | --- |
| `OBJECT ENCODING key` | 查看底层编码 | 验证编码切换与版本差异 |
| `OBJECT REFCOUNT key` | 查看引用计数 | 观察整数对象共享 |
| `OBJECT IDLETIME key` | 查看空闲秒数 | 调试 LRU 淘汰 |
| `OBJECT FREQ key` | 查看访问频率 | 调试 LFU 淘汰 |
| `OBJECT HELP` | 查看命令帮助 | 速查 |

这些命令只是观测工具，**返回值会随版本与配置变化**，不要写进业务逻辑。生产排障时用它们确认"这个 key 到底是什么编码、为什么内存这么高"。

## 编码切换条件汇总

| 类型 | 紧凑编码 | 切换条件（Redis 7/8 默认） | 切换后 |
| --- | --- | --- | --- |
| String | int / embstr | 非整数或长度 > 44 字节 | raw |
| Hash | listpack | field > 128 或 field/value > 64 字节 | hashtable |
| Set | intset | 非整数成员或成员 > 512 | hashtable |
| ZSet | listpack | 成员 > 128 或成员长度 > 64 字节 | skiplist |

共同规律：**小、少、简单 → 紧凑连续内存；大、多、复杂 → 哈希/跳表**。所有切换都是单向的（编码升级不可逆），删除数据后不会退回。

## 16 字节布局推导

```text
type(4bit) + encoding(4bit) + lru(24bit) = 32 bit = 4 字节
refcount(int)                            = 4 字节
ptr(void*)                               = 8 字节（64 位系统）
------------------------------------------------
合计                                     = 16 字节
```

16 是 8 的整数倍，便于内存对齐与缓存行利用。Redis 中每个值对象都要付这 16 字节的"固定税"——所以海量的极小 key（比如 1 亿个只存 1 字节的值）开销非常大，这也是"能用集合就别拆成海量单 key"的原因之一。

## 配套代码

RedisObject 是 Redis 内部实现，Java 侧无直接对应类。可对照 `infra-redis` 的：

- `config/RedisConfig`：Java 侧对象经序列化后，由 Redis 服务端包装成 redisObject 存储；序列化方式决定 ptr 指向的 SDS 内容形态。
- `DataTypeService`：写入的每种类型在服务端都有对应的 redisObject.type 与 encoding，可用 `redis-cli OBJECT ENCODING` 观察实验 key。

下一步：回到 [03 底层数据结构](index.md)，或进入 [04 持久化](../04-persistence/index.md) 看数据如何落盘。

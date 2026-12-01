# Dict（字典）

目标：理解 Redis 字典的结构、哈希冲突处理与渐进式 rehash，知道它为什么能支撑 Hash/Set/ZSet 的 O(1) 查找。

Dict 是 Redis 实现键值映射的底层结构，是 `HSET`/`SADD`/`ZADD` 等命令在服务端的核心支撑。Hash（大对象）、Set（非整数集）、ZSet（member → score 的映射）都依赖它。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 结构 | dict、dictht、dictEntry 三层 |
| 哈希冲突 | 链地址法（拉链）解决冲突 |
| rehash | 扩容/缩容时新建 ht[1]，渐进迁移 |
| 触发条件 | 负载因子 ≥ 1 扩容，< 0.1 缩容 |
| 渐进式 | 每次操作迁移一个 bucket，避免一次性阻塞 |
| 对应类型 | Hash、Set、ZSet（辅助） |
| 陷阱 | rehash 期间内存翻倍、大 key 迁移阻塞 |

## 结构

```c
typedef struct dict {
    dictType *type;        // 类型特定函数（hash 函数、key/value 复制与释放）
    void *privdata;        // 类型特定函数的参数
    dictht ht[2];          // 两张哈希表，rehash 时用
    long rehashidx;        // rehash 进度，-1 表示未在 rehash
} dict;

typedef struct dictht {
    dictEntry **table;     // bucket 数组，每个元素是链表头
    unsigned long size;    // table 大小（2 的幂）
    unsigned long sizemask; // size - 1，用于取模定位 bucket
    unsigned long used;    // 已有节点数
} dictht;

typedef struct dictEntry {
    void *key;
    union { void *val; uint64_t u64; int64_t s64; } v;
    struct dictEntry *next; // 冲突链表
} dictEntry;
```

![Dict 结构类图](../assets/dict.svg)

三个层次从上到下：

1. **dict** 持有两张 `dictht`（ht[0] 正常服务，ht[1] 用于 rehash）和 `rehashidx`。
2. **dictht** 是实际的哈希表，包含 bucket 数组 `table`、大小 `size`、掩码 `sizemask`、已用数 `used`。
3. **dictEntry** 是链表节点，存 key、value 和指向下一个节点的 `next`。

`size` 恒为 2 的幂，所以 `index = hash & sizemask` 等价于取模但更快。哈希冲突用**链地址法**：新节点插到链表头部（O(1)），查找沿链表遍历。

## 渐进式 rehash

### 为什么需要渐进式

扩容时若把 ht[0] 的所有 entry 一次性搬到 ht[1]，百万级 key 会让主线程阻塞很久——这对单线程的 Redis 不可接受。于是 Redis 采用**渐进式 rehash**：

1. 分配 ht[1]，大小取第一个 ≥ `used * 2` 的 2 的幂（扩容）或 ≥ `used` 的 2 的幂（缩容）。
2. 设置 `rehashidx = 0`，进入 rehash 状态。
3. 每次对字典执行增删改查时，顺带把 `ht[0].table[rehashidx]` 整条链表迁移到 ht[1]，然后 `rehashidx++`。
4. 全部迁移完后，释放 ht[0]，把 ht[1] 置为 ht[0]，`rehashidx = -1`。

```mermaid
sequenceDiagram
    participant C as 客户端命令
    participant D as Dict
    participant H0 as ht[0] 旧表
    participant H1 as ht[1] 新表

    C->>D: 触发扩容（负载因子 ≥ 1）
    D->>H1: 分配新表，rehashidx = 0
    loop 每次字典操作
        C->>D: HSET / SADD / HGET ...
        D->>H0: 迁移 table[rehashidx] 链表到 ht[1]
        D->>D: rehashidx++
        D->>C: 执行本次命令
    end
    D->>H0: 全部迁移完成，释放旧表
    D->>D: ht[1] 变为 ht[0]，rehashidx = -1
```

迁移粒度是**一个 bucket（一条链表）**，所以即使某个 bucket 很长，单次迁移也只是这一条链表，不会迁移整表。

### rehash 期间的行为

- **查找**：先查 ht[0]，没找到再查 ht[1]。
- **新增**：一律写入 ht[1]，保证 ht[0] 只减不增，最终必然清空。
- **删除/更新**：ht[0] 和 ht[1] 都尝试。

这些细节保证了渐进迁移过程中数据不丢失、不重复。

### 触发条件

```text
负载因子 load_factor = used / size

扩容：load_factor >= 1（无 BGSAVE/BGREWRITEAOF 时）
      或 load_factor >= 5（有后台持久化时，避免 COW 内存暴涨）
缩容：load_factor < 0.1
```

有后台 RDB/AOF 子进程时提高扩容门槛，是为了配合 Copy-on-Write，避免父进程大量写内存导致内存翻倍，详见 [04 持久化](../04-persistence/index.md)。

## 对应哪些类型

| 类型 | Dict 的角色 |
| --- | --- |
| Hash | 大 Hash 直接以 Dict 为底层（field → value） |
| Set | 非整数集或大集合以 Dict 为底层（member → null） |
| ZSet | 用 Dict 存 member → score 的映射，配合 Skiplist 做范围查询 |

ZSet 之所以要 Dict + Skiplist 双结构，正是因为 Dict 擅长精确查找（按 member 取 score O(1)），Skiplist 擅长按 score 范围查询，二者互补，见 [Skiplist](skiplist.md)。

## 哈希算法

Redis 默认使用 SipHash（抗哈希碰撞攻击），对输入的 key 计算 64 位哈希值。即便攻击者构造大量碰撞 key，也难以让所有 key 落到同一 bucket 造成拒绝服务。每个 Dict 的 `dictType` 可以指定不同的 hash 函数，便于不同场景复用。

## 典型应用场景

Dict 不直接暴露给客户端，但它解释了：

- `HGET` / `SISMEMBER` / `ZSCORE` 为什么是 O(1)：底层是哈希表。
- `HSET` 大量字段时内存会阶梯式增长：负载因子到 1 触发扩容，内存短暂翻倍。
- 为什么大 Hash/Set 要拆 key：单个 Dict 太大，rehash 与迁移成本高。

## 关键陷阱

- **rehash 期间内存翻倍**：ht[0] + ht[1] 同时存在，大 Dict 扩容瞬间内存占用接近两倍，可能触发 `maxmemory` 淘汰或 OOM。要预留内存水位。
- **迁移不是"完全不阻塞"**：每次操作附带迁移一个 bucket，单次很轻；但如果客户端停止访问，rehash 不会自动推进，字典会长期处于双表状态。Redis 会在 serverCron 中定时迁移一部分作为兜底。
- **链过长时退化**：极端哈希碰撞会让某条链表很长，查找从 O(1) 退化到 O(N)；SipHash 已大幅降低这种风险。
- **编码升级不可逆**：Hash/Set 从紧凑编码转 Dict 后不会回退，见 [Hash](../02-data-types/hash.md)、[Set](../02-data-types/set.md)。

## 观察点与练习

1. 写一个小 Hash（`OBJECT ENCODING` 为 listpack），批量加字段到 128 个以上，观察编码变为 hashtable。
2. 在扩容前后用 `INFO memory` 看 `used_memory` 是否出现阶梯式跳变，理解 rehash 的内存成本。
3. 连续 `HSET` 后 `HGET`，理解"写操作顺带迁移一个 bucket"的渐进式 rehash 过程（可用 `DEBUG OBJECT` 观察底层，生产禁用 DEBUG）。
4. 对比 `HGET` 一个字段与 `HGETALL` 全部字段的耗时，体会 Dict 查找 O(1) 与全量遍历 O(N) 的差异。

## Dict API 与复杂度

| API | 作用 | 平均复杂度 |
| --- | --- | --- |
| `dictCreate` | 创建空字典 | O(1) |
| `dictAdd` | 插入新 key | O(1) |
| `dictReplace` | 插入或覆盖 | O(1) |
| `dictFind` | 查找 key | O(1) |
| `dictGet` / `dictFetchValue` | 取值 | O(1) |
| `dictDelete` | 删除 key | O(1) |
| `dictResize` | 触发 rehash 到指定大小 | O(N)（渐进执行） |
| `dictRehash` | 迁移指定步数 | O(steps) |

所有 O(1) 都是**平均**复杂度：链地址法在哈希分布均匀时成立，极端碰撞会退化。Redis 用 SipHash 降低人为构造碰撞的可能性。

## 为什么用 SipHash

普通哈希函数（如简单的多项式哈希）可能被攻击者构造出大量碰撞 key，让所有 entry 落到同一 bucket，把查找从 O(1) 拖成 O(N)，形成拒绝服务攻击。SipHash 是带密钥的哈希族，密钥随机生成，外部无法预测碰撞，因此能有效抵御这类攻击。代价是计算稍慢，但 Redis 是内存数据库，CPU 通常不是瓶颈。

## rehash 的成本与兜底

渐进式 rehash 把一次性的 O(N) 迁移拆成 N 次 O(1)，但有个前提：**必须有持续的字典操作来推动迁移**。如果一个大 Dict 在 rehash 期间恰好没有访问，迁移就会停滞，两张表长期共存、内存居高不下。Redis 在 `serverCron` 定时任务里会主动调用 `dictRehash` 推进一小步（默认每次 100 个 bucket，最长 1ms），作为兜底机制。

这也是为什么扩容瞬间 `used_memory` 会跳升：ht[0] 和 ht[1] 同时存在，直到迁移完成才释放旧表，见 [05 核心原理](../05-core-principles/index.md) 的内存管理部分。

## 配套代码

Dict 是 Redis 内部实现，Java 侧无直接对应类。可对照 `infra-redis` 的：

- `DataTypeService.saveUser` / `getUser`：Hash 写入与读取入口，大 Hash 在服务端以 Dict 存储。
- `DataTypeService.addSet` / `commonSet`：Set 的写入与交集运算，大 Set 底层是 Dict。
- `config/RedisConfig`：`GenericJackson2JsonRedisSerializer` 序列化的 value 作为 Dict 节点的值存储。

下一步：[Quicklist / Listpack](quicklist-listpack.md)；回到总览见 [03 底层数据结构](index.md)。

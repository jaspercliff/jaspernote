# 03 底层数据结构

目标：搞清楚Redis "数据类型"与"底层结构"的映射关系，理解每种结构的取舍，能解释 `OBJECT ENCODING` 的输出。

阶段 02 学的是**对外接口**（类型 + 命令），这一阶段学的是**内部实现**（结构 + 编码）。二者的核心认知是：**数据类型与底层结构不是一一对应关系**——同一种类型在不同数据规模、不同 Redis 版本下，会采用不同的底层编码。

## 知识清单

| 结构 | 解决的问题 | 对应类型 | 笔记 |
| --- | --- | --- | --- |
| SDS | 二进制安全、O(1) 长度、空间预分配 | 所有字符串的基础 | [sds.md](sds.md) |
| Dict | O(1) 键值查找、渐进式 rehash | Hash、Set、ZSet 的辅助结构 | [dict.md](dict.md) |
| Quicklist / Listpack | 两端 O(1) + 连续内存省空间 | List、Hash、ZSet 的小对象 | [quicklist-listpack.md](quicklist-listpack.md) |
| Skiplist | 有序范围查询 O(logN) | ZSet | [skiplist.md](skiplist.md) |
| Intset | 小整数集合紧凑存储 | Set（小整数集） | 见 [Set](../02-data-types/set.md) |
| RedisObject | 统一封装 type/encoding/引用计数 | 所有对象 | [redisobject.md](redisobject.md) |

## 类型 → 编码映射（Redis 7/8）

| 类型 | 小对象编码 | 大/多数据编码 | 关键阈值配置 |
| --- | --- | --- | --- |
| String | int / embstr | raw | embstr ≤ 44 字节 |
| Hash | listpack | hashtable（Dict） | `hash-max-listpack-entries` 128、`hash-max-listpack-value` 64 |
| List | — | quicklist（节点为 listpack） | `list-max-listpack-size` -2 |
| Set | intset | hashtable（Dict） | `set-max-intset-entries` 512 |
| ZSet | listpack | skiplist + dict | `zset-max-listpack-entries` 128、`zset-max-listpack-value` 64 |
| Stream | radix tree + listpack | 大消息/大 field 用 hashtable | — |

```mermaid
flowchart TD
    O[RedisObject] --> T{type}
    T -->|String| S1[int: 整数]
    T -->|String| S2[embstr: 短串]
    T -->|String| S3[raw: 长串]
    T -->|Hash| H1[listpack: 小而少]
    T -->|Hash| H2[hashtable: 字段多或大]
    T -->|List| L1[quicklist: 双向链表 + listpack 节点]
    T -->|Set| E1[intset: 小整数集]
    T -->|Set| E2[hashtable: 其他]
    T -->|ZSet| Z1[listpack: 小而少]
    T -->|ZSet| Z2[skiplist + dict: 大而多]
```

图中每个类型都有两条以上分支，这正是"类型与结构非一一对应"的直观体现。

## 三个必须建立的认知

1. **编码随规模切换**：小对象用连续内存结构（listpack/intset/embstr）省内存，超过阈值后转为哈希/跳表换取 O(1) 或 O(logN) 的查找效率。用 `OBJECT ENCODING key` 实测，不要靠猜。
2. **编码升级不可逆**：listpack → hashtable、intset → hashtable、embstr → raw 都是单向的；即使删回小数据量也不会退回。规划 key 时要预估最终规模。
3. **版本差异巨大**：Redis 3.2 引入 quicklist 取代 ziplist/linkedlist；Redis 7 用 **listpack 全面替换 ziplist**，并把配置名从 `*-max-ziplist-*` 改为 `*-max-listpack-*`。**旧博客里的 ziplist 结论不能套用到 Redis 7/8**。第一遍学习以当前版本（7.x/8.x）为准。

## 观察编码的方法

```bash
SET n 100
OBJECT ENCODING n            # int

RPUSH list a b c
OBJECT ENCODING list         # quicklist

HSET user:1 name jasper
OBJECT ENCODING user:1       # listpack

# 查看阈值配置
CONFIG GET hash-max-listpack-entries
CONFIG GET set-max-intset-entries
CONFIG GET zset-max-listpack-entries
```

`MEMORY USAGE key` 还能看到某个 key 实际占用的字节数，配合编码变化观察内存增长：

```bash
MEMORY USAGE user:1
```

## 学习顺序建议

1. 先读 [RedisObject](redisobject.md)：它是所有对象的统一外壳，理解 type/encoding/refcount 后才能看懂后面的结构。
2. 再读 [SDS](sds.md)：最简单的结构，重点看空间预分配与惰性释放。
3. 然后 [Dict](dict.md)：理解哈希表和渐进式 rehash，这是 Hash/Set 的支柱。
4. 接着 [Quicklist / Listpack](quicklist-listpack.md) 与 [Skiplist](skiplist.md)：对应 List 与 ZSet。
5. Intset 结构简单（有序整数数组 + 二分查找），并入 [Set](../02-data-types/set.md) 笔记掌握即可，不单独成篇。

## 与 Java 侧的关联

底层结构是 Redis **内部实现**，Java 代码没有直接对应类。但有两处关联值得注意：

- `config/RedisConfig` 里的序列化配置决定 Java 对象以什么字节形态落进 Redis：`StringRedisSerializer` 存的是纯字符串（对应 String 的 raw/embstr），`GenericJackson2JsonRedisSerializer` 存的是 JSON 字节。
- `DataTypeService` 里调用 `opsForValue()` / `opsForHash()` 时，Spring Data Redis 只是把命令发给 Redis，真正的编码转换发生在服务端。

## 结构复杂度对照表

| 结构 | 查找 | 插入 | 删除 | 有序范围 | 空间特点 |
| --- | --- | --- | --- | --- | --- |
| SDS | O(1) 求长度 | O(1) 均摊追加 | O(1) | 不支持 | 连续字节 + 预分配 |
| Dict | O(1) | O(1) 均摊 | O(1) | 不支持 | bucket 数组 + 链表 |
| Intset | O(logN) | O(N)（搬移） | O(N) | 不支持 | 连续整数数组，最省 |
| Listpack | O(N) | O(N)（搬移） | O(N) | 顺序遍历 | 连续紧凑，无指针 |
| Quicklist | O(N) 索引 | O(1) 两端 | O(1) 两端 | 顺序遍历 | 链表 + 多个 listpack |
| Skiplist | O(logN) | O(logN) | O(logN) | O(logN + M) | 多层指针，开销较高 |

"有序范围"一列解释了为什么 ZSet 必须用 Skiplist：Dict、Intset、Listpack 都无法高效按分数区间取数据。

## 版本演进时间线

| 版本 | 变化 |
| --- | --- |
| Redis 2.x | 小 List/Hash/ZSet 用 ziplist，超过阈值转 linkedlist/ht/skiplist |
| Redis 3.2 | List 改用 quicklist（链表 + ziplist 节点） |
| Redis 5.0 | 引入 Stream（radix tree + listpack） |
| Redis 6.2 | 引入 `GEOSEARCH`，ZSet 增加 GT/LT/NX 选项 |
| Redis 7.0 | **listpack 全面取代 ziplist**，配置名改为 `*-max-listpack-*` |
| Redis 7.4 / 8.x | 持续沿用上述结构，优化内存与 CPU 细节 |

旧资料里"小 Hash 用 ziplist、超过 128 转 hashtable"的结论在 Redis 7/8 依然成立，但结构名和配置名都变了。**面试或排障时要先确认版本**。

## 观察编码的实验清单

```bash
# 1. String 的三种编码
SET n 100;              OBJECT ENCODING n
SET s hello;            OBJECT ENCODING s
SET big "$(python3 -c 'print("x"*100)')"; OBJECT ENCODING big

# 2. Set 的 intset → hashtable
SADD nums 1 2 3;        OBJECT ENCODING nums
SADD nums hello;        OBJECT ENCODING nums

# 3. ZSet 的 listpack → skiplist
ZADD z 1 a 2 b;         OBJECT ENCODING z

# 4. 查看阈值与内存
CONFIG GET hash-max-listpack-entries
MEMORY USAGE z
```

每次编码变化都对应一次内存布局的切换，配合 `MEMORY USAGE` 观察占用变化效果最直观。

## 阶段自测

1. 为什么 String 有 int/embstr/raw 三种编码？各自省在哪里？
2. Dict 为什么要用两张哈希表？渐进式 rehash 解决了什么问题？
3. Listpack 的 `backlen` 为什么放在 entry 末尾而不是开头？
4. ZSet 为什么同时需要 Dict 和 Skiplist？只用其中一个会损失什么能力？
5. `OBJECT ENCODING` 显示的结果会随版本变化吗？举例说明。

## 配套代码

本阶段无直接对应 Java 类；可对照 `infra-redis` 的 `config/RedisConfig`（序列化配置）与 `DataTypeService`（观察 `OBJECT ENCODING` 实验用 key 的写入入口）。

下一步：[RedisObject](redisobject.md) → [SDS](sds.md) → [Dict](dict.md)。

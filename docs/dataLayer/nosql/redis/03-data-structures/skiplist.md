# Skiplist（跳表）

目标：理解跳表的多层索引原理，掌握 Redis 如何用 Skiplist + Dict 实现 ZSet。

跳表是在有序链表之上建立多级索引的结构，支持平均 O(logN) 的查找、插入和删除。Redis 用它作为 ZSet 大对象的底层结构之一。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 结构 | 多层链表 + 随机层数（幂次分布） |
| 节点 | sds member、double score、backward、forward[] + span |
| 查找 | 从最高层向右/向下逼近目标，O(logN) |
| 插入 | 随机层数，逐层更新前后指针与 span |
| 参数 | 最大 32 层，晋升概率 p = 0.25 |
| 与 ZSet | Skiplist 按 score 排序 + Dict 按 member 映射 score |
| 为什么不用红黑树 | 实现简单、范围查询友好、缓存局部性更好 |

## 结构

一个跳表节点有多层 forward 指针，层数在插入时随机生成：

```c
typedef struct zskiplistNode {
    sds ele;                       // 成员（唯一）
    double score;                  // 分数（可重复）
    struct zskiplistNode *backward; // 后退指针（仅第 1 层）
    struct zskiplistLevel {
        struct zskiplistNode *forward; // 前进指针
        unsigned long span;            // 跨度：指向节点与当前节点相隔的节点数
    } level[];                     // 柔性数组，层数随机
} zskiplistNode;

typedef struct zskiplist {
    struct zskiplistNode *header;  // 头节点（空节点，层数固定 32）
    struct zskiplistNode *tail;    // 尾节点
    unsigned long length;          // 节点数
    int level;                     // 当前最高层数
} zskiplist;
```

示意（从最高层往下逐层精确）：

```text
L3:  head ----------------------------> node3 --------> tail
L2:  head ------------> node2 --------> node3 --------> tail
L1:  head -> node1 ---> node2 ---> node3 ---> node4 ---> tail
            (score 10)  (score 20)  (score 30)  (score 40)
```

查找 `score=30` 时，从 L3 的 head 出发，向右走到 node3（L3 直接到位）；若目标在 node2，则在 L3 走不动时下降到 L2，再到 L2 的 node2。层数越高跨越的节点越多，这就是跳表加速的原理。

`span` 字段记录"当前层的 forward 指针跨过了多少个节点"，用于计算排名（`ZRANK`）：从 head 到目标节点一路累加 span，就得到目标在有序序列中的位次。这是 Redis 跳表相比经典跳表的重要增强。

## 查找过程

```mermaid
flowchart TD
    A[从 header 最高层出发] --> B{下一节点 score 小于目标?}
    B -->|是| C[沿 forward 向右前进]
    C --> B
    B -->|否| D{是否已到最底层?}
    D -->|否| E[下降到下一层]
    E --> B
    D -->|是| F[当前节点的下一个节点即为目标或插入位置]
```

平均情况下每层的前进次数是常数，层数约 logN（p=0.25 时平均层数约 1.33），因此整体是 O(logN)。

## 关键参数

```text
ZSKIPLIST_MAXLEVEL = 32   // 最大层数，足以覆盖 2^64 个元素
ZSKIPLIST_P        = 0.25 // 节点晋升到上一层的概率
```

插入时随机决定层数：从 L1 开始，每层以 0.25 的概率晋升。层数分布遵循幂次规律——约 75% 的节点只有 1 层，约 25% 有 2 层，约 6.25% 有 3 层……高层节点稀少，形成有效的"快速通道"。

相比经典跳表常用的 p=0.5，Redis 用 0.25 降低高层节点数量，减少指针内存开销，代价是层数略少、查找路径略长——在内存敏感的缓存系统上这笔交易是划算的。

## 为什么 ZSet 要 Skiplist + Dict 双结构

```mermaid
flowchart LR
    Z[ZSet redisObject] --> D[Dict: member -> score]
    Z --> S[Skiplist: 按 score 排序]
    M[按 member 取分数 ZSCORE] --> D
    R[按分数范围 ZRANGEBYSCORE] --> S
    K[按排名取 TopN ZREVRANGE] --> S
    D -.共享 member/score 指针.-> S
```

- **Dict** 提供 `member → score` 的 O(1) 精确查找（`ZSCORE`、`ZINCRBY`）。
- **Skiplist** 提供按 score 排序后的范围查询与排名（`ZRANGE`、`ZRANGEBYSCORE`、`ZRANK`）。

两者指向同一份成员与分数数据，不重复存储实际内容，只多一份指针开销。单独用 Dict 无法做有序范围查询，单独用 Skiplist 按 member 查找要 O(logN)——双结构互补。详见 [Dict](dict.md) 与 [ZSet](../02-data-types/zset.md)。

## 为什么不用红黑树

1. **实现简单**：跳表的插入/删除只需修改局部指针，红黑树要复杂的旋转与变色，代码更难维护。
2. **范围查询友好**：跳表底层是有序链表，按顺序遍历即可得到有序结果；树的中序遍历需要栈或父指针。
3. **缓存局部性更好**：跳表节点连续遍历时更友好（虽然指针多，但访问模式简单）。
4. **并发潜力**：跳表更容易做细粒度锁或无锁实现（Redis 单线程用不到，但这是数据结构本身的优点）。

## 编码切换

ZSet 小对象用 listpack，超过阈值转 skiplist：

```bash
ZADD small 1 a 2 b
OBJECT ENCODING small         # "listpack"

# 超过 zset-max-listpack-entries（默认 128）或成员长度 > zset-max-listpack-value（默认 64）
OBJECT ENCODING small         # "skiplist"
```

转为 skiplist 后，内部同时有 Dict 与 Skiplist 两套结构，内存占用明显高于 listpack，且不会回退。Redis 7 用 listpack 取代了老版本的 ziplist，配置名也改为 `zset-max-listpack-*`，见 [ZSet](../02-data-types/zset.md)。

## 典型应用场景

Skiplist 支撑了 ZSet 的所有有序操作：

- `ZADD`：按 score 找到插入位置，随机层数插入，更新各层 span。
- `ZRANGE` / `ZREVRANGE`：沿底层链表顺序遍历，配合 span 定位下标。
- `ZRANGEBYSCORE`：在跳表中二分定位 score 起点，再顺序遍历到终点。
- `ZRANK` / `ZREVRANK`：从头节点累加 span 得到排名。

这些操作在百万成员时仍能保持 O(logN) 或 O(logN + M)。

## 关键陷阱

- **span 计算排名是 O(logN)**：虽然比遍历整表快，但 `ZRANK` 仍需从高层走一遍，不是 O(1)。
- **同分按字典序**：score 相同则按 member 的字典序排列，不要依赖插入顺序。
- **score 是 double**：超过 2^53 的整数无法精确表示，大时间戳要注意。
- **内存开销**：skiplist 节点含多层指针与 span，大 ZSet 内存占用显著，控制成员数量。
- **版本意识**：ziplist 时代的小 ZSet 结论不适用于 Redis 7/8。

## 观察点与练习

1. 写少量成员用 `OBJECT ENCODING` 看是 listpack，批量加到 128 个以上观察变为 skiplist。
2. 用 `ZRANGE key 0 -1 WITHSCORES` 观察有序排列；给相同 score 的成员，观察字典序排列。
3. 对比 `ZSCORE`（Dict，O(1)）与 `ZRANK`（Skiplist，O(logN)）在大 ZSet 上的耗时差异。
4. 用 `ZRANGEBYSCORE key 80 (100` 验证左闭右开区间，理解范围查询落在跳表上。

## 配套代码

Skiplist 是 Redis 内部实现，Java 侧无直接对应类。可对照 `infra-redis` 的：

- `DataTypeService.addRank` / `topRank`：ZSet 写入与 TopN 查询入口，服务端大榜由 skiplist + dict 支撑。
- `model/MemberScore`、`model/RankItem`：成员-分数与排名结果的 Java 载体。

下一步：[RedisObject](redisobject.md)；回到总览见 [03 底层数据结构](index.md)。

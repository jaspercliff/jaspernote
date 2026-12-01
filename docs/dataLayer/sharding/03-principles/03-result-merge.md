# 结果归并

> 示例取自 java-lab `dataAccess/sharding/horizontal-table`。源码：`src/main/resources/sharding.yml`（`!SHARDING` 四节点规则、`sql-show: true`）、`src/main/java/com/jasper/dao/OrderDao.java`（`selectAll()` 的 `ORDER BY id`）、`src/test/java/com/jasper/OrderDaoTest.java`、`src/test/java/com/jasper/PrincipleTest.java`。类名对照 ShardingSphere-JDBC 5.5.3 的公开核心类，只写真实类名与职责，不臆造方法签名。版本：Spring Boot 3.5.16 + Java 21 + MySQL 8.4。
>
> 归并在五步链路的最后一步：解析 → 路由 → 改写 → 执行 → [归并](01-execution-flow.md)。路由决定「访问哪些节点」，归并负责把多节点的**局部结果**还原成用户看到的**单一逻辑结果集**。规则原文见 [水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md)，路由细节见 [路由详解](02-routing.md)。

## 1. 为什么需要归并

一条逻辑 SQL 可能被路由成多条真实 SQL。`OrderDao.selectAll()` 的 SQL 不带分片键，全路由到 `t_order` 的 4 个数据节点：

```sql
-- 逻辑 SQL（OrderDao.selectAll）
SELECT id, user_id, order_no, amount, status FROM t_order ORDER BY id;

-- 改写后的 4 条真实 SQL，分别在两个库上执行
m1 ::: SELECT ... FROM t_order_1 ORDER BY id;
m1 ::: SELECT ... FROM t_order_2 ORDER BY id;
m2 ::: SELECT ... FROM t_order_1 ORDER BY id;
m2 ::: SELECT ... FROM t_order_2 ORDER BY id;
```

每个节点只返回自己库内按 `id` 排好序的那一部分。若直接把 4 份结果首尾相接，全局顺序就是错的：

| 节点 | 局部结果（升序） | 直接拼接的问题 |
|---|---|---|
| `m1.t_order_1` | `1, 4, 7, ...` | `4` 之后接 `2`，全局不再单调 |
| `m1.t_order_2` | `2, 5, 8, ...` | 同上 |
| `m2.t_order_1` | `3, 6, 9, ...` | 同上 |
| `m2.t_order_2` | `10, 11, 12, ...` | 数据分散在不同节点 |

```mermaid
flowchart LR
    L["应用：1 条逻辑 SQL<br/>SELECT ... ORDER BY id"] --> R["路由：无分片键<br/>全路由 4 节点"]
    R --> N1["m1.t_order_1<br/>局部有序"]
    R --> N2["m1.t_order_2<br/>局部有序"]
    R --> N3["m2.t_order_1<br/>局部有序"]
    R --> N4["m2.t_order_2<br/>局部有序"]
    N1 & N2 & N3 & N4 --> M["结果归并<br/>还原全局有序"]
    M --> O["应用拿到 1 个<br/>全局有序的结果集"]
```

:::tip 一句话概括
分片只保证「片内正确」，ShardingSphere 的归并负责「片间正确」。单节点查询同样走 `MergedResult`，只是没有跨节点组合的动作。
:::

## 2. 归并类型总览

归并类型由 SQL 形态决定，而不是写死一种算法。多类归并可叠加，典型顺序是排序 → 分页 → 聚合/分组：

| 归并类型 | 触发条件 | 核心动作 | 对应 `MergedResult` 子类 |
|---|---|---|---|
| 遍历归并 | 无 `ORDER BY` / `GROUP BY` / 聚合 / `DISTINCT` | 多个结果集按节点顺序直接拼接 | `IterationMergedResult` |
| 排序归并 | 带 `ORDER BY` | 各片局部有序，做 k 路归并，逐行比较 | `OrderByMergedResult` |
| 分页归并 | 带 `LIMIT offset, size` | 改写查询范围，归并后内存截取 | `PaginationMergedResult` |
| 聚合归并 | 带 `COUNT` / `SUM` / `AVG` / `MAX` / `MIN` | 按聚合语义二次计算 | `AggregationMergedResult` |
| 分组归并 | 带 `GROUP BY` | 按分组键把各片小计再次聚合 | `GroupByMergedResult` |
| 行表达式归并 | `SELECT` 投影含表达式或函数 | 在底层结果行上重新求值投影列 | `RowExpressionMergedResult` |

:::warning demo 只覆盖排序与遍历
`OrderDao` 的四个查询都没有 `LIMIT` / `GROUP BY` / 聚合函数，`selectAll()` 只有 `ORDER BY id`。表中其余类型是原理对照，不是 demo 实测，详见 [执行引擎](04-execution-engine.md)。
:::

## 3. 遍历归并

最简单的一类：SQL 没有 `ORDER BY`、`GROUP BY`、`DISTINCT` 和聚合函数时，分片之间没有先后关系，各结果集按顺序拼成一个迭代器即可。

| demo 查询 | 节点数 | 归并表现 |
|---|---|---|
| `selectByUserId(1001L)` | 2（单库两张表） | 两张表的行直接拼接，顺序不稳定 |
| `selectById(...)` | 2（两库各一张表） | 两库的行直接拼接 |

:::warning 遍历归并没有顺序承诺
「拼接顺序」取决于节点执行与返回顺序，不能当成业务排序。需要稳定顺序就必须写 `ORDER BY`，代价随即从遍历归并升级为排序归并。
:::

## 4. 排序归并

前提：每个分片都执行了同样的 `ORDER BY id`，所以**片内有序**；归并阶段做类似多路归并排序的动作。

```java
private static final String ORDER_BY_COLUMN = "id"; // 对应 demo 的 ORDER BY id，提取为常量

// 演示算法（非 demo 源码）：最小堆的堆顶是当前各分片的最小候选行
PriorityQueue<RowCursor> heap = new PriorityQueue<>(Comparator.comparing(
        cursor -> ((Number) cursor.current().get(ORDER_BY_COLUMN)).longValue()));
// 每弹出一行，从该行所属分片再取下一行入堆
```

```mermaid
flowchart LR
    A["m1.t_order_1<br/>1 4 7"] --> H["PriorityQueue 最小堆<br/>堆顶 = 当前最小行"]
    B["m1.t_order_2<br/>2 5 8"] --> H
    C["m2.t_order_1<br/>3 6 9"] --> H
    D["m2.t_order_2<br/>10 11 12"] --> H
    H --> O["1 2 3 4 5 6 ...<br/>逐条比较、弹出后同片补位"]
```

| 维度 | 说明 |
|---|---|
| 数据结构 | `PriorityQueue` 最小堆，最多同时持有 k 行（k = 节点数） |
| 逐条比较 | 每次取堆顶输出，再从该分片游标取下一行入堆 |
| 复杂度 | N 行、k 个节点时约 `O(N log k)`，节点越多归并成本越高 |
| 内存 | 流式归并只缓存每片一行；若被分页/分组包住，则可能暂存更多行 |

:::tip 排序列要出现在归并键里
若 `ORDER BY` 的列没有被 `SELECT` 出来，改写阶段会补列供归并比较，最后再剔除。这也是「改写」步骤存在的原因之一。
:::

## 5. 分页归并

分页不能简单下推到每个分片。逻辑 SQL `LIMIT offset, size` 的含义是**全局**跳过 `offset` 行，而全局顺序要等所有节点的数据到齐后才知道，因此改写与截取分两步走：

| 阶段 | SQL / 动作 | 说明 |
|---|---|---|
| 逻辑 SQL | `ORDER BY id LIMIT offset, size` | 用户意图：全局第 `offset+1` 页起 `size` 行 |
| 改写后真实 SQL | `ORDER BY id LIMIT 0, offset+size` | 每个分片返回「从第 0 行起、足够覆盖全局页」的数据 |
| 归并后 | 全局排序 + 内存跳过 `offset` + 取 `size` | 最终只返回用户要的 `size` 行 |

```java
private static final int PAGE_SIZE = 10;
private static final int PAGE_NO = 2;
private static final long OFFSET = (long) (PAGE_NO - 1) * PAGE_SIZE; // 原笔记示例 LIMIT 10, 10
private static final long REWRITE_LIMIT = OFFSET + PAGE_SIZE;        // 改写后 LIMIT 0, 20
```

深分页为何慢：`offset` 越大，每个分片都要扫描并返回 `offset + size` 行，再通过网络传回、在 JVM 内排序、归并后丢弃绝大多数行。例如 `offset = 1_000_000` 时，4 个节点合计传输约 400 万行才能拿到 20 行结果。

:::warning 分页在 demo 里是原理，不是实测
`OrderDao` 的所有查询都没有 `LIMIT`；与 [执行五步链路](01-execution-flow.md) 的口径一致，这里不声称 demo 验证过分页改写。优化手段见 [执行引擎](04-execution-engine.md)。
:::

## 6. 聚合归并

聚合函数必须对**各片局部结果**再算一次，不能把某一片的值直接返回：

| 聚合函数 | 归并动作 | 易错点 |
|---|---|---|
| `COUNT(*)` | 各片 count 求和 | 不能只取某一片的结果 |
| `SUM(amount)` | 各片 sum 求和 | 注意 `NULL` 与精度，类型用 `BigDecimal` |
| `AVG(amount)` | 用各片 `sum` 之和 ÷ 各片 `count` 之和 | **不能对各片平均值再取平均**，片内行数不同时会算错 |
| `MAX(amount)` | 取各片最大值中的最大者 | 与 `MIN` 相反方向的极值比较 |
| `MIN(amount)` | 取各片最小值中的最小者 | 同上 |

:::tip AVG 为什么必须带两个中间量
分片 A 有 1 行、均值 100，分片 B 有 99 行、均值 1。直接平均均值得到 50.5，真实全局均值是 `(100 + 99) / 100 = 1.99`。因此改写阶段会让每片同时返回 `sum` 与 `count`。
:::

## 7. GROUP BY 归并

`GROUP BY` 比普通聚合多一步：按分组键把各片的「小计」二次聚合。

```sql
SELECT user_id, COUNT(*) FROM t_order GROUP BY user_id;
```

| `user_id` | 片 1 的 count | 片 2 的 count | 归并后 |
|---|---|---|---|
| `100` | 3 | 7 | 10 |
| `200` | 5 | — | 5 |
| `300` | — | 2 | 2 |

实现方式：用 `HashMap<分组键, 聚合值>` 逐行累计，键不存在就put、存在就把当前值合并进去；`HAVING` 与排序在全局聚合完成后再判断。

:::warning GROUP BY 代价高
它同时触发「分组哈希 + 聚合二次计算 + 可能的排序与分页」，且每个节点都要先做一遍局部 GROUP BY。demo 没有 `GROUP BY` 用例，此处为原理说明。
:::

## 8. 与执行模式的关系

结果归并在内存里看到的是若干 `QueryResult`，这些结果集是**同时持有**还是**分批读入**，由执行引擎的连接/内存限制模式决定：

| 模式 | ResultSet 持有方式 | 数据库连接 | JVM 内存 | 适用 |
|---|---|---|---|---|
| 连接限制模式 | 一批读完后暂存到 JVM，释放连接再处理下一批 | 同时占用少 | 中间结果多，压力大 | 连接数紧张、节点多 |
| 内存限制模式 | 尽量保持各节点 ResultSet 流式读取，边读边归并 | 同时占用多 | 流式消费，压力小 | 结果集大、内存敏感 |

```mermaid
flowchart TB
    Q["路由得到 4 个节点"] --> C{"执行模式"}
    C -->|"连接限制"| L1["连接 1 → 读入内存 → 释放"]
    L1 --> L2["连接 2 ... 依次处理"]
    L2 --> M["归并时结果已在 JVM"]
    C -->|"内存限制"| S1["4 个 ResultSet 同时打开"]
    S1 --> S2["归并时流式逐行读取"]
```

:::warning demo 未显式配置执行模式
`sharding.yml` 没有声明连接限制/内存限制策略，使用默认行为。模式主要影响「结果怎么送到归并」，不改变归并类型本身，但会放大或缓解深分页的内存压力。
:::

## 9. 性能重点与导航

**排序归并 → 分页归并 → 聚合归并 → GROUP BY 归并是性能重点**：弄明白这四类，就能解释为什么分库分表后 `ORDER BY` / `LIMIT` / `GROUP BY` / `COUNT` 会产生额外开销——数据分散在 4 个节点，片内正确不等于全局正确，归并必须再算一遍。

demo 的缺口需要明确：`PrincipleTest.testOrderByMerge()` 是**空方法**，只有测试壳，没有任何查询或断言：

```java
@Test
void testOrderByMerge() {

}
```

`OrderDao.selectAll()` 的 `ORDER BY id` 能间接触发排序归并，但测试本身没有验证归并结果。要验证排序归并，应补一个带确定数据的用例，断言返回列表按 `id` 全局升序且总数等于各节点之和。

- 五步链路中的位置：[执行五步链路](01-execution-flow.md)。
- 4 节点规则与 `ORDER BY` 来源：[水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md)。
- 为什么 `selectAll()` 走 4 节点：[路由详解](02-routing.md)。
- 连接数、流式归并、深分页优化：[执行引擎](04-execution-engine.md)。
- 面试自检：[分库分表常见面试题](../04-interview/index.md)。

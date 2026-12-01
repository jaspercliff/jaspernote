# 执行引擎

> 示例取自 `java-lab` 的 `dataAccess/sharding/horizontal-table` 模块（`sharding.yml`、`dao/OrderDao.java`、`src/test/java/com/jasper/OrderDaoTest.java`、`PrincipleTest.java`）。版本：ShardingSphere-JDBC 5.5.3 + MySQL 8.4。
>
> 路由决定「访问哪些节点」，执行引擎决定「怎么连接这些节点、怎么把结果拿回来」。前者是 [路由详解](02-routing.md) 的话题，本篇聚焦后者：连接模式、连接数计算、流式归并，以及深分页为何慢。

## 1. 一条逻辑 SQL 的执行全貌

路由完成后，一条逻辑 SQL 可能对应 N 条真实 SQL。执行引擎的核心矛盾是：

- **连接数**：同时持有 N 个数据库连接有成本，连接池会被打满；
- **内存**：把 N 个 `ResultSet` 全部读进 JVM 再归并也有成本。

ShardingSphere 提供两种执行模式平衡这两者：

```mermaid
flowchart TB
    A["路由结果<br/>4 个数据节点"] --> B{执行模式}

    B -->|"内存限制模式<br/>MEMORY_STRICTLY"| C["每条真实 SQL 各占一个连接<br/>并行执行"]
    C --> D["ResultSet 流式读取<br/>归并时逐行拉取"]
    D --> E["JVM 内存占用低<br/>连接占用高"]

    B -->|"连接限制模式<br/>CONNECTION_STRICTLY"| F["复用少量连接<br/>分组顺序执行"]
    F --> G["结果先读入 JVM 内存<br/>再归并"]
    G --> H["连接占用低<br/>JVM 内存占用高"]
```

| 模式 | 连接策略 | 结果处理 | 适用场景 |
|---|---|---|---|
| 内存限制 `MEMORY_STRICTLY` | 一个节点一条连接，尽量并行 | `ResultSet` 保持打开，流式归并 | 连接充足、结果集大 |
| 连接限制 `CONNECTION_STRICTLY` | 按 `max-connections-size-per-query` 分组复用 | 提前读入内存，连接及时释放 | 连接紧张、结果集小 |

连接数上限由 `props.max-connections-size-per-query` 控制，默认 1——意味着默认走连接限制模式。java-lab 的 `sharding.yml` 只配了 `sql-show: true`，没有显式设置这个属性，所以 demo 用的是默认值。

:::warning 默认值的后果
`max-connections-size-per-query: 1` 时，4 个分片会被拆成 4 组串行执行，虽然连接压力小，但吞吐下降。生产按连接池容量与查询并发度调整，不要盲目调大——连接池被少数大查询占满比串行更致命。
:::

## 2. 连接数计算

设一次查询路由到 N 个数据节点，每个节点 M 个分片，连接数取决于模式：

| 场景 | 内存限制模式 | 连接限制模式 |
|---|---|---|
| 单库多表（如 `selectByUserId`） | M 条连接 | `min(M, maxConnectionsSizePerQuery)` |
| 多库多表（如 `selectAll`） | N × M 条连接 | 按上限分组，串行批次数 = `ceil(N×M / 上限)` |

用 `OrderDaoTest` 的三个测试对照：

```java
// 真实代码注释来自 OrderDaoTest.java
// selectByUserId：根据 userId 分库，带分片键只去一个库；表没有分片键，union all 两张表
// selectById：根据 id 分表，带分片键去两个库各一张表
// selectAll：不带任何分片键 → 4 个节点全路由
```

```mermaid
flowchart LR
    A["selectByUserId(1001)"] --> A1["1 个库 × 2 张表"]
    B["selectById(id)"] --> B1["2 个库 × 1 张表"]
    C["selectAll()"] --> C1["2 个库 × 2 张表<br/>= 4 节点"]
    A1 --> D{"内存限制模式连接数"}
    B1 --> D
    C1 --> D
    D --> E["A: 2 / B: 2 / C: 4"]
```

:::tip 为什么分片键这么重要
带 `user_id` 时只访问 1 个库，连接数直接减半；两个分片键都不带时 4 节点全查，连接数与归并成本都最大化。分片键选型不是「字段看起来唯一」就行，要看高频查询是否总带它——见 [核心概念](../01-fundamentals/02-core-concepts.md)。
:::

## 3. 流式归并 vs 内存归并

归并发生在 `MergedResult` 层，两种执行模式对应不同的结果来源：

| 维度 | 流式归并 | 内存归并 |
|---|---|---|
| 数据来源 | 逐行从 `ResultSet` 拉取 | 已经整批读入 `MemoryQueryResultData` |
| 连接持有 | 归并结束前一直持有 | 读入后即可释放 |
| 内存峰值 | 与结果集大小无关（堆大小固定） | 与总行数成正比 |
| 适用 | 大结果集、`LIMIT` 提前终止 | 小结果集、连接紧张 |

排序归并的实现是**最小堆 + 逐行比较**：每个分片的结果集内部已按 `ORDER BY` 排好，ShardingSphere 把每个结果集的「当前行」放进 `PriorityQueue`，弹出最小的一行输出，再从该结果集补下一行。这是 [结果归并](03-result-merge.md) 里排序归并的底层机制。

```mermaid
sequenceDiagram
    participant App as 应用
    participant Eng as 执行引擎
    participant R1 as t_order_1 ResultSet
    participant R2 as t_order_2 ResultSet
    participant Merge as 归并引擎（最小堆）

    App->>Eng: selectAll()（ORDER BY id）
    Eng->>R1: 建立连接，执行真实 SQL
    Eng->>R2: 建立连接，执行真实 SQL
    loop 逐行归并
        R1-->>Merge: 当前行 id=1
        R2-->>Merge: 当前行 id=2
        Merge->>Merge: 堆比较，输出 id=1
        R1-->>Merge: 补下一行 id=3
    end
    Merge-->>App: 全局有序结果
```

## 4. 深分页为什么慢

`LIMIT offset, size` 在分片场景下无法简单地给每个分片下发同样的 `LIMIT`：全局第 100000 条在每个分片的位置都不同。ShardingSphere 的做法是**改写为 `LIMIT 0, offset + size`，取回后在内存里跳过前 offset 条**。

```sql
-- 逻辑 SQL
SELECT * FROM t_order ORDER BY id LIMIT 100000, 20;

-- 每个分片被改写成（示意）
SELECT * FROM t_order_1 ORDER BY id LIMIT 0, 100020;
SELECT * FROM t_order_2 ORDER BY id LIMIT 0, 100020;
-- 4 个分片共拉取 400080 行，归并排序后丢弃前 100000 行
```

代价有三层：

1. 每个分片扫描并传输 `offset + size` 行；
2. 归并引擎对所有行做堆比较；
3. offset 行在应用层被丢弃，白做了传输与排序。

:::warning demo 未覆盖
java-lab 的 `sharding.yml` 没有分页测试，`PrincipleTest.testOrderByMerge()` 是空方法。上面是 ShardingSphere 的通用行为，不是 demo 实测结果。生产要压测确认，不要照搬结论。
:::

| 优化手段 | 做法 | 限制 |
|---|---|---|
| 游标分页 | `WHERE id > lastMaxId ORDER BY id LIMIT n` | 只能按单调键顺序翻页，不能跳页 |
| 二次查询 | 先查各分片的主键与排序值，归并后再回表 | 多一次往返，需业务改造 |
| 冗余排序字段 | 按分片键排序，让查询落在单分片 | 排序规则受业务约束 |
| 搜索引擎 | ES / ClickHouse 承担检索，DB 只存明细 | 引入数据同步与一致性成本 |

## 5. 执行引擎排错清单

| 现象 | 排查方向 |
|---|---|
| 连接池很快打满 | 检查 `max-connections-size-per-query` 是否被调大；是否有不带分片键的全路由查询 |
| 大查询 OOM | 默认连接限制模式把结果全读入内存；考虑改内存限制模式或加分页 |
| `ORDER BY` 结果不对 | 确认 ORDER BY 列是否在 SELECT 列表（不在时归并无法比较） |
| 深分页超时 | 检查改写后的真实 SQL 是否拉回大量行；改用游标分页 |
| 查询耗时与分片数成正比 | 典型串行执行，确认是否走了连接限制模式 |
| `sql-show: true` 看不到真实 SQL | 确认日志级别包含 INFO，且 ShardingSphere 的日志实现未被覆盖 |

## 6. 小结

- 执行引擎在「连接数」与「JVM 内存」之间取舍，默认偏向省连接。
- 分片键决定访问节点数，也直接决定连接数与归并成本。
- 排序归并靠最小堆逐行比较，分页归并靠扩大 `LIMIT` 再内存截断——这是深分页慢的根因。
- 五步链路的完整视角见 [执行五步链路](01-execution-flow.md)，高频考点见 [面试题总结](../04-interview/index.md)。

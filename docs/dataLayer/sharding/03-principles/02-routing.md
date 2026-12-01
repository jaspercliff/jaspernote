# 路由详解

> 示例取自 java-lab `dataAccess/sharding/horizontal-table`。源码：`src/main/resources/sharding.yml`（`!SHARDING` 的库/表策略与 INLINE 算法）、`src/main/java/com/jasper/dao/OrderDao.java`、`src/test/java/com/jasper/OrderDaoTest.java`。版本：ShardingSphere-JDBC 5.5.3 + Spring Boot 3.5.16 + Java 21 + MySQL 8.4。
>
> 路由决定「一条逻辑 SQL 访问哪些数据节点」，是分库分表里最该先弄懂的一步。本篇用 `OrderDaoTest` 的三个测试注释对应四种路由结果，并讲清 `standard` / `complex` 策略、算法类型、HintManager 与绑定表。执行链路见 [执行五步链路](01-execution-flow.md)。

## 1. 四种路由结果

`t_order` 的库策略用 `user_id`、表策略用 `id`，两者独立计算，节点数是「库数 × 表数」：

| 条件 | 带哪个分片键 | 命中节点 | 结果 |
|---|---|---|---|
| `WHERE user_id = ? AND id = ?` | 全部分片键 | `m1.t_order_1` 之一 | 单库单表（1 个节点）|
| `WHERE user_id = ?` | 只带分库键 | `m2.t_order_1` + `m2.t_order_2` | 单库多表（表广播）|
| `WHERE id = ?` | 只带分表键 | `m1.t_order_2` + `m2.t_order_2` | 多库单表（库广播）|
| 无分片条件 | 都不带 | `m1/m2` × `t_order_1/t_order_2` | 全路由（4 个节点）|

:::warning 「带全部分片键 → 单库单表」在 demo 里没有测试
`OrderDaoTest` 只有三个查询：`selectByUserId`、`selectById`、`selectAll`，分别覆盖后三种结果。同时带 `user_id` 和 `id` 的查询没有用例，这是工程的缺口——它恰恰是最理想的路由形态，建议补一个测试对照 `sql-show`。
:::

```mermaid
flowchart TD
    Q["逻辑 SQL：FROM t_order"] --> C1{"WHERE 带 user_id = ?"}
    C1 -->|是| R1["库策略算出 m1 或 m2"]
    C1 -->|否| R2["库广播：m1 + m2"]
    R1 --> C2{"WHERE 带 id = ?"}
    R2 --> C2
    C2 -->|是| R3["表策略算出 t_order_1 或 t_order_2"]
    C2 -->|否| R4["表广播：t_order_1 + t_order_2"]
    R3 --> X["单库单表 / 多库单表"]
    R4 --> Y["单库多表 / 全路由"]
```

## 2. `OrderDaoTest` 三个测试注释逐条对应

源码注释原文（含口语化表达）与真实路由：

| 测试 | 源码注释 | 分片键 | 实际路由 |
|---|---|---|---|
| `selectByUserId(1001L)` | 「根据userId 分库 带分片键 只去一个库 表没有分片键 union all 俩张表」 | 分库键 `user_id` | `1001 % 2 + 1 = 2` → `m2`，库内两张表 |
| `selectById(1309108431176597505L)` | 「根据Id 分表 带分片键 去俩个库 一张表」 | 分表键 `id` | 该 ID 为奇数 → `t_order_2`，两个库各查一次 |
| `selectAll()` | 源码**无注释** | 无 | 4 个节点全查，再按 `ORDER BY id` 归并 |

硬编码雪花 ID 应提取为常量并注明来源（原代码直接把字面量写在实参里）：

```java
private static final long SAMPLE_ORDER_ID = 1309108431176597505L; // 原代码内联此值
List<Map<String, Object>> rows = orderDao.selectById(SAMPLE_ORDER_ID);
```

:::warning 常量化不等于修复
改成常量只是可读性改善。真正的问题是这个 ID 必须来自一次真实插入的返回值——写死后换环境、清库、重跑测试都会失效。雪花 ID 内含时间戳与机器位，不能手工猜测。
:::

:::tip 用 `sql-show` 看节点数
`props.sql-show: true` 会把每条真实 SQL 连同数据源名打印出来。跑这三个测试时，节点数只可能是 1、2、4，不会是 3——因为库策略和表策略是乘法关系。
:::

## 3. 标准分片 vs 复杂分片

`sharding.yml` 里 `databaseStrategy` / `tableStrategy` 都写成 `standard`：

| 维度 | `standard`（本 demo 使用） | `complex`（demo 未使用） |
|---|---|---|
| 分片键数量 | 单列：`shardingColumn: user_id` | 多列：`shardingColumns: user_id, order_no` |
| 支持的 SQL 条件 | `=`、`IN` 等值比较 | 多列组合条件，`IN` / 范围更灵活 |
| 算法入参 | 单个分片值 | 多个分片值（按列顺序） |
| 代价 | 配置简单、路由快 | 算法实现复杂，需自行保证值域覆盖 |
| 适用 | 高频单点查询，如按用户/主键查 | 单列无法均衡、需要组合键定位的场景 |

:::warning 换成 `complex` 必须同步改算法
`complex` 结果与 `actualDataNodes` 的对应关系由算法自己保证；demo 的两个 INLINE 表达式只接受单值，直接改成 `complex` 会在路由期报错。
:::

## 4. 算法与策略类型对照

下表把常见名称放在一起对照（前两类与 HINT 是**算法类型**，`STANDARD` / `COMPLEX` 是**分片策略类型**；这里并列便于选型）：

| 名称 | 层级 | 路由能力 | 本 demo |
|---|---|---|---|
| `INLINE` | 算法 | Groovy 单行表达式，如 `m$->{(user_id % 2) + 1}` | **已用**：`database-inline`、`table-inline` |
| `CLASS_BASED` | 算法 | 自定义 Java 类实现分片逻辑，能力最强 | 未用 |
| `STANDARD` | 策略 | 单列等值路由，配一个分片键 + 一个算法 | **已用**：库、表两处均为此类型 |
| `COMPLEX` | 策略 | 多列组合路由，配多个分片键 | 未用 |
| `HINT` | 算法/策略 | 不依赖 SQL 条件，由 `HintManager` 外部指定 | 未用 |

本 demo 只使用了 `INLINE` 算法：两个表达式分别产生 `m1`/`m2` 与 `t_order_1`/`t_order_2`。要按时间范围、哈希取模以外规则分片时，才需要 `CLASS_BASED`。

## 5. `HintManager` 强制路由（demo 未使用）

`HintManager` 用线程本地变量携带分片值，路由时**优先于 SQL 中的条件**，用完必须关闭清理：

```java
private static final long HINT_USER_ID = 1001L;
try (HintManager hintManager = HintManager.getInstance()) {
    hintManager.setDatabaseShardingValue(HINT_USER_ID);
    // 此作用域内的 SQL 按提示路由到 m2，忽略 SQL 里的 user_id 条件
}
```

| 适用场景 | 说明 |
|---|---|
| SQL 里带不上分片键 | 工具脚本、异构查询条件下仍要落到指定分片 |
| 数据修复与迁移 | 按已知分片值定向读写，不走全路由 |
| 强制读主库 | 读写分离下写后立即读，又不想扩大事务范围 |

:::warning 只作索引
demo 没有使用 `HintManager`，此处只讲概念与适用场景，不声称工程验证过。另外一个真实风险：线程复用时忘记 `close()` 会让提示泄漏到后续请求，导致错误路由；务必用 `try-with-resources` 包裹。读写分离场景下还可用它覆盖读库选择，见 [读写分离](../02-shardingsphere-jdbc/04-readwrite-splitting.md)。
:::

## 6. 绑定表：消除多表 JOIN 的笛卡尔积

假设 `t_order` 与 `t_order_item` 都按 `user_id` 分成 2 库 × 2 表。未绑定时，两张表各自路由，JOIN 会做 4 × 4 = 16 种组合，其中大量是「订单在 `m1.t_order_1`、明细在 `m2.t_order_item_2`」这类**不可能命中**的跨片组合；绑定后 ShardingSphere 按相同分片键把同一节点的 tables 配对，只执行 4 次有效 JOIN：

```mermaid
flowchart LR
    subgraph 未绑定
        A1["t_order 4 节点"] --> X["16 种组合<br/>含跨片笛卡尔积"]
        A2["t_order_item 4 节点"] --> X
    end
    subgraph 已绑定 bindingTables
        B1["t_order 4 节点"] --> Y["按同键配对<br/>4 次有效 JOIN"]
        B2["t_order_item 4 节点"] --> Y
    end
```

| 维度 | 未绑定 | 绑定后 |
|---|---|---|
| JOIN 组合数 | 各表节点数相乘 | 只在同一分片内配对 |
| 结果正确性 | 可能出现跨片拼出的伪结果 | 只返回真实属于同一片的数据 |
| 配置 | 不声明 | `bindingTables: t_order,t_order_item` |

:::warning demo 没有配置 binding-tables
`sharding.yml` 的 `!SHARDING` 块只有 `tables` / `shardingAlgorithms` / `keyGenerators`，**没有** `bindingTables`，工程里也没有 `t_order_item` 表或相关 JOIN 用例。因此本节是原理对照，不是实测结论；要验证绑定表必须补表、补规则、补测试。广播表 JOIN 的实测见 [垂直分库与广播表](../02-shardingsphere-jdbc/03-vertical-and-broadcast.md)。
:::

## 7. 路由到 0 节点会怎样

分片算法算出的后缀若不在 `actualDataNodes` 声明范围内，该「数据节点」就没有对应的物理表：

| 场景 | 表现 | demo 是否可能 |
|---|---|---|
| 查询命中不存在的节点 | 该分支没有物理表可查，结果可能为空或抛异常，取决于 SQL 类型与版本 | 否 |
| 写入命中不存在的节点 | 找不到目标表，写入失败 | 否 |

demo 的表达式 `m$->{(user_id % 2) + 1}` 与 `t_order_$->{(id % 2) + 1}` 值域只有 `1`、`2`，正好覆盖 `m1`/`m2` 与 `t_order_1`/`t_order_2`，所以规避了这个问题。

:::warning 改分片数是整链路改动
从 2 改 3 时，表达式、`actualDataNodes`、物理表、DDL、迁移脚本必须同时改，漏一处就会出现「算出的节点不存在」。DDL 由 Docker entrypoint 执行、无 Flyway 管理，这是本工程最易踩的坑之一。
:::

## 8. 导航

- 规则原文与节点展开：[水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md)。
- 路由在五步链路中的位置：[执行五步链路](01-execution-flow.md)。
- 多节点结果如何合并：[结果归并](03-result-merge.md)。
- 路由结果进入执行引擎：[执行引擎](04-execution-engine.md)。

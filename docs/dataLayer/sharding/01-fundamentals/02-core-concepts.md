# 核心概念

> 术语全部对照 java-lab `dataAccess/sharding/horizontal-table` 的真实配置与代码。源码：`src/main/resources/sharding.yml`（规则集中在此）、`src/main/java/com/jasper/dao/*.java`、`src/test/java/com/jasper/OrderDaoTest.java`、`container/mysql8.4/init/sharind.sql`（DDL）。版本：ShardingSphere-JDBC 5.5.3 + Spring Boot 3.5.16 + Java 21 + MySQL 8.4。
>
> 先建立术语表，再读 `sharding.yml`；否则 `actualDataNodes` / `databaseStrategy` / `shardingAlgorithmName` 很难读懂。拆分动机见 [为什么分库分表](01-why-sharding.md)，规则逐项解读见 [水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md)。

## 1. 术语表

| 术语 | 含义 | 本 demo 中的实例 |
|---|---|---|
| 逻辑表 | 应用 SQL 里写的表名，不含分片后缀 | `SELECT ... FROM t_order` |
| 真实表 | 物理库中实际存在的表 | `t_order_1`、`t_order_2` |
| 数据节点 | 数据源 + 真实表的最小访问单元 | `m1.t_order_1`、`m2.t_order_2` 等四个 |
| 分片键 | 用来计算路由目标的列 | 分库键 `user_id`，分表键 `id` |
| 分片算法 | 由分片键值算出目标下标的算法 | `database-inline`、`table-inline`，类型均为 `INLINE` |
| 分片策略 | 分片键 + 分片算法的组合，挂在库级或表级 | `databaseStrategy` / `tableStrategy`，类型 `standard` |
| 分布式主键 | 跨分片不重复的主键生成器 | `keyGenerators.snowflake`，类型 `SNOWFLAKE` |
| 广播表 | 每个数据节点都有一份全量副本的小表，写操作广播到所有节点 | `t_dict`，由 `!BROADCAST` 声明 |
| 绑定表 | 分片规则一致的一组表，JOIN 时按相同分片键路由避免跨片笛卡尔积 | demo **未配置** `bindingTables`，仅作概念对照 |
| 单表 | 不参与分片、只落在一个节点的表 | `t_user` → `m3.t_user`；`sys_user` → `rw_ds.sys_user` |

:::tip 一句话串起来
应用写**逻辑表**，ShardingSphere 按**分片键**调用**分片算法**算出**数据节点**，把逻辑 SQL 改写成针对**真实表**的 SQL，多节点结果再归并。主键由**分布式主键**生成器补齐。
:::

## 2. `t_order` 四节点映射

`sharding.yml` 中的声明：

```yaml
t_order:
  actualDataNodes: m$->{1..2}.t_order_$->{1..2}
  databaseStrategy:
    standard:
      shardingColumn: user_id
      shardingAlgorithmName: database-inline
  tableStrategy:
    standard:
      shardingColumn: id
      shardingAlgorithmName: table-inline
  keyGenerateStrategy:
    column: id
    keyGeneratorName: snowflake
```

`m$->{1..2}` 展开为 `m1`、`m2`，`t_order_$->{1..2}` 展开为 `t_order_1`、`t_order_2`，笛卡尔积得到 4 个数据节点：

```mermaid
flowchart TB
    L["逻辑表 t_order<br/>应用只见一张表"] --> DB["库策略<br/>user_id % 2 + 1"]
    L --> TB["表策略<br/>id % 2 + 1"]
    DB --> M1["m1.sharding-order-1"]
    DB --> M2["m2.sharding-order-2"]
    TB --> T1["t_order_1"]
    TB --> T2["t_order_2"]
    M1 --> N1["m1.t_order_1"]
    M1 --> N2["m1.t_order_2"]
    M2 --> N3["m2.t_order_1"]
    M2 --> N4["m2.t_order_2"]
```

四张物理表在 `sharind.sql` 中真实存在：`sharding-order-1` 与 `sharding-order-2` 两个库里各有 `t_order_1`、`t_order_2`，表结构完全一致（列、唯一键、索引都相同）。

:::warning `actualDataNodes` 必须和物理表一一对应
规则里写 `t_order_3` 但数据库里没建表，路由到该节点时才会报错；反过来，物理表存在但 `actualDataNodes` 没声明，则该表不会被路由到。DDL 由 Docker entrypoint 执行、无 Flyway 管理，改分片数时最容易漏改这一处。
:::

## 3. 广播表与绑定表

两者都在解决「JOIN 不要跨片」，但手段完全不同：

| 维度 | 广播表 | 绑定表 |
|---|---|---|
| 数据分布 | 每个节点一份**全量相同**数据 | 按同一规则**分片**，各节点只有自己那份 |
| 配置方式 | `!BROADCAST tables: [t_dict]`（demo 已配置） | `bindingTables: t_order,t_order_item`（demo 未配置） |
| 写操作 | 广播到所有节点执行，保证副本一致 | 按分片键只写一个节点 |
| 适用数据 | 字典、配置、区域码等小且少变的数据 | 主从业务表，如订单与订单明细 |
| JOIN 行为 | 任意表都能与本节点上的字典表 JOIN | 相同分片键的两表只在同一节点内 JOIN，避免笛卡尔积 |

本 demo 的广播表 JOIN 出现在 `UserDao.getWithStatus()`：`t_user` 在 `m3`，`t_dict` 也在 `m3` 有一份全量副本，所以 `LEFT JOIN t_dict` 能在单库完成。示例中的字典类型字面量按规范提取为常量（原代码内联写 `'user_status'`）：

```java
private static final String DICT_TYPE_USER_STATUS = "user_status";

// 原代码：ON d.dict_type = 'user_status' AND d.dict_code = u.status
String sql = """
        SELECT u.id, d.dict_name AS status_name
        FROM t_user u
        LEFT JOIN t_dict d
            ON d.dict_type = ? AND d.dict_code = u.status
        WHERE u.id = ?
        """;
```

:::tip 广播表不是免费午餐
每次写字典都要在全部节点执行，节点数越多写放大越明显。它适合「读多写极少」的小表；频繁更新的表应该按业务分片或用绑定表，而不是广播。
:::

## 4. 分片键选择原则

| 原则 | 判断标准 | 违反后的后果 |
|---|---|---|
| 高频查询条件 | `WHERE` 中最常出现的等值条件 | 查询带不上分片键，广播到所有节点 |
| 数据均匀分布 | 取模后各分片数据量接近 | 热点分片先到瓶颈，其余节点闲置 |
| 避免跨片查询 | 主要查询能落在单库或单节点 | 分页、排序、聚合都要归并，代价高 |
| 不可更新 | 业务上永不修改该列 | 改值意味着行要跨节点迁移 |

本 demo 的两个分片键各有分工：

| 分片键 | 粒度 | 取值示例 | 对应查询 |
|---|---|---|---|
| `user_id` | 分库 | `1001`（`insertOrder()` 用 `1000 + i`） | `selectByUserId(1001L)` → 只进 1 个库 |
| `id` | 分表 | 雪花生成的 LONG | `selectById(...)` → 2 个库各查 1 张表 |

:::warning 分片键一旦定下就很难改
改分片键等于全量数据重分布。设计阶段就要把未来 2–3 年的主要查询模式列出来确认，而不是只看当前某个接口。
:::

## 5. 为什么 `t_user` 不分片

`sharding.yml` 把它声明为 `actualDataNodes: m3.t_user`——单节点、无 `shardingColumn`、无分片算法。原因有三：

| 理由 | 说明 |
|---|---|
| 属于垂直分库 | 用户库 `sharding-user` 与订单库 `sharding-order-*` 已按业务隔离，本身就解决了这部分瓶颈 |
| 数据量与写入量不同量级 | 用户表增长远慢于订单表，分片带来的路由与归并成本不划算 |
| 保持数据库原生能力 | `sharind.sql` 中 `t_user.id BIGINT AUTO_INCREMENT`，单节点可直接用自增主键，无需雪花 ID |

对照 `t_order`：它在 `sharind.sql` 里是 `id BIGINT NOT NULL`（**没有** `AUTO_INCREMENT`），因为四节点上自增会重复，必须由 `SNOWFLAKE` 生成。

:::tip 单表也要写进 `tables`
`SHARDING` 规则里显式声明 `t_user`，是为了让 ShardingSphere 知道这张表归哪个数据源；不写也能靠单数据源默认路由，但显式声明能让配置意图清晰，且便于将来平滑加分片。
:::

## 6. 导航

- 拆分方式与代价：[为什么分库分表](01-why-sharding.md)。
- 规则原文与路由实测：[水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md)。
- 广播表 JOIN 的落地细节：[垂直分库与广播表](../02-shardingsphere-jdbc/03-vertical-and-broadcast.md)。
- 带不带分片键的四种路由：[路由详解](../03-principles/02-routing.md)。

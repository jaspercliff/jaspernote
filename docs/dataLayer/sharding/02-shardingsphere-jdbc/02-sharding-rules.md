# 水平分库分表规则

> 示例取自 java-lab `dataAccess/sharding/horizontal-table`。源码：`src/main/resources/sharding.yml`（`!SHARDING` 规则块）、`src/main/java/com/jasper/dao/OrderDao.java`、`src/test/java/com/jasper/OrderDaoTest.java`、`container/mysql8.4/init/sharind.sql`（DDL）。版本：ShardingSphere-JDBC 5.5.3 + Spring Boot 3.5.16 + Java 21 + MySQL 8.4。
>
> 本篇逐项拆解 `t_order` 的四节点规则，并用 `OrderDaoTest` 的三个查询说明「带哪个分片键决定访问几个节点」。前置术语见 [核心概念](../01-fundamentals/02-core-concepts.md)，依赖与启动见 [快速开始](01-quick-start.md)。

## 1. `t_order` 规则原文

`sharding.yml` 中 `!SHARDING` 规则节选（原文照抄）：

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

    shardingAlgorithms:

      database-inline:
        type: INLINE
        props:
          algorithm-expression: m$->{(user_id % 2) + 1}

      table-inline:
        type: INLINE
        props:
          algorithm-expression: t_order_$->{(id % 2) + 1}

    keyGenerators:
      snowflake:
        type: SNOWFLAKE
```

逐项解读：

| 配置项 | 值 | 作用 |
|---|---|---|
| `actualDataNodes` | `m$->{1..2}.t_order_$->{1..2}` | 声明 2 库 × 2 表 = 4 个数据节点 |
| `databaseStrategy.standard.shardingColumn` | `user_id` | 分库键，决定进 `m1` 还是 `m2` |
| `databaseStrategy.standard.shardingAlgorithmName` | `database-inline` | 引用库级算法 |
| `tableStrategy.standard.shardingColumn` | `id` | 分表键，决定进 `t_order_1` 还是 `t_order_2` |
| `tableStrategy.standard.shardingAlgorithmName` | `table-inline` | 引用表级算法 |
| `keyGenerateStrategy` | `column: id` / `keyGeneratorName: snowflake` | INSERT 时自动补全局主键 |
| `database-inline.algorithm-expression` | `m$->{(user_id % 2) + 1}` | 取模加 1，映射到 `m1` / `m2` |
| `table-inline.algorithm-expression` | `t_order_$->{(id % 2) + 1}` | 取模加 1，映射到 `t_order_1` / `t_order_2` |
| `keyGenerators.snowflake.type` | `SNOWFLAKE` | 内置雪花算法生成器 |

:::tip `standard` 的含义
`standard` 策略适用于 `=`、`IN` 这类单列等值路由。SQL 带 `user_id = ?` 或 `id = ?` 时能直接算出节点；没有对应条件就只能广播。复杂多列条件要换 `complex`，强制指定路由要换 `hint`，见 [路由详解](../03-principles/02-routing.md)。
:::

## 2. 为什么分库键和分表键不同

| 维度 | 分库键 `user_id` | 分表键 `id` |
|---|---|---|
| 路由粒度 | 数据源 `m1` / `m2` | 库内真实表 `t_order_1` / `t_order_2` |
| 业务语义 | 用户维度，天然是主要查询入口 | 主键维度，写入时由雪花生成 |
| 查询例子 | `selectByUserId(1001L)` → 1 个库 | `selectById(...)` → 2 个库各 1 张表 |
| 选择理由 | 同一用户订单落在同库，便于用户维度聚合 | 主键取值分散，四节点数据更均匀 |

两个键各自独立：库策略只看 `user_id`，表策略只看 `id`。这样「按用户查」能收敛到单库，「按订单号/主键查」能收敛到单表（但仍需跨库）。若两者都用 `user_id`，则 `id` 查询将完全无法利用表策略。

:::warning 分库键必须出现在高频查询里
`selectByUserId` 是唯一能同时利用「单库路由 + 表广播」的查询。如果业务绝大多数查询都不带 `user_id`，这个分库键就选错了——每次都要访问两个库，分库只增加了成本。
:::

## 3. `$->{...}` 与 `${...}` 的区别

INLINE 算法用 Groovy 表达式计算节点后缀，但配置文件里必须写成 `$->{...}`：

| 写法 | 含义 | 在本项目里 |
|---|---|---|
| `m$->{(user_id % 2) + 1}` | ShardingSphere 认可的 inline 表达式 | 正确，配置原文 |
| `m${(user_id % 2) + 1}` | Groovy / Spring 视角的属性占位符语法 | 会被 Spring Boot 当作 `${...}` 占位符解析，取不到属性就报错或得到字面量 |

原因：ShardingSphere 通过 Spring Boot 风格的配置加载器读取 YAML，`${...}` 会被占位符解析器拦截；在 `$` 和 `{` 之间插入 `->` 后，解析器不再把它当占位符，ShardingSphere 再把 `$->{...}` 还原成 Groovy 表达式求值。

:::warning 改算法表达式时的两个坑
1. 表达式里只能引用分片键列名（如 `user_id` / `id`），写不存在的列会在路由时抛异常。
2. `% 2 + 1` 产生 1/2，与 `m1`/`m2` 和 `t_order_1`/`t_order_2` 的命名严格对应；分片数改变时表达式、`actualDataNodes`、物理表、DDL 必须同步修改。
:::

## 4. 插入：10 条记录与雪花主键

`OrderDao.insertOrder()` 的真实行为：INSERT 列里**没有 `id`**，由 `keyGenerateStrategy` 用雪花算法生成后回填。源码注释写明「id 由 ShardingSphere snowflake 生成，勿手写固定主键」。示例把散落的字面量提取为常量（原代码直接写 `1000 + i`、`"ORDER_" + UUID.randomUUID()`、`new BigDecimal("99.99")`、`0`）：

```java
private static final String ORDER_NO_PREFIX = "ORDER_";
private static final String INITIAL_AMOUNT = "99.99";
private static final long USER_ID_BASE = 1000L;
private static final int INITIAL_STATUS = 0;
private static final int INSERT_BATCH_SIZE = 10;

for (long i = 1; i <= INSERT_BATCH_SIZE; i++) {
    jdbcTemplate.update(sql,
            USER_ID_BASE + i,                       // 1001 ~ 1010
            ORDER_NO_PREFIX + UUID.randomUUID(),
            new BigDecimal(INITIAL_AMOUNT),
            INITIAL_STATUS);
}
```

路由结果：`user_id` 为 1001–1010，奇数落 `m2`、偶数落 `m1`；雪花 ID 的奇偶随机，因此每个库内两张表都会被写入。10 条数据分散到 4 个节点，正好验证 `actualDataNodes`。

DDL 侧的对应（`sharind.sql`）：

```sql
CREATE TABLE t_order_1 (
    id BIGINT NOT NULL COMMENT '订单ID',
    user_id BIGINT NOT NULL COMMENT '用户ID',
    order_no VARCHAR(64) NOT NULL,
    amount DECIMAL(10, 2) NOT NULL,
    status TINYINT NOT NULL DEFAULT 0,
    PRIMARY KEY (id),
    UNIQUE KEY uk_order_no (order_no),
    KEY idx_user_id (user_id),
    KEY idx_create_time (create_time)
) ENGINE = InnoDB;
```

:::warning `id BIGINT NOT NULL` 没有 `AUTO_INCREMENT` 是刻意的
四个分片各自自增会产生重复主键。对照 `t_user.id BIGINT AUTO_INCREMENT`：它是 `m3` 单节点，没有全局冲突问题。给 `t_order` 加自增会破坏跨分片的唯一性。
:::

## 5. 三个查询的真实注释与路由

`OrderDaoTest` 中三个测试的注释原文：

| 测试 | 源码注释 | 带哪个分片键 | 实际路由 |
|---|---|---|---|
| `selectByUserId(1001L)` | 「根据userId 分库 带分片键 只去一个库 表没有分片键 union all 俩张表」 | 分库键 `user_id` | 1 个库（1001 为奇数 → `m2`），该库 2 张表 UNION ALL |
| `selectById(1309108431176597505L)` | 「根据Id 分表 带分片键 去俩个库 一张表」 | 分表键 `id` | `m1` / `m2` 各查 1 张表（该 ID 为奇数 → `t_order_2`） |
| `selectAll()` | 源码**无注释** | 无分片键 | 4 个节点全查，再按 `ORDER BY id` 归并 |

:::warning 硬编码雪花 ID 的坑
`selectById` 直接写 `1309108431176597505L`。改写为 `private static final long SAMPLE_ORDER_ID = ...;` 只是可读性好一点，根本问题是这个 ID 必须来自某次真实插入的返回值。写死固定 ID 会依赖特定数据存在，换环境、清库、重跑后测试就失效；雪花 ID 也不应手工猜测，因为它内含时间戳与机器位。
:::

路由决策过程：

```mermaid
flowchart TB
    Q["逻辑 SQL → t_order"] --> C1{"WHERE 带 user_id = ?"}
    C1 -->|是| R1["库策略算出 m1 或 m2"]
    C1 -->|否| R2["广播到 m1 + m2"]
    R1 --> C2{"WHERE 带 id = ?"}
    R2 --> C2
    C2 -->|是| R3["表策略算出 t_order_1 或 t_order_2"]
    C2 -->|否| R4["两张表 UNION ALL"]
    R3 --> X["执行真实 SQL → 结果归并"]
    R4 --> X
```

:::tip 用 `sql-show` 验证
`props.sql-show: true` 会把逻辑 SQL 与真实 SQL 都打到控制台。跑这三个测试时对照上图：节点数只会是 1、2、4 三种，不会出现 3——因为库策略和表策略是乘法关系。
:::

## 6. 导航

- 配置与依赖：[快速开始](01-quick-start.md)。
- 单节点与广播表：[垂直分库与广播表](03-vertical-and-broadcast.md)。
- 带分片键与否的四种路由：[路由详解](../03-principles/02-routing.md)。
- 多节点结果如何合并：[结果归并](../03-principles/03-result-merge.md)。
- 术语回顾：[核心概念](../01-fundamentals/02-core-concepts.md)。

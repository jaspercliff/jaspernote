# 执行五步链路

> 示例取自 java-lab `dataAccess/sharding/horizontal-table`。源码：`src/main/resources/sharding.yml`（规则与 `sql-show: true`）、`src/main/java/com/jasper/dao/OrderDao.java`、`src/test/java/com/jasper/OrderDaoTest.java`、`src/test/java/com/jasper/PrincipleTest.java`。类名对照 ShardingSphere-JDBC 5.5.3 的公开核心类，仅列真实类名与职责，不臆造方法签名。版本：Spring Boot 3.5.16 + Java 21 + MySQL 8.4。
>
> 本篇把一条逻辑 SQL 从进入到返回串成一条链：**解析 → 路由 → 改写 → 执行 → 归并**。规则配置见 [水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md)，各类细节见 [路由详解](02-routing.md)、[结果归并](03-result-merge.md)、[执行引擎](04-execution-engine.md)。

## 1. 主链总览

```mermaid
flowchart LR
    A["应用逻辑 SQL<br/>JdbcTemplate"] --> B["SQL 解析<br/>SQLParserEngine → AST"]
    B --> C["SQL 路由<br/>SQLRouter → RouteContext"]
    C --> D["SQL 改写<br/>SQLRewriteContextDecorator → 真实 SQL"]
    D --> E["SQL 执行<br/>SQLExecuteEngine → QueryResult"]
    E --> F["结果归并<br/>MergedResult → 逻辑结果集"]
    F --> G["应用拿到结果"]
```

这五步是 ShardingSphere-JDBC 的核心流水线。前两步决定「访问哪些节点」，中间两步决定「在每个节点执行什么」，最后一步把多节点的局部结果还原成用户期望的单一结果集。

## 2. 每步对应类名与关注点

| 步骤 | 核心类（真实类名） | 输入 → 输出 | 关注点 |
|---|---|---|---|
| 入口 | `ShardingSphereDriver` / `ShardingSphereDataSource` / `ShardingSphereConnection` | JDBC URL → 逻辑连接 | 应用只感知逻辑数据源 |
| 1 解析 | `SQLParserEngine` | SQL 文本 → `SQLStatement`（AST） | 词法/语法分析，识别表、条件、排序、分页 |
| 2 路由 | `SQLRouter`（`ShardingSQLRouter`） | AST + 分片值 → `RouteContext` | 算数据节点；带不带分片键决定节点数 |
| 3 改写 | `SQLRewriteContextDecorator` | 逻辑 SQL + 路由结果 → `SQLRewriteResult` | 逻辑表换真实表、补主键/分页列 |
| 4 执行 | `SQLExecuteEngine` | `SQLRewriteResult` → `QueryResult` | 连接限制 / 内存限制两种模式 |
| 5 归并 | `MergedResult` 及其子类 | 多个 `QueryResult` → 单一结果集 | 遍历、排序、分页、聚合、分组 |

:::tip 类图不是接口清单
`ShardingSphereDataSource` 是应用可见的逻辑数据源；`SQLRouter` / `SQLExecuteEngine` / `MergedResult` 是扩展点接口，真实实现按规则类型分派。完整关系见下方类图，源文件在 `assets/shardingsphere-core.puml`。
:::

## 3. 第一步：SQL 解析（词法 → 语法 → AST）

`SQLParserEngine` 把 SQL 文本先做词法切分（关键字、标识符、字面量、运算符），再按 MySQL 方言语法规则构造抽象语法树 `SQLStatement`。后续所有步骤都只读 AST，不再回头切字符串。

| AST 中可被后续步骤使用的信息 | 本 demo 对应 |
|---|---|
| 表名 | `t_order` / `t_user` / `t_dict` / `sys_user` |
| 等值条件与参数占位符 | `WHERE user_id = ?`、`WHERE id = ?` |
| 排序列 | `OrderDao.selectAll()` 的 `ORDER BY id` |
| 分页参数 | demo 未写 `LIMIT`，原理见第 5 节 |

:::warning 解析不是字符串替换
`WHERE id = 1` 与 `WHERE id = ?` 在 AST 层是同一类条件，分片值既可能来自字面量也可能来自绑定参数。因此路由必须基于解析结果，而不能靠正则去「抓」SQL 里的数字。
:::

## 4. 第二步：SQL 路由（算数据节点）

`SQLRouter` 读取 AST 中的分片键值，调用分片算法算出目标后缀，产出 `RouteContext`（命中的数据源 + 真实表）。本 demo 的四类路由结果：

| 逻辑表 | 配置 | 路由结果 |
|---|---|---|
| `t_order` | `user_id % 2 + 1` 分库、`id % 2 + 1` 分表 | 带全部分片键 → 单库单表；只带一个 → 单库多表或多库单表 |
| `t_user` | `m3.t_user`，无策略 | 固定单节点 `m3` |
| `t_dict` | `!BROADCAST` | 读任意节点、写广播到全部节点 |
| `sys_user` | `rw_ds.sys_user` | 逻辑单表；读写组再决定 master / slave |

四种「带/不带分片键」的路由结果与 `OrderDaoTest` 的三个测试注释逐条对应，见 [路由详解](02-routing.md)。

## 5. 第三步：SQL 改写（换表、补列、改分页）

`SQLRewriteContextDecorator` 基于 `RouteContext` 生成改写上下文，再产出真实 SQL。本 demo 能直接观察到的两类改写：

| 改写类型 | 逻辑 SQL | 真实 SQL 形态 |
|---|---|---|
| 逻辑表 → 真实表 | `FROM t_order` | `FROM t_order_1` / `FROM t_order_2`（在 `m1` / `m2` 上） |
| 补分布式主键 | `INSERT INTO t_order (user_id, ...)` | 回填 `id` 列，值为 `SNOWFLAKE` 生成 |
| 分页改写（原理） | `ORDER BY id LIMIT 10, 10` | 各分片先扩大查询范围，归并阶段再做全局 OFFSET / LIMIT |

:::warning 分页改写不是 demo 实测
`OrderDao` 的所有查询都没有 `LIMIT`，所以这里只讲原理，不声称 demo 验证过分页。分库分表后的深分页慢，正是因为每个分片都要返回比最终页更多的数据，再由归并阶段裁剪。
:::

## 6. 第四步：SQL 执行（两种限制模式）

`SQLExecuteEngine` 按路由结果并发执行改写后的真实 SQL，产出 `QueryResult`。核心取舍是「连接数」与「内存」哪个先受限：

| 模式 | 行为 | 代价 | 适用 |
|---|---|---|---|
| 连接限制模式 | 控制同时占用的数据库连接数，分批处理节点 | JVM 需暂存更多中间结果，内存压力较大 | 连接数紧张、节点多 |
| 内存限制模式 | 尽量保持各节点结果流式读取 | 同时占用更多连接 | 结果集大、内存敏感 |

demo 没有显式配置执行模式，使用默认行为。两种模式如何与归并配合、深分页为何慢，见 [执行引擎](04-execution-engine.md)。

## 7. 第五步：结果归并

`MergedResult` 是统一入口：单节点查询也走它，多节点查询由 `OrderByMergedResult` / `PaginationMergedResult` / `AggregationMergedResult` 等子类按 SQL 形态组合。对应用来说，拿到的永远是一个逻辑结果集。

:::warning 排序归并在 demo 里是缺口
`PrincipleTest.testOrderByMerge()` 是一个**空方法**——只有 `@SpringBootTest` 和测试方法壳，没有任何断言或查询。`OrderDao.selectAll()` 带 `ORDER BY id` 可以间接触发归并，但这篇测试本身没有验证排序归并。真正的归并类型与算法见 [结果归并](03-result-merge.md)。
:::

## 8. 一条 `t_order` SQL 的时序

以 `OrderDaoTest.selectAll()` 为例，逻辑 SQL 是 `SELECT id, user_id, order_no, amount, status FROM t_order ORDER BY id`，不带分片键 → 全路由到 4 个节点：

```mermaid
sequenceDiagram
    participant T as OrderDaoTest.selectAll
    participant DS as ShardingSphereDataSource
    participant P as SQLParserEngine
    participant R as SQLRouter
    participant W as SQLRewriteContextDecorator
    participant E as SQLExecuteEngine
    participant DB as m1/m2 的 t_order_1/2
    participant M as MergedResult

    T->>DS: queryForList(逻辑 SQL)
    DS->>P: 解析为 SQLStatement
    P-->>R: AST（表名 t_order、ORDER BY id）
    R->>R: 无分片键 → 全路由 4 节点
    R-->>W: RouteContext
    W->>W: t_order → t_order_1 / t_order_2
    W-->>E: 4 条真实 SQL
    E->>DB: 并发执行
    DB-->>E: 4 个 ResultSet
    E-->>M: 4 个 QueryResult
    M->>M: ORDER BY id 归并排序
    M-->>T: 单一逻辑结果集
```

若换成 `selectByUserId(1001L)`，第 6 步只会得到 `m2` 一个库；库内两张表仍要 UNION ALL，最后同样进入归并。

## 9. 核心类图

![ShardingSphere-JDBC 核心类图](./assets/shardingsphere-core.svg)

类图源文件：`assets/shardingsphere-core.puml`。图中只画真实类名、扩展点接口与职责说明，不标注具体方法签名；方法细节应以 5.5.3 源码为准。

## 10. 用 `sql-show` 观察每一步

`sharding.yml` 末尾是 `props.sql-show: true`，这是把上面五步「看见」的最快方式：

| 日志内容 | 对应步骤 |
|---|---|
| `Logic SQL: SELECT ... FROM t_order` | 入口，还没解析路由 |
| `Actual SQL: m1 -> SELECT ... FROM t_order_1` | 路由 + 改写的产物 |
| 多条 `Actual SQL` 分别带不同数据源/真实表 | 路由节点数，验证带不带分片键 |
| 返回结果顺序与单节点内顺序不同 | 归并阶段做了排序 |

:::tip 排查顺序
先看 `Logic SQL` 是否如预期，再数 `Actual SQL` 的条数与后缀（判断路由），最后看结果顺序/条数（判断归并）。三步对上，就能定位是规则配错还是归并理解错。
:::

## 11. 导航

- 规则原文：`t_order` 四节点见 [水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md)。
- 路由细节：[路由详解](02-routing.md)。
- 归并细节：[结果归并](03-result-merge.md)，连接数与深分页：[执行引擎](04-execution-engine.md)。
- 场景回顾：[快速开始](../02-shardingsphere-jdbc/01-quick-start.md)、[读写分离](../02-shardingsphere-jdbc/04-readwrite-splitting.md)。

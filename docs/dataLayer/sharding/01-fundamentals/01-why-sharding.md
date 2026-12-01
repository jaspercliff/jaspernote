# 为什么分库分表

> 示例取自 java-lab `dataAccess/sharding/horizontal-table`（`com.jasper.*`）。该模块虽名为 `horizontal-table`，实际在一个工程里叠加了水平分表、水平分库分表、垂直分库、广播表、读写分离五类场景，配置集中在 `src/main/resources/sharding.yml`，DDL 在 `container/mysql8.4/init/sharind.sql`（由 Docker entrypoint 执行）。版本：ShardingSphere-JDBC 5.5.3 + Spring Boot 3.5.16 + Java 21 + MySQL 8.4（3307；读写分离 master 3309 / slave 3310）。源码：`src/main/java/com/jasper/dao/*.java`、`src/test/java/com/jasper/*.java`、`build.gradle.kts`、`gradle/libs.versions.toml`。
>
> 本篇回答「何时拆、拆成什么样、要付什么代价」；术语定义见 [核心概念](02-core-concepts.md)，配置落地见 [快速开始](../02-shardingsphere-jdbc/01-quick-start.md)，拆完后的执行链路见 [执行五步链路](../03-principles/01-execution-flow.md)。

## 1. 单机瓶颈：拆的直接动因

分库分表不是为了「用上中间件」，而是为了突破单台 MySQL 的物理上限。最常撞的四堵墙：

| 维度 | 单机表现 | 参考现象 | 拆分后的收益 |
|---|---|---|---|
| 连接数 | 连接池打满，`Too many connections` | MySQL 默认 `max_connections=151`，应用实例数 × 池大小很容易越过 | 连接分散到多个节点 |
| 存储容量 | 磁盘不足，备份窗口越来越长 | 单表从百万到亿级后，DDL / 备份 / 恢复从分钟变小时 | 数据分散到多机多盘 |
| QPS / TPS | CPU、IOPS 见顶，慢查询堆积 | 索引优化到极限后，响应仍随数据量劣化 | 读写流量按分片摊薄 |
| 锁与 DDL | 大表加列、改索引竞争剧烈 | Online DDL 仍可能长时间占用资源、阻塞复制 | 单表变小，变更更快 |

连接数可以粗算：应用实例数 × 每实例 Hikari 池上限 ≥ MySQL 的 `max_connections` 时就会排队。本 demo 仅 `sharding.yml` 就声明了 5 个数据源（`m1` / `m2` / `m3` / `master` / `slave`），每个都是独立 Hikari 池——真实项目里数据源数量本身就是容量规划的一部分。

跨片查询还会额外占用连接：命中 4 个节点的逻辑 SQL 可能同时持有 4 个物理连接，连接限制模式用内存换取更少的并发连接，两种模式的取舍见 [执行引擎](../03-principles/04-execution-engine.md)。

:::tip 先定位瓶颈再选拆分方向
读多写少先考虑读写分离（本 demo 的 `rw_ds`，见 [读写分离](../02-shardingsphere-jdbc/04-readwrite-splitting.md)）；单表太大但总数据量可控，先考虑垂直拆分；只有写入量和数据量都压在单机上，才需要水平拆分。方向选错，代价付了但瓶颈还在。
:::

## 2. 四种拆分方式

拆的维度只有两个：**垂直**（按列或按业务切）与**水平**（按行切），每个维度又落在表级或库级：

| 方式 | 切分对象 | 做法 | 解决什么 | 本 demo 对应 |
|---|---|---|---|---|
| 垂直分表 | 表内列 | 宽表按冷热列拆成主表 + 扩展表 | 缩小行宽，提高缓冲池命中率 | 未演示；`t_user` 只保留常用列是同类思路 |
| 垂直分库 | 库内表 | 按业务把表迁到不同库 | 业务间流量与资源隔离 | `t_user` → `m3.sharding-user` 单节点 |
| 水平分表 | 表内行 | 同库内 `t_order_1` / `t_order_2` 按规则分散行 | 单表行数与索引体积下降 | `t_order` 表策略 `id % 2` |
| 水平分库 | 库内行 | 同一逻辑表跨 `m1` / `m2` 两个库 | 突破单机连接、存储与写 QPS | `t_order` 库策略 `user_id % 2`，组合成四节点 |

同一份配置里就能看到「垂直单节点」与「水平四节点」的对照（`sharding.yml` 节选）：

```yaml
tables:
  t_user:
    actualDataNodes: m3.t_user                        # 垂直分库后单节点
  t_order:
    actualDataNodes: m$->{1..2}.t_order_$->{1..2}     # 水平分库分表：2 库 × 2 表
```

典型演进路径，每一步都由上一步的瓶颈触发：

```mermaid
flowchart LR
    A["单库单表<br/>t_order"] -->|数据量上涨| B["垂直分表<br/>主表 + 扩展表"]
    B -->|业务间互相影响| C["垂直分库<br/>订单库 / 用户库"]
    C -->|订单表单表过大| D["水平分表<br/>t_order_1 / t_order_2"]
    D -->|单机写 QPS / 存储见顶| E["水平分库分表<br/>m1 + m2 各两张表"]
    C -->|读多写少| F["读写分离<br/>master 3309 / slave 3310"]
```

:::warning 四种方式可以叠加，但不要一次性全上
本 demo 把五类场景塞进同一份 `sharding.yml` 是为了教学对照。真实项目应一次只解决一个已确认的瓶颈：先垂直分库隔离业务，再对热点表做水平拆分，最后按读压力补读写分离。
:::

## 3. 何时该拆：三个可量化信号

| 信号 | 参考阈值 | 为什么是它 |
|---|---|---|
| 数据量 | 单表千万行到亿级，或单表（含索引）接近数百 GB | 索引体积超过缓冲池后，查询开始大量随机 IO |
| B+ 树高度 | 主键索引从 3 层涨到 4 层 | 每层约一次随机 IO；3 层已能寻址海量行，4 层意味着单条查询多一次磁盘访问 |
| 连接数 | 应用总连接需求逼近 `max_connections` 且无法靠池化下调 | 连接是硬上限，拆分是最直接的扩容手段 |

B+ 树高度的直觉（以 InnoDB 页 16 KB 估算）：

```text
3 层：根节点 → 中间节点 → 叶子节点，可寻址数十亿行
4 层：多一层中间节点，多一次随机 IO，且缓冲池更难装下上层索引
```

判断顺序：先看执行计划与慢日志，确认瓶颈确实来自数据量或连接数；再确认下面这些「更轻的手段」已经用完。

:::warning 不要只看行数
`EXPLAIN` 显示走索引但依然慢，往往是索引设计或 SQL 写法问题，不是行数问题。先确认 `rows examined`、`Handler_read_%` 与缓冲池命中率，再决定拆不拆。
:::

## 4. 何时不该拆：先用更轻的手段

| 手段 | 适用场景 | 相对成本 |
|---|---|---|
| 补索引 / 改写 SQL | 慢查询集中在少数几个条件 | 最低，改动可逆 |
| 冷热归档 | 历史数据几乎不查，可按时间搬走 | 低，按月份归档即可 |
| MySQL 分区表 | 查询条件天然带分区键、单分区内可控 | 中，应用无感知，但仍是单机 |
| 读写分离 | 读远大于写、能容忍短暂延迟 | 中，需处理主从延迟 |

:::tip 分区表不是分库分表的替代品，但是很好的前置方案
分区表把逻辑大表切成物理片段，应用侧 SQL 不变；它解决不了单机连接数与写 QPS，但能把「单表过大」这一段路先走完。只有当分区表也扛不住时，才需要 ShardingSphere 这类在应用侧改写 SQL 的方案。
:::

一个直接的判据：如果「加一个复合索引」就能让慢查询消失，那问题在索引，不在架构。`sharding.yml` 里的 `idx_user_id`、`idx_create_time` 就是先于拆分应该做对的事。

## 5. 拆分代价一览

拆之前先把账算全——每一项都会在拆分后长期存在：

| 代价 | 具体表现 | 本 demo 的对应点 |
|---|---|---|
| 跨库 JOIN | 分片键不同的表无法在单库内 JOIN，广播表是常见绕法 | `t_user LEFT JOIN t_dict` 靠 `t_dict` 是广播表才成立（见 [垂直分库与广播表](../02-shardingsphere-jdbc/03-vertical-and-broadcast.md)） |
| 分布式事务 | 本地事务保证不了跨节点原子性，需 XA / Seata 或最终一致 | `SysUserDao.createAndQuery()` 的 `@Transactional` 只在单节点 `sys_user` 上成立 |
| 分页排序 | `ORDER BY ... LIMIT` 必须多路归并，深分页放大扫描量 | `OrderDao.selectAll()` 的 `ORDER BY id` 触发归并（见 [结果归并](../03-principles/03-result-merge.md)） |
| 全局主键 | 数据库自增 ID 在多个分片上会重复 | `t_order.id` 去掉自增，由 `SNOWFLAKE` 生成（见 [分片规则](../02-shardingsphere-jdbc/02-sharding-rules.md)） |
| 扩容迁移 | 分片数变化需要数据重分布与双写校验 | demo 固定 2 库 × 2 表；生产扩容要预留容量或换一致性哈希 |

:::warning 跨片查询是性能杀手
SQL 没带分片键时会广播到全部数据节点。本 demo 的 `selectAll()` 访问 4 个节点，`selectByUserId` 只访问 1 个库，`selectById` 访问 2 个库各 1 张表——差别就在 WHERE 条件带的是哪个分片键，实测见 [分片规则](../02-shardingsphere-jdbc/02-sharding-rules.md)。
:::

分布式事务的代价常被低估：即使只在两个分片上各写一行，也要引入协调者、undo 日志与补偿逻辑。demo 里的 `@Transactional` 来自 `jakarta.transaction.Transactional`，只能覆盖单数据源，跨节点时必须显式选 XA 或 Seata。

## 6. 常见误区

| 误区 | 后果 | 正确做法 |
|---|---|---|
| 先分库分表，再优化索引 | 复杂度先上来了，慢 SQL 依旧慢；分片键选错还更难回滚 | 先把索引、SQL、分区表、归档做完，确认瓶颈仍在再拆 |
| 分片键随意选（如按 `status`） | 取值倾斜或几乎所有查询都要跨片 | 选高频查询条件且取值分散的列，见 [核心概念](02-core-concepts.md) |
| 分片键选了会被更新的字段 | 更新后行需要跨片迁移，做不到就地更新 | 分片键必须不可变，典型选用户 ID、订单 ID |
| 把中间件当分布式事务银弹 | 以为加了 `@Transactional` 就能跨库回滚 | 明确一致性等级：核心链路用 XA / Seata，其余走最终一致 |

## 7. 导航

- 术语与分片键原则：[核心概念](02-core-concepts.md)。
- 依赖、配置与工程规范：[快速开始](../02-shardingsphere-jdbc/01-quick-start.md)。
- 路由与归并原理：[路由详解](../03-principles/02-routing.md)、[结果归并](../03-principles/03-result-merge.md)。
- 自检：[常见面试题](../04-interview/index.md)。

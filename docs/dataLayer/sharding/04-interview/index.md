# 分库分表常见面试题

> 示例取自 java-lab `dataAccess/sharding/horizontal-table`。源码：`src/main/resources/sharding.yml`、`src/main/java/com/jasper/dao/OrderDao.java`、`src/test/java/com/jasper/OrderDaoTest.java`、`src/test/java/com/jasper/PrincipleTest.java`。版本：ShardingSphere-JDBC 5.5.3 + Spring Boot 3.5.16 + Java 21 + MySQL 8.4。
>
> 每题按「问题 + 要点答案 + 追问 + 索引链接」组织，共 28 题。答案以本系列笔记为准；demo 未覆盖的内容明确标注为原理题，不冒充实测结论。

## 1. 高频 Top 5 速查表

| 排名 | 问题 | 一句话答案 | 索引 |
|---|---|---|---|
| 1 | 为什么分库分表？ | 突破单机连接数、存储与 QPS 上限；代价是跨片查询、事务与扩容复杂度 | [为什么分库分表](../01-fundamentals/01-why-sharding.md) |
| 2 | 分片键怎么选？ | 高频等值条件、分布均匀、业务上不可变、尽量收敛到单节点 | [核心概念](../01-fundamentals/02-core-concepts.md) |
| 3 | 分库分表后主键如何唯一？ | 用 `SNOWFLAKE` 等分布式 ID，不能靠各节点自增 | [水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md) |
| 4 | 带不同分片键访问几节点？ | 全键 1、单键 2、无键 4；库策略与表策略是乘法关系 | [路由详解](../03-principles/02-routing.md) |
| 5 | 分页为什么慢？ | `LIMIT offset,size` 改写成 `LIMIT 0,offset+size`，每个分片都要多返回数据再归并裁剪 | [结果归并](../03-principles/03-result-merge.md) |

## 2. 基础

### Q1. 为什么需要分库分表？

单机连接数、磁盘容量、索引体积与 QPS 都有上限，数据量增长到一定规模后，拆分是突破瓶颈的手段。**垂直拆按业务切库表，水平拆按规则把同一张表散到多节点**。收益是可水平扩展，代价是跨片 JOIN、分页排序归并、分布式事务与扩容迁移复杂度。
> **追问**：拆分后最典型的性能反直觉是什么？　**索引**：[为什么分库分表](../01-fundamentals/01-why-sharding.md)

### Q2. 垂直拆分和水平拆分有什么区别？

垂直拆分按业务维度：不同表进不同库（如 demo 把 `t_user` 放到 `m3`），或把宽表拆成冷热列。水平拆分按数据维度：同一张表按分片键散到多库多表（demo 的 `t_order` 是 2 库 × 2 表）。**垂直拆解决库级争用，水平拆解决单表数据量**；两者常叠加使用。

> **追问**：`t_user` 为什么没有分片？　**索引**：[核心概念](../01-fundamentals/02-core-concepts.md)

### Q3. 什么时候不该分库分表？

数据量小、单机未到瓶颈时不要拆，拆分只会凭空增加运维与查询成本。业务强依赖多表复杂 JOIN、强事务或任意维度分页时也应谨慎，因为跨片代价可能吃掉扩展收益。**先优化索引、SQL 与缓存，再考虑拆分**。

> **追问**：拆分后 JOIN 为什么变难？　**索引**：[为什么分库分表](../01-fundamentals/01-why-sharding.md)

### Q4. 分片键怎么选？

四条标准：**高频等值查询条件、取值分布均匀、业务上永不修改、能让主要查询收敛到单节点**。demo 用 `user_id` 分库、`id` 分表：按用户查能收敛到单库，按主键查收敛到单表。选错分片键会让绝大多数查询变成全路由。

> **追问**：分片键和分片算法是什么关系？　**索引**：[核心概念](../01-fundamentals/02-core-concepts.md)

### Q5. 分片键能否修改？

**设计上必须视为不可变**。修改分片键值意味着该行要从一个节点迁移到另一个节点，ShardingSphere 对更新分片键有严格限制，跨片更新无法原子完成。确需调整时走「新增值写入 + 存量迁移 + 校验 + 切流」，而不是直接 `UPDATE` 分片列。

> **追问**：改分片数要同步改哪些东西？　**索引**：[路由详解](../03-principles/02-routing.md)

## 3. 主键

### Q6. 分库分表后主键如何全局唯一？

**不能依赖各节点数据库自增**，否则不同分片会产生相同主键。方案是分布式 ID 生成器：雪花算法、数据库号段、Leaf 等；demo 用 `keyGenerateStrategy` + `keyGenerators.snowflake`，INSERT 时自动回填 `id`。单节点单表（`t_user`）仍可继续用数据库自增。

> **追问**：为什么 `t_order.id` 的 DDL 没有 `AUTO_INCREMENT`？　**索引**：[水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md)

### Q7. 雪花算法的组成与时钟回拨问题？

64 位长整型：**1 位符号位 + 41 位时间戳（毫秒）+ 10 位机器标识 + 12 位序列号**，单机每毫秒可生成 4096 个 ID，整体趋势递增。**时钟回拨会破坏单调性甚至产生重复 ID**：ShardingSphere 提供最大容忍时间差配置，超出则拒绝生成，生产上需配合 NTP 校时与机器 ID 唯一性治理。

> **追问**：雪花 ID 为什么不适合手写进测试？　**索引**：[水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md)

### Q8. 为什么不用 UUID 做主键？

UUID 是 16 字节随机字符串，**比 8 字节 BIGINT 更占空间，且无序写入会造成 InnoDB 聚簇索引页分裂、局部性差**，范围查询与排序也慢。它的随机性反而适合做业务编号：demo 的 `order_no` 用 `ORDER_` 前缀加 UUID（原代码内联字面量，应提取为 `private static final String ORDER_NO_PREFIX`）。

> **追问**：UUID 在哪个场景反而合适？　**索引**：[水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md)

### Q9. 数据库自增 ID 和分布式 ID 怎么选？

单库单表优先用数据库自增：简单、连续、索引友好。分库分表后必须换成全局唯一方案，雪花算法兼有趋势递增与无中心依赖的优点。**自增步长方案（各节点设置不同起始值与步长）能用但扩容时要改步长，且 ID 不连续**。

> **追问**：号段模式和雪花算法如何取舍？　**索引**：[核心概念](../01-fundamentals/02-core-concepts.md)

## 4. 路由

### Q10. 逻辑表、真实表、数据节点分别是什么？

**逻辑表**是应用 SQL 写的表名 `t_order`；**真实表**是物理存在的 `t_order_1` / `t_order_2`；**数据节点**是「数据源 + 真实表」的最小访问单元，如 `m1.t_order_1`。demo 共 4 个节点，由 `m$->{1..2}.t_order_$->{1..2}` 声明。

> **追问**：`actualDataNodes` 写错会怎样？　**索引**：[核心概念](../01-fundamentals/02-core-concepts.md)

### Q11. 带不同分片键分别访问几个节点？

**同时带 `user_id` 和 `id` → 1 个节点；只带 `user_id` → 2 个节点（单库多表）；只带 `id` → 2 个节点（多库单表）；都不带 → 4 个节点全路由**。库策略和表策略独立计算，节点数是两者相乘，因此只可能是 1、2、4，不会是 3。可用 `sql-show` 打印真实 SQL 验证。

> **追问**：为什么同时带全键最理想？　**索引**：[路由详解](../03-principles/02-routing.md)

### Q12. 什么是全路由，有什么危害？

SQL 不带分片键、条件不是等值比较，或算法无法解析条件时，路由会命中所有节点。危害是**连接数与线程数按节点数放大、网络传输与归并成本线性增长**，深分页场景尤其明显。demo 的 `selectAll()` 就是全路由，只因数据量小才没有暴露问题。

> **追问**：范围查询如何避免全路由？　**索引**：[路由详解](../03-principles/02-routing.md)

### Q13. Hint 强制路由是什么？

`HintManager` 用线程本地变量携带分片值，**优先级高于 SQL 中的条件**，适用于 SQL 里带不上分片键的外部脚本、数据修复，以及读写分离下强制读主库。必须用 `try-with-resources` 关闭，否则线程复用会让提示泄漏到后续请求。demo 未使用，属于原理题。

> **追问**：Hint 和 `CLASS_BASED` 算法分别解决什么？　**索引**：[路由详解](../03-principles/02-routing.md)

### Q14. 绑定表解决什么问题？

绑定表让分片规则一致的主从表（如订单与明细）**按相同分片键在同一节点内 JOIN**，消除未绑定时的跨片笛卡尔积：两表各 4 节点会组合出 16 种，其中大部分不可能命中。配置是 `bindingTables: t_order,t_order_item`；demo 未配置，也没有明细表，属于原理对照。

> **追问**：广播表 JOIN 和绑定表 JOIN 有何不同？　**索引**：[路由详解](../03-principles/02-routing.md)

## 5. 执行

### Q15. ShardingSphere 执行一条 SQL 的五步是什么？

**解析 → 路由 → 改写 → 执行 → 归并**：`SQLParserEngine` 生成 AST，`SQLRouter` 算出 `RouteContext`，`SQLRewriteContextDecorator` 产出真实 SQL，`SQLExecuteEngine` 并发执行得到 `QueryResult`，最后由 `MergedResult` 还原逻辑结果集。前两步决定访问哪些节点，后两步决定怎么执行与怎么合并。

> **追问**：解析为什么不能靠正则抓数字？　**索引**：[执行五步链路](../03-principles/01-execution-flow.md)

### Q16. SQL 改写具体做了什么？

**逻辑表换真实表**（`t_order` → `t_order_1`）、**INSERT 回填分布式主键**（`id`）、**分页范围改写**（扩大每片查询范围）、必要时补排序列供归并比较并在返回前剔除。改写的输入是路由结果，输出是各节点可执行的真实 SQL。

> **追问**：分页改写为什么要扩大范围？　**索引**：[执行五步链路](../03-principles/01-execution-flow.md)

### Q17. 连接限制模式和内存限制模式有什么区别？

**连接限制模式**控制同时占用的数据库连接数，一批结果读入 JVM 后释放连接，代价是内存暂存更多中间结果；**内存限制模式**尽量并行持有各节点 ResultSet 流式归并，代价是占用更多连接。连接紧张、节点多用前者，结果集大、内存敏感用后者；demo 未显式配置，走默认行为。

> **追问**：模式会影响归并类型吗？　**索引**：[结果归并](../03-principles/03-result-merge.md)

### Q18. 结果归并有哪些类型？

六类：**遍历、排序、分页、聚合、GROUP BY、行表达式**。无排序直接拼接是遍历；带 `ORDER BY` 做 k 路归并；带分页在归并后截取；聚合与分组对各片结果二次计算。性能重点是**排序归并 → 分页归并 → 聚合归并 → GROUP BY 归并**。

> **追问**：`AVG` 为什么不能平均平均值？　**索引**：[结果归并](../03-principles/03-result-merge.md)

## 6. 查询

### Q19. 跨库 JOIN 怎么处理？

优先从设计上规避：主从业务表配成**绑定表**同片 JOIN，字典配置类小表配成**广播表**在任意节点本地 JOIN。demo 的 `t_user LEFT JOIN t_dict` 就靠广播表在 `m3` 单库完成。确实无法规避时，ShardingSphere 只能拆成多次跨节点查询再内存拼接，代价高且语法支持有限。

> **追问**：广播表为什么不能用于频繁更新的表？　**索引**：[垂直分库与广播表](../02-shardingsphere-jdbc/03-vertical-and-broadcast.md)

### Q20. 分页为什么慢？

因为 `LIMIT offset,size` 是**全局语义**：改写后每个分片执行 `LIMIT 0,offset+size`，返回远多于最终页的数据，再在 JVM 内排序、跳过 `offset`、截取 `size`。节点数与 offset 越大，传输和归并开销越大；demo 的查询没有 `LIMIT`，该结论为原理分析。

> **追问**：`COUNT(*)` 与分页叠加会放大什么？　**索引**：[结果归并](../03-principles/03-result-merge.md)

### Q21. 深分页怎么优化？

首选**游标式翻页**：`WHERE id > lastMaxId ORDER BY id LIMIT size`，用上一页最大主键代替 offset；若偏移量常量化应写成 `private static final long DEEP_OFFSET = 1_000_000L; private static final int PAGE_SIZE = 20;`（原笔记示例 `LIMIT 1000000, 20`）。其他手段：限制最大页数、按分片键把查询收敛到单节点、避免任意跳页。

> **追问**：游标翻页对排序字段有什么要求？　**索引**：[执行引擎](../03-principles/04-execution-engine.md)

### Q22. COUNT、DISTINCT、GROUP BY 为什么代价高？

**COUNT/SUM** 要各片求和，**AVG** 必须用总 sum ÷ 总 count（不能平均平均值），**DISTINCT** 要在归并阶段全局去重，**GROUP BY** 要用 `HashMap` 按分组键把各片小计二次聚合。这些都要求先拿到各片完整中间结果，无法像单库那样一次扫描完成。

> **追问**：`MAX` / `MIN` 的归并规则是什么？　**索引**：[结果归并](../03-principles/03-result-merge.md)

### Q23. 排序如何归并？

各分片先执行相同的 `ORDER BY`，保证片内有序；归并阶段把每片当前行放入 `PriorityQueue` 最小堆，逐条取堆顶输出并从同一片补下一行，复杂度约 `O(N log k)`（k 为节点数）。**片内有序不等于全局有序**，直接拼接结果必然错序。

> **追问**：`PrincipleTest.testOrderByMerge()` 验证了什么？　**索引**：[结果归并](../03-principles/03-result-merge.md)

## 7. 事务与运维

### Q24. 跨库事务怎么办？

优先按分片键把同一业务实体收敛到单库，用本地事务即可解决多数场景。确实跨库时可选 **XA 强一致**（ShardingSphere 支持，性能较低）或 **Seata 等 BASE 柔性事务**（最终一致、吞吐更高）。demo 未配置任何分布式事务，属于原理题。

> **追问**：XA 与 Seata 的一致性取舍是什么？　**索引**：[快速开始](../02-shardingsphere-jdbc/01-quick-start.md)

### Q25. 读写分离主从延迟如何处理？

demo 的 `rw_ds` 配了 `transactionalReadQueryStrategy: PRIMARY`，**事务内的读强制走主库**，避免读不到刚写的数据。其他手段：写后立即读用 `HintManager` 强制主库，能容忍延迟的业务走从库，或引入版本号/缓存过渡。从库负载均衡用 `ROUND_ROBIN`。

> **追问**：为什么事务内读要走主库？　**索引**：[读写分离](../02-shardingsphere-jdbc/04-readwrite-splitting.md)

### Q26. 广播表 / 公共表有什么用途？

**每个节点保存一份全量相同的小表**（demo 的 `t_dict` 由 `!BROADCAST` 声明），写操作广播到所有节点，读可在任意节点本地 JOIN。适合字典、配置、区域码等**读多写极少**的数据；频繁更新会造成写放大，应改为业务分片或绑定表。

> **追问**：广播表写失败怎么办？　**索引**：[垂直分库与广播表](../02-shardingsphere-jdbc/03-vertical-and-broadcast.md)

### Q27. 如何扩容迁移？

常规路径是**双写 + 存量迁移 + 数据校验 + 灰度切流 + 清理旧数据**。改分片数时必须同步修改算法表达式、`actualDataNodes`、物理表与 DDL——demo 的 DDL 由 Docker entrypoint 执行、无 Flyway 管理，漏改任一处都会路由到不存在的节点。迁移期间要保证主键全局唯一。

> **追问**：为什么不能直接 `UPDATE` 分片键来迁移？　**索引**：[路由详解](../03-principles/02-routing.md)

### Q28. ShardingSphere-JDBC 和 Proxy 怎么选？

**JDBC 是客户端内嵌的 JDBC 驱动**（demo 用 `ShardingSphereDriver`），无额外网络跳转、性能高、与 Spring/JdbcTemplate 融合好，但主要面向 Java 应用；**Proxy 是独立代理服务**，对应用透明、支持多语言，代价是多一跳网络与独立运维。Java 业务优先 JDBC，多语言或统一数据网关选 Proxy。

> **追问**：JDBC 模式下应用需要改什么？　**索引**：[快速开始](../02-shardingsphere-jdbc/01-quick-start.md)

## 8. java-lab demo 覆盖情况 vs 面试常问但未覆盖

| 主题 | demo 已覆盖 | 面试常问但 demo 未覆盖 | 索引 |
|---|---|---|---|
| 拆分方式 | 水平分库分表 `t_order`、垂直分库 `t_user`、广播表 `t_dict` | 拆分容量估算、何时不该拆的量化标准 | [核心概念](../01-fundamentals/02-core-concepts.md) |
| 分片策略与算法 | `standard` + `INLINE` 两种取模表达式 | `CLASS_BASED`、`COMPLEX`、范围分片、扩容改分片数 | [路由详解](../03-principles/02-routing.md) |
| 路由实测 | 1/2/4 节点三种结果（`OrderDaoTest` 三注释） | 同时带全键的 1 节点用例、`HINT` 强制路由 | [水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md) |
| 主键 | `SNOWFLAKE` 生成器、INSERT 回填 `id` | 号段/Leaf、时钟回拨实战处理 | [水平分库分表](../02-shardingsphere-jdbc/02-sharding-rules.md) |
| 结果归并 | `selectAll()` 的 `ORDER BY id` 间接触发排序归并 | 分页深翻页、`COUNT`/`DISTINCT`/`GROUP BY`、行表达式归并 | [结果归并](../03-principles/03-result-merge.md) |
| 绑定表与 JOIN | 广播表 JOIN（`t_user` LEFT JOIN `t_dict`） | `bindingTables`、跨片 JOIN 拆解 | [路由详解](../03-principles/02-routing.md) |
| 事务与读写分离 | `rw_ds`、轮询读、`PRIMARY` 事务内读主库 | XA / Seata 分布式事务、主从延迟治理 | [读写分离](../02-shardingsphere-jdbc/04-readwrite-splitting.md) |
| 部署形态 | 仅 ShardingSphere-JDBC 驱动 | ShardingSphere-Proxy、多语言接入 | [快速开始](../02-shardingsphere-jdbc/01-quick-start.md) |
| 测试完整性 | `OrderDaoTest` 四个查询测试 | `PrincipleTest.testOrderByMerge()` 是**空方法**，没有任何归并断言，这是工程缺口 | [结果归并](../03-principles/03-result-merge.md) |

**复习建议**：先用 Top 5 自检，再按主题回看笔记；表中「未覆盖」列就是面试高分点与工程待补项，尤其是 `bindingTables`、`CLASS_BASED`、`HINT`、XA 事务、深分页与 Proxy。

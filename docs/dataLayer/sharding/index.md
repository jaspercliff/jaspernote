# 分库分表知识地图

分库分表是把一张大表 / 一个大库按规则拆到多个物理节点，突破单机连接数、存储与 QPS 瓶颈。本系列按「基础概念 → ShardingSphere-JDBC 实战 → 执行原理 → 面试题」组织，实战代码全部对应 `java-lab` 的 `dataAccess/sharding/horizontal-table` 模块。

> 版本：ShardingSphere-JDBC **5.5.3** + Spring Boot **3.5.16** + Java 21 + MySQL 8.4 + MyBatis-Plus 3.5.17（模块声明但未使用，DAO 实际用 `JdbcTemplate`）。
>
> 该模块虽然名字叫 `horizontal-table`，实际在一个工程里叠加演示了**水平分表、水平分库分表、垂直分库、广播表、读写分离**五类场景，配置集中在 `src/main/resources/sharding.yml`，测试在 `src/test/java/com/jasper/`。
>
> 工程规范提示：DAO 层用 `@RequiredArgsConstructor` + `private final JdbcTemplate`（符合规范）；但没有 `ApiResult` / `IEnum` / MapStruct / `common-trace-spring-boot-starter` / Flyway——DDL 放在 `container/mysql8.4/init/sharind.sql` 由 Docker entrypoint 执行。落地时要按 [工程规范](02-shardingsphere-jdbc/01-quick-start.md) 补齐。

## 一、基础概念

| 主题 | 核心内容 |
|---|---|
| [为什么分库分表](01-fundamentals/01-why-sharding.md) | 垂直/水平四种拆分、架构演进路径、拆分带来的代价 |
| [核心概念](01-fundamentals/02-core-concepts.md) | 逻辑表/真实表/数据节点、分片键与分片算法、广播表、绑定表、分布式主键 |

## 二、ShardingSphere-JDBC 实战

| 主题 | 核心内容 |
|---|---|
| [快速开始](02-shardingsphere-jdbc/01-quick-start.md) | 依赖与 optional 插件、`ShardingSphereDriver`、`sharding.yml` 全景、`sql-show` |
| [水平分库分表](02-shardingsphere-jdbc/02-sharding-rules.md) | `t_order` 四节点、`user_id` 分库 / `id` 分表、INLINE 算法、雪花主键、路由实测 |
| [垂直分库与广播表](02-shardingsphere-jdbc/03-vertical-and-broadcast.md) | `t_user` 独立库、`t_dict` 广播写与业务表 JOIN |
| [读写分离](02-shardingsphere-jdbc/04-readwrite-splitting.md) | `rw_ds` 读写组、轮询负载均衡、事务内读走主库 |

## 三、执行原理

| 主题 | 核心内容 |
|---|---|
| [执行五步链路](03-principles/01-execution-flow.md) | SQL 解析 → 路由 → 改写 → 执行 → 归并，核心类图 |
| [路由详解](03-principles/02-routing.md) | 带/不带分片键的四种路由结果、INLINE/CLASS_BASED/COMPLEX/HINT |
| [结果归并](03-principles/03-result-merge.md) | 遍历、排序、分页、聚合、GROUP BY、连接限制与内存限制模式 |
| [执行引擎](03-principles/04-execution-engine.md) | 连接数计算、流式归并、深分页为何慢 |

## 四、面试题

| 主题 | 核心内容 |
|---|---|
| [常见面试题总结](04-interview/index.md) | 拆分方式、分片键选型、主键、路由、归并、分页、事务、扩容、选型对比 |

## 五、五类场景总览（对应 java-lab 配置）

```mermaid
flowchart TB
    APP["应用 SQL<br/>JdbcTemplate 逻辑 SQL"] --> DRV["ShardingSphereDriver<br/>jdbc:shardingsphere:classpath:sharding.yml"]

    DRV --> SH["!SHARDING<br/>t_order 水平分库分表"]
    DRV --> BC["!BROADCAST<br/>t_dict 广播表"]
    DRV --> RW["!READWRITE_SPLITTING<br/>rw_ds 读写分离"]
    DRV --> VER["垂直分库<br/>t_user → m3 单节点"]

    SH --> M1["m1.sharding-order-1<br/>t_order_1 / t_order_2"]
    SH --> M2["m2.sharding-order-2<br/>t_order_1 / t_order_2"]
    BC --> M1
    BC --> M2
    BC --> M3["m3.sharding-user<br/>t_dict"]
    VER --> M3
    RW --> MASTER["master 3309<br/>写"]
    RW --> SLAVE["slave 3310<br/>读"]
```

## 六、学习路线建议

1. 先看 [核心概念](01-fundamentals/02-core-concepts.md) 建立术语表，否则 `sharding.yml` 里的 `actualDataNodes` / `databaseStrategy` 很难读懂。
2. 照 [快速开始](02-shardingsphere-jdbc/01-quick-start.md) 起服务，`sql-show: true` 会在控制台打印逻辑 SQL 与真实 SQL，这是理解路由最快的手段。
3. 跑 [水平分库分表](02-shardingsphere-jdbc/02-sharding-rules.md) 里的 `OrderDaoTest`，对照 `selectByUserId` 与 `selectById` 两个测试注释看「带哪个分片键决定了访问几个节点」。
4. 读 [执行五步链路](03-principles/01-execution-flow.md) 把现象和源码串起来。
5. 最后用 [面试题总结](04-interview/index.md) 自检。

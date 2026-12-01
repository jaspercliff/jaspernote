# 快速开始

> 示例取自 java-lab `dataAccess/sharding/horizontal-table`（`com.jasper.*`）。源码：`build.gradle.kts`、`gradle/libs.versions.toml`、`src/main/resources/application.yml`、`src/main/resources/sharding.yml`、`src/main/java/com/jasper/HorizontalTableApplication.java`、`src/main/java/com/jasper/dao/*.java`、`src/test/java/com/jasper/*.java`、`container/mysql8.4/init/sharind.sql`。
>
> 版本：ShardingSphere-JDBC 5.5.3 + Spring Boot 3.5.16 + Java 21 + MySQL 8.4（应用连 3307；读写分离 master 3309 / slave 3310）。MyBatis-Plus 3.5.17 在依赖里声明但**未使用**，DAO 实际是 `JdbcTemplate` + `@RequiredArgsConstructor` + `private final`。本篇走通「依赖 → Driver → 配置 → 启动 → 验证」最小链路。

## 1. 依赖与版本

`build.gradle.kts` 依赖原文：

```kotlin
plugins {
    id("spring-boot-convention")
}

dependencies {
    implementation(libs.spring.boot.starter.web)
    implementation(libs.spring.boot.starter.jdbc)
    implementation(libs.mybatis.plus)
    runtimeOnly(libs.mysql.connector.j)


    implementation(libs.sharding.jdbc)
    // jdbc:shardingsphere:classpath:、!SHARDING、Hikari、MySQL 方言、Standalone 模式均为可选插件
    implementation(libs.sharding.infra.url.classpath)
    implementation(libs.sharding.core)
    implementation(libs.sharding.hikari)
    implementation(libs.sharding.mysql.dialect)
    implementation(libs.sharding.standalone.mode)
    implementation(libs.sharding.standalone.repo.memory)
    implementation(libs.sharding.authority.simple)
    implementation(libs.sharding.broadcase.core) // 广播表
    implementation(libs.shardingsphere.readwrite.splitting.core)
}
```

`libs.*` 坐标与版本来自 `gradle/libs.versions.toml`（Spring 系由 `spring-boot-convention` 的 BOM 管理，故 catalog 里不写版本）：

| alias | 实际坐标 | 版本 | 备注 |
|---|---|---|---|
| `spring.boot.starter.web` | `org.springframework.boot:spring-boot-starter-web` | 3.5.16（BOM） | 提供 `@SpringBootApplication` 与 Web 环境 |
| `spring.boot.starter.jdbc` | `org.springframework.boot:spring-boot-starter-jdbc` | 3.5.16（BOM） | 提供 `JdbcTemplate` 与 Hikari 自动配置 |
| `mybatis.plus` | `com.baomidou:mybatis-plus-spring-boot3-starter` | 3.5.17 | **声明了但未使用**，无实体/Mapper |
| `mysql.connector.j` | `com.mysql:mysql-connector-j` | 26.7.0 | `runtimeOnly`，驱动由 URL 触发加载 |
| `sharding.jdbc` | `org.apache.shardingsphere:shardingsphere-jdbc` | 5.5.3 | 聚合入口，不含全部能力 |
| `sharding.infra.url.classpath` | `org.apache.shardingsphere:shardingsphere-infra-url-classpath` | 5.5.3 | 解析 `classpath:` URL |
| `sharding.core` | `org.apache.shardingsphere:shardingsphere-sharding-core` | 5.5.3 | `!SHARDING` 与 INLINE 算法 |
| `sharding.hikari` | `org.apache.shardingsphere:shardingsphere-infra-data-source-pool-hikari` | 5.5.3 | 识别 `HikariDataSource` |
| `sharding.mysql.dialect` | `org.apache.shardingsphere:shardingsphere-jdbc-dialect-mysql` | 5.5.3 | MySQL 方言与 SQL 改写 |
| `sharding.standalone.mode` | `org.apache.shardingsphere:shardingsphere-standalone-mode-core` | 5.5.3 | 独立运行模式 |
| `sharding.standalone.repo.memory` | `org.apache.shardingsphere:shardingsphere-standalone-mode-repository-memory` | 5.5.3 | 内存元数据仓库 |
| `sharding.authority.simple` | `org.apache.shardingsphere:shardingsphere-authority-simple` | 5.5.3 | 简单权限提供者；本 demo 未在 yml 显式写 `authority` 块 |
| `sharding.broadcase.core` | `org.apache.shardingsphere:shardingsphere-broadcast-core` | 5.5.3 | `!BROADCAST`；alias 拼写就是 `broadcase`，照抄 catalog |
| `shardingsphere.readwrite.splitting.core` | `org.apache.shardingsphere:shardingsphere-readwrite-splitting-core` | 5.5.3 | `!READWRITE_SPLITTING` |

:::warning 5.5.x 起这些是可选插件
只引 `shardingsphere-jdbc` 时，`jdbc:shardingsphere:classpath:` 无法解析、`!SHARDING` 规则无法识别、`HikariDataSource` 无法实例化。依赖缺哪个，启动或首次访问时才报错，且报错信息只说「找不到类型」，不容易联想到漏依赖。`libs.versions.toml` 中这一组条目都标注了「5.5.x 起为可选插件，需显式引入」。
:::

## 2. optional 插件为什么各自需要

| 插件 | 被哪一行配置触发 | 缺了会怎样 |
|---|---|---|
| `infra-url-classpath` | `jdbc:shardingsphere:classpath:sharding.yml` | URL 协议无法解析，数据源初始化失败 |
| `sharding-core` | `rules` 下的 `!SHARDING` 与 `INLINE` 算法 | YAML 标签无法识别 |
| `infra-data-source-pool-hikari` | `dataSourceClassName: com.zaxxer.hikari.HikariDataSource` | 连接池类型不被支持 |
| `jdbc-dialect-mysql` | `driverClassName: com.mysql.cj.jdbc.Driver` 及 SQL 改写 | 方言缺失，改写/分页行为异常 |
| `standalone-mode-core` + `repository-memory` | `mode.type: Standalone` + `repository.type: Memory` | 模式或仓库类型找不到 |
| `authority-simple` | 驱动初始化权限提供者 | 需要权限装配时失败 |
| `broadcast-core` | `!BROADCAST` 下的 `t_dict` | 广播规则标签无法识别 |
| `readwrite-splitting-core` | `!READWRITE_SPLITTING` 下的 `rw_ds` | 读写分离规则标签无法识别 |

## 3. Driver 与 URL：让 Spring Boot 无感接入

`application.yml` 全文只有 6 行：

```yaml
spring:
  application:
    name: horizontalTable
  datasource:
    driver-class-name: org.apache.shardingsphere.driver.ShardingSphereDriver
    url: jdbc:shardingsphere:classpath:sharding.yml
```

应用侧仍然只拿到一个标准 `DataSource`，`JdbcTemplate` 完全不知道分片存在。`jdbc:shardingsphere:` 是协议前缀，`classpath:sharding.yml` 由 `shardingsphere-infra-url-classpath` 插件从类路径加载配置，因此 `sharding.yml` 放在 `src/main/resources` 即可，不需要绝对路径或注册中心。

:::tip 为什么不连真实数据库 URL
真实库的 5 个 JDBC URL 全部写在 `sharding.yml` 的 `dataSources` 里。应用只认一个逻辑数据源，这正是 JDBC 层分片的接入形态：对 ORM 透明，无需改 SQL。
:::

## 4. `sharding.yml` 全景

顶层只有 `mode` / `dataSources` / `rules` / `props` 四块；`rules` 下并排三类规则（`!SHARDING` / `!BROADCAST` / `!READWRITE_SPLITTING`），合起来构成完整配置。

| 块 | 关键项 | 作用 |
|---|---|---|
| `mode` | `type: Standalone`、`repository.type: Memory` | 元数据与治理配置存在本机内存 |
| `dataSources` | `m1` / `m2` / `m3` / `master` / `slave` | 5 个物理 Hikari 数据源 |
| `rules` | `tables`、`shardingAlgorithms`、`keyGenerators` 等 | 分片、广播、读写分离三类规则 |
| `props` | `sql-show: true` | 打印逻辑 SQL 与真实 SQL |

五个物理数据源的落点：

| 名称 | 地址 | 用途 |
|---|---|---|
| `m1` | `127.0.0.1:3307/sharding-order-1` | 订单分片库 1 |
| `m2` | `127.0.0.1:3307/sharding-order-2` | 订单分片库 2 |
| `m3` | `127.0.0.1:3307/sharding-user` | 垂直分库，用户表单节点 |
| `master` | `127.0.0.1:3309/rw_test` | 读写组写库 |
| `slave` | `127.0.0.1:3310/rw_test` | 读写组读库 |

:::warning `Standalone + Memory` 只适合 demo
进程重启后元数据丢失，多个应用实例之间无法共享规则。生产应换成 `Cluster` 模式 + ZooKeeper / Nacos 等持久化仓库；否则配置漂移和扩容时的规则不一致无从追溯。
:::

`props.sql-show: true` 是理解路由最快的手段：控制台会同时打印应用发出的逻辑 SQL 与改写后的真实 SQL（含目标数据源）。例如 `selectByUserId` 会看到 1 条逻辑 SQL 对应 1 个库上 2 张表的 UNION ALL；对比 [分片规则](02-sharding-rules.md) 里的三个查询注释效果最好。

## 5. 启动链路

```mermaid
sequenceDiagram
    participant App as HorizontalTableApplication
    participant Boot as Spring Boot 自动配置
    participant Drv as ShardingSphereDriver
    participant Cfg as sharding.yml
    participant JS as JdbcTemplate
    participant DB as MySQL 3307/3309/3310

    App->>Boot: @SpringBootApplication 启动
    Boot->>Drv: 读取 datasource.url / driver-class-name
    Drv->>Cfg: classpath 加载 mode/dataSources/rules/props
    Cfg-->>Drv: 构建逻辑数据源与规则
    Boot->>JS: 注入单数据源的 JdbcTemplate
    JS->>Drv: 逻辑 SQL（如 SELECT ... FROM t_order）
    Drv->>Drv: 解析 → 路由 → 改写 → 执行 → 归并
    Drv->>DB: 真实 SQL 到 m1/m2/m3/master/slave
    DB-->>Drv: 多结果集
    Drv-->>JS: 单一结果集
```

## 6. 起一个最小 demo 的步骤

| 步骤 | 动作 |
|---|---|
| 1 | 在 `libs.versions.toml` 确认 `sharding-jdbc = "5.5.3"`，按第 1 节引入全部 optional 插件 |
| 2 | `application.yml` 换成 `ShardingSphereDriver` + `jdbc:shardingsphere:classpath:sharding.yml` |
| 3 | 新建 `sharding.yml`，先只写 `mode` + 一个 `dataSources` + `!SHARDING` 单表规则 |
| 4 | 启动 MySQL 并执行 `sharind.sql` 建库建表，确认 `actualDataNodes` 与物理表一致 |
| 5 | 写 DAO（`JdbcTemplate` + final 注入）并用 `@SpringBootTest` 跑通增删改查 |
| 6 | 打开 `props.sql-show: true`，对照逻辑 SQL 与真实 SQL 验证路由 |

原工程用一个 `@SpringBootApplication` 空启动类 + 4 个 DAO + 5 个测试类完成演示，没有 Service 与 Controller。

## 7. 工程规范补齐清单

| 现状 | 规范做法 |
|---|---|
| DAO 用 `@RequiredArgsConstructor` + `private final JdbcTemplate` | 已符合，保持 |
| 测试用 `@Resource` 字段注入（`OrderDaoTest` 等 5 个类） | 改为构造器注入，与生产代码一致；`@Resource` 字段注入不符合规范 |
| Controller 缺失 | 补 Controller，由 `common-web-spring-boot-starter` 的 `ResponseBodyAdvice` 统一包装 `ApiResult`，不手写包装 |
| 字符串字面量散落（`ORDER_` 前缀等） | 提取 `private static final String` 常量 |
| 无枚举 | 状态字段建 `IEnum` 枚举，避免魔法值 |
| 无 DTO 转换 | 引入 MapStruct + `lombok-mapstruct-binding` 做实体/DTO 映射 |
| 无链路追踪 | 引入 `common-trace-spring-boot-starter`，把 traceId 写入 MDC |
| DDL 由 Docker entrypoint 执行 | 迁到 Flyway：`flyway-core` + `flyway-mysql`，脚本放 `db/migration`，独立 history 表 |

:::warning DDL 不受版本控制是当前最大工程风险
`sharind.sql` 只在容器初始化时跑一次，改表结构要重建数据卷或手工执行 SQL。分片数一改就要同时改 `actualDataNodes`、物理表与算法表达式，Flyway 的幂等脚本与版本号是唯一可靠的回滚依据。
:::

## 8. 导航

- 分片规则与路由实测：[水平分库分表](02-sharding-rules.md)。
- 其他场景：[垂直分库与广播表](03-vertical-and-broadcast.md)、[读写分离](04-readwrite-splitting.md)。
- 前置术语：[核心概念](../01-fundamentals/02-core-concepts.md)。
- 后续原理：[执行五步链路](../03-principles/01-execution-flow.md)。

---
sidebar_position: 2
title: HikariCP
description: HikariCP 连接池的配置、生命周期、事务、超时、泄漏检测、JMX 与 Spring Boot 集成
---

# HikariCP

HikariCP 是一个轻量、高性能的 JDBC 连接池。Spring Boot 在 classpath 存在 HikariCP 时会优先用它创建数据源。

本文对应 `java-lab/dataAccess/hikari-demo`，使用 Java 21、HikariCP 6.3.3 和 H2 完成可运行验证；参数默认值按 **6.3.3** 说明，升级版本后需要重新核对。

## 1. 先建立 mental model

```mermaid
flowchart LR
    A[业务线程] -->|getConnection| H[HikariDataSource]
    H -->|优先借空闲连接| B[ConcurrentBag]
    H -->|不足且未达上限| N[创建物理连接]
    N --> D[(数据库)]
    B -->|返回代理连接| A
    A -->|close 归还| B
    H -->|housekeeping 保活与回收| B
```

需要分清三个对象：

| 对象 | 作用 | 关闭意味着什么 |
| --- | --- | --- |
| 物理连接 | 与数据库建立的真实 socket/session | 数据库侧连接被销毁 |
| Hikari 代理连接 | 业务代码借出的逻辑连接，跟踪借出状态 | 归还连接池，不是销毁物理连接 |
| `HikariDataSource` | 连接池本身，实现 `DataSource` | 关闭整个池及池内连接 |

最常见的事故是业务查询完没有关闭 `Connection`，导致连接一直处于 active，最终池耗尽。

## 2. 最小可用示例

```java
HikariConfig config = new HikariConfig();
config.setPoolName("order-db");
config.setJdbcUrl("jdbc:postgresql://127.0.0.1:5432/java_lab");
config.setUsername("jasper");
config.setPassword("passwd");
config.setMaximumPoolSize(10);
config.setMinimumIdle(2);
config.setConnectionTimeout(30_000);

try (HikariDataSource dataSource = new HikariDataSource(config)) {
    try (Connection connection = dataSource.getConnection();
         Statement statement = connection.createStatement();
         ResultSet resultSet = statement.executeQuery("SELECT 1")) {
        resultSet.next();
        System.out.println(resultSet.getInt(1));
    }
}
```

实际应用中，`HikariDataSource` 通常是单例 Bean，在应用关闭时销毁，**不要每次查询都新建/关闭连接池**。

资源关闭顺序也很重要：先关 `ResultSet`、`Statement`、`Connection`，最后在应用退出时关 `HikariDataSource`。优先使用 try-with-resources。

## 3. 核心配置速查

以下默认值来自 HikariCP 6.3.3。

| 参数 | 默认值 | 作用与注意点 |
| --- | --- | --- |
| `maximumPoolSize` | `10` | 池内物理连接上限，不是越大越好 |
| `minimumIdle` | 校验后默认等于 `maximumPoolSize` | 最小空闲连接数；等于最大池大小时为固定大小池 |
| `connectionTimeout` | `30000ms` | 借连接最长等待时间；最小值 `250ms`，`0` 表示无限等待 |
| `idleTimeout` | `600000ms` | 空闲连接回收时间；`0` 表示不因空闲回收；固定大小池下不生效 |
| `maxLifetime` | `1800000ms` | 物理连接最大寿命；`0` 表示不按寿命淘汰；小于 `30s` 会被重置 |
| `keepaliveTime` | `120000ms` | 定期检查空闲连接保活；`0` 关闭；启用时不小于 `30s` 且小于 `maxLifetime` |
| `validationTimeout` | `5000ms` | 连接有效性校验超时；最小 `250ms`，建议小于 `connectionTimeout` |
| `initializationFailTimeout` | `1ms` | 大于 `0` 启动时获取连接并 fail-fast；`0` 后台重试；小于 `0` 跳过启动检查 |
| `leakDetectionThreshold` | `0` | 借出超过阈值打印借用堆栈；启用时不小于 `2000ms` 且不超过 `maxLifetime` |
| `connectionTestQuery` | `null` | 健康检查 SQL；支持 JDBC4 的驱动通常不需要，优先使用 `isValid()` |
| `connectionInitSql` | `null` | 每个新物理连接创建后执行的 SQL，不是每次借出都执行 |
| `autoCommit` | `true` | 新连接和归还后的自动提交状态 |
| `transactionIsolation` | 驱动默认值 | 连接隔离级别，归还时恢复配置值 |
| `readOnly` | `false` | 新连接的只读状态，归还时恢复配置值 |
| `catalog` / `schema` | `null` | 新连接的 catalog/schema，归还时恢复配置值 |
| `poolName` | 自动生成 | 日志、JMX、指标中的池名称，生产环境建议显式设置 |
| `registerMbeans` | `false` | 是否注册 JMX MBean |
| `allowPoolSuspension` | `false` | 是否允许通过 MXBean 挂起/恢复池 |
| `dataSourceProperties` | 空 | 驱动专属参数，例如驱动层 socket、SSL、 prepared statement 配置 |

> HikariCP 6.3.3 源码中的 `keepaliveTime` 默认值是 2 分钟；一些旧版本文档写的是 0。以实际依赖版本为准。

### 三种“时间”不要混淆

- `idleTimeout`：连接空闲多久后可以被回收。
- `maxLifetime`：连接最多存活多久，即使一直有人用，到时也会在归还后淘汰。
- `keepaliveTime`：每隔多久检查一次**空闲**连接，避免被数据库或负载均衡器提前断开。

`maxLifetime` 应明显小于数据库、代理、防火墙的空闲连接超时，否则可能出现“连接已被中间设备掐断，但 Hikari 还不知道”。

## 4. 数据源方式怎么选

Hikari 支持三种基础配置方式：

1. `setJdbcUrl(...)`：最常用，通过 JDBC URL 驱动连接。
2. `setDriverClassName(...)`：仅在需要显式指定驱动类时使用；类不存在会直接抛 `RuntimeException`。
3. `setDataSourceClassName(...)` / `setDataSource(...)`：使用第三方 `DataSource`，例如容器管理数据源。

不要同时随意设置多种互斥方式。普通 JDBC4 驱动会自动通过 SPI 注册，通常不需要 `Class.forName(...)`。

## 5. 连接复用与关闭语义

业务代码：

```java
try (Connection connection = dataSource.getConnection()) {
    // 使用 connection
}
```

这里的 `connection.close()` 会：

1. 取消泄漏检测任务；
2. 把连接标记为空闲；
3. 按 dirty bits 重置 `autoCommit`、`readOnly`、隔离级别、catalog、schema、network timeout 等状态；
4. 将连接放回池中供其他线程复用。

`java-lab` 的 `shouldReuseReturnedConnection` 使用单连接池和 H2 `SESSION_ID` 验证：两次借出得到相同 session，且池指标保持 `total=1, idle=1`。

注意：Hikari 不会帮你重置所有会话状态。临时表、用户变量、会话级 SET、某些驱动缓存仍需业务代码显式清理。

## 6. 事务：必须自己收尾

```java
try (Connection connection = dataSource.getConnection()) {
    connection.setAutoCommit(false);
    try {
        // 多条 SQL
        connection.commit();
    } catch (SQLException e) {
        connection.rollback();
        throw e;
    }
}
```

必会结论：

- 不要把 `autoCommit` 配置当作业务事务管理。
- 返回连接前必须明确 commit 或 rollback，不要依赖连接池自动回滚。
- 归还时 Hikari 会恢复 `autoCommit` 等状态，但未完成事务可能产生非预期结果。
- Spring 中通常交给 `@Transactional` / `TransactionTemplate` 管理，不要重复手工控制。

示例 `shouldCommitAndRollbackExplicitly` 验证 rollback 后行数为 0，commit 后行数为 1；`shouldResetConnectionStateBeforeReuse` 验证状态重置。

## 7. 池大小与容量规划

一个粗略估算方式是 Little's Law：

```text
所需并发连接 ≈ QPS × 单次 SQL 平均耗时（秒）
```

例如 1000 QPS、平均 20ms，理论同时在执行的 SQL 约为 20 个，再根据峰值和余量调整。它只是起点，不是最终答案。

实际容量还受以下因素影响：

- 数据库 CPU、磁盘 IO、锁竞争和最大连接数；
- 单个 SQL 的复杂度与执行计划；
- 应用实例数：所有实例的池上限之和不能超过数据库承载能力；
- 连接创建成本、网络 RTT、连接池等待时间；
- 批处理、长事务、报表等特殊流量。

推荐步骤：

1. 从较小池开始，例如每实例 5～10。
2. 压测时观察 active、idle、pending/waiting、acquire 耗时和 timeout。
3. 同时观察数据库 CPU、IO、锁等待和慢 SQL。
4. 如果 active 长期接近上限且数据库仍有余量，再逐步增加。
5. 如果获取连接经常超时但数据库很闲，优先排查连接泄漏、长事务和慢 SQL。

**不要把“借连接超时”简单当成“连接池不够大”。** 超时是一种背压保护。

## 8. 池耗尽、等待与异常

当所有连接都在使用，新的 `getConnection()` 会等待，最多等待 `connectionTimeout`。超时后 HikariCP 6.3.3 抛：

```text
SQLTransientConnectionException:
Connection is not available, request timed out after ...
```

示例使用 `maximumPoolSize=1`，持有唯一连接后再次借出，约 500ms 后超时，并打印：

```text
total=1, active=1, idle=0
```

需要区分：

- `connectionTimeout`：获取连接超时。
- `validationTimeout`：连接健康检查超时。
- SQL/Statement timeout：SQL 执行超时，通常由驱动或 `Statement.setQueryTimeout` 控制。

挂起池是特殊情况：`allowPoolSuspension=true` 后调用 `suspendPool()`，新的借连接请求会**无超时阻塞**，直到 `resumePool()`。它适合维护窗口，不适合普通限流。

## 9. 泄漏检测

```java
config.setLeakDetectionThreshold(2_000);
```

连接借出超过 2 秒未关闭时，会打印：

```text
Connection leak detection triggered ...
Apparent connection leak detected
```

必须记住：

- 它只打印**借用时的线程和堆栈**；
- 它不会自动关闭连接；
- 生产环境通常关闭或设置一个远大于正常借用时间的阈值，因为调度抖动可能误报；
- 修复方式是找到堆栈对应的代码路径，补上 try-with-resources。

`runHikariDemo` 故意持有 2.2 秒，因此这段 WARN 是预期输出。

## 10. JMX 与监控指标

开启 JMX：

```java
config.setRegisterMbeans(true);
```

主要 MBean：

```text
com.zaxxer.hikari:type=PoolConfig (<poolName>)
com.zaxxer.hikari:type=Pool (<poolName>)
```

`HikariPoolMXBean` 常用指标：

| 方法 | 含义 |
| --- | --- |
| `getTotalConnections()` | 当前物理连接总数 |
| `getActiveConnections()` | 正在被业务借出的连接数 |
| `getIdleConnections()` | 当前空闲连接数 |
| `getThreadsAwaitingConnection()` | 正在等待连接的线程数 |
| `softEvictConnections()` | 驱逐空闲连接，并标记 active 连接归还后驱逐 |
| `suspendPool()` / `resumePool()` | 挂起/恢复，需 `allowPoolSuspension=true` |

这些计数是瞬时值，连续调用时 `active + idle` 不一定严格等于 `total`。

Spring Boot + Micrometer 常见指标：

```text
hikaricp.connections.active
hikaricp.connections.idle
hikaricp.connections.pending
hikaricp.connections.max
hikaricp.connections.min
hikaricp.connections.acquire
hikaricp.connections.creation
hikaricp.connections.usage
```

Prometheus 中通常转换为下划线格式，例如 `hikaricp_connections_active`。

告警优先看：

- active 长期接近 max；
- pending/waiting 持续大于 0；
- acquire p95/p99 明显升高；
- timeout 计数持续增长；
- idle 长期为 0 且 active 很低，可能是连接被快速驱逐或创建失败。

## 11. Spring Boot 集成

引入 `spring-boot-starter-jdbc` 后，HikariCP 通常由 Boot 自动配置，不需要手动 `new HikariDataSource()`。

```yaml
spring:
  datasource:
    url: jdbc:postgresql://127.0.0.1:5432/java_lab
    username: jasper
    password: passwd
    hikari:
      pool-name: order-db
      maximum-pool-size: 10
      minimum-idle: 2
      connection-timeout: 30000
      idle-timeout: 600000
      max-lifetime: 1800000
      keepalive-time: 120000
      validation-timeout: 5000
      initialization-fail-timeout: 1
      leak-detection-threshold: 0
      auto-commit: true
      register-mbeans: true
      data-source-properties:
        # 这里放驱动专属参数，不是连接池参数
```

常见绑定关系：

| Spring Boot 属性 | Hikari API |
| --- | --- |
| `spring.datasource.url` | `setJdbcUrl` |
| `spring.datasource.username` | `setUsername` |
| `spring.datasource.password` | `setPassword` |
| `spring.datasource.hikari.maximum-pool-size` | `setMaximumPoolSize` |
| `spring.datasource.hikari.minimum-idle` | `setMinimumIdle` |
| `spring.datasource.hikari.connection-timeout` | `setConnectionTimeout` |
| `spring.datasource.hikari.connection-test-query` | `setConnectionTestQuery` |
| `spring.datasource.hikari.data-source-properties.*` | `addDataSourceProperty` |

需要 Actuator 指标时引入 `spring-boot-starter-actuator`；需要 Prometheus 时再引入对应 registry。常见端点：

```text
/actuator/metrics/hikaricp.connections.active
/actuator/prometheus
```

生产环境不要把密码写进版本库，使用环境变量或配置中心；不要开放公开的 Actuator 管理端点。

## 12. 生命周期与故障处理

启动阶段：

1. 读取 `HikariConfig` 并校验参数；
2. 创建 `HikariPool`、连接袋、housekeeping 线程；
3. 根据 `initializationFailTimeout` 获取初始连接；
4. 逐步填充到 `minimumIdle`；
5. 注册 JMX 或关闭 metrics。

运行阶段：

- 借出时优先复用空闲连接；
- 不足时在不超过 `maximumPoolSize` 的前提下创建；
- 超过上限则等待，直到归还或 `connectionTimeout` 超时；
- housekeeping 负责保活、空闲回收、最大寿命淘汰和补齐连接。

关闭阶段：

- `HikariDataSource.close()` 停止创建新连接；
- 关闭空闲连接并处理 active 连接；
- 注销 JMX、关闭 metrics 和后台线程。

数据库短暂不可用时，`initializationFailTimeout > 0` 会让应用启动直接失败。是否保留 fail-fast 取决于部署策略：核心数据库通常应 fail-fast，避免应用“启动成功但完全不可用”。

## 13. 常见坑

1. **把 `minimumIdle` 当成预热后固定数量**：它是维护的下限，高峰过去后可以保留更多连接，直到 `idleTimeout` 回收。
2. **固定池还配置 `idleTimeout`**：`minimumIdle == maximumPoolSize` 时该参数没有效果。
3. **`maxLifetime` 小于 30 秒**：HikariCP 6.3.3 会告警并恢复默认 30 分钟。
4. **`keepaliveTime` 太小或大于等于 `maxLifetime`**：会被禁用。
5. **以为 `Connection.close()` 会关闭数据库连接**：它只是归还代理连接。
6. **依赖池自动回滚**：业务事务必须显式收尾。
7. **超时就是数据库慢**：也可能是连接泄漏、长事务、池太小或连接创建失败。
8. **每个请求 new 一个池**：连接池初始化和维护成本会抵消复用收益。
9. **盲目加大池**：数据库可能先被连接数和并发压垮。
10. **忽略多实例总连接数**：单实例不超限不代表整个集群不超限。

## 14. 面试高频问答

### `minimumIdle` 和 `maximumPoolSize` 有什么区别？

`minimumIdle` 是希望保留的空闲连接下限，`maximumPoolSize` 是物理连接硬上限。默认两者相等，形成固定大小池；设置更小的 `minimumIdle` 才能让空闲连接按 `idleTimeout` 收缩。

### `idleTimeout`、`maxLifetime`、`keepaliveTime` 有什么区别？

分别回答“空闲多久回收”“最多活多久”“空闲连接多久检查一次保活”。

### `connectionTimeout` 和 `validationTimeout` 有什么区别？

前者是业务线程等待借连接的时间；后者是判断连接是否有效时允许的校验时间。

### 为什么连接 close 后还能复用？

业务拿到的是 Hikari 代理连接，close 会触发归还和状态重置，不会关闭底层物理连接。

### 连接泄漏检测会自动关闭连接吗？

不会，只打印借用堆栈，需要开发者修复未关闭连接的代码。

### 连接池是不是越大越好？

不是。池过大会增加数据库连接、内存和上下文切换成本；应依据数据库容量、SQL 耗时、并发和压测结果确定。

### HikariCP 和 Druid 怎么选？

HikariCP 侧重轻量和连接借出性能，适合作为通用高性能池；Druid 提供更丰富的监控、SQL 统计和防护能力。选型看团队对性能、监控和运维能力的要求，不要只看 benchmark。

## 15. 在 java-lab 中验证

```bash
./gradlew :dataAccess:hikari-demo:runHikariDemo
./gradlew :dataAccess:hikari-demo:test
./gradlew :dataAccess:hikari-demo:build
```

核心测试覆盖：

- 6.3.3 默认值；
- 连接复用；
- autoCommit/readOnly/isolation 重置；
- commit/rollback；
- 池耗尽超时；
- 启动 fail-fast；
- `connectionInitSql`；
- 软驱逐与挂起/恢复；
- JMX 注册；
- 关闭后拒绝借连接。

真实 PostgreSQL 入口：

```bash
./gradlew :dataAccess:hikari-demo:runHikariPostgres
```

它会先通过公共 `LabDatabase.migrateJdbc()` 执行 Flyway，再创建 HikariCP 池并查询 `current_database()`、`current_schema()` 和 `public.sys_user` 行数。

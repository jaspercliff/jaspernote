# Quartz

Quartz 是 Java 生态最成熟的作业调度框架：把「做什么」（Job）与「什么时候做」（Trigger）解耦，由 Scheduler 统一注册、触发与监控。本系列按「任务定义 → 触发计划 → 生命周期监听」组织，示例统一取自 `java-lab` 的 `spring-boot/spring-boot-starter-quartz-demo` 模块（`com.jasper.quartz.*`，支持 RAM 与 JDBC 双模式）。

> 版本：Quartz 2.5.x / Spring Boot 3.5.x。源码位置：`/Users/jasper/code/java/person/java-lab/spring-boot/spring-boot-starter-quartz-demo`。Spring Boot 示例遵循工程规范：常量集中定义、`@RequiredArgsConstructor` + final 注入、枚举实现 `IEnum`、MapStruct 转换、全局 `ApiResult` 包装、`common-trace-spring-boot-starter`。

## 一、笔记索引

| 主题 | 核心内容 |
|---|---|
| [job](job.md) | Job / JobDetail / JobDataMap / Scheduler 四者关系、异常语义、并发与持久化注解、Spring 注入、声明式与编程式注册、工程规范、排错清单 |
| [trigger](trigger.md) | SimpleTrigger 的间隔与次数、Cron 表达式（6/7 段、日与周互斥、`L`/`W`/`#`、时区）、CalendarIntervalTrigger、misfire 策略 |
| [listener](listener.md) | JobListener / TriggerListener / SchedulerListener 的监听体系 |

## 二、一次触发的完整链路

```mermaid
sequenceDiagram
    participant S as Scheduler
    participant JS as JobStore
    participant TP as 线程池
    participant JF as SpringBeanJobFactory
    participant J as Job.execute

    S->>JS: 读取到期的 Trigger
    JS-->>S: Trigger + JobDetail
    S->>TP: 提交触发请求
    TP->>JF: createJobInstance(bundle)
    JF-->>TP: Spring 管理的 Job 实例（依赖已注入）
    TP->>J: execute(JobExecutionContext)
    J-->>S: setResult / JobExecutionException
    S->>JS: 更新 nextFireTime / misfire 状态
```

## 三、选型速查

| 问题 | 答案 |
|---|---|
| 简单的固定间隔任务，还要引入 Quartz 吗？ | 单节点、无持久化需求时 `@Scheduled` 更轻；需要持久化、集群、动态增删改、misfire 策略时才用 Quartz |
| RAMJobStore 与 JDBCJobStore 怎么选？ | 本地学习/单测用 RAM（重启即丢）；生产持久化与集群用 JDBC，节点间时钟必须 NTP 同步 |
| `requestRecovery(true)` 一定生效吗？ | 不，仅在 JDBC + 集群模式下生效，且 Job 必须可重入、幂等 |
| 为什么 Job 字段不能存状态？ | 每次触发都 new 实例，状态要放 JobDataMap（配合 `@PersistJobDataAfterExecution`）或数据库 |
| Cron 与 Linux crontab 有什么区别？ | Quartz 是 6/7 段（含秒），日与周必须有一个为 `?`，周字段 `1=周日 … 7=周六`，且必须显式指定时区 |

## 四、生产注意点

1. **幂等是底线**：misfire、故障恢复、集群重试都可能造成重复执行，用业务唯一键/状态机兜底；
2. **不要当消息队列**：Quartz 不保证 exactly-once，也不适合高吞吐；
3. **时区显式化**：Cron 一律 `inTimeZone`，集群节点 NTP 对时；
4. **表结构交给 Flyway**：`QRTZ_*` 表用迁移脚本管理，生产关闭 `initialize-schema=always`；
5. **监控最低集**：成功/失败次数与耗时、misfire 次数、`QRTZ_FIRED_TRIGGERS` 长时间未完成任务、`QRTZ_SCHEDULER_STATE` 节点心跳。

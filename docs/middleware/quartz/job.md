# Job 与 JobDetail：任务定义核心

Quartz 把「做什么」「什么时候做」「谁来调度」拆成三个对象：`JobDetail` 描述任务本身，`Trigger` 描述触发计划，`Scheduler` 负责注册与执行。真正被执行的业务代码只是 `Job` 接口的一个 `execute()` 实现——理解这层分离，才不会把业务状态塞进 Job 类字段里。

> 版本：Quartz 2.5.x（Spring Boot 3.5.x 的 `spring-boot-starter-quartz`）。所有示例代码取自 `java-lab` 的 `spring-boot/spring-boot-starter-quartz-demo` 模块（`com.jasper.quartz.*`，内存/JDBC 双模式、PostgreSQL/MySQL 表结构、Flyway 迁移）。Spring Boot 示例遵循工程规范：常量集中定义、`@RequiredArgsConstructor` + final 注入、枚举实现 `com.jasper.api.IEnum`、MapStruct 转换、全局 `ApiResult` 包装、`common-trace-spring-boot-starter`。

## 一、四个对象的关系

![Quartz 核心对象关系](assets/quartz-core-objects.svg)

| 对象 | 回答的问题 | 生命周期 |
|---|---|---|
| `Job` | 做什么（`execute()`） | 每次触发新建一个实例，执行完即丢弃 |
| `JobDetail` | 谁、用什么数据做（JobKey + JobDataMap） | 注册到 JobStore，JDBC 模式重启后仍存在 |
| `Trigger` | 什么时候做（schedule + misfire） | 依附于 JobDetail，一个 JobDetail 可绑多个 Trigger |
| `Scheduler` | 谁来调度（注册、暂停、触发、中断） | 应用级单例，对接 JobStore + 线程池 |

一个任务的定义与触发是两段式注册：

```java
JobDetail job = JobBuilder.newJob(CounterJob.class)
        .withIdentity(JOB_NAME, GROUP)
        .usingJobData(KEY_COUNT, INITIAL_COUNT)
        .build();

Trigger trigger = TriggerBuilder.newTrigger()
        .withIdentity(TRIGGER_NAME, GROUP)
        .forJob(job)
        .withSchedule(SimpleScheduleBuilder.simpleSchedule()
                .withIntervalInSeconds(INTERVAL_SECONDS)
                .repeatForever())
        .build();

scheduler.scheduleJob(job, trigger);
```

> 常量 `JOB_NAME` / `GROUP` / `KEY_COUNT` 等应集中在常量类中定义，不要在业务代码里散落字符串字面量。

:::caution 无状态是硬约束
Quartz 每次触发都会**重新 new 一个 Job 实例**，所以 Job 类的字段不能用来保存跨执行状态。要保存状态就写进 `JobDataMap` 并配合 `@PersistJobDataAfterExecution`，或者落到数据库。
:::

## 二、Job：业务入口与异常语义

`execute(JobExecutionContext)` 是唯一入口。上下文提供三类关键信息：

- **身份**：`getJobDetail().getKey()` = name + group，全局唯一；
- **数据**：`getMergedJobDataMap()` 合并 JobDetail 与 Trigger 的 JobDataMap，同名 key **Trigger 优先**；
- **时间**：`fireTime`（实际开始）、`scheduledFireTime`（计划时间，misfire 时与前者差异明显）、`nextFireTime`（下次计划）、`isRecovering()`（故障恢复重放）。

失败处理通过 `JobExecutionException` 表达，不要吞异常：

```java
public class ReportJob implements Job {

    private static final String KEY_REPORT_NAME = "reportName";
    private static final String MSG_REPORT_FAILED = "报表生成失败";

    private final ReportService reportService;

    public ReportJob(ReportService reportService) {
        this.reportService = reportService;
    }

    @Override
    public void execute(JobExecutionContext context) throws JobExecutionException {
        try {
            reportService.generate(context.getMergedJobDataMap().getString(KEY_REPORT_NAME));
        } catch (Exception ex) {
            // 第二个参数 refireImmediately：true = 立即重跑，false = 等下一次计划触发
            throw new JobExecutionException(MSG_REPORT_FAILED, ex, false);
        }
    }
}
```

`refireImmediately = true` 要非常小心：失败原因未消除时会形成**紧密重试循环**，打满线程池。需要重试应走延迟队列或独立重试 Job，不要在 Job 里 `while(true)`。

## 三、JobDetail：身份、durable 与恢复

| 方法 | 含义 | 实战要点 |
|---|---|---|
| `withIdentity(name, group)` | JobKey | group 用于分组管理、批量暂停、Listener 匹配 |
| `storeDurably()` | 无 Trigger 也保留 | 手动触发的 Job 必须加上，否则 `addJob` 直接报错 `Jobs added with no trigger must be durable.` |
| `requestRecovery(true)` | 节点崩溃后由其他节点恢复执行 | 只在 **JDBC + 集群** 模式生效，且 Job 必须幂等 |
| `usingJobData(...)` | 初始参数 | 只放标识类数据（ID、路径、开关），大对象放数据库 |
| `withDescription(...)` | 说明 | 管理端展示，排障时很有用 |

注册时机用 `ApplicationRunner` 而不是 `@PostConstruct`：此时 Scheduler、DataSource、Listener 都已就绪，任务配置错误可以直接让启动失败。JDBC 模式重启后任务仍在，注册前要用 `checkExists()` 幂等判断，否则抛 `ObjectAlreadyExistsException`。

## 四、JobDataMap：参数传递的两个坑

**坑一：类型与序列化。** JDBC 模式下 `useProperties=false`（默认）时 JobDataMap 以 Java 序列化 BLOB 存储，值**必须实现 `Serializable`**；`useProperties=true` 时用字符串 Properties 存储，值只能是 String，但可规避反序列化漏洞。生产优先 `useProperties=true`，复杂对象序列化成 JSON 字符串，JobDataMap 只存 ID。

**坑二：改了不生效。** 在 `execute()` 里修改 JobDataMap 后，默认只在本次执行内有效。要写回 JobStore 必须加 `@PersistJobDataAfterExecution`：

```java
@Slf4j
@DisallowConcurrentExecution
@PersistJobDataAfterExecution
public class CounterJob implements Job {

    private static final String KEY_COUNT = "count";

    @Override
    public void execute(JobExecutionContext context) {
        JobDataMap data = context.getJobDetail().getJobDataMap();
        int next = Integer.parseInt(data.getString(KEY_COUNT)) + 1;
        data.put(KEY_COUNT, String.valueOf(next));
        context.setResult(next);
    }
}
```

`@DisallowConcurrentExecution` 约束的是 **JobKey 而不是 Job 类**：同一 JobKey 串行执行，不同 group 的同名 Job 仍可并发。「读 → 加 → 写回」不是原子操作，所以这两个注解通常成对出现，否则并发下计数会丢。

## 五、Spring 集成：Job 里的依赖注入

Quartz 默认用自己的 `JobFactory` 反射 new 实例，不经过 Spring，字段注入会是 null。Spring Boot 的 `QuartzAutoConfiguration` 默认换成 `SpringBeanJobFactory`，它内部走 `AutowireCapableBeanFactory#createBean(...)`，因此构造器注入、字段注入、`@Value` 都可用。

:::tip 替换 JobFactory 的坑
自定义 JobFactory 若继承 `SpringBeanJobFactory`，必须在构造器里调用 `setApplicationContext(applicationContext)`，否则注入能力丢失。通过 `SchedulerFactoryBeanCustomizer` 在 Scheduler 创建前设置才能生效。
:::

```java
@Slf4j
public class TracingJobFactory extends SpringBeanJobFactory {

    public TracingJobFactory(ApplicationContext applicationContext) {
        // 关键：交给 SpringBeanJobFactory，后续 createBean 才能注入
        setApplicationContext(applicationContext);
    }

    @Override
    protected Object createJobInstance(TriggerFiredBundle bundle) throws Exception {
        Object job = super.createJobInstance(bundle);
        log.debug("创建 Job 实例：class={} jobKey={}",
                job.getClass().getName(), bundle.getJobDetail().getKey());
        return job;
    }
}
```

脱离 Spring 单独使用 Quartz 时，Job 必须有无参构造，且只能通过 JobDataMap 传数据。

## 六、声明式与编程式注册

```mermaid
flowchart LR
    A["固定任务<br/>@Bean JobDetail/Trigger"] -->|"ObjectProvider 收集"| S["SchedulerFactoryBean"]
    B["动态任务<br/>Scheduler API"] -->|"ApplicationRunner / REST"| S
    S --> R["JobStore<br/>RAM 或 JDBC"]
    R --> T["线程池取 Trigger"]
    T --> J["SpringBeanJobFactory<br/>创建 Job 并注入"]
    J --> X["execute()"]
```

| 方式 | 适合场景 | 注意点 |
|---|---|---|
| 声明式 `@Bean` | 系统内置、随代码发布的固定任务 | JDBC 下同名 Job 已存在会抛异常，设 `overwrite-existing-jobs=true` |
| 编程式 `Scheduler` API | 后台动态配置的任务 | 用 `checkExists()` 做幂等；Job 内不要反向调 API 改同一 Scheduler 元数据 |

## 七、工程规范落地

示例模块遵循统一工程约定，Quartz 相关组件也不例外：

```kotlin
// build.gradle.kts：starter 与工程内 common 组件
implementation("org.springframework.boot:spring-boot-starter-quartz")
implementation(project(":spring-boot:common-trace-spring-boot-starter"))
```

- **常量集中**：JobKey、group、JobDataMap key、cron 表达式一律提到常量类/枚举，业务方法里不出现裸字符串；
- **注入方式**：Service / Controller / Job 统一 `@RequiredArgsConstructor` + `private final` 字段；
- **枚举**：`MisfirePolicy`、`TriggerType` 实现 `com.jasper.api.IEnum<String>`，提供 `getValue()` 与 `parse()`，按 Trigger 类型翻译成对应 `ScheduleBuilder` 方法，类型不支持时抛明确异常；
- **对象转换**：`JobDetail` / `Trigger` → `JobView` / `TriggerView` 用 MapStruct `@Mapper(componentModel = "spring")`，不用 BeanUtils；
- **响应包装**：Controller 直接返回 DTO / `Map`，由 `common-web` 的全局 `ResponseBodyAdvice` 统一包装 `ApiResult`，trace starter 把 traceId 写入 MDC 供 `%X{traceId}` 读取；
- **脚本管理**：`QRTZ_*` 表用 Flyway 迁移脚本（`db/migration/V*.sql`）初始化，生产不要开 `spring.quartz.jdbc.initialize-schema=always`。
 
:::caution 动态任务的 jobClass 白名单
管理端按字符串加载 `jobClass` 时，不要直接 `Class.forName` 用户输入；用白名单限制可加载的 `Job` 实现，并对 `/interrupt`、`/delete` 等操作做鉴权与审计。
:::

## 八、生产实践速查

| 现象 | 排查方向 |
|---|---|
| Job 里注入为 null | 替换 JobFactory 后是否调用 `setApplicationContext`；是否绕过 Spring 直接 new |
| 任务没跑 | Trigger 是否 PAUSED、`nextFireTime` 是否为 null、线程池是否打满、Cron 时区是否正确 |
| 任务重复跑 | 多节点是否 `isClustered=false`；业务是否幂等（集群只保证同一 Trigger 不被两个节点同时抢到） |
| 重启后任务丢失 | 是否 RAMJobStore；JDBC 表是否初始化；`job-store-type` 是否正确 |
| 改了 JobDataMap 没生效 | 是否缺 `@PersistJobDataAfterExecution`；是否允许并发导致覆盖 |
| 启动报 `ObjectAlreadyExistsException` | JDBC 下同名 Job 已存在；`overwrite-existing-jobs=true` 或改用唯一 JobKey |

设计原则：Job 要短（耗时任务投递到业务线程池/MQ）、必须幂等、失败重试要有退避、优雅停机（`wait-for-jobs-to-complete-on-shutdown=true` + `server.shutdown=graceful`）。

## 相关笔记

- [trigger](trigger.md)：Simple / Cron / CalendarInterval 与 misfire 策略
- [listener](listener.md)：Job / Trigger / Scheduler 三类监听器

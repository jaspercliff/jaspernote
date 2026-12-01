# Spring Boot 集成与工程规范

本模块是 MyBatis-Plus 3.5.17 + Spring Boot 3.5.16 + PostgreSQL + Flyway 的可运行样板：Controller / Service / Repository 统一 `@RequiredArgsConstructor` + `final` 注入，不使用 MP 原生 `IService`，分层见 [Service 与 Repository 分层](../05-layering-and-source/01-service-and-repository.md)。

> 源码：`build.gradle.kts`、`application.yml`、`MybatisPlusApplication.java`、`controller/MpUserController.java`、`service/impl/MpUserServiceImpl.java`、`enums/UserStatusEnum.java`、`db/migration/V1__create_mp_schema.sql`、common-web starter 的 `WebResponseAutoConfiguration.java` / `ApiResultResponseAdvice.java`。

## 1. 依赖（build.gradle.kts 原文节选）

```kotlin
dependencies {
    implementation(project(":spring-boot:common-trace-spring-boot-starter"))
    implementation(project(":spring-boot:common-web-spring-boot-starter"))
    implementation(libs.mybatis.plus)
    implementation(libs.mybatis.plus.jsqlparser)
    implementation(libs.postgresql)
    implementation(libs.flyway)
    implementation(libs.flyway.pg)
}
```
| 别名 | 坐标 | 版本 | 作用 |
|---|---|---|---|
| `libs.mybatis.plus` | `mybatis-plus-spring-boot3-starter` | 3.5.17 | 装配 `SqlSessionFactory`、Mapper 扫描 |
| `libs.mybatis.plus.jsqlparser` | `mybatis-plus-jsqlparser` | 3.5.17 | 分页 / 租户 / 动态表名插件必需依赖 |
| `libs.postgresql` / `libs.flyway*` | `postgresql` / `flyway-core` / `flyway-database-postgresql` | 42.7.14 / 13.12.1 | 驱动 + 版本化 DDL |
| 两个 common starter | 工程内 `project(...)` | — | traceId 写入 MDC；`ApiResult` 包装默认开启 |

:::warning `-parameters` 不能省
`build.gradle.kts` 还加了 `tasks.withType<JavaCompile>().configureEach { options.compilerArgs.add("-parameters") }`：`MpUser::getAge` 是 `SerializedLambda`，MP 借方法名反推列名，缺失时报 `can not find lambda cache for this entity`；字符串列名的 `QueryWrapper` 不需要该参数但拼错只在运行期暴露，见 [条件构造器](../02-core/02-wrapper.md)。
:::

## 2. application.yml 关键配置（mybatis-plus 段原文节选）

```yaml
mybatis-plus:
  mapper-locations: classpath*:mapper/**/*.xml
  type-aliases-package: com.jasper.mp.entity
  configuration:
    map-underscore-to-camel-case: true
    cache-enabled: true          # 二级缓存总开关（具体 mapper 需 <cache/>）
    local-cache-scope: session
  global-config:
    enable-sql-runner: true      # SqlRunner.db() / Model.sql() 依赖，默认 false
    db-config:
      id-type: assign_id
      logic-delete-field: isDeleted
      logic-delete-value: 1
      logic-not-delete-value: 0
```

| 配置项 | 作用 | 关联 |
|---|---|---|
| `mapper-locations` | XML 位置，默认值即 `classpath*:/mapper/**/*.xml` | [自定义 SQL 与 XML](02-custom-sql-and-xml.md) |
| `cache-enabled` / `local-cache-scope` | 二级缓存总开关 / 一级缓存作用域 | [ActiveRecord 与缓存](04-active-record-transaction-and-cache.md) |
| `enable-sql-runner` | 关闭时 `SqlRunner.db()` / `Model.sql()` 抛异常 | [链式调用](03-chain-and-static-utils.md) |
| `db-config.*`（id-type / 逻辑删除 / 字段策略） | 雪花 ID、逻辑删除 1/0、UPDATE 与 WHERE 的 null 策略 | [主键策略](../03-advanced/01-id-strategy.md) |

:::tip 不要全局扫描 TypeHandler
`type-handlers-package` 被特意注释：带泛型的处理器（`List<String>` / `Map`）扫描后可能被误注册为 `Object` 默认处理器，连 BIGINT 列也按 JSON 解析。改用 `@TableField(typeHandler=...)`，见 [枚举与类型处理器](../03-advanced/05-enum-and-type-handler.md)。
:::

## 3. Mapper 扫描与构造器注入

`MybatisPlusApplication.java` 用 `@MapperScan("com.jasper.mp.mapper")` 批量注册接口（接口单独标 `@Mapper` 时可省略），Starter 自动装配 `DataSource` / `SqlSessionFactory` / `SqlSessionTemplate`。Service 与 Controller 一律 `@RequiredArgsConstructor` + `final`，不用 `@Autowired` 字段注入，原文节选：

```java
@Service
@RequiredArgsConstructor
public class MpUserServiceImpl implements IMpUserService {
    private final IMpUserRepository userRepository;
}
@RestController
@RequiredArgsConstructor
public class MpUserController {
    private final IMpUserService userService;
}
```

| 层 | 注入对象 | 职责 |
|---|---|---|
| Controller | `IMpUserService` | 参数接收、结果返回，不碰 Repository |
| Service | `IMpUserRepository` | 校验、规则判定、事务边界 |
| Repository | `MpUserMapper`（继承 `CrudRepository`） | 单次原子操作，不写 `@Transactional` |

## 4. ApiResult 全局包装

Controller 不手写 `ApiResult`，直接返回 `MpUser` / `List<MpUser>` / `Map`。`WebResponseAutoConfiguration.java` 原文关键片段，`matchIfMissing = true` 意味着**默认开启**：

```java
@AutoConfiguration
@ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
@ConditionalOnProperty(prefix = "jasper.web", name = "enabled", havingValue = "true", matchIfMissing = true)
public class WebResponseAutoConfiguration {
    @Bean
    @ConditionalOnProperty(prefix = "jasper.web.response", name = "enabled", havingValue = "true", matchIfMissing = true)
    public ApiResultResponseAdvice apiResultResponseAdvice(ObjectProvider<ObjectMapper> objectMapper,
                                                           ResponseProperties properties) {
        return new ApiResultResponseAdvice(objectMapper, properties);
    }
}
```

`ApiResultResponseAdvice` 在 `beforeBodyWrite()` 调 `ApiResult.success(body)`，后者从 MDC 读 `traceId`——由 `common-trace-spring-boot-starter` 按 `jasper.trace.mdc-key: traceId` 写入。

```mermaid
sequenceDiagram
    participant C as 客户端
    participant T as trace starter
    participant A as ResponseAdvice
    C->>T: X-Trace-Id
    T->>A: traceId 写入 MDC，Controller 返回业务值
    A-->>C: supports() 判定 → ApiResult.success 读 MDC → code/message/data/timestamp/traceId
```

:::warning 跳过包装的场景
`ApiResult` / `ResponseEntity` / 标注 `@IgnoreApiResult` 不重复包装；`void` / `Resource` / `SseEmitter` / `/error` 不适用。`String` 返回值走 `StringHttpMessageConverter`，`Advice` 会先 `objectMapper.writeValueAsString(wrapped)`；自定义转换器不在 Jackson / String 之列时 `supports()` 返回 `false`。
:::

## 5. MapStruct 工程规范（本模块未使用）

本模块聚焦 MP 能力，未引入 MapStruct；工程规范仍要求实体转 VO 用 MapStruct，**禁止 `BeanUtils.copyProperties`**（无编译期检查、字段改名后静默失败）。规范写法取自 `microservice-lab/user-service` 的 `UserConvert.java` 原文：

```java
@Mapper(componentModel = "spring")
public interface UserConvert { UserView toView(UserEntity entity); }
```

版本目录管理 `mapstruct = 1.6.3`，配 `mapstruct-processor` 与 `lombok-mapstruct-binding` 读取 Lombok getter / setter；VO 只暴露展示字段避免 `password` 外泄。演示代码返回实体是为突出自动包装，见 [快速开始](../01-basics/01-quick-start.md)。

## 6. 枚举实现 IEnum

`UserStatusEnum.java` 原文节选，MP 把 `getValue()` 写入 `SMALLINT` 列，读取时按 value 反查：
```java
public enum UserStatusEnum
        implements IEnum<Integer>, com.baomidou.mybatisplus.annotation.IEnum<Integer> {
    NORMAL(1, "正常"), DISABLED(0, "禁用"), LOCKED(2, "锁定");
    private final Integer code;
    public Integer getValue() { return code; }
    public static UserStatusEnum parse(Integer code) { return IEnum.parseOf(UserStatusEnum.class, code); }
}
```

| 方式 | 示例 | 入库值 |
|---|---|---|
| 实现 MP `IEnum<T>` | `UserStatusEnum` | `getValue()` 返回的 Integer |
| `@EnumValue` | `GenderEnum` | 标注字段的 String；与 `IEnum` 二选一，并存以 `@EnumValue` 为准 |

三者都实现项目统一的 `com.jasper.api.IEnum<T>`，前端传 code 用 `IEnum.parseOf()` 解析，见 [枚举与类型处理器](../03-advanced/05-enum-and-type-handler.md)。

## 7. Flyway 脚本（application.yml 原文节选）

```yaml
spring:
  flyway:
    enabled: true
    locations: classpath:db/migration
    table: flyway_schema_history_mybatis_plus
    baseline-on-migrate: true
    baseline-version: "0"
```

`V1__create_mp_schema.sql` 用 `CREATE TABLE IF NOT EXISTS mp_user` 建表，含 `id ... GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`、`username VARCHAR(64) NOT NULL`、`version INTEGER NOT NULL DEFAULT 0`、`is_deleted SMALLINT NOT NULL DEFAULT 0` 等列。

| 约定 | 原因 |
|---|---|
| DDL / 种子数据放 `db/migration` | 禁止手工执行 DDL，版本可追溯 |
| 独立 history 表 | 与 `postgres-demo` 共用库 `java_lab`，避免 V1/V2 checksum 冲突 |
| `baseline-version: "0"` + 幂等脚本 | 历史库已有表但无本模块 history 表时打基线，V1/V2 仍执行 |

## 8. 排错清单

| 现象 | 原因 | 修复 |
|---|---|---|
| Lambda 列名解析为空 | 未加 `-parameters` 或 `@TableName` 未生效 | 加编译参数，确认实体被扫描 |
| 分页不生效、返回全量 | 未注册插件 / 缺 jsqlparser / 首个参数非 `IPage` | 查 [分页](../03-advanced/04-pagination.md) |
| JSONB 报 `character varying` 不匹配 | TypeHandler 用 `setString` 或泛型处理器被全局扫描 | 用 `PGobject`，改 `@TableField(typeHandler=...)` |
| 逻辑删除被绕过 | 手写 SQL 不追加 `@TableLogic` 条件 | SQL 补 `is_deleted = 0`，见 [自定义 SQL](02-custom-sql-and-xml.md) |
| 配置写了不生效 | 前缀写成 `mybatis`；`config-location` 与 `configuration` 互斥 | 统一 `mybatis-plus` 前缀，二者只留其一 |
| `SqlRunner.db()` 抛异常 | `enable-sql-runner` 默认 false | 配 `global-config.enable-sql-runner: true` |

配置优先级与 `MybatisPlusPropertiesCustomizer` 见 [全局配置](../01-basics/03-global-configuration.md)。

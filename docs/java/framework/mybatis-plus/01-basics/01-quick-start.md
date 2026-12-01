# 快速开始

> 示例取自 java-lab `dataAccess/mybatis-plus-demo`（`com.jasper.mp.*`）。原生对照见 [MyBatis 快速开始](../../mybatis/01-basics/01-quick-start.md)。源码：`build.gradle.kts`、`gradle/libs.versions.toml`、`application.yml`、`db/migration/V1__create_mp_schema.sql`、`V2__seed_mp_data.sql`、`com/jasper/mp/MybatisPlusApplication.java`、`entity/MpUser.java`、`mapper/MpUserMapper.java`、`demo/BaseMapperCrudDemo.java`、`demo/help/KnowledgeRunner.java`。
>
> MyBatis-Plus（MP）不替换 MyBatis，而是在启动时读实体元数据、注入通用 `MappedStatement`，让 `BaseMapper` 直接拥有 20+ 个 CRUD 方法。本篇走通「依赖 → 启动 → 实体/Mapper → 调用 → 建表 → 运行」最小链路。

## 1. 依赖与版本

`build.gradle.kts` 依赖原文（`libs.*` 版本由 `gradle/libs.versions.toml` 统一声明）：

```kotlin
dependencies {
    implementation(libs.spring.boot.starter.web)
    implementation(project(":spring-boot:common-trace-spring-boot-starter"))
    implementation(project(":spring-boot:common-web-spring-boot-starter"))
    implementation(libs.mybatis.plus)
    implementation(libs.mybatis.plus.jsqlparser)
    implementation(libs.postgresql)
    implementation(libs.flyway)
    implementation(libs.flyway.pg)
    implementation(libs.springdoc.openapi.starter.webmvc.ui)
}
```

| alias | 依赖 | 版本 |
|---|---|---|
| `mybatis.plus` | `com.baomidou:mybatis-plus-spring-boot3-starter` | 3.5.17 |
| `mybatis.plus.jsqlparser` | `com.baomidou:mybatis-plus-jsqlparser` | 3.5.17 |
| `mybaits` | `org.mybatis:mybatis`（starter 传递） | 3.5.19 |
| `spring-boot` | Spring Boot | 3.5.16 |
| `postgresql` | `org.postgresql:postgresql` | 42.7.14 |
| `flyway` | `flyway-core` / `flyway-database-postgresql` | 13.12.1 |

:::warning jsqlparser 必须显式引入
3.5.9 起分页、租户、动态表名等 SQL 解析插件拆到独立模块，不在 starter 传递依赖里；漏引时插件静默不生效。通用 CRUD 抽象也在 3.5.9 由 `IService` 迁到 `IRepository`，见 [BaseMapper 与 Repository](04-base-mapper-and-repository.md)。
:::

`common-web-spring-boot-starter` 用全局 `ResponseBodyAdvice` 包装 `ApiResult`，Controller 直接返回业务对象；`common-trace-spring-boot-starter` 把 traceId 写入 MDC（`%X{traceId}`）。

## 2. `-parameters` 编译参数

```kotlin
tasks.withType<JavaCompile>().configureEach {
    options.compilerArgs.add("-parameters") // Lambda 方法引用保留形参名
}
```

`LambdaQueryWrapper` 用 `MpUser::getAge` 推列名：运行时经 `SerializedLambda` 拿方法名再反射字段，javac 默认不写形参名，故必须开启。非 Lambda 的 `QueryWrapper` 写字符串列名不依赖此参数，但失去类型检查，见 [条件构造器](../02-core/02-wrapper.md)。

## 3. 启动类与 Mapper 注册

`com/jasper/mp/MybatisPlusApplication.java`：

```java
@SpringBootApplication
@MapperScan("com.jasper.mp.mapper")
public class MybatisPlusApplication {

    public static void main(String[] args) {
        SpringApplication.run(MybatisPlusApplication.class, args);
    }
}
```

`@MapperScan` 批量注册包内接口（若接口单独标 `@Mapper` 可省略）；`@SpringBootApplication` 触发 starter 自动装配出 `SqlSessionFactory`、`MybatisPlusInterceptor`、`GlobalConfig`、`IdentifierGenerator` 等 Bean。

## 4. 最小链路：实体 → Mapper → 调用

```java
@Data
@TableName(value = "mp_user", autoResultMap = true)
public class MpUser implements Serializable {
    @TableId(value = "id", type = IdType.AUTO)
    private Long id;
    private String username;
    private Integer age;
}
public interface MpUserMapper extends BaseMapper<MpUser> { } // 通用方法由 SqlInjector 注入
```

`BaseMapperCrudDemo` 中的真实调用（示例常量按本笔记规范提取；真实 demo 用 `DemoEntity.user(...)` 造数）：

```java
private static final String USERNAME = "demo_crud_a";

MpUser a = DemoEntity.user(USERNAME, 21);
log.info("insert 影响行数={}, 回填 id={}", userMapper.insert(a), a.getId());
log.info("selectById = {}", userMapper.selectById(a.getId()).getUsername());
```

```mermaid
flowchart LR
    A["@TableName 实体"] --> B["TableInfoHelper 元数据"]
    B --> C["SqlInjector 注入 MappedStatement"]
    D["@SpringBootApplication 启动"] --> E["@MapperScan 注册 Mapper"]
    E --> F["userMapper.insert / selectById"]
    C --> F --> G[("PostgreSQL mp_user")]
```

## 5. application.yml 关键项（逐项见[全局配置](03-global-configuration.md)）

```yaml
spring:
  datasource:
    url: jdbc:postgresql://localhost:5432/java_lab?currentSchema=mybatis_plus_demo
    username: jasper
    password: passwd
    driver-class-name: org.postgresql.Driver
  flyway:
    enabled: true
    locations: classpath:db/migration
    table: flyway_schema_history_mybatis_plus
mybatis-plus:
  mapper-locations: classpath*:mapper/**/*.xml
  type-aliases-package: com.jasper.mp.entity
  global-config:
    db-config:
      id-type: assign_id
      logic-delete-field: isDeleted
      logic-delete-value: 1
      logic-not-delete-value: 0
```

| 配置项 | 作用 |
|---|---|
| `currentSchema=mybatis_plus_demo` | JDBC URL 隔离 schema，与原生 MyBatis 的 `mybatis_demo` 分开 |
| `spring.flyway.table` | 独立 schema history 表，避免与 `postgres-demo` 共用库时版本号/checksum 冲突 |
| `mapper-locations` | 自定义 XML 位置；默认值即 `classpath*:/mapper/**/*.xml` |
| `id-type` | 全局默认雪花 ID；`MpUser` 用 `@TableId(AUTO)` 覆盖为数据库自增 |
| `logic-delete-*` | 全局逻辑删除属性名与取值；实体 `@TableLogic` 可覆盖 |

## 6. Flyway 脚本与独立 history 表

| 脚本 | 内容 |
|---|---|
| `V1__create_mp_schema.sql` | `mp_user`（自增/乐观锁/逻辑删除/枚举/JSON/填充）、`mp_order`（雪花 ID）、`mp_dict` + `mp_dict_id_seq`、`mp_log`（UUID 主键）、`mp_tenant_order`、`mp_shard_log` / `mp_shard_log_2026`、`mp_dept_data` |
| `V2__seed_mp_data.sql` | 8 条 `seed_` 用户、3 条部门、3 条租户订单，全部 `ON CONFLICT DO NOTHING` / `WHERE NOT EXISTS` 幂等 |

```sql
CREATE TABLE IF NOT EXISTS mp_user (
    id         BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    version    INTEGER  NOT NULL DEFAULT 0,
    is_deleted SMALLINT NOT NULL DEFAULT 0
);
```

:::warning 不要手写 DDL
`baseline-on-migrate: true` + `baseline-version: "0"` 让已有表但无本模块 history 表的库平滑接入且 V1/V2 仍执行；脚本保留 `IF NOT EXISTS` 幂等写法，`clean-disabled: true` 防误清空。
:::

临时数据用 `demo_` 前缀，由 `DemoDataCleaner` 每次运行前清理；`seed_` 前缀永久保留，保证 demo 可反复运行。

## 7. 如何运行 demo（三种入口共用 `KnowledgeExecutor`：清理 → 排序执行 → 汇总）

| 入口 | 方式 |
|---|---|
| 启动自动跑 | `KnowledgeRunner implements CommandLineRunner`，`@ConditionalOnProperty(prefix = "mp.demo", name = "auto-run", havingValue = "true", matchIfMissing = true)` |
| HTTP 清单 | `GET /mp/knowledge` |
| HTTP 执行 | `POST /mp/knowledge/run`、`POST /mp/knowledge/run/{order}`、`GET /mp/knowledge/sql-stat` |

```bash
./gradlew :dataAccess:mybatis-plus-demo:bootRun --args='--mp.demo.auto-run=false'
curl -X POST http://localhost:18080/mp/knowledge/run
```

`mp.demo.auto-run=false` 关闭启动自动跑，改为手动 HTTP 触发；每个 `KnowledgeDemo` 必须幂等。所有组件统一 `@RequiredArgsConstructor` + final 注入，Controller 不手写 `ApiResult`。

## 8. 与原生 MyBatis 快速开始的差异

| 维度 | 原生 MyBatis | MyBatis-Plus（本模块） |
|---|---|---|
| 依赖 | `libs.mybaits` + 驱动 + Flyway | starter + `mybatis-plus-jsqlparser` + 驱动 + Flyway |
| 配置 | `mybatis-config.xml` 顶层元素 | `application.yml` 的 `mybatis-plus.*` |
| Mapper | 接口 + XML 手写 SQL | `extends BaseMapper<T>` 获得通用 CRUD |
| 主键 | `<insert useGeneratedKeys>` 回填 | `@TableId(type = AUTO / ASSIGN_ID / ...)` |
| 条件 | XML `<if>/<where>` 或 `@Param` | `LambdaQueryWrapper` + 方法引用，依赖 `-parameters` |
| 启动 | `SqlSessionFactoryBuilder` 手工构建 | `@SpringBootApplication` + `@MapperScan` |
| 运行入口 | `KnowledgeDemo.main()` / 测试 | `KnowledgeRunner` + `/mp/knowledge` HTTP |

差异集中在「通用 SQL 由谁生成」，机制见 [架构与执行流程](../02-core/01-architecture-and-execution.md)。

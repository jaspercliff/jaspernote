# Spring Boot 集成

> 已有实战记录：[springboot 集成 mybatis](../../springboot/integration/mybatis.md)
>
> 示例沿用 `java-lab` 的 User 体系（`com.jasper.mb.entity.User` / `com.jasper.mb.mapper.UserMapper`），并遵循工程规范：构造器注入、MapStruct 转换、common 的 `ApiResult` 响应、枚举实现 `IEnum`。

## 1. 依赖

```xml
<dependencies>
    <dependency>
        <groupId>org.mybatis.spring.boot</groupId>
        <artifactId>mybatis-spring-boot-starter</artifactId>
        <version>${mybatis-spring-boot-starter.version}</version>
    </dependency>
    <dependency>
        <groupId>org.postgresql</groupId>
        <artifactId>postgresql</artifactId>
        <scope>runtime</scope>
    </dependency>
    <!-- 工程规范：链路追踪、日志 MDC 透传；ApiResult 会带上 traceId -->
    <dependency>
        <groupId>com.jasper</groupId>
        <artifactId>common-trace-spring-boot-starter</artifactId>
        <version>${common.version}</version>
    </dependency>
    <dependency>
        <groupId>com.jasper</groupId>
        <artifactId>common-core</artifactId>
        <version>${common.version}</version>
    </dependency>
</dependencies>
```

Starter 自动装配 `DataSource`、`SqlSessionFactory`、`SqlSessionTemplate`，并开启 Mapper 扫描。

## 2. 配置

```yaml
mybatis:
  mapper-locations: classpath*:mapper/**/*.xml
  type-aliases-package: com.jasper.mb.entity
  configuration:
    map-underscore-to-camel-case: true
    default-executor-type: simple
    default-statement-timeout: 30
    jdbc-type-for-null: other
```

- `mybatis.configuration.*` 对应 `mybatis-config.xml` 的 `<settings>`，含义见 [核心配置](../01-basics/02-core-configuration.md)。
- XML 放在非默认路径（模块用 `resources/mapper/`）时必须配 `mapper-locations`。
- 不要同时用 `config-location` 和 `configuration`，二者互斥。

## 3. Mapper 扫描

```java
@SpringBootApplication
@MapperScan("com.jasper.mb.mapper")
public class Application {
}
```

或每个接口上加 `@Mapper`。多数据源时按包拆分并各自指定 `sqlSessionTemplateRef`，见 [mybatis-spring](01-mybatis-spring.md)。

## 4. 构造器注入 + MapStruct 转换

优先构造器注入，字段用 `final` 配合 `@RequiredArgsConstructor`，不要字段注入：

```java
@RequiredArgsConstructor
@Service
public class UserService {

    private final UserMapper userMapper;

    public UserVO findById(Long id) {
        User user = userMapper.selectDetailById(id);
        return UserConvert.INSTANCE.toVO(user);
    }
}
```

属性赋值统一用 MapStruct，不用 `BeanUtils.copyProperties`（与 `microservice-lab/user-service/UserConvert` 风格一致）：

```java
@Mapper(componentModel = "spring")
public interface UserConvert {

    UserConvert INSTANCE = Mappers.getMapper(UserConvert.class);

    UserVO toVO(User user);
}
```

`UserVO` 只暴露需要展示的字段，避免把 `pwd`、`secret` 等敏感字段返回给前端：

```java
public record UserVO(Long id, String userName, String stateCd, LocalDateTime createdAt) { }
```

枚举字段如 `stateCd` 对应的 `UserStatus` 按工程规范实现 `IEnum<String>`，前端传入 code 时用 `IEnum.parseOf(UserStatus.class, code)` 解析。

## 5. 统一响应

Controller 响应统一使用 common 工程的 `ApiResult`（record 类型，自带 `code/message/data/timestamp/traceId`）：

```java
@RequiredArgsConstructor
@RestController
@RequestMapping("/users")
public class UserController {

    private final UserService userService;

    @GetMapping("/{id}")
    public ApiResult<UserVO> getById(@PathVariable Long id) {
        return ApiResult.success(userService.findById(id));
    }
}
```

`ApiResult.success()` 会从 MDC 取 `traceId`，所以 `common-trace-spring-boot-starter` 必须引入。

## 6. 一级缓存为什么不生效

`SqlSessionUtils` 先从当前事务中取 `SqlSessionHolder`，取不到就新建会话，用完关闭。所以无 `@Transactional` 时，每次 Mapper 调用都是新会话，一级缓存不生效；加事务后多次查询复用同一会话，缓存才生效。

```java
@Transactional(rollbackFor = Exception.class)
public void readTwice(Long id) {
    User first = userMapper.selectById(id);      // 查库
    User second = userMapper.selectById(id);     // 命中一级缓存
}
```

源码分析见 [SqlSessionUtils](../05-source/mybatis-spring/SqlSessionUtils.md)。

## 7. 生产配置建议

| 项 | 建议 |
|---|---|
| 连接池 | 用 HikariCP，连接池大小按压测结果定，不要盲目加大 |
| SQL 超时 | 设置 `default-statement-timeout`，避免慢 SQL 拖垮连接池 |
| 二级缓存 | 默认不开；要缓存用 Service 层 + Redis，边界更清晰 |
| SQL 日志 | 测试环境开 `org.apache.ibatis` DEBUG，生产用慢 SQL 插件 |
| 动态 SQL | 条件复杂时 XML，不用注解硬拼 |
| 数据库脚本 | 统一由 Flyway 管理（`db/migration/V1__create_schema.sql`），禁止手工执行 DDL |

## 8. 排错清单

1. `Invalid bound statement` → 检查 `mapper-locations` 是否匹配到 `mapper/UserMapper.xml`、namespace 和 id 是否与 `UserMapper` 一致。
2. 配置写了不生效 → 检查是否同时用了 `config-location`。
3. 字段映射不上 → 检查 `map-underscore-to-camel-case`、是否存在显式 `resultMap`、`tags/profile` 是否走了带 TypeHandler 的 `selectDetailById`。
4. 事务回滚不生效 → 对照 [事务](../03-advanced/05-transaction.md) 的失效场景逐一排查。
5. SQL 日志看不到 → 检查日志级别、`logImpl` 配置以及链路追踪 starter 是否覆盖了日志实现。

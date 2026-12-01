# 依赖与配置

> [← 返回知识地图](../index.md)
>
> 完整 PostgreSQL + Flyway 动态 RBAC 实战见 [Spring Boot 集成 Spring Security 实战](../../springboot/integration/security.md)。

Spring Boot 集成 Spring Security 主要做三件事：引入 Starter、配置 `SecurityFilterChain` Bean、提供 `UserDetailsService` 与 `PasswordEncoder`。

## 1. 依赖

版本由 Spring Boot BOM 管理，不要给 Starter 单独指定版本：

```xml
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-security</artifactId>
</dependency>
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-jdbc</artifactId>
</dependency>
<dependency>
    <groupId>org.postgresql</groupId>
    <artifactId>postgresql</artifactId>
    <scope>runtime</scope>
</dependency>
<dependency>
    <groupId>org.flywaydb</groupId>
    <artifactId>flyway-core</artifactId>
</dependency>
<dependency>
    <groupId>org.flywaydb</groupId>
    <artifactId>flyway-database-postgresql</artifactId>
</dependency>
<dependency>
    <groupId>org.springframework.security</groupId>
    <artifactId>spring-security-test</artifactId>
    <scope>test</scope>
</dependency>
```

工程规范要求 Web 模块引入 `spring-boot-starter-web`，并引入 `common-trace-spring-boot-starter` 和 `common-core` 以支持 `ApiResult` 响应与链路追踪。Servlet 用 `spring-boot-starter-web`；响应式接口才用 WebFlux 对应配置，两者不能混用。

## 2. 默认行为

加入 Starter 后，所有接口默认受保护，Boot 生成随机密码并打印在启动日志。正式配置 Bean 后以自定义配置为准。

Spring Boot 3 / Security 6 使用 `SecurityFilterChain` Bean，`WebSecurityConfigurerAdapter` 已移除：

```java
@Configuration
@EnableMethodSecurity
public class SecurityConfig {

    @Bean
    SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        return http
                .authorizeHttpRequests(authorize -> authorize
                        .requestMatchers("/public/**", "/error").permitAll()
                        .requestMatchers("/api/admin/**").hasRole("ADMIN")
                        .requestMatchers("/api/user/**").hasRole("USER")
                        .anyRequest().authenticated())
                .formLogin(Customizer.withDefaults())
                .httpBasic(Customizer.withDefaults())
                .logout(Customizer.withDefaults())
                .build();
    }

    @Bean
    PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();
    }
}
```

路径与角色建议提取为常量，避免魔法值：

```java
public final class SecurityPaths {

    public static final String PUBLIC_PREFIX = "/public/";
    public static final String API_ADMIN_PREFIX = "/api/admin/";
    public static final String API_USER_PREFIX = "/api/user/";

    private SecurityPaths() {
    }
}
```

## 3. Flyway 与 schema

示例把 RBAC 表放在独立 schema `security_demo`，history 表为 `flyway_schema_history_security`，避免与其他 demo 共用 `public` 互相污染：

```yaml
spring:
  config:
    import: lab-database.properties
  flyway:
    enabled: true
    schemas: security_demo
    default-schema: security_demo
    table: flyway_schema_history_security
    locations: classpath:db/migration
```

Flyway 会自动创建 schema。业务 SQL 仍显式写成 `security_demo.sys_user`，不依赖连接的 `search_path`。所有表结构变更与种子数据由 Flyway 脚本管理，完整 DDL 见 [RBAC 模型与动态权限](../04-rbac/01-rbac-model.md#1-模型)。

## 4. UserDetailsService

用户不再由 `InMemoryUserDetailsManager` 提供，而是从数据库加载：

```java
@RequiredArgsConstructor
@Service
public class RbacUserService implements UserDetailsService {

    private final JdbcClient jdbcClient;

    @Override
    @Transactional(readOnly = true)
    public UserDetails loadUserByUsername(String username) {
        UserAccount account = loadAccount(username);
        List<GrantedAuthority> authorities = loadAuthorities(account.id());
        return User.withUsername(account.username())
                .password(account.password())
                .disabled(!account.enabled())
                .authorities(authorities)
                .build();
    }
}
```

`loadAuthorities` 从关联表查询角色与权限，把角色 code 转成 `ROLE_USER` / `ROLE_ADMIN`，再附上 `user:read` 等操作权限。查询 SQL 见 [RBAC：认证时加载权限](../04-rbac/01-rbac-model.md#3-认证时加载权限)。

注入使用 `@RequiredArgsConstructor` + `final` 字段，不使用字段注入。

## 5. 属性转换与响应

用户实体含密码哈希，不能直接返回给接口。用 MapStruct 转换为 VO，不用 `BeanUtils.copyProperties`：

```java
@Mapper(componentModel = "spring")
public interface UserConvert {

    UserConvert INSTANCE = Mappers.getMapper(UserConvert.class);

    UserVO toVO(UserAccount account);
}

public record UserVO(String username, String displayName) {
}
```

Controller 统一返回 common 工程的 `ApiResult`：

```java
@RequiredArgsConstructor
@RestController
@RequestMapping("/api/user")
public class UserController {

    private final UserService userService;

    @PreAuthorize("hasAuthority('user:read')")
    @GetMapping("/profile")
    public ApiResult<UserVO> profile() {
        return ApiResult.success(userService.currentProfile());
    }
}
```

`ApiResult` 从 MDC 读取 `traceId`，由 `common-trace-spring-boot-starter` 写入，保证响应可追踪。

## 6. 配置要点清单

| 配置项 | 说明 |
|---|---|
| `spring.flyway.schemas` | RBAC 表所在 schema |
| `spring.flyway.default-schema` | 与 schemas 保持一致 |
| `spring.flyway.table` | history 表名，多 demo 隔离 |
| `spring.flyway.locations` | 迁移脚本路径 |
| `spring.config.import` | 数据库连接属性文件 |

继续阅读：[测试](02-testing.md) · [排错与生产检查](03-troubleshooting.md)。

# Spring Boot 集成 Spring Security

> 系统性学习请先看 [Spring Security 知识地图](../../springSecurity/index.md)：核心概念、认证、授权、RBAC、Web 防护按层拆分。本文是该 demo 的完整实战记录。

本文对应 `java-lab/spring-boot/spring-boot-starter-security-demo`，使用 Spring Boot 3.5.16 / Spring Security 6.5，演示 PostgreSQL 动态 RBAC、BCrypt、表单登录、HTTP Basic、URL 授权、方法级授权和 CSRF。

## 引入依赖

版本由 Spring Boot BOM 管理，不要给 Spring Security Starter 单独指定版本。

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

Gradle 多项目工程可在版本目录中声明别名，再由模块引用：

```kotlin
dependencies {
    implementation(libs.spring.boot.starter.web)
    implementation(libs.spring.boot.starter.security)
    implementation(libs.spring.boot.starter.jdbc)
    implementation(project(":dataAccess:database"))
    testImplementation(libs.spring.security.test)
}
```

`dataAccess:database` 通过 `api` 暴露 Flyway 和 PostgreSQL 依赖，并提供统一连接参数。Servlet 接口使用 `spring-boot-starter-web`；响应式接口才使用 WebFlux 对应配置，两者不能混用。

## PostgreSQL schema 与 Flyway

示例把 RBAC 表放在独立 `security_demo` schema，history 表为 `flyway_schema_history_security`，避免与其他 demo 共用 `public` 时互相污染。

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

Flyway 会自动创建 schema。业务 SQL 仍显式写成 `security_demo.sys_user`，避免依赖连接的 `search_path`。

核心表：

| 表 | 说明 |
|---|---|
| `sys_user` | 用户、BCrypt 密码、启用状态 |
| `sys_role` | 角色 code，例如 `USER`、`ADMIN` |
| `sys_permission` | 操作权限 code，例如 `user:read` |
| `sys_user_role` | 用户与角色多对多 |
| `sys_role_permission` | 角色与权限多对多 |

完整 DDL 与种子数据见模块的 `V1__create_rbac_schema.sql`、`V2__seed_rbac_data.sql`。RBAC 模型、授权流程和数据权限边界见 [RBAC 模型与动态权限](../../springSecurity/04-rbac/01-rbac-model.md)，依赖与工程规范见 [依赖与配置](../../springSecurity/06-integration/01-dependencies-and-config.md)。

## 默认行为

加入 Starter 后，应用中的接口默认都会受到保护，Boot 还会生成一个随机密码并在启动日志中输出。正式配置用户和过滤器链后，以自定义配置为准。

Spring Security 6 / Boot 3 使用 `SecurityFilterChain` Bean，不再使用已移除的 `WebSecurityConfigurerAdapter`。URL 授权使用 `authorizeHttpRequests`，不要再照搬旧版 `authorizeRequests` 写法。

## 安全配置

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

用户不再由 `InMemoryUserDetailsManager` 提供，而是实现 `UserDetailsService`：

```java
@Service
public class RbacUserService implements UserDetailsService {

    private final JdbcClient jdbcClient;

    @Override
    @Transactional(readOnly = true)
    public UserDetails loadUserByUsername(String username) {
        UserAccount account = loadAccount(username);
        List<String> authorities = loadAuthorities(account.id());

        return User.withUsername(account.username())
                .password(account.password())
                .disabled(!account.enabled())
                .authorities(authorities.toArray(String[]::new))
                .build();
    }
}
```

`loadAuthorities` 从用户角色关系查询角色，再把角色 code 转成 `ROLE_USER`、`ROLE_ADMIN`，同时查询角色关联的 `user:read`、`admin:write` 等权限。认证提供者会使用 `PasswordEncoder` 校验数据库中的 BCrypt 哈希。

### 请求匹配顺序

`requestMatchers` 按声明顺序匹配，第一个命中的规则生效：

1. `/public/**` 和 `/error` 允许匿名访问。
2. `/api/admin/**` 要求 `ROLE_ADMIN`。
3. `/api/user/**` 要求 `ROLE_USER`。
4. 其余请求要求认证。

不要把 `anyRequest().authenticated()` 写在具体规则前面，否则后面的规则永远不会生效。更具体的路径通常应该放在更宽泛的路径之前。

### 表单登录

`.formLogin(Customizer.withDefaults())` 启用默认登录页和表单登录过滤器：

- 登录页：`GET /login`。
- 提交地址：`POST /login`，参数为 `username`、`password`。
- 成功后默认创建 Session，并跳转到登录前访问的地址；没有保存地址时通常跳 `/`。
- 失败后跳转到 `/login?error`。
- 登录表单受 CSRF 保护，服务端登录页会生成隐藏令牌。

如果前后端分离需要返回 JSON，应自定义认证成功/失败处理器和未认证入口，不要假设默认表单登录会返回 JSON。

### HTTP Basic

`.httpBasic(Customizer.withDefaults())` 启用 HTTP Basic 认证。请求头格式为：

```http
Authorization: Basic dXNlcjoxMjM0NTY=
```

其中 Base64 内容解码后是 `user:123456`。Base64 只是编码，不是加密；HTTP Basic 必须运行在 HTTPS 下。

同时启用表单登录和 Basic 后，认证入口取决于过滤器链配置。本示例的匿名请求返回 `401` 并带有 Basic challenge；仅启用表单登录时，浏览器请求通常会跳转 `/login`。

## URL 授权与方法级授权

URL 规则：

```java
.requestMatchers("/api/user/**").hasRole("USER")
```

方法规则：

```java
@EnableMethodSecurity
```

```java
@PreAuthorize("hasAuthority('user:read')")
@GetMapping("/api/user/profile")
public ApiResult<String> profile() {
    return ApiResult.success("user profile");
}
```

`USER` 角色默认拥有 `user:read`，所以 `user` 可以访问资料接口。通过 RBAC 管理接口撤销该权限后：

1. 用户仍有 `ROLE_USER`，可以通过 URL 检查。
2. 用户不再有 `user:read`，方法级检查返回 `403`。
3. 重新分配权限后恢复访问。

这说明 URL 授权和方法级授权可以叠加，方法级权限适合细粒度控制。`@EnableMethodSecurity` 必须开启，且安全注解方法需要通过 Spring 代理调用。

## RBAC 管理接口

| 接口 | 作用 |
|---|---|
| `GET /api/admin/rbac/users/{username}` | 查看用户角色和权限 |
| `POST /api/admin/rbac/users/{userId}/roles/{roleId}` | 分配角色 |
| `DELETE /api/admin/rbac/users/{userId}/roles/{roleId}` | 撤销角色 |
| `POST /api/admin/rbac/roles/{roleId}/permissions/{permissionId}` | 分配权限 |
| `DELETE /api/admin/rbac/roles/{roleId}/permissions/{permissionId}` | 撤销权限 |

这些接口同时要求 `ROLE_ADMIN` 和 `rbac:manage`。服务层使用事务，插入使用 `ON CONFLICT DO NOTHING`，重复分配返回影响行数 `0`；不存在的用户、角色或权限返回 `404`。

### 动态生效与 Session

- HTTP Basic 每次请求都会重新执行 `UserDetailsService`，权限变更立即影响下一次请求。
- 表单登录成功后，权限保存在 Session 的 `SecurityContext` 中。修改数据库后，旧 Session 可能仍使用旧权限，直到登出或重新认证。
- 生产系统可以使用会话版本号、主动失效、权限缓存主动刷新，或要求权限变更后重新登录。

## CSRF 与登出

Spring Security 默认开启 CSRF。使用 Session Cookie 的浏览器应用应保留该防护，RBAC 管理接口的 POST/DELETE 也需要令牌：

```java
// 不推荐用于普通 Session 应用
.csrf(csrf -> csrf.disable())
```

CSRF 令牌可通过服务端渲染表单的隐藏字段、请求头或前端读取的 Cookie Meta 传递。跨域 CORS 配置不能替代 CSRF 防护。

默认登出配置：

- 地址：`POST /logout`。
- 无有效 CSRF 令牌：返回 `403`。
- 成功后：Session 失效。当前 Spring Security 版本默认返回 `204`；如需跳转登录页，可配置 `logoutSuccessUrl("/login?logout")`。

只有经过明确的无状态令牌认证设计，才考虑关闭 CSRF。关闭后要同时验证认证入口、响应头、令牌存储和重放风险。

## 测试

示例测试连接真实本地 PostgreSQL，由 Flyway 创建 `security_demo`。使用 `@SpringBootTest`、`@AutoConfigureMockMvc` 和 `spring-security-test`：

```java
mockMvc.perform(get("/api/user/me")
                .with(httpBasic("user", "123456")))
        .andExpect(status().isOk())
        .andExpect(authenticated().withUsername("user"));
```

登录、登出和权限场景：

```java
mockMvc.perform(formLogin().user("user").password("123456"))
        .andExpect(status().is3xxRedirection())
        .andExpect(authenticated().withUsername("user"));

mockMvc.perform(get("/api/admin/dashboard")
                .with(httpBasic("user", "123456")))
        .andExpect(status().isForbidden());

mockMvc.perform(logout())
        .andExpect(status().isNoContent());
```

`formLogin()` 和 `logout()` 会帮助处理 CSRF 令牌。只测试授权规则时也可以使用 `@WithMockUser` 或 `.with(user("user").roles("USER"))`，但这些模拟用户不能替代真实密码登录测试。

14 个用例覆盖：

- 公开访问、匿名 `401`、Basic 成功/失败、表单登录 Session。
- URL 越权、方法级权限、RBAC 管理接口越权。
- 撤销角色权限后拒绝、重新授权后恢复。
- 分配角色后获得权限、撤销角色后失去权限。
- CSRF 登出与 Session 失效。

测试会修改并恢复种子关系，不要与其他环境并发运行同一套测试。

## 常见问题

| 现象 | 常见原因 |
|---|---|
| 所有接口都要求登录 | 没有配置 `SecurityFilterChain`，或具体规则被 `anyRequest()` 提前截获 |
| 未登录返回 `401` 而不是登录页 | 配置了 JSON 认证入口或 Basic 应用 |
| 表单登录后仍反复跳登录 | Cookie 未保存/发送、Session 策略或跨域配置错误 |
| 密码明明正确却认证失败 | 数据库密码不是 BCrypt，或 `PasswordEncoder` 不匹配 |
| `hasRole("USER")` 不通过 | 用户没有 `USER` 角色，或权限未映射为 `ROLE_USER` |
| 方法注解不生效 | 未开启 `@EnableMethodSecurity`，或同类方法直接调用绕过了代理 |
| 撤销权限后表单登录仍可访问 | Session 缓存了旧 `SecurityContext`，需要重新认证或主动失效 |
| POST/DELETE 请求返回 `403` | 通常是没有携带 CSRF 令牌 |
| Flyway 找不到表 | `schemas`、`default-schema`、`locations` 或 history 表配置不正确 |
| 测试连接失败 | 本地 PostgreSQL 未启动，或 `lab-database.properties` 连接参数不匹配 |

## 生产环境检查

- 种子账号必须更换或删除，补齐注册、改密、账号锁定、审计和防自我锁定。
- 全站 HTTPS，最小权限原则，角色和操作权限分开设计。
- 权限变更要关注 Session 与缓存一致性。
- 保留必要的安全响应头、CSRF 和 Session 防护。
- 为登录失败、锁定、登出、权限拒绝和敏感操作配置审计监控。
- 当前 demo 只实现功能权限 RBAC；部门、本人数据等行级权限需要单独策略或 PostgreSQL RLS。
- 无状态 API 再评估 Bearer Token、CORS、令牌过期与撤销；JWT 不是 Starter 的默认行为。

> `java-lab` 的 `common-security-spring-boot-starter` 负责字段脱敏，与本模块使用的官方 `spring-boot-starter-security` 不是同一件事。

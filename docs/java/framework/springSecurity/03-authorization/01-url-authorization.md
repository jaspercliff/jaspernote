# URL 授权

> [← 返回知识地图](../index.md)

## 1. 基本写法

Spring Boot 3 / Security 6 使用 `authorizeHttpRequests`，不要再照搬旧版 `authorizeRequests`：

```java
http.authorizeHttpRequests(authorize -> authorize
        .requestMatchers("/public/**", "/error").permitAll()
        .requestMatchers("/api/admin/**").hasRole("ADMIN")
        .requestMatchers("/api/user/**").hasRole("USER")
        .anyRequest().authenticated());
```

可用规则：

| 方法 | 含义 |
|---|---|
| `permitAll()` | 允许匿名访问 |
| `denyAll()` | 拒绝所有访问 |
| `authenticated()` | 要求已认证，不检查具体权限 |
| `hasRole("ADMIN")` | 要求 `ROLE_ADMIN` |
| `hasAnyRole("ADMIN", "USER")` | 任意角色匹配 |
| `hasAuthority("user:read")` | 要求原始权限 `user:read` |
| `hasAnyAuthority(...)` | 任意权限匹配 |
| `access(...)` | 自定义 `AuthorizationManager` |

## 2. 匹配顺序

`requestMatchers` 按声明顺序匹配，**第一个命中的规则生效**：

```text
/public/**      → permitAll
/api/admin/**   → hasRole("ADMIN")
/api/user/**    → hasRole("USER")
anyRequest()    → authenticated
```

两条原则：

1. `anyRequest()` 必须放在最后，否则后面的规则永远不会生效。
2. 更具体的路径放在更宽泛的路径之前。

## 3. hasRole 与 hasAuthority

| 写法 | 实际检查的权限 | 说明 |
|---|---|---|
| `hasRole("USER")` | `ROLE_USER` | 自动补 `ROLE_` 前缀 |
| `hasAuthority("ROLE_USER")` | `ROLE_USER` | 不补前缀，效果同上 |
| `hasAuthority("user:read")` | `user:read` | 操作权限，无前缀 |
| `hasRole("ROLE_USER")` | `ROLE_ROLE_USER` | 错误写法，永远不通过 |

角色 code 与操作权限 code 建议使用常量，避免在配置中散落魔法字符串：

```java
.requestMatchers(AdminPaths.API_PREFIX + "/**").hasRole(RoleCodeEnum.ADMIN.getCode())
```

`RoleCodeEnum` 实现项目的 `IEnum<String>`，定义见 [SecurityContext 与关键对象](../01-fundamentals/02-security-context-and-objects.md#6-grantedauthority-与权限常量)。

## 4. MvcRequestMatcher 与路径差异

Spring Boot 3 配合 Spring MVC 时，`requestMatchers(String)` 默认走 `MvcRequestMatcher`，与 MVC 的 `PathPattern` 行为更一致：

- 自动考虑 `context-path`；
- 与 `@GetMapping` 的路径匹配规则一致；
- 避免旧版 `AntPathRequestMatcher` 在尾斜杠、编码路径上的差异。

需要强制使用 Ant 风格时可显式声明 `AntPathRequestMatcher.antMatcher(...)`，但新项目不建议。

## 5. 多 SecurityFilterChain

按路径拆分配置时，具体链放前面：

```java
@Bean
@Order(1)
SecurityFilterChain adminChain(HttpSecurity http) throws Exception {
    return http.securityMatcher("/api/admin/**")
            .authorizeHttpRequests(auth -> auth.anyRequest().hasRole("ADMIN"))
            .build();
}

@Bean
SecurityFilterChain defaultChain(HttpSecurity http) throws Exception {
    return http.authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
            .build();
}
```

`FilterChainProxy` 选择第一个匹配 `securityMatcher` 的链，后续链不再参与。细节见 [过滤器链](../01-fundamentals/03-filter-chain.md#1-三层包装)。

## 6. 常见问题

| 现象 | 常见原因 |
|---|---|
| 配置不生效，所有接口仍要登录 | 规则被 `anyRequest()` 提前截获，或没有注册 `SecurityFilterChain` Bean |
| `/api/admin/**` 普通用户也能访问 | 角色未映射成 `ROLE_ADMIN` |
| 带 context-path 的路径匹配失败 | 混用了 Ant 与 Mvc 匹配器 |
| URL 通过但方法返回 `403` | 方法级权限不足，见 [方法级授权](02-method-security.md) |

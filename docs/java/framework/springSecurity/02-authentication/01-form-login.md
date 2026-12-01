# 表单登录

> [← 返回知识地图](../index.md)

## 1. 默认行为

```java
http.formLogin(Customizer.withDefaults());
```

启用后涉及以下端点：

| 项 | 默认值 |
|---|---|
| 登录页 | `GET /login` |
| 登录提交 | `POST /login`，参数 `username`、`password` |
| 成功跳转 | 登录前访问的地址；没有保存地址时跳 `/` |
| 失败跳转 | `/login?error` |
| 登出 | `POST /logout` |

登录表单受 CSRF 保护，默认页面会生成隐藏的 `_csrf` 字段。未认证访问受保护资源时，`ExceptionTranslationFilter` 保存原请求并重定向到登录页。

## 2. 登录流程

```mermaid
sequenceDiagram
    participant C as Browser
    participant F as UsernamePasswordAuthenticationFilter
    participant M as AuthenticationManager
    participant P as DaoAuthenticationProvider
    participant U as UserDetailsService
    participant E as PasswordEncoder
    participant S as SecurityContextHolder

    C->>F: POST /login (username, password, CSRF)
    F->>F: 封装未认证 Token
    F->>M: authenticate(token)
    M->>P: 委托 Provider
    P->>U: loadUserByUsername
    U-->>P: UserDetails
    P->>E: matches(rawPassword, encodedPassword)
    E-->>P: true
    P-->>M: 已认证 Token (principal=UserDetails)
    M-->>F: Authentication
    F->>S: 写入 SecurityContext
    F-->>C: 302 跳转到原请求地址
```

失败时抛 `BadCredentialsException`，由 `AuthenticationFailureHandler` 处理，默认跳转 `/login?error`。

## 3. 自定义登录页

```java
http.formLogin(form -> form
        .loginPage("/login")
        .loginProcessingUrl("/login")
        .usernameParameter("username")
        .passwordParameter("password")
        .defaultSuccessUrl("/home", true)
        .failureUrl("/login?error")
        .permitAll());
```

- `loginPage("/login")` 只指定页面地址；页面本身要 `permitAll()`，否则会重定向循环。
- `defaultSuccessUrl(url, true)` 的第二参数为 `true` 时始终跳转到该地址，忽略保存的原请求。
- 登录处理地址默认也是 `/login`，自定义页面时可保持不变。

## 4. 前后端分离：返回 JSON

默认表单登录总是重定向，不适合前后端分离。需要自定义三个入口：

| 组件 | 触发时机 | 典型响应 |
|---|---|---|
| `AuthenticationSuccessHandler` | 登录成功 | `200` + `ApiResult.success(token)` |
| `AuthenticationFailureHandler` | 登录失败 | `401` + `ApiResult.fail(...)` |
| `AuthenticationEntryPoint` | 未认证访问受保护资源 | `401` + `ApiResult.fail(...)` |

```java
@RequiredArgsConstructor
public class JsonAuthenticationSuccessHandler implements AuthenticationSuccessHandler {

    private final ObjectMapper objectMapper;

    @Override
    public void onAuthenticationSuccess(HttpServletRequest request,
                                        HttpServletResponse response,
                                        Authentication authentication) throws IOException {
        response.setStatus(HttpServletResponse.SC_OK);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        objectMapper.writeValue(response.getWriter(), ApiResult.success(authentication.getName()));
    }
}
```

接入配置：

```java
http.formLogin(form -> form
                .successHandler(jsonAuthenticationSuccessHandler)
                .failureHandler(jsonAuthenticationFailureHandler))
        .exceptionHandling(ex -> ex.authenticationEntryPoint(jsonAuthenticationEntryPoint))
        .logout(logout -> logout.logoutSuccessHandler(jsonLogoutSuccessHandler));
```

:::warning
关闭 CSRF 之前先确认认证方式：表单登录 + Session Cookie 必须保留 CSRF；无状态 Bearer Token 才可能不需要。不要为了「前端能 POST 登录」直接 `.csrf(csrf -> csrf.disable())`，正确做法是携带 CSRF 令牌，见 [CSRF](../05-web-protection/01-csrf.md)。
:::

## 5. 常见问题

| 现象 | 常见原因 |
|---|---|
| 登录后反复跳登录页 | 登录页未 `permitAll`，或 Cookie/Session 未保存 |
| `POST /login` 返回 `403` | 缺少 CSRF 令牌 |
| 登录成功但接口仍 `401` | 前后端分离下未保存 Session 或未携带凭证 |
| 自定义成功处理器不生效 | 同时调用了 `defaultSuccessUrl`，后者覆盖了处理器 |
| 返回 JSON 但中文乱码 | 未设置 `CharacterEncoding` 为 UTF-8 |

# Session 管理

> [← 返回知识地图](../index.md)

## 1. Session 策略

表单登录成功后，认证结果写入 Session 中的 `SecurityContext`，后续请求从 Session 恢复身份。可用 `SessionCreationPolicy` 调整策略：

| 策略 | 含义 | 适用场景 |
|---|---|---|
| `ALWAYS` | 总是创建 Session | 传统浏览器应用 |
| `IF_REQUIRED` | 需要时创建（默认） | 多数应用 |
| `NEVER` | 不主动创建，但会用已有 Session | 特殊集成场景 |
| `STATELESS` | 不创建也不使用 Session | 纯 Bearer Token 无状态 API |

```java
http.sessionManagement(session -> session
        .sessionCreationPolicy(SessionCreationPolicy.IF_REQUIRED));
```

设为 `STATELESS` 时，表单登录无法维持登录状态；该模式应与 Token 认证配套。

## 2. Session 固定攻击防护

`sessionManagement` 默认开启 `migrationState`（原 `sessionFixation()`），登录时迁移 Session ID：

```java
http.sessionManagement(session -> session
        .sessionFixation(fixation -> fixation.migrateSession()));
```

- `migrateSession()`：保留原 Session 属性，换发新 Session ID（默认）。
- `newSession()`：创建全新 Session，不复制属性，安全性更高。
- `none()`：不换发 ID，存在 Session 固定攻击风险，不要使用。

## 3. 并发会话控制

限制同一用户的会话数量，可配合「后登录挤掉先前登录」：

```java
http.sessionManagement(session -> session
        .maximumSessions(1)
        .maxSessionsPreventsLogin(false)
        .expiredUrl("/login?expired"));
```

- `maxSessionsPreventsLogin(false)`：新登录使旧 Session 失效；
- `true`：拒绝新登录，保留旧 Session。

要让失效检测生效，需要注册 `HttpSessionEventPublisher`，否则 Session 销毁事件不会通知 Spring Security。

## 4. 权限变更一致性

表单登录的权限快照保存在 Session 的 `SecurityContext` 中。数据库权限变更后：

```mermaid
stateDiagram-v2
    [*] --> 登录成功: 权限写入 Session
    登录成功 --> 数据库权限变更: 管理员撤销权限
    数据库权限变更 --> 旧Session仍可用: Session 中仍是旧权限
    旧Session仍可用 --> 重新认证: 登出/超时/主动失效
    重新认证 --> 新权限生效: 重新加载 UserDetails
```

可选解决方案：

1. 权限变更后主动使目标用户 Session 失效；
2. 在 Session 中保存权限版本号，每次请求比对数据库的当前版本；
3. 使用带主动失效能力的权限缓存；
4. 要求权限变更后重新登录。

HTTP Basic 每次请求都重新加载用户，天然不存在该问题，见 [HTTP Basic](../02-authentication/02-http-basic.md#2-无状态特性)。

## 5. 登出

```java
http.logout(logout -> logout
        .logoutUrl("/logout")
        .logoutSuccessUrl("/login?logout")
        .invalidateHttpSession(true)
        .deleteCookies("JSESSIONID"));
```

- 默认登出地址是 `POST /logout`，需要携带 CSRF 令牌；无令牌时返回 `403`。
- `invalidateHttpSession(true)` 使 Session 失效，默认值。
- 当前 Spring Security 版本默认返回 `204`；配置 `logoutSuccessUrl` 后跳转指定页面。
- 前后端分离时实现 `LogoutSuccessHandler` 返回 JSON，见 [表单登录](../02-authentication/01-form-login.md#4-前后端分离返回-json)。

## 6. 常见问题

| 现象 | 常见原因 |
|---|---|
| 表单登录后仍反复跳登录页 | Cookie 未保存、Session 策略或跨域配置错误 |
| 撤销权限后仍能访问 | Session 缓存旧 `SecurityContext`，需重新认证 |
| 并发登录限制不生效 | 未注册 `HttpSessionEventPublisher` |
| `POST /logout` 返回 `403` | 缺少 CSRF 令牌 |
| 设置 `STATELESS` 后登录失效 | 表单登录需要 Session，与无状态策略冲突 |

# HTTP Basic

> [← 返回知识地图](../index.md)

## 1. 启用与请求格式

```java
http.httpBasic(Customizer.withDefaults());
```

客户端在请求头携带用户名和密码：

```http
Authorization: Basic dXNlcjoxMjM0NTY=
```

`dXNlcjoxMjM0NTY=` 是 `user:123456` 的 Base64 编码。服务端由 `BasicAuthenticationFilter` 解码并封装为认证 Token，再交给 `AuthenticationManager`。

:::warning
Base64 只是编码，不是加密。HTTP Basic 必须运行在 HTTPS 下，否则凭证等同明文传输。
:::

## 2. 无状态特性

HTTP Basic 每次请求都携带凭证，`BasicAuthenticationFilter` 每次都会重新执行认证：

- 每次请求都会调用 `UserDetailsService` 和 `PasswordEncoder`；
- 不需要 Session，服务端不保存登录状态；
- 数据库权限变更后，下一次请求立即生效（区别于表单登录的 Session 缓存）。

这正是 [RBAC 权限变更](../04-rbac/01-rbac-model.md#权限变更与-session) 中「Basic 立即生效、表单登录可能延迟」的原因。

## 3. 与表单登录共存

同时启用两种认证时：

```java
http.formLogin(Customizer.withDefaults())
    .httpBasic(Customizer.withDefaults());
```

- 带 `Authorization: Basic` 的请求由 Basic 过滤器认证；
- 浏览器访问页面走表单登录流程；
- 匿名请求的响应取决于认证入口点：配置 Basic 后通常返回 `401` 并带 `WWW-Authenticate: Basic` challenge；仅表单登录时通常 `302` 跳转 `/login`。

## 4. 适用场景

| 场景 | 是否推荐 |
|---|---|
| 内部服务、脚本调用、临时调试 | 推荐，配合 HTTPS |
| 浏览器终端用户应用 | 不推荐，登出困难、样式不可控 |
| 前后端分离生产应用 | 不推荐，优先 Bearer Token + 无状态方案 |
| 生产系统对外 API | 仅在 HTTPS + 短期凭证下谨慎使用 |

HTTP Basic 不等于 JWT。JWT 需要自行处理签发、刷新、撤销与密钥管理，见 [安全响应头与 CORS](../05-web-protection/03-security-headers-and-cors.md) 与 [排错与生产检查](../06-integration/03-troubleshooting.md)。

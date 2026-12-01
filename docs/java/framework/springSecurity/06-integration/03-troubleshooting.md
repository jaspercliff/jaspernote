# 排错与生产检查

> [← 返回知识地图](../index.md)

## 1. 常见问题

| 现象 | 常见原因 |
|---|---|
| 所有接口都要求登录 | 没有配置 `SecurityFilterChain`，或具体规则被 `anyRequest()` 提前截获 |
| 未登录返回 `401` 而不是登录页 | 配置了 JSON 认证入口或启用了 Basic |
| 表单登录后仍反复跳登录 | Cookie 未保存/发送、Session 策略或跨域配置错误 |
| 密码明明正确却认证失败 | 数据库密码不是 BCrypt，或 `PasswordEncoder` 不匹配 |
| `hasRole("USER")` 不通过 | 用户没有 `USER` 角色，或权限未映射为 `ROLE_USER` |
| 方法注解不生效 | 未开启 `@EnableMethodSecurity`，或同类方法直接调用绕过代理 |
| 撤销权限后表单登录仍可访问 | Session 缓存旧 `SecurityContext`，需重新认证或主动失效 |
| `POST` / `DELETE` 返回 `403` | 通常是没有携带 CSRF 令牌 |
| Flyway 找不到表 | `schemas`、`default-schema`、`locations` 或 history 表配置不正确 |
| 测试连接失败 | 本地 PostgreSQL 未启动，或连接参数不匹配 |
| 跨域请求被浏览器拦截 | CORS 未配置或来源不在白名单，见 [安全响应头与 CORS](../05-web-protection/03-security-headers-and-cors.md) |

## 2. 排查顺序

```mermaid
flowchart TD
    A["请求异常"] --> B{"状态码"}
    B -->|401| C["认证问题<br/>凭证 / SecurityFilterChain / 认证入口"]
    B -->|403| D{"是否有有效身份"}
    D -->|否| E["CSRF 令牌 / 认证入口配置"]
    D -->|是| F["URL 权限 / 方法权限 / Session 旧权限"]
    C --> G["检查 UserDetailsService<br/>PasswordEncoder / 数据库数据"]
    F --> H["检查 GrantedAuthority 集合<br/>注解与代理 / Session 一致性"]
```

具体检查点：

1. 看过滤器链是否生效：启动时观察 `FilterChainProxy` 的日志输出。
2. 看当前主体：在调试断点处打印 `SecurityContextHolder.getContext().getAuthentication()`。
3. 看权限集合：确认 `getAuthorities()` 中是否包含期望的 `ROLE_xxx` / `xxx:yyy`。
4. 看请求顺序：确认 `requestMatchers` 中更具体的路径在前。
5. 看浏览器：Network 面板检查 Cookie、CSRF 令牌、302 跳转链。

## 3. 生产环境检查

- 种子账号必须更换或删除，补齐注册、改密、账号锁定、审计和防自我锁定。
- 全站 HTTPS，保留 HSTS 与安全响应头，见 [安全响应头与 CORS](../05-web-protection/03-security-headers-and-cors.md#1-默认安全响应头)。
- 密码使用 BCrypt 等自适应哈希，禁止 `{noop}`，见 [密码编码](../02-authentication/03-password-encoder.md)。
- 最小权限原则，角色与操作权限分开设计，见 [RBAC 生产检查](../04-rbac/01-rbac-model.md#8-生产检查)。
- 权限变更关注 Session 与缓存一致性，见 [Session 管理](../05-web-protection/02-session.md#4-权限变更一致性)。
- 保留必要的安全响应头、CSRF 和 Session 防护。
- 为登录失败、锁定、登出、权限拒绝和敏感操作配置审计监控。
- 当前 demo 只实现功能权限 RBAC；部门、本人数据等行级权限需要单独策略或 PostgreSQL RLS。
- 无状态 API 再评估 Bearer Token、CORS、令牌过期与撤销；JWT 不是 Starter 的默认行为。

> `java-lab` 的 `common-security-spring-boot-starter` 负责字段脱敏，与官方 `spring-boot-starter-security` 不是同一件事，不要混淆。

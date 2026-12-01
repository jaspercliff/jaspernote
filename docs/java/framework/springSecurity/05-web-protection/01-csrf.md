# CSRF

> [← 返回知识地图](../index.md)

## 1. 攻击原理

CSRF（Cross-Site Request Forgery，跨站请求伪造）利用浏览器自动携带 Cookie 的特性：用户已登录 A 站，访问恶意 B 站时，B 站诱导浏览器向 A 站发起请求，Cookie 被自动带上，A 站误以为是用户本人操作。

```mermaid
sequenceDiagram
    participant U as 用户浏览器
    participant A as 站点 A（已登录）
    participant B as 恶意站点 B

    U->>A: 登录，获得 Session Cookie
    U->>B: 访问恶意页面
    B-->>U: 隐藏表单/图片，指向 A 的 POST 接口
    U->>A: 浏览器自动携带 Cookie 发起请求
    A->>A: Cookie 有效，误判为用户操作
    Note over A: 若无 CSRF 令牌，危险操作被执行
```

关键点：**Cookie 会被浏览器自动携带**，攻击者不需要知道 Cookie 内容。

## 2. Spring Security 的默认防护

Spring Security 默认开启 CSRF，由 `CsrfFilter` 校验。服务端为每个 Session 生成 `_csrf` 令牌，状态变更请求（`POST` / `PUT` / `PATCH` / `DELETE`）必须携带令牌。

令牌传递方式：

| 方式 | 适用场景 |
|---|---|
| 表单隐藏字段 `_csrf` | 服务端渲染页面、Thymeleaf / Freemarker |
| 请求头 `X-CSRF-TOKEN` | 前后端分离，前端从接口或页面获取 |
| Cookie + 请求头 | SPA，配合 `CookieCsrfTokenRepository.withHttpOnlyFalse()` |

```java
.http(csrf -> csrf
        .csrfTokenRepository(CookieCsrfTokenRepository.withHttpOnlyFalse()))
```

需要同源策略配合：前端能读到 CSRF Cookie，但浏览器同源策略保证其他站点读不到。

## 3. 何时可以关闭

只有明确无状态、不依赖 Cookie 自动认证的场景才考虑关闭：

```java
http.csrf(csrf -> csrf.disable());
```

适用条件：

- 认证完全依赖 Bearer Token，浏览器不会自动携带；
- 不使用 Session Cookie；
- 已评估令牌存储、CORS 白名单与重放风险。

不适用：

- 表单登录 + Session Cookie 的浏览器应用；
- 任何依赖 Cookie 自动携带身份的接口。

:::warning
CORS 不能替代 CSRF。CORS 限制跨域读取响应，CSRF 防止跨域写入操作，两者解决的是不同问题。详见 [安全响应头与 CORS](03-security-headers-and-cors.md)。
:::

## 4. 常见问题

| 现象 | 常见原因 |
|---|---|
| `POST` / `DELETE` 返回 `403` | 未携带 CSRF 令牌 |
| 登录页提交后 `403` | 自定义登录表单漏了 `_csrf` 隐藏字段 |
| 前端读不到 CSRF Cookie | Cookie 设置了 HttpOnly，需 `withHttpOnlyFalse()` |
| 关闭 CSRF 后仍 `403` | 其他过滤器或网关的防护规则 |
| 测试里 POST 被拒 | 未用 `spring-security-test` 的 `csrf()` 或 `formLogin()` |

# 安全响应头与 CORS

> [← 返回知识地图](../index.md)

## 1. 默认安全响应头

`HeaderWriterFilter` 默认写入以下响应头：

| 响应头 | 默认值 / 作用 |
|---|---|
| `X-Content-Type-Options` | `nosniff`，禁止浏览器 MIME 嗅探 |
| `X-Frame-Options` | `DENY`，防止点击劫持（点击劫持防护） |
| `X-XSS-Protection` | `0`，现代浏览器已弃用该机制 |
| `Strict-Transport-Security` | HSTS，强制 HTTPS（需配置） |
| `Cache-Control` | 敏感页面不缓存 |
| `Content-Security-Policy` | CSP，限制资源加载来源（需配置） |

`X-Frame-Options` 和 CSP 的 `frame-ancestors` 共同防点击劫持；现代浏览器优先看 CSP。

配置示例：

```java
http.headers(headers -> headers
        .frameOptions(frame -> frame.sameOrigin())
        .httpStrictTransportSecurity(hsts -> hsts
                .maxAgeInSeconds(31536000)
                .includeSubDomains(true))
        .contentSecurityPolicy(csp -> csp
                .policyDirectives("default-src 'self'; frame-ancestors 'self'")));
```

:::warning
这里的 `maxAgeInSeconds` 与 CSP 字符串属于安全策略配置，建议集中到配置常量类，不要在代码里散落魔法值。
:::

## 2. HSTS 注意点

- HSTS 只在 HTTPS 响应中生效，浏览器缓存期间会强制HTTPS；
- `includeSubDomains(true)` 会影响所有子域名，开启前确认子域名都支持 HTTPS；
- 首次访问仍走明文 HTTP，生产环境建议在网关层配置 HTTPS 跳转。

## 3. CORS

CORS（Cross-Origin Resource Sharing）解决「浏览器允许跨域读取响应」的问题，由 `CorsFilter` 处理预检请求：

```java
http.cors(cors -> cors.configurationSource(request -> {
    CorsConfiguration config = new CorsConfiguration();
    config.setAllowedOrigins(List.of("https://frontend.example.com"));
    config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE"));
    config.setAllowedHeaders(List.of("Authorization", "Content-Type", "X-CSRF-TOKEN"));
    config.setAllowCredentials(true);
    return config;
}));
```

要点：

1. `allowCredentials(true)` 时，`allowedOrigins` 不能是 `*`，必须明确域名。
2. 预检请求（`OPTIONS`）需要放行，Spring Security 会先于授权过滤器处理。
3. 与 CSRF 配合：前端跨域携带 Cookie 时，仍需 CSRF 令牌。

## 4. CORS 与 CSRF 的区别

| 维度 | CORS | CSRF |
|---|---|---|
| 目标 | 允许/限制跨域**读取**响应 | 阻止跨站**写入**操作 |
| 执行方 | 浏览器根据响应头决定 | 服务端校验令牌 |
| 默认状态 | 浏览器默认禁止跨域读取 | Spring Security 默认开启防护 |
| Cookie 自动携带 | 相关，`allowCredentials` 控制 | 核心成因 |

**CORS 白名单不是 CSRF 防护**。即使限制了来源，表单提交、图片标签等简单请求仍可能跨域发出；CSRF 令牌仍是必要防线，见 [CSRF](01-csrf.md)。

## 5. 常见问题

| 现象 | 常见原因 |
|---|---|
| 页面被拒绝嵌入 iframe | `X-Frame-Options: DENY`，按业务改为 `SAMEORIGIN` 或配置 CSP |
| 跨域请求被浏览器拦截 | CORS 未配置或来源不在白名单 |
| 预检请求返回 `401` / `403` | `OPTIONS` 未被放行 |
| 带 Cookie 的跨域请求失败 | `allowCredentials(true)` 且来源为 `*` |
| HSTS 不生效 | 通过 HTTP 访问，或浏览器未访问过 HTTPS 版本 |

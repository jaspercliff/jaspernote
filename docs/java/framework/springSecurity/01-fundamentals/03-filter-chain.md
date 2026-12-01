# 过滤器链

> [← 返回知识地图](../index.md)

Servlet 应用中，Spring Security 的入口是一组过滤器。理解三层包装关系，才能解释「为什么配置了 Bean 就自动生效」「为什么自定义过滤器要插到指定位置」。

## 1. 三层包装

```mermaid
flowchart LR
    R["Servlet 容器<br/>Tomcat"] --> D["DelegatingFilterProxy<br/>桥接 Servlet Filter → Spring Bean"]
    D --> F["FilterChainProxy<br/>Spring Security 总入口"]
    F --> C1["SecurityFilterChain A<br/>匹配 /api/**"]
    F --> C2["SecurityFilterChain B<br/>默认链"]
    C1 --> L1["内部过滤器列表<br/>按序执行"]
    C2 --> L2["内部过滤器列表<br/>按序执行"]
```

| 层 | 类型 | 职责 |
|---|---|---|
| 桥接层 | `DelegatingFilterProxy` | 让 Servlet 容器的 Filter 委托给 Spring 容器中的 Bean |
| 总入口 | `FilterChainProxy` | 根据请求路径选择第一个匹配的 `SecurityFilterChain` |
| 规则链 | `SecurityFilterChain` | 持有有序的过滤器列表，真正执行安全逻辑 |

`SecurityFilterChain` 由 `HttpSecurity` 构建。多个链时，更具体的 `securityMatcher` 应放在前面：

```java
@Bean
@Order(1)
SecurityFilterChain apiSecurityFilterChain(HttpSecurity http) throws Exception {
    return http.securityMatcher("/api/**")
            .authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
            .httpBasic(Customizer.withDefaults())
            .build();
}

@Bean
SecurityFilterChain defaultSecurityFilterChain(HttpSecurity http) throws Exception {
    return http.authorizeHttpRequests(auth -> auth.anyRequest().permitAll())
            .build();
}
```

## 2. 常用过滤器的执行顺序

顺序由 Spring Security 固化，不能随便调整。掌握关键节点即可定位大部分问题：

| 顺序 | 过滤器 | 作用 |
|---|---|---|
| 靠前 | `SecurityContextHolderFilter` | 从 Session 加载 `SecurityContext`，请求结束后清理 |
| 靠前 | `HeaderWriterFilter` | 写入安全响应头 |
| 靠前 | `CsrfFilter` | 校验 CSRF 令牌 |
| 靠前 | `CorsFilter` | 处理 CORS 预检 |
| 认证 | `UsernamePasswordAuthenticationFilter` | 处理 `POST /login` |
| 认证 | `BasicAuthenticationFilter` | 解析 `Authorization: Basic` |
| 认证 | `BearerTokenAuthenticationFilter` | 解析 Bearer Token |
| 中段 | `AnonymousAuthenticationFilter` | 未认证时写入匿名主体 |
| 中段 | `SessionManagementFilter` | 会话固定防护、并发控制 |
| 靠后 | `ExceptionTranslationFilter` | 捕获认证/授权异常，转 `401` / `403` |
| 最后 | `AuthorizationFilter` | 执行 URL 级授权判断 |

`ExceptionTranslationFilter` 必须位于 `AuthorizationFilter` 之前，否则 `AccessDeniedException` 无法被转换为响应。

## 3. 一次请求的执行时序

```mermaid
sequenceDiagram
    participant C as Client
    participant D as DelegatingFilterProxy
    participant P as FilterChainProxy
    participant S as SecurityContextHolderFilter
    participant A as 认证过滤器
    participant Z as AuthorizationFilter
    participant E as ExceptionTranslationFilter
    participant App as Controller

    C->>D: HTTP 请求
    D->>P: doFilter
    P->>P: 选择匹配的 SecurityFilterChain
    P->>S: 加载/建立 SecurityContext
    S->>A: 继续过滤器链
    A->>A: 认证成功则写入 Authentication
    A->>Z: 继续过滤器链
    Z->>Z: URL 授权判断
    alt 授权失败
        Z--xE: 抛出 AccessDeniedException
        E-->>C: 401 / 403 / 跳转登录页
    else 授权通过
        Z->>App: 进入应用
        App-->>C: ApiResult 响应
    end
    S->>S: 清理 SecurityContext
```

## 4. 插入自定义过滤器

常用三种插入位置，按需求选择：

```java
http.addFilterBefore(new MyFilter(), UsernamePasswordAuthenticationFilter.class);
http.addFilterAfter(new MyFilter(), AnonymousAuthenticationFilter.class);
http.addFilterAt(new MyFilter(), BasicAuthenticationFilter.class);
```

- 需要在认证前读取 Token：放在 `UsernamePasswordAuthenticationFilter` 之前。
- 需要拿到认证后的主体：放在 `AnonymousAuthenticationFilter` 之后。
- 不要在 `AuthorizationFilter` 之后插入安全检查，那里已经放行。

自定义过滤器若抛异常，要考虑是否被 `ExceptionTranslationFilter` 捕获。通常继承 `OncePerRequestFilter` 保证一次请求只执行一次。

## 5. 与 Spring MVC 的边界

`SecurityFilterChain` 在 DispatcherServlet **之前**执行，因此：

1. URL 授权基于 Servlet 请求路径，和方法映射是两套机制。
2. `HandlerInterceptor` 晚于安全过滤器，不能替代 URL 授权。
3. 方法级授权发生在 Controller 被代理调用时，早于业务逻辑，晚于 URL 授权。

先后关系总结见 [知识地图总览](../index.md#总览一次请求的完整链路)。

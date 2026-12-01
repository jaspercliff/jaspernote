# Spring Security 知识地图

Spring Security 是 Spring 生态的认证与授权框架。Servlet 应用的本质是**一组过滤器**：请求先经过 `FilterChainProxy` 管理的 `SecurityFilterChain`，完成 `SecurityContext` 建立、认证、授权与异常处理，再进入 Controller；方法级授权则由 Spring AOP 在业务方法调用处二次把关。

本系列按「核心概念 → 认证 → 授权 → RBAC → Web 防护 → Spring Boot 集成」六层组织，对应源码位于 `java-lab` 的 `spring-boot-starter-security-demo` 模块。

> 版本基线：Spring Boot 3.5.x / Spring Security 6.5（Boot 3 起不再使用 `WebSecurityConfigurerAdapter`）。示例遵循工程规范：`@RequiredArgsConstructor` + `final` 注入、枚举实现 `IEnum`、MapStruct 属性转换、`ApiResult` 统一响应、`common-trace-spring-boot-starter` 链路追踪、Flyway 管理数据库脚本。

## 一、核心概念

| 主题 | 核心内容 |
|---|---|
| [认证与授权](01-fundamentals/01-authentication-and-authorization.md) | Authentication / Authorization 的区别、401 与 403、核心对象体系 |
| [SecurityContext 与关键对象](01-fundamentals/02-security-context-and-objects.md) | `SecurityContextHolder`、`Authentication`、`UserDetails`、核心对象类图 |
| [过滤器链](01-fundamentals/03-filter-chain.md) | `DelegatingFilterProxy` → `FilterChainProxy` → `SecurityFilterChain`、关键过滤器顺序 |

## 二、认证

| 主题 | 核心内容 |
|---|---|
| [表单登录](02-authentication/01-form-login.md) | 默认登录页、`/login` 流程、前后端分离下的 JSON 认证入口 |
| [HTTP Basic](02-authentication/02-http-basic.md) | `Authorization: Basic` 头、Base64 不是加密、适用范围 |
| [密码编码](02-authentication/03-password-encoder.md) | BCrypt、`DelegatingPasswordEncoder`、禁用 `{noop}`、升级策略 |

## 三、授权

| 主题 | 核心内容 |
|---|---|
| [URL 授权](03-authorization/01-url-authorization.md) | `authorizeHttpRequests`、`requestMatchers` 顺序、`hasRole` / `hasAuthority` |
| [方法级授权](03-authorization/02-method-security.md) | `@EnableMethodSecurity`、`@PreAuthorize`、SpEL、代理失效场景 |

## 四、RBAC

| 主题 | 核心内容 |
|---|---|
| [RBAC 模型与动态权限](04-rbac/01-rbac-model.md) | 用户—角色—权限三表、Flyway 建表、认证时加载权限、权限变更与 Session |

## 五、Web 防护

| 主题 | 核心内容 |
|---|---|
| [CSRF](05-web-protection/01-csrf.md) | 攻击原理、令牌传递、何时可以关闭 |
| [Session 管理](05-web-protection/02-session.md) | 会话策略、Session 固定攻击、权限变更一致性 |
| [安全响应头与 CORS](05-web-protection/03-security-headers-and-cors.md) | HSTS、X-Frame-Options、CSP、CORS 与 CSRF 的关系 |

## 六、Spring Boot 集成

| 主题 | 核心内容 |
|---|---|
| [依赖与配置](06-integration/01-dependencies-and-config.md) | Starter、Flyway、`SecurityFilterChain`、构造器注入与工程规范 |
| [测试](06-integration/02-testing.md) | `spring-security-test`、`httpBasic` / `formLogin` / `@WithMockUser` |
| [排错与生产检查](06-integration/03-troubleshooting.md) | 常见问题、生产环境检查清单 |

已有实战记录：[Spring Boot 集成 Spring Security 实战](../springboot/integration/security.md)（PostgreSQL 动态 RBAC demo）。

## 总览：一次请求的完整链路

```mermaid
flowchart TD
    REQ["HTTP 请求"] --> DP["DelegatingFilterProxy<br/>Servlet 容器 → Spring 容器桥接"]
    DP --> FP["FilterChainProxy<br/>按路径选择 SecurityFilterChain"]
    FP --> CTX["SecurityContextHolderFilter<br/>加载 / 建立 SecurityContext"]
    CTX --> SEC["安全过滤器<br/>CSRF · HeaderWriter · CORS"]
    SEC --> AUTH["认证过滤器<br/>表单登录 / Basic / Bearer"]
    AUTH --> ANON["AnonymousAuthenticationFilter<br/>未认证时写入匿名主体"]
    ANON --> AZ["AuthorizationFilter<br/>URL 级授权判断"]
    AZ -->|"通过"| CTRL["Controller"]
    AZ -->|"拒绝"| EH["ExceptionTranslationFilter<br/>401 / 403 / 跳转登录页"]
    CTRL --> AOP["Spring AOP<br/>@PreAuthorize 方法级授权"]
    AOP --> RESP["响应 + SecurityContextHolder 清理"]
```

三层入口要分清：**Servlet 过滤器链**负责粗粒度的 URL 收口，**Spring AOP**负责细粒度的方法级授权，**业务层**负责行级数据权限。三者叠加而非互相替代，见 [RBAC 数据权限边界](04-rbac/01-rbac-model.md#数据权限边界)。

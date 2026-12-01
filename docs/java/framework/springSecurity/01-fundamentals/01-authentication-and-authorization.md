# 认证与授权

> [← 返回知识地图](../index.md)

## 1. 概念区分

- **认证（Authentication）**：确认「你是谁」，凭证可以是用户名密码、令牌、证书。
- **授权（Authorization）**：确认「你能做什么」，依据角色、权限或数据范围。

两个概念顺序固定：先认证出主体身份，再判断主体是否有权访问资源。

| 场景 | 典型状态码 | 说明 |
|---|---|---|
| 未认证访问受保护资源 | `401 Unauthorized` | 表单登录配置下通常先 `302` 跳转 `/login` |
| 已认证但权限不足 | `403 Forbidden` | 主体已知，但缺少必要权限 |
| CSRF 令牌缺失 | `403 Forbidden` | 与授权无关，属于 Web 防护拦截 |

> `401` 与 `403` 的判断发生在 `ExceptionTranslationFilter`：它捕获下游抛出的 `AuthenticationException` 和 `AccessDeniedException`，分别交给认证入口点和访问拒绝处理器。

## 2. 核心对象体系

下图是认证授权链路中的主要类型关系（PlantUML 源码见 [assets/core-objects.puml](../assets/core-objects.puml)）：

![Spring Security 核心对象类图](../assets/core-objects.svg)

| 类型 | 作用 | 常见误区 |
|---|---|---|
| `Principal` | 当前主体身份 | 表单登录成功后 `getPrincipal()` 通常是 `UserDetails`，不是字符串 |
| `Credentials` | 凭证（密码等） | 认证成功后一般会被擦除，不要依赖它 |
| `Authentication` | 认证请求或结果 | 判断身份用 `getName()`，不要强转 `getPrincipal()` |
| `GrantedAuthority` | 单项权限 | 角色本质也是权限，默认前缀 `ROLE_` |
| `SecurityContext` | 保存当前请求的 `Authentication` | 请求结束后由过滤器清理 |
| `SecurityContextHolder` | 访问当前线程的 `SecurityContext` | 默认基于 `ThreadLocal`，异步线程需显式传递 |
| `UserDetails` | 用户账号状态与权限集合 | 不要直接把数据库实体当作 `UserDetails` 返回给接口 |
| `UserDetailsService` | 按用户名加载用户 | 只负责加载，不负责校验密码 |

## 3. 角色与权限的表示

Spring Security 内部只有 `GrantedAuthority` 一种权限载体，角色通过约定前缀区分：

```java
public final class SecurityAuthorities {

    public static final String ROLE_PREFIX = "ROLE_";
    public static final String ROLE_USER = ROLE_PREFIX + "USER";
    public static final String ROLE_ADMIN = ROLE_PREFIX + "ADMIN";
    public static final String AUTHORITY_USER_READ = "user:read";
    public static final String AUTHORITY_RBAC_MANAGE = "rbac:manage";

    private SecurityAuthorities() {
    }
}
```

- `hasRole("USER")` 内部检查 `ROLE_USER`，不要写成 `hasRole("ROLE_USER")`，否则会变成 `ROLE_ROLE_USER`。
- `hasAuthority("user:read")` 检查原始权限字符串，不做前缀补全。
- 权限 code 建议集中常量化，避免在 SpEL 表达式和注解中散落魔法字符串。

> 角色与操作权限应当分开设计：角色用于粗粒度归类，操作权限用于细粒度授权。完整模型见 [RBAC 模型与动态权限](../04-rbac/01-rbac-model.md)。

## 4. 两条授权路径

```mermaid
sequenceDiagram
    participant C as Client
    participant F as AuthorizationFilter
    participant Ctrl as Controller
    participant AOP as MethodSecurityInterceptor
    participant Svc as Service

    C->>F: HTTP 请求
    F->>F: hasRole / hasAuthority 判断 URL 权限
    alt URL 权限不足
        F-->>C: 403
    else URL 权限通过
        F->>Ctrl: 进入 Controller
        Ctrl->>AOP: 代理调用 @PreAuthorize 方法
        AOP->>AOP: SpEL 判断方法权限
        alt 方法权限不足
            AOP-->>C: AccessDeniedException → 403
        else 方法权限通过
            AOP->>Svc: 执行业务方法
            Svc-->>C: ApiResult 响应
        end
    end
```

URL 授权适合同一路径的整体收口，方法级授权适合细分到具体操作。注意事项：

1. URL 授权在过滤器中执行，早于 Controller；方法级授权依赖 AOP 代理。
2. `@PreAuthorize` 等方法需要经过 Spring 代理调用，同类内部直接调用会绕过检查。
3. 数据范围（本人、部门、租户）不属于这两层，需在查询条件或数据库行级策略中处理。

继续阅读：[SecurityContext 与关键对象](02-security-context-and-objects.md) · [过滤器链](03-filter-chain.md)。

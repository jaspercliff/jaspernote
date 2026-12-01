# 方法级授权

> [← 返回知识地图](../index.md)

## 1. 启用

Spring Boot 3 / Security 6 使用 `@EnableMethodSecurity`，旧版 `@EnableGlobalMethodSecurity` 已过时：

```java
@Configuration
@EnableMethodSecurity
public class MethodSecurityConfig {
}
```

`@EnableMethodSecurity` 底层通过 `MethodSecurityInterceptor` + AOP 代理实现，早于业务方法体执行。

## 2. 常用注解

| 注解 | 执行时机 | 示例 |
|---|---|---|
| `@PreAuthorize` | 方法执行前 | `@PreAuthorize("hasAuthority('user:read')")` |
| `@PostAuthorize` | 方法返回后 | 根据返回值决定是否放行 |
| `@PreFilter` / `@PostFilter` | 执行前/后过滤集合参数或返回值 | `@PostFilter("hasPermission(filterObject, 'read')")` |
| `@Secured` | 方法执行前 | `@Secured("ROLE_ADMIN")`，不支持 SpEL |
| `@RolesAllowed` | 方法执行前 | JSR-250 标准注解 |

推荐 `@PreAuthorize`：支持 SpEL、可组合多个条件，且能在方法执行前就拒绝，避免无谓的业务查询。

## 3. 使用示例

```java
@RequiredArgsConstructor
@RestController
@RequestMapping("/api/user")
public class UserController {

    private final UserService userService;

    @PreAuthorize("hasAuthority('user:read')")
    @GetMapping("/profile")
    public ApiResult<UserVO> profile() {
        return ApiResult.success(userService.currentProfile());
    }

    @PreAuthorize("hasRole('ADMIN') and hasAuthority('rbac:manage')")
    @PostMapping("/roles")
    public ApiResult<Void> assignRole(@RequestBody RoleAssignRequest request) {
        userService.assignRole(request);
        return ApiResult.success();
    }
}
```

要点：

1. 权限字符串集中到常量类，SpEL 中可以用 `T(com.jasper.security.SecurityAuthorities).AUTHORITY_USER_READ` 引用，避免魔法值。
2. 方法参数可直接参与 SpEL，例如 `#userId == authentication.name` 实现「只能查自己」。
3. Controller 返回 `ApiResult`，认证与授权异常由全局异常处理器统一包装。

## 4. SpEL 常用表达式

| 表达式 | 含义 |
|---|---|
| `hasRole('ADMIN')` | 拥有 `ROLE_ADMIN` |
| `hasAuthority('user:read')` | 拥有 `user:read` |
| `isAuthenticated()` | 已认证 |
| `isAnonymous()` | 匿名访问 |
| `authentication.name` | 当前用户名 |
| `authentication.principal` | 当前主体对象 |
| `#id == authentication.name` | 参数与当前用户比对 |

复杂规则建议封装成 `PermissionEvaluator` 或自定义 `AuthorizationManager`，避免在注解里堆砌长表达式。

## 5. 代理失效场景

方法级注解依赖 Spring AOP 代理，以下情况会绕过检查：

1. **同类内部直接调用**：`this.methodB()` 不经过代理。
2. **private / final 方法**：CGLIB 无法代理 final 方法，JDK 代理只覆盖接口方法。
3. **对象不是 Spring Bean**：`new` 出来的实例没有代理。
4. **自调用通过 AopContext**：可用 `AopContext.currentProxy()` 兜底，但耦合较高，不推荐作为常规方案。

更稳妥的做法是把需要授权的方法移到另一个 Service，通过依赖注入调用。

## 6. 与 URL 授权的关系

两者叠加、互不替代：

| 层级 | 机制 | 粒度 |
|---|---|---|
| URL 授权 | `AuthorizationFilter`，Servlet 过滤器 | 路径整体收口 |
| 方法授权 | `MethodSecurityInterceptor`，AOP | 具体操作 |
| 数据权限 | Service / Repository 查询条件或 PostgreSQL RLS | 行级数据 |

RBAC 中撤销权限后，URL 检查可能仍通过（角色还在），但方法级检查返回 `403`，见 [RBAC 授权流程](../04-rbac/01-rbac-model.md#授权流程)。

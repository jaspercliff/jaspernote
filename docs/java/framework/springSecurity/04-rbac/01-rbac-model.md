# RBAC 模型与动态权限

> [← 返回知识地图](../index.md)

RBAC（Role-Based Access Control）通过「用户 → 角色 → 权限」关系控制功能访问。示例对应 `java-lab` 的 PostgreSQL RBAC demo，schema 为 `security_demo`。

## 1. 模型

```mermaid
erDiagram
    SYS_USER ||--o{ SYS_USER_ROLE : has
    SYS_ROLE ||--o{ SYS_USER_ROLE : mapped
    SYS_ROLE ||--o{ SYS_ROLE_PERMISSION : has
    SYS_PERMISSION ||--o{ SYS_ROLE_PERMISSION : mapped

    SYS_USER {
        bigint id PK
        varchar username
        varchar password
        boolean enabled
    }
    SYS_ROLE {
        bigint id PK
        varchar code
        varchar name
        boolean enabled
    }
    SYS_PERMISSION {
        bigint id PK
        varchar code
        varchar name
        boolean enabled
    }
    SYS_USER_ROLE {
        bigint user_id PK
        bigint role_id PK
    }
    SYS_ROLE_PERMISSION {
        bigint role_id PK
        bigint permission_id PK
    }
```

| 表 | 关键字段 | 说明 |
|---|---|---|
| `sys_user` | `username`、`password`、`enabled` | 用户与账号状态 |
| `sys_role` | `code`、`name`、`enabled` | 角色，如 `USER`、`ADMIN` |
| `sys_permission` | `code`、`name`、`enabled` | 操作权限，如 `user:read` |
| `sys_user_role` | `user_id`、`role_id` | 用户角色关系，联合主键 |
| `sys_role_permission` | `role_id`、`permission_id` | 角色权限关系，联合主键 |

角色和权限的 code 必须唯一。关联表用联合主键避免重复授权，外键用 `ON DELETE CASCADE` 清理关系。建表脚本由 Flyway 管理（`V1__create_rbac_schema.sql`、`V2__seed_rbac_data.sql`），配置见 [依赖与配置](../06-integration/01-dependencies-and-config.md#3-flyway-与-schema)。

## 2. 种子数据

| 用户 | 角色 | 权限 |
|---|---|---|
| `user` | `USER` | `user:read` |
| `admin` | `ADMIN` | `admin:write`、`rbac:manage` |

权限挂在角色上，不直接挂在用户上。分配角色即继承该角色全部权限，撤销角色则一并失去。

角色 code 用枚举表达并实现项目的 `IEnum<String>`，权限 code 用常量类集中定义：

```java
@Getter
@RequiredArgsConstructor
public enum RoleCodeEnum implements IEnum<String> {

    USER("USER", "普通用户"),
    ADMIN("ADMIN", "管理员");

    private final String code;
    private final String desc;

    @Override
    public String getValue() {
        return code;
    }
}
```

## 3. 认证时加载权限

`UserDetailsService` 按用户名查询账号，再通过关联表查询启用的角色和权限。SQL 放在 Flyway 脚本管理的视图或 Repository 中，不在 Java 代码里拼接：

```sql
WITH user_roles AS (
    SELECT r.id, r.code
    FROM security_demo.sys_user_role ur
    JOIN security_demo.sys_role r ON r.id = ur.role_id
    WHERE ur.user_id = :userId AND r.enabled = TRUE
)
SELECT 'ROLE_' || code AS authority
FROM user_roles
UNION
SELECT p.code AS authority
FROM user_roles ur
JOIN security_demo.sys_role_permission rp ON rp.role_id = ur.id
JOIN security_demo.sys_permission p ON p.id = rp.permission_id
WHERE p.enabled = TRUE
ORDER BY authority;
```

查询结果例如：

```text
ROLE_USER
user:read
```

构造 `UserDetails` 时用 `.authorities(...)`：`hasRole("USER")` 检查 `ROLE_USER`，`hasAuthority("user:read")` 检查原始权限 code。完整加载逻辑见 [SecurityContext 与关键对象](../01-fundamentals/02-security-context-and-objects.md#4-userdetailsservice)。

## 4. 授权流程

一次请求经过两层判断：

1. **URL 授权**：`SecurityFilterChain` 用 `hasRole` 按路径收口，见 [URL 授权](../03-authorization/01-url-authorization.md)。
2. **方法授权**：`@PreAuthorize` 用 `hasAuthority` 检查具体操作，见 [方法级授权](../03-authorization/02-method-security.md)。

```java
.requestMatchers("/api/user/**").hasRole("USER")
```

```java
@PreAuthorize("hasAuthority('user:read')")
@GetMapping("/api/user/profile")
public ApiResult<String> profile() {
    return ApiResult.success("user profile");
}
```

撤销 `USER` 角色的 `user:read` 后：

- 用户仍有 `ROLE_USER`，URL 检查通过；
- 用户没有 `user:read`，方法级检查返回 `403`；
- 重新分配权限后恢复访问。

## 5. 管理接口

| 接口 | 作用 |
|---|---|
| `GET /api/admin/rbac/users/{username}` | 查看用户角色和权限 |
| `POST /api/admin/rbac/users/{userId}/roles/{roleId}` | 分配角色 |
| `DELETE /api/admin/rbac/users/{userId}/roles/{roleId}` | 撤销角色 |
| `POST /api/admin/rbac/roles/{roleId}/permissions/{permissionId}` | 分配权限 |
| `DELETE /api/admin/rbac/roles/{roleId}/permissions/{permissionId}` | 撤销权限 |

管理接口同时要求 `ROLE_ADMIN` 和 `rbac:manage`。服务层使用事务，插入用 `ON CONFLICT DO NOTHING`，重复分配返回影响行数 `0`；不存在的用户、角色或权限返回 `404`。响应统一为 `ApiResult`，见 [集成篇的属性转换与响应](../06-integration/01-dependencies-and-config.md#属性转换与响应)。

## 6. 权限变更与 Session

```mermaid
sequenceDiagram
    participant Admin as 管理员
    participant API as RBAC 管理接口
    participant DB as PostgreSQL
    participant U as 普通用户

    Admin->>API: 撤销角色权限
    API->>DB: DELETE sys_role_permission
    Note over DB: 数据库变更完成
    U->>API: HTTP Basic 请求
    API->>DB: 重新加载权限
    DB-->>API: 新权限集合
    API-->>U: 立即生效 / 拒绝
    Note over U: 表单登录 Session 中<br/>SecurityContext 仍是旧权限
    U->>API: Session 请求
    API-->>U: 可能仍可访问旧权限
```

- **HTTP Basic**：每次请求重新执行 `UserDetailsService`，权限变更立即影响下一次请求。
- **表单登录**：权限保存在 Session 的 `SecurityContext` 中。修改数据库后，旧 Session 可能继续使用旧权限，直到登出或重新认证。
- **生产方案**：会话版本号、主动失效、权限缓存刷新，或权限变更后要求重新登录。

不要假设「数据库改了，当前登录用户马上变」。

## 7. 数据权限边界

上述 RBAC 控制「能不能调用某个功能」，不自动控制「能看哪些行」。部门、本人、租户等数据范围通常需要：

- 在 Service / Repository 查询中加入数据范围条件；
- 使用独立的数据权限策略；
- 或使用 PostgreSQL Row-Level Security。

RBAC 权限 code 可以作为数据策略的输入，但不能替代行级过滤。

## 8. 生产检查

- 角色与权限分离，遵循最小权限原则。
- 不允许普通用户维护角色权限。
- 管理接口记录操作人、目标、变更前后值和时间。
- 防止管理员撤销自己的最后一个管理角色造成自我锁定。
- 种子账号仅用于开发，生产必须删除或改密。
- 密码用 BCrypt 自适应哈希，不保存明文，见 [密码编码](../02-authentication/03-password-encoder.md)。
- 关注权限缓存、Session 与数据库的一致性。
- CSRF、HTTPS、安全响应头和登录审计不能因引入 RBAC 而省略。

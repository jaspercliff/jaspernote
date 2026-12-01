# SecurityContext 与关键对象

> [← 返回知识地图](../index.md)

## 1. SecurityContextHolder

`SecurityContextHolder` 是获取当前用户身份的入口，默认使用 `ThreadLocal` 存储 `SecurityContext`：

```java
Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
String username = authentication.getName();
```

`getName()` 是获取用户名的通用方式。不要假设 `getPrincipal()` 一定是字符串：

- 表单登录成功后，principal 通常是 `UserDetails`；
- JWT 场景可能是自定义的 `UserPrincipal`；
- 匿名请求的 principal 是字符串 `anonymousUser`。

请求结束时 `SecurityContextHolderFilter` 会清理上下文，避免线程复用导致身份串用。异步线程不会自动继承 `ThreadLocal`，需要显式传递：

```java
SecurityContext context = SecurityContextHolder.getContext();
CompletableFuture.runAsync(() -> SecurityContextHolder.setContext(context));
```

生产代码更推荐 `DelegatingSecurityContextExecutor` / `DelegatingSecurityContextRunnable`，避免手动 set 后忘记清理。

## 2. Authentication 的生命周期

| 阶段 | 对象 | 说明 |
|---|---|---|
| 提交凭证 | `UsernamePasswordAuthenticationToken`（未认证） | `isAuthenticated()` 为 `false` |
| 校验 | `DaoAuthenticationProvider` | 调用 `UserDetailsService` 和 `PasswordEncoder` |
| 认证成功 | `UsernamePasswordAuthenticationToken`（已认证） | principal 换成 `UserDetails`，凭证被擦除 |
| 写入上下文 | `SecurityContext` | 由认证过滤器写入 `SecurityContextHolder` |
| 请求结束 | `SecurityContextHolderFilter` | 清理上下文（Session 策略下保存回 Session） |

`AuthenticationManager` 是认证的调度入口，默认实现是 `ProviderManager`，它把请求委托给一组 `AuthenticationProvider`。

## 3. UserDetails 与账号状态

`UserDetails` 承载登录名、密码、权限与账号状态。状态会直接影响认证结果：

```java
UserDetails userDetails = User.withUsername(account.username())
        .password(account.password())
        .disabled(!account.enabled())
        .accountLocked(account.locked())
        .authorities(authorities)
        .build();
```

四个状态方法的含义：

- `isEnabled()`：`false` 时账号被禁用，认证失败。
- `isAccountNonLocked()`：`false` 时账号被锁定，用于失败次数超限。
- `isAccountNonExpired()` / `isCredentialsNonExpired()`：账号与凭证过期。

> 不要把数据库实体直接当作 `UserDetails` 暴露给 Controller。实体含密码哈希，应通过 MapStruct 转换为只含展示字段的 VO，见 [Spring Boot 集成](../06-integration/01-dependencies-and-config.md#属性转换与响应)。

## 4. UserDetailsService

`UserDetailsService` 是加载用户的唯一入口，`DaoAuthenticationProvider` 在认证时调用它：

```java
@RequiredArgsConstructor
@Service
public class RbacUserService implements UserDetailsService {

    private final JdbcClient jdbcClient;

    @Override
    @Transactional(readOnly = true)
    public UserDetails loadUserByUsername(String username) {
        UserAccount account = loadAccount(username);
        List<GrantedAuthority> authorities = loadAuthorities(account.id());
        return User.withUsername(account.username())
                .password(account.password())
                .disabled(!account.enabled())
                .authorities(authorities)
                .build();
    }
}
```

要点：

1. 用 `@RequiredArgsConstructor` + `final` 字段注入，不用字段注入。
2. 查询用户与权限应当只读事务；权限加载逻辑见 [RBAC 模型与动态权限](../04-rbac/01-rbac-model.md#认证时加载权限)。
3. 用户不存在时抛 `UsernameNotFoundException`，不要返回 `null`。
4. `loadUserByUsername` 只负责加载，密码校验由 `PasswordEncoder` 完成。

## 5. PasswordEncoder

```java
@Bean
PasswordEncoder passwordEncoder() {
    return new BCryptPasswordEncoder();
}
```

- 密码必须用 BCrypt 等自适应哈希，禁止明文或 MD5。
- 不要在生产使用 `NoOpPasswordEncoder` / `{noop}`。
- `DelegatingPasswordEncoder` 按哈希前缀（如 `{bcrypt}`）选择编码器，便于渐进升级。详见 [密码编码](../02-authentication/03-password-encoder.md)。

## 6. GrantedAuthority 与权限常量

权限字符串应集中定义，避免散落的魔法值。角色 code 用枚举表达并实现项目的 `IEnum` 接口：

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

`SimpleGrantedAuthority` 是 `GrantedAuthority` 的常用实现，构造时传入权限字符串。角色需加 `ROLE_` 前缀才能被 `hasRole` 识别，常量定义见 [认证与授权](01-authentication-and-authorization.md#3-角色与权限的表示)。

## 7. 常见误区

| 现象 | 原因 |
|---|---|
| `getPrincipal()` 强转 `String` 报 `ClassCastException` | 表单登录后 principal 是 `UserDetails` |
| `hasRole("USER")` 始终不通过 | 权限未映射为 `ROLE_USER` |
| 异步线程拿不到登录用户 | `ThreadLocal` 未传递 |
| 请求结束后用户身份还在 | 自定义过滤器未清理 `SecurityContextHolder` |
| 数据库密码正确但认证失败 | 哈希未加 `{bcrypt}` 前缀或编码器不匹配 |

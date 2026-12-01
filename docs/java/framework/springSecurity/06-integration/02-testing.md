# 测试

> [← 返回知识地图](../index.md)
>
> 完整 14 个测试用例的实战记录见 [Spring Boot 集成 Spring Security 实战](../../springboot/integration/security.md#测试)。

## 1. 依赖与基础配置

```xml
<dependency>
    <groupId>org.springframework.security</groupId>
    <artifactId>spring-security-test</artifactId>
    <scope>test</scope>
</dependency>
```

示例测试连接真实本地 PostgreSQL，由 Flyway 创建 `security_demo` schema：

```java
@SpringBootTest
@AutoConfigureMockMvc
class SecurityIntegrationTest {

    @Autowired
    MockMvc mockMvc;
}
```

> 测试会修改并恢复种子关系，不要与其他环境并发运行同一套测试。

## 2. HTTP Basic 测试

`httpBasic()` 请求构建器自动添加 `Authorization` 头：

```java
mockMvc.perform(get("/api/user/me")
                .with(httpBasic("user", "123456")))
        .andExpect(status().isOk())
        .andExpect(authenticated().withUsername("user"));
```

失败场景：

```java
mockMvc.perform(get("/api/admin/dashboard")
                .with(httpBasic("user", "123456")))
        .andExpect(status().isForbidden());
```

## 3. 表单登录与登出

```java
mockMvc.perform(formLogin().user("user").password("123456"))
        .andExpect(status().is3xxRedirection())
        .andExpect(authenticated().withUsername("user"));

mockMvc.perform(logout())
        .andExpect(status().isNoContent());
```

`formLogin()` 和 `logout()` 会自动处理 CSRF 令牌。直接手写 `post("/login")` 时必须补 `.with(csrf())`，否则返回 `403`。

## 4. 模拟用户

只测试授权规则时可用 `@WithMockUser` 或 `user()` 请求构建器：

```java
@Test
@WithMockUser(username = "tester", roles = "USER")
void urlAuthorization() throws Exception {
    mockMvc.perform(get("/api/user/me"))
            .andExpect(status().isOk());
}
```

```java
mockMvc.perform(get("/api/user/me").with(user("user").roles("USER")))
        .andExpect(status().isOk());
```

:::warning
模拟用户跳过密码校验和 `UserDetailsService`，不能替代真实登录测试。密码、账号状态和权限加载的正确性必须用 `httpBasic()` / `formLogin()` 覆盖。
:::

## 5. 推荐测试矩阵

| 类别 | 场景 |
|---|---|
| 访问控制 | 公开接口匿名可访问、匿名请求 `401` |
| 认证 | Basic 成功/失败、表单登录建立 Session |
| URL 授权 | 越权访问返回 `403` |
| 方法授权 | `user:read` 存在/撤销后的 `200` / `403` |
| RBAC 管理 | 管理接口越权、角色分配与撤销 |
| 动态权限 | 撤销后拒绝、重新授权后恢复 |
| Web 防护 | CSRF 登出、Session 失效 |

## 6. 常见问题

| 现象 | 常见原因 |
|---|---|
| 测试连不上数据库 | 本地 PostgreSQL 未启动或连接参数不匹配 |
| `POST` 测试返回 `403` | 缺少 `.with(csrf())` |
| `@WithMockUser` 通过但真实登录失败 | 密码哈希或 `UserDetailsService` 有问题 |
| 测试互相污染 | 修改了种子关系未恢复，需要事务回滚或显式还原 |
| `formLogin()` 未跳转 | 自定义了成功处理器，断言应改为对应状态码 |

# 密码编码

> [← 返回知识地图](../index.md)

## 1. 为什么用自适应哈希

密码不能明文存储，也不能用 MD5 / SHA 等快速哈希：

- 快速哈希可以被 GPU 高频爆破，且彩虹表可直接命中；
- BCrypt / PBKDF2 / Argon2 等自适应哈希带 salt 和可调 work factor，显著抬高爆破成本。

Spring Security 提供 `PasswordEncoder` 统一抽象：

```java
@Bean
PasswordEncoder passwordEncoder() {
    return new BCryptPasswordEncoder();
}
```

`BCryptPasswordEncoder` 内部生成随机 salt，相同明文每次加密结果都不同；校验时用哈希中保存的 salt 重算并比对。

## 2. DelegatingPasswordEncoder

Spring Security 5+ 默认使用 `DelegatingPasswordEncoder`，按哈希前缀选择具体编码器：

```text
{bcrypt}$2a$10$N9qo8uLOickgx2ZMRZoMye...
{noop}123456
```

- `{bcrypt}` 前缀表示用 BCrypt 校验；
- `{noop}` 表示不加密，仅用于测试或历史数据迁移过渡，**生产禁止使用**；
- 新密码默认用 BCrypt 编码，旧格式可以继续校验，实现渐进升级。

```java
PasswordEncoder encoder = PasswordEncoderFactories.createDelegatingPasswordEncoder();
String encoded = encoder.encode("123456");
boolean matched = encoder.matches("123456", encoded);
```

> 注册用户时统一用 `PasswordEncoder.encode()` 后入库；不要自己拼 `{bcrypt}` 前缀。

## 3. 升级策略

从旧哈希迁移到 BCrypt 的常用做法：

1. 用 `DelegatingPasswordEncoder` 保留旧格式的校验能力。
2. 登录成功且 `encoder.upgradeEncoding(storedHash)` 为 `true` 时，用明文重新编码并更新数据库。
3. 迁移完成后删除旧编码器与 `{noop}` 支持。

```java
if (passwordEncoder.upgradeEncoding(storedPassword)) {
    accountRepository.updatePassword(userId, passwordEncoder.encode(rawPassword));
}
```

## 4. 工程规范衔接

- 密码哈希只存在于数据库与认证链路中，不能进入 `UserVO`。用 MapStruct 转换实体到 VO，见 [Spring Boot 集成](../06-integration/01-dependencies-and-config.md#属性转换与响应)。
- 修改密码接口应要求旧密码校验，并记录审计日志。
- 种子账号仅用于开发，生产必须删除或改密，见 [排错与生产检查](../06-integration/03-troubleshooting.md#生产环境检查)。

## 5. 常见问题

| 现象 | 常见原因 |
|---|---|
| 密码正确却认证失败 | 入库时未用 `PasswordEncoder.encode()`，或编码器不匹配 |
| 报 `There is no PasswordEncoder mapped for the id "null"` | 哈希缺少 `{bcrypt}` 等前缀，且使用了 DelegatingPasswordEncoder |
| 测试环境可以登录、生产不行 | 生产数据库仍保留 `{noop}` 或明文数据 |
| 相同密码加密结果不同 | BCrypt 正常行为，用 `matches()` 校验而非字符串比较 |

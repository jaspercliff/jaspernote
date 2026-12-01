---
sidebar_position: 1
---
# 用户、角色与权限

## 角色与用户

PostgreSQL 中没有独立的“用户”对象，登录用户是具有 `LOGIN` 权限的角色：

```sql
CREATE ROLE app_user LOGIN PASSWORD 'change_me';
CREATE ROLE read_only LOGIN PASSWORD 'change_me';
```

集群级角色可用于多个数据库。角色可以拥有数据库对象，也可以继承其他角色的权限。

```sql
CREATE ROLE app_read;
GRANT CONNECT ON DATABASE app TO app_read;
GRANT app_read TO app_user;
```

## 角色属性

| 属性 | 说明 |
| --- | --- |
| `LOGIN` | 允许登录 |
| `SUPERUSER` | 超级用户，绕过大多数权限检查 |
| `CREATEDB` | 允许创建数据库 |
| `CREATEROLE` | 允许创建、修改和删除角色 |
| `REPLICATION` | 允许流复制 |
| `BYPASSRLS` | 绕过行级安全策略 |
| `INHERIT` | 默认继承所授予角色的权限 |
| `NOINHERIT` | 不自动继承，需要 `SET ROLE` |

```sql
ALTER ROLE app_user WITH LOGIN PASSWORD 'new_password';
ALTER ROLE app_user NOSUPERUSER NOCREATEDB NOCREATEROLE;
```

生产环境不要使用超级用户运行应用。

## 数据库权限

```sql
GRANT CONNECT ON DATABASE app TO app_user;
GRANT CREATE ON DATABASE app TO migration_user;
REVOKE CONNECT ON DATABASE app FROM public;
```

默认情况下，`public` 角色通常拥有 `CONNECT` 和临时创建权限。生产环境可收紧：

```sql
REVOKE ALL ON DATABASE app FROM PUBLIC;
GRANT CONNECT ON DATABASE app TO app_user;
```

## Schema 权限

```sql
CREATE SCHEMA business;

GRANT USAGE ON SCHEMA business TO app_user;
GRANT CREATE ON SCHEMA business TO migration_user;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
```

- `USAGE`：允许访问 Schema 中的对象。
- `CREATE`：允许在 Schema 中创建对象。

只授予 `USAGE` 不足以让用户创建表，但允许访问已有表。

## 表权限

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA business TO app_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA business TO app_user;
```

应用通常不需要 `TRUNCATE`、`REFERENCES`、`TRIGGER` 等权限。

列级权限：

```sql
GRANT SELECT (id, username, email) ON users TO report_user;
GRANT UPDATE (email) ON users TO app_user;
```

## 默认权限

`GRANT ... ON ALL TABLES` 只影响已经存在的表。为后续创建的表设置默认权限：

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE migration_user IN SCHEMA business
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;

ALTER DEFAULT PRIVILEGES FOR ROLE migration_user IN SCHEMA business
GRANT USAGE, SELECT ON SEQUENCES TO app_user;
```

默认权限与执行 DDL 的角色有关。Flyway、Liquibase 或应用迁移脚本使用的角色必须与默认权限配置匹配。

## 查看权限

```sql
\dp business.users
\du
\dn+
```

```sql
SELECT
    grantee,
    privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'business'
  AND table_name = 'users';
```

检查角色实际可用权限时，要同时考虑超级用户、角色继承、`PUBLIC` 权限和行级安全策略。

## pg_hba.conf

`pg_hba.conf` 控制客户端认证：

```conf
# TYPE  DATABASE  USER  ADDRESS       METHOD
local   all       all                 peer
host    all       all   127.0.0.1/32  scram-sha-256
host    all       all   ::1/128       scram-sha-256
host    app       app_user 10.0.0.0/8 scram-sha-256
```

常见认证方式：

| 方法 | 说明 |
| --- | --- |
| `trust` | 不验证密码，仅适合本机可信环境 |
| `peer` | 通过操作系统用户验证，常用于本地连接 |
| `scram-sha-256` | 推荐密码认证方式 |
| `md5` | 兼容旧客户端，安全性弱于 SCRAM |
| `cert` | 客户端证书认证 |
| `ldap` | LDAP 认证 |
| `reject` | 拒绝连接 |

修改后重新加载：

```sql
SELECT pg_reload_conf();
```

`pg_hba.conf` 规则按顺序匹配，前面的规则优先。不要随意使用 `0.0.0.0/0` 对外开放数据库。

## pg_ident.conf

`pg_ident.conf` 用于把操作系统用户映射到数据库角色，常与 `peer`、`cert` 等认证方式配合：

```conf
# MAPNAME  SYSTEM-USERNAME  PG-USERNAME
osm       jasper           postgres
```

## 密码与连接文件

`.pgpass` 可以避免把密码写在命令行和脚本中：

```text
localhost:5432:app:app_user:your_password
```

```bash
chmod 600 ~/.pgpass
```

密码哈希查看：

```sql
SELECT rolname, rolpassword IS NOT NULL AS has_password
FROM pg_authid
WHERE rolname = 'app_user';
```

`pg_authid` 中的密码哈希属于敏感信息，不要向普通应用账号开放。

## 行级安全 RLS

```sql
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;

CREATE POLICY user_orders_policy
ON orders
FOR ALL
TO app_user
USING (user_id = current_setting('app.user_id')::bigint)
WITH CHECK (user_id = current_setting('app.user_id')::bigint);
```

应用连接获取后设置当前用户：

```sql
SET LOCAL app.user_id = '1001';
SELECT * FROM orders;
RESET app.user_id;
```

使用连接池时必须在每个事务中正确设置和清理会话变量，避免用户上下文串号。更安全的做法是使用 `SET LOCAL`，它会随事务结束自动失效。

注意事项：

- 表所有者默认可能绕过 RLS，除非使用 `FORCE ROW LEVEL SECURITY`。
- RLS 会对查询增加过滤条件，需要索引支持。
- 策略条件复杂时可能影响性能。
- 高权限角色和 `BYPASSRLS` 会绕过 RLS。

## 加密与网络安全

生产环境建议：

- 使用 `scram-sha-256` 或证书认证。
- 使用 TLS 加密客户端连接。
- 限制数据库监听地址和防火墙规则。
- 不把数据库端口直接暴露到公网。
- 使用堡垒机、VPN 或私有网络访问。
- 定期轮换密码和证书。
- 为不同应用、不同环境使用不同角色。

## 权限设计原则

- 最小权限原则。
- 应用账号不要使用超级用户。
- 迁移账号与运行账号分离。
- 读写账号可按需分离。
- 通过角色批量授权，避免逐用户维护。
- 生产库的 `DROP`、`TRUNCATE`、`ALTER` 权限严格限制。
- 定期审计角色、默认权限和 `pg_hba.conf`。

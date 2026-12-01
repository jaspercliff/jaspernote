---
sidebar_position: 1
---
# 常见问题


## 1
java_lab=# create database db1;
ERROR:  source database "template1" is being accessed by other users
DETAIL:  There is 1 other session using the database.

PostgreSQL 创建数据库时，默认会以 template1 作为模板复制数据库
但是 PostgreSQL 不允许在复制模板数据库时，还有其他会话正在连接该模板数据库

可以终止占用 template1 的会话后重试：

```sql
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname = 'template1'
  AND pid <> pg_backend_pid();
```

或者显式使用 template0 创建数据库：

```sql
CREATE DATABASE db1 TEMPLATE template0;
```

## relation "xxx" does not exist

常见原因：

- 表名或 Schema 写错。
- `search_path` 不包含目标 Schema。
- 当前连接到了错误的数据库。
- 表尚未创建或迁移未执行。

```sql
SELECT current_database();
SHOW search_path;
SELECT schemaname, tablename
FROM pg_tables
WHERE tablename = 'xxx';
```

## password authentication failed for user "xxx"

检查顺序：

1. 用户名和数据库是否正确。
2. 密码是否修改。
3. `pg_hba.conf` 是否匹配并已 reload。
4. 连接地址和端口是否正确。
5. 是否被防火墙或代理转发到其他实例。
6. 查看服务端日志中的认证失败记录。

## FATAL: sorry, too many clients already

数据库连接数达到 `max_connections`。优先使用连接池、修复连接泄漏，不要只盲目调大连接数。

```sql
SHOW max_connections;
```

## deadlock detected

两个事务互相等待锁。PostgreSQL 会回滚其中一个事务。应用应：

- 按固定顺序更新多行。
- 缩短事务。
- 捕获 `40P01` 后重试整个事务。

## could not serialize access due to concurrent update

事务隔离级别为 `SERIALIZABLE` 时发生序列化冲突。应用应捕获 `40001` 并重试整个事务。

## index row size exceeds btree maximum

B-Tree 索引行过大，常见于把很长的文本列放入索引。处理方式：

- 缩短索引列。
- 使用前缀索引。
- 使用 Hash 或 GIN。
- 对文本使用 MD5 等摘要索引，并处理哈希冲突。
- 重新设计查询和字段。

## invalid input syntax for type integer / date / uuid

应用参数类型或格式不匹配。检查：

- 空字符串转数值。
- 日期格式。
- UUID 格式。
- 参数类型与列类型不一致。
- 隐式类型转换。

## remaining connection slots are reserved for superusers

普通连接耗尽，为超级用户保留了连接。立即减少连接或重启非必要会话，并检查连接池和长事务。

## could not extend file: No space left on device

磁盘写满。确认是数据目录、WAL、归档、日志还是临时目录写满，不要直接删除 WAL 或数据文件。

## standby is still recovering / cannot execute UPDATE in a read-only transaction

当前连接的是只读备库。写操作必须切换主库：

```sql
SELECT pg_is_in_recovery();
```

## permission denied for schema public

通常是 Schema 的 `USAGE` 或 `CREATE` 权限不足：

```sql
GRANT USAGE ON SCHEMA public TO app_user;
GRANT CREATE ON SCHEMA public TO migration_user;
```

生产环境应使用独立 Schema，而不是长期依赖 `public`。

## 数据库突然变慢

按以下顺序排查：

1. 是否出现慢查询或执行计划变化。
2. 是否存在锁等待。
3. 是否存在长事务。
4. autovacuum 是否正常。
5. 表和索引是否膨胀。
6. 统计信息是否过期。
7. 磁盘 IO、CPU、内存是否饱和。
8. 连接数是否过多。
9. 缓存命中率是否下降。
10. 数据量或业务并发是否明显增长。

---
sidebar_position: 2
---
# 视图、函数、过程与触发器

## 视图

视图是保存的查询，本身不存储数据：

```sql
CREATE VIEW active_users AS
SELECT id, username, email, created_at
FROM users
WHERE status = 'ACTIVE';
```

```sql
SELECT * FROM active_users;
```

视图适合：

- 隐藏复杂查询。
- 统一业务口径。
- 提供只读接口。
- 简化权限管理。

修改视图：

```sql
CREATE OR REPLACE VIEW active_users AS
SELECT id, username, email, created_at, updated_at
FROM users
WHERE status = 'ACTIVE';
```

`CREATE OR REPLACE VIEW` 不能修改视图列名或列类型，需要 `DROP VIEW` 后重建。

## 可更新视图

简单视图通常可以更新：

```sql
CREATE VIEW user_names AS
SELECT id, username FROM users;

UPDATE user_names SET username = 'alice_new' WHERE id = 1;
```

包含 `GROUP BY`、聚合、`DISTINCT`、`UNION`、窗口函数等的视图通常不可直接更新，可以通过 `INSTEAD OF` 触发器实现。

## 物化视图

物化视图保存查询结果，适合计算昂贵、允许一定延迟的查询：

```sql
CREATE MATERIALIZED VIEW mv_order_stats AS
SELECT
    user_id,
    count(*) AS order_count,
    sum(amount) AS total_amount,
    max(created_at) AS last_order_at
FROM orders
GROUP BY user_id;
```

```sql
CREATE UNIQUE INDEX idx_mv_order_stats_user
ON mv_order_stats (user_id);
```

刷新：

```sql
REFRESH MATERIALIZED VIEW mv_order_stats;
```

并发刷新：

```sql
REFRESH MATERIALIZED VIEW CONCURRENTLY mv_order_stats;
```

`CONCURRENTLY` 通常要求物化视图上有唯一索引，并且不能在事务块中执行。普通刷新会持有排他锁，大物化视图应评估并发刷新或业务低峰期刷新。

## 函数

PostgreSQL 函数可以返回标量、集合、记录或表：

```sql
CREATE OR REPLACE FUNCTION get_user_email(p_user_id bigint)
RETURNS text
LANGUAGE sql
STABLE
AS $$
    SELECT email
    FROM users
    WHERE id = p_user_id;
$$;
```

```sql
SELECT get_user_email(1);
```

### 返回 TABLE

```sql
CREATE OR REPLACE FUNCTION get_user_orders(p_user_id bigint)
RETURNS TABLE (
    order_no varchar,
    amount numeric,
    status varchar
)
LANGUAGE sql
STABLE
AS $$
    SELECT o.order_no, o.amount, o.status
    FROM orders o
    WHERE o.user_id = p_user_id
    ORDER BY o.created_at DESC;
$$;
```

```sql
SELECT * FROM get_user_orders(1);
```

### PL/pgSQL 函数

```sql
CREATE OR REPLACE FUNCTION transfer(
    p_from_id bigint,
    p_to_id bigint,
    p_amount numeric
)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE accounts
    SET balance = balance - p_amount
    WHERE id = p_from_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'source account not found';
    END IF;

    UPDATE accounts
    SET balance = balance + p_amount
    WHERE id = p_to_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'target account not found';
    END IF;
END;
$$;
```

函数特性：

| 特性 | 说明 |
| --- | --- |
| `VOLATILE` | 默认，可能修改数据库，每次调用都可能不同 |
| `STABLE` | 不修改数据库，同一语句内结果稳定 |
| `IMMUTABLE` | 不修改数据库且结果只依赖参数，可用于表达式索引 |
| `SECURITY DEFINER` | 以函数所有者权限执行，需谨慎授权 |
| `SECURITY INVOKER` | 默认，以调用者权限执行 |

函数中应避免动态拼接未经验证的 SQL。必须使用动态 SQL 时，使用 `format` 的 `%I`、`%L` 或 `EXECUTE ... USING` 正确处理标识符和值。

## 存储过程

PostgreSQL 11 起支持过程，适合包含事务控制的批处理：

```sql
CREATE OR REPLACE PROCEDURE archive_old_orders()
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO order_archive
    SELECT *
    FROM orders
    WHERE created_at < now() - interval '1 year';

    DELETE FROM orders
    WHERE created_at < now() - interval '1 year';
END;
$$;
```

调用：

```sql
CALL archive_old_orders();
```

函数与过程的区别：

| 对比项 | 函数 | 过程 |
| --- | --- | --- |
| 返回值 | 必须返回一个值 | 通过 `OUT/INOUT` 或结果集返回 |
| 事务控制 | 不能直接 `COMMIT/ROLLBACK` | 可以包含事务控制 |
| 调用方式 | `SELECT func()` 或出现在表达式中 | `CALL proc()` |
| 典型用途 | 计算、查询、复用逻辑 | 批处理、复杂维护任务 |

不要把业务事务控制都堆在存储过程中，通常应让应用明确管理事务边界。

## 触发器

触发器在 `INSERT`、`UPDATE`、`DELETE` 等事件前后执行：

```sql
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;
```

```sql
CREATE TRIGGER trg_users_updated_at
BEFORE UPDATE ON users
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();
```

### BEFORE 触发器

```sql
CREATE OR REPLACE FUNCTION normalize_email()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.email = lower(trim(NEW.email));
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_users_normalize_email
BEFORE INSERT OR UPDATE OF email ON users
FOR EACH ROW
EXECUTE FUNCTION normalize_email();
```

### AFTER 触发器

适合在数据写入后记录日志或同步其他表：

```sql
CREATE OR REPLACE FUNCTION log_order_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO order_audit (order_id, action, created_at)
    VALUES (NEW.id, 'INSERT', now());
    RETURN NEW;
END;
$$;
```

### 查看和删除触发器

```sql
SELECT tgname, pg_get_triggerdef(oid)
FROM pg_trigger
WHERE tgrelid = 'users'::regclass
  AND NOT tgisinternal;

DROP TRIGGER trg_users_updated_at ON users;
```

## 事件触发器

事件触发器响应 DDL 事件，例如 `CREATE TABLE`、`DROP TABLE`，可用于审计或统一规范：

```sql
CREATE EVENT TRIGGER audit_ddl
ON ddl_command_end
EXECUTE FUNCTION audit_ddl_event();
```

事件触发器通常需要超级用户权限，生产环境应谨慎使用。

## 规则

规则系统通过重写查询实现逻辑，常见于可更新视图：

```sql
CREATE RULE insert_users AS
ON INSERT TO user_names
DO INSTEAD
INSERT INTO users (username)
VALUES (NEW.username);
```

规则不如触发器直观，复杂规则可能导致难以理解的执行行为。新项目通常优先使用触发器或应用逻辑。

## 扩展

PostgreSQL 可以通过扩展增加函数、类型、索引和操作符：

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
```

扩展通常安装在具体数据库中。生产环境应固定版本、验证兼容性，并纳入备份和部署流程。

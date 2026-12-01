---
sidebar_position: 2
---
# 执行计划与性能优化

## 优化思路

性能优化应遵循：

```text
测量 → 定位瓶颈 → 提出假设 → 修改 → 验证 → 持续监控
```

不要仅凭经验添加索引或调整参数。先确认慢 SQL、执行计划、数据量、返回行数和资源消耗。

## EXPLAIN

```sql
EXPLAIN SELECT * FROM users WHERE email = 'alice@example.com';
```

`EXPLAIN ANALYZE` 会真正执行查询：

```sql
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, SETTINGS)
SELECT *
FROM orders
WHERE user_id = 1
ORDER BY created_at DESC
LIMIT 20;
```

参数说明：

| 参数 | 作用 |
| --- | --- |
| `ANALYZE` | 实际执行并返回真实耗时、行数 |
| `BUFFERS` | 显示共享缓冲区、临时文件等 IO 信息 |
| `VERBOSE` | 显示更详细的表达式和输出信息 |
| `SETTINGS` | 显示影响执行的配置参数 |
| `COSTS` | 是否显示成本估算，默认开启 |
| `TIMING` | 是否显示节点实际耗时，默认开启 |

`EXPLAIN ANALYZE` 会执行 `INSERT`、`UPDATE`、`DELETE`、`SELECT ... FOR UPDATE` 等语句，生产环境必须谨慎；对修改语句可在事务中执行后回滚。

## 执行计划树

```text
Limit
  -> Index Scan using idx_orders_user_created on orders
       Index Cond: (user_id = 1)
       Filter: (status = 'PAID'::text)
       Buffers: shared hit=8
```

阅读顺序为从最内层到最外层，数据从子节点流向父节点。

### 常见节点

| 节点 | 含义 | 关注点 |
| --- | --- | --- |
| `Seq Scan` | 全表顺序扫描 | 数据量大且返回大部分行时可能合理 |
| `Index Scan` | 索引扫描并回表 | 是否回表过多 |
| `Index Only Scan` | 仅扫描索引 | 是否出现大量 Heap Fetches |
| `Bitmap Heap Scan` | 位图堆扫描 | 结合 `Bitmap Index Scan` 查看 |
| `Nested Loop` | 嵌套循环 | 驱动表行数、内层索引 |
| `Hash Join` | 哈希连接 | 是否溢出到临时文件 |
| `Merge Join` | 归并连接 | 输入是否有序 |
| `Sort` | 排序 | 是否使用磁盘、内存是否不足 |
| `HashAggregate` | 哈希聚合 | 分组数据量、临时文件 |
| `GroupAggregate` | 排序聚合 | 输入排序成本 |
| `Subquery Scan` | 子查询扫描 | 子查询是否重复执行 |
| `CTE Scan` | CTE 扫描 | CTE 是否被错误物化 |

## 关键字段

### cost

```text
cost=0.29..8.31 rows=1 width=68
```

- 第一个成本：启动成本。
- 第二个成本：返回全部结果的总成本估算。
- 成本单位是抽象的，不是毫秒。

### rows

优化器估算的返回行数。如果 `actual rows` 与估算相差几个数量级，通常说明统计信息缺失、数据倾斜严重或查询复杂。

### actual time

实际执行时间，单位毫秒。应结合 `loops` 理解：

```text
actual time=0.02..0.03 rows=10 loops=1000
```

每个循环约 0.03 毫秒，但总耗时约 30 毫秒，不能只看单次时间。

### Buffers

```text
Buffers: shared hit=100 read=20
```

- `shared hit`：命中共享缓冲区。
- `shared read`：从磁盘读取共享缓冲区。
- `temp read` / `temp written`：临时文件读写。
- `local hit` / `local read`：临时表等本地缓冲区。

大量 `read` 不一定代表异常，冷缓存首次查询会很正常；应关注稳定复现和重复执行后的结果。

## 慢查询定位

### pg_stat_statements

```sql
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
```

需要在 `shared_preload_libraries` 中预加载，并重启数据库：

```conf
shared_preload_libraries = 'pg_stat_statements'
pg_stat_statements.track = all
```

查看总耗时最高的 SQL：

```sql
SELECT
    queryid,
    query,
    calls,
    round(total_exec_time::numeric, 2) AS total_ms,
    round(mean_exec_time::numeric, 2) AS mean_ms,
    rows
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 20;
```

`total_exec_time` 适合找总体瓶颈，`mean_exec_time` 适合找单次慢查询。还要结合 `calls` 和业务重要性判断。

### 慢查询日志

```conf
log_min_duration_statement = 1000
log_line_prefix = '%m [%p] %q%u@%d '
```

表示记录执行时间超过 1 秒的语句。生产环境应控制日志量和敏感信息。

### 当前活动

```sql
SELECT
    pid,
    usename,
    datname,
    state,
    wait_event_type,
    wait_event,
    now() - query_start AS query_age,
    left(query, 200) AS query
FROM pg_stat_activity
WHERE state <> 'idle'
ORDER BY query_start;
```

## 常见性能问题

### 1. SELECT *

```sql
-- 不推荐
SELECT * FROM orders WHERE user_id = 1 ORDER BY created_at DESC LIMIT 20;

-- 推荐
SELECT id, order_no, amount, status, created_at
FROM orders
WHERE user_id = 1
ORDER BY created_at DESC
LIMIT 20;
```

`SELECT *` 会增加网络传输、回表和解析成本，也影响覆盖索引。

### 2. 对索引列使用函数

```sql
-- 索引可能失效
SELECT * FROM users WHERE lower(email) = 'alice@example.com';

-- 表达式索引
CREATE INDEX idx_users_lower_email ON users (lower(email));

-- 或写入时统一规范化
SELECT * FROM users WHERE email = 'alice@example.com';
```

### 3. 隐式类型转换

```sql
-- 如果 user_id 是 bigint，传入字符串可能发生类型转换
SELECT * FROM orders WHERE user_id = '1';
```

应绑定正确类型的参数，保持应用参数类型与列类型一致。

### 4. 深度分页

```sql
--  Offset 很大时需要扫描并丢弃大量行
SELECT * FROM orders ORDER BY id LIMIT 20 OFFSET 1000000;

-- 游标分页
SELECT * FROM orders
WHERE id > 1000000
ORDER BY id
LIMIT 20;
```

游标分页不适合随意跳页，但适合“下一页”和无限滚动。

### 5. LIKE 前缀通配符

```sql
SELECT * FROM users WHERE username LIKE '%alice%';
```

普通 B-Tree 无法有效处理前置通配符。可考虑：

- `pg_trgm` GIN 索引。
- 全文检索。
- 搜索引擎。
- 业务上限制为前缀匹配。

### 6. OR 条件

复杂 `OR` 可能降低索引使用效率。可以拆成 `UNION ALL`：

```sql
SELECT * FROM orders WHERE user_id = 1
UNION ALL
SELECT * FROM orders WHERE order_no = 'ORDER-001';
```

不要机械改写，应比较执行计划。`OR` 在 PostgreSQL 中也可能通过 BitmapOr 高效执行。

### 7. 大 IN 列表

超大 `IN` 列表会增加解析和规划成本，可考虑：

- 临时表。
- `unnest` 数组。
- 分页。
- 连接语义明确的驱动表。

```sql
SELECT *
FROM orders
WHERE user_id = ANY(ARRAY[1, 2, 3, 4]::bigint[]);
```

### 8.  COUNT 大表

```sql
SELECT count(*) FROM orders;
```

PostgreSQL 的精确 `count(*)` 需要扫描满足可见性的行，大表上可能很慢。优化方式：

- 使用近似值：`reltuples`。
- 维护计数表。
- 按业务允许使用缓存。
- 为常用过滤条件设计合适索引。

### 9. N+1 查询

循环中逐条查询会造成大量网络和数据库往返。应使用 `JOIN`、`IN`、批量插入或 ORM 的批量抓取。

### 10. 排序和临时文件

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM orders ORDER BY created_at DESC LIMIT 20;
```

如果出现 `external merge Disk` 或大量 `temp written`，检查：

- `work_mem` 是否合理。
- 排序字段是否有匹配索引。
- 返回行数是否过多。
- 是否存在不必要的排序。

不要全局把 `work_mem` 调得很大，它可能按连接和操作符并发分配，容易导致 OOM。

### 11. JOIN 顺序和行数

连接前先过滤，通常能减少参与连接的数据量。使用 `JOIN LATERAL` 时尤其要确认子查询是否重复执行。

```sql
SELECT u.id, u.username, o.order_no
FROM users u
JOIN LATERAL (
    SELECT order_no
    FROM orders
    WHERE user_id = u.id
    ORDER BY created_at DESC
    LIMIT 1
) o ON true;
```

该模式适合“每个用户取最近一笔订单”，依赖 `(user_id, created_at)` 索引。

## 统计信息

```sql
ANALYZE users;

ALTER TABLE users ALTER COLUMN status SET STATISTICS 1000;
ANALYZE users;
```

统计信息影响优化器对行数、选择度和连接顺序的判断。数据分布倾斜严重时，可提高目标列统计信息，或创建扩展统计信息：

```sql
CREATE STATISTICS st_orders_user_status
ON user_id, status
FROM orders;

ANALYZE orders;
```

## 连接池

PostgreSQL 每个连接对应一个后端进程，连接过多会消耗内存和 CPU。应用应使用连接池，例如 PgBouncer、HikariCP。

```sql
SHOW max_connections;

SELECT count(*) AS connections,
       state
FROM pg_stat_activity
GROUP BY state;
```

常见建议：

- 应用连接数远大于数据库连接数时使用连接池。
- 连接池模式选择要结合预编译语句和会话状态。
- 限制单连接可执行时间，例如 `statement_timeout`。
- 限制空闲事务时间，例如 `idle_in_transaction_session_timeout`。

## 优化清单

- [ ] 使用 `EXPLAIN (ANALYZE, BUFFERS)` 定位瓶颈。
- [ ] 检查估算行数与实际行数是否偏差过大。
- [ ] 检查是否扫描了不必要的数据。
- [ ] 检查回表、排序、哈希和临时文件。
- [ ] 确认索引类型和复合索引顺序合理。
- [ ] 检查长事务和阻塞。
- [ ] 检查统计信息是否过期。
- [ ] 检查连接池、缓存和 IO。
- [ ] 每次只改一个变量，并对比结果。
- [ ] 优化后观察业务指标，而不只是 SQL 耗时。

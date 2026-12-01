---
sidebar_position: 2
---
# 日常运维与监控

## 配置文件

PostgreSQL 主要配置文件：

| 文件 | 作用 |
| --- | --- |
| `postgresql.conf` | 数据库主要配置 |
| `pg_hba.conf` | 客户端认证 |
| `pg_ident.conf` | 操作系统用户到数据库角色映射 |
| `postgresql.auto.conf` | `ALTER SYSTEM` 自动维护的配置 |

```sql
SHOW config_file;
SHOW hba_file;
SHOW ident_file;
SHOW data_directory;
```

修改后重新加载或重启：

```sql
SELECT pg_reload_conf();
```

```bash
pg_ctl reload
pg_ctl restart
```

`SIGHUP` 参数可以 reload；修改 `shared_buffers`、`max_connections` 等参数通常需要重启。

## 重要参数

| 参数 | 说明 | 注意事项 |
| --- | --- | --- |
| `shared_buffers` | 共享内存缓冲区 | 通常结合系统内存和业务负载调整 |
| `work_mem` | 单个排序、哈希等操作的内存 | 会按连接和操作并发分配 |
| `maintenance_work_mem` | `VACUUM`、`CREATE INDEX` 等维护操作内存 | 不影响普通查询 |
| `effective_cache_size` | 优化器对系统缓存的估算 | 不是实际分配内存 |
| `max_connections` | 最大连接数 | 过多连接会消耗大量资源 |
| `random_page_cost` | 随机页读取成本估算 | SSD 环境常评估调低 |
| `effective_io_concurrency` | 并发 IO 估算 | 影响预读和计划选择 |
| `wal_buffers` | WAL 缓冲区 | 通常无需频繁调整 |
| `checkpoint_timeout` | checkpoint 间隔 | 太短增加 IO，太长延长恢复时间 |
| `max_wal_size` | WAL 自动 checkpoint 目标大小 | 影响 checkpoint 和复制延迟 |
| `statement_timeout` | 单语句超时 | 可按角色或数据库设置 |
| `idle_in_transaction_session_timeout` | 空闲事务超时 | 防止长事务和锁等待 |
| `log_min_duration_statement` | 慢查询日志阈值 | 生产按毫秒配置 |

参数没有通用最佳值。应结合硬件、数据量、并发、查询类型和监控数据调整，一次只改一个变量。

## 数据库版本

```sql
SELECT version();
```

升级前应：

- 阅读目标版本 release notes。
- 检查扩展兼容性。
- 使用 `pg_upgrade` 或逻辑复制评估升级路径。
- 在测试环境演练。
- 备份并验证恢复。
- 预留回滚方案。

## VACUUM 与 AUTOVACUUM

`VACUUM` 的作用：

- 回收死亡行版本占用的空间，供后续使用。
- 更新可见性映射，支持 Index Only Scan。
- 防止事务 ID 回绕。
- 冻结旧事务信息。

```sql
VACUUM users;
VACUUM (ANALYZE) users;
VACUUM (VERBOSE, ANALYZE) users;
```

`VACUUM FULL` 会重写表并持有排他锁，生产环境慎用：

```sql
VACUUM FULL users;
```

`AUTOVACUUM` 自动执行清理和统计信息更新：

```sql
SHOW autovacuum;
```

表级配置：

```sql
ALTER TABLE orders SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_analyze_scale_factor = 0.01
);
```

监控：

```sql
SELECT
    schemaname,
    relname,
    n_live_tup,
    n_dead_tup,
    last_vacuum,
    last_autovacuum,
    last_analyze,
    last_autoanalyze
FROM pg_stat_user_tables
ORDER BY n_dead_tup DESC;
```

## ANALYZE

```sql
ANALYZE users;
ANALYZE VERBOSE users;
```

`ANALYZE` 更新统计信息，不扫描整张表的所有列。大量数据导入后应执行 `ANALYZE`，否则优化器可能生成错误计划。

## 表与索引膨胀

膨胀来源：

- 频繁 `UPDATE`、`DELETE` 产生死亡行。
- 长事务阻止清理。
- 索引更新产生不可用空间。
- 批量删除后空间无法立即归还操作系统。

查看空间：

```sql
SELECT
    pg_size_pretty(pg_total_relation_size('orders')) AS total_size,
    pg_size_pretty(pg_relation_size('orders')) AS table_size,
    pg_size_pretty(pg_indexes_size('orders')) AS indexes_size;
```

处理方式：

- 保持 autovacuum 正常。
- 避免长事务。
- 批量删除时分批提交。
- 必要时 `REINDEX`。
- 谨慎使用 `VACUUM FULL` 或 `CLUSTER`。
- 评估 `pg_repack` 等低锁重构工具。

## 监控视图

### 活动与等待

```sql
SELECT
    pid,
    usename,
    datname,
    state,
    wait_event_type,
    wait_event,
    now() - query_start AS duration,
    left(query, 200) AS query
FROM pg_stat_activity
WHERE datname = current_database()
ORDER BY query_start;
```

### 锁等待

```sql
SELECT
    blocked.pid AS blocked_pid,
    blocking.pid AS blocking_pid,
    blocked.query AS blocked_query,
    blocking.query AS blocking_query
FROM pg_stat_activity blocked
JOIN pg_locks bl ON bl.pid = blocked.pid
JOIN pg_locks kl ON kl.locktype = bl.locktype
                  AND kl.database IS NOT DISTINCT FROM bl.database
                  AND kl.relation IS NOT DISTINCT FROM bl.relation
                  AND kl.page IS NOT DISTINCT FROM bl.page
                  AND kl.tuple IS NOT DISTINCT FROM bl.tuple
                  AND kl.transactionid IS NOT DISTINCT FROM bl.transactionid
                  AND kl.virtualxid IS NOT DISTINCT FROM bl.virtualxid
                  AND kl.classid IS NOT DISTINCT FROM bl.classid
                  AND kl.objid IS NOT DISTINCT FROM bl.objid
                  AND kl.objsubid IS NOT DISTINCT FROM bl.objsubid
JOIN pg_stat_activity blocking ON blocking.pid = kl.pid
WHERE NOT bl.granted
  AND blocked.pid <> blocking.pid;
```

简单定位阻塞源：

```sql
SELECT pg_blocking_pids(pid) AS blocking_pids, pid, query
FROM pg_stat_activity
WHERE cardinality(pg_blocking_pids(pid)) > 0;
```

### 数据库统计

```sql
SELECT
    datname,
    numbackends,
    xact_commit,
    xact_rollback,
    blks_read,
    blks_hit,
    tup_returned,
    tup_fetched,
    tup_inserted,
    tup_updated,
    tup_deleted
FROM pg_stat_database
WHERE datname = current_database();
```

### 表统计

```sql
SELECT
    schemaname,
    relname,
    seq_scan,
    seq_tup_read,
    idx_scan,
    idx_tup_fetch,
    n_tup_ins,
    n_tup_upd,
    n_tup_del
FROM pg_stat_user_tables
ORDER BY seq_tup_read DESC;
```

### 索引使用率

```sql
SELECT
    schemaname,
    relname,
    indexrelname,
    idx_scan,
    idx_tup_read,
    idx_tup_fetch
FROM pg_stat_user_indexes
ORDER BY idx_scan ASC;
```

低使用率索引只是候选，不应直接删除；还要考虑唯一约束、外键、低频关键查询和统计周期。

## 连接数

```sql
SELECT
    state,
    count(*)
FROM pg_stat_activity
GROUP BY state;
```

```sql
SELECT
    usename,
    datname,
    count(*) AS connections
FROM pg_stat_activity
GROUP BY usename, datname
ORDER BY connections DESC;
```

连接过多时：

- 使用连接池。
- 修复连接泄漏。
- 设置超时。
- 限制应用并发。
- 检查长事务和空闲连接。

## 日志

```conf
log_destination = 'stderr'
logging_collector = on
log_directory = 'log'
log_filename = 'postgresql-%Y-%m-%d_%H%M%S.log'
log_rotation_age = 1d
log_rotation_size = 100MB
log_min_duration_statement = 1000
log_checkpoints = on
log_connections = on
log_disconnections = on
log_lock_waits = on
log_temp_files = 0
```

日志应集中采集、设置保留周期和访问权限，并避免记录不必要的敏感数据。

## 磁盘与容量

```sql
SELECT
    pg_size_pretty(pg_database_size(current_database())) AS database_size;
```

```bash
df -h
du -sh /var/lib/postgresql/data
```

重点监控：

- 数据目录剩余空间。
- WAL 目录剩余空间。
- 归档目录剩余空间。
- 临时文件目录。
- 表空间使用率。
- 备份空间。

## 常见故障排查

### 无法连接

1. 检查服务状态：`pg_isready`。
2. 检查端口和监听地址。
3. 检查 `pg_hba.conf`。
4. 检查防火墙和安全组。
5. 检查用户名、数据库和密码。
6. 检查日志中的认证失败信息。

### 查询突然变慢

1. 查看是否发生执行计划变化。
2. 检查统计信息。
3. 检查数据量增长和索引膨胀。
4. 检查锁等待和 IO。
5. 检查缓存命中率。
6. 检查 `work_mem` 和临时文件。
7. 使用 `EXPLAIN (ANALYZE, BUFFERS)` 验证。

### 锁等待

1. 找到阻塞链。
2. 确认阻塞事务是否合理。
3. 让业务尽快提交或回滚。
4. 必要时终止阻塞会话。
5. 修复应用锁顺序和事务长度。

```sql
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE pid = 12345;
```

`pg_terminate_backend` 会中断会话，生产环境必须确认影响后再执行。

### 磁盘写满

1. 确认是数据、WAL、日志还是归档写满。
2. 防止继续写入。
3. 清理过期日志或备份。
4. 处理长事务和复制槽。
5. 必要时扩容磁盘。
6. 不要直接删除 WAL 或数据文件。

## 日常检查清单

- [ ] 数据库可连接，主从状态正常。
- [ ] 磁盘、WAL、归档空间充足。
- [ ] 连接数在合理范围。
- [ ] 无长时间锁等待。
- [ ] 无长事务。
- [ ] autovacuum 正常。
- [ ] 慢查询已分析。
- [ ] 备份成功且可恢复。
- [ ] 复制延迟在阈值内。
- [ ] 错误日志无异常增长。

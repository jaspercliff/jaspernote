---
sidebar_position: 1
---
# 扩展生态

PostgreSQL 扩展可以增加数据类型、函数、操作符、索引访问方法和后台能力。扩展通常安装在具体数据库中。

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
\dx
```

## 常用扩展

| 扩展 | 用途 | 备注 |
| --- | --- | --- |
| `pgcrypto` | 密码哈希、加解密、UUID | 常用安全函数 |
| `pg_trgm` | 三元组相似度、模糊查询 | 配合 GIN 索引 |
| `pg_stat_statements` | SQL 执行统计 | 需要预加载和重启 |
| `uuid-ossp` | UUID 生成 | PG 13 起内置函数可替代大部分场景 |
| `PostGIS` | 空间数据、地理计算 | 见 [PostGIS](./postgis.md) |
| `pgvector` | 向量存储与相似度搜索 | 见 [pgvector](./pgvector.md) |
| `TimescaleDB` | 时序数据、 hypertable、聚合 | 适合监控和指标 |
| `pg_jieba` | 中文分词 | 全文检索 |
| `pg_cron` | 数据库定时任务 | 适合轻量定时维护 |
| `pg_partman` | 分区表管理 | 自动创建和管理分区 |
| `pgstattuple` | 表和索引膨胀统计 | 容量分析 |
| `pg_repack` | 低锁表重构 | 处理表膨胀 |
| `pglogical` | 逻辑复制 | 部分场景可替代内置逻辑复制 |
| `postgres_fdw` | 访问远程 PostgreSQL | 跨库查询 |
| `dblink` | 在 SQL 中连接其他数据库 | 灵活但需控制性能和安全 |

## pgcrypto

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;

SELECT gen_random_uuid();

SELECT crypt('my_password', gen_salt('bf'));
```

密码哈希应由应用或数据库使用成熟算法生成，不要自行设计哈希方案。

## pg_trgm

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX idx_users_username_trgm
ON users USING gin (username gin_trgm_ops);

SELECT * FROM users
WHERE username % 'alice';
```

适合拼写纠错、相似名称搜索、包含匹配等场景。

## pg_stat_statements

`postgresql.conf`：

```conf
shared_preload_libraries = 'pg_stat_statements'
```

创建扩展并重启后：

```sql
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

SELECT query, calls, total_exec_time, mean_exec_time
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 10;
```

详细使用见 [执行计划与性能优化](../05-index-and-performance/performance.md)。

## PostGIS

```sql
CREATE EXTENSION IF NOT EXISTS postgis;

SELECT PostGIS_Version();
```

适合地图、位置、距离、区域包含、空间索引等场景。详见 [PostGIS](./postgis.md)。

## pgvector

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE embeddings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    content text,
    embedding vector(1536)
);
```

适合 Embedding、RAG、语义搜索。详见 [pgvector](./pgvector.md)。

## 扩展管理注意事项

- 确认扩展版本与 PostgreSQL 大版本兼容。
- 生产环境固定扩展版本。
- 扩展可能引入超级用户函数，评估安全风险。
- 备份和恢复时确保扩展已安装。
- 升级 PostgreSQL 前检查扩展兼容性。
- 不要在业务高峰创建大型扩展索引。
- 监控扩展对写入、存储和复制的影响。
- 遵循最小权限原则，谨慎授予扩展函数执行权限。

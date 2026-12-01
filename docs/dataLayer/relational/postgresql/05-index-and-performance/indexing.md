---
sidebar_position: 1
---
# 索引设计与使用

## 索引的作用

索引是以额外存储空间和写入开销为代价，加速数据定位的数据结构。PostgreSQL 默认使用 B-Tree 索引，也支持 Hash、GIN、GiST、BRIN、SP-GiST。

```sql
CREATE INDEX idx_users_email ON users (email);
CREATE UNIQUE INDEX uk_users_username ON users (username);
```

索引不是越多越好。每个索引都会增加：

- 磁盘空间。
- `INSERT`、`UPDATE`、`DELETE` 的维护成本。
- `VACUUM`、`ANALYZE`、备份恢复的成本。
- 优化器生成执行计划时的选择复杂度。

## B-Tree 索引

B-Tree 是最常用的索引，支持：

- 等值查询：`=`、`IN`
- 范围查询：`>`、`>=`、`<`、`<=`、`BETWEEN`
- 排序：`ORDER BY`
- `LIKE 'prefix%'`，在满足排序规则和操作符类条件时
- 唯一性约束

```sql
CREATE INDEX idx_orders_user_created
ON orders (user_id, created_at DESC);
```

复合索引的列顺序非常重要。通常遵循：

1. 等值条件列在前，范围条件列在后。
2. 查询频率高、区分度高的列优先。
3. 同时考虑 `ORDER BY`。
4. 不要机械套用“区分度最高放最前”，应结合实际查询。

```sql
-- 可有效使用 (user_id, created_at) 索引
SELECT * FROM orders
WHERE user_id = 1
ORDER BY created_at DESC
LIMIT 20;

-- 缺少最左列，通常无法高效使用该复合索引
SELECT * FROM orders
WHERE created_at >= now() - interval '7 days';
```

B-Tree 可以只使用复合索引的最左前缀。范围条件之后，后续列通常不能继续用于索引定位，但仍可能用于索引条件过滤或覆盖索引。

## 唯一索引与部分索引

```sql
CREATE UNIQUE INDEX uk_users_email_active
ON users (email)
WHERE status = 'ACTIVE';
```

部分索引只包含满足条件的行：

```sql
CREATE INDEX idx_orders_pending
ON orders (created_at)
WHERE status = 'PENDING';
```

部分索引适合“只有一小部分数据被频繁查询”的场景，例如未处理任务、软删除数据、特定状态订单。

唯一索引与 `NULL`：PostgreSQL 默认允许多个 `NULL`，除非使用 `NULLS NOT DISTINCT`。

```sql
CREATE UNIQUE INDEX uk_users_email_nullable
ON users (email) NULLS NOT DISTINCT;
```

该语法要求 PostgreSQL 15 或更高版本。

## 表达式索引

```sql
CREATE INDEX idx_users_lower_email
ON users (lower(email));

SELECT * FROM users WHERE lower(email) = 'alice@example.com';
```

表达式索引适合：

- 对字段做函数转换后查询。
- 根据 JSONB 字段生成索引。
- 对计算结果建立索引，例如日期截断。

查询表达式必须与索引表达式匹配，否则索引通常无法使用。

## 覆盖索引与 INCLUDE

PostgreSQL 支持 `INCLUDE` 把非键列附加到索引中：

```sql
CREATE INDEX idx_users_username_email
ON users (username)
INCLUDE (email, status);

SELECT username, email, status
FROM users
WHERE username = 'alice';
```

如果查询所需列都在索引中，并且可见性映射允许，PostgreSQL 可以执行 Index Only Scan，减少回表。

`INCLUDE` 列不参与索引排序和定位，只用于覆盖查询。不要把所有列都塞进索引。

## Hash 索引

Hash 索引只适合等值查询，不支持范围查询和排序。B-Tree 通常已经足够好，因此 Hash 索引使用较少。

```sql
CREATE INDEX idx_users_email_hash ON users USING hash (email);
```

## GIN 索引

GIN 适合一个字段包含多个值、需要查询是否包含某个元素的场景：

- JSONB
- 数组
- 全文检索 `tsvector`
- 范围类型的部分查询
- pg_trgm 相似度查询

```sql
CREATE INDEX idx_products_attrs ON products USING gin (attrs jsonb);
CREATE INDEX idx_posts_tags ON posts USING gin (tags);
CREATE INDEX idx_posts_search ON posts USING gin (to_tsvector('simple', title || ' ' || content));
```

JSONB 常用两种操作符类：

```sql
CREATE INDEX idx_products_attrs_ops ON products USING gin (attrs jsonb_path_ops);
```

- 默认操作符类支持 `@>`、`?`、`?&`、`?|` 等。
- `jsonb_path_ops` 体积更小，通常更快，但只支持 `@>` 和 `@?` 等部分操作符。

GIN 索引写入成本较高，更新频繁的大 JSON 字段需要谨慎。

## GiST 索引

GiST 适合：

- 空间数据：PostGIS
- 范围类型
- 最近邻搜索
- 部分全文检索场景

```sql
CREATE INDEX idx_bookings_period ON bookings USING gist (tsrange(start_at, end_at));
```

GiST 也支持排除约束：

```sql
ALTER TABLE bookings
ADD CONSTRAINT no_overlap
EXCLUDE USING gist (room_id WITH =, tsrange(start_at, end_at) WITH &&);
```

## BRIN 索引

BRIN 保存数据块的范围摘要，体积小，适合超大表且数据物理顺序与查询列高度相关的场景，例如按时间插入的日志表。

```sql
CREATE INDEX idx_logs_created_brin ON logs USING brin (created_at);
```

BRIN 不适合随机分布或小表。数据物理顺序被破坏后，效果会明显下降。

## SP-GiST 索引

SP-GiST 适合非平衡树结构，例如：

- 前缀树
- 四叉树、八叉树
- 某些文本和空间索引

普通业务表使用较少，通常由扩展或特定访问方法使用。

## 全文索引

PostgreSQL 内置全文检索：

```sql
CREATE INDEX idx_posts_fts
ON posts USING gin (to_tsvector('simple', title || ' ' || content));

SELECT id, title
FROM posts
WHERE to_tsvector('simple', title || ' ' || content) @@ plainto_tsquery('simple', 'PostgreSQL 索引');
```

常用词典：

- `simple`：不做词干还原，适合中文分词前的预处理或多语言混合场景。
- `english`：英语词干还原和停用词。
- 中文全文检索通常需要 `pg_jieba` 等扩展，或使用外部搜索引擎。

## 模糊查询与 pg_trgm

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX idx_users_username_trgm
ON users USING gin (username gin_trgm_ops);

SELECT * FROM users
WHERE username % 'alice';
```

`pg_trgm` 支持 `LIKE '%keyword%'`、`ILIKE` 和相似度查询，但索引不能消除所有模糊匹配成本，仍需结合结果集大小评估。

## 排序与 NULL

PostgreSQL 默认：

- 升序时 `NULLS LAST`。
- 降序时 `NULLS FIRST`。

```sql
SELECT * FROM users ORDER BY created_at DESC NULLS LAST;
```

如果查询排序与索引排序不一致，可能仍能扫描索引但需要额外排序。

## 索引设计流程

1. 从真实慢查询和高频 SQL 出发。
2. 用 `EXPLAIN (ANALYZE, BUFFERS)` 确认瓶颈。
3. 判断是否需要索引，以及哪种索引类型合适。
4. 设计复合索引列顺序。
5. 评估写入放大、空间和维护成本。
6. 在测试环境验证后上线。
7. 上线后持续观察慢查询、索引使用率和膨胀。

## 索引常见问题

### 索引未被使用

常见原因：

- 查询条件与索引列不匹配。
- 对索引列使用函数或隐式类型转换。
- 数据量太小，优化器选择全表扫描。
- 统计信息过期。
- 查询返回表中大部分数据，顺序扫描更便宜。
- 复合索引缺少最左列。
- `LIKE` 前缀通配符。
- 参数类型不匹配。
- 索引对当前查询不可见或无效。

### 索引膨胀

频繁更新、删除会导致索引出现不可用空间。处理方式：

- 保持 `VACUUM` 正常运行。
- 避免长事务。
- 对严重膨胀的索引使用 `REINDEX`。
- 根据版本和环境评估 `REINDEX CONCURRENTLY`。
- 不要仅凭索引体积判断膨胀，应结合 `pgstatindex` 等工具或 `pgstattuple`。

### 重复索引

多个索引前缀相同、功能重复，会浪费写入和存储。定期检查：

```sql
SELECT
    indexrelid::regclass AS index_name,
    indrelid::regclass AS table_name,
    pg_get_indexdef(indexrelid) AS index_def
FROM pg_index
WHERE indrelid = 'orders'::regclass;
```

## 常用维护命令

```sql
ANALYZE users;
VACUUM users;
VACUUM (ANALYZE) users;
REINDEX INDEX idx_users_email;
REINDEX TABLE users CONCURRENTLY;
```

`REINDEX CONCURRENTLY` 不能在任何事务块中执行，并且通常需要更长时间和额外磁盘空间。

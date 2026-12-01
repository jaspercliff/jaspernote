---
sidebar_position: 3
---
# pgvector

pgvector 是 PostgreSQL 的向量存储与相似度搜索扩展，适合 Embedding、RAG、语义搜索和推荐系统。

## 主要能力

- 存储向量：`vector` 类型。
- 相似度操作符：`<->`、`<#>`、`<=>`。
- 近似最近邻索引：HNSW、IVFFlat。
- 精确搜索和过滤查询。
- 与 SQL、事务和 PostgreSQL 权限体系集成。

## 安装

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

## 创建向量表

```sql
CREATE TABLE embeddings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    content text NOT NULL,
    embedding vector(1536) NOT NULL
);
```

## 相似度查询

```sql
SELECT
    id,
    content,
    embedding <=> '[0.1,0.2,0.3]'::vector AS distance
FROM embeddings
ORDER BY embedding <=> '[0.1,0.2,0.3]'::vector
LIMIT 10;
```

## 创建 HNSW 索引

```sql
CREATE INDEX idx_embeddings_hnsw
ON embeddings USING hnsw (embedding vector_cosine_ops);
```

常用操作符类：

| 操作符类 | 距离 | 操作符 |
| --- | --- | --- |
| `vector_l2_ops` | 欧氏距离 | `<->` |
| `vector_ip_ops` 内积 | 内积 | `<#>` |
| `vector_cosine_ops` | 余弦距离 | `<=>` |

## 使用建议

- 向量维度必须与模型输出一致。
- 根据数据规模、召回率和写入成本选择 HNSW 或 IVFFlat。
- 先评估精确搜索，再考虑近似索引。
- 过滤条件较多时，关注索引与过滤的执行计划。
- Embedding 生成通常由应用或外部模型服务完成，数据库负责存储和检索。

更多扩展内容见 [扩展生态](./index.md)。

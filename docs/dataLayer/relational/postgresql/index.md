# postgresql

在传统关系型数据库能力之上，提供了更丰富的数据类型、更强大的 SQL 能力、更灵活的扩展机制和更严格的数据库

- PostgreSQL 没有 MySQL 那种可切换的 InnoDB、MyISAM 存储引擎模式。
- PostgreSQL 的 JSONB 支持高效索引和复杂查询。
- PostgreSQL 有非常丰富的扩展生态，例如 PostGIS、pgvector。
- PostgreSQL 对 SQL 标准和数据类型的支持非常丰富


## 生态

PG 不仅仅是一个数据库，它还有非常丰富的扩展生态

PostGIS
地理空间数据库扩展，可以存储地理位置、计算距离、查询附近地点等。

pgvector
向量搜索扩展，可以存储 Embedding，执行相似度搜索，适合 AI、RAG 项目。

TimescaleDB
基于 PostgreSQL 的时序数据解决方案，适合监控指标、时间序列数据等场景


## arch 

实例-数据库-schema（默认都在public下）-table

CREATE SCHEMA business;

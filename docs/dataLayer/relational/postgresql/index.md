---
sidebar_position: 1
---
# PostgreSQL

PostgreSQL 是一个功能完整的开源关系型数据库，支持事务、MVCC、复杂查询、JSONB、数组、窗口函数、CTE、物化视图、存储过程、触发器和丰富的扩展生态。

## 目录结构

```text
postgresql/
├── index.md                         # PostgreSQL 总览
├── 01-getting-started/              # 快速开始
│   ├── install.md                   # 安装与 Docker 部署
│   └── psql.md                      # psql 客户端
├── 02-sql-and-types/                # SQL 与数据类型
│   ├── basic.md                     # 基础 SQL 与对象管理
│   ├── data-type.md                 # 数据类型
│   └── identity.md                  # Identity 与序列
├── 03-advanced-sql/                 # 高级 SQL 与编程
│   ├── jsonb.md                     # JSONB 与数组
│   └── programmability.md           # 视图、函数、过程、触发器
├── 04-transactions/                 # 事务与并发
│   └── transaction.md               # ACID、MVCC、隔离级别、锁
├── 05-index-and-performance/        # 索引与性能
│   ├── indexing.md                  # 索引设计
│   └── performance.md               # 执行计划与性能优化
├── 06-security/                     # 安全与权限
│   └── security.md                  # 角色、权限、RLS、认证
├── 07-backup-and-operations/        # 备份与运维
│   ├── backup.md                    # 备份、恢复与 PITR
│   └── operations.md                # 运维、监控与故障排查
├── 08-replication/                  # 复制与高可用
│   └── replication.md               # 流复制、逻辑复制、高可用
├── 09-extensions/                   # 扩展生态
│   ├── index.md                     # 常用扩展
│   ├── postgis.md                   # PostGIS
│   └── pgvector.md                  # pgvector
└── 10-troubleshooting/              # 常见问题
    └── problem.md                   # 常见错误与处理
```

## 分类导航

### 01 · 快速开始

- [安装与 Docker 部署](./01-getting-started/install.md)
- [psql 客户端常用命令](./01-getting-started/psql.md)

### 02 · SQL 与数据类型

- [基础 SQL 与对象管理](./02-sql-and-types/basic.md)
- [数据类型](./02-sql-and-types/data-type.md)
- [标识列与 Identity](./02-sql-and-types/identity.md)

### 03 · 高级 SQL 与编程

- [JSONB 与数组](./03-advanced-sql/jsonb.md)
- [视图、函数、过程与触发器](./03-advanced-sql/programmability.md)

### 04 · 事务与并发

- [事务、MVCC 与并发控制](./04-transactions/transaction.md)

### 05 · 索引与性能

- [索引设计与使用](./05-index-and-performance/indexing.md)
- [执行计划与性能优化](./05-index-and-performance/performance.md)

### 06 · 安全与权限

- [用户、角色与权限](./06-security/security.md)

### 07 · 备份与运维

- [备份与恢复](./07-backup-and-operations/backup.md)
- [日常运维与监控](./07-backup-and-operations/operations.md)

### 08 · 复制与高可用

- [复制与高可用](./08-replication/replication.md)

### 09 · 扩展生态

- [常用扩展](./09-extensions/index.md)
- [PostGIS](./09-extensions/postgis.md)
- [pgvector](./09-extensions/pgvector.md)

### 10 · 常见问题

- [常见问题与错误处理](./10-troubleshooting/problem.md)

## 推荐学习顺序

1. 先看 **快速开始**，完成安装和连接。
2. 学习 **SQL 与数据类型**，掌握表、约束、查询和类型选择。
3. 学习 **事务与并发**，理解 MVCC、隔离级别和锁。
4. 学习 **索引与性能**，能够阅读执行计划并优化慢查询。
5. 按需学习 **高级 SQL 与编程**、**安全与权限**。
6. 最后学习 **备份与运维**、**复制与高可用** 和 **扩展生态**。

## 核心特点

- **ACID 与 MVCC**：读写互不阻塞，通过行版本可见性实现多版本并发控制。
- **丰富的数据类型**：除常见数值、字符串、日期类型外，还支持 JSONB、数组、UUID、枚举、网络地址、几何类型等。
- **强大的 SQL 能力**：支持窗口函数、CTE、`DISTINCT ON`、`UPSERT`、`RETURNING`、范围类型等。
- **索引类型丰富**：B-Tree、Hash、GIN、GiST、BRIN、SP-GiST，可按业务选择。
- **可扩展性强**：PostGIS、pgvector、TimescaleDB、pg_trgm、pg_stat_statements 等扩展覆盖空间、向量、时序、全文检索和性能分析场景。
- **标准与一致性强**：约束、事务隔离、权限模型和 SQL 标准支持较完善。

## 体系结构

```text
PostgreSQL 实例
├── 数据库 database
│   ├── Schema
│   │   ├── 表 table
│   │   ├── 视图 view
│   │   ├── 物化视图 materialized view
│   │   ├── 序列 sequence
│   │   ├── 函数 function / 过程 procedure
│   │   └── 触发器 trigger
│   └── 扩展 extension
└── 角色 role / 用户 user
```

数据库是数据隔离边界，Schema 是数据库内部的命名空间。默认 Schema 通常是 `public`，实际访问对象时由 `search_path` 决定查找顺序。

## 与 MySQL 的主要区别

| 对比项 | PostgreSQL | MySQL |
| --- | --- | --- |
| 存储引擎 | 统一的事务型存储引擎 | InnoDB、MyISAM 等可切换 |
| 自增主键 | `GENERATED ... AS IDENTITY`、序列 | `AUTO_INCREMENT` |
| JSON 类型 | `json`、`jsonb` | `JSON` |
| 字符串类型 | `text` 与 `varchar` 性能接近 | `varchar` 与 `text` 使用需区分 |
| 默认事务隔离级别 | `READ COMMITTED` | InnoDB 为 `REPEATABLE READ` |
| 模式 | Schema 是数据库内部对象命名空间 | Schema 通常等同于 Database |
| 丰富类型 | 数组、范围、JSONB、UUID、几何等 | 类型相对精简 |
| 扩展机制 | 扩展生态成熟 | 插件机制较弱 |

## 官方资料

- [PostgreSQL 官方文档](https://www.postgresql.org/docs/)
- [PostgreSQL 官方教程](https://www.postgresql.org/docs/current/tutorial.html)
- [PostgreSQL Wiki](https://wiki.postgresql.org/)

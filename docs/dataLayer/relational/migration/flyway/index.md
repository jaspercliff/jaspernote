---
sidebar_position: 1
title: Flyway
---

# Flyway

Flyway 是一个开源的数据库版本管理工具（Database Migration Tool）。它把数据库表结构（DDL）、索引、视图以及初始化数据的变更纳入版本控制，让数据库 Schema 像应用代码一样具备可追踪、可重复、自动化的演进能力。

- **Git**：管理源代码的版本演进。
- **Flyway**：管理数据库 Schema 的版本演进。

## 目录结构

```text
dataLayer/relational/migration/
└── flyway/
    ├── index.md               # Flyway 总览与学习导航
    ├── 01-core.md             # 核心原理、历史表、迁移脚本命名
    ├── 02-spring-boot.md      # Spring Boot 集成与迁移示例
    ├── 03-commands.md         # 核心命令与失败处理
    └── 04-practices.md        # 工程实践、生产建议与选型
```

## 分类导航

| 主题 | 内容 |
|---|---|
| [01 · 核心原理与迁移脚本](./01-core.md) | 工作原理、`flyway_schema_history`、`V__` / `R__` 命名规范 |
| [02 · Spring Boot 集成与迁移示例](./02-spring-boot.md) | Gradle 依赖、常用配置、占位符、SQL 示例 |
| [03 · 核心命令与故障处理](./03-commands.md) | `migrate`、`info`、`validate`、`repair`、`baseline`、`clean` |
| [04 · 工程实践与选型](./04-practices.md) | Checksum、存量库基线、版本冲突、生产发布、Liquibase 对比 |

## 推荐学习顺序

1. 先掌握 **核心原理与迁移脚本命名**，理解 Flyway 如何记录和执行变更。
2. 完成 **Spring Boot 集成**，能够从空库执行第一个迁移。
3. 熟悉 **常用命令和失败处理**，可以独立排查校验失败与迁移中断。
4. 最后学习 **工程实践**，能够把 Flyway 安全地接入团队协作和生产发布流程。

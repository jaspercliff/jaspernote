---
sidebar_position: 2
title: 核心原理与迁移脚本
---

# 核心原理与迁移脚本

## 核心工作流程

Flyway 的核心机制是 **Migration（迁移脚本）** + **元数据历史表（`flyway_schema_history`）**。

每次应用启动或执行迁移命令时，Flyway 会自动在目标 Schema 中维护一张 `flyway_schema_history` 表，记录每一次迁移的版本号、描述、脚本名、校验和（Checksum）、执行耗时与成功状态。

```mermaid
flowchart TD
    A["应用启动 / 执行 flyway migrate"] --> B{"history 表是否存在?"}
    B -- 否 --> C["创建 flyway_schema_history"]
    B -- 是 --> D["读取已执行记录"]
    C --> D
    D --> E["扫描 classpath:db/migration 脚本"]
    E --> F["Validate: 校验已执行脚本的 Checksum 与版本顺序"]
    F -- 校验失败 --> G["抛出异常并终止启动"]
    F -- 校验通过 --> H["按版本号升序执行未应用的 V__ 脚本"]
    H --> I["执行 Checksum 发生变化的 R__ 脚本"]
    I --> J["更新 flyway_schema_history"]
```

### `flyway_schema_history` 核心字段

| 字段 | 含义 |
|---|---|
| `installed_rank` | 执行序号（自增，表示实际执行顺序） |
| `version` | 版本号（仅 `V` 迁移有值，`R` 迁移为 `NULL`） |
| `description` | 从文件名解析出的描述（下划线转空格） |
| `type` | 迁移类型（`SQL`、`JDBC`、`BASELINE` 等） |
| `script` | 迁移脚本文件名 |
| `checksum` | 脚本内容的 CRC32 校验和，用于检测已执行脚本是否被修改 |
| `installed_on` | 执行时间 |
| `execution_time` | 执行耗时（ms） |
| `success` | 是否执行成功（失败记录会阻塞后续迁移，需修复后才能继续） |

## 迁移脚本命名规范

默认扫描路径为 `src/main/resources/db/migration/`。

```text
<Prefix><Version>__<Description>.sql
```

- **分隔符必须是两个下划线 `__`**，不能使用单下划线。
- `<Description>` 中的单下划线在写入 `flyway_schema_history` 时会被替换为空格。
- Flyway **按版本号大小**而非文件修改时间排序执行，版本号支持多段（如 `1`、`1.1`、`20261126.1`）。

## 两种常用迁移类型

| 类型 | 前缀 | 是否有版本号 | 执行策略 | 典型适用场景 |
|---|---|---|---|---|
| **Versioned（版本化迁移）** | `V` | 是（如 `V1__init.sql`） | 严格按版本号顺序执行，成功后**只执行一次** | 建表、加字段、建索引、数据结构变更 |
| **Repeatable（可重复迁移）** | `R` | 否（如 `R__user_view.sql`） | 在所有待执行 `V` 迁移之后执行；当脚本 **Checksum 变化**时重新执行 | 视图、存储过程、函数、幂等字典数据 |

## 关键规则

- `V__` 脚本执行后不要修改，需求变化时新增版本号更大的脚本。
- `R__` 脚本必须保持可重复执行，内容变化后 Flyway 会根据 Checksum 自动重跑。
- 数据库结构变更应像代码一样评审、测试并纳入版本控制。
- 同一个 Schema 内不要出现重复版本号，否则 Flyway 会拒绝启动。

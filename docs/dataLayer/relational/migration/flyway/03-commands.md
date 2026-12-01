---
sidebar_position: 4
title: 核心命令与故障处理
---

# 核心命令与故障处理

除随应用启动自动迁移外，也可通过 Flyway CLI、Gradle 插件或 Maven 插件手动执行。

| 命令 | 作用 | 常用场景 |
|---|---|---|
| `migrate` | 校验并执行所有待应用的迁移脚本 | 日常发布、CI/CD 迁移 |
| `info` | 打印所有迁移脚本的当前状态（`Pending` / `Success` / `Failed`） | 排查版本状态 |
| `validate` | 校验本地脚本与历史表的 Checksum、版本是否一致 | CI 检查、发布前预检 |
| `repair` | 移除失败的迁移记录，并将历史表 Checksum 更新为当前文件值 | 仅用于修复失败状态或本地误改 |
| `baseline` | 为已有非空数据库标记一个起始基线版本 | 老项目存量库接入 |
| `clean` | **清空当前 Schema 下所有对象（表、视图、序列等）** | 仅限本地/测试环境重置 |

## 迁移失败后的处理顺序

1. 执行 `info` 找到 `Failed` 的版本，并查看应用日志中的具体 SQL 错误。
2. 判断数据库是否留下了部分变更；MySQL DDL 自动提交，尤其需要人工核对。
3. 修正脚本或数据库状态后，再谨慎执行 `repair` 清理失败记录，最后重新执行 `migrate`。

> `repair` 不会自动执行缺失的 SQL，也不是日常发布命令；生产环境使用前必须确认数据状态。

## 常见故障速查

| 现象 | 常见原因 | 处理方式 |
|---|---|---|
| `Migration checksum mismatch` | 已执行的 `V__` 脚本被修改 | 恢复原脚本；若确实需要变化，新增更高版本脚本 |
| `Found non-empty schema without schema history table` | 存量数据库没有历史表 | 核对结构后使用 `baseline` 或 `baseline-on-migrate` |
| `Detected resolved migration not applied to database` | 本地新增脚本版本小于已应用版本 | 按依赖关系调整版本，或确认安全后开启 `out-of-order` |
| `Migration failed` | SQL 语法、权限、数据冲突或对象已存在 | 查看失败 SQL，修复数据库状态后执行 `repair` 和 `migrate` |

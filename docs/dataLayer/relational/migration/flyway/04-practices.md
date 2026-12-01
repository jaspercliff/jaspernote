---
sidebar_position: 5
title: 工程实践与选型
---

# 工程实践与选型

## 严禁修改已执行的 `V__` 脚本

如果 `V1` 已经执行，后续直接修改 `V1` 文件内容，下次启动会触发校验异常：

```text
Validate failed: Migrations have failed validation
Detected applied migration not resolved locally / Migration checksum mismatch for migration version 1
```

- **正确做法**：保持 `V1` 不变，新增 `V3__fix_user_table.sql` 进行向前修复。
- **本地开发误改**：若尚未提交共享分支，可在测试库重建 Schema 或执行 `flyway repair` 同步 Checksum。

## 存量数据库如何接入 Flyway

如果数据库里已经有业务表且没有 `flyway_schema_history`：

1. 先核对线上与各环境表结构是否一致，导出当前完整 DDL 作为基线（如 `V1__baseline.sql`）。
2. 开启基线配置：

   ```yaml
   spring:
     flyway:
       baseline-on-migrate: true
       baseline-version: "1"
   ```

3. Flyway 会在首次运行时创建 `flyway_schema_history` 并插入一条 `version = 1` 的 `BASELINE` 记录，跳过 `V1` 本身的执行，后续从 `V2` 开始增量迁移。

> 注意：`baseline-on-migrate` 不会自动校验存量表结构是否与 `V1__baseline.sql` 完全一致，接入前务必人工核对。

## 多人协作下的版本号冲突

并行开发两个分支时，如果都使用了 `V3__xxx.sql`，合并后启动会报版本号重复错误。建议做法：

- **时间戳版本号**：使用 `V202611261500__add_order_status.sql` 代替递增整数，降低冲突概率。
- **谨慎开启 `out-of-order`**：如果分支 A 的 `V20261125...` 晚于分支 B 的 `V20261126...` 合并到测试环境，默认 `out-of-order: false` 会拒绝执行更小版本号的脚本；确认两份 DDL 无依赖冲突时可临时或按需开启 `out-of-order: true`。

## 多模块 / 微服务组织方式

- **独立库（推荐）**：每个微服务维护自己的数据库与 `src/main/resources/db/migration`，互不干扰。
- **共享库**：若多个模块暂时共用同一个 Schema，必须为每个模块配置不同的 `spring.flyway.table`（例如 `flyway_schema_history_auth`、`flyway_schema_history_order`）以及不冲突的版本前缀或独立路径。

## 生产环境建议

- **兼容性变更（Expand & Contract）**：删除或重命名字段时，不要直接 `DROP COLUMN`。先新增字段并兼容双写，待新版本应用全量上线后再通过后续版本清理旧字段，避免滚动发布期间旧实例报错。
- **迁移与发布**：可以在应用启动时自动迁移，也可以在 CI/CD 中作为独立步骤执行。多实例部署时 Flyway 会通过数据库锁避免重复迁移，但耗时较长的大表 DDL 仍建议单独执行。
- **发布前验证**：在测试环境验证“空库从 V1 开始”和“存量库从基线版本升级”两条路径；生产发布前备份数据库，并检查待执行脚本。
- **数据迁移**：大批量数据更新不要直接塞进启动迁移，建议拆分为可重跑、分批执行的独立任务。

## Flyway vs Liquibase

| 对比维度 | Flyway | Liquibase |
|---|---|---|
| 迁移定义方式 | 原生 SQL | XML、YAML、JSON、SQL |
| 学习与维护成本 | 低，SQL 直观可读 | 相对较高，需学习 ChangeSet 抽象 |
| 跨数据库抽象 | 弱，直接编写目标库方言 SQL | 强，可通过抽象标签自动生成不同方言 DDL |
| 回滚策略 | 社区版通常采用向前修复 | 支持显式回滚或部分自动回滚 |
| 适用场景 | 确定技术栈（如 PostgreSQL/MySQL）的常规项目 | 需要一套脚本适配多种数据库的通用产品 |

## 参考资料

- [Flyway 官方文档](https://documentation.red-gate.com/flyway)
- [Spring Boot 官方文档：Database Initialization](https://docs.spring.io/spring-boot/how-to/data-initialization.html)
- [Spring Boot 3.5 配置属性](https://docs.spring.io/spring-boot/3.5/appendix/application-properties/index.html)

---
sidebar_position: 1
---
# 备份与恢复

## 备份类型

| 类型 | 工具 | 特点 |
| --- | --- | --- |
| 逻辑备份 | `pg_dump` / `pg_dumpall` | 可移植，按数据库或 SQL 导出，恢复较慢 |
| 物理备份 | `pg_basebackup`、文件系统快照 | 包含整个数据目录，恢复快，适合大库和 PITR |
| 持续归档 | WAL 归档 + 基础备份 | 支持时间点恢复 |
| 逻辑复制 | publication / subscription | 用于数据同步、迁移、读写分离，不等同于备份 |

## pg_dump 逻辑备份

### 自定义格式

推荐生产使用自定义格式：

```bash
pg_dump \
  -h localhost \
  -p 5432 \
  -U postgres \
  -d app \
  -Fc \
  -f app_20261127.dump
```

自定义格式支持：

- 并行恢复。
- 选择性恢复。
- 压缩。
- 与 `pg_restore` 配合使用。

### 目录格式

```bash
pg_dump -Fd -j 4 -d app -f app_backup_dir
```

目录格式也支持并行。需要提前创建输出目录或确保路径不存在，具体行为以当前版本文档为准。

### 纯 SQL 格式

```bash
pg_dump -d app -f app.sql
```

纯 SQL 可读性好，但通常不能使用 `pg_restore` 的并行和选择性恢复能力。

### 只备份结构或数据

```bash
pg_dump -d app --schema-only -f schema.sql
pg_dump -d app --data-only -f data.sql
```

### 只备份部分表

```bash
pg_dump -d app -t public.users -t public.orders -Fc -f partial.dump
```

### 全局对象

角色、表空间等全局对象不在普通 `pg_dump` 中：

```bash
pg_dumpall --globals-only -f globals.sql
```

`pg_dumpall` 适合小规模全实例备份。大实例通常组合使用 `pg_dump` 和全局对象备份。

## 恢复逻辑备份

### 恢复到空数据库

```bash
createdb app_restore

pg_restore \
  -h localhost \
  -p 5432 \
  -U postgres \
  -d app_restore \
  -j 4 \
  --clean --if-exists \
  app_20261127.dump
```

`--clean` 会先删除已存在对象，目标数据库必须正确，避免误删。

### 恢复到新库并检查

```bash
pg_restore -l app_20261127.dump
pg_restore --schema=public -d app_restore app_20261127.dump
```

### 恢复纯 SQL

```bash
psql -h localhost -U postgres -d app_restore -f app.sql
```

恢复 SQL 文件时建议开启：

```sql
\set ON_ERROR_STOP on
```

否则 `psql` 默认可能在错误后继续执行。

## 物理备份

```bash
pg_basebackup \
  -h localhost \
  -U replication_user \
  -D /var/lib/postgresql/backup/base \
  -Ft \
  -X stream \
  -P
```

物理备份包含：

- 数据文件。
- 控制文件。
- WAL 段。
- 必要的配置和表空间信息，取决于备份参数。

物理备份通常需要复制权限，并且必须来自相同的主版本。跨大版本恢复需要先升级数据库。

## WAL 归档与 PITR

配置 `postgresql.conf`：

```conf
wal_level = replica
archive_mode = on
archive_command = 'test ! -f /archive/%f && cp %p /archive/%f'
```

生产环境建议把归档放到可靠、独立的存储，并监控归档失败。

PITR 恢复步骤概念：

1. 停止数据库。
2. 恢复最近的基础备份到数据目录。
3. 配置 `restore_command` 读取 WAL。
4. 创建 `recovery.signal`。
5. 设置恢复目标。
6. 启动数据库。
7. 校验数据和业务。

恢复目标示例：

```conf
restore_command = 'cp /archive/%f %p'
recovery_target_time = '2026-11-27 10:30:00+08'
```

PostgreSQL 12 起使用 `recovery.signal`，旧版本使用 `recovery.conf`。具体配置以使用版本为准。

## 备份策略

### 小型数据库

- 每日 `pg_dump -Fc`。
- 保留 7～30 天。
- 备份到独立磁盘或异地。
- 定期做恢复演练。

### 中大型数据库

- 每周或按容量进行 `pg_basebackup`。
- 持续 WAL 归档。
- 根据 RPO 决定归档频率和复制方式。
- 定期验证备份可恢复性。

### 关键业务

- 物理备份 + WAL 归档。
- 流复制或同步复制。
- 跨可用区或跨地域备份。
- 自动化恢复演练。
- 明确 RPO 和 RTO。

## RPO 与 RTO

| 指标 | 含义 | 例子 |
| --- | --- | --- |
| RPO | 最多允许丢失多少数据 | 每天备份意味着最多可能丢失 24 小时 |
| RTO | 最多允许停机多久 | 2 小时内恢复服务 |

只做每日逻辑备份通常无法满足低 RPO。需要连续 WAL 归档、流复制或同步复制。

## 备份验证

没有恢复演练的备份不能视为可靠备份。至少验证：

- 备份文件存在且校验通过。
- 能在独立环境恢复。
- 表、索引、约束、序列和扩展完整。
- 应用可以连接恢复后的数据库。
- 业务抽样数据正确。
- 恢复时间符合 RTO。

## 常见问题

### 备份成功但恢复失败

常见原因：

- 扩展未安装。
- 角色或权限缺失。
- 跨 PostgreSQL 大版本恢复。
- 表空间路径不存在。
- 目标数据库非空。
- 自定义格式备份损坏。
- 编码不一致。

### 只恢复部分数据

自定义格式可以列出归档内容并选择性恢复：

```bash
pg_restore -l app.dump
pg_restore -d app_restore -t users app.dump
```

选择性恢复可能破坏外键依赖，需要同时恢复相关表，或先禁用约束再验证。

### 备份文件过大

- 使用自定义格式压缩。
- 使用目录格式并行导出。
- 拆分大表或按 Schema 备份。
- 清理无用数据和索引膨胀。
- 对超大库使用物理备份。

### 备份影响生产性能

- 在低峰执行。
- 控制并行度。
- 使用 `pg_basebackup` 或快照降低 IO 压力。
- 限制备份 IO。
- 将备份数据写入独立磁盘。

## 安全建议

- 备份文件包含敏感数据，应加密存储。
- 备份账号只授予必要权限。
- 不要把备份密码写入脚本。
- 备份目录不要使用可被任意用户读取的权限。
- 异地或离线保存一份备份，防止勒索软件同时破坏生产库和在线备份。

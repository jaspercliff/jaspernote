---
sidebar_position: 1
---
# 复制与高可用

## 复制类型

| 类型 | 复制内容 | 常见用途 |
| --- | --- | --- |
| 物理流复制 | WAL 记录的物理数据块变化 | 主备、只读副本、高可用 |
| 逻辑复制 | 表级数据变化 | 数据同步、迁移、分区表、异构订阅 |
| 文件系统复制 | 整个数据目录或块设备 | 存储级高可用，需保证一致性 |

物理复制以整个实例为单位，逻辑复制可以按表、按行过滤或进行数据转换。

## WAL

PostgreSQL 通过预写日志 WAL 保证持久性：

1. 修改数据时先写 WAL。
2. WAL 写入成功后，事务才可提交。
3. 崩溃后通过 WAL 恢复。
4. 物理复制将 WAL 发送到备库并重放。

```sql
SHOW wal_level;
SHOW archive_mode;
SHOW max_wal_senders;
SHOW max_replication_slots;
```

物理复制通常需要：

```conf
wal_level = replica
max_wal_senders = 10
max_replication_slots = 10
wal_keep_size = '1GB'
```

`wal_keep_size` 只是保留 WAL 的辅助手段，不能替代复制槽和归档监控。

## 物理流复制

### 主库创建复制角色

```sql
CREATE ROLE replication_user WITH REPLICATION LOGIN PASSWORD 'change_me';
```

### 配置 pg_hba.conf

```conf
host replication replication_user 10.0.0.20/32 scram-sha-256
```

### 备库初始化

```bash
pg_basebackup \
  -h 10.0.0.10 \
  -p 5432 \
  -U replication_user \
  -D /var/lib/postgresql/data \
  -Fp \
  -X stream \
  -R \
  -P
```

`-R` 会生成备库连接配置。物理备库的数据目录必须由 PostgreSQL 进程用户拥有，并且权限正确。

### 备库配置

```conf
hot_standby = on
max_standby_streaming_delay = 30s
```

启动备库后检查：

```sql
SELECT pg_is_in_recovery();
```

主库检查：

```sql
SELECT
    client_addr,
    state,
    sync_state,
    sent_lsn,
    write_lsn,
    flush_lsn,
    replay_lsn,
    pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS replay_bytes
FROM pg_stat_replication;
```

备库检查：

```sql
SELECT
    status,
    receive_start_lsn,
    received_lsn,
    latest_end_lsn,
    latest_end_time
FROM pg_stat_wal_receiver;
```

## 同步与异步复制

### 异步复制

- 主库提交事务时不等待备库确认。
- 性能最好。
- 主库故障时可能丢失尚未发送或重放的事务。

### 同步复制

```conf
synchronous_commit = on
synchronous_standby_names = 'ANY 1 (standby1, standby2)'
```

- 主库提交时等待备库写入、刷盘或应用，取决于配置。
- 降低数据丢失风险。
- 增加提交延迟。
- 同步备库故障时可能影响写入可用性。

`synchronous_standby_names` 可配置 `FIRST n`、`ANY n`。需要结合业务 RPO 和可用性要求选择。

## 复制槽

复制槽让主库保留备库尚未确认的 WAL：

```sql
SELECT
    slot_name,
    slot_type,
    active,
    restart_lsn,
    confirmed_flush_lsn
FROM pg_replication_slots;
```

风险：

- 备库长期离线，WAL 会持续堆积。
- 磁盘写满可能导致主库无法接受写入。
- 逻辑复制槽保留旧行版本，可能造成表膨胀。

```sql
SELECT
    slot_name,
    active,
    pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained_wal
FROM pg_replication_slots;
```

定期清理不再使用的槽，但删除前必须确认没有消费者。

## 备库只读

```sql
SHOW transaction_read_only;
SET transaction_read_only TO on;
```

备库默认只读。应用读写分离时必须注意：

- 复制延迟可能导致读不到刚提交的数据。
- 写操作必须走主库。
- 一致性读可比较 `pg_last_xact_replay_timestamp()`，但仍需结合业务延迟容忍度。
- 会话状态、临时表等行为可能与主库不同。

## 高可用组件

常见方案：

| 组件 | 作用 |
| --- | --- |
| Patroni | 管理 PostgreSQL 高可用和故障切换 |
| etcd / Consul / ZooKeeper | 分布式协调和领导者选举 |
| HAProxy / PgBouncer | 连接层入口和故障切换 |
| pgBackRest / WAL-G | 备份和恢复 |
| 云数据库高可用服务 | 托管主备、切换和监控 |

典型架构：

```text
应用
  ↓
HAProxy / PgBouncer
  ↓
PostgreSQL 主库
  ├── 同步备库
  └── 异步备库
```

## 故障切换

手动提升备库：

```sql
SELECT pg_promote();
```

提升后：

- 备库退出恢复模式。
- 时间线发生分叉。
- 客户端需要切换到新主库。
- 旧主库不能直接重新加入，必须重新建立复制。

自动故障切换需要额外组件，不能只依靠 PostgreSQL 本身。

## 脑裂

脑裂指网络分区时出现两个主库同时接受写入，可能导致数据分叉和不可恢复的数据丢失。

降低风险：

- 使用分布式协调和 fencing。
- 使用同步复制。
- 确保旧主库在恢复网络后被隔离或重新初始化。
- 不要在未确认主库状态时同时向两边写入。
- 监控和报警必须覆盖复制、协调器和连接层。

## 逻辑复制

### 发布

```sql
CREATE PUBLICATION app_pub FOR TABLE users, orders;
```

### 订阅

```sql
CREATE SUBSCRIPTION app_sub
CONNECTION 'host=10.0.0.10 port=5432 dbname=app user=repl password=change_me'
PUBLICATION app_pub;
```

逻辑复制要求：

- 发布端和订阅端表结构兼容。
- 表需要有副本标识，通常是主键。
- 不支持 DDL 自动复制。
- 大对象不支持。
- 序列值不会自动复制。
- 截断、部分操作和约束行为与物理复制不同。

```sql
ALTER TABLE users REPLICA IDENTITY FULL;
```

`REPLICA IDENTITY FULL` 会增加 WAL 和订阅端开销，仅在表没有稳定主键时谨慎使用。

## 复制延迟

主库：

```sql
SELECT
    application_name,
    client_addr,
    state,
    pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS lag_bytes
FROM pg_stat_replication;
```

备库：

```sql
SELECT
    now() - pg_last_xact_replay_timestamp() AS replay_delay;
```

`replay_delay` 为 `NULL` 可能表示备库没有重放过事务，也可能是正常空闲，需要结合其他指标判断。

## 高可用检查清单

- [ ] 主库、备库状态正常。
- [ ] 复制延迟在业务阈值内。
- [ ] WAL 归档正常。
- [ ] 复制槽无异常堆积。
- [ ] 定期做故障切换演练。
- [ ] 连接层能自动发现新主库。
- [ ] 有防脑裂和 fencing 机制。
- [ ] 备份恢复可用。
- [ ] 明确 RPO 和 RTO。
- [ ] 故障后旧主库有明确的重建流程。

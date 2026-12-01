---
sidebar_position: 1
---
# 事务、MVCC 与并发控制

## ACID

| 特性 | 含义 | PostgreSQL 机制 |
| --- | --- | --- |
| 原子性 | 事务内操作要么全部成功，要么全部回滚 | 事务日志、回滚 |
| 一致性 | 事务使数据库从一个合法状态变为另一个合法状态 | 约束、触发器、事务 |
| 隔离性 | 并发事务互不产生不可接受的影响 | MVCC、隔离级别、锁 |
| 持久性 | 提交后数据不会因崩溃丢失 | WAL、`fsync`、同步复制 |

## 事务基础

```sql
BEGIN;

UPDATE accounts
SET balance = balance - 100
WHERE id = 1;

UPDATE accounts
SET balance = balance + 100
WHERE id = 2;

COMMIT;
```

```sql
BEGIN;

DELETE FROM orders WHERE id = 100;

ROLLBACK;
```

常用控制语句：

| 语句 | 作用 |
| --- | --- |
| `BEGIN` / `START TRANSACTION` | 开始事务 |
| `COMMIT` | 提交 |
| `ROLLBACK` | 回滚全部操作 |
| `SAVEPOINT name` | 设置保存点 |
| `ROLLBACK TO SAVEPOINT name` | 回滚到保存点 |
| `RELEASE SAVEPOINT name` | 释放保存点 |
| `SET TRANSACTION` | 设置当前事务属性 |

```sql
BEGIN;

INSERT INTO users (username, email) VALUES ('dave', 'dave@example.com');
SAVEPOINT before_order;

INSERT INTO orders (user_id, order_no, amount)
VALUES (1, 'ORDER-001', 99.90);

ROLLBACK TO SAVEPOINT before_order;
COMMIT;
```

保存点适合事务内局部失败后继续执行的场景，但不要用它掩盖业务错误。

## MVCC

PostgreSQL 使用 MVCC 实现并发控制。更新或删除行时，旧行版本不会立即从磁盘删除，而是标记为对当前或后续事务不可见；新行版本通过系统列关联事务信息。

常见系统列：

| 系统列 | 含义 |
| --- | --- |
| `xmin` | 插入或更新该行版本的事务 ID |
| `xmax` | 删除或锁定该行版本的事务 ID，未删除时通常为 0 |
| `ctid` | 行在表内的物理位置，可能因更新变化 |
| `tableoid` | 行所属表的 OID |

MVCC 的核心影响：

- 查询通常不会因为其他事务正在更新同一行而被阻塞。
- 更新可能产生新行版本，造成表膨胀，需要 `VACUUM` 清理。
- `UPDATE` 通常不是原地覆盖，索引也维护新版本。
- 长事务会阻止旧版本被清理，可能导致表和索引膨胀。

## 事务隔离级别

| 隔离级别 | 脏读 | 不可重复读 | 幻读 | 序列化异常 | PostgreSQL 默认行为 |
| --- | --- | --- | --- | --- | --- |
| `READ UNCOMMITTED` | 不会发生 | 可能发生 | 可能发生 | 可能发生 | 行为等同 `READ COMMITTED` |
| `READ COMMITTED` | 不会发生 | 可能发生 | 可能发生 | 可能发生 | 默认级别 |
| `REPEATABLE READ` | 不会发生 | 不会发生 | PostgreSQL 中通常不会发生 | 可能发生 | 快照在事务第一条语句时建立 |
| `SERIALIZABLE` | 不会发生 | 不会发生 | 不会发生 | 通过 SSI 避免或报错 | 最强隔离级别 |

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT * FROM accounts WHERE id = 1;
-- 同一事务内后续查询仍看到同一快照
COMMIT;
```

```sql
BEGIN ISOLATION LEVEL SERIALIZABLE;
UPDATE accounts SET balance = balance - 1 WHERE id = 1;
COMMIT;
```

`SERIALIZABLE` 可能报 `40001 could not serialize access due to concurrent update`。应用应捕获该错误并重试整个事务，而不是只重试失败语句。

## 并发异常

### 丢失更新

两个事务读取同一值后分别写回，后提交的事务覆盖先提交的结果。

解决方式：

```sql
UPDATE accounts
SET balance = balance - 100
WHERE id = 1;
```

使用原子更新，而不是“先查、再计算、再写回”。

### 写偏斜

两个事务基于彼此一致的快照修改不同数据，最终破坏跨行约束。`SERIALIZABLE` 或显式锁可以处理。

### 幻读

事务读取一批记录后，另一个事务插入符合条件的新记录。PostgreSQL 的 `REPEATABLE READ` 使用快照，通常不会出现传统意义上的幻读；`SERIALIZABLE` 进一步处理可串行化异常。

## 行级锁

```sql
SELECT * FROM orders WHERE id = 100 FOR UPDATE;
SELECT * FROM orders WHERE id = 100 FOR NO KEY UPDATE;
SELECT * FROM orders WHERE id = 100 FOR KEY SHARE;
SELECT * FROM orders WHERE id = 100 FOR UPDATE NOWAIT;
SELECT * FROM orders WHERE id = 100 FOR UPDATE SKIP LOCKED;
```

| 锁模式 | 典型用途 | 与其他锁的关系 |
| --- | --- | --- |
| `FOR UPDATE` | 修改行，阻止其他事务删除或更新 | 最强行锁 |
| `FOR NO KEY UPDATE` | 更新非键字段 | 与 `FOR KEY SHARE` 不冲突 |
| `FOR SHARE` | 共享锁，允许其他共享锁 | 阻止更新和删除 |
| `FOR KEY SHARE` | 防止键值被修改或删除 | 最弱的行锁，常用于外键检查 |

常见场景：

- 扣减库存：`SELECT ... FOR UPDATE` 后更新。
- 任务队列：`SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1`。
- 不想等待锁：`NOWAIT`，拿不到立即报错。

`SKIP LOCKED` 适合多 worker 消费队列，但可能让某些任务暂时得不到处理，需要配合重试或超时扫描。

## 表级锁

| 锁模式 | 说明 |
| --- | --- |
| `ACCESS SHARE` | `SELECT` 自动获取，与大多数 DML 不冲突 |
| `ROW SHARE` | `SELECT FOR UPDATE/SHARE` 获取 |
| `ROW EXCLUSIVE` | `INSERT/UPDATE/DELETE` 获取 |
| `SHARE UPDATE EXCLUSIVE` | `VACUUM`、部分 `CREATE INDEX` 操作 |
| `SHARE` | 阻止写入 |
| `SHARE ROW EXCLUSIVE` | 部分 DDL 操作 |
| `EXCLUSIVE` | 阻止其他读写 |
| `ACCESS EXCLUSIVE` | `ALTER TABLE`、`TRUNCATE`、`DROP TABLE` 等，阻塞读写 |

`ALTER TABLE` 通常需要 `ACCESS EXCLUSIVE` 锁。如果表上有长事务或长查询，DDL 可能一直等待，并进一步阻塞后续查询。

```sql
SELECT
    pid,
    locktype,
    mode,
    granted,
    relation::regclass AS table_name
FROM pg_locks
WHERE relation = 'orders'::regclass;
```

## 死锁

两个或多个事务互相等待对方持有的锁：

```text
事务 A：锁住行 1，等待行 2
事务 B：锁住行 2，等待行 1
```

PostgreSQL 会检测死锁，选择其中一个事务回滚并报 `40P01 deadlock detected`。

降低死锁概率：

- 多行更新按固定顺序，例如始终按主键升序。
- 缩短事务，不在事务中调用远程接口。
- 避免先读后写的长事务。
- 使用一致的锁顺序。
- 捕获 `40P01` 后重试整个事务。

## 事务 ID 与长事务

PostgreSQL 使用 32 位事务 ID，并通过冻结机制避免回绕。长事务会带来：

- 旧行版本无法被 `VACUUM` 清理。
- 表和索引膨胀。
- `xid` 消耗增加。
- 复制槽保留 WAL，可能导致磁盘写满。

```sql
SELECT
    pid,
    state,
    now() - xact_start AS xact_age,
    query
FROM pg_stat_activity
WHERE xact_start IS NOT NULL
ORDER BY xact_start;
```

应用连接应开启自动提交，避免忘记提交；长任务应拆成较小事务。

## 并发写入最佳实践

- 使用数据库约束和唯一索引兜底。
- 使用 `INSERT ... ON CONFLICT` 实现幂等写入。
- 需要读后写时使用 `SELECT ... FOR UPDATE`。
- 计数器、余额等使用原子 `UPDATE ... SET col = col + delta`。
- 队列消费使用 `SKIP LOCKED` 或逻辑复制/消息队列。
- 对 `40001`、`40P01` 等可重试错误实施有上限的退避重试。
- 避免在事务中执行耗时网络请求、文件 IO 或大量计算。

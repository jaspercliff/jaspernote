# 垂直分库与广播表

> 示例取自 java-lab `dataAccess/sharding/horizontal-table`。源码：`src/main/resources/sharding.yml`（`!SHARDING` 的 `t_user`、`!BROADCAST` 的 `t_dict`）、`src/main/java/com/jasper/dao/UserDao.java`、`src/main/java/com/jasper/dao/DictDao.java`、`src/test/java/com/jasper/DictDaoTest.java`、`src/test/java/com/jasper/UserDaoTest.java`、`container/mysql8.4/init/sharind.sql`（DDL）。版本：ShardingSphere-JDBC 5.5.3 + Spring Boot 3.5.16 + Java 21 + MySQL 8.4。
>
> 本篇讲工程里另外两类规则：`t_user` 是**单节点垂直分库**，`t_dict` 是**广播表**。它们都不写分片键，但物理分布、写入路径和适用边界完全不同。前置术语见 [核心概念](../01-fundamentals/02-core-concepts.md)，带分片键的四节点规则见 [水平分库分表](02-sharding-rules.md)。

## 1. 垂直分库：`t_user → m3.t_user`

`sharding.yml` 里 `t_user` 只有一行 `actualDataNodes`，没有 `databaseStrategy` / `tableStrategy`：

```yaml
dataSources:
  m3: # 垂直分库
    jdbcUrl: jdbc:mysql://127.0.0.1:3307/sharding-user?...
rules:
  - !SHARDING
    tables:
      t_user:
        actualDataNodes: m3.t_user
```

| 配置项 | 值 | 含义 |
|---|---|---|
| `actualDataNodes` | `m3.t_user` | 只声明一个数据节点，无 `m$->{...}` 展开 |
| 库策略 / 表策略 | 缺省 | 不分库、不分表，按单表路由到 `m3` |
| 主键生成 | 缺省 | 不挂 `keyGenerateStrategy`，交给数据库自增 |
| 数据源 | `m3` → `sharding-user` | 用户库与订单库 `sharding-order-1/2` 按业务隔离 |

这就是**垂直分库**：按业务把表拆到不同库，而不是把一张表按行拆到多个库。`t_user` 与 `t_order` 的主键策略因此相反：

| 表 | DDL 主键 | 生成器 | 原因 |
|---|---|---|---|
| `t_user`（`m3` 单节点） | `id BIGINT NOT NULL AUTO_INCREMENT` | 数据库自增 | 单节点无跨片重复问题，代价最低 |
| `t_order`（4 节点） | `id BIGINT NOT NULL`，**无** `AUTO_INCREMENT` | `SNOWFLAKE` | 多节点各自自增会撞号，必须全局生成 |

:::warning 单节点不等于「不需要声明」
`t_user` 仍写在 `!SHARDING.tables` 里，是为了让 ShardingSphere 明确知道它归 `m3` 管。将来要平滑加分片时，只需补策略和更多节点，不用改应用 SQL。
:::

## 2. `UserDao.create()` 与 `get()`

`create()` 插入时不写 `id`，由 `m3` 的自增列补齐；`get(id)` 按主键回同一节点查询。示例把散落的字面量提取为常量（原代码把值直接写在 `jdbcTemplate.update` 实参里）：

```java
private static final String SUCCESS = "success";
private static final long DEFAULT_DEPT_ID = 1L;
private static final String DEFAULT_USERNAME = "jasper";
private static final String DEFAULT_PASSWORD = "123456";
private static final String DEFAULT_NICKNAME = "Jasper";
private static final String DEFAULT_EMAIL = "jasper@example.com";
private static final String DEFAULT_PHONE = "13800138000";
public String create() {
    String sql = """
            INSERT INTO t_user (dept_id, username, password, nickname, email, phone)
            VALUES (?, ?, ?, ?, ?, ?)
            """;
    jdbcTemplate.update(sql, DEFAULT_DEPT_ID, DEFAULT_USERNAME, DEFAULT_PASSWORD,
            DEFAULT_NICKNAME, DEFAULT_EMAIL, DEFAULT_PHONE);
    return SUCCESS;
}

public Map<String, Object> get(Long id) {
    return jdbcTemplate.queryForMap("SELECT * FROM t_user WHERE id = ?", id);
}
```

| 方法 | SQL 形态 | 路由 | 对应测试 |
|---|---|---|---|
| `create()` | 逻辑 INSERT `t_user` | 单节点 `m3` | `UserDaoTest.test()` |
| `get(1L)` | `SELECT * FROM t_user WHERE id = ?` | 单节点 `m3` | `UserDaoTest.test2()` |

DDL 上 `uk_username` / `uk_email` / `uk_phone` 都是唯一键，重复跑 `create()` 会撞唯一约束——这和读写分离篇里 `sys_user` 的重复用户名冲突是同一类问题。

:::tip 为什么 `create()` 不用雪花 ID
`t_order` 的 INSERT 列里没有 `id`，那是 `keyGenerateStrategy` 在补；`t_user` 的列里也没有 `id`，但补值是 MySQL 自增。两者表象相同、来源不同，看 DDL 才能区分。
:::

## 3. 广播表 `!BROADCAST` 的语义

配置原文：

```yaml
  - !BROADCAST
    tables:
      - t_dict # 广播表 所有数据库都有的
```

| 操作 | ShardingSphere 行为 | 应用感受 |
|---|---|---|
| INSERT / UPDATE / DELETE | **写广播**：同一条真实 SQL 发到所有节点执行 | 一次调用，多副本同时变更 |
| SELECT | **读任意节点**：从参与广播的节点中取一个读取 | 像查本地表，无需关心落在哪 |
| JOIN | 任意表可与**本节点**上的 `t_dict` 副本 JOIN | `t_user` 在 `m3`，`m3` 也有 `t_dict`，JOIN 不出库 |

广播表的前提是「每个节点都有一份**完全相同**的小数据集」。它解决的不是分片，而是**跨片 JOIN 字典表**的问题：把字典复制到每个节点，JOIN 就能在本地完成，不必跨库拉数据。

## 4. `DictDao.insert` / `deleteById` 真实代码

这两个方法没有魔法值——参数全部由调用方传入，原代码可直接使用：

```java
public int insert(Long id, String dictType, String dictCode, String dictName, int sort) {
    String sql = """
            INSERT INTO t_dict (id, dict_type, dict_code, dict_name, sort)
            VALUES (?, ?, ?, ?, ?)
            """;
    return jdbcTemplate.update(sql, id, dictType, dictCode, dictName, sort);
}

public int deleteById(Long id) {
    return jdbcTemplate.update("DELETE FROM t_dict WHERE id = ?", id);
}
```

`DictDaoTest.test()` 写入两条 `gender` 字典后 `deleteById(2L)`，`test1()` 写入两条 `user_status` 字典。DDL 里 `uk_type_code (dict_type, dict_code)` 是唯一键，所以同一 `(类型, 编码)` 重复插入同样会失败。

## 5. `getWithStatus()` 的 JOIN 与 `test1` 字典数据对应

`UserDao.getWithStatus()` 把用户状态和字典名称拼出来（原代码把 `'user_status'` 内联在 SQL 里，下面提取为常量）：

```java
private static final String DICT_TYPE_USER_STATUS = "user_status";
String sql = """
        SELECT u.id, u.username, u.status, d.dict_name AS status_name
        FROM t_user u
        LEFT JOIN t_dict d
            ON d.dict_type = ? AND d.dict_code = u.status
        WHERE u.id = ?
        """;
return jdbcTemplate.queryForMap(sql, DICT_TYPE_USER_STATUS, id);
```

`DictDaoTest.test1()` 插入的两条字典（原代码字面量已提取为常量，便于对照）：

```java
private static final String DICT_TYPE_USER_STATUS = "user_status";
private static final String CODE_NORMAL = "1";
private static final String NAME_NORMAL = "正常";
private static final String CODE_DISABLED = "0";
private static final String NAME_DISABLED = "禁用";
dictDao.insert(3L, DICT_TYPE_USER_STATUS, CODE_NORMAL, NAME_NORMAL, 1);
dictDao.insert(4L, DICT_TYPE_USER_STATUS, CODE_DISABLED, NAME_DISABLED, 2);
```

| `t_user.status` | 匹配的 `t_dict` 行 | `status_name` | 来源 |
|---|---|---|---|
| `1`（DDL 默认值） | `dict_code='1'` | `正常` | `test1()` 第一条 |
| `0` | `dict_code='0'` | `禁用` | `test1()` 第二条 |

JOIN 条件同时限定 `dict_type`，避免命中 `gender` 等其他类型字典；`LEFT JOIN` 保证字典缺失时用户行仍返回、`status_name` 为 `null`。`sql-show: true` 下这条 SQL 只打印一条真实 SQL（不含跨片 UNION），因为 `m3` 本地就有完整字典副本。

## 6. 广播写流程

```mermaid
flowchart LR
    APP["DictDao.insert<br/>逻辑 SQL：一条 INSERT t_dict"] --> SS["ShardingSphere 广播改写"]
    SS --> M1["m1.sharding-order-1.t_dict"]
    SS --> M2["m2.sharding-order-2.t_dict"]
    SS --> M3["m3.sharding-user.t_dict"]
    M1 --> OK["各节点各写一份，返回受影响行数"]
    M2 --> OK
    M3 --> OK
```

写放大是广播表的固有代价：节点数从 3 增到 30，一次字典写入就变成 30 次物理写入。

## 7. 坑与边界

:::warning `rw_test` 没有建 `t_dict`
`sharind.sql` 只在 `sharding-order-1`、`sharding-order-2`、`sharding-user` 三库建了 `t_dict`；读写分离的 `rw_test`（`container/mysql-replication/init/init.sql`）只建了 `sys_user`。如果广播写覆盖到 `rw_ds` 的 `master`，就会因表不存在而失败。现有 `DictDaoTest` 只验证了三分片库，没有和 `rw_ds` 交叉验证，所以这个缺口被掩盖了。
:::

:::warning 广播表不是「所有库放同一张业务表」
它适合**数据量小、变更极少**的字典/参数/区域码。把大业务表做成广播表会导致存储翻倍、每次写都放大到全节点，且任何节点写失败都会造成副本不一致。需要按业务隔离的大表应走垂直分库，需要分片的大表应走水平分片，二者都不是广播表的用途。
:::

## 8. 导航

- 术语与单表定位：[核心概念](../01-fundamentals/02-core-concepts.md)。
- 水平分表规则：[水平分库分表](02-sharding-rules.md)。
- 读写分离中的 `sys_user` 单表：[读写分离](04-readwrite-splitting.md)。
- 广播表 JOIN 背后的路由与归并：[路由详解](../03-principles/02-routing.md)、[结果归并](../03-principles/03-result-merge.md)。

# 读写分离

> 示例取自 java-lab `dataAccess/sharding/horizontal-table`。源码：`src/main/resources/sharding.yml`（`!READWRITE_SPLITTING` 的 `rw_ds`）、`src/main/java/com/jasper/dao/SysUserDao.java`、`src/test/java/com/jasper/SysUserDaoTest.java`、`container/mysql-replication/init/init.sql`（`rw_test.sys_user` DDL）。版本：ShardingSphere-JDBC 5.5.3 + Spring Boot 3.5.16 + Java 21 + MySQL 8.4。
>
> 本篇讲第五类场景：`rw_ds` 把写发给 `master`、读发给 `slave`，并用 `transactionalReadQueryStrategy: PRIMARY` 解决「事务内写后读」的主从延迟问题。前置概念见 [核心概念](../01-fundamentals/02-core-concepts.md)，单表定位见 [垂直分库与广播表](03-vertical-and-broadcast.md)。

## 1. `rw_ds` 配置原文

`sharding.yml` 中的数据源与规则（原文照抄）：

```yaml
dataSources:
  master:
    jdbcUrl: jdbc:mysql://127.0.0.1:3309/rw_test?...
    username: root
    password: passwd
  slave:
    jdbcUrl: jdbc:mysql://127.0.0.1:3310/rw_test?...
    username: root
    password: passwd
rules:
  - !READWRITE_SPLITTING
    dataSourceGroups:
      rw_ds:
        writeDataSourceName: master
        readDataSourceNames:
          - slave
        loadBalancerName: round_robin
        transactionalReadQueryStrategy: PRIMARY # 在一个事务中，所有读请求都强制走主库（PRIMARY）
    loadBalancers:
      round_robin:
        type: ROUND_ROBIN
```

| 配置项 | 值 | 作用 |
|---|---|---|
| `writeDataSourceName` | `master`（3309） | 所有写操作的目标 |
| `readDataSourceNames` | `[slave]`（3310） | 可选读库列表，当前只有一个 |
| `loadBalancerName` | `round_robin` | 在多个读库间按轮询选择 |
| `transactionalReadQueryStrategy` | `PRIMARY` | 事务内的读强制路由到主库 |
| `props.sql-show` | `true` | 打印逻辑 SQL 与真实 SQL，验证读库选择 |

`sys_user` 在 `!SHARDING` 里声明为 `actualDataNodes: rw_ds.sys_user`——逻辑上挂在读写组 `rw_ds`，物理上由 `master` / `slave` 各持有一份，依靠 MySQL 主从复制同步。`init.sql` 只建了 `sys_user`，没有 `t_dict`。

:::tip 读写分离解决的是什么
它不拆分数据，只把读压力卸到从库；写仍是单点。它和分库分表正交，可以叠加使用。
:::

## 2. `SysUserDao.insert()` / `list()` 的路由

两个方法都通过 `JdbcTemplate` 发逻辑 SQL，ShardingSphere 在数据源层决定走主还是走从：

```java
public int insert(String username, String password, String nickname, String email, String phone) {
    String sql = """
            INSERT INTO sys_user (username, password, nickname, email, phone)
            VALUES (?, ?, ?, ?, ?)
            """;
    return jdbcTemplate.update(sql, username, password, nickname, email, phone);
}
public List<Map<String, Object>> list() {
    String sql = """
            SELECT id, username, nickname, email, phone, status, created_at
            FROM sys_user WHERE is_deleted = 0 ORDER BY id
            """;
    return jdbcTemplate.queryForList(sql);
}
```

| DAO 方法 | SQL 类型 | 事务上下文 | 实际数据源 |
|---|---|---|---|
| `insert(...)` | INSERT | 无显式事务 | `master`（写库） |
| `list()` | SELECT | 无显式事务 | `slave`（读库，经 `ROUND_ROBIN` 选择） |
| `findById(id)` | SELECT | 无显式事务 | `slave` |

:::warning SELECT 并不总是走从库
决定因素是「是否在事务内」+ `transactionalReadQueryStrategy`，而不是 SQL 关键字。同一个 `findById` 在事务外走 `slave`，放进 `@Transactional` 方法里就走 `master`，见下一节。
:::

## 3. `createAndQuery()`：事务内读走主库

原代码在 `insert` 后立刻查「刚插入的数据」，并把字符串与 ID 全部写死。示例提取为常量（原代码把值直接写在调用实参里）：

```java
private static final String TEST_USERNAME = "tom1";
private static final String TEST_PASSWORD = "123456";
private static final String TEST_NICKNAME = "Tom1";
private static final String TEST_EMAIL = "tom1@example.com";
private static final String TEST_PHONE = "13900139001";
private static final long QUERY_USER_ID = 1L;
@Transactional
public Map<String, Object> createAndQuery() {
    this.insert(TEST_USERNAME, TEST_PASSWORD, TEST_NICKNAME, TEST_EMAIL, TEST_PHONE);
    return this.findById(QUERY_USER_ID); // 紧接着查询刚刚插入的数据
}
```

| 环节 | 行为 | 关键点 |
|---|---|---|
| `@Transactional` | 开启事务，绑定逻辑连接 | 用的是 `jakarta.transaction.Transactional`，不是 Spring 的注解 |
| `insert` | 路由到 `master` | 写库在同一事务里，尚未提交也能读到 |
| `findById` | 检测到事务上下文 → 按 `PRIMARY` 路由 | 不走 `slave`，避免主从延迟导致「刚写就读不到」 |
| 事务结束 | 提交 / 回滚 | 读库选择随事务边界变化 |

:::warning PRIMARY 是用读扩展性换一致性
事务内所有读都回主库，意味着长事务里的读查询无法被从库分担。不要因为「配置了读写分离」就给只读方法随意加 `@Transactional`——那会把读全部赶回主库。
:::

:::warning `findById(1L)` 并没有真正验证写后读
`insert` 没有返回主键，`QUERY_USER_ID` 又写死为 `1`，查到的很可能是库里原有的 1 号用户，而不是本次插入的 `tom1`。改成提取常量只是可读性改善；要真正验证，应让 `insert` 返回生成主键再按该主键查。原代码如此，测试只能证明「事务内读被路由到主库」，不能证明「读到了刚插入的行」。
:::

## 4. `SysUserDaoTest.test3` 的意图

`SysUserDaoTest` 三个测试分工明确，`test3` 的 Javadoc 直接标注了验证目标：

```java
/** test transactionalReadQueryStrategy */
@Test
public void test3() {
    Map<String, Object> andQuery = sysUserDao.createAndQuery();
    log.info("andQuery={}", andQuery);
}
```

| 测试 | 调用 | 观察点 |
|---|---|---|
| `test1()` | `insert("tom", ...)` | 主库写入；重复运行撞 `uk_username` 唯一键 |
| `test2()` | `list()` | 从库读取，看 `ROUND_ROBIN` 是否命中 `slave` |
| `test3()` | `createAndQuery()` | 事务内读是否按 `PRIMARY` 走主库 |

## 5. 事务内读写路由时序

```mermaid
sequenceDiagram
    participant T as SysUserDaoTest.test3
    participant D as SysUserDao
    participant SS as ShardingSphere rw_ds
    participant M as master 3309
    participant S as slave 3310
    T->>D: createAndQuery()
    D->>SS: 开启事务
    Note over SS: 事务内读按 PRIMARY 强制走主库
    D->>SS: INSERT INTO sys_user (...)
    SS->>M: 真实 INSERT（写库）
    D->>SS: SELECT ... WHERE id = ?
    SS->>SS: 事务内读 → 强制 PRIMARY
    SS->>M: 真实 SELECT（不查 slave）
    M-->>D: 返回本事务可见的行
    SS->>M: 提交事务
```

对照：若在事务外调用 `list()`，图中的 `SELECT` 会改为 `SS->>S: SELECT ...`，由 `round_robin` 从读库中挑一个。

## 6. 坑点

:::warning 只有一个 slave，`ROUND_ROBIN` 无法验证
`readDataSourceNames` 里只有 `slave` 一个节点，轮询结果必然是它。要验证负载均衡，至少增加第二个从库；否则 `sql-show` 打印的读库永远相同，无法区分「轮询生效」和「固定读一个库」。
:::

:::warning 重复运行触发唯一键冲突
`sys_user` 的 `uk_username` / `uk_email` / `uk_phone` 都是唯一键。`test1` 固定写 `tom`，`createAndQuery` 固定写 `tom1`，第二次运行就会报重复键。测试前应清理数据或使用唯一后缀，不能在断言依赖固定行的同时反复插入。
:::

:::warning 主从延迟不是配置出来就不存在
`PRIMARY` 只保证**事务内**读主库；事务外的普通查询仍可能读到从库的旧数据。对「写后立即展示」的接口，要么把读纳入同一事务，要么使用强制主库 Hint，见下节。
:::

## 7. 生产建议

| 方向 | 做法 | 目的 |
|---|---|---|
| 延迟阈值 | 监控主从延迟，超过阈值时把读切回主库 | 避免读到严重过期的数据 |
| 读库权重 | 按机器性能分配读请求比例，而非一律轮询 | 防止弱从库被打满 |
| 健康检查 | 摘除宕机或复制中断的从库，恢复后再加入 | 避免读请求打到不可用节点 |
| 强制主库 Hint | 用 `HintManager` 对特定查询指定走主库 | 细粒度解决写后读，不靠扩大事务范围 |
| 可观测性 | 开启 `sql-show: true`，对照逻辑 SQL 与真实数据源 | 验证路由是否符合预期 |

`HintManager` 属于强制路由能力，本 demo **未使用**，这里只作索引：它可以在单条查询级别覆盖默认的读写路由规则，适合「必须读到最新值但又不愿包事务」的场景；用法与分库分片强制路由一起在 [路由详解](../03-principles/02-routing.md) 说明。

## 8. 导航

- 配置全景与启动：[快速开始](01-quick-start.md)。
- `t_user` 单节点与 `t_dict` 广播表：[垂直分库与广播表](03-vertical-and-broadcast.md)。
- 强制路由机制：[路由详解](../03-principles/02-routing.md)。
- 一条 SQL 从解析到归并：[执行五步链路](../03-principles/01-execution-flow.md)。

# 批量操作

批量写入有三种常见做法，示例基于 `java-lab` 的 `UserMapper`。

| 方案 | SQL 条数 | 适合数据量 | 限制 |
|---|---|---|---|
| 循环单条 `insert` | N 条 | 几十条以内 | 网络往返多，慢 |
| `foreach` 拼接 `VALUES (...),(...)` | 1 条 | 几百到几千条 | SQL 长度 / 包大小限制 |
| `ExecutorType.BATCH` | N 条（批量发送） | 几千到几万条 | 需分批 flush，返回值不可靠 |

## 1. foreach 拼接

```java
int batchInsert(@Param("users") List<User> users);
```

```xml
<insert id="batchInsert" flushCache="true">
    INSERT INTO mb_user(user_name, pwd, state_cd, salary, created_at)
    VALUES
    <foreach collection="users" item="u" separator=",">
        (#{u.userName}, #{u.pwd}, #{u.stateCd}, #{u.salary}, CURRENT_TIMESTAMP)
    </foreach>
</insert>
```

:::warning
空集合会生成语法错误的 SQL，调用方必须先判空。单次 SQL 长度超过数据库限制会直接报错，做成分批（如每批 500 条）提交。
:::

## 2. ExecutorType.BATCH（推荐大批量）

模块的 `KnowledgeDemo.executors()` 直接使用批量会话：

```java
try (SqlSession session = factory.openSession(ExecutorType.BATCH)) {
    UserMapper mapper = session.getMapper(UserMapper.class);
    mapper.insert(newUser("demo-batch-1"));
    mapper.insert(newUser("demo-batch-2"));
    // 把 Executor 中积累的语句一次性刷新执行
    List<BatchResult> results = session.flushStatements();
    session.commit();
}
```

封装成服务时按批提交：

```java
@RequiredArgsConstructor
@Service
public class UserBatchService {

    private static final int BATCH_SIZE = 1000;

    private final SqlSessionFactory sqlSessionFactory;

    public void batchInsert(List<User> users) {
        try (SqlSession session = sqlSessionFactory.openSession(ExecutorType.BATCH, false)) {
            UserMapper mapper = session.getMapper(UserMapper.class);
            for (int i = 0; i < users.size(); i++) {
                mapper.insert(users.get(i));
                if ((i + 1) % BATCH_SIZE == 0) {
                    session.flushStatements();
                    session.commit();
                    session.clearCache();
                }
            }
            session.flushStatements();
            session.commit();
        }
    }
}
```

关键点：

1. `openSession(ExecutorType.BATCH, false)`：关闭自动提交，由代码控制事务边界。
2. `flushStatements()`：把缓存的 Statement 真正发送给数据库；不 flush 就看不到效果。注解方式可用 `@Flush` 暴露该方法。
3. 每批 `commit()` + `clearCache()`：控制事务大小，避免一级缓存无限增长。
4. BATCH 模式下 `update()` 返回的不是真实影响行数（`Statement.SUCCESS_NO_INFO`），**不要用返回值判断成功**。
5. 批量插入拿不到 PG identity 生成的主键，需要主键时改用 `<selectKey order="BEFORE">` 预分配序列值。

Spring Boot 中注入专用模板：

```java
@Bean
public SqlSessionTemplate batchSqlSessionTemplate(SqlSessionFactory factory) {
    return new SqlSessionTemplate(factory, ExecutorType.BATCH);
}
```

## 3. 三种执行器对比

| Executor | Statement 复用 | 批量能力 | 适用 |
|---|---|---|---|
| `SIMPLE`（模块默认） | 否 | 无 | 常规 CRUD |
| `REUSE` | 按 SQL 复用 | 无 | 高频相同 SQL |
| `BATCH` | 复用 + `addBatch()` | 有 | 批量写 |

## 4. 性能建议

- 大事务会拉长锁持有时间并增大回滚段，务必分批提交。
- 批量插入时把索引临时禁用、插入后重建，能显著提升速度（DDL 操作需评估业务窗口）。
- 大批量更新用「按主键 IN + CASE WHEN」或临时表 JOIN，比逐条 update 更快。
- 批量操作放在独立事务中，不要和用户请求的主事务混在一起。

# 事务管理

MyBatis 本身只提供基础事务抽象；生产项目的事务边界通常由 Spring 的 `DataSourceTransactionManager` 管理。

## 1. MyBatis 的两种事务管理器

| 类型 | 实现 | 行为 |
|---|---|---|
| `JDBC` | `JdbcTransaction` | 直接调用 `Connection.commit()` / `rollback()`，由 MyBatis 控制边界 |
| `MANAGED` | `ManagedTransaction` | 交给容器管理，`commit()` / `rollback()` 是空操作，默认关闭连接 |

```xml
<transactionManager type="JDBC"/>
```

原生使用示例：

```java
try (SqlSession session = factory.openSession(false)) {
    try {
        session.getMapper(UserMapper.class).insert(user);
        session.commit();
    } catch (RuntimeException ex) {
        session.rollback();
        throw ex;
    }
}
```

模块的 `mybatis-config.xml` 配置了 `pg`（`JDBC` 事务）和 `pg-managed`（`MANAGED` 事务）两套 environment 用于对照，默认用 `pg`。`KnowledgeDemo.crudAndKeys()` 在插入、更新后显式 `session.commit()`。

`openSession()` 默认 `autoCommit=false`（不自动提交），必须显式 `commit()`；`openSession(true)` 才是自动提交。

## 2. Spring 集成后的事务

Spring 通过 `SqlSessionTemplate` 接管会话生命周期，事务由 `@Transactional` 驱动：

```mermaid
sequenceDiagram
    participant App as Service 方法
    participant Spring as TransactionManager
    participant Utils as SqlSessionUtils
    participant Session as SqlSession
    participant DB as 数据库

    App->>Spring: @Transactional 开启事务
    Spring->>Utils: 绑定 SqlSessionHolder 到当前线程
    App->>Utils: Mapper 调用
    Utils->>Session: 复用同一 SqlSession
    Session->>DB: 执行 SQL(暂未提交)
    alt 方法正常返回
        Spring->>DB: commit
    else 抛出 RuntimeException
        Spring->>DB: rollback
    end
    Spring->>Utils: 解绑并关闭 SqlSession
```

关键点：

- 只有当前线程存在事务时，`SqlSessionUtils` 才复用同一个 `SqlSession`，保证多次 Mapper 调用处于同一事务。
- 事务提交后，二级缓存才真正写入，回滚则丢弃暂存数据。
- 事务隔离级别、传播行为由 Spring 配置，MyBatis 不参与决策。

## 3. 常用写法

```java
@RequiredArgsConstructor
@Service
public class UserService {

    private final UserMapper userMapper;

    @Transactional(rollbackFor = Exception.class)
    public void createUser(User user) {
        userMapper.insert(user);
        userMapper.updateSecret(user.getId(), user.getSecret());
    }
}
```

`rollbackFor = Exception.class`：默认只对 `RuntimeException` 和 `Error` 回滚，受检异常需要显式声明。

## 4. 事务失效的常见原因

| 场景 | 原因 |
|---|---|
| 同类内部方法自调用 | 绕过代理，`@Transactional` 不生效 |
| 方法非 `public` | Spring AOP 默认只代理 public 方法 |
| 异常被 `catch` 后吞掉 | 没有异常传播出去，事务正常提交 |
| 抛受检异常但没配 `rollbackFor` | 默认不回滚 |
| `DataSourceTransactionManager` 未配置 | 事务注解没有对应管理器 |
| 多数据源未指定事务管理器 | 用错了事务管理器，连接不在同一事务 |
| 只读事务中做写操作 | 可能被数据库拒绝或提示只读 |

## 5. 大事务的风险

- 锁持有时间长，并发下降甚至死锁。
- 回滚段/undo log 膨胀。
- 二级缓存与数据库不一致窗口变长。

建议：事务内只做数据库操作，远程调用、文件 IO、复杂计算移到事务外；批量写按 [批量操作](03-batch.md) 分批提交。

## 6. 与连接/会话的关系

```text
一次事务 = 一个 Connection = 一个 SqlSession(绑定在线程上) = 多个 Mapper 调用
```

理解了这条链路，就能解释为什么「无事务时一级缓存不生效」「二级缓存提交后才可见」这些现象。

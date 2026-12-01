# SqlSessionUtils

`SqlSessionUtils` 决定每次 Mapper 调用使用哪个 `SqlSession`：优先复用当前事务绑定的会话，否则新建。

## 1. 核心逻辑（简化）

```java
public static SqlSession getSqlSession(SqlSessionFactory sessionFactory,
                                       ExecutorType executorType,
                                       PersistenceExceptionTranslator exceptionTranslator) {
    // 从 Spring 事务同步管理器中取当前线程绑定的会话
    SqlSessionHolder holder = (SqlSessionHolder) TransactionSynchronizationManager
            .getResource(sessionFactory);

    if (holder != null && holder.isSynchronizedWithTransaction()) {
        holder.requested();
        return holder.getSqlSession();
    }

    // 没有事务会话，新建一个
    SqlSession session = sessionFactory.openSession(executorType);

    if (TransactionSynchronizationManager.isSynchronizationActive()) {
        SqlSessionHolder newHolder = new SqlSessionHolder(session, executorType, exceptionTranslator);
        TransactionSynchronizationManager.bindResource(sessionFactory, newHolder);
        newHolder.setSynchronizedWithTransaction(true);
        newHolder.requested();
    }
    return session;
}
```

## 2. 两种路径

```mermaid
flowchart TD
    A["getSqlSession()"] --> B{"getResource(factory)<br/>存在 SqlSessionHolder?"}
    B -->|是| C["复用会话<br/>一级缓存生效"]
    B -->|否| D["openSession() 新建"]
    D --> E{"事务同步激活?"}
    E -->|是| F["绑定 SqlSessionHolder<br/>加入事务同步"]
    E -->|否| G["用完即关闭<br/>一级缓存不生效"]
```

- 有事务：`SqlSessionTemplate` 每次调用都走同一个 `SqlSessionHolder`，`@Transactional` 内多次查询可命中一级缓存。
- 无事务：每次调用新建会话并在调用后关闭，一级缓存永远不命中。
- `closeSqlSession()` 在会话未绑定事务时直接关闭；绑定事务时只释放引用，由事务同步回调真正关闭。

## 3. 与 SpringManagedTransaction 的关系

MyBatis-Spring 提供 `SpringManagedTransactionFactory`，创建的 `SpringManagedTransaction` 不自己 `commit/rollback`，而是通过 `DataSourceUtils` 从 Spring 事务同步中取连接，提交边界完全交给 `DataSourceTransactionManager`。

## 4. 对业务的影响

1. 想让一级缓存生效 → 用 `@Transactional` 把多次查询圈进同一事务。
2. 想关闭一级缓存复用 → 设置 `localCacheScope=STATEMENT`。
3. 二级缓存在 `SqlSession.commit/close` 时写入，事务回滚时暂存区被丢弃。

上层说明见 [SpringBoot 集成](../../04-integration/02-spring-boot-integration.md) 与 [事务](../../03-advanced/05-transaction.md)。

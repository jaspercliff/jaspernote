# 缓存机制

MyBatis 提供两级缓存：一级缓存（SqlSession 级）和二级缓存（Mapper namespace 级）。查询时先查二级，再查一级，最后查数据库。示例来自 `java-lab` 的 `CacheTest` 与 `mapper/CacheMapper.xml`。

```mermaid
flowchart TD
    A["query 请求"] --> B{"二级缓存开启且命中?"}
    B -->|是| Z["直接返回<br/>不进入 Executor"]
    B -->|否| C{"一级缓存命中?"}
    C -->|是| Y["返回 localCache 中的对象"]
    C -->|否| D["执行 JDBC 查询"]
    D --> E["写入 localCache<br/>(一级)"]
    E --> F["SqlSession commit/close 时<br/>写入二级缓存"]
```

## 1. 一级缓存（本地缓存）

### 1.1 特征

- 默认开启，无需配置。
- 作用域是 `SqlSession`，底层是 `BaseExecutor.localCache`（`PerpetualCache`，本质 `HashMap`）。
- 同一个会话内，相同 SQL + 相同参数的查询直接返回缓存对象。
- 不同会话之间不共享。

模块的 `KnowledgeDemo.caches()` 用 `StatementStagePlugin.prepareCount()` 统计 prepare 次数来验证：同一个会话连续调用两次 `userMapper.selectById(1L)`，只 prepare 一次。

### 1.2 命中条件

| 条件 | 说明 |
|---|---|
| 同一个 `SqlSession` | 会话不同，缓存不共享 |
| 相同 statement + 相同参数 + 相同 RowBounds | 由 `CacheKey` 判定 |
| 期间未执行增/删/改 | 任何更新操作都会清空 `localCache`（即使改的是别的表） |
| 未调用 `clearCache()` | 手动清空 |
| `localCacheScope = SESSION` | 模块保持默认；改为 `STATEMENT` 后只在单条语句内复用 |

### 1.3 缓存 Key

`BaseExecutor.createCacheKey()` 由以下部分构成：

```text
statementId + rowBounds.offset + rowBounds.limit + 原始 SQL + 参数值 + environment id
```

因此参数对象即使内容相同但类型不同，也可能无法命中。

### 1.4 失效场景

1. 换成另一个 `SqlSession`。
2. 执行 `INSERT` / `UPDATE` / `DELETE`（含其他 Mapper 的写操作）。
3. 查询标签配置 `flushCache="true"`。
4. 手动调用 `sqlSession.clearCache()`。
5. 提交或关闭会话（`SqlSession` 生命周期结束）。

:::note `useCache=false` 的作用范围
`useCache` 只控制**二级缓存**（由 `CachingExecutor` 判断），不会影响一级缓存。这是很多资料写错的地方。
:::

### 1.5 Spring Boot 下的一级缓存

`SqlSessionUtils.getSqlSession()` 先查当前线程事务中是否有 `SqlSessionHolder`：

- 有事务（`@Transactional`）：复用同一个 `SqlSession` → 一级缓存生效。
- 无事务：每次 Mapper 调用新建并关闭 `SqlSession` → 一级缓存不生效。

源码见 [SqlSessionUtils](../05-source/mybatis-spring/SqlSessionUtils.md)。

## 2. 二级缓存（全局缓存）

### 2.1 特征

- 默认关闭，需显式开启。
- 作用域是 **Mapper namespace**，同一 namespace 下的查询共享。
- 多个 `SqlSession` 之间可共享，跨请求有效。
- 默认实现 `PerpetualCache`，可替换成 EhCache、Redis 等。

### 2.2 模块的开启方式

`CacheMapper.xml`：

```xml
<mapper namespace="com.jasper.mb.mapper.CacheMapper">

    <cache type="com.jasper.mb.cache.LruTimedCache"
           eviction="LRU"
           flushInterval="60000"
           size="256"
           readOnly="false"
           blocking="false">
        <property name="maxSize" value="128"/>
        <property name="ttlMs" value="60000"/>
    </cache>

    <select id="selectUserWithRoles" resultMap="userWithRolesResult"
            useCache="true" flushCache="false">
        SELECT ... FROM mb_user u LEFT JOIN mb_user_role ur ...
    </select>

</mapper>
```

`<cache>` 属性：

| 属性 | 取值 | 说明 |
|---|---|---|
| `eviction` | `LRU`（默认）/ `FIFO` / `SOFT` / `WEAK` | 逐出策略装饰器 |
| `flushInterval` | 毫秒 | 定期清空，模块设 60 秒 |
| `size` | 正整数 | 引用数量上限 |
| `readOnly` | `true` / `false` | `true` 返回引用（快，禁止修改）；`false` 返回序列化副本（要求 `Serializable`） |
| `blocking` | `true` / `false` | 同一 key 只放一个线程查库，防缓存击穿 |
| `type` | `Cache` 实现类 | 模块用自定义 `LruTimedCache`，需有 `String id` 构造器 |

注解方式等价写法见 `AnnotationMapper` 上的 `@CacheNamespace`。

### 2.3 生效条件（必须全部满足）

1. 全局 `cacheEnabled=true`（模块配置已开启）。
2. Mapper 配置了 `<cache/>` 或 `@CacheNamespace`。
3. 查询语句未设置 `useCache="false"`。
4. 执行了 `sqlSession.commit()` 或 `close()`——**结果是在会话提交/关闭时才写入二级缓存**。
5. `CacheKey` 一致：相同 statement、参数、RowBounds、SQL。
6. 期间没有本 namespace 的更新操作（会清空该 namespace 缓存）。
7. 返回对象可序列化（`readOnly=false` 时）。

### 2.4 事务缓存

`TransactionalCacheManager` 为每个会话维护暂存区 `TransactionalCache`：查询结果先放暂存区，提交时才真正写入共享缓存；回滚则丢弃。这样避免读到未提交的脏数据。

核心类：

| 类 | 作用 |
|---|---|
| `Cache` | 缓存顶层接口 |
| `PerpetualCache` | 默认实现，基于 `HashMap` |
| `LruCache` / `FifoCache` | 逐出策略装饰器 |
| `LoggingCache` | 记录命中率日志 |
| `TransactionalCache` | 会话内暂存，提交时落地 |
| `TransactionalCacheManager` | 管理暂存区 |
| `CachingExecutor` | 包装 Executor，实现二级缓存逻辑 |

模块的 `CacheBuilder` 装配顺序：`LoggingCache → SynchronizedCache → SerializedCache → ScheduledCache → LruCache → 自定义 Cache → BlockingCache`。

### 2.5 跨 namespace 脏读（模块的实测案例）

二级缓存**不监听数据库变化**，只按 namespace 清空：

```java
// ① 预热 CacheMapper 的二级缓存（用户 + 角色 JOIN 结果）
try (SqlSession warm = factory.openSession()) {
    warm.getMapper(CacheMapper.class).selectUserWithRoles(1L);
    warm.commit();
}

// ② 另一个 namespace 改了角色表
try (SqlSession other = factory.openSession()) {
    other.getMapper(AnnotationCrudMapper.class).updateRoleName(1L, "演示用改名");
    other.commit();
}

// ③ 再查 CacheMapper：仍命中旧缓存，读到旧角色名
try (SqlSession stale = factory.openSession()) {
    UserWithRolesDTO dto = stale.getMapper(CacheMapper.class).selectUserWithRoles(1L);
}
```

而 `CacheMapper.updateRoleNameInCacheNamespace()` 在同一个 namespace 内执行写操作，会清空本 namespace 缓存。这就是生产里最常见的二级缓存事故：**多表 JOIN 的结果被别的 Mapper 改了关联表，缓存感知不到**。

生产建议：数据变更频繁、多表关联、多服务共享同一张表的场景**不要开启二级缓存**；需要缓存时用 Redis 等外部缓存并自行设计失效策略。

## 3. 两级缓存对比

| 维度 | 一级缓存 | 二级缓存 |
|---|---|---|
| 作用域 | `SqlSession` | Mapper namespace |
| 默认状态 | 开启 | 关闭 |
| 共享范围 | 单会话 | 跨会话、跨线程 |
| 存储 | `BaseExecutor.localCache` | `Cache` 实现（可插拔） |
| 写入时机 | 查询后立即写入 | 会话提交/关闭时写入 |
| 清空时机 | 任意更新操作 / `clearCache()` | 本 namespace 更新操作 |
| 对象要求 | 无 | 需可序列化 |
| Spring Boot 表现 | 无事务时不生效 | 正常生效（但风险高） |

## 4. 观察与测试

模块用 `StatementStagePlugin` 统计 prepare 次数、`SqlCostPlugin` 打印 SQL 与耗时，日志配置在 `logback.xml`：

```xml
<logger name="org.apache.ibatis.cache" level="DEBUG"/>
<logger name="java.sql" level="DEBUG"/>
<logger name="com.jasper.mb.mapper" level="DEBUG"/>
```

断言见 `src/test/java/com/jasper/mb/CacheTest.java`。

## 5. 自定义 Redis 二级缓存

实现 `org.apache.ibatis.cache.Cache` 接口，在 Mapper 上用 `<cache type="..."/>` 指定。要点：

- `getId()` 必须返回 namespace，作为 Redis key 前缀。
- 处理序列化与过期时间，避免缓存无限增长。
- `clear()` 在更新时被调用，按 namespace 前缀删除。

实际项目更常见做法：不用 MyBatis 二级缓存，改在 Service 层用 Spring Cache + Redis，失效边界更清晰、可控。

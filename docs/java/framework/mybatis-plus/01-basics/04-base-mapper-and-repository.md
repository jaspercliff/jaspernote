# BaseMapper 与 Repository

> 示例取自 java-lab `dataAccess/mybatis-plus-demo`（`com.jasper.mp.*`）。源码：`mapper/MpUserMapper.java`、`demo/BaseMapperCrudDemo.java`、`demo/RepositoryCrudDemo.java`、`repository/IBaseRepository.java`、`repository/IMpUserRepository.java`、`repository/impl/MpUserRepository.java`、`service/IMpUserService.java`。分层职责见 [Service 与 Repository 分层](../05-layering-and-source/01-service-and-repository.md)。

MP 提供两级通用数据访问抽象：`BaseMapper` 是 SQL 映射层接口，`IRepository` / `CrudRepository` 是数据访问层抽象。本模块的分层是 `Controller → Service → Repository → Mapper`，**不使用 MP 原生 `IService`**。

## 1. 三层关系

```mermaid
flowchart TB
    C["Controller"] --> S["业务 Service<br/>IMpUserService"]
    S --> R["Repository<br/>IRepository / CrudRepository"]
    R --> M["Mapper<br/>BaseMapper / MpUserMapper"]
    M --> DB[("PostgreSQL")]
    S -. "事务边界" .-> R
```

`BaseMapper` 的方法由 `SqlInjector` 在启动时注入 `MappedStatement`；`CrudRepository` 再把这些方法包装成 `save` / `remove` / `update` / `get` / `list` / `page` 语义。

## 2. BaseMapper 方法家族（3.5.17）

| 家族 | 方法 | 说明 |
|---|---|---|
| 新增 | `insert(T)` | 返回影响行数，自增主键回填到实体 |
| 新增（批量） | `insert(Collection<T>)`、`insert(Collection<T>, int batchSize)` | 返回 `List<BatchResult>`，底层 JDBC Batch |
| 新增或更新 | `insertOrUpdate(T)`、`insertOrUpdate(Collection<T>, int)` | 有 id 走更新、无 id 走插入 |
| 删除 | `deleteById`、`deleteByMap`、`deleteByIds`、`delete(Wrapper)` | 逻辑删除时实际执行 `UPDATE ... SET is_deleted=1` |
| 更新 | `updateById`、`update(T, Wrapper)`、`update(Wrapper)`、`updateById(Collection<T>, int)` | 单参 `update(Wrapper)` 靠 `set()` 指定列 |
| 单值查询 | `selectById`、`selectByIds`、`selectByMap`、`selectOne(w, boolean)`、`selectCount`、`exists` | `selectOne` 第二参 `false` 表示多条不抛异常 |
| 结果集查询 | `selectList`、`selectMaps`、`selectObjs`、`selectPage`、`selectMapsPage` | 分别返回实体 / Map / 首列 / 分页对象 |
| 流式 | `selectWithCursor(Wrapper) → Cursor<T>` | 必须在 SqlSession 生命周期内遍历 |
| 回调 | `selectList(w, ResultHandler)` 等重载 | 边查边消费，不把全量结果装进 `List` |

`BaseMapperCrudDemo` 的真实调用（示例常量按本笔记规范提取）：

```java
private static final String PREFIX = "demo_crud_";

MpUser a = DemoEntity.user(PREFIX + "a", 21);
log.info("insert 影响行数={}, 回填 id={}", userMapper.insert(a), a.getId());
List<BatchResult> results = userMapper.insert(List.of(b, c), 2); // batchSize = 2
log.info("selectByIds 条数={}", userMapper.selectByIds(List.of(a.getId(), b.getId())).size());
log.info("selectOne(不抛异常重载) = {}",
        userMapper.selectOne(Wrappers.lambdaQuery(MpUser.class)
                .eq(MpUser::getUsername, PREFIX + "a"), false).getUsername());
userMapper.selectList(prefixWrapper, ctx -> handled.add(ctx.getResultObject().getUsername()));
```

:::warning Cursor 的生命周期
`selectWithCursor` 返回的 `Cursor<T>` 依赖打开的 `SqlSession`。无事务时每次 Mapper 调用都会开关会话，游标遍历会失败；模块用 `TransactionTemplate.executeWithoutResult(...)` 包住整个遍历过程，并在 `try-with-resources` 中关闭游标。
:::

## 3. IRepository / CrudRepository 方法表

`IRepository` 在 `com.baomidou.mybatisplus.extension.repository`，实现类 `CrudRepository` 在 `com.baomidou.mybatisplus.spring.repository`；模块中 `MpUserRepository extends CrudRepository<MpUserMapper, MpUser>`。

| 家族 | 方法（3.5.17） |
|---|---|
| 新增 | `save`、`saveBatch(Collection, int)`、`saveOrUpdate`、`saveOrUpdateBatch(Collection, int)` |
| 更新 | `updateById`、`update(Wrapper)`、`update(T, Wrapper)`、`updateBatchById(Collection, int)` |
| 删除 | `removeById`、`removeByMap`、`removeByIds`、`remove(Wrapper)` |
| 查询 | `getById`、`getOptById`、`listByIds`、`listByMap`、`getOne(w, boolean)`、`getOneOpt(w, boolean)`、`list`、`count`、`exists` |
| 结构 | `listMaps`、`listObjs`、`getMap`、`getObj` |
| 分页 | `page(Page, w)`、`pageMaps(Page, w)` |
| 链式 | `query` / `lambdaQuery` / `update` / `lambdaUpdate`（另有 `ktQuery` / `ktUpdate`） |
| 元信息 | `getBaseMapper()`、`getEntityClass()` |

`RepositoryCrudDemo` 覆盖了 `save` / `saveBatch` / `saveOrUpdate` / `updateBatchById` / `getOptById` / `listByMap` / `pageMaps` / `removeByMap` 等全部家族；`MpUserRepository` 只放扩展的单条数据操作：

```java
@Repository
public class MpUserRepository extends CrudRepository<MpUserMapper, MpUser>
        implements IMpUserRepository {

    @Override
    public List<MpUser> findByAgeRange(int min, int max) {
        return lambdaQuery().between(MpUser::getAge, min, max)
                .orderByAsc(MpUser::getAge).list();
    }

    @Override
    public void decreaseBalance(Long userId, BigDecimal amount) {
        // setDecrBy 生成 balance = balance - ?，避免并发读改写丢失
        lambdaUpdate().eq(MpUser::getId, userId)
                .setDecrBy(MpUser::getBalance, amount).update();
    }
}
```

## 4. `IBaseRepository` 补齐单参重载

3.5.17 的 `IRepository` 只保留带 `batchSize` 的批量方法，四个单参便捷重载仍留在 `IService` 兼容层。模块按官方「自定义 `IBaseXxx` 继承官方基类」的思路补齐：

```java
public interface IBaseRepository<T> extends IRepository<T> {

    @Transactional(rollbackFor = Exception.class)
    default boolean saveBatch(Collection<T> entityList) {
        return saveBatch(entityList, DEFAULT_BATCH_SIZE);
    }

    @Transactional(rollbackFor = Exception.class)
    default boolean saveOrUpdateBatch(Collection<T> entityList) {
        return saveOrUpdateBatch(entityList, DEFAULT_BATCH_SIZE);
    }

    @Transactional(rollbackFor = Exception.class)
    default boolean updateBatchById(Collection<T> entityList) {
        return updateBatchById(entityList, DEFAULT_BATCH_SIZE);
    }
}
```

:::tip `@Transactional` 的边界
方法上的 `@Transactional(rollbackFor = Exception.class)` 只保证「一次批量数据操作自身」的原子性，不是业务事务。业务用例的边界由 Service 声明——`MpUserServiceImpl` 类级 `@Transactional(readOnly = true)`，写方法单独声明可回滚事务。`MpUserRepository` 中没有 `@Transactional`。
:::

## 5. `IService` 兼容层的历史

| 版本 | 通用 CRUD 抽象 | 说明 |
|---|---|---|
| ≤ 3.5.8 | `IService` + `ServiceImpl` | 通用 CRUD 挂在 Service 语义上，导致 Service 与 Repository 职责混淆 |
| 3.5.9+ | `IRepository` / `CrudRepository` | 抽象迁到数据访问层，官方建议直接使用新接口 |
| 3.5.17 | `IRepository` 仅保留带 `batchSize` 的批量方法 | 单参重载仍在 `IService` 兼容层，故有第 4 节的补齐 |

:::warning 两个「Service」不要混为一谈
`com.baomidou.mybatisplus.extension.service.IService` 是 MP 的通用数据访问抽象，本模块不使用；`com.jasper.mp.service.IMpUserService` 是自建业务接口，负责校验、规则、事务与多步编排，两者没有继承关系。
:::

## 6. 批量方案对比

| 方案 | 实现 | 优点 | 限制 |
|---|---|---|---|
| JDBC Batch | `insert(Collection, batchSize)` / `saveBatch` | 标准、可分批处理 | 默认多次单行 INSERT，需驱动重写才合并 |
| PG `reWriteBatchedInserts` | JDBC URL 参数 | 驱动把 Batch 合并为多 VALUES | PostgreSQL 专有，需驱动支持 |
| foreach 多 VALUES | `InsertBatchSomeColumn`（自定义 SqlInjector 注入） | 一条 SQL 完成批量 | 受 SQL 长度与参数数量上限约束，需分批 |
| PG `COPY` | 数据库原生导入 | 超大数据集最快 | 不走 MP SQL 链，需单独代码 |

`MpUserMapper.insertBatchSomeColumn(@Param("list") List<MpUser> list)` 就是注入的真批量方法；注入原理见 [SQL 注入器](../02-core/04-sql-injector.md)。

## 7. 选型建议

单表通用 CRUD 用 `BaseMapper`；业务代码通过 `IRepository` / `CrudRepository` 访问，不直接注入 Mapper；超大批量再单独引入 foreach 或 COPY。分页与主键相关细节见 [分页](../03-advanced/04-pagination.md) 与 [主键策略](../03-advanced/01-id-strategy.md)。

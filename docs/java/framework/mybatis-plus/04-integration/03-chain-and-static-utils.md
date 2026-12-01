# 链式调用与静态工具

> 源码：`demo/ChainAndDbDemo.java`、`repository/impl/MpUserRepository.java`、`config/MybatisPlusPropertiesConfig.java`、`entity/MpDict.java`、`application.yml`。Wrapper 的条件方法见 [条件构造器](../02-core/02-wrapper.md)。

## 1. 四种入口

```mermaid
flowchart TB
    A["业务代码"] --> B["Repository.lambdaQuery() / lambdaUpdate()"]
    A --> C["ChainWrappers.lambdaXxxChain(mapper)"]
    A --> D["Db 静态 CRUD（内部取 mapper）"]
    A --> E["SqlRunner.db() / Model.sql()"]
    B --> F["Wrapper 条件"]
    C --> F
    D --> F
    E --> G["手写 SQL"]
    F --> H["MappedStatement → 插件链"]
    G --> H
```

| 入口 | 依赖注入 | 底层 | 典型场景 |
|---|---|---|---|
| `Repository.lambdaQuery/Update` | `IMpUserRepository` | `CrudRepository` + Wrapper | 业务层常规查询 |
| `ChainWrappers` | `MpUserMapper` | 链式 Wrapper + mapper | 不想定义 Repository 方法 |
| `Db` | 无（静态方法） | 容器缓存的 TableInfo / mapper | 工具代码、跨实体通用逻辑 |
| `SqlRunner` / `Model.sql()` | 无 | 直接执行 SQL 文本 | 统计、DDL 辅助、特殊 SQL |

## 2. Repository 链式调用

`MpUserRepository.java` 原文节选：

```java
@Override
public List<MpUser> findByAgeRange(int min, int max) {
    return lambdaQuery().between(MpUser::getAge, min, max)
            .orderByAsc(MpUser::getAge).list();
}

@Override
public void decreaseBalance(Long userId, BigDecimal amount) {
    lambdaUpdate().eq(MpUser::getId, userId)
            .setDecrBy(MpUser::getBalance, amount).update();
}
```

`ChainAndDbDemo.java` 原文节选：

```java
List<MpUser> list = userRepository.lambdaQuery()
        .likeRight(MpUser::getUsername, "demo_chain_")
        .orderByAsc(MpUser::getAge).list();
userRepository.query().like("username", "demo_chain").count();
userRepository.lambdaUpdate().eq(MpUser::getId, a.getId())
        .set(MpUser::getNickname, "链式更新").update();
```

| 方法 | 作用 |
|---|---|
| `lambdaQuery().xxx().list()/one()/count()/exists()` | 终结方法执行查询，链式中间只攒条件 |
| `lambdaUpdate().eq(...).set(...).update()` | 生成 `UPDATE ... SET ... WHERE ...` |
| `setIncrBy` / `setDecrBy` | `SET col = col ± ?`，数据库端原子增减，见 [条件构造器](../02-core/02-wrapper.md) |

## 3. ChainWrappers 静态构造

不定义 Repository 扩展方法时，直接用 `ChainWrappers` 包一层 mapper，`ChainAndDbDemo.java` 原文：

```java
ChainWrappers.lambdaQueryChain(userMapper)
        .likeRight(MpUser::getUsername, "demo_chain_").list();

ChainWrappers.lambdaUpdateChain(userMapper)
        .eq(MpUser::getId, b.getId()).set(MpUser::getAge, 38).update();
```

`queryChain(mapper)` / `updateChain(mapper)` 是字符串列版本。它们与 `Repository.lambdaQuery()` 生成的 Wrapper 完全一致，区别只是 SQL 执行入口换成了传入的 mapper。

## 4. Db 静态工具

`Db` 从 Spring 容器拿到实体对应的 mapper，免去注入，`ChainAndDbDemo.java` 原文节选：

```java
Db.save(dbEntity);
Db.getById(dbEntity.getId(), MpUser.class);
Db.lambdaQuery(MpUser.class).likeRight(MpUser::getUsername, "demo_chain_").list();
Db.count(MpUser.class);
IPage<MpUser> dbPage = Db.page(Page.of(1, 2),
        Wrappers.lambdaQuery(MpUser.class).likeRight(MpUser::getUsername, "demo_chain_"));
Db.removeById(dbEntity.getId(), MpUser.class);
```

| 方法 | 说明 |
|---|---|
| `save` / `getById` / `removeById` | 单条 CRUD，第二个参数总是实体 class |
| `lambdaQuery(Class)` / `count(Class)` | 条件查询与计数 |
| `page(Page, Wrapper)` | 第一个参数 `IPage`，同样被分页插件拦截 |

:::warning 静态工具的代价
`Db` 通过静态持有上下文拿 mapper，方便但隐藏依赖：单元测试不易 mock，且无法自然套用业务事务。业务代码优先用 Repository 注入，工具/通用逻辑再用 `Db`。
:::

## 5. SqlRunner 与 enable-sql-runner

`SqlRunner.db()` 完全手写 SQL，参数用 `{0}` / `{1}` 占位（内部仍是预编译绑定），`ChainAndDbDemo.java` 原文节选：

```java
List<Map<String, Object>> rows = SqlRunner.db().selectList(
        "select id, username from mp_user where username like {0} order by id", "demo_chain_%");
SqlRunner.db().selectCount("select count(*) from mp_user where username like {0}", "demo_chain_%");
```

`application.yml` 必须打开开关（默认 `false`）：

```yaml
mybatis-plus:
  global-config:
    enable-sql-runner: true
```

`MybatisPlusPropertiesConfig.java` 也提供等价的编程式设置：`globalConfig.setEnableSqlRunner(true)`。`SqlRunner` 返回 `Map<String, Object>`，不做实体映射，也不自动追加逻辑删除条件。

## 6. Model.sql() 交叉引用

ActiveRecord 实体可直接 `new MpDict().sql().selectCount("select count(*) from mp_dict")`，底层同样是 `SqlRunner`，因此也必须 `enable-sql-runner: true`。完整用法见 [ActiveRecord 事务与缓存](04-active-record-transaction-and-cache.md)。

## 7. 与 Repository 方式对比

| 维度 | Repository 链式 | ChainWrappers / Db / SqlRunner |
|---|---|---|
| 可测试性 | 构造器注入，易 mock | 静态方法或需传 mapper，不易 mock |
| 类型安全 | `MpUser::getAge` 编译期检查 | `queryChain` 字符串列名拼错只在运行期暴露 |
| SQL 能力 | Wrapper 覆盖单表 | `SqlRunner` 可任意 SQL，含多表/聚合 |
| 事务 | 由调用方 Service 声明 | 同样由调用方 Service 声明 |
| 推荐场景 | 业务主体 | 一次性统计、工具、Demo |

## 8. 事务边界

这四种入口都**不自带业务事务**。`MpUserRepository.java` 的类注释明确写着「这里不出现 `@Transactional`：事务边界属于业务用例，由 Service 层声明」；每个 Repository 方法只做一次原子操作，由 Service 自由编排。

```java
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class MpUserServiceImpl implements IMpUserService {
    @Override
    @Transactional(rollbackFor = Exception.class)
    public void transferBalance(Long fromId, Long toId, BigDecimal amount) { /* 两次原子更新 */ }
}
```

:::warning 不要在这层写 @Transactional
链式调用、`Db`、`SqlRunner` 都是数据访问手段，不是业务用例。把 `@Transactional` 标在 Chain/Db 工具类或 Demo 上会误导事务边界；应由 `MpUserServiceImpl` 这类业务 Service 在方法上声明，见 [ActiveRecord 事务与缓存](04-active-record-transaction-and-cache.md) 与 [分层](../05-layering-and-source/01-service-and-repository.md)。
:::

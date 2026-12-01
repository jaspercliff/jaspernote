# ActiveRecord 事务与缓存

> 源码：`entity/MpDict.java`、`demo/ActiveRecordAndTransactionDemo.java`、`service/impl/MpUserServiceImpl.java`、`repository/IBaseRepository.java`、`mapper/MpUserMapper.xml`、`application.yml`。原生 MyBatis 缓存见 [缓存机制](../../mybatis/02-core/03-cache.md)。

## 1. ActiveRecord 模型

`MpDict.java` 原文：

```java
@Data
@EqualsAndHashCode(callSuper = false)
@TableName("mp_dict")
@KeySequence(value = "mp_dict_id_seq", dbType = DbType.POSTGRE_SQL)
public class MpDict extends Model<MpDict> {

    @TableId(value = "id", type = IdType.INPUT)
    private Long id;

    private String code;
    private String label;
    private Integer sortNo;
}
```

`@KeySequence` 配合容器中的 `IKeyGenerator`（`MybatisPlusConfig` 注册的 `PostgreKeyGenerator`）在 INSERT 前执行 `SELECT nextval('mp_dict_id_seq')`。主键 `IdType.INPUT` 表示不由 MP 生成，交给序列。继承 `Model<T>` 后实体自带 `insert()` / `selectById()` 等方法，无需注入 Mapper，底层仍走同一个 `SqlSession`。

## 2. 真实用法

`ActiveRecordAndTransactionDemo.java` 原文节选：

```java
MpDict dict = new MpDict();
dict.setCode("demo_ar_1");
dict.setLabel("AR 演示");
dict.setSortNo(1);
dict.insert();                                  // 序列主键回填到 dict.getId()
MpDict found = new MpDict().selectById(dict.getId());
found.setLabel("AR 已更新");
found.updateById();
new MpDict().selectAll();
new MpDict().selectCount(Wrappers.emptyWrapper());
new MpDict().sql().selectCount("select count(*) from mp_dict");
found.deleteById();
```

| 方法 | 说明 |
|---|---|
| `insert()` / `updateById()` / `deleteById()` | 以当前对象主键为条件，返回影响行数 |
| `selectById(id)` / `selectAll()` / `selectCount(wrapper)` | 静态调用语义，需 `new Xxx()` 起头 |
| `sql()` | 返回 `SqlRunner`，依赖 `enable-sql-runner: true`，见 [链式调用](03-chain-and-static-utils.md) |

## 3. 适用边界

| 场景 | 是否适合 ActiveRecord |
|---|---|
| 数据字典、配置表等单表简单 CRUD | 适合，代码最短 |
| 多表关联、自定义 XML SQL | 不适合，仍走 Mapper / Repository |
| 需要 Service 编排、事务边界、校验 | 不适合，业务规则应放 Service |
| 领域模型希望与持久层解耦 | 不适合，`Model<T>` 把 DAO 能力混进实体 |

本模块只在 `MpDict` 上演示；业务主体 `MpUser` 走 `Controller → Service → Repository → Mapper` 分层。

## 4. 事务边界声明

`MpUserServiceImpl` 原文节选，类级只读事务 + 写方法单独声明可回滚事务：

```java
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class MpUserServiceImpl implements IMpUserService {

    private final IMpUserRepository userRepository;

    @Override
    @Transactional(rollbackFor = Exception.class)
    public MpUser register(String username, int age) { /* ... */ }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void insertThenRollback(String username) {
        userRepository.save(newUser(username, ROLLBACK_DEMO_AGE));
        throw new IllegalStateException(ROLLBACK_DEMO_MESSAGE);
    }
}
```

| 注解位置 | 效果 |
|---|---|
| 类级 `@Transactional(readOnly = true)` | 默认所有方法只读，提示 JDBC / 连接池优化 |
| 方法级 `@Transactional(rollbackFor = Exception.class)` | 覆盖类级设置，受检异常也回滚 |
| Repository / Mapper | **不声明事务**，只做单次原子操作 |

## 5. transferBalance 两步原子更新

`MpUserServiceImpl.java` 原文节选：

```java
@Override
@Transactional(rollbackFor = Exception.class)
public void transferBalance(Long fromId, Long toId, BigDecimal amount) {
    if (amount == null || amount.compareTo(ZERO_AMOUNT) <= 0) { throw new IllegalArgumentException(ERR_AMOUNT); }
    if (fromId.equals(toId)) { throw new IllegalArgumentException(ERR_SAME_ACCOUNT); }
    MpUser from = requireUser(fromId);
    BigDecimal balance = from.getBalance() == null ? ZERO_AMOUNT : from.getBalance();
    if (balance.compareTo(amount) < 0) {
        throw new IllegalStateException(ERR_BALANCE_NOT_ENOUGH);
    }
    userRepository.decreaseBalance(fromId, amount);
    userRepository.increaseBalance(toId, amount);
}
```

`decreaseBalance` / `increaseBalance` 用 `setDecrBy` / `setIncrBy` 生成 `balance = balance ± ?`，数据库端原子更新，避免并发读改写丢失。

```mermaid
sequenceDiagram
    participant C as 调用方
    participant S as Service 事务
    participant R as Repository
    participant DB as PostgreSQL
    C->>S: transferBalance(from, to, amount)
    S->>R: 校验并读余额
    S->>R: decreaseBalance(from, amount)
    R->>DB: UPDATE balance = balance - ?
    S->>R: increaseBalance(to, amount)
    R->>DB: UPDATE balance = balance + ?
    S-->>C: 任一步失败则整体回滚
```

## 6. saveBatch 自身事务不等于业务事务

`IBaseRepository.java` 原文节选：

```java
@Transactional(rollbackFor = Exception.class)
default boolean saveBatch(Collection<T> entityList) {
    return saveBatch(entityList, DEFAULT_BATCH_SIZE);
}
```

:::warning 两种事务不要混淆
方法上的 `@Transactional` 只保证「一次批量数据操作自身」的原子性；若 Service 方法里先 `saveBatch` 再做别的写操作而未声明事务，第二批操作不在同一事务内。业务用例的事务边界必须由 Service 声明，Repository 不感知业务，见 [分层](../05-layering-and-source/01-service-and-repository.md)。
:::

## 7. TransactionTemplate 编程式事务

`ActiveRecordAndTransactionDemo.java` 用 `TransactionTemplate.executeWithoutResult` 把多次查询包进同一 `SqlSession`，用于观察一级缓存：

```java
transactionTemplate.executeWithoutResult(status -> {
    userMapper.selectById(from.getId());
    userMapper.selectById(from.getId());
});
```

`BaseMapperCrudDemo` 也用它保持 Cursor 遍历期间的会话与连接。命令式场景可接受，业务主体仍优先声明式 `@Transactional`。

## 8. 缓存

`application.yml` 原文：

```yaml
mybatis-plus:
  configuration:
    cache-enabled: true          # 二级缓存总开关（具体 mapper 需 <cache/>）
    local-cache-scope: session   # 一级缓存作用域：session / statement
```
| 缓存 | 作用域 | 失效 |
|---|---|---|
| 一级缓存 | `SqlSession`，`session` 模式下同一事务内多次查询复用 | 写操作（insert/update/delete）清空；`statement` 模式每次查询后清 |
| 二级缓存 | `namespace`（Mapper）级，跨 `SqlSession` | 同 namespace 写操作刷新；其它 namespace 改表会造成脏读 |

二级缓存需两层开关：`cache-enabled: true` 只是总闸，`MpUserMapper.xml` 头部保留着**处于注释状态**的 `<cache eviction="LRU" flushInterval="60000" size="512" readOnly="true"/>`，解开才对该 namespace 生效。

:::warning 二级缓存脏读
不同 namespace 操作同一张表时，A 的写操作只清 A 的缓存，B 的缓存仍是旧数据。无 `@Transactional` 时每次 Mapper 调用都是新会话，一级缓存也不生效；加事务才会复用会话。写操作清缓存与命中条件见 [MyBatis 缓存机制](../../mybatis/02-core/03-cache.md)。
:::

`ActiveRecordAndTransactionDemo` 用 `SqlCostInterceptor` 计数验证：同一事务内两次 `selectById` 只打印一次 SELECT，第二次由一级缓存返回。

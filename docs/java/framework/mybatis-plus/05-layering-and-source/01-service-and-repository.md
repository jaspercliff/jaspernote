# Service 与 Repository 分层

> 源码：`dataAccess/mybatis-plus-demo`（MyBatis-Plus 3.5.17）：`controller/MpUserController.java`、`service/impl/MpUserServiceImpl.java`、`repository/IBaseRepository.java`、`repository/impl/MpUserRepository.java`、`test/.../MpUserServiceImplTest.java`、`demo/ServiceLayerDemo.java`。
>
> 核心结论：本模块**不使用 MP 原生 `IService`**。通用 CRUD 归 `IRepository` / `CrudRepository`；业务 Service 是自建的普通 Spring Bean，事务边界只在 Service 层声明。

## 1. 四层链路与职责边界

```mermaid
flowchart LR
    C["Controller<br/>MpUserController"] -->|"接参数、传调用"| S["Service<br/>IMpUserService"]
    S -->|"委托单次数据操作"| R["Repository<br/>IMpUserRepository"]
    R -->|"调用映射方法"| M["Mapper<br/>MpUserMapper extends BaseMapper"]
    M --> DB[("PostgreSQL")]
    T["@Transactional<br/>业务事务"] -. "只标在 Service" .-> S
    A["ResponseBodyAdvice<br/>ApiResult 包装"] -. "包装返回值" .-> C
```

| 层 | 本模块类型 | 负责 | 不负责 |
|---|---|---|---|
| Controller | `MpUserController` | 参数绑定、调用 Service、返回裸对象 | 业务规则、注入 Repository / Mapper |
| Service | `IMpUserService` / `MpUserServiceImpl` | 校验、规则、事务边界、多步编排 | 拼 Wrapper、写 SQL、注入 Mapper |
| Repository | `IMpUserRepository` / `MpUserRepository` | 单条查询/更新、lambda 链、原子增减 | 业务判定、业务事务边界 |
| Mapper | `MpUserMapper extends BaseMapper<MpUser>` | SQL 映射、注解 / XML 自定义 SQL | 业务语义 |

`MpUserController` 原文节选：

```java
@PostMapping("/transfer")
public Map<String, Object> transfer(
        @RequestParam Long fromId,
        @RequestParam Long toId,
        @RequestParam BigDecimal amount) {
    userService.transferBalance(fromId, toId, amount);
    return Map.of(KEY_FROM_ID, fromId, KEY_TO_ID, toId, KEY_AMOUNT, amount);
}
```

:::tip 返回值为什么不是 `ApiResult`
Controller 直接返回 `MpUser` / `List<MpUser>` / `Map`；`ApiResult` 由全局 `ResponseBodyAdvice` 统一包装，见 [Spring Boot 集成与工程规范](../04-integration/01-spring-boot-integration.md)。
:::

## 2. 数据访问抽象：IRepository / CrudRepository

| 类型 | 包 | 定位 |
|---|---|---|
| `IRepository<T>` | `com.baomidou.mybatisplus.extension.repository` | MP 3.5.9+ 通用 CRUD 抽象（数据访问语义） |
| `CrudRepository<M, T>` | `com.baomidou.mybatisplus.spring.repository` | 默认实现，包装 `M extends BaseMapper<T>` |
| `IBaseRepository<T>` | `com.jasper.mp.repository` | 继承 `IRepository<T>`，补齐单参批量重载 |
| `IMpUserRepository` | `com.jasper.mp.repository` | 业务 Repository 接口，追加单条数据操作 |

`MpUserRepository extends CrudRepository<MpUserMapper, MpUser>` 同时获得通用 CRUD（`save` / `remove` / `update` / `get` / `list` / `page`）与 `lambdaQuery` / `lambdaUpdate`；方法家族见 [BaseMapper 与 Repository](../01-basics/04-base-mapper-and-repository.md)。

3.5.17 的 `IRepository` 只保留带 `batchSize` 的批量方法，单参重载仍在 `IService` 兼容层。`IBaseRepository` 按官方「自定义 `IBaseXxx` 继承官方基类」思路补齐：

```java
public interface IBaseRepository<T> extends IRepository<T> {
    @Transactional(rollbackFor = Exception.class)
    default boolean saveBatch(Collection<T> entityList) {
        return saveBatch(entityList, DEFAULT_BATCH_SIZE);
    }
    // saveOrUpdateBatch / updateBatchById 同构，均委托给带 batchSize 的重载
}
```

:::warning `@Transactional` 的作用域
`IBaseRepository` 方法上的 `@Transactional(rollbackFor = Exception.class)` 只保证**一次批量数据操作自身**的原子性，不是业务事务。业务边界由 Service 声明；`MpUserRepository` 全文没有 `@Transactional`，每个方法只做一次原子数据操作，供 Service 编排。
:::

## 3. IService 兼容层的历史与设计取舍

| 版本 | 通用 CRUD 抽象 | 影响 |
|---|---|---|
| ≤ 3.5.8 | `IService` + `ServiceImpl` | 通用 CRUD 挂在 Service 语义上，职责混淆 |
| 3.5.9+ | `IRepository` / `CrudRepository` | 抽象迁到数据访问层，官方建议直接用新接口 |
| 3.5.17 | `IRepository` 仅保留带 `batchSize` 的批量方法 | 单参重载留在 `IService` 兼容层，故有第 2 节补齐 |

:::warning 两个「Service」不要混为一谈
`com.baomidou.mybatisplus.extension.service.IService` 是 MP 通用数据访问抽象，本模块**不使用**；`com.jasper.mp.service.IMpUserService` 是自建业务接口（校验 / 规则 / 事务 / 编排），两者无继承关系。取舍是让旧工程平滑编译、新工程把通用数据访问与业务 Service 分开。
:::

## 4. MpUserRepository：单次数据操作与原子增减

`IMpUserRepository` 只声明 `findByAgeRange`、`existsByUsername`、`decreaseBalance`、`increaseBalance`，实现原文节选：

```java
@Repository
public class MpUserRepository extends CrudRepository<MpUserMapper, MpUser>
        implements IMpUserRepository {
    @Override
    public List<MpUser> findByAgeRange(int min, int max) {
        return lambdaQuery().between(MpUser::getAge, min, max).orderByAsc(MpUser::getAge).list();
    }
    @Override
    public void decreaseBalance(Long userId, BigDecimal amount) {
        // setDecrBy 生成 balance = balance - ?，避免并发下的读改写丢失
        lambdaUpdate().eq(MpUser::getId, userId)
                .setDecrBy(MpUser::getBalance, amount).update();
    }
    @Override
    public void increaseBalance(Long userId, BigDecimal amount) {
        lambdaUpdate().eq(MpUser::getId, userId)
                .setIncrBy(MpUser::getBalance, amount).update();
    }
}
```

:::tip 为什么不用「读余额 → 减 → setBalance」
四个方法都只做一次数据操作：`lambdaQuery().between/orderByAsc` 查询、`exists` 判重、`lambdaUpdate().setDecrBy/setIncrBy` 生成 `balance = balance ± ?`。三步读改写会在并发下互相覆盖（丢失更新），把计算下推到数据库由单条 `UPDATE` 原子完成；事务边界由调用方 Service 提供，见 [ActiveRecord、事务与缓存](../04-integration/04-active-record-transaction-and-cache.md)。
:::

## 5. 业务 Service：校验、规则、事务与编排

`MpUserServiceImpl` 类级 `@Transactional(readOnly = true)`，写方法单独声明可回滚事务，构造器只注入 `IMpUserRepository`。

| 方法 | 校验 / 规则 | 事务 | 编排 |
|---|---|---|---|
| `register` | 用户名非空、年龄 0~150、唯一性 | 写事务可回滚 | `existsByUsername` → `save` |
| `listByAgeRange` | `min > max` 拒绝 | 类级只读事务 | `findByAgeRange` |
| `transferBalance` | 金额 > 0、id 非空、非同账户、双方存在、余额充足 | 写事务可回滚 | 两次 `getOptById` + 两次原子增减 |
| `insertThenRollback` | 用户名非空 | 写事务可回滚 | `save` 后主动抛异常验证回滚 |

原文节选（常量均按 `private static final` 声明）：

```java
private static final BigDecimal ZERO_AMOUNT = BigDecimal.ZERO;
private static final String ERR_BALANCE_NOT_ENOUGH = "余额不足，无法转账";

BigDecimal balance = from.getBalance() == null ? ZERO_AMOUNT : from.getBalance();
if (balance.compareTo(amount) < 0) {
    throw new IllegalStateException(ERR_BALANCE_NOT_ENOUGH);
}
// 两步数据操作处于同一个业务事务内：任一步失败，整体回滚
userRepository.decreaseBalance(fromId, amount);
userRepository.increaseBalance(toId, amount);
```

```mermaid
sequenceDiagram
    participant C as Controller
    participant S as Service（事务边界）
    participant R as Repository
    participant DB as PostgreSQL
    C->>S: transferBalance（校验金额/账户/余额）
    S->>R: getOptById ×2
    R->>DB: SELECT
    S->>R: decreaseBalance → increaseBalance
    R->>DB: UPDATE ×2（原子增减，同一业务事务）
```

## 6. 测试如何验证编排

`MpUserServiceImplTest` 是纯 Mockito 单测（`@Mock IMpUserRepository` + `@InjectMocks MpUserServiceImpl`），不碰数据库，验证规则拦截与编排调用。原文节选：

```java
@Test
void transferShouldOrchestrateTwoAtomicDataOperations() {
    when(userRepository.getOptById(FROM_ID)).thenReturn(Optional.of(userWithBalance(FROM_ID)));
    when(userRepository.getOptById(TO_ID)).thenReturn(Optional.of(userWithBalance(TO_ID)));
    userService.transferBalance(FROM_ID, TO_ID, AMOUNT);
    verify(userRepository).decreaseBalance(FROM_ID, AMOUNT);
    verify(userRepository).increaseBalance(TO_ID, AMOUNT);
}
```

:::tip 单测与集成分工
其余用例断言：`registerShouldRejectDuplicateUsername` 重名时 `never().save(any())`；`listByAgeRangeShouldRejectInvertedRange` 非法区间不查库；`transferShouldRejectNonPositiveAmount` / `...SameAccount` / `...InsufficientBalance` 均不触发 `decreaseBalance`。Mockito 验证「Service 是否按规则调用了正确的 Repository 方法」；事务真正回滚由 `insertThenRollback` 配合真实数据库验证，`ServiceLayerDemo` 的 `expectFailure(...)` 展示规则在 Service 层拦截、Repository 收不到调用。
:::

## 7. 工程规范检查表

| 检查项 | 本模块落点 | 要点 |
|---|---|---|
| 构造器注入 | 各层 `@RequiredArgsConstructor` + `private final` | 不用字段注入 |
| `ApiResult` | Controller 返回裸对象，全局 `ResponseBodyAdvice` 包装 | 不手写 `ApiResult.success(...)` |
| `IEnum` | `UserStatusEnum`（MP `IEnum<Integer>`）、`GenderEnum`（`@EnumValue`） | 前端 code 统一 `IEnum.parseOf(...)` |
| Flyway | `db/migration/V1__*.sql` / `V2__*.sql`，独立 history 表 | DDL / 种子数据全部版本化 |
| trace starter | `common-trace-spring-boot-starter` 写 MDC `traceId` | 日志 pattern `%X{traceId}` 对齐 |

分层边界与源码调试见 [源码导读](02-source-guide.md)；原生 MyBatis 会话与事务见 [MyBatis 系列](../../mybatis/index.md)。

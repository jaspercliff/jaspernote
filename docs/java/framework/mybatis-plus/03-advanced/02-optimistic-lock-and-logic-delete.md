# 乐观锁与逻辑删除

两者都是 MP 在通用 SQL 上「自动加条件」的能力：乐观锁给 UPDATE 加 `version` 校验，逻辑删除把 DELETE 改成 UPDATE 并给查询加 `is_deleted = 0`。它们的共同边界是：**只对 MP 生成的 SQL 生效，手写 SQL 一律绕过**。示例取自 java-lab 的 `dataAccess/mybatis-plus-demo`。

> 源码：`entity/MpUser.java`、`entity/MpOrder.java`、`demo/OptimisticLockDemo.java`、`demo/LogicDeleteDemo.java`、`config/MybatisPlusConfig.java`、`config/MybatisPlusPropertiesConfig.java`、`mapper/MpUserMapper.java`、`mapper/MpUserMapper.xml`、`config/SelectAllMethod.java`、`application.yml`。

## 1. @Version 乐观锁

### 1.1 支持的类型与实体声明

`OptimisticLockerInnerInterceptor` 支持的版本字段类型：

| 类型 | 说明 |
|---|---|
| `int` / `Integer` | 最常用，本模块采用 |
| `long` / `Long` | 大数值版本 |
| `Date` / `Timestamp` | 用时间戳做版本 |
| `LocalDateTime` | Java 8 时间类型 |

本模块两个实体声明了 `@Version`：

```java
// entity/MpUser.java
@Version
private Integer version;

// entity/MpOrder.java
@Version
private Integer version;
```

V1 里对应列都带默认值，保证 INSERT 后初始版本为 0：

```sql
version INTEGER NOT NULL DEFAULT 0,
```

插件注册（`config/MybatisPlusConfig.java`）：

```java
interceptor.addInnerInterceptor(new OptimisticLockerInnerInterceptor());
```

### 1.2 生效范围：只有两种更新方法

| 方法 | 是否带版本校验 |
|---|---|
| `updateById(entity)` | 是 |
| `update(entity, wrapper)` | 是 |
| `update(null, wrapper)`（只 set 字段） | 否，无实体可取 version |
| 手写 XML / `@Update` 注解 SQL | 否 |
| `insertBatchSomeColumn` 等注入方法 | 否 |

:::warning
`OptimisticLockDemo` 实测：两次查询拿到相同的 `version=0`，第一次 `updateById` 影响行数为 1 并把版本自增到 1；第二次用旧的 `stale` 对象更新，SQL 的 `WHERE version = 0` 匹配不到行，影响行数为 0。**影响行数为 0 就是冲突信号**，业务必须据此重试或抛错，不能当作成功。
:::

完整断言见 `demo/OptimisticLockDemo.java`。

### 1.3 手写 SQL 不带版本条件

`MpUserMapper` 里的 `@Update` 手写 SQL 完全由开发者控制：

```java
@Update("UPDATE mp_user SET balance = balance + #{delta} WHERE id = #{id} AND is_deleted = 0")
int addBalance(@Param("id") Long id, @Param("delta") BigDecimal delta);
```

它不会自动追加 `version = #{version}`。需要并发控制时必须自己写进 SQL（例如 `WHERE id = #{id} AND version = #{version}`），并在影响行数为 0 时重试。

## 2. @TableLogic 逻辑删除

### 2.1 实体与全局配置

```java
// entity/MpUser.java
@TableLogic(value = "0", delval = "1")
private Integer isDeleted;
```

`value` 是未删除值，`delval` 是删除后值。等价的全局配置（二选一，实体优先）：

```yaml
# application.yml
mybatis-plus:
  global-config:
    db-config:
      logic-delete-field: isDeleted
      logic-delete-value: 1
      logic-not-delete-value: 0
```

`MybatisPlusPropertiesConfig` 里也有等价写法：`dbConfig.setLogicDeleteField("isDeleted")`、`setLogicDeleteValue("1")`、`setLogicNotDeleteValue("0")`。V1 列定义为 `is_deleted SMALLINT NOT NULL DEFAULT 0`。

### 2.2 delete 转 UPDATE

`LogicDeleteDemo` 的关键断言：

| 调用 | 实际 SQL | 结果 |
|---|---|---|
| `deleteById(id)` | `UPDATE mp_user SET is_deleted = 1 WHERE id = ? AND is_deleted = 0` | 影响行数 1，行还在 |
| `selectById(id)` | `SELECT ... WHERE id = ? AND is_deleted = 0` | 返回 null |
| `selectCount(wrapper)` | `COUNT ... WHERE ... AND is_deleted = 0` | 0 |
| `JdbcTemplate` 直查 `is_deleted` | 原生 SQL | 1 |

:::tip
`deleteById(id, true)` 的第二个参数是 `useFill`，不是「是否物理删除」。它控制逻辑删除时是否触发 `MetaObjectHandler` 填充（逻辑删除字段带 `fill = UPDATE` 才有意义）。真正物理删除要走自定义 SQL。
:::

### 2.3 手写 SQL 与注入器 SQL 都会绕过

`LogicDeleteDemo` 用两条查询证明「绕过」：

```java
// 手写 XML：无 is_deleted 条件
List<MpUser> selectIncludingDeleted();

// SQL 注入器生成的静态 SQL：同样不带逻辑删除条件
List<MpUser> selectAllDemo();
```

两者都能查到已逻辑删除的记录。`selectAllDemo` 由 `SelectAllMethod` 注入，其 SQL 是 `SELECT ... FROM mp_user WHERE id > 0`，没有任何逻辑删除片段——这正是 [SQL 注入器](../02-core/04-sql-injector.md) 的边界：它生成的是普通 SQL，不经过 MP 的逻辑删除改写。

物理删除定义成一条自定义 SQL：`MpUserMapper.physicalDeleteDemo(prefix)` 对应 XML 里的 `DELETE FROM mp_user WHERE username LIKE CONCAT(#{prefix}, '%')`。它带 WHERE，不会被 `BlockAttackInnerInterceptor` 拦截。

## 3. 时序图：一次乐观锁更新与一次逻辑删除

```mermaid
sequenceDiagram
    participant C as 业务调用
    participant M as MpUserMapper
    participant P as 插件链
    participant D as PostgreSQL

    Note over C,D: 乐观锁：旧版本更新失败
    C->>M: selectById(id) → entity(version=0)
    C->>M: updateById(entity)
    M->>P: OptimisticLockerInnerInterceptor 改写
    P->>D: UPDATE ... SET version=version+1 WHERE id=? AND version=0
    D-->>C: 影响行数=1，version=1
    C->>M: updateById(stale)，stale.version 仍为 0
    M->>P: 同规则改写
    P->>D: UPDATE ... WHERE id=? AND version=0
    D-->>C: 影响行数=0，冲突

    Note over C,D: 逻辑删除：delete 转 UPDATE
    C->>M: deleteById(id)
    M->>P: 逻辑删除改写
    P->>D: UPDATE mp_user SET is_deleted=1 WHERE id=? AND is_deleted=0
    D-->>C: 影响行数=1，行未物理删除
    C->>M: selectById(id)
    M->>D: SELECT ... WHERE id=? AND is_deleted=0
    D-->>C: null
```

## 4. 避坑表

| 坑 | 现象 | 对策 |
|---|---|---|
| 用 `update(null, wrapper)` 期望乐观锁 | 没有实体可读取 version，不加版本条件 | 用 `updateById` 或 `update(entity, wrapper)` |
| 把影响行数 0 当成功 | 并发覆盖，旧数据写回 | `if (rows == 0) throw` 或重试 |
| 版本字段非 `NOT NULL DEFAULT 0` | 首次更新 `version = null` 不匹配 | V1 用 `DEFAULT 0` |
| 逻辑删除字段用了 `VARCHAR` | 值与 `delval` 字符串匹配易错 | 用 `SMALLINT` / `INT` |
| 手写 SQL 忘加 `is_deleted = 0` | 查到「已删除」数据 | 手写 SQL 自行补条件，或改用通用方法 |

插件链的注册顺序与 [插件体系](../02-core/03-plugin-system.md) 一致；批量更新不触发这些改写，详见 [SQL 注入器](../02-core/04-sql-injector.md)。填充如何与逻辑删除的 `useFill` 配合，见 [自动填充与字段策略](03-auto-fill-and-field-strategy.md)。

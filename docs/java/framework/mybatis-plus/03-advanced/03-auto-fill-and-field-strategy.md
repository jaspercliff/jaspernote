# 自动填充与字段策略

自动填充由 `MetaObjectHandler` 在 INSERT/UPDATE 前给实体赋值；字段策略决定「某个字段在什么情况下参与生成的 SQL」。前者管「值从哪来」，后者管「要不要写进 SQL」。示例取自 java-lab 的 `dataAccess/mybatis-plus-demo`。

> 源码：`config/AutoFillHandler.java`、`entity/MpUser.java`、`config/CustomSqlInjector.java`、`demo/AutoFillDemo.java`、`config/MybatisPlusPropertiesConfig.java`、`application.yml`、`db/migration/V1__create_mp_schema.sql`。

## 1. AutoFillHandler 原文

`MetaObjectHandler` 注册为 Spring Bean 后由 MP 自动装配进 `GlobalConfig`，无需额外配置。

```java
// config/AutoFillHandler.java
@Component
public class AutoFillHandler implements MetaObjectHandler {

    private static final String OPERATOR = "system";

    @Override
    public void insertFill(MetaObject metaObject) {
        LocalDateTime now = LocalDateTime.now();
        strictInsertFill(metaObject, "createdAt", LocalDateTime.class, now);
        strictInsertFill(metaObject, "updatedAt", LocalDateTime.class, now);
        strictInsertFill(metaObject, "createBy", String.class, OPERATOR);
        strictInsertFill(metaObject, "updateBy", String.class, OPERATOR);
    }

    @Override
    public void updateFill(MetaObject metaObject) {
        strictUpdateFill(metaObject, "updatedAt", LocalDateTime.class, LocalDateTime.now());
        strictUpdateFill(metaObject, "updateBy", String.class, OPERATOR);
    }
}
```

:::tip
`OPERATOR` 被提取为 `private static final String` 常量，而不是散落在代码里的 `"system"`。演示数据里的时间同样用 `LocalDateTime.now()` 统一入口，避免多处取值不一致。
:::

### 1.1 strict 系列 vs setFieldValByName

| 方法 | 校验字段类型/策略 | 用户已赋值时 | 适用场景 |
|---|---|---|---|
| `strictInsertFill` | 校验 | 不覆盖 | INSERT，推荐 |
| `strictUpdateFill` | 校验 | 不覆盖 | UPDATE，推荐 |
| `setFieldValByName` | 不校验 | 无条件覆盖 | 强制覆盖（如每次刷时间戳） |
| `fillStrategy` | 按自定义策略 | 视策略而定 | 复杂策略 |

`strict*` 会校验字段声明类型与传入值类型一致，并且**用户已经赋值的字段不会被覆盖**。这意味着 `AutoFillDemo` 里若实体自带 `createBy`，数据库存的是用户值而不是 `system`。

:::warning
字段名 `"createdAt"` 等是字符串字面量，拼错不会编译报错，只会静默不填充。上线前用 `AutoFillDemo` 的断言核对四个字段的落库值。
:::

## 2. MpUser 上的 FieldFill 声明

```java
// entity/MpUser.java
@TableField(fill = FieldFill.INSERT)
private String createBy;

@TableField(fill = FieldFill.INSERT_UPDATE)
private String updateBy;

@TableField(fill = FieldFill.INSERT)
private LocalDateTime createdAt;

@TableField(fill = FieldFill.INSERT_UPDATE)
private LocalDateTime updatedAt;
```

| FieldFill | INSERT | UPDATE | 本模块字段 |
|---|---|---|---|
| `INSERT` | 填充 | 不填充 | `createBy`、`createdAt` |
| `UPDATE` | 不填充 | 填充 | 无 |
| `INSERT_UPDATE` | 填充 | 填充 | `updateBy`、`updatedAt` |
| `DEFAULT` | 不填充 | 不填充 | 其余字段 |

`AutoFillDemo.run()` 插入后回查，四个字段都有值；再做一次 `updateById`，`updateBy` 与 `updatedAt` 被刷新。V1 里这四列都带 `DEFAULT CURRENT_TIMESTAMP`（时间列）或允许 NULL（审计人列），与填充形成双保险：

```sql
create_by  VARCHAR(64),
update_by  VARCHAR(64),
created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
```

## 3. FieldStrategy：字段何时参与 SQL

全局默认在 `application.yml` 与 `MybatisPlusPropertiesConfig` 两处等价声明：

```yaml
mybatis-plus:
  global-config:
    db-config:
      insert-strategy: not_null
      update-strategy: not_null
      where-strategy: not_null
```

四种策略的语义与本模块用法：

| 策略 | 参与条件 | 本模块实例 | 效果 |
|---|---|---|---|
| `NOT_NULL` | 字段值 != null | 全局 insert/update/where 默认 | null 字段不出现在 INSERT/UPDATE/WHERE |
| `NOT_EMPTY` | 字符串非空（null 或空串都跳过） | `MpUser.email` 的 `updateStrategy` | `AutoFillDemo` 把 email 设为空串后更新，原值保留 |
| `NEVER` | 永不参与 | `MpUser.password` 的 `insertStrategy` | 实体里 set 了也不写入，用数据库默认值 |
| `DEFAULT` | 跟随全局 | 大多数字段 | 全局改成 `NOT_EMPTY` 时随之变化 |

```java
// entity/MpUser.java：字段级策略覆盖全局
@TableField(select = false, insertStrategy = FieldStrategy.NEVER)
private String password;

@TableField(updateStrategy = FieldStrategy.NOT_EMPTY)
private String email;
```

:::tip
还有 `FieldStrategy.ALWAYS`（null 也参与），本模块未使用——它会把 null 写进 NOT NULL 列。除非业务明确需要清空字段，否则不要开。字段策略与全局配置的优先级见 [全局配置](../01-basics/03-global-configuration.md)。
:::

## 4. 批量插入不触发自动填充

这是最容易踩的坑。`AutoFillHandler` 的注释和 `AutoFillDemo` 的日志都强调：`saveBatch` / `insertBatchSomeColumn` **不触发** `MetaObjectHandler`。原因是 MP 的批量方法是单条 SQL 多 VALUES，不走单条 insert 的填充钩子。

`CustomSqlInjector` 的对策是把填充字段和版本字段从批量列里排除，交给数据库默认值：

```java
// config/CustomSqlInjector.java
methods.add(new InsertBatchSomeColumn(field ->
        !field.isLogicDelete()
                && field.getFieldFill() == FieldFill.DEFAULT
                && !"password".equals(field.getProperty())
                && !"version".equals(field.getProperty())));
```

| 被排除的字段 | 原因 |
|---|---|
| 逻辑删除字段 | 用数据库默认值 0 |
| `FieldFill != DEFAULT` 的字段 | 填充不触发，避免写入 null |
| `password` | `insertStrategy = NEVER`，用数据库默认值 |
| `version` | 乐观锁初始化为 0，避免 null 违反 NOT NULL |

:::warning
如果批量插入的表没有为 `created_at` / `updated_at` / `version` 设置数据库默认值，排除后这些列会变成 null 或触发 NOT NULL 约束。V1 已为这些列加了 `DEFAULT`，自建表时别忘了。注入器机制见 [SQL 注入器](../02-core/04-sql-injector.md)。
:::

## 5. exist=false 与 select=false

| 注解 | 含义 | 本模块字段 | 后果 |
|---|---|---|---|
| `@TableField(exist = false)` | 不是表字段 | `MpUser.remark` | 不出现在任何 MP 生成的 SQL 中，仅内存承载 |
| `@TableField(select = false)` | 是表字段但不查询 | `MpUser.password` | INSERT 可写（受策略限制），SELECT 不返回 |

`AutoFillDemo` 验证：`selectById` 后 `password` 为 null（未查），但用 `JdbcTemplate` 直查数据库能看到默认值空串（来自 V1 的 `DEFAULT ''`）。`remark` 则只在 `DemoEntity.user()` 里被 set，从未落库。

这两个属性常用于中间态承载：联表查询的额外列用 `exist = false`，敏感列用 `select = false` 避免回查泄露。XML 里的手写 SQL 不受它们约束——`MpUserMapper.xml` 的 `userResultMap` 显式映射了 `password`，所以手写查询仍能拿到它，详见 [自定义 SQL 与 XML](../04-integration/02-custom-sql-and-xml.md)。

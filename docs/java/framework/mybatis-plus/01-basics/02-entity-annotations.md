# 实体注解

> 示例取自 java-lab `dataAccess/mybatis-plus-demo`（`com.jasper.mp.*`）。源码：`entity/MpUser.java`、`entity/MpOrder.java`、`entity/MpDict.java`、`entity/MpLog.java`、`enums/GenderEnum.java`、`enums/UserStatusEnum.java`、`handler/PgJsonbListTypeHandler.java`、`config/MybatisPlusConfig.java`、`demo/ConfigAndMetadataDemo.java`。优先级与字段策略见 [全局配置](03-global-configuration.md)。

实体注解在启动时由 `TableInfoHelper` 解析成 `TableInfo` 元数据，再驱动 SQL 注入。本篇以 `MpUser` 为主做注解速查，并补齐其它实体的特殊注解。

## 1. 注解速查表（MpUser）

| 注解 / 属性 | 真实字段 | 作用 | 坑点 |
|---|---|---|---|
| `@TableName(value = "mp_user", autoResultMap = true)` | 类 | 表名；开启自动 resultMap | 有自定义 `typeHandler` 时必须开，否则 SELECT 不生效 |
| `@TableId(value = "id", type = IdType.AUTO)` | `id` | PG identity 自增，插入后回填 | 覆盖全局 `assign_id`；数据库列必须支持自增 |
| `@TableField(condition = SqlCondition.LIKE)` | `nickname` | 实体作查询条件时走 `LIKE` | 只影响实体条件；显式 Wrapper 的 `eq` 不受影响 |
| `@TableField(select = false, insertStrategy = NEVER)` | `password` | 不回查、插入时完全忽略 | 仍可用 Wrapper 显式查询该列 |
| `@TableField(updateStrategy = NOT_EMPTY)` | `email` | 空字符串不进 `UPDATE SET` | 要区分 `NOT_NULL` / `NOT_EMPTY` / `IGNORED` |
| `@TableField(typeHandler = PgJsonbListTypeHandler.class)` | `tags` | JSONB 列映射 `List<String>` | 用 `PGobject` 指定类型，避免 `character varying` 报错 |
| `@TableField(value = "profile_json", typeHandler = JacksonTypeHandler.class)` | `profileJson` | TEXT 列存 JSON | 内置处理器写 `setString`，列用 TEXT 而非 JSONB |
| `@TableField(fill = INSERT / INSERT_UPDATE)` | `createBy`、`updateBy`、`createdAt`、`updatedAt` | 自动填充 | 需配置 `MetaObjectHandler`，见 [自动填充与字段策略](../03-advanced/03-auto-fill-and-field-strategy.md) |
| `@TableField(exist = false)` | `remark`、`userNickname` | 非表字段 | 出现在 SQL 中会报列不存在 |
| `@Version` | `version` | 乐观锁 | 需注册 `OptimisticLockerInnerInterceptor` |
| `@TableLogic(value = "0", delval = "1")` | `isDeleted` | 逻辑删除 | 仅自动生成 SQL 追加条件，手写 SQL 不追加 |

```java
@Data
@TableName(value = "mp_user", autoResultMap = true)
public class MpUser implements Serializable {
    @TableId(value = "id", type = IdType.AUTO)
    private Long id;
    @TableField(condition = SqlCondition.LIKE)
    private String nickname;
    @TableField(select = false, insertStrategy = FieldStrategy.NEVER)
    private String password;
    @TableField(updateStrategy = FieldStrategy.NOT_EMPTY)
    private String email;
    @TableField(typeHandler = PgJsonbListTypeHandler.class)
    private List<String> tags;
    @TableField(value = "profile_json", typeHandler = JacksonTypeHandler.class)
    private Map<String, Object> profileJson;
    @Version
    private Integer version;
    @TableLogic(value = "0", delval = "1")
    private Integer isDeleted;
    @TableField(fill = FieldFill.INSERT_UPDATE)
    private LocalDateTime updatedAt;
    @TableField(exist = false)
    private String remark;
}
```

## 2. 主键注解与 IdType 家族

| `IdType` | 含义 | 模块中的实体 |
|---|---|---|
| `AUTO` | 数据库自增（PG identity），插入回填 | `MpUser.id` |
| `ASSIGN_ID` | MP 雪花 ID，应用侧生成 | `MpOrder.id`；全局默认 |
| `ASSIGN_UUID` | 32 位无中划线 UUID，应用侧生成 | `MpLog.id` |
| `INPUT` | 手动输入，配合 `@KeySequence` 由序列生成 | `MpDict.id` |
| `NONE` | 跟随全局配置 | 源码注释中列出 |

```java
@TableId(value = "id", type = IdType.ASSIGN_ID)   // MpOrder：数据库不生成，PG 列无 IDENTITY
@TableId(value = "id", type = IdType.ASSIGN_UUID) // MpLog：主键列必须 VARCHAR(32)
@TableId(value = "id", type = IdType.INPUT)       // MpDict：值由 nextval 预生成
```

:::warning UUID 主键列类型
`ASSIGN_UUID` 生成的是去掉中划线的 32 位字符串，`mp_log.id` 必须是 `VARCHAR(32)`，用 `BIGINT` 会在插入时类型不匹配。各策略的生成器配置见 [主键策略](../03-advanced/01-id-strategy.md)。
:::

## 3. `@OrderBy`、`@KeySequence` 与 ActiveRecord

`MpOrder.createdAt` 上的 `@OrderBy(asc = false, sort = 1)` 让自动生成的 SELECT 默认追加 `ORDER BY created_at DESC`，`sort` 控制多字段优先级。

```java
@Data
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

- `@KeySequence` 需容器中有 `IKeyGenerator`：模块在 `MybatisPlusConfig` 注册 `PostgreKeyGenerator`，INSERT 前执行 `SELECT nextval('mp_dict_id_seq')`。
- 继承 `Model<MpDict>` 后可直接 `dict.insert()` / `dict.selectById()`，底层仍走同一个 `SqlSession`，见 [ActiveRecord、事务与缓存](../04-integration/04-active-record-transaction-and-cache.md)。

## 4. 字段策略、条件与自动填充

| 机制 | 注解属性 | 模块取值 |
|---|---|---|
| 插入策略 | `insertStrategy` | `password` = `NEVER`；全局 `not_null` |
| 更新策略 | `updateStrategy` | `email` = `NOT_EMPTY`；全局 `not_null` |
| 查询条件策略 | `condition` | `nickname` = `SqlCondition.LIKE` |
| 自动填充 | `fill` | `INSERT` / `INSERT_UPDATE` |
| 字段存在性 | `exist` | `false` = 非表字段 |

:::tip
`FieldStrategy.NOT_NULL` 只过滤 `null`；`NOT_EMPTY` 还过滤空串；`NEVER` 永不参与该操作。字段级策略优先级高于 `global-config.db-config.*`。
:::

## 5. 枚举、`typeHandler` 与 `autoResultMap`

```java
// GenderEnum：@EnumValue 标注入库值 -> VARCHAR
@EnumValue
private final String code;                  // MALE / FEMALE / UNKNOWN

// UserStatusEnum：实现 MP IEnum<Integer> -> SMALLINT
@Override public Integer getValue() { return code; }

// MpUser.tags：自定义 TypeHandler -> JSONB
@TableField(typeHandler = PgJsonbListTypeHandler.class)
private List<String> tags;
```

`@EnumValue` 与 MP `IEnum` 二选一，同时存在时 `@EnumValue` 优先；两者都与项目统一的 `com.jasper.api.IEnum` 共存。详见 [枚举与类型处理器](../03-advanced/05-enum-and-type-handler.md)。

```mermaid
flowchart LR
    A["@TableName(autoResultMap=true)"] --> B["TableInfo.autoInitResultMap"]
    C["@TableField(typeHandler=...)"] --> B
    B --> D["生成 resultMap 并绑定 typeHandler"]
    D --> E["SELECT 结果反序列化为 List&lt;String&gt; / Map"]
```

:::warning autoResultMap 不可省
不开 `autoResultMap` 时 MP 用 `resultType` + `mapUnderscoreToCamelCase` 自动映射，不会把声明在 `@TableField` 上的 `typeHandler` 用到结果集上：写入正常、读取报类型不匹配。`PgJsonbListTypeHandler` 用 `PGobject` 显式指定 `jsonb` 类型，而内置 `JacksonTypeHandler` 走 `setString`，所以 `profile_json` 列用 TEXT。
:::

## 6. 注解与全局配置的优先级

| 优先级 | 来源 | 模块示例 | 生效结果 |
|---|---|---|---|
| 1（最高） | 实体注解 | `MpUser` 的 `@TableId(AUTO)` | PG identity 自增，而非全局雪花 |
| 2 | `global-config.db-config` | `id-type: assign_id` | 未标注主键策略的实体走雪花 |
| 3 | MP 默认值 | `IdType.ASSIGN_ID` | 兜底 |

同理，`@TableLogic(value = "0", delval = "1")` 覆盖 `logic-delete-value` / `logic-not-delete-value`，字段级 `insertStrategy` / `updateStrategy` 覆盖全局字段策略。运行时可用 `TableInfoHelper.getTableInfo(MpUser.class)` 打印最终元数据验证，见 [全局配置](03-global-configuration.md) 中的 `ConfigAndMetadataDemo`。

## 7. 常见坑清单

| 现象 | 原因 / 修正 |
|---|---|
| `Invalid column name: remark` | 非表字段漏标 `@TableField(exist = false)` |
| 自定义 TypeHandler 写入成功但读出报错 | `@TableName` 漏开 `autoResultMap` |
| `ASSIGN_UUID` 插入失败 | 主键列不是 `VARCHAR(32)` |
| `@Version` 更新不校验版本 | 未注册 `OptimisticLockerInnerInterceptor` |
| 逻辑删除后手写 SQL 仍查得到 | 手写 SQL 不追加逻辑删除条件 |

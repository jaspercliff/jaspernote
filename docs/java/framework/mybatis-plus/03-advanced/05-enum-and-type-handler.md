# 枚举与类型处理器

MP 提供两种枚举映射方式（`IEnum` 与 `@EnumValue`）；复杂类型（JSONB、TEXT JSON、字符串 trim）则靠自定义 `TypeHandler`。两者都依赖 `@TableName(autoResultMap = true)` 才能正确回读。示例取自 java-lab 的 `dataAccess/mybatis-plus-demo`。

> 源码：`enums/GenderEnum.java`、`enums/UserStatusEnum.java`、`enums/OrderStateEnum.java`、`handler/*.java`、`entity/MpUser.java`、`entity/MpLog.java`、`mapper/MpUserMapper.xml`、`demo/EnumAndTypeHandlerDemo.java`、`application.yml`。

## 1. 两种枚举映射方式

| 方式 | 做法 | 入库值 | 本模块实体 |
|---|---|---|---|
| MP `IEnum<T>` | 实现 `com.baomidou.mybatisplus.annotation.IEnum`，重写 `getValue()` | `getValue()` 返回值 | `UserStatusEnum`(Integer)、`OrderStateEnum`(String) |
| `@EnumValue` | 在要入库的字段上标 `@EnumValue`，可不实现 MP IEnum | 被标注字段的值 | `GenderEnum`(String) |

三者都实现项目统一的 `com.jasper.api.IEnum<T>`，并用 `IEnum.parseOf(XxxEnum.class, code)` 做反序列化，例如 `UserStatusEnum.parse(2)` 与 `GenderEnum.parse("MALE")`。

### 1.1 数值枚举：UserStatusEnum

```java
// enums/UserStatusEnum.java
@Getter
@RequiredArgsConstructor
public enum UserStatusEnum
        implements IEnum<Integer>, com.baomidou.mybatisplus.annotation.IEnum<Integer> {
    NORMAL(1, "正常"), DISABLED(0, "禁用"), LOCKED(2, "锁定");

    private final Integer code;
    private final String desc;

    @Override
    public Integer getValue() {
        return code;
    }
}
```

MP 把 `getValue()` 的返回值写入 `SMALLINT` 列（V1 中为 `status SMALLINT NOT NULL DEFAULT 1`），读取时按 value 反查枚举常量。

:::warning
不要实现 MP 的 `IEnum` 时又依赖 `@EnumValue`。两者并存以 `@EnumValue` 为准（`GenderEnum` 的注释明确说明二选一），混用会造成入库值与预期不符。
:::

### 1.2 字符串枚举：GenderEnum 与 OrderStateEnum

```java
// enums/GenderEnum.java：@EnumValue 方式
@Getter
@RequiredArgsConstructor
public enum GenderEnum implements IEnum<String> {
    MALE("MALE", "男"), FEMALE("FEMALE", "女"), UNKNOWN("UNKNOWN", "未知");

    @EnumValue
    private final String code;
    private final String desc;

    public static GenderEnum parse(String code) {
        return IEnum.parseOf(GenderEnum.class, code);
    }
}
```

`OrderStateEnum` 则是 MP `IEnum<String>` 方式，`getValue()` 返回 `code`（`CREATED` / `PAID` / `CLOSED`），入库 VARCHAR：

```java
// enums/OrderStateEnum.java
@Getter
@RequiredArgsConstructor
public enum OrderStateEnum implements IEnum<String>, com.baomidou.mybatisplus.annotation.IEnum<String> {
    CREATED("CREATED", "待支付"), PAID("PAID", "已支付"), CLOSED("CLOSED", "已关闭");

    private final String code;
    private final String desc;

    @Override
    public String getValue() {
        return code;
    }
}
```

| 枚举 | 映射方式 | 数据库列 | 实体字段 |
|---|---|---|---|
| `GenderEnum` | `@EnumValue` | `VARCHAR(16)` | `MpUser.gender` |
| `UserStatusEnum` | MP `IEnum<Integer>` | `SMALLINT` | `MpUser.status` |
| `OrderStateEnum` | MP `IEnum<String>` | `VARCHAR(32)` | `MpOrder.state` |

`EnumAndTypeHandlerDemo` 同时验证 `UserStatusEnum.parse(2)` 与 `GenderEnum.parse("MALE")` 的反查。

## 2. autoResultMap：自定义 TypeHandler 的必要开关

`MpUser` 与 `MpLog` 都声明了 `@TableName(value = "xxx", autoResultMap = true)`。

:::warning
只要字段用了 `@TableField(typeHandler = ...)`，实体就必须加 `@TableName(autoResultMap = true)`。否则 MP 不会为实体生成 resultMap，SQL 查出的 JSONB / JSON 列无法映射到字段，`tags`、`profileJson` 会是 null。
:::

这是 MP 与原生物理映射的分界：默认的 `resultType` 自动映射走不到自定义 handler，必须走 resultMap。

## 3. TypeHandler 三种注册方式

| 方式 | 写法 | 模块用法 | 风险 |
|---|---|---|---|
| 字段级（推荐） | `@TableField(typeHandler = Xxx.class)` | `MpUser.tags`、`MpUser.profileJson`、`MpLog.content` | 无，作用范围最小 |
| XML 局部 | `<result typeHandler="...">` | `MpUserMapper.xml` 的 `userResultMap` | 需与字段路径保持一致 |
| 全局扫描 | `type-handlers-package: com.jasper.mp.handler` | 模块**故意关闭** | 泛型处理器会被误注册 |

### 3.1 全局扫描的坑

`application.yml` 把 `type-handlers-package: com.jasper.mp.handler` 注释掉，并写明原因：全局扫描带参数化泛型（`List<String>` / `Map<...>`）的 TypeHandler，MyBatis 可能把它误注册为 `Object` 的默认处理器，导致 BIGINT/INT 列也被当 JSON 解析。

`AdvancedTopicDemo` 补充了解法：**全局扫描的处理器必须配 `@MappedTypes` 限定类型范围**，否则 `List<String>` / `Map<K,V>` 这类参数化泛型在运行时擦除成 raw 类型，被注册成 `Object` 的默认处理器，普通数值列也会被当 JSON 解析。字段级和 XML 局部指定没有这个问题，所以本模块选这两种。

## 4. PgJsonbListTypeHandler：PGobject 而非 setString

`MpUser.tags` 是 JSONB 列，用自定义处理器：

```java
@TableField(typeHandler = PgJsonbListTypeHandler.class)
private List<String> tags;
```

内置的 `JacksonTypeHandler` 写入时调用 `ps.setString`，PG 会报：

```text
column "tags" is of type jsonb but expression is of type character varying
```

两种解法：JDBC URL 加 `?stringtype=unspecified`，或用 `PGobject` 显式声明类型。本模块采用后者：

```java
// handler/PgJsonbListTypeHandler.java
@Override
public void setNonNullParameter(PreparedStatement ps, int i, List<String> parameter, JdbcType jdbcType)
        throws SQLException {
    PGobject jsonb = new PGobject();
    jsonb.setType("jsonb");
    jsonb.setValue(toJson(parameter));
    ps.setObject(i, jsonb);
}
```

读取侧统一走 `MAPPER.readValue(json, LIST_TYPE)`，空串或 blank 返回 `List.of()` 而不是 null。

:::tip
`MpUser.profileJson` 用的是内置 `JacksonTypeHandler`，但列类型是 `TEXT` 而非 `JSONB`——这正是为了避开 setString 的类型不匹配。要在 JSONB 列上存 Map，应仿照 `PgJsonbListTypeHandler` 自建处理器。
:::

## 5. PgMapJsonTypeHandler 与 TrimStringTypeHandler

### 5.1 手写 resultMap 用的 PgMapJsonTypeHandler

`MpUserMapper.xml` 的 resultMap 用 `<result column="profile_json" property="profileJson" typeHandler="com.jasper.mp.handler.PgMapJsonTypeHandler" />` 显式指定。

`PgMapJsonTypeHandler` 是零依赖、无参构造的可直接声明实现：内置 `JacksonTypeHandler` 需要 MyBatis 传入 `javaType` / `Field` 才能实例化，在手写 resultMap 里容易踩坑。它用 `ps.setString` 写入，配合 `TEXT` 列。

### 5.2 最简单的 TrimStringTypeHandler

`TrimStringTypeHandler` 在 `setNonNullParameter` 里调用 `ps.setString(i, parameter.trim())`，读取侧同样 trim。`MpLog.content` 用它，`EnumAndTypeHandlerDemo` 把 `"  demo_trim_1  "` 写入后回查得到去空格的值。这类处理器适合加解密、脱敏、加前缀等 JDBC 边界统一处理。

## 6. 避坑表

| 现象 | 原因 | 对策 |
|---|---|---|
| `tags` 读出来恒为 null | 实体没加 `autoResultMap = true` | 加上开关 |
| JSONB 列报 `character varying` 类型不匹配 | 用了 `setString` | 用 `PGobject`，或 URL 加 `stringtype=unspecified` |
| 全局扫描后数值列解析成 JSON | 泛型处理器被注册为 Object 默认处理器 | 改用字段级指定，或加 `@MappedTypes` 限定 |
| 手写 resultMap 里 JacksonTypeHandler 实例化失败 | 缺 `javaType` / `Field` | 用无参构造的自定义处理器 |
| 枚举改名后历史数据读不出 | 默认按 `name()` 存取 | 用 `IEnum` / `@EnumValue` 存稳定 code |

与原生 MyBatis 的 TypeHandler 对照见 [MyBatis 系列](../../mybatis/index.md)，枚举字段策略见 [全局配置](../01-basics/03-global-configuration.md)。

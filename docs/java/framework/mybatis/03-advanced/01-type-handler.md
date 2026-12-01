# 类型处理器（TypeHandler）

TypeHandler 负责 Java 类型与 JDBC 类型的双向转换：写参数时 `setParameter()`，读结果时 `getResult()`。示例来自 `java-lab` 的 `com.jasper.mb.typehandler` 包。

![TypeHandler 类图](./assets/type-handler.svg)

<details>
<summary>查看 PlantUML 源码</summary>

完整源码见 [type-handler.puml](./assets/type-handler.puml)。

</details>

## 1. 模块中的三类处理器

| 处理器 | 处理类型 | 注册方式 | 作用 |
|---|---|---|---|
| `UserStatusCodeHandler` | `UserStatus` 枚举 | 全局（扫 `typehandler.auto`） | 用业务 code `A/D/L` 与库互转 |
| `TrimStringTypeHandler` | `String` | 局部 `typeHandler=` | 读写时 trim 字符串 |
| `EncryptStringTypeHandler` | `String` | 局部 `typeHandler=` | 库里存密文，内存里是明文 |
| `JsonListTypeHandler` | `List<String>` | 局部 `typeHandler=` | `tags` JSON 数组列 |
| `JsonMapTypeHandler` | `Map<String,Object>` | 局部 `typeHandler=` | `profile` JSON 对象列 |

关键设计：**只把类型明确的 `UserStatus` 处理器全局注册**。`String/List/Map` 这类处理器一旦全局注册会污染所有同类型字段，所以只在 `resultMap` 或 `#{...,typeHandler=}` 上局部指定。

## 2. 内置处理器

MyBatis 为常见类型提供默认实现：`StringTypeHandler`、`IntegerTypeHandler`、`LongTypeHandler`、`DateTypeHandler`、`BigDecimalTypeHandler`、`BooleanTypeHandler`、`EnumTypeHandler` 等。

注册信息保存在 `TypeHandlerRegistry`：

- `JAVA_TYPE_HANDLER_MAP`：Java 类型 → JdbcType → TypeHandler
- 未指定 JdbcType 时用默认映射
- 优先级：参数/字段显式指定 > 局部 `resultMap` > 全局注册表

## 3. 枚举处理

| 处理器 | 存储形式 | 特点 |
|---|---|---|
| `EnumTypeHandler`（默认） | 枚举 `name()`，如 `ACTIVE` | 可读性好，改名需同步数据 |
| `EnumOrdinalTypeHandler` | 枚举序号 `0/1/2` | 紧凑，但调整声明顺序会导致历史数据全错，**生产禁用** |
| 自定义 `UserStatusCodeHandler` | 业务 code `A/D/L` | 兼顾可读与稳定，模块采用 |

工程规范：枚举尽量实现 common 工程的 `IEnum<T>` 接口（`getCode()` / `getDesc()`），配合 `IEnum.parseOf()` 做反序列化。模块里的 `UserStatus` 目前提供 `getCode()` 与 `of(code)`，语义一致；新写的枚举按规范实现 `IEnum`。

全局替换默认处理器：

```xml
<settings>
    <setting name="defaultEnumTypeHandler" value="com.jasper.mb.typehandler.auto.UserStatusCodeHandler"/>
</settings>
```

## 4. 全局注册：业务枚举处理器

```java
@MappedTypes(UserStatus.class)
@MappedJdbcTypes(value = {JdbcType.VARCHAR, JdbcType.CHAR}, includeNullJdbcType = true)
public class UserStatusCodeHandler extends BaseTypeHandler<UserStatus> {

    @Override
    public void setNonNullParameter(PreparedStatement ps, int i, UserStatus parameter, JdbcType jdbcType)
            throws SQLException {
        ps.setString(i, parameter.getCode());
    }

    @Override
    public UserStatus getNullableResult(ResultSet rs, String columnName) throws SQLException {
        return toStatus(rs.getString(columnName));
    }

    // getNullableResult(ResultSet, int) / getNullableResult(CallableStatement, int) 同理

    private UserStatus toStatus(String code) {
        return code == null ? null : UserStatus.of(code);
    }
}
```

`includeNullJdbcType = true` 很关键：让 `#{stateCd}` 这种没写 `jdbcType` 的参数也能命中该 handler。

注册：

```xml
<typeHandlers>
    <package name="com.jasper.mb.typehandler.auto"/>
</typeHandlers>
```

`auto` 子包只放全局安全的处理器，避免 `<package>` 扫描把 `String/List/Map` 处理器也注册进去。

## 5. 局部注册：JSON 数组处理器

```java
public class JsonListTypeHandler extends BaseTypeHandler<List<String>> {

    private static final String SERIALIZE_ERROR = "序列化 List<String> 失败";
    private static final String DESERIALIZE_ERROR = "反序列化 JSON 数组失败: ";
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final TypeReference<List<String>> TYPE = new TypeReference<>() { };

    @Override
    public void setNonNullParameter(PreparedStatement ps, int i, List<String> parameter, JdbcType jdbcType)
            throws SQLException {
        try {
            ps.setString(i, MAPPER.writeValueAsString(parameter));
        } catch (JsonProcessingException ex) {
            throw new SQLException(SERIALIZE_ERROR, ex);
        }
    }

    @Override
    public List<String> getNullableResult(ResultSet rs, String columnName) throws SQLException {
        return parse(rs.getString(columnName));
    }

    private List<String> parse(String json) throws SQLException {
        if (json == null || json.isBlank()) {
            return null;
        }
        try {
            return MAPPER.readValue(json, TYPE);
        } catch (JsonProcessingException ex) {
            throw new SQLException(DESERIALIZE_ERROR + json, ex);
        }
    }
}
```

- `ObjectMapper` 线程安全，可静态复用。
- Jackson 抛的是 `IOException` 子类，必须包装成 `SQLException` 才能从 TypeHandler 方法签名抛出。

## 6. 使用方式

```xml
<!-- 结果映射中局部指定 -->
<resultMap id="userFullResult" type="User">
    <result property="nickName" column="nick_name"
            typeHandler="com.jasper.mb.typehandler.TrimStringTypeHandler"/>
    <result property="secret" column="secret"
            typeHandler="com.jasper.mb.typehandler.EncryptStringTypeHandler"/>
    <result property="tags" column="tags"
            typeHandler="com.jasper.mb.typehandler.JsonListTypeHandler"/>
</resultMap>

<!-- 参数中局部指定（写入侧） -->
<update id="updateNickName">
    UPDATE mb_user SET nick_name = #{nickName,typeHandler=com.jasper.mb.typehandler.TrimStringTypeHandler}
    WHERE id = #{id}
</update>
```

因为 `User.tags` 只在这条 `resultMap` 上配 handler，用 `selectById`（`resultType=User`）查询时 `tags` 仍为 `null`——这是模块故意设计的对比案例。要拿到 JSON 字段必须用 `selectDetailById`。

## 7. 排查技巧

- 写入后数据库值异常：检查 `setNonNullParameter` 是否被调用、`jdbcType` 是否匹配。
- 读出字段为 `null`：检查是否走了带 handler 的 `resultMap`、`callSettersOnNulls`、列名是否匹配。
- 处理器未生效：确认注册方式与 `@MappedTypes` 匹配；XML 中显式指定最稳妥。

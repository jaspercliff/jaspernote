# 注解开发

注解适合简单的单表 CRUD；复杂 SQL、动态条件、嵌套结果映射仍推荐 XML。两种方式可以混用。示例来自 `java-lab` 的 `mapper/annotation/` 与 `mapper/provider/` 包。

## 1. 常用注解

| 注解 | 对应 XML | 模块位置 |
|---|---|---|
| `@Select` / `@Insert` / `@Update` / `@Delete` | CRUD 标签 | `AnnotationMapper`、`AnnotationCrudMapper` |
| `@Results` / `@Result` / `@ResultMap` | `<resultMap>` / `<result>` | `AnnotationMapper.selectById` |
| `@One` / `@Many` | `<association>` / `<collection>` | `selectWithDept`、`selectWithRoles` |
| `@ConstructorArgs` / `@Arg` | `<constructor>` | `selectBriefs` |
| `@TypeDiscriminator` / `@Case` | `<discriminator>` | `selectByDiscriminator` |
| `@Options` / `@SelectKey` / `@Flush` | 语句属性 / `<selectKey>` | `AnnotationCrudMapper` |
| `@SelectProvider` 等 | Java 生成 SQL | `ProviderMapper` + `UserSqlProvider` |
| `@CacheNamespace` / `@CacheNamespaceRef` | `<cache>` / `<cache-ref>` | 注解 Mapper 与写操作 Mapper 共享缓存 |

```java
@CacheNamespace(implementation = PerpetualCache.class,
        eviction = LruCache.class,
        flushInterval = 60_000L,
        size = 256,
        readWrite = false)
public interface AnnotationMapper {

    @Select("SELECT id, user_name, nick_name, state_cd, gender_cd, gender_no "
            + "FROM mb_user WHERE id = #{id}")
    @Results(id = "annotationUserMap", value = {
            @Result(id = true, property = "id", column = "id"),
            @Result(property = "userName", column = "user_name"),
            @Result(property = "stateCd", column = "state_cd"),
            @Result(property = "genderOrdinal", column = "gender_no",
                    typeHandler = EnumOrdinalTypeHandler.class)
    })
    User selectById(Long id);

    @Select("SELECT id, user_name, nick_name FROM mb_user ORDER BY id")
    @ResultMap("annotationUserMap")
    List<User> selectAll();
}
```

:::warning 不要重复注册
用 `<mapper class="...">` 注册的纯注解接口不要再配同名 XML，否则 statement id 冲突。模块的 `AnnotationMapper` 就刻意没有 XML。
:::

## 2. 注解中的动态 SQL：`<script>`

```java
@Select("<script>"
        + "SELECT id, user_name, nick_name FROM mb_user "
        + "WHERE id IN <foreach collection='ids' item='i' open='(' separator=',' close=')'>"
        + "#{i}</foreach>"
        + "</script>")
@MapKey("id")
Map<Long, Map<String, Object>> selectMapByIds(@Param("ids") List<Long> ids);
```

`@MapKey("id")` 把 `List` 按指定列转成 `Map`。条件复杂时改用 Provider 类更清晰。

## 3. Provider 类生成 SQL

```java
public class UserSqlProvider {

    public String selectByCondition(UserQuery query) {
        return new SQL() {{
            SELECT("id, user_name, nick_name, state_cd, salary");
            FROM("mb_user");
            if (query.getUserName() != null && !query.getUserName().isEmpty()) {
                WHERE("user_name LIKE CONCAT('%', #{userName}, '%')");
            }
            if (query.getMinSalary() != null) {
                WHERE("salary >= #{minSalary}");
            }
            ORDER_BY("id");
        }}.toString();
    }

    /** 多个 @Param 会被打包成 ParamMap，Provider 方法声明 Map 参数接收。 */
    public String updateNickName(Map<String, Object> params) {
        return "UPDATE mb_user SET nick_name = #{nickName} WHERE id = #{id}";
    }
}
```

```java
public interface ProviderMapper {

    @SelectProvider(type = UserSqlProvider.class, method = "selectByCondition")
    List<User> selectByCondition(UserQuery query);

    @UpdateProvider(type = UserSqlProvider.class, method = "updateNickName")
    int updateNickName(@Param("id") Long id, @Param("nickName") String nickName);
}
```

要点：

1. `SQL` 是 MyBatis 自带构造器，`#{...}` 原样保留，由后续参数映射处理；不要手工拼参数值。
2. 单参数 Provider 方法声明同类型；多个 `@Param` 声明 `Map<String, Object>`；无参数方法零参数。
3. Provider 也可以返回 `<script>` 字符串，继续走动态标签解析。

## 4. 关联映射与鉴别器

```java
@Select("SELECT id, user_name, dept_id FROM mb_user WHERE id = #{id}")
@Results({
        @Result(id = true, property = "id", column = "id"),
        @Result(property = "dept", column = "dept_id",
                one = @One(select = "selectDeptById"))
})
User selectWithDept(Long id);
```

- `@One` / `@Many` 本质都是嵌套 select，默认立即加载；要懒加载需 `fetchType = FETCH_TYPE.LAZY` + 全局 `lazyLoadingEnabled=true`。
- `@Results(id = "...")` 只在当前 namespace 内可见，跨 namespace 引用要写全名。
- `@TypeDiscriminator` / `@Case` 按列值映射到不同子类（模块中 `kind=VIP → VipUser`）。

## 5. 写操作注解

```java
@CacheNamespaceRef(name = "com.jasper.mb.mapper.annotation.AnnotationMapper")
public interface AnnotationCrudMapper {

    @Insert("INSERT INTO mb_user(user_name, pwd, state_cd, created_at) "
            + "VALUES (#{userName}, #{pwd}, #{stateCd}, CURRENT_TIMESTAMP)")
    @Options(useGeneratedKeys = true, keyProperty = "id", keyColumn = "id")
    int insertWithOptions(User user);

    @SelectKey(statement = "SELECT nextval('mb_user_seq')", keyProperty = "id",
            before = true, resultType = Long.class)
    int insertWithSelectKey(User user);

    @Flush
    List<BatchResult> flush();
}
```

`@CacheNamespaceRef` 让两个接口共享同一 namespace 的二级缓存；本 namespace 的写操作会清空共享缓存。

## 6. 与 XML 的关系

```mermaid
flowchart TD
    A["Mapper 接口"] --> B{"XML 中存在<br/>同名 statement?"}
    B -->|是| C["使用 XML SQL<br/>注解被忽略"]
    B -->|否| D["使用注解 SQL"]
    C --> E["MappedStatement"]
    D --> E
```

## 7. 什么时候用注解

- 适合：SQL 固定、字段少、无嵌套结果的简单 CRUD。
- 不适合：多表关联、动态条件复杂、需要 `<sql>` 复用、需要精细的 `resultMap`。
- 团队约定：统一风格比「炫技」重要；模块里 XML 型 `UserMapper` 与注解型 `AnnotationMapper` 按用途明确分开。

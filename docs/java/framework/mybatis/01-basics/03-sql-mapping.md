# SQL 映射文件

映射文件是 MyBatis 的核心：把 Mapper 方法与 SQL 绑定，并完成参数绑定和结果映射。示例来自 `java-lab` 的 `mapper/UserMapper.xml`。

## 1. 整体结构

```mermaid
flowchart LR
    A["UserMapper.selectById(1L)"] --> B["namespace + id<br/>定位 MappedStatement"]
    B --> C["动态 SQL 解析<br/>OGNL 求值"]
    C --> D["#{ } 参数绑定<br/>PreparedStatement"]
    D --> E["执行 JDBC"]
    E --> F["resultType / resultMap<br/>结果映射"]
    F --> G["User 对象"]
```

```xml
<mapper namespace="com.jasper.mb.mapper.UserMapper">

    <sql id="userColumns">id, dept_id, user_name, state_cd</sql>

    <select id="selectById" resultType="User">
        SELECT <include refid="userColumns"/> FROM mb_user WHERE id = #{id}
    </select>

</mapper>
```

- `namespace` 必须是 Mapper 接口全限定名。
- `id` 与接口方法名一一对应；`namespace + id` 唯一确定一条 `MappedStatement`。
- Mapper XML 子元素顺序：`cache/cache-ref → resultMap* → sql* → insert* → update* → delete* → select*`。

## 2. 增删改查标签

| 标签 | 关键属性 | 模块示例 |
|---|---|---|
| `<select>` | `resultType` / `resultMap`、`useCache`、`flushCache`、`fetchSize` | `selectById`、`streamAll` |
| `<insert>` | `useGeneratedKeys`、`keyProperty`、`keyColumn` | `insert`、`insertWithSelectKey` |
| `<update>` | `flushCache`、`statementType` | `updateSelective`、`callBumpSalary` |
| `<delete>` | `flushCache` | `deleteByIds` |
| `<sql>` / `<include>` | `id`、`refid`、`property` | `userColumnsAliased` |
| `<selectKey>` | `order`、`keyProperty`、`resultType` | PG 序列 `nextval('mb_user_seq')` |

`parameterType` 可以省略，MyBatis 由接口方法签名推断；写了反而容易在改签名后忘记同步。

## 3. `#{}` 与 `${}`（高频考点）

| 对比项 | `#{ }` | `${ }` |
|---|---|---|
| SQL 处理 | 占位符 `?`，预编译 | 字符串直接拼接 |
| 防注入 | 安全 | 有注入风险 |
| 类型转换 | 自动（TypeHandler） | 无 |
| 模块场景 | `WHERE id = #{id}` | `ORDER BY ${orderBy}` |

```xml
<!-- 模块：selectByRawOrder，orderBy 必须是白名单列名 -->
<select id="selectByRawOrder" resultType="User">
    SELECT id, user_name, salary FROM mb_user ORDER BY ${orderBy}
</select>
```

[DANGER] 安全红线
`${}` 只能用于开发者可完全控制的元数据。模块的 `UserQuery.orderBy` 由调用方传入，因此调用前必须校验白名单（如只允许 `id`、`user_name`、`salary`），不能直接暴露给用户自由输入。


原理：`#{id}` 被解析为 `?`，参数值由 `PreparedStatement.setXxx()` 绑定；`${orderBy}` 在 SQL 解析阶段就替换成文本。

## 4. 参数传递

### 4.1 单参数

```java
User selectById(Long id);
```

```xml
<select id="selectById" parameterType="long" resultType="User">
    SELECT <include refid="userColumns"/> FROM mb_user WHERE id = #{id}
</select>
```

单参数未加 `@Param` 时占位符名字不参与匹配（按位置取值），但仍建议写参数名便于阅读。

### 4.2 多参数：必须加 `@Param`

```java
int updateNickName(@Param("id") Long id, @Param("nickName") String nickName);
```

```xml
<update id="updateNickName">
    UPDATE mb_user SET nick_name = #{nickName} WHERE id = #{id}
</update>
```

不加 `@Param` 时只能用 `arg0/param1`、`arg1/param2`，方法参数改名后会静默失效。模块统一使用 `@Param`，因为编译未开启 `-parameters`。

### 4.3 POJO / Map 参数

```java
int insert(User user);
int insertWithMap(Map<String, Object> map);
```

- POJO：`#{userName}` 调用 `getUserName()`；嵌套属性用 `#{dept.deptName}`。
- Map：`#{key}` 直接取 key；没有 Java 类型信息时建议补 `jdbcType`，模块写法：`#{id,jdbcType=BIGINT}`。
- 混合传参（对象 + 标量）：全部加 `@Param`，用 `#{u.userName}`、`#{type}` 取值。

### 4.4 集合与数组

| 参数类型 | `foreach collection` 可用名 |
|---|---|
| `List` | `list` / `collection`；`@Param("ids")` 后用 `ids` |
| `Set` | `collection` |
| 数组 | `array` / `collection` |

模块写法：`List<User> selectByForeachIds(@Param("ids") List<Long> ids)`，XML 用 `<foreach collection="ids" item="i">`。

## 5. 结果映射

### 5.1 resultType：自动映射

```xml
<select id="selectById" resultType="User">
    SELECT id, dept_id, user_name, state_cd FROM mb_user WHERE id = #{id}
</select>
```

`User.stateCd` 是 `UserStatus` 枚举，靠全局注册的 `UserStatusCodeHandler` 自动解析；`tags/profile` 没有全局 handler，自动映射会静默跳过，必须走显式 `resultMap`。

### 5.2 resultMap：显式映射

```xml
<resultMap id="userFullResult" type="User" autoMapping="true">
    <id property="id" column="id"/>
    <result property="nickName" column="nick_name"
            typeHandler="com.jasper.mb.typehandler.TrimStringTypeHandler"/>
    <result property="secret" column="secret"
            typeHandler="com.jasper.mb.typehandler.EncryptStringTypeHandler"/>
    <result property="genderOrdinal" column="gender_no"
            typeHandler="org.apache.ibatis.type.EnumOrdinalTypeHandler"/>
    <result property="tags" column="tags"
            typeHandler="com.jasper.mb.typehandler.JsonListTypeHandler"/>
    <result property="profile" column="profile"
            typeHandler="com.jasper.mb.typehandler.JsonMapTypeHandler"/>
</resultMap>
```

- `<id>` 标识主键，参与缓存 key 与嵌套结果的对象合并，不能省略。
- 字段类型不一致、需要 TypeHandler、需要嵌套映射时必须使用 `resultMap`。
- 关联映射见 [结果映射详解](../03-advanced/02-result-mapping.md)。

## 6. SQL 片段复用

```xml
<sql id="userColumnsAliased">
    ${alias}.id, ${alias}.dept_id, ${alias}.user_name
</sql>

<select id="selectAll" resultType="User">
    SELECT <include refid="userColumnsAliased">
        <property name="alias" value="u"/>
    </include>
    FROM mb_user u ORDER BY u.id
</select>
```

`<include><property>` 给片段内的 `${alias}` 注入值，是官方支持的模板化写法，不要和用户输入混在一起。

## 7. 主键回填

```xml
<!-- PG identity：useGeneratedKeys 走 JDBC getGeneratedKeys() -->
<insert id="insert" useGeneratedKeys="true" keyProperty="id" keyColumn="id">
    INSERT INTO mb_user(user_name, pwd, state_cd, created_at)
    VALUES (#{userName}, #{pwd}, #{stateCd}, CURRENT_TIMESTAMP)
</insert>

<!-- PG 序列：order="BEFORE" 先取号再插入 -->
<insert id="insertWithSelectKey">
    <selectKey keyProperty="id" resultType="long" order="BEFORE">
        SELECT nextval('mb_user_seq')
    </selectKey>
    INSERT INTO mb_user(id, user_name, pwd, state_cd, created_at)
    VALUES (#{id}, #{userName}, #{pwd}, #{stateCd}, CURRENT_TIMESTAMP)
</insert>
```

坑：

1. `order="AFTER"` + `LAST_INSERT_ID()` 是 MySQL 写法，PG 下要用 `BEFORE + nextval`。
2. 多参数 `@Param("u")` 时 `keyProperty` 必须写成 `u.id`，否则回填找不到属性。

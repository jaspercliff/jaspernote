# 动态 SQL

MyBatis 使用 OGNL 表达式在 SQL 解析阶段判断条件、拼接片段。示例来自 `java-lab` 的 `UserQuery`、`UserMapper.selectByCondition` 与对应 XML。

## 1. 标签总览

| 标签 | 作用 | 模块示例 |
|---|---|---|
| `<if>` | 条件成立才拼接 | `userName != null` |
| `<choose> / <when> / <otherwise>` | 多选一，类似 `switch` | `onlyActive` 三分支 |
| `<where>` | 拼接 `WHERE`，自动去掉开头 `AND/OR` | `selectByCondition` |
| `<set>` | 拼接 `SET`，自动去掉结尾逗号 | `updateSelective` |
| `<trim>` | 自定义前后缀裁剪 | `insertSelective` |
| `<foreach>` | 遍历集合 | `deptIds` 做 `IN` 查询 |
| `<bind>` | 定义上下文变量 | `pattern` 模糊匹配 |

查询条件对象：

```java
@Data
public class UserQuery {
    private String userName;
    private String stateCd;
    private BigDecimal minSalary;
    private BigDecimal maxSalary;
    private List<Long> deptIds;
    private String keyword;
    private Boolean onlyActive;
    private String orderBy;              // 白名单列名
    private Map<String, Object> extra;   // foreach 遍历 Map
}
```

## 2. if + where

```xml
<sql id="activeOnly">del_flag = 0</sql>

<select id="selectByCondition" parameterType="UserQuery" resultType="User">
    SELECT id, user_name, salary FROM mb_user u
    <where>
        <include refid="activeOnly"/>
        <if test="userName != null and userName != ''">
            AND u.user_name LIKE CONCAT('%', #{userName}, '%')
        </if>
        <if test="minSalary != null">AND u.salary &gt;= #{minSalary}</if>
        <if test="maxSalary != null">AND u.salary &lt;= #{maxSalary}</if>
    </where>
</select>
```

`<where>` 只去掉开头多余的 `AND`、`OR`，不会处理结尾。别再写 `WHERE 1=1`，索引优化器不友好且可读性差。

## 3. choose：多选一

```xml
<select id="selectByChoose" parameterType="UserQuery" resultType="User">
    SELECT id, user_name FROM mb_user
    <where>
        <choose>
            <when test="onlyActive != null and onlyActive">AND state_cd = 'A'</when>
            <when test="stateCd != null">AND state_cd = #{stateCd}</when>
            <otherwise>AND del_flag = 0</otherwise>
        </choose>
    </where>
    ORDER BY id
</select>
```

只要一个 `<when>` 命中，其余分支都不拼接；都不命中才走 `<otherwise>`。

## 4. set：选择性更新

```xml
<update id="updateSelective" parameterType="User">
    UPDATE mb_user
    <set>
        <if test="userName != null">user_name = #{userName},</if>
        <if test="nickName != null">nick_name = #{nickName},</if>
        <if test="email != null">email = #{email},</if>
        updated_at = CURRENT_TIMESTAMP
    </set>
    WHERE id = #{id}
</update>
```

`<set>` 自动生成 `SET` 并去掉末尾逗号。若所有可选条件都不成立，只剩常量列时 SQL 仍合法；若连常量列都没有，MyBatis 会报错，业务层要先校验「至少更新一个字段」。

## 5. trim：自定义裁剪

```xml
<!-- 插入时的可选列：等价于 <set> 的写入版 -->
<insert id="insertSelective" useGeneratedKeys="true" keyProperty="id">
    INSERT INTO mb_user
    <trim prefix="(" suffix=")" suffixOverrides=",">
        <if test="userName != null">user_name,</if>
        <if test="email != null">email,</if>
        created_at,
    </trim>
    <trim prefix="VALUES (" suffix=")" suffixOverrides=",">
        <if test="userName != null">#{userName},</if>
        <if test="email != null">#{email},</if>
        CURRENT_TIMESTAMP,
    </trim>
</insert>
```

- `prefix` / `suffix`：在片段首尾追加文本。
- `prefixOverrides` / `suffixOverrides`：按顺序去掉匹配的文本（注意包含空格）。

`<where>` 和 `<set>` 本质就是预置好参数的 `<trim>`。

## 6. foreach：IN 查询

```xml
<select id="selectByForeachIds" resultType="User">
    SELECT id, user_name FROM mb_user
    <where>
        <foreach collection="ids" item="i" open="id IN (" separator="," close=")">
            #{i}
        </foreach>
    </where>
    ORDER BY id
</select>
```

| 属性 | 说明 |
|---|---|
| `collection` | `ids`（`@Param` 命名）/ `list` / `array` |
| `item` | 元素别名 |
| `index` | 下标；遍历 Map 时为 key |
| `open` / `close` / `separator` | 整体前后缀与分隔符 |
| `nullable` | 集合为 `null` 时是否保留空 `IN ()`，默认 `false` |

模块还在 `selectByCondition` 中用 `choose + foreach` 处理 `deptIds`：非空走 `IN`，为空则退化成 `dept_id IS NOT NULL`。

:::warning 大批量插入
`VALUES (...),(...)` 拼超大 SQL 会触发包大小和数据库 SQL 长度限制。真正的大批量写入应使用 `ExecutorType.BATCH` + `flushStatements()`，见 [批量操作](../03-advanced/03-batch.md)。
:::

## 7. bind：定义上下文变量

```xml
<bind name="pattern" value="'%' + (keyword == null ? '' : keyword) + '%'"/>
<if test="keyword != null and keyword != ''">
    AND (u.user_name LIKE #{pattern} OR u.nick_name LIKE #{pattern})
</if>
```

坑：OGNL 里 `'%' + keyword` 遇到 `keyword == null` 会抛 `Can't add values % , null`，必须先做空值兜底。这是模块注释里特别标注的线上事故点。

## 8. OGNL 判断的坑

| 写法 | 说明 |
|---|---|
| `test="minSalary != null"` | 数字类型只判空即可；再加 `!= ''` 会让 `0` 被 OGNL 误判过滤 |
| `test="stateCd == 'A'.toString()"` | 单字符 `'A'` 在 OGNL 中是 `char`，与 `String` 比较恒为 `false`；必须 `toString()` 或用双引号 |
| `test="onlyActive != null and onlyActive"` | `Boolean` 先判空再判真，避免 NPE |
| `test="deptIds != null and deptIds.size() > 0"` | 集合先判空再取 size |

> 动态 SQL 只是拼字符串，`#{}` 依然负责安全绑定；`${orderBy}` 只允许白名单列名。

# 自定义 SQL 与 XML

> 源码：`mapper/MpUserMapper.java`、`resources/mapper/MpUserMapper.xml`、`config/CustomSqlInjector.java`、`config/SelectAllMethod.java`、`demo/CustomSqlDemo.java`。原生 MyBatis 的标签与 `#{}` / `${}` 基础见 [SQL 映射文件](../../mybatis/01-basics/03-sql-mapping.md)。

## 1. 三种入口

```mermaid
flowchart LR
    A["继承 BaseMapper"] --> B["SqlInjector 启动期注入 20+ 通用方法"]
    C["@Select / @Update"] --> D["注解 Provider 解析 SQL"]
    E["同名接口方法 + XML"] --> F["namespace+id 定位 MappedStatement"]
    B --> G["MybatisPlusInterceptor 插件链"]
    D --> G
    F --> G
```

| 入口 | 写法 | 适用场景 |
|---|---|---|
| BaseMapper | 接口继承 `BaseMapper<MpUser>`，只声明不写 SQL | 单表通用 CRUD |
| 注解 SQL | `@Select` / `@Update` + `${ew.customSqlSegment}` | 短 SQL，配合 Wrapper |
| XML | 接口声明方法，XML 写 `<select>` 等 | 动态条件、resultMap、关联、分页 |

## 2. 注解 SQL 原文

`MpUserMapper.java` 原文节选：

```java
@Select("SELECT * FROM mp_user ${ew.customSqlSegment}")
List<MpUser> selectByWrapper(@Param(Constants.WRAPPER) Wrapper<MpUser> wrapper);

@Select("SELECT count(*) FROM mp_user WHERE age >= #{minAge} AND is_deleted = 0")
Long countByMinAge(@Param("minAge") int minAge);

@Update("UPDATE mp_user SET balance = balance + #{delta} WHERE id = #{id} AND is_deleted = 0")
int addBalance(@Param("id") Long id, @Param("delta") BigDecimal delta);
```

| 方法 | 关键点 |
|---|---|
| `selectByWrapper` | `#{ew.customSqlSegment}` 拼的是 Wrapper 生成的 `WHERE ...` 片段 |
| `countByMinAge` | 手写 SQL **必须自己写** `is_deleted = 0`，MP 不会追加 |
| `addBalance` | `balance = balance + #{delta}` 是数据库端原子加，避免读改写丢失 |

## 3. `${ew.customSqlSegment}` 与安全边界

`@Param(Constants.WRAPPER)` 把 Wrapper 按固定 key `ew` 放进参数映射，`${ew.customSqlSegment}` 在 SQL 解析阶段把 Wrapper 的 WHERE/ORDER 片段拼进语句；Wrapper 内部条件值仍是 `#{}` 参数化绑定。`${ew.customSqlSegmentNormal}` 则不带 `WHERE` 关键字。

| 对比 | `#{ew.xxx}` | `${ew.customSqlSegment}` |
|---|---|---|
| 处理 | `?` 占位符预编译 | 解析期字符串拼接 |
| 注入风险 | 无 | 有，仅用于 Wrapper 片段 |
| 片段内容 | 值 | `WHERE age >= ? ORDER BY id` 等 SQL 片段 |

:::warning `${}` 只能传受控片段
`${}` 是字符串替换，Wrapper 必须由服务端代码构造（如 `Wrappers.<MpUser>query().eq("username", "demo_sql_1")`），不能把用户输入当作 SQL 片段或列名拼进去。需要 `ORDER BY` 动态列名时走白名单，见 [条件构造器](../02-core/02-wrapper.md)。
:::

## 4. XML 骨架与 resultMap

`MpUserMapper.xml` 原文节选：

```xml
<mapper namespace="com.jasper.mp.mapper.MpUserMapper">
  <resultMap id="userResultMap" type="com.jasper.mp.entity.MpUser">
    <id column="id" property="id" />
    <result column="gender" property="gender" />
    <result column="tags" property="tags" typeHandler="com.jasper.mp.handler.PgJsonbListTypeHandler" />
    <result column="profile_json" property="profileJson"
            typeHandler="com.jasper.mp.handler.PgMapJsonTypeHandler" />
  </resultMap>
  <sql id="Base_Column_List"> id, username, nickname, tags, profile_json, version, is_deleted </sql>
</mapper>
```

- `namespace` 必须是 Mapper 接口全限定名；`namespace + id` 唯一定位 `MappedStatement`。
- JSONB / TEXT JSON 列必须显式 `typeHandler`，否则 `autoMapping` 静默跳过；字段级 `typeHandler` 与 XML 的 `<result typeHandler>` 二选一即可。
- XML 子元素顺序：`cache → resultMap → sql → insert → update → delete → select`。

## 5. 动态标签真实片段

原文节选：

```xml
<select id="selectUserByCondition" resultMap="userResultMap">
  SELECT <include refid="Base_Column_List" /> FROM mp_user
  <where> is_deleted = 0
    <if test="minAge != null"> AND age &gt;= #{minAge} </if>
    <if test="status != null"> AND status = #{status} </if>
  </where> ORDER BY id
</select>
<select id="selectUserByIds" resultMap="userResultMap">
  SELECT <include refid="Base_Column_List" /> FROM mp_user WHERE id IN
  <foreach collection="ids" item="item" open="(" separator="," close=")"> #{item} </foreach>
</select>
```

| 标签 | 本模块用法 | 注意 |
|---|---|---|
| `<where>` | 拼 `is_deleted = 0` 与可选条件 | 自动去首个 `AND`，条件全空时不留 `WHERE` |
| `<if>` | `minAge != null`、`status != null` | Integer 判空，别用 `!= ''` |
| `<foreach>` | `collection="ids"`，`@Param("ids")` 提供名字 | 未加 `@Param` 时只能用 `list` / `array` |
| `<sql>` + `<include>` | `Base_Column_List` 复用列清单 | 可配 `<property>` 注入 `${alias}` 模板变量 |

`selectUserOrders` 返回 `UserOrderVO`，用 `resultType` + 全局下划线转驼峰；`selectAgeStat` 用别名 `user_count` / `total_balance` 自动映射到 DTO。

## 6. 自定义分页

接口原文：

```java
Page<MpUser> selectUserPage(Page<MpUser> page, @Param(Constants.WRAPPER) Wrapper<MpUser> wrapper);
```
XML 原文：
```xml
<select id="selectUserPage" resultMap="userResultMap">
  SELECT <include refid="Base_Column_List" /> FROM mp_user ${ew.customSqlSegment}
</select>
```

首个参数是 `IPage` 实现即被 `PaginationInnerInterceptor` 拦截：先 `count` 再改写 SQL 追加 `LIMIT / OFFSET`，见 [分页](../03-advanced/04-pagination.md)。

:::tip count SQL
分页插件会对原 SQL 做 count 查询；复杂关联/分组可用 `page.setOptimizeCountSql(false)` 或自定义 count 方法，避免优化后统计错误。
:::

## 7. 手写 SQL 的绕过行为

| 能力 | BaseMapper / Wrapper | 注解 / XML 手写 SQL |
|---|---|---|
| 逻辑删除 `@TableLogic` | 自动追加 `is_deleted = 0` | 不追加，要自己写 |
| 乐观锁 `@Version` | `updateById` 自动带 version | 不维护 version |
| 多租户 / 数据权限 | 插件改写 | 插件仍可能改写，但手写 SQL 易漏条件 |
| 自动填充 | `MetaObjectHandler` 生效 | 不触发 |

`selectIncludingDeleted()` 正是利用这一点查已删除记录；注解的 `countByMinAge` 则显式写了 `is_deleted = 0`。`CustomSqlInjector` 注入的 `selectAllDemo` 也是静态 SQL，原文 `SelectAllMethod.java`：

```java
String sql = "SELECT " + tableInfo.getAllSqlSelect()
        + " FROM " + tableInfo.getTableName()
        + " WHERE " + tableInfo.getKeyColumn() + " > 0";
```

带 `WHERE id > 0` 恒真条件，既演示自定义方法又不被 `BlockAttackInnerInterceptor` 误判。`physicalDeleteDemo` 原文：

```xml
<delete id="physicalDeleteDemo"> DELETE FROM mp_user WHERE username LIKE CONCAT(#{prefix}, '%') </delete>
```

:::warning 防全表更新与删除
`BlockAttackInnerInterceptor` 拦截无 WHERE 或全表 UPDATE/DELETE。物理删除演示数据必须带 `WHERE`（如 `username LIKE CONCAT(#{prefix}, '%')`），不要写裸 `DELETE FROM mp_user`。
:::

## 8. 二级缓存状态

XML 头部注释里保留着 `<cache eviction="LRU" flushInterval="60000" size="512" readOnly="true"/>`，**当前处于注释状态**；虽然 `application.yml` 的 `cache-enabled: true` 已打开总开关，但该 namespace 并未启用二级缓存。开启方法和脏读风险见 [ActiveRecord 事务与缓存](04-active-record-transaction-and-cache.md)。

SQL 注入器原理见 [SQL 注入器](../02-core/04-sql-injector.md)，逻辑删除对比见 [乐观锁与逻辑删除](../03-advanced/02-optimistic-lock-and-logic-delete.md)。

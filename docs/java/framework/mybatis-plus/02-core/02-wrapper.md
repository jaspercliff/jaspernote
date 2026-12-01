# 条件构造器

> 示例源码：`dataAccess/mybatis-plus-demo` 的 `demo/WrapperDemo.java`、`build.gradle.kts`。原生动态 SQL 对照见 [MyBatis 系列](../../mybatis/index.md)。

## 1. Wrapper 家族与选型

![Wrapper 家族类图](./assets/wrapper-hierarchy.svg)

`Wrapper` 是条件片段顶层接口；`AbstractWrapper` 提供 `eq/ne/like/in/orderBy/...` 与片段缓存；查询侧多 `select`，更新侧多 `set/setSql`。

| 实现类 | 列名写法 | 典型场景 |
|---|---|---|
| `QueryWrapper<T>` | 字符串 `"age"` | 子查询、聚合、动态列名 |
| `LambdaQueryWrapper<T>` | 方法引用 `MpUser::getAge` | 业务查询首选：编译期校验、重命名安全 |
| `UpdateWrapper<T>` | 字符串列名 + `set/setSql` | 不传实体、纯条件更新 |
| `LambdaUpdateWrapper<T>` | 方法引用 + `setIncrBy` | 类型安全的条件更新 |
| `Wrappers.query/lambdaQuery/...` | 静态工厂 | 省去泛型样板代码 |

Demo 中两种写法都用：`Wrappers.lambdaQuery(MpUser.class).select(MpUser::getId, MpUser::getUsername, MpUser::getAge)` 与 `new QueryWrapper<MpUser>().select("id", "username", "age")`。

:::tip 实体也能当条件
`Wrappers.query(probe)` 把非空字段转成条件；`MpUser.nickname` 标了 `@TableField(condition = SqlCondition.LIKE)`，因此走 `LIKE` 而非 `=`。字段策略见 [实体注解](../01-basics/02-entity-annotations.md)。
:::

## 2. 比较、模糊、IN 与排序

`WrapperDemo` 的 Lambda 主链（多数方法返回 `Children`，可链式调用）：

```java
.eq(MpUser::getStatus, UserStatusEnum.NORMAL)
.ne(MpUser::getGender, "UNKNOWN")
.gt(MpUser::getAge, 18) // >
.ge(MpUser::getAge, 20) // >=
.between(MpUser::getAge, 18, 60)
.notBetween(MpUser::getAge, 90, 100)
.like(MpUser::getUsername, "demo_wrapper")
.likeLeft(MpUser::getEmail, "lab.dev") // %lab.dev
.likeRight(MpUser::getNickname, "演示") // 演示%
.in(MpUser::getId, List.of(w1.getId(), w2.getId()))
.isNotNull(MpUser::getEmail)
.orderBy(true, true, MpUser::getAge)
.orderByDesc(MpUser::getBalance)
.last(true, "limit 5");
```

| 方法族 | 生成片段 | 备注 |
|---|---|---|
| `eq/ne/gt/ge/lt/le` | `= / <> / > / >= / < / <=` | 值为 `null` 时需自行判空或用 `condition` |
| `between/notBetween` | `BETWEEN a AND b` | 闭区间 |
| `like/likeLeft/likeRight/notLike` | `LIKE %v% / %v / v%` | 不转义 `%`/`_` |
| `in/notIn` | `IN (?, ?)` | 参数是集合，空集合要短路 |
| `isNull/isNotNull` | `IS NULL / IS NOT NULL` | 无参数 |
| `orderBy/orderByDesc` | `ORDER BY col ASC/DESC` | 第一个布尔参数是 `condition` |

## 3. 子查询、分组与嵌套

字符串列名的 `QueryWrapper` 在子查询/聚合场景更灵活：

```java
QueryWrapper<MpUser> query =
        new QueryWrapper<MpUser>()
                .select("id", "username", "age")
                .inSql(true, "id", "select id from mp_user where age > 20")
                .eqSql(true, "age", "select max(age) from mp_user")
                .and(true, w -> w.gt("age", 18).or(true).lt("age", 60))
                .nested(true, w -> w.like("username", "demo_").or(true).like("nickname", "seed"))
                .func(StringUtils.isNotBlank(keyword), w -> w.like("nickname", keyword))
                .not(true, w -> w.eq("username", "not_exists_user"))
                .exists(true, "select 1 from mp_order o where o.user_id = mp_user.id")
                .orderBy(true, false, "id");
```

分组聚合用 `selectMaps` 承接非实体列：

```java
QueryWrapper<MpUser> group =
        new QueryWrapper<MpUser>()
                .select("status", "count(*) as cnt")
                .groupBy(true, "status")
                .having(true, "count(*) > {0}", 0)
                .orderBy(true, true, "status");
```

| 方法 | 作用 | 与 `and/or` 的差异 |
|---|---|---|
| `nested(condition, w -> ...)` | 加一层括号 `(...)` | 不自动带 `AND` 前缀 |
| `and/or(w -> ...)` | 用 `AND` / `OR` 连接括号组 | 自带连接词 |
| `not(w -> ...)` | `NOT (...)` | 整体取反 |
| `func(condition, w -> ...)` | 条件成立才执行回调 | 把可选逻辑内聚成一段 |
| `exists/notExists` | `EXISTS (子查询)` | 相关列需写全限定名 |
| `inSql/eqSql` | 右侧是子查询字符串 | 与 `in(Collection)` 区分 |

## 4. `condition` 布尔开关与 `allEq`

Wrapper 方法普遍有 `boolean condition` 重载：为 `false` 时该条件丢弃，等价于原生 MyBatis 的 `<if>`（`apply(true, ...)`、`orderBy(true, ...)`、`last(true, ...)`）。

`allEq` 把 Map 批量转成等值条件，第二参数 `null2IsNull` 决定 `null` 生成 `IS NULL` 还是被忽略：

```java
Map<String, Object> params = new HashMap<>();
params.put("status", 1);
params.put("gender", "MALE");
params.put("email", null);
QueryWrapper<MpUser> allEq = new QueryWrapper<MpUser>().allEq(params, true);
```

Lambda 版用 `Map<SFunction<MpUser, ?>, Object>`，还能传谓词只接收部分条目：`new LambdaQueryWrapper<MpUser>().allEq((column, value) -> "MALE".equals(value), params1, false)`，其中 `params1.put(MpUser::getStatus, 1)`。

:::warning 易错点
`allEq(params, false)` 的第二参数是 `null2IsNull`，`false` 表示**忽略** `null` 值；Demo 中日志文案沿用旧表述，以实际 SQL 为准。`query.clear()` 清空全部条件，可用于复用 Wrapper 对象。
:::

## 5. 更新条件：`set`、`setSql` 与原子自增

```java
userMapper.update(null, new UpdateWrapper<MpUser>()
        .set("nickname", "被 UpdateWrapper 修改")
        .setSql("email = lower(email)")
        .setIncrBy("balance", 5)
        .like("username", "demo_wrapper_"));
userMapper.update(null, new LambdaUpdateWrapper<MpUser>()
        .set(MpUser::getNickname, "被 LambdaUpdateWrapper 修改")
        .setDecrBy(MpUser::getAge, 1)
        .eq(MpUser::getId, w1.getId()));
```

| 方法 | SQL 效果 | 注意 |
|---|---|---|
| `set(col, val)` | `SET col = ?` | 第一个实体参数为 `null` 时用 Wrapper 的 set |
| `setSql(sql)` | 原样拼接片段 | **不受参数化保护** |
| `setIncrBy` / `setDecrBy` | `SET col = col ± ?` | 数据库端原子增减，见 [ActiveRecord 事务与缓存](../04-integration/04-active-record-transaction-and-cache.md) |
| `setEntity(entity)` | 按实体非空字段生成 set | 字段策略见 [自动填充与字段策略](../03-advanced/03-auto-fill-and-field-strategy.md) |

既传实体又传 Wrapper 时，`update(entity, wrapper)` 的 `SET` 来自实体、`WHERE` 来自 Wrapper；只传 Wrapper 必须自己写 `set`。

## 6. 安全边界：可信 SQL 与 `{0}` 占位符

Demo 末尾的原文约束：`apply/last/exists/inSql 只放可信 SQL 片段；外部输入一律用 {0} 占位符参数化，切勿字符串拼接（SQL 注入）`。

:::warning apply / last / exists / inSql / setSql
这些方法把字符串直接拼进 SQL。常量表名、固定子查询、写死的 `limit 5` 可用；用户输入一律不能拼。

```java
private static final String MIN_AGE_SQL = "age > {0}";
private static final String PAGE_SQL = "limit 5";

LambdaQueryWrapper<MpUser> safe = Wrappers.lambdaQuery(MpUser.class)
        .apply(MIN_AGE_SQL, minAge)   // 值走 #{} 参数绑定
        .last(PAGE_SQL);              // 可信常量才允许
```
:::

:::tip `${ew.customSqlSegment}`
注解/XML 自定义 SQL 引用 Wrapper 片段用的是 `${}` 拼接；它只拼 Wrapper 内部已参数化的片段，但 Wrapper 本身必须从受控代码构造，见 [自定义 SQL 与 XML](../04-integration/02-custom-sql-and-xml.md)。
:::

## 7. Lambda 方法引用与 `-parameters`

`MpUser::getAge` 在运行时是 `SerializedLambda`：MP 借方法名反推属性名，再查 `TableInfo` 得到列名。javac 默认不保留形参名，模块在 `build.gradle.kts` 显式开启：

```kotlin
tasks.withType<JavaCompile>().configureEach {
    options.compilerArgs.add("-parameters")
}
```

`LambdaQueryWrapper` 必须开启该参数，字符串列名的 `QueryWrapper` 不需要（但拼错只在运行期报错）；IDE 的 Lambda 调试信息不能替代编译参数。

:::warning 常见异常
报 `can not find lambda cache for this entity` 或列名解析为空，先查编译参数与 `@TableName` 是否生效；字段重命名时字符串列名不会编译报错，Lambda 会。
:::

## 8. 速查

| 诉求 | 方法 |
|---|---|
| 可选条件 | 任意方法的 `condition` 重载 / `func` |
| 批量等值 | `allEq(map, null2IsNull)` |
| 括号分组 | `nested` / `and(w -> ...)` / `or(w -> ...)` |
| 聚合后过滤 | `having("count(*) > {0}", n)` + `selectMaps` |

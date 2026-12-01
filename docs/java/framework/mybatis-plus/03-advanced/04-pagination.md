# 分页

MP 的分页是物理分页：插件拦截查询，按方言把 SQL 改写成 `LIMIT ... OFFSET ...`，并额外执行一条 count。示例取自 java-lab 的 `dataAccess/mybatis-plus-demo`。

> 源码：`config/MybatisPlusConfig.java`、`demo/PageDemo.java`、`mapper/MpUserMapper.java`、`mapper/MpUserMapper.xml`、`repository/IMpUserRepository.java`。3.5.9 起 SQL 解析类插件在独立的 `mybatis-plus-jsqlparser` 模块，需单独引依赖。

## 1. 配置原文

```java
// config/MybatisPlusConfig.java
PaginationInnerInterceptor pagination = new PaginationInnerInterceptor(DbType.POSTGRE_SQL);
pagination.setMaxLimit(500L);
pagination.setOverflow(true);
pagination.setOptimizeJoin(true);
interceptor.addInnerInterceptor(pagination);
```

| 配置 | 值 | 作用 |
|---|---|---|
| `DbType.POSTGRE_SQL` | 方言 | 生成 `LIMIT n OFFSET m`，而非 MySQL 的 `LIMIT m,n` |
| `maxLimit = 500L` | 单页上限 | 请求 `size=1000` 时被压到 500，防止拖垮数据库 |
| `overflow = true` | 超页回首页 | 请求第 9999 页时 `current` 回到 1 |
| `optimizeJoin = true` | count 优化 | count 时去掉不必要的 join |

:::warning
分页插件必须放在插件链**最后**：租户、动态表名、数据权限等改写类插件先行，否则 count 与 limit 会作用在改写前的 SQL 上。完整顺序见 [插件体系](../02-core/03-plugin-system.md)。
:::

## 2. 通用分页：selectPage 与 selectMapsPage

`PageDemo` 的两种基础用法：

```java
// 返回实体，自动 count
Page<MpUser> page = userMapper.selectPage(
        Page.of(1, 3),
        Wrappers.lambdaQuery(MpUser.class).orderByAsc(MpUser::getId));

// 返回 Map，适合只取部分列
Page<Map<String, Object>> mapPage = userMapper.selectMapsPage(
        new Page<>(1, 3),
        Wrappers.query(MpUser.class).orderByAsc("id"));
```

`Page` 携带的完整分页信息：

| 方法 | 含义 | 示例值 |
|---|---|---|
| `getCurrent()` | 当前页 | 1 |
| `getSize()` | 每页条数 | 3 |
| `getTotal()` | 总记录数 | 由 count 查询得到 |
| `getPages()` | 总页数 | `ceil(total / size)` |
| `getRecords()` | 当前页数据 | `List<MpUser>` |
| `hasNext()` | 是否有下一页 | `IRepository.page` 返回后强转 `Page` 可调用 |

`page.convert(MpUser::getUsername)` 把 `Page<MpUser>` 映射成 `Page<String>`，分页元数据原样保留，只转换 records。

## 3. Page.of 第三个参数：searchCount

```java
Page<MpUser> noCount = userMapper.selectPage(
        Page.of(1, 3, false), Wrappers.emptyWrapper());
```

`Page.of(current, size, searchCount)` 的第三个参数为 `false` 时跳过 count 查询。此时 `getTotal()` 返回 **0**，表示「未查询总数」，而不是「总数为 0」。

| 场景 | searchCount | 理由 |
|---|---|---|
| 后台管理列表要显示总页数 | true（默认） | 需要 total |
| 信息流下拉加载、只需 hasNext | false | 省一次 count，大数据量收益明显 |

:::tip
需要精确总数但想自定义 count SQL 时，用 `Page.setCountId("xxxCount")` 指定一个 count 语句的 id；不需要 count 优化时用 `setOptimizeCountSql(false)` 关闭。
:::

## 4. 排序与 XML 自定义分页

### 4.1 Page.addOrder

```java
Page<MpUser> ordered = Page.of(1, 3);
ordered.addOrder(OrderItem.desc("id"));
```

`Page` 上的排序项会追加到 SQL 的 `ORDER BY`。它与 Wrapper 的 `orderByAsc` 是两套入口，不要同时用在同一列上。

### 4.2 参数出现 IPage 即被拦截

`MpUserMapper` 声明：

```java
// 第一个参数是 IPage 即可被分页插件接管
Page<MpUser> selectUserPage(Page<MpUser> page,
        @Param(Constants.WRAPPER) Wrapper<MpUser> wrapper);
```

对应 XML 不用写 `LIMIT`，只需拼出完整查询：

```xml
<select id="selectUserPage" resultMap="userResultMap">
    SELECT <include refid="Base_Column_List"/>
    FROM mp_user ${ew.customSqlSegment}
</select>
```

插件识别到参数是 `IPage`，自动追加 `LIMIT ? OFFSET ?` 并执行 count。三个关键点：

1. `IPage` 参数必须是**第一个**。
2. SQL 里不要自己写 `LIMIT`，否则与插件追加的叠加。
3. `${ew.customSqlSegment}` 自带 `WHERE`，前面不要再加 `WHERE`。

## 5. 深分页优化

`LIMIT 1000000, 20` 需要扫描并丢弃前一百万行，越翻越慢。两种思路：

| 方案 | 做法 | 适用 |
|---|---|---|
| 游标分页 | `WHERE id < #{lastId} ORDER BY id DESC LIMIT #{size}` | 下拉加载、信息流，不跳页 |
| 延迟关联 | 先 `SELECT id` 走覆盖索引分页，再 `JOIN` 回表取行 | 必须跳页且排序字段有索引 |

游标分页要求排序字段唯一且有序（主键，或创建时间加主键），前端传上一页最后的游标值而不是页码。这与 MyBatis 原生的深分页方案一致，见 [MyBatis 系列](../../mybatis/index.md)。

## 6. 与原生方案对比

| 方案 | 分页位置 | 是否查总数 | 优点 | 缺点 |
|---|---|---|---|---|
| MyBatis `RowBounds` | 内存 | 不查 | 零 SQL 改动 | 查全量再截取，生产禁用 |
| 手写 `LIMIT/OFFSET` | SQL | 自行写 count | 完全可控 | 每个 Mapper 重复写 |
| PageHelper | 插件改写 | 自动 | 老项目常用 | ThreadLocal 参数需紧跟查询并清理 |
| MP `PaginationInnerInterceptor` | 插件改写 | 自动或可关 | 与 Wrapper、XML 无缝集成 | 需遵守插件顺序与 IPage 参数约束 |

`maxLimit` 是 MP 相比手写 SQL 的额外防线：即使前端传了超大 size，也会被压到上限。原生 `RowBounds` 与手写 LIMIT 没有任何保护。

自动填充和字段策略见 [自动填充与字段策略](03-auto-fill-and-field-strategy.md)，Wrapper 排序见 [条件构造器](../02-core/02-wrapper.md)。

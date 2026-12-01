# 分页

分页分两类：**内存分页**（查出全部再截取）和 **物理分页**（SQL 里加 `LIMIT`）。生产环境只用后者。示例来自 `java-lab` 的 `UserMapper`。

## 1. RowBounds：内存分页（不推荐）

```java
List<User> selectWithRowBounds(RowBounds rowBounds);
```

```java
mapper.selectWithRowBounds(new RowBounds(1, 2)); // 跳过 1 条，取 2 条
```

对应的 XML 不带 `LIMIT`：

```xml
<select id="selectWithRowBounds" resultType="User" fetchSize="100">
    SELECT <include refid="userColumns"/> FROM mb_user ORDER BY id
</select>
```

MyBatis 执行完整查询后，在内存中跳过 `offset` 条再取 `limit` 条。数据量大时慢且浪费内存。

:::danger
`RowBounds` 不是物理分页。看到有人把它当分页方案直接用在生产环境，要第一时间纠正。
:::

## 2. 物理分页：SQL 加 LIMIT

```xml
<select id="selectPage" resultType="User">
    SELECT id, user_name FROM mb_user
    WHERE del_flag = 0
    ORDER BY id DESC
    LIMIT #{offset}, #{pageSize}
</select>
```

手写的好处是 SQL 完全可控（可走覆盖索引、可优化 count）；缺点是每个 Mapper 都要写一遍。PG 中也可写 `LIMIT #{pageSize} OFFSET #{offset}`。

## 3. PageHelper

java-lab 的 mybatis 模块没有引入 PageHelper，分页演示走 `RowBounds` / Cursor / 物理 LIMIT。若项目使用插件式分页：

```java
PageHelper.startPage(pageNum, pageSize);
List<User> users = userMapper.selectAll();
PageInfo<User> page = new PageInfo<>(users);
```

原理：插件拦截 `Executor.query`，从 ThreadLocal 读取分页参数，按数据库方言改写 SQL 追加 `LIMIT`，并额外执行一条 `COUNT`。详见 [插件机制](../02-core/04-plugin.md)。

使用规范：

1. `startPage()` 后**紧跟**目标查询，中间不要有其他 Mapper 调用。
2. 异常分支调用 `PageHelper.clearPage()` 清理 ThreadLocal。
3. 有 `ORDER BY` 时确认插件不会覆盖排序。
4. 用 `PageInfo` 包装返回值，不要自己再分页一次。

## 4. 深分页优化

`LIMIT 1000000, 20` 需要数据库扫描并丢弃前 100 万行，越翻越慢。

```sql
-- 游标分页：基于上一页最大 id，适合下拉加载
SELECT id, user_name FROM mb_user
WHERE id < #{lastId} AND del_flag = 0
ORDER BY id DESC
LIMIT #{pageSize}
```

要点：排序字段必须唯一且有序（主键或创建时间 + 主键）；前端传上一页最后的游标值而不是页码；不能跳页，适合信息流场景。

## 5. 超大结果集：Cursor / ResultHandler

模块提供了两种流式读取方式，`KnowledgeDemo.executors()` 都有演示。

### 5.1 Cursor 流式查询

```xml
<select id="streamAll" resultType="User"
        resultSetType="FORWARD_ONLY" fetchSize="50">
    SELECT <include refid="userColumns"/> FROM mb_user ORDER BY id
</select>
```

```java
try (SqlSession session = factory.openSession();
     Cursor<User> cursor = session.getMapper(UserMapper.class).streamAll()) {
    Iterator<User> it = cursor.iterator();
    while (it.hasNext()) {
        writeToExport(it.next());
    }
}
```

必须在 `SqlSession` 关闭前消费完；PG 驱动需配合 `fetchSize` 才真正流式。

### 5.2 ResultHandler 逐行处理

```java
UserMapper mapper = session.getMapper(UserMapper.class);
CollectingResultHandler<User> handler = new CollectingResultHandler<>();
mapper.selectWithResultHandler(handler);
```

接口方法返回 `void` 并接收 `ResultHandler<User>` 即可。`safeResultHandlerEnabled=true`（模块配置）时，这类查询**不走一级/二级缓存**，适合大结果集避免缓存膨胀。

## 6. count 优化

- count 查询去掉不必要的 `ORDER BY` 和 join。
- 数据量极大且允许近似值时，用估算行数代替精确 count。
- 首页缓存 count 结果，写操作后失效。

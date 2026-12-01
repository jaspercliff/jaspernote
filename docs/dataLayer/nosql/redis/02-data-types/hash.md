# Hash

目标：掌握 Hash 的字段级读写命令，理解 listpack 到 hashtable 的编码转换，能判断"对象该用 String 还是 Hash"。

Hash 是 `field -> value` 的映射表，适合存对象：每个用户一个 key，姓名、年龄、城市等属性作为 field。相比把整个对象 JSON 存成 String，Hash 可以只读写某个字段，避免整体序列化。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 字段读写 | HSET、HGET、HMGET、HGETALL、HDEL、HEXISTS |
| 统计与计数 | HLEN、HINCRBY、HINCRBYFLOAT、HSTRLEN |
| 批量 | HMSET（已弃用，用 HSET 多字段）、HMGET |
| 遍历 | HKEYS、HVALS、HSCAN |
| 编码 | listpack（小对象）→ hashtable（大对象） |
| 陷阱 | 字段过多变 big key、HGETALL 全量拉取、TTL 只能设在 key 上 |

## 核心命令

### 字段读写

```bash
HSET user:1 name jasper age 30 city shenzhen   # 写多个 field（Redis 4.0+）
HGET user:1 name                              # 读单个 field
HMGET user:1 name age                         # 读多个 field
HGETALL user:1                                # 返回全部 field-value，谨慎用于大 Hash
HDEL user:1 city                              # 删除 field
HEXISTS user:1 age                            # 判断 field 是否存在，返回 0/1
HLEN user:1                                   # field 数量
```

`HSET` 返回新增 field 的个数（覆盖已有 field 返回 0），可用来判断是否首次写入。

### 计数与字符串

```bash
HINCRBY user:1 age 1            # 整数累加
HINCRBYFLOAT user:1 score 0.5   # 浮点累加
HSTRLEN user:1 name             # field 对应 value 的字节长度
```

`HINCRBY` 同样是原子的，适合在对象上维护计数字段（如文章阅读数、用户积分）。

### 遍历

```bash
HKEYS user:1                    # 所有 field
HVALS user:1                    # 所有 value
HSCAN user:1 0 MATCH 'na*' COUNT 100   # 游标遍历，field 很多时替代 HGETALL
```

`HGETALL` 会把整个 Hash 一次性拉到客户端，字段上万时会造成网络阻塞和客户端内存压力，生产用 `HSCAN` 分批。

## 编码：listpack → hashtable

和 String 一样，Hash 的编码由数据规模决定：

```bash
HSET small f1 v1
OBJECT ENCODING small          # "listpack"

# 字段数超过 hash-max-listpack-entries（默认 128）或任一 field/value 超过
# hash-max-listpack-value（默认 64 字节）
OBJECT ENCODING small          # "hashtable"
```

| 编码 | 触发条件 | 特点 |
| --- | --- | --- |
| listpack | field 数 ≤ 128 且每个 field/value ≤ 64 字节 | 连续内存、省空间，但查找是 O(N) |
| hashtable | 超过上述任一阈值 | 字典实现，查找 O(1)，内存占用更高 |

相关配置（Redis 7+ 的配置名已把 ziplist 改为 listpack）：

```bash
CONFIG GET hash-max-listpack-entries   # 默认 128
CONFIG GET hash-max-listpack-value     # 默认 64
```

**版本提醒**：Redis 6 及以前用的是 `hash-max-ziplist-*` 和 ziplist；Redis 7 起改为 listpack，配置名也改名。**不要把 ziplist 当成 Redis 7/8 的现状**，但旧集群升级时要知道两者行为类似。编码一旦从 listpack 升级为 hashtable，即使删回小数据量也不会退回去。

底层细节见 [Quicklist / Listpack](../03-data-structures/quicklist-listpack.md) 与 [Dict](../03-data-structures/dict.md)。

## String 还是 Hash？

| 维度 | String（存 JSON） | Hash |
| --- | --- | --- |
| 读写整个对象 | 一次 GET/SET，最简单 | 需要 HGETALL / HMGET |
| 读写单个字段 | 要取回全部再解析 | HGET/HSET 直接操作字段 |
| 内存占用 | 小对象略高（JSON 有 key 重复） | 小对象紧凑（listpack） |
| TTL | 可对单个对象设置 | **只能对 key 设置**，不能对 field |
| 适用场景 | 读多写少、整体缓存 | 字段频繁独立更新 |

经验：**对象字段需要单独读写、且字段数量可控时选 Hash；整体读写为主时选 String**。字段非常多时 Hash 会退化成 hashtable，优势下降。

## 典型应用场景

1. **用户资料**：`HSET user:<id> name ... age ... city ...`，配套 `model/UserProfile`。
2. **配置项**：一个 key 存一组配置 field，便于逐个更新。
3. **购物车**：key 为用户 ID，field 为商品 ID，value 为数量，`HINCRBY` 加减。
4. **对象属性缓存**：相比 JSON String，避免"改一个字段就反序列化整个对象"。

## 关键陷阱

- **big key**：一个 Hash 放几十万 field 会变成 big key，删除和迁移都慢。对策：按业务维度拆分（如按用户 ID 取模分桶）。
- **HGETALL 风险**：大 Hash 全文拉取会阻塞主线程与网络，用 `HSCAN`。
- **TTL 粒度**：过期时间只能加在 key 上，无法给单个 field 设 TTL。需要字段级过期时改用 String + 独立 key。
- **编码不可逆**：升级为 hashtable 后不会回退到 listpack，短期内存占用不会降回来。
- **field 命名**：field 名也会占内存，避免用冗长字段名。

## 观察点与练习

1. 写一个小 Hash，用 `OBJECT ENCODING` 查看是 listpack；循环写入 200 个 field 后再看是否变成 hashtable。
2. 对比 `HSET user:1 name a` 与之后 `HSET user:1 name b` 的返回值，验证"新增返回 1、覆盖返回 0"。
3. 用 `HINCRBY` 对 age 字段累加，两个客户端并发执行，确认无丢失更新。
4. 对 Hash 设 TTL 后更新某个 field，用 `TTL` 验证 field 更新不影响 key 的过期时间。

## 命令复杂度速查

| 命令 | 复杂度 | 说明 |
| --- | --- | --- |
| HSET / HGET / HDEL / HEXISTS | O(1) | 编码为 hashtable 时；listpack 下是 O(N) |
| HMGET / HGETALL | O(N) | N 为字段数 |
| HINCRBY / HINCRBYFLOAT | O(1) / O(N) | 取决于编码 |
| HKEYS / HVALS | O(N) | 全量遍历 |
| HSCAN | O(1) 每次 | 分批遍历，适合大 Hash |

编码为 listpack 时，查找要顺序扫描 entry，字段越多越慢；超过阈值转 hashtable 后才是 O(1)。这也是阈值存在的意义——**小对象用空间换遍历成本，大对象用内存换查找速度**。

## 字段设计规范

- **字段名短且固定**：field 本身占内存，用 `name`/`age` 这类短名，别用 `userRealName` 这类长名。
- **字段数量可控**：保持在 128 以内（默认阈值），避免升级为 hashtable。
- **value 尽量是字符串或数字**：Hash 的 value 只能是字符串，复杂结构需自行序列化。
- **不要混用两种建模**：同一个对象别同时存成 String 和 Hash，会造成双写不一致。

```bash
# 推荐：字段固定、数量少
HSET user:1001 name jasper age 30 city shenzhen

# 不推荐：字段动态膨胀（如把每个订单 ID 当一个 field）
HSET user:1001 order:1 ... order:2 ...   # 字段会无限增长
```

## Java 实操片段

```java
// 对应 DataTypeService.saveUser：一次写多个字段
Map<String, String> fields = Map.of(
        "name", "jasper", "age", "30", "city", "shenzhen");
redisTemplate.opsForHash().putAll("lab:redis:user:1001", fields);

// 只更新一个字段，不必读取整个对象
redisTemplate.opsForHash().put("lab:redis:user:1001", "city", "shanghai");

// 字段累加
redisTemplate.opsForHash().increment("lab:redis:user:1001", "age", 1);
```

注意：Java 侧 field/value 都是字符串，TTL 只能加在 key 上（用 `expire`），不能对单个 field 设置。

## 配套代码

`infra-redis` 的 `DataTypeService`：

- `saveUser(UserProfile user)` → `opsForHash().putAll(key, Map.of(name, age, city))`，field 名来自 `RedisDefaults.FIELD_NAME/AGE/CITY`。
- `getUser(String id)` → `opsForHash().entries(key)`，返回 `Map<Object, Object>`，对应 `HGETALL`。

HTTP 入口：

- `POST /api/redis/types/hash/save`，body 为 `model/UserProfile(id, name, age, city)`。
- `GET /api/redis/types/hash/get?id=...`

key 前缀 `RedisKeys.HASH_USER = "lab:redis:user:"`，由 `RedisKeys.key(prefix, id)` 拼接。

下一步：[List](list.md)；底层编码见 [Dict](../03-data-structures/dict.md) 和 [Quicklist / Listpack](../03-data-structures/quicklist-listpack.md)。

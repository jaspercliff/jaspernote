# Set

目标：掌握 Set 的去重与集合运算命令，理解 intset 到 hashtable 的编码转换，能用它解决标签、共同好友、抽奖等问题。

Redis Set 是**无序、去重**的字符串集合，底层是 Dict（value 为 null 的字典），见 [Dict](../03-data-structures/dict.md)。当元素全是整数且数量较少时改用 Intset 紧凑存储。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 增删查 | SADD、SREM、SISMEMBER、SMEMBERS、SCARD |
| 集合运算 | SINTER、SUNION、SDIFF 及 STORE 版本 |
| 随机 | SRANDMEMBER、SPOP |
| 遍历 | SSCAN |
| 编码 | intset（小整数集）→ hashtable（Dict） |
| 场景 | 标签、去重、共同好友、抽奖 |
| 陷阱 | SMEMBERS 全量拉取、大集合运算阻塞、编码不可逆 |

## 核心命令

### 增删查

```bash
SADD tags java redis mysql     # 添加多个成员，返回新增个数（已存在的不计）
SREM tags mysql                # 删除成员
SISMEMBER tags java            # 判断是否存在，返回 1/0
SCARD tags                     # 成员数量
SMEMBERS tags                  # 返回全部成员（无序！大集合慎用）
```

`SADD` 天然去重：重复添加同一成员返回 0，常用来做"用户是否参与过"的幂等判断。

### 集合运算

```bash
SINTER tag:a tag:b             # 交集：同时属于两个集合
SUNION tag:a tag:b             # 并集
SDIFF tag:a tag:b              # 差集：在 a 不在 b

SINTERSTORE tag:common tag:a tag:b   # 交集结果存到新 key
SUNIONSTORE tag:all tag:a tag:b
SDIFFSTORE tag:onlya tag:a tag:b
```

`SINTER` 是"共同好友/共同标签"的基础；`SDIFF` 可以求"未参与用户"。`STORE` 版本把结果落到一个新 key，便于复用和加 TTL。

### 随机成员

```bash
SRANDMEMBER tags               # 随机返回一个成员，不删除
SRANDMEMBER tags 3             # 随机返回 3 个（可能重复）
SRANDMEMBER tags -3            # 负数表示不重复地返回 3 个
SPOP tags                      # 随机弹出并删除一个成员
SPOP tags 3                    # 随机弹出 3 个
```

`SPOP` 适合抽奖：原子地取出获奖者并从池里移除，多人并发不会重复中奖。

### 遍历

```bash
SSCAN tags 0 MATCH 'ja*' COUNT 100   # 游标遍历，替代 SMEMBERS
```

## 编码：intset → hashtable

```bash
SADD nums 1 2 3
OBJECT ENCODING nums          # "intset"

# 加入非整数，或元素数超过 set-max-intset-entries（默认 512）
SADD nums hello
OBJECT ENCODING nums          # "hashtable"
```

| 编码 | 触发条件 | 特点 |
| --- | --- | --- |
| intset | 全部成员是整数且数量 ≤ 512 | 连续有序数组，查找用二分 O(logN)，极省内存 |
| hashtable | 有非整数成员或数量 > 512 | Dict 实现，增删查 O(1) |

```bash
CONFIG GET set-max-intset-entries   # 默认 512
```

一旦加入非整数成员或超过阈值转为 hashtable，即使删回去也不会退回 intset。底层细节见 [Dict](../03-data-structures/dict.md)。

## 典型应用场景

1. **标签系统**：`SADD user:1:tags java redis`，`SINTER` 求共同标签做推荐。
2. **共同好友**：每个人一个 Set，交集即为共同好友。
3. **去重计数**：`SADD` 自然去重，`SCARD` 得到去重数量（数据量极大时改用 [HyperLogLog](hyperloglog.md) 省内存）。
4. **抽奖**：`SPOP` 原子弹出获奖者。
5. **黑/白名单**：`SISMEMBER` 判断是否在名单中，O(1)。

## 关键陷阱

- **SMEMBERS 全量返回**：大 Set 一次拉回所有成员会阻塞主线程和网络，用 `SSCAN` 分批。
- **大集合运算阻塞**：`SINTER`/`SUNION`/`SDIFF` 复杂度是 O(N)，两个百万级集合求交会让主线程卡住。对策：用 `STORE` 异步化、控制集合大小，或放到从库执行。
- **无序性**：`SMEMBERS` 不保证顺序，需要顺序时选 [ZSet](zset.md) 或 List。
- **去重是字符串级**：`"1"` 和 `1` 是不同成员（后者以字符串形式存入时也是 `"1"`，但 intset 编码会按整数解析）。
- **编码不可逆**：转 hashtable 后不会回退，规划时留意内存增长。

## 观察点与练习

1. 只加整数成员，用 `OBJECT ENCODING` 看是 intset；加入一个字符串成员后观察变为 hashtable。
2. 两个 Set 分别放 `{1,2,3}` 和 `{2,3,4}`，验证 `SINTER`/`SUNION`/`SDIFF` 的结果。
3. 用 `SRANDMEMBER key 3` 与 `SRANDMEMBER key -3` 多次执行，对比是否出现重复成员。
4. 用 `SPOP` 做抽奖，两个客户端并发弹出，确认不会抽到同一个人。

## 命令复杂度速查

| 命令 | 复杂度 | 说明 |
| --- | --- | --- |
| SADD / SREM / SISMEMBER | O(1) | hashtable 编码；intset 下是 O(logN) |
| SCARD | O(1) | 直接读元素数 |
| SMEMBERS | O(N) | 全量返回，大集合慎用 |
| SINTER / SUNION / SDIFF | O(N) / O(N*M) | N、M 为各集合大小 |
| SRANDMEMBER | O(1) / O(N) | 取多个时复杂度随数量上升 |
| SPOP | O(1) | 随机弹出 |
| SSCAN | O(1) 每次 | 分批遍历 |

集合运算的成本与参与集合的大小直接相关，生产上做"千万级用户交集"前务必评估耗时。

## 三种去重方案对比

| 方案 | 精确性 | 内存 | 能否取成员 | 适用规模 |
| --- | --- | --- | --- | --- |
| Set | 精确 | 随元素增长 | 能 | 中小规模，需成员列表 |
| Bitmap | 精确（二值） | 按最大 offset 分配 | 能（按位判断） | ID 紧凑的大规模二值状态 |
| HyperLogLog | 约 0.81% 误差 | 固定约 12KB | 不能 | 超大规模基数统计 |

一句话选择：**要成员用 Set/Bitmap，只要数量且能接受误差用 HyperLogLog**。二值状态且 ID 连续时 Bitmap 最省。

## Java 实操片段

```java
// 对应 DataTypeService.addSet：打标签
redisTemplate.opsForSet().add("lab:redis:tag:java", "u1", "u2", "u3");

// 对应 commonSet：求共同标签成员
Set<String> common = redisTemplate.opsForSet()
        .intersect("lab:redis:tag:java", "lab:redis:tag:redis");

// 抽奖：原子弹出 1 个成员
String winner = redisTemplate.opsForSet().pop("lab:redis:tag:lottery");
```

`intersect` 对应 `SINTER`，结果直接返回 `Set<String>`；如果要复用结果应改用 `intersectAndStore` 对应 `SINTERSTORE`，并给目标 key 设 TTL。

## 配套代码

`infra-redis` 的 `DataTypeService`：

- `addSet(tag, member)` → `opsForSet().add(...)`，返回新增数量，key 前缀 `RedisKeys.SET_TAG`。
- `commonSet(leftTag, rightTag)` → `opsForSet().intersect(...)`，对应 `SINTER`。

HTTP 入口：

- `POST /api/redis/types/set/add?tag=...&member=...`
- `GET /api/redis/types/set/common?left=...&right=...`

`model` 层没有单独的 Set model，请求参数直接是 `String`，响应是 `Set<String>`。

下一步：[ZSet](zset.md)；底层 Dict 见 [Dict](../03-data-structures/dict.md)。

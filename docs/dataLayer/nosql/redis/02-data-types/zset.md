# ZSet（Sorted Set）

目标：掌握 ZSet 的分数排序与范围查询命令，理解它为什么同时用 Dict 和 Skiplist，能建模排行榜与延迟队列。

ZSet 在 Set 的基础上给每个成员关联一个 `double` 分数（score），按分数有序排列。成员唯一、分数可重复。底层是小对象用 listpack，大对象用 **Skiplist + Dict** 双结构，见 [Skiplist](../03-data-structures/skiplist.md)。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 写入 | ZADD、ZINCRBY |
| 读取 | ZRANGE、ZREVRANGE、ZSCORE、ZRANGEBYSCORE |
| 排名 | ZRANK、ZREVRANK |
| 删除 | ZREM、ZREMRANGEBYRANK、ZREMRANGEBYSCORE、ZPOPMAX、ZPOPMIN |
| 统计 | ZCARD、ZCOUNT |
| 编码 | listpack → skiplist + dict |
| 场景 | 排行榜、延迟队列、带权重的优先级队列 |
| 陷阱 | score 精度、big key、大范围拉取、成员与 score 的更新成本 |

## 核心命令

### 写入

```bash
ZADD rank 100 alice 90 bob 80 carol   # 添加成员及分数，返回新增成员数
ZADD rank GT 120 alice                # 仅当新分数大于旧分数时更新（Redis 6.2+）
ZADD rank LT 70 alice                 # 仅当新分数小于旧分数时更新
ZADD rank NX 60 dave                  # 仅添加不存在的成员
ZINCRBY rank 5 bob                    # 给成员加分，返回新分数
```

`GT`/`LT`/`NX`/`XX` 选项让"只保留最高分"这类需求在服务端原子完成，避免客户端读后再写的竞态。

### 范围读取

```bash
ZRANGE rank 0 -1              # 按 score 升序取全部（下标 0 到 -1）
ZREVRANGE rank 0 9            # 按 score 降序取 Top10（排行榜常用）
ZRANGE rank 0 -1 WITHSCORES   # 带上分数一起返回

ZRANGEBYSCORE rank 80 100     # 取 80 <= score <= 100 的成员
ZRANGEBYSCORE rank 80 (100    # 左闭右开：( 表示不包含
ZRANGEBYSCORE rank -inf +inf  # 全部
```

Redis 6.2 起 `ZRANGE`/`ZREVRANGE` 支持 `BYSCORE`/`BYLEX` 和 `REV`，可替代部分老命令；老版本仍用 `ZRANGEBYSCORE`/`ZREVRANGEBYSCORE`。

### 排名与分数

```bash
ZSCORE rank alice             # 取成员分数
ZRANK rank alice              # 升序排名（从 0 开始），不存在返回 nil
ZREVRANK rank alice           # 降序排名（第 1 名返回 0）
ZCARD rank                    # 成员总数
ZCOUNT rank 80 100            # 分数在区间内的成员数
```

### 删除与弹出

```bash
ZREM rank carol                       # 删除成员
ZREMRANGEBYRANK rank 0 9              # 按排名删除前 10 名
ZREMRANGEBYSCORE rank -inf 60         # 按分数删除
ZPOPMAX rank 1                        # 弹出最高分成员（返回成员+分数）
ZPOPMIN rank 1                        # 弹出最低分成员
```

`ZPOPMIN` 配合"分数=到期时间戳"可以实现**延迟队列**：轮询 `ZRANGEBYSCORE key 0 now LIMIT 0 1` 取出到期任务，用 Lua 保证取出与删除原子。

## 编码：listpack → skiplist + dict

```bash
ZADD small 1 a 2 b
OBJECT ENCODING small         # "listpack"

# 成员数超过 zset-max-listpack-entries（默认 128）或任一成员长度超过
# zset-max-listpack-value（默认 64 字节）→ "skiplist"
```

| 编码 | 触发条件 | 特点 |
| --- | --- | --- |
| listpack | 成员数 ≤ 128 且成员长度 ≤ 64 字节 | 连续内存，按 score 排序存储，查找 O(N) |
| skiplist | 超过任一阈值 | Skiplist 按 score 排序 + Dict 按 member 映射 score |

```bash
CONFIG GET zset-max-listpack-entries   # 默认 128
CONFIG GET zset-max-listpack-value     # 默认 64
```

**为什么大 ZSet 要两套结构？** Skiplist 提供按 score 的范围查询 O(logN + M)，但按 member 找 score 只能 O(logN) 遍历；Dict 提供 member → score 的 O(1) 精确查找。两者共享同一份成员/分数数据（用指针指向同一对象），互补长短。详见 [Skiplist](../03-data-structures/skiplist.md)。

Redis 6 及以前阈值配置叫 `zset-max-ziplist-*` 且用 ziplist；Redis 7+ 改为 listpack 与 `zset-max-listpack-*`。不要把 ziplist 当成现状。

## 典型应用场景

1. **排行榜**：`ZINCRBY` 加分，`ZREVRANGE 0 9 WITHSCORES` 取 Top10。配套 `model/MemberScore`、`RankItem`。
2. **延迟队列**：score 用到期时间戳，`ZRANGEBYSCORE` + `ZREM`（Lua 原子）取到期任务。
3. **优先级队列**：score 为优先级，`ZPOPMAX` 取最高优先级任务。
4. **时间线**：score 用时间戳，按时间范围取动态。
5. **带权重的推荐**：score 为综合权重，取分数最高的候选集。

## 关键陷阱

- **score 是 double**：大整数超过 2^53 后无法精确表示；相同 score 时按成员的字典序排列，不要依赖插入顺序。
- **big key**：百万成员的 ZSet 删除、迁移、全量范围查询都很慢。对策：按时间/业务分榜（如每日榜、每周榜）。
- **大范围拉取**：`ZRANGE 0 -1` 返回全部成员，生产要限制范围与 LIMIT。
- **更新成本**：`ZADD` 改分数会同时更新 Dict 和 Skiplist，高并发写入大 ZSet 时开销明显。
- **成员唯一**：重复 `ZADD` 同一成员会覆盖分数，插入前想清楚是否要累加（累加用 `ZINCRBY`）。
- **编码不可逆**：升级为 skiplist 后不会退回 listpack。

## 观察点与练习

1. 写几个成员后用 `OBJECT ENCODING` 看是 listpack；用脚本写 200 个成员后观察变为 skiplist。
2. 给 alice/bob 设置相同分数，用 `ZRANGE WITHSCORES` 观察同分时的字典序排列。
3. 用 `ZADD rank GT` 和 `ZADD rank LT` 验证"只在更高/更低时更新"的行为。
4. 用当前时间戳作 score 写 3 个任务，`ZRANGEBYSCORE rank 0 <当前时间>` 模拟延迟队列取出。

## 命令复杂度速查

| 命令 | 复杂度 | 说明 |
| --- | --- | --- |
| ZADD / ZINCRBY | O(logN) |  skiplist 编码下更新双结构 |
| ZSCORE | O(1) | Dict 精确查找 |
| ZRANK / ZREVRANK | O(logN) | 累加 span 得到排名 |
| ZRANGE / ZREVRANGE | O(logN + M) | M 为返回成员数 |
| ZRANGEBYSCORE | O(logN + M) | 先定位起点再顺序遍历 |
| ZCARD / ZCOUNT | O(1) / O(logN) | 计数与范围计数 |
| ZREM | O(logN) | 删除时同时更新 Dict 与 Skiplist |

注意 `ZSCORE` 是 O(1) 而 `ZRANK` 是 O(logN)——这正是 Dict + Skiplist 双结构带来的差异。

## 延迟队列的完整流程

用 ZSet 做延迟队列，score 取"到期时间戳（毫秒）"：

```bash
# 1. 写入：10 秒后执行
ZADD delay:queue 1730000010000 "task:1001"

# 2. 轮询取出到期任务（生产用 Lua 保证原子）
ZRANGEBYSCORE delay:queue 0 1730000000000 LIMIT 0 1 WITHSCORES
# 3. 取出后立即删除，避免重复消费
ZREM delay:queue "task:1001"
```

步骤 2 和 3 之间若客户端崩溃，任务会重复执行；若分给多个消费者，可能被消费多次。生产应把"取出 + 删除"写成一个 Lua 脚本（配合 `ZPOPMIN` 或 `ZRANGEBYSCORE` + `ZREM`）保证原子，见 [06 高级](../06-advanced/index.md)。需要 ACK 与重试时，改用 [Stream](stream.md) 更稳妥。

## Java 实操片段

```java
// 对应 DataTypeService.addRank：写榜
redisTemplate.opsForZSet().add("lab:redis:rank:default", "alice", 100.0);

// 对应 topRank：降序取 Top10 带分数
Set<ZSetOperations.TypedTuple<String>> tuples =
        redisTemplate.opsForZSet().reverseRangeWithScores("lab:redis:rank:default", 0, 9);

// 加分（原子）
redisTemplate.opsForZSet().incrementScore("lab:redis:rank:default", "alice", 5.0);
```

`reverseRangeWithScores` 对应 `ZREVRANGE ... WITHSCORES`，`DataTypeService.topRank` 把它封装成 `List<RankItem>`。

## 配套代码

`infra-redis` 的 `DataTypeService`：

- `addRank(board, member, score)` → `opsForZSet().add(...)`，对应 `ZADD`，key 前缀 `RedisKeys.ZSET_RANK`，默认榜 `RedisDefaults.RANK_BOARD_DEFAULT`。
- `topRank(board, topN)` → `opsForZSet().reverseRangeWithScores(...)`，对应 `ZREVRANGE ... WITHSCORES`，封装成 `List<RankItem>`。

HTTP 入口：

- `POST /api/redis/types/zset/add`，body 为 `model/MemberScore(member, score)`，可选参数 `board`。
- `GET /api/redis/types/zset/top?board=...&topN=...`，返回 `model/RankItem(member, score, rank)`。

下一步：[Bitmap](bitmap.md)；底层 Skiplist 见 [Skiplist](../03-data-structures/skiplist.md)，Dict 见 [Dict](../03-data-structures/dict.md)。

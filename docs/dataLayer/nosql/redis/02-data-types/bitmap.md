# Bitmap

目标：掌握 Bitmap 的位操作命令，理解它"省内存"的原理与偏移量代价，能实现签到、活跃统计等二值场景。

Bitmap **不是独立的数据类型**，而是基于 String 的位操作视图：把 String 的每个字节的 8 个位当作 8 个状态。底层就是 String 的 raw 编码，见 [SDS](../03-data-structures/sds.md)。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 位读写 | SETBIT、GETBIT |
| 统计 | BITCOUNT |
| 位运算 | BITOP（AND/OR/XOR/NOT） |
| 位域 | BITFIELD、BITFIELD_RO |
| 定位 | BITPOS |
| 本质 | 基于 String，最大 512MB（约 2^32 位） |
| 场景 | 签到、活跃用户、布尔标记、布隆过滤器基础 |
| 陷阱 | 偏移量稀疏导致内存浪费、偏移从 0 开始、大范围 BITCOUNT 阻塞 |

## 核心命令

### 位读写

```bash
SETBIT sign:2026-11-30 0 1      # 把第 0 位设为 1，返回旧值
GETBIT sign:2026-11-30 0        # 读取第 0 位，返回 0/1
SETBIT sign:2026-11-30 7 1      # 设置第 7 位
```

位偏移从 **0** 开始，最大 2^32-1（对应 512MB）。设置某一位时，Redis 会自动把中间未设置的位补 0，并按需扩展字符串。

```bash
# 用 userId 作 offset 记录某天是否签到
SETBIT sign:2026-11-30 10086 1
GETBIT sign:2026-11-30 10086    # 1
```

### 统计

```bash
BITCOUNT sign:2026-11-30         # 统计值为 1 的位数
BITCOUNT sign:2026-11-30 0 1     # 只统计字节区间 [0,1] 的位
```

`BITCOUNT` 需要扫描整个字符串，**大 Bitmap 上会阻塞主线程**，生产可对大 key 分片（如按用户 ID 前缀拆成多个 key）后分别统计再求和。

### 位运算

```bash
BITOP AND andkey sign:d1 sign:d2   # 两天都签到（交集）
BITOP OR  orkey  sign:d1 sign:d2   # 任意一天签到（并集）
BITOP XOR xorkey sign:d1 sign:d2   # 仅一天签到
BITOP NOT notkey sign:d1           # 取反（单 key）
```

结果写入目标 key。`AND/OR/XOR` 可接多个源 key，适合统计"连续签到""累计活跃"等。

### 位域与定位

```bash
BITPOS sign:2026-11-30 1          # 第一个 1 的位置
BITFIELD user:1 GET u8 0          # 从偏移 0 读 8 位无符号整数
BITFIELD user:1 INCRBY u4 0 1     # 从偏移 0 的 4 位字段加 1
```

`BITFIELD` 把 Bitmap 当作紧凑的整数数组，适合存多个小整数（如游戏里的属性位），还能原子增减并做溢出控制。配套代码里 `RedisDefaults.BITMAP_OFFSET = 0` 就是固定的演示偏移。

## 内存账：到底省多少

| 用户数 | 用 Set 存用户 ID | 用 Bitmap 存二值状态 |
| --- | --- | --- |
| 100 万 | 约几十 MB（每个 ID 一个字符串节点） | 约 125KB（1,000,000 / 8） |
| 1000 万 | 数百 MB | 约 1.25MB |

Bitmap 的代价是**按最大偏移量分配空间**：即使只有 1 个用户签到，但用户 ID 是 1 亿，`SETBIT key 99999999 1` 也会分配约 12.5MB。**偏移量必须紧凑、连续**，否则省内存变成费内存。用户 ID 很大时，应做 `id % N` 映射或按业务重新编号。

## 典型应用场景

1. **签到**：`SETBIT sign:uid:202611 日-1 1`，`BITCOUNT` 统计当月签到天数。
2. **活跃用户统计**：每天一个 Bitmap，用户 ID 作 offset，`BITOP OR` 求月活。
3. **布尔标记**：如"是否领取过奖励""是否看过推送"。
4. **布隆过滤器基础**：多个 Bitmap + 多个哈希函数可实现简易布隆过滤器（生产用 RedisBloom 模块，见 [08 缓存专题](../08-cache/index.md)）。

## 关键陷阱

- **稀疏偏移浪费内存**：ID 不连续时先做映射，控制最大 offset。
- **偏移从 0 开始**：`SETBIT k 0 1` 占的是第 1 位，业务上常把"第 N 天"映射为 offset N-1。
- **BITCOUNT 阻塞**：大 key 全量统计耗时，分片或错峰执行。
- **字符串上限 512MB**：超出会报错，超大用户量需要分片。
- **没有 TTL 粒度**：Bitmap 是一个 key，过期按 key 设置，不能对某一位设过期。

## 观察点与练习

1. 在一个空 key 上 `SETBIT k 7 1`，再用 `STRLEN k` 看它占 1 字节，理解"位数撑到哪就分配多少字节"。
2. 对比 `SETBIT k 0 1` 与 `SETBIT k 1000000 1` 后的 `STRLEN`，观察稀疏偏移的内存浪费。
3. 两个 Bitmap 分别代表两天的签到，用 `BITOP AND` 求连续签到，`BITCOUNT` 看人数。
4. 用 `BITFIELD` 在同一 Bitmap 的不同位段存/改多个小整数。

## 命令复杂度速查

| 命令 | 复杂度 | 说明 |
| --- | --- | --- |
| SETBIT / GETBIT | O(1) | 按字节偏移直接寻址 |
| BITCOUNT | O(N) | N 为字节数，扫描整个字符串 |
| BITOP | O(N) | N 为参与运算的最长字符串字节数 |
| BITPOS | O(N) | 最坏扫描全部字节 |
| BITFIELD | O(1) 每子命令 | 随机访问位段 |

`BITCOUNT` 和 `BITOP` 的耗时与 Bitmap 字节长度成正比，大 key 上要错峰执行或分片。

## 签到系统的 key 设计

常见的两种粒度：

```bash
# 按天一个 key：用户 ID 作 offset，统计当天签到人数
SETBIT sign:2026-11-30 <userId> 1
BITCOUNT sign:2026-11-30

# 按月一个 key：日期序号（0~30）作 offset，统计某用户当月签到天数
SETBIT sign:u1001:202611 <day-1> 1
BITCOUNT sign:u1001:202611
```

前者适合"某天有多少人签到"，后者适合"某用户这个月签到几天"。两种设计不能混用——offset 的含义必须在 key 命名里体现清楚。配套代码用的是第二种思路的固定偏移演示。

## 三种方案对比（二值状态）

| 方案 | 存 100 万用户 | 能否取具体用户 | 适合场景 |
| --- | --- | --- | --- |
| Set | 约几十 MB | 能（`SISMEMBER`） | 需要成员列表 |
| Bitmap | 约 125KB | 能（`GETBIT`） | ID 紧凑的二值状态 |
| HyperLogLog | 约 12KB | 不能 | 只要总量、允许误差 |

Bitmap 是精确计数且能判断单个用户状态，代价是要求 offset 紧凑。ID 稀疏时先做映射，否则内存反而比 Set 更大。

## Java 实操片段

```java
// 对应 DataTypeService.sign：用户当天的第 0 位置 1
redisTemplate.opsForValue().setBit("lab:redis:sign:u1001:20261130", 0, true);

// 对应 countSign：统计置 1 的位数
Long count = redisTemplate.execute(
        (RedisCallback<Long>) conn -> conn.bitCount("lab:redis:sign:u1001:20261130".getBytes()), true);

// 位域：把 Bitmap 当整数数组用
List<Long> values = redisTemplate.opsForValue()
        .bitField("lab:redis:sign:u1001:20261130",
                BitFieldSubCommands.create().get(BitFieldSubCommands.BitFieldType.unsigned(8)).valueAt(0));
```

`bitCount` 通过 `RedisCallback` 调用原生连接，因为 `StringRedisTemplate` 没有直接暴露 `BITCOUNT` 的高层方法。

## 配套代码

`infra-redis` 的 `DataTypeService`：

- `sign(user, date)` → `opsForValue().setBit(key, RedisDefaults.BITMAP_OFFSET, true)`，key 由 `RedisKeys.BITMAP_SIGN + user + date` 拼成，对应 `SETBIT`。
- `countSign(user, date)` → 通过 `RedisCallback` 调用 `connection.bitCount(...)`，对应 `BITCOUNT`。

HTTP 入口：

- `POST /api/redis/types/bitmap/sign?user=...&date=...`
- `GET /api/redis/types/bitmap/count?user=...&date=...`

演示里用固定偏移 `0`，生产应把"用户 ID"或"日期序号"映射为 offset。

下一步：[HyperLogLog](hyperloglog.md)；底层 String 存储见 [SDS](../03-data-structures/sds.md)。

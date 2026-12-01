# HyperLogLog

目标：掌握 HyperLogLog 的基数统计命令，理解它"固定内存换近似值"的取舍，知道什么时候该用、什么时候不该用。

HyperLogLog（HLL）是用来**估算基数**（去重后的元素数量）的概率数据结构。最大占用约 12KB 内存，标准误差约 0.81%，与元素数量无关——无论统计 1 万还是 10 亿个 UV，内存都基本固定。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 命令 | PFADD、PFCOUNT、PFMERGE |
| 原理 | 基于伯努利试验与调和平均，分桶记录最大前导零位数 |
| 内存 | 最多约 12KB（16384 个 6bit 寄存器） |
| 误差 | 标准误差约 0.81%，可重复稳定 |
| 局限 | 只能计数，不能取回元素、不能删除单个元素 |
| 场景 | 大规模 UV、独立访客、去重计数 |
| 对比 | Set 精确但占内存，HLL 省内存但有误差 |

## 核心命令

### 添加与计数

```bash
PFADD uv:page1 user1 user2 user3   # 添加元素，返回内部寄存器是否发生变化（0/1）
PFCOUNT uv:page1                   # 估算基数
PFADD uv:page1 user1               # 重复添加不会增加基数
PFCOUNT uv:page1                   # 仍然是 3（有极小概率误差）
```

`PFADD` 返回 1 表示这次添加改变了内部状态（即可能新增了基数），返回 0 表示元素大概率已存在。不要把它当成"是否新增成员"的严格判断——HLL 是概率结构。

### 合并

```bash
PFADD uv:day1 user1 user2
PFADD uv:day2 user2 user3
PFMERGE uv:week uv:day1 uv:day2    # 合并多个 HLL 到一个
PFCOUNT uv:week                    # 本周去重 UV（user2 只算一次）
```

`PFMERGE` 是 HLL 的关键优势：**可分桶统计再合并**。例如按天存 HLL，需要周 UV 时合并 7 个 key，而无需保留所有用户 ID。

## 原理速览

HLL 对每个元素做哈希，把哈希值的前若干位用作"桶编号"，剩余位的前导零个数作为该桶的估计值：

```mermaid
flowchart LR
    A[元素 user123] --> B[哈希函数]
    B --> C[前 14 位选桶 0-16383]
    B --> D[剩余位前导零个数 k]
    C --> E[寄存器[桶] = max(原值, k)]
    D --> E
    E --> F[PFCOUNT: 各寄存器调和平均 → 基数估计]
```

- 用 **16384 个寄存器**（每个 6 bit，共约 12KB）记录各桶的最大前导零数。
- 前导零越长，说明哈希碰撞概率越低、基数越大；用调和平均降低极端值影响。
- 误差与寄存器数量的平方根成反比，16384 个桶对应约 1.04/√16384 ≈ 0.81%。

**底层编码**：HLL 本质是一个 String，小基数时用稀疏编码（sparse，只存非零寄存器），大基数时转稠密编码（dense，固定 12KB）。用 `OBJECT ENCODING uv:page1` 可观察，通常看到的是 `raw`。

## 典型应用场景

1. **页面 UV**：`PFADD uv:page:<id> <userId>`，`PFCOUNT` 取当日/当周 UV。配套 `addUv` / `countUv`。
2. **搜索关键词去重数**：统计某时间段内不同搜索词数量。
3. **大范围去重计数**：几千万级元素时，Set 内存爆炸，HLL 固定 12KB。
4. **分维度汇总**：按天/按渠道存 HLL，`PFMERGE` 得到跨维度去重总数。

## 什么时候不要用 HLL

| 需求 | 选择 |
| --- | --- |
| 需要精确基数（误差不可接受） | Set 或数据库 `COUNT DISTINCT` |
| 需要取出/判断具体成员 | Set（`SISMEMBER`/`SMEMBERS`） |
| 需要删除单个成员 | Set（`SREM`），HLL 不支持 |
| 数据量很小（几百个） | Set 更直接，省去概率误差 |
| 需要成员列表做后续计算 | Set |

一句话：**只要"有多少个"、不要"有哪些"且能接受约 1% 误差时，用 HLL**。

## 关键陷阱

- **有误差**：统计结果可能比真实值略高或略低（约 ±0.81%），不要用于计费、结算等精确场景。
- **不能取成员**：`PFCOUNT` 只给数字，无法知道具体用户，也无法删除单个用户。
- **合并仍近似**：多次 `PFMERGE` 不会让结果变精确，误差特性保持。
- **重复写入浪费网络**：`PFADD` 大量重复元素仍要走网络传输，客户端可做本地去重再批量发送。
- **key 设计**：按时间/业务维度拆 key 时，记得给 HLL key 设 TTL，否则长期积累占用内存。

## 观察点与练习

1. 用脚本 `PFADD uv:test u1 ... u10000`，`PFCOUNT` 观察与真实值的误差是否在 1% 左右。
2. 把同一批元素重复 `PFADD` 两次，确认 `PFCOUNT` 不变。
3. 写两个 HLL 分别代表两天，`PFMERGE` 后用 `PFCOUNT` 对比"直接合并"与"各自计数相加"的差异（后者会重复计算）。
4. 用 `OBJECT ENCODING` 观察小基数与大基数时 HLL 的编码变化。

## 命令复杂度速查

| 命令 | 复杂度 | 说明 |
| --- | --- | --- |
| PFADD | O(1) | 更新若干寄存器，与元素数无关 |
| PFCOUNT | O(1) | 单 key 时直接读寄存器并计算 |
| PFCOUNT 多 key | O(N) | N 为 key 数量，内部临时合并 |
| PFMERGE | O(N) | N 为源 HLL 数量 |

所有操作的内存和计算成本都与统计的元素总量无关，这是 HLL 的核心优势。

## 误差从哪里来

HLL 用 16384 个寄存器估算基数，误差来自哈希碰撞与概率估计：

```text
标准误差 ≈ 1.04 / sqrt(16384) ≈ 0.81%
```

- 误差是**概率性的**：多次运行结果稳定，但可能比真实值略高或略低。
- 小基数时 HLL 用稀疏编码 + 线性计数修正，误差反而更小；基数增大后转稠密编码，误差趋近 0.81%。
- 增大寄存器数量可以降低误差，但 Redis 固定用 16384 个，无法调节。想要更低误差只能换方案（如精确 Set 或 RedisBloom 的 Count-Min Sketch）。

## 内存对比：Set vs Bitmap vs HLL

| 元素数 | Set | Bitmap | HLL |
| --- | --- | --- | --- |
| 1 万 | 约几百 KB | 约 1.25KB | 约 12KB（稠密后） |
| 100 万 | 约几十 MB | 约 125KB | 约 12KB |
| 1 亿 | 数 GB | 约 12.5MB | 约 12KB |

HLL 的内存几乎是一条水平线，这是它在海量 UV 场景不可替代的原因。

## Java 实操片段

```java
// 对应 DataTypeService.addUv / countUv
redisTemplate.opsForHyperLogLog().add("lab:redis:uv:page1", "u1", "u2", "u3");
Long uv = redisTemplate.opsForHyperLogLog().size("lab:redis:uv:page1");

// 按天存 HLL，再合并成周 UV（对应 PFMERGE）
redisTemplate.opsForHyperLogLog().union(
        "lab:redis:uv:week01",
        "lab:redis:uv:day1", "lab:redis:uv:day2", "lab:redis:uv:day3");
Long weekUv = redisTemplate.opsForHyperLogLog().size("lab:redis:uv:week01");
```

`union` 对应 `PFMERGE`，合并后结果是一个新的 HLL key，记得给中间 key 和结果 key 设置 TTL。

## 配套代码

`infra-redis` 的 `DataTypeService`：

- `addUv(page, user)` → `opsForHyperLogLog().add(...)`，对应 `PFADD`，key 前缀 `RedisKeys.HLL_UV`。
- `countUv(page)` → `opsForHyperLogLog().size(...)`，对应 `PFCOUNT`。

HTTP 入口：

- `POST /api/redis/types/hll/add?page=...&user=...`
- `GET /api/redis/types/hll/count?page=...`

演示代码只用了单 key 的 `PFADD`/`PFCOUNT`；生产做"周 UV"时用 `opsForHyperLogLog().union(destKey, key1, key2...)` 对应 `PFMERGE`。

下一步：[GEO](geo.md)；对比精确去重方案见 [Set](set.md)。

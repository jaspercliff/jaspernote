# String

目标：掌握 String 的读写、批量、计数与过期命令，理解 int/embstr/raw 三种编码的切换边界。

String 是 Redis 最基础的类型，value 可以是文本、数字或二进制数据（如图片），最大 512MB。所有其他类型都是用 String 的底层结构 SDS 构建的，见 [SDS](../03-data-structures/sds.md)。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 读写 | SET、GET、GETSET、APPEND、STRLEN |
| 批量 | MSET、MGET（一次往返多个） |
| 计数 | INCR、DECR、INCRBY、INCRBYFLOAT |
| 过期 | SETEX、PSETEX、SETNX、EXPIRE |
| 位操作 | GETRANGE、SETRANGE（Bitmap 的基础，见 [Bitmap](bitmap.md)） |
| 编码 | int / embstr / raw |
| 陷阱 | big key、非原子读改写、缓存与 DB 一致性 |

## 核心命令

### 读写

```bash
SET name jasper              # 写入；覆盖旧值，清除旧 TTL
GET name                     # 读取，不存在返回 nil
GETSET name new              # 返回旧值并设置新值，原子
APPEND name "!"              # 追加，返回新长度
STRLEN name                  # 字节长度（UTF-8 中文占 3 字节）
```

`SET` 的可选参数很常用，能在一个命令里完成"写入 + 过期 + 条件"：

```bash
SET k v EX 60                # 60 秒后过期
SET k v PX 60000             # 毫秒级过期
SET k v NX                   # 仅当 key 不存在时写入（分布式锁基础）
SET k v XX                   # 仅当 key 存在时写入
SET k v KEEPTTL              # 覆盖时保留原 TTL（Redis 6.0+）
```

注意 `SETNX k v` 等价于 `SET k v NX`，但 `SET` 带 `EX NX` 可以原子完成"加锁 + 设过期"，这是生产推荐写法。

### 批量

```bash
MSET k1 v1 k2 v2 k3 v3       # 一次写多个，减少 RTT
MGET k1 k2 k3                # 一次读多个，返回数组
```

批量命令不是原子的（事务/Pipeline 才能保证一组命令整体执行），但能显著减少网络往返。Java 侧 `RedisTemplate.opsForValue().multiGet()` 对应 `MGET`。

### 计数

```bash
SET counter 0
INCR counter                 # +1，不存在时从 0 开始
INCRBY counter 10            # +10
DECR counter                 # -1
INCRBYFLOAT counter 0.5      # 浮点数累加
```

`INCR` 是**原子**的：Redis 单线程串行执行命令，多个客户端同时自增不会丢失更新。Java 里用 `AtomicInteger` 或加锁才能做到同等效果，而 Redis 一条命令就够了。

```bash
# 利用 NX + EX 实现简单分布式锁（生产应再看 10-projects 的红锁/看门狗）
SET lock:order 1 EX 30 NX    # 加锁，返回 OK 表示成功
DEL lock:order               # 释放锁
```

### 范围与二进制

```bash
SETRANGE k 0 "hello"         # 从偏移 0 开始覆盖写
GETRANGE k 0 4               # 取前 5 个字节
```

因为 value 是二进制安全的，String 也能存序列化后的对象、图片字节。但**大 value 是 big key 的主要来源**，一般缓存 JSON 控制在几 KB 内。

## 编码：int / embstr / raw

用 `OBJECT ENCODING key` 可以查看实际编码：

```bash
SET n 100
OBJECT ENCODING n            # "int"

SET s "hello"
OBJECT ENCODING s            # "embstr"

SET big "<很长很长的字符串>"
OBJECT ENCODING big          # "raw"
```

| 编码 | 触发条件 | 说明 |
| --- | --- | --- |
| int | value 是 64 位有符号整数 | 直接把整数存在 ptr 字段，不额外分配内存 |
| embstr | 字符串且长度 ≤ 44 字节 | redisObject 与 SDS 连续分配一次内存，分配/释放都只一次 |
| raw | 字符串且长度 > 44 字节 | redisObject 与 SDS 分开分配，两次内存操作 |

44 字节这个阈值来自 Redis 源码 `OBJ_ENCODING_EMBSTR_SIZE_LIMIT`，对应 64 字节缓存行下 redisObject(16B) + sdshdr8(3B) + 结尾 `\0` 的边界。这个阈值在不同大版本可能有差异，**以 `OBJECT ENCODING` 实测为准**，不要背死数字。

编码转换是单向的：int/embstr 一旦被改造成非整数或超过阈值，就转为 raw，不会再转回来。

## 典型应用场景

1. **数据缓存**：`SET user:1 <json> EX 3600`，最典型的缓存用法。Java 侧用 `RedisConfig` 配置的 `jsonRedisTemplate`，value 用 `GenericJackson2JsonRedisSerializer` 序列化。
2. **计数器**：文章点赞数、库存计数、接口调用次数，`INCR` 天然原子。
3. **分布式锁**：`SET lock:x <token> NX EX 30`，释放时用 Lua 校验 token 再删（见 [10 实战](../10-projects/index.md)）。
4. **限流**：`INCR` + `EXPIRE` 做固定窗口计数，或用 Lua 做滑动窗口。
5. **共享 Session**：`SET session:<id> <json> EX 1800`。

## 关键陷阱

- **big key**：单个 String 过大（经验值 > 10KB 就算大）会拖慢网络传输、阻塞删除。对策：拆字段（改用 Hash）、压缩、缩短 TTL，用 `redis-cli --bigkeys` 巡检。
- **读-改-写非原子**：`GET` 到 Java 内存改完再 `SET` 会丢失并发更新。计数用 `INCR`，复杂逻辑用 Lua 或事务（见 [06 高级](../06-advanced/index.md)）。
- **TTL 被覆盖**：`SET` 不带 KEEPTTL 会清掉原过期时间，导致 key 永不过期。更新缓存时注意 `SET k v EX 3600` 或 `KEEPTTL`。
- **缓存与 DB 双写一致性**：先更新 DB 再删缓存是常见做法，详见 [08 缓存专题](../08-cache/index.md)。
- **批量命令阻塞**：`MGET` 一次取太多 key（如上万）会阻塞较久，控制批次大小。

## 观察点与练习

1. 依次写整数、短串、长串，用 `OBJECT ENCODING` 观察 int → embstr → raw 的变化；再对 int `APPEND` 看是否转为 raw。
2. 开两个 `redis-cli` 同时对同一 key `INCR` 一万次，确认结果是 20000 而不是更小的值。
3. 对同一 key 先 `SET k v EX 60`，再 `SET k v2`，用 `TTL k` 验证过期时间被清除；再用 `SET k v3 KEEPTTL` 验证保留。
4. 用 `SET k v NX EX 30` 演示加锁，另一客户端重复执行应返回 nil。

## 命令复杂度速查

| 命令 | 复杂度 | 说明 |
| --- | --- | --- |
| SET / GET / GETSET | O(1) | 单 key 操作 |
| MSET / MGET | O(N) | N 为 key 个数，减少 RTT 但阻塞时间随 N 增长 |
| INCR / DECR / INCRBY | O(1) | 原子，单线程执行 |
| APPEND | O(1) 均摊 | 有预分配空间时不重分配；首次可能 O(N) |
| STRLEN | O(1) | 直接读 SDS 的 len |
| GETRANGE | O(N) | N 为返回字节数 |
| SETRANGE | O(N) | 可能触发扩容与内存搬移 |

## 一个 key 还是多个 key

缓存对象时有两种常见建模：

```bash
# 方案 A：一个 key 存整个 JSON
SET user:1 '{"name":"jasper","age":30}' EX 3600

# 方案 B：拆成多个 key
SET user:1:name jasper EX 3600
SET user:1:age 30 EX 3600
```

方案 A 读取只需一次 `GET`，但改一个字段要重写整个 value；方案 B 可单独更新，但 key 数量翻倍、TTL 要逐个维护。字段少且整体读写为主时选 A；需要字段级更新和过期时，更好的选择其实是 [Hash](hash.md)——它既能按 field 操作，又只用一个 key。

## Java 实操片段

```java
// 写入带 TTL 的字符串（对应 DataTypeService.setString）
redisTemplate.opsForValue().set("lab:redis:string:k1", "v1", Duration.ofSeconds(60));

// 原子自增（对应 increment）
Long n = redisTemplate.opsForValue().increment("lab:redis:counter:login");

// 批量读取，减少网络往返
List<String> values = redisTemplate.opsForValue()
        .multiGet(List.of("lab:redis:string:k1", "lab:redis:string:k2"));
```

注意 `opsForValue()` 使用的是 `StringRedisTemplate`，value 是纯字符串；存 JSON 对象时用 `RedisConfig` 里的 `jsonRedisTemplate`。

## 配套代码

`infra-redis` 的 `DataTypeService`：

- `setString(key, value, ttlSeconds)` → `opsForValue().set(...)`，TTL 默认是 `RedisDefaults.DEFAULT_TTL_SECONDS`（300 秒）。
- `getString(key)` → 返回 `ValueResponse(key, value, source)`。
- `increment(key)` → `opsForValue().increment(...)`，对应 `INCR`。

HTTP 入口（`DataTypeController`，路径常量在 `RedisEndpoints`）：

- `POST /api/redis/types/string/set`，body 为 `KeyValueRequest(key, value, ttlSeconds)`。
- `GET /api/redis/types/string/get?key=...`
- `POST /api/redis/types/string/incr?key=...`

序列化配置见 `config/RedisConfig`：JSON 模板的 value 用 Jackson，String 模板直接按字符串存储，这就是 Java 侧 value 在 Redis 里的实际存储形态。

下一步：[Hash](hash.md)；想理解 embstr/raw 的内存布局，见 [SDS](../03-data-structures/sds.md) 与 [RedisObject](../03-data-structures/redisobject.md)。

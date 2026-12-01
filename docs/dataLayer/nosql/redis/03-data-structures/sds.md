# SDS（Simple Dynamic String）

目标：理解 Redis 为什么不用 C 字符串，掌握 SDS 的结构、空间预分配与惰性释放策略。

SDS 是 Redis 自己实现的字符串结构，是所有字符串类型的基础：String 的 raw/embstr 编码、Hash 的 field/value、List 的元素，底层都是 SDS。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 为什么不用 C 字符串 | O(N) 长度、二进制不安全、拼接易缓冲区溢出 |
| 结构字段 | len、alloc、flags、buf[] |
| header 类型 | sdshdr5/8/16/32/64，按字符串长度选用 |
| 空间预分配 | 追加时预留空间，减少内存重分配次数 |
| 惰性释放 | 缩短时不立即回收内存，留待复用 |
| 二进制安全 | 可存 `\0`、图片、序列化字节 |
| 编码 | int / embstr / raw（String 的外层编码） |

## 为什么不用 C 字符串

| 问题 | C 字符串 | SDS |
| --- | --- | --- |
| 求长度 | 遍历到 `\0`，O(N) | 直接读 `len`，O(1) |
| 二进制数据 | `\0` 被当作结尾，无法存图片/序列化字节 | 按 `len` 判定长度，二进制安全 |
| 拼接溢出 | 需手动保证目标空间，容易溢出 | 先检查并扩容再拼接，杜绝溢出 |
| 内存重分配 | 每次拼接都可能重分配 | 空间预分配 + 惰性释放，减少次数 |

Redis 的 key、value、客户端缓冲区都频繁做长度读取与追加，O(1) 长度和二进制安全是刚需。

## 结构

```c
struct sdshdr8 {
    uint8_t len;      // 已使用字节数
    uint8_t alloc;    // 分配的字节数（不含 header 和 '\0'）
    unsigned char flags;  // 类型标记，指明是 sdshdr8/16/32/64
    char buf[];       // 柔性数组，存放实际字符串，末尾多 1 字节 '\0'
};
```

![SDS 结构类图](../assets/sds.svg)

SDS 保留了 C 字符串以 `\0` 结尾的习惯，这样可以复用部分 C 字符串函数；但**判断是否结束看的是 `len`，不是 `\0`**，所以 buf 中间可以出现任意字节。

### header 类型

Redis 按字符串长度选用不同大小的 header，避免小字符串被大 header 浪费：

| 类型 | len/alloc 字段宽度 | 适用长度 |
| --- | --- | --- |
| sdshdr5 | 5 bit（已不再使用） | < 32 字节 |
| sdshdr8 | 1 字节 | < 256 字节 |
| sdshdr16 | 2 字节 | < 64KB |
| sdshdr32 | 4 字节 | < 4GB |
| sdshdr64 | 8 字节 | ≥ 4GB |

`flags` 低 3 位记录类型，SDS 通过一个指针即可倒推出 header 起始位置：`sds header = (char*)s - hdrlen`，因此 SDS 对外只暴露 `char*` 指针，使用起来和 C 字符串一样方便。

## 空间预分配

`sdscatlen` 等追加操作在扩容时**多分配一些空间**，避免每次追加都触发 `realloc`：

```text
若追加后 len < 1KB：分配 len * 2（alloc = 2 * len）
若追加后 len >= 1KB：分配 len + 1KB（alloc = len + 1024）
```

举例：

| 操作后 len | 实际 alloc | 空闲空间 |
| --- | --- | --- |
| 20 字节 | 40 字节 | 20 字节 |
| 500 字节 | 1000 字节 | 500 字节 |
| 2KB | 3KB | 1KB |

这样连续追加时，只要空闲空间够用就不触发内存重分配，把 N 次追加的分配成本从 O(N) 降到接近 O(logN)。上限 1KB 是权衡：预分配太多会浪费内存，太少则频繁分配。

## 惰性释放

字符串**缩短**时不立即回收多余空间，而是把 `len` 减小、`alloc` 保持不变，多余空间留给后续追加复用：

```bash
SET k "hello world"     # len = 11
# 内部改写为 "hello"：len = 5，alloc 仍是 11+，空闲 6 字节
```

真正释放由 `sdsRemoveFreeSpace` 完成，在明确需要回收内存时（如大 key 删除、内存紧张）才调用。这与"空间预分配"是一套组合拳：**扩张时多要、收缩时先留**，用少量内存浪费换更少的内存重分配。

## 与 String 编码的关系

String 的外层是 `redisObject`，其 `ptr` 指向 SDS：

| 编码 | 内存布局 | 说明 |
| --- | --- | --- |
| int | 直接存整数在 ptr 字段 | 不分配 SDS，最省 |
| embstr | redisObject + SDS 连续分配一次 | 短串（≤44 字节），一次 malloc/free |
| raw | redisObject 与 SDS 分开分配 | 长串，两次 malloc/free |

用 `OBJECT ENCODING` 可观察；编码转换单向，见 [String](../02-data-types/string.md)。embstr 的 44 字节阈值来自"64 字节缓存行内能否装下 redisObject + 最小 SDS header"的考量，**以实测为准**。

## 典型应用场景

SDS 不直接暴露给客户端，但理解它能解释很多现象：

- `APPEND` 追加很高效：多数情况不用重新分配内存。
- `STRLEN` 是 O(1)：直接读 `len`，和字符串长度无关。
- String 能存 JSON、图片、序列化对象：二进制安全，`\0` 不会截断。
- `MEMORY USAGE` 看到的字节数包含 header 与预分配空间，会略大于 `STRLEN`。

## 关键陷阱

- **预分配带来额外内存**：一个刚写满的字符串可能留着近一倍的空闲空间，大量小字符串累积后内存占用高于预期。
- **惰性释放不等于内存归还**：缩短字符串不会让 `used_memory` 立刻下降；要真正回收需等 key 删除或触发内存整理。
- **不要手动操作 buf**：SDS 指针是 `char*`，但越界写会破坏 header，应用侧通过 Redis 命令操作即可。
- **版本细节**：Redis 7 起 sdshdr5 实际不再使用，新的实现里 flags 编码也有所调整；学习时抓住"len/alloc/type + 连续 buf"的核心思想即可。

## 观察点与练习

1. `SET k abc`，`STRLEN k` 和 `OBJECT ENCODING k` 分别看到什么？再用 `APPEND k def` 观察编码是否变化。
2. 用 `MEMORY USAGE k` 对比 `STRLEN k`，理解 header 与预分配空间带来的差值。
3. 写入含 `\0` 的二进制值（如用 `redis-cli --raw` 配合二进制文件），验证 `STRLEN` 返回的是完整字节数而非截断值。
4. 反复 `APPEND` 一个小 key，观察 `used_memory`（`INFO memory`）的增长是否呈阶梯式而非逐字节。

## SDS API 速查

| API | 作用 | 关键性质 |
| --- | --- | --- |
| `sdsnewlen(init, len)` | 按指定长度创建 | 二进制安全，按 len 而非 `\0` 结束 |
| `sdslen(s)` | 返回已用字节数 | O(1)，读 header.len |
| `sdsalloc(s)` | 返回已分配字节数 | 用于判断剩余空间 |
| `sdscatlen(s, t, len)` | 追加数据 | 触发空间预分配 |
| `sdscpy(s, t)` | 复制覆盖 | 长度不足时扩容 |
| `sdsrange(s, start, end)` | 截取子串 | 修改 len，不立即释放空间（惰性释放） |
| `sdstrim(s, cset)` | 去首尾字符 | 同样只改 len |
| `sdsfree(s)` | 释放 | 指针前移找到 header 再 free |
| `sdsRemoveFreeSpace(s)` | 去掉空闲空间 | 真正回收内存，用于内存整理 |

注意 `sdsrange`/`sdstrim` 只改 `len` 不释放内存——这就是前面说的惰性释放，上层 `SETRANGE`、`GETRANGE` 等命令的底层行为与之对应。

## 定量对比：C 字符串 vs SDS

假设要拼接 1 万次短字符串，每次追加 10 字节：

| 指标 | C 字符串 | SDS（预分配生效） |
| --- | --- | --- |
| 求长度 | 每次 O(N)，累计 O(N²) | 每次 O(1) |
| 内存重分配 | 接近 1 万次 | 约十几到几十次 |
| 溢出风险 | 需手动管理，易出错 | 库函数自动扩容 |
| 中途出现 `\0` | 被截断 | 正常存储 |

虽然 Redis 命令层面很少逐字节拼接，但客户端输出缓冲区、AOF 缓冲区、Lua 脚本结果都会频繁追加 SDS，预分配策略直接减少了这些路径的 `realloc` 系统调用。

## 配套代码

SDS 是 Redis 内部实现，Java 侧无直接对应类。可对照 `infra-redis` 的：

- `config/RedisConfig`：`StringRedisSerializer` 把 Java 字符串编码为 UTF-8 字节，这些字节最终以 SDS 的形态存在 Redis 里；`GenericJackson2JsonRedisSerializer` 存的 JSON 字节同样是二进制安全的 SDS。
- `DataTypeService.setString` / `getString`：String 的读写入口，配合 `OBJECT ENCODING` 观察服务端编码。

下一步：[Dict](dict.md)；回到总览见 [03 底层数据结构](index.md)。

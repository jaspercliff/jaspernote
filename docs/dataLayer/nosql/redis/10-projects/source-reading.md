# Redis 源码阅读顺序

目标：按"启动 → 网络 → 命令执行 → 数据结构 → 持久化 → 复制"的顺序读源码，每一步都有明确的文件和关注点，不迷路。

读源码最常见的失败方式是"从 `main()` 开始一路跟下去，三天后放弃"。正确做法是**带着问题读**：先想"一条 SET 命令是怎么从网络进来、被解析、写到内存、最后落盘的"，再去代码里找答案。

## 知识清单

| 阶段 | 关注问题 | 主要文件 |
| --- | --- | --- |
| 准备 | 编译、启动、调试环境 | `README.md`、`Makefile`、`src/Makefile`、`redis.conf` |
| 启动 | 入口、初始化、事件循环 | `server.c`、`ae.c` |
| 网络 | 连接建立、命令读取、响应写回 | `networking.c` |
| 命令 | 命令表、解析、分发、执行 | `commands.def`、`server.c` |
| 结构 | 对象系统、SDS、Dict | `object.c`、`sds.c`、`dict.c` |
| 数据类型 | String 与 ZSet 的命令实现 | `t_string.c`、`t_zset.c` |
| 内存 | 过期删除、淘汰、异步释放 | `expire.c`、`evict.c`、`lazyfree.c` |
| 持久化 | RDB 与 AOF | `rdb.c`、`aof.c` |
| 复制 | 主从同步与故障转移 | `replication.c`、`sentinel.c`、`cluster.c` |

## 阅读路径

```mermaid
flowchart TD
    S1[1 准备与编译] --> S2[2 启动入口 server.c]
    S2 --> S3[3 事件循环 ae.c]
    S3 --> S4[4 网络与协议 networking.c]
    S4 --> S5[5 命令解析与执行 commands.def/server.c]
    S5 --> S6[6 对象系统 object.c/sds.c/dict.c]
    S6 --> S7[7 String 命令 t_string.c]
    S7 --> S8[8 ZSet 与跳表 t_zset.c]
    S8 --> S9[9 过期与内存淘汰 expire.c/evict.c]
    S9 --> S10[10 持久化与复制 rdb.c/aof.c/replication.c]
```

前 5 步是一条**请求处理主线**，跟着一条命令走通；后 5 步是**横向能力**，按兴趣分批读，不必一次读完。

## 10 步顺序与每步看什么

### 第 1 步：准备与编译

```bash
git clone https://github.com/redis/redis.git
cd redis && make -j$(nproc)
src/redis-server --port 6399
```

看 `README.md`、`Makefile`、`src/Makefile`，重点：源码版本（建议 7.x）、编译产物在 `src/`、调试用 `gdb` 或加日志。先用起来再读代码，别在没跑起来的代码上耗时间。

### 第 2 步：启动入口 `server.c`

看 `main()` → `initServerConfig()` → `initServer()` → `aeMain()`。关注：全局结构 `redisServer`（在 `server.h`）保存了什么状态、事件循环何时启动、配置从哪里加载。

### 第 3 步：事件循环 `ae.c`

看 `aeMain()` → `aeProcessEvents()`，以及 `ae_epoll.c`（Linux 用 epoll）。关注：I/O 多路复用如何把"就绪的 socket"变成回调，时间事件如何处理（过期清理、后台任务）。这对应 [05 核心原理](../05-core-principles/index.md) 的单线程模型。

### 第 4 步：网络与协议 `networking.c`

看三个关键回调：`acceptTcpHandler()`（建连）、`readQueryFromClient()`（读命令）、`addReply()`（写响应）。关注：`client` 结构、输入缓冲区、RESP 协议解析。理解"为什么一个慢命令会阻塞所有人"——它们都在同一个事件循环里。

### 第 5 步：命令解析与执行 `commands.def` + `server.c`

看 `commands.def`（Redis 7+ 的命令元数据表）、`processCommand()`、`call()`。关注：命令如何查表、参数个数与权限校验、调用命令实现函数、慢日志记录点。

### 第 6 步：对象系统与底层结构 `object.c` / `sds.c` / `dict.c`

看 `redisObject`（type / encoding / ptr）、`sds.h` 的字符串结构、`dict.c` 的哈希表与 rehash。关注：

- 同一个 type 在不同规模下切换 encoding（如 Hash 从 listpack 到 hashtable）；
- SDS 相比 C 字符串为什么能 O(1) 取长度、二进制安全；
- Dict 的渐进式 rehash 如何避免一次性迁移阻塞主线程。

对应 [03 底层数据结构](../03-data-structures/index.md)。

### 第 7 步：String 命令 `t_string.c`

看 `setCommand()` / `getCommand()` 的实现。关注：TTL 参数如何解析、`SET NX EX` 在源码里怎么判断、`redisObject` 如何创建与释放。读完这一篇，回头看 [分布式锁](lock-and-limiter.md) 的 `SET NX EX` 会有"原来如此"的感觉。

### 第 8 步：ZSet 与跳表 `t_zset.c`

看 `zaddCommand()`、`zslInsert()`（跳表插入）。关注：ZSet 为什么用"字典 + 跳表"双结构（字典按 member 查 score，跳表按 score 范围查）、同分成员如何按字典序排列。对应 [排行榜与延迟队列](ranking-delayqueue.md)。

### 第 9 步：过期删除与内存淘汰 `expire.c` / `evict.c` / `lazyfree.c`

看 `expireIfNeeded()`（惰性删除）、`activeExpireCycle()`（定期删除）、淘汰策略入口、`lazyfreeGetFreeEffort()`（大 Key 异步释放）。关注：为什么过期不是到点立即删、`maxmemory` 触发淘汰的判定、`UNLINK` 为什么比 `DEL` 快。对应 [05 核心原理](../05-core-principles/index.md) 与 [热 Key 与大 Key](../08-cache/hot-and-big-key.md)。

### 第 10 步：持久化与复制 `rdb.c` / `aof.c` / `replication.c`

看 `rdbSave()` / `rdbLoad()`、AOF 写入与 `rewriteAppendOnlyFile()`、`replication.c` 的全量同步与增量同步（`PSYNC`）。关注：fork + Copy-on-Write、AOF 重写缓冲区、复制偏移量与积压缓冲。对应 [04 持久化](../04-persistence/index.md) 与 [07 高可用](../07-high-availability/index.md)。`cluster.c` / `sentinel.c` 放到最后按兴趣读。

## 工具箱：让源码可读

| 工具 | 用法 | 解决的痛点 |
| --- | --- | --- |
| `gdb` | `break processCommand`，再用 redis-cli 发命令看调用栈 | 搞不清函数从哪调用 |
| 日志打点 | 在关键函数加 `serverLog(LL_NOTICE, ...)` 后重编译 | 想知道参数实际值 |
| `strace` | `strace -p <pid> -e trace=epoll_wait,read,write` | 想看系统调用与网络行为 |
| LSP / clangd | 跳转到定义、查找引用 | 大型代码库里迷路 |
| `INFO commandstats` | 运行时看命令调用次数与耗时 | 想确认哪条命令真的执行了 |

改动源码后增量构建即可：`make -j$(nproc)`，通常几秒完成。实验完记得恢复代码，别把调试日志带进后续实验。

## 概念到代码的映射

读笔记时记住的结论，都能在源码里找到对应实现：

| 笔记里的概念 | 源码位置 |
| --- | --- |
| 单线程事件循环 | `ae.c:aeMain` / `ae_epoll.c` |
| RESP 协议解析 | `networking.c:readQueryFromClient` |
| `SET NX EX` | `t_string.c:setCommand` + `server.c:processCommand` |
| Lua 原子执行 | `script.c:evalCommand` |
| SDS 动态字符串 | `sds.c` / `sds.h` |
| Dict 渐进式 rehash | `dict.c:dictRehash` |
| ZSet 跳表 | `t_zset.c:zslInsert` |
| 惰性 / 定期删除 | `expire.c:expireIfNeeded` / `activeExpireCycle` |
| 大 Key 异步释放 | `lazyfree.c` |
| RDB / AOF | `rdb.c` / `aof.c` |
| 主从复制 | `replication.c` |

这张表是最实用的索引：想验证哪个结论，直接跳到对应文件。

## 常见误区

- **从第 1 行顺读**：`server.h` 有几千行，从头读必然放弃；按主线跳着读。
- **纠结每个宏**：头文件里大量宏和位运算，先理解语义，不纠结写法。
- **只追最新分支**：master 变动快，选一个稳定 tag（如 7.2）对照笔记。
- **只看不验证**：改一行日志、下一次断点，比读十页都有效。

## 怎么读才不放弃

1. **每步只回答一个问题**：比如第 4 步只问"读到的字节怎么变成命令结构"，别顺手钻进协议细节。
2. **打日志验证**：在 `processCommand()` 里加一行打印命令名，重新编译，观察执行路径。
3. **用 `gdb` 断点**：`break processCommand`，`redis-cli` 发一条命令，看调用栈从哪来。
4. **对照笔记**：每读完一步，回到对应阶段的笔记，把"原来书上说的是什么"补上。
5. **不要死磕**：某个函数看半小时没头绪就跳过，先记住它在链路中的位置，后面自然会连上。

## 观察点与练习

1. 在 `networking.c:readQueryFromClient` 加日志，打印收到的原始 RESP 内容，对照 `redis-cli` 发出的命令。
2. 在 `server.c:processCommand` 加日志，确认一条 `SET` 最终调用的是 `setCommand`。
3. 用 `gdb` 在 `dict.c` 的 rehash 函数打断点，批量写入数据触发扩容，观察渐进式迁移过程。
4. 编译一个开关，把 `activeExpireCycle()` 关掉，观察过期 key 是否只能靠惰性删除回收——理解"定期删除"的意义。
5. 用 LSP 的"查找引用"看 `addReply()` 被哪些地方调用，理解响应写回的入口为什么集中。
6. 对照"概念到代码的映射"表，随机挑三条结论跳到源码验证，确认自己能独立定位。
7. 在 `setCommand()` 加一行日志，发一条 `SET k v EX 10`，确认过期时间参数在源码里如何被解析并写入 `expire` 字典。

源码阅读不是一次性任务：做完第一轮后，随着每个阶段的学习回来重读对应章节，会有新的收获。

下一步：回到 [Redis 学习路线](../index.md)，按需要复习任意阶段。

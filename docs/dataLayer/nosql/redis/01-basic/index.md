# 01 基础

目标：能独立部署 Redis，用 `redis-cli` 完成数据读写、配置修改、过期时间管理。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| Redis 介绍 | 是什么、应用场景、特点 |
| 安装部署 | Linux 安装、Docker、源码编译 |
| 配置文件 | redis.conf、端口、绑定地址、密码 |
| 客户端 | redis-cli、PING、INFO、CLIENT |
| Key 管理 | KEYS、SCAN、EXISTS、TYPE、DEL |
| Key 过期 | EXPIRE、PEXPIRE、TTL、PERSIST |
| 数据库 | SELECT、FLUSHDB、FLUSHALL |
| 配置管理 | CONFIG GET、CONFIG SET |
| 服务管理 | SHUTDOWN、MONITOR |

## 安装与启动

Docker（推荐，配套 `infra-redis/docker-compose.yml`）：

```bash
docker compose up -d          # 起 Redis 7.4，RDB + AOF 都开
docker exec -it lab-redis redis-cli
```

Linux 源码编译：

```bash
make -j$(nproc) && make install
redis-server /path/to/redis.conf
```

## 最常用的命令

```bash
redis-cli -h 127.0.0.1 -p 6379

PING                 # PONG
INFO server          # 版本、进程号、端口
INFO memory          # used_memory、maxmemory
INFO clients         # connected_clients
DBSIZE               # key 数量
SCAN 0               # 游标遍历，生产禁用 KEYS
```

## Key 管理：为什么用 SCAN 不用 KEYS

`KEYS pattern` 一次遍历整个键空间，数据量大时会阻塞主线程（单线程模型，见 [05 核心原理](../05-core-principles/index.md)）。
`SCAN cursor [MATCH pattern] [COUNT n]` 分批返回，每次只扫一小部分，通过游标递增直到返回 0。

```bash
SCAN 0 MATCH 'lab:redis:*' COUNT 100
# 1) "17"          下次游标
# 2) 1) "lab:redis:..."  本批 key
```

注意：`SCAN` 不保证一次性返回全部匹配项，可能重复，需要客户端去重；这是它换取不阻塞的代价。

## Key 过期

```bash
SET k v EX 60        # 60 秒后过期
SET k v PX 60000     # 毫秒级过期
EXPIRE k 60          # 对已有 key 设置过期
TTL k                # 剩余秒数：-1 永不过期，-2 不存在
PERSIST k            # 移除过期时间
```

过期 key 的删除不是到点立即执行，而是**惰性删除 + 定期删除**结合，见 [05 核心原理](../05-core-principles/index.md)。

## 配置管理

```bash
CONFIG GET maxmemory
CONFIG SET maxmemory 256mb
CONFIG GET appendonly
```

生产改配置优先改 `redis.conf` 并用 `CONFIG REWRITE` 落盘，避免重启后丢失。
查看每个配置项的默认值和含义：Redis 官方文档的 `redis.conf` 注释。

## 观察点与练习

1. `INFO memory` 看 `used_memory_human` 与 `maxmemory_human`，理解内存水位。
2. 写 10 万个 key 前后对比 `DBSIZE`，再用 `SCAN` 分批遍历，感受 `KEYS` 的风险。
3. 对同一 key 反复 `EXPIRE` / `TTL` / `PERSIST`，验证过期时间可被覆盖与清除。
4. `MONITOR` 会实时打印所有命令，仅调试用，生产禁止长期开启（性能损耗大）。

## 配套代码

`infra-redis` 对应入口：

- `GET /api/redis/info`、`/api/redis/slowlog` → `InspectionService`
- `POST /api/redis/types/string/set`，`GET /api/redis/types/string/get`

下一步：[02 核心数据类型](../02-data-types/index.md)。

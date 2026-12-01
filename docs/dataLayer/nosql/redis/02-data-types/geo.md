# GEO

目标：掌握 GEO 的添加、坐标查询与附近搜索命令，理解它本质是 ZSet + Geohash 的封装，能实现"附近门店/的人"。

GEO 是 Redis 3.2 引入的地理位置类型。**它不是独立底层结构**，而是把经纬度编码成 Geohash 后存进 ZSet（score 是 Geohash 对应的整数值），见 [ZSet](zset.md)。

## 知识清单

| 知识点 | 具体内容 |
| --- | --- |
| 写入 | GEOADD |
| 坐标 | GEOPOS、GEOHASH |
| 距离 | GEODIST |
| 搜索 | GEOSEARCH、GEOSEARCHSTORE（Redis 6.2+） |
| 旧命令 | GEORADIUS、GEORADIUSBYMEMBER（6.2 起标记弃用） |
| 本质 | ZSet + Geohash 编码，score 为 52 位整数 |
| 场景 | 附近的人、门店检索、配送范围 |
| 陷阱 | 精度限制、大半径结果集、极点与日期变更线、旧命令弃用 |

## 核心命令

### 添加位置

```bash
GEOADD sicily 13.361389 38.115556 "Palermo" 15.087269 37.502669 "Catania"
# 返回新增成员数（已存在则更新坐标，返回 0）
```

经纬度顺序是 **经度 longitude 在前、纬度 latitude 在后**，写反会得到完全错误的位置。配套 `model/GeoPoint(name, longitude, latitude)` 也遵循这个顺序。

### 取坐标与 Geohash

```bash
GEOPOS sicily Palermo         # 返回 (经度, 纬度)，不存在返回 nil
GEOHASH sicily Palermo        # 返回 Geohash 字符串，如 "sqc8b49rny0"
```

Geohash 是把二维经纬度编码成一维字符串，前缀越长精度越高。Redis 内部用 52 位整数表示，对应约厘米级精度；你可以通过 `GEOHASH` 取出前几位自行做分桶。

### 距离

```bash
GEODIST sicily Palermo Catania        # 默认单位 m
GEODIST sicily Palermo Catania km     # km / mi / ft
```

### 附近搜索

Redis 6.2 起推荐用 `GEOSEARCH`：

```bash
GEOSEARCH sicily FROMLONLAT 15 37 BYRADIUS 200 km ASC
GEOSEARCH sicily FROMMEMBER Palermo BYRADIUS 200 km ASC COUNT 10

GEOSEARCH sicily FROMLONLAT 15 37 BYBOX 400 400 km ASC COUNT 10
```

- `FROMLONLAT` 指定圆心坐标，`FROMMEMBER` 用已有成员作圆心。
- `BYRADIUS` 按半径搜索，`BYBOX` 按矩形范围搜索。
- `ASC` / `DESC` 按距离排序，`COUNT n` 限制返回数量。
- `WITHCOORD` / `WITHDIST` / `WITHHASH` 附加坐标、距离、Geohash。

旧版命令（仍可用，但 6.2 起弃用，新代码优先用 GEOSEARCH）：

```bash
GEORADIUS sicily 15 37 200 km WITHDIST ASC COUNT 10
GEORADIUSBYMEMBER sicily Palermo 200 km ASC
```

结果落盘用 `GEOSEARCHSTORE destination source ...`，等价于把搜索结果存到另一个 ZSet。

## 原理：为什么是 ZSet

```mermaid
flowchart LR
    A[经度/纬度] --> B[Geohash 编码]
    B --> C[52 位整数]
    C --> D[作为 ZSet 的 score]
    E[成员名] --> F[ZSet 的 member]
    D --> G[ZSet: key -> member + score]
    G --> H[按 score 范围查询 = 附近搜索]
```

GEO 复用了 ZSet 的按 score 范围查询能力：地理位置相近的点，其 Geohash 整数也相近，于是"找附近"变成"在 ZSet 里按 score 取一段范围"，再对候选点用经纬度做精确距离过滤。

所以 GEO 完全继承 ZSet 的特性：

```bash
TYPE sicily                  # "zset"
ZCARD sicily                 # 成员数量，GEO 没有单独的 GCARD
ZREM sicily Palermo          # 删除成员用 ZREM
```

**GEO 没有独立的删除命令**，用 `ZREM` 即可。

## 典型应用场景

1. **附近门店 / 的人**：`GEOSEARCH FROMMEMBER user:1 BYRADIUS 5 km ASC COUNT 20`。
2. **配送范围判断**：`GEODIST` 判断用户与门店距离是否在配送范围内。
3. **签到打卡**：记录地点坐标，计算距离判断是否在签到点附近。
4. **地理围栏**：`GEOSEARCH BYBOX` 搜索矩形区域内的设备。

## 关键陷阱

- **经纬度顺序**：`GEOADD key longitude latitude member`，顺序写反是高频错误。
- **精度有限**：Geohash 编码有精度上限，极小范围（厘米级）区分能力有限；对精度要求极高的场景需专业地理库。
- **大半径结果集**：`BYRADIUS` 半径过大可能返回海量成员，务必配合 `COUNT`，否则阻塞主线程。
- **极点与日期变更线**：跨 180° 经线或极地附近搜索时，Geohash 相邻性会失效，结果可能异常。
- **成员唯一**：同名成员会覆盖坐标；用业务 ID 作 member 时要保证唯一。
- **旧命令弃用**：`GEORADIUS` 系列在 Redis 6.2 起弃用，新项目用 `GEOSEARCH`。

## 观察点与练习

1. 添加两个地点后用 `GEOPOS` 与 `GEOHASH` 观察坐标与编码结果，确认经纬度顺序。
2. 用 `GEODIST` 分别以 m/km 为单位查看距离，理解单位参数。
3. 用 `GEOSEARCH ... BYRADIUS 200 km WITHDIST ASC` 观察结果按距离排序。
4. 用 `ZREM` 删除一个 GEO 成员，再用 `GEOPOS` 验证返回 nil，理解"GEO 就是 ZSet"。

## 命令复杂度速查

| 命令 | 复杂度 | 说明 |
| --- | --- | --- |
| GEOADD | O(logN) | 底层是 ZADD |
| GEOPOS / GEOHASH | O(1) | 按 member 查 ZSet |
| GEODIST | O(1) | 取两点坐标计算 |
| GEOSEARCH | O(logN + M) | M 为返回成员数 |
| ZREM（删除 GEO 成员） | O(logN) | GEO 无专用删除命令 |

大范围搜索时 M 可能很大，`COUNT` 是控制阻塞时间的关键参数。

## Geohash 精度参考

Geohash 字符串越长，表示的范围越小。Redis 内部用 52 位整数，精度约厘米级；对外 `GEOHASH` 返回的字符串可用于自己做粗粒度分桶：

| Geohash 长度 | 大致精度 |
| --- | --- |
| 1 | ±2500 km |
| 3 | ±39 km |
| 5 | ±4.9 km |
| 7 | ±610 m |
| 9 | ±76 m |
| 12 | ±0.1 m |

业务上做"同城/同区"筛选时，可用 Geohash 前缀分桶减少候选集，再用 `GEODIST` 精确计算距离。

## GEOSEARCH 参数速查

| 参数 | 含义 |
| --- | --- |
| `FROMMEMBER member` | 以已有成员为圆心 |
| `FROMLONLAT lon lat` | 以指定经纬度为圆心 |
| `BYRADIUS r unit` | 半径范围（m/km/ft/mi） |
| `BYBOX w h unit` | 矩形范围 |
| `ASC` / `DESC` | 按距离从近到远 / 从远到近 |
| `COUNT n` | 限制返回条数 |
| `WITHCOORD` / `WITHDIST` / `WITHHASH` | 附加坐标 / 距离 / Geohash |
| `STORE key` | 结果存到指定 key（GEOSEARCHSTORE） |

## Java 实操片段

```java
// 对应 DataTypeService.addGeo：经度在前、纬度在后
redisTemplate.opsForGeo().add("lab:redis:geo:",
        new Point(113.95, 22.54), "shenzhen");

// 对应 nearby：以某点为圆心按半径搜索
Circle circle = new Circle(113.95, 22.54, 5); // 半径 5km
GeoResults<RedisGeoCommands.GeoLocation<String>> results =
        redisTemplate.opsForGeo().radius("lab:redis:geo:", circle);

// Spring Data Redis 3.x 可用 GeoSearch 对应 GEOSEARCH
GeoSearch search = GeoSearch.geoSearch()
        .fromCoordinate(new Coordinate(113.95, 22.54))
        .byRadius(new Distance(5, Metrics.KILOMETERS))
        .sort(SortOrder.ASC).count(10).build();
GeoResults<RedisGeoCommands.GeoLocation<String>> near =
        redisTemplate.opsForGeo().search("lab:redis:geo:", search);
```

`Point` 的构造顺序是 `(x=经度, y=纬度)`，与 `GEOADD key longitude latitude member` 一致。

## 配套代码

`infra-redis` 的 `DataTypeService`：

- `addGeo(GeoPoint point)` → `opsForGeo().add(RedisKeys.GEO_NEARBY, new Point(lon, lat), name)`，对应 `GEOADD`，key 为 `RedisKeys.GEO_NEARBY`（`lab:redis:geo:`）。
- `nearby(name, radiusKm)` → 先 `opsForGeo().position(...)` 取中心点，再 `opsForGeo().radius(...)` 用 `Circle` 按半径搜索，返回名称列表。演示用的是旧版 `radius` 风格 API，生产可改用 `geoSearch` 对应 `GEOSEARCH`。

HTTP 入口：

- `POST /api/redis/types/geo/add`，body 为 `model/GeoPoint(name, longitude, latitude)`。
- `GET /api/redis/types/geo/nearby?name=...&radiusKm=...`，默认半径 `RedisDefaults.RADIUS_KM_DEFAULT`（5km）。

下一步：[Stream](stream.md)；底层 ZSet 机制见 [Skiplist](../03-data-structures/skiplist.md)。

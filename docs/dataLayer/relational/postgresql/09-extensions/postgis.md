---
sidebar_position: 2
---
# PostGIS

PostGIS 是 PostgreSQL 的空间数据库扩展，用于存储、查询和分析地理空间数据。

## 主要能力

- 空间数据类型：`geometry`、`geography`。
- 空间索引：GiST。
- 距离、面积、长度、相交、包含等空间计算。
- 坐标转换和地理编码集成。
- 与 QGIS、GIS 工具和地图服务配合。

## 安装

```sql
CREATE EXTENSION IF NOT EXISTS postgis;

SELECT PostGIS_Version();
```

## 简单示例

```sql
CREATE TABLE places (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    location geography(Point, 4326) NOT NULL
);

CREATE INDEX idx_places_location ON places USING gist (location);

INSERT INTO places (name, location)
VALUES ('Shanghai', ST_SetSRID(ST_MakePoint(121.4737, 31.2304), 4326)::geography);
```

查询附近地点：

```sql
SELECT
    name,
    ST_Distance(location, ST_SetSRID(ST_MakePoint(121.4737, 31.2304), 4326)::geography) AS distance_m
FROM places
ORDER BY location <-> ST_SetSRID(ST_MakePoint(121.4737, 31.2304), 4326)::geography
LIMIT 10;
```

## 使用建议

- 明确坐标系和 SRID，经纬度通常使用 `4326`。
- 距离计算使用 `geography`，平面分析可使用 `geometry`。
- 为空间列建立 GiST 索引。
- 大范围空间查询结合边界框和精确条件。
- 生产环境固定 PostGIS 版本，并在升级 PostgreSQL 前验证兼容性。

更多扩展内容见 [扩展生态](./index.md)。

---
sidebar_position: 2
---
# 数据类型

## 类型选择原则

1. 优先选择能表达业务语义的最简单类型。
2. 金额使用 `numeric`，不要使用 `real` 或 `double precision`。
3. 时间记录通常使用 `timestamptz`，统一以 UTC 或带时区方式存储。
4. 字符串长度不确定时优先使用 `text`，需要长度约束时再使用 `varchar(n)`。
5. JSON 数据优先考虑 `jsonb`。
6. 主键可使用 `bigint` Identity 或 UUID，根据分布式、索引体积和可读性选择。

## 数值类型

| 类型 | 范围或精度 | 常见用途 |
| --- | --- | --- |
| `smallint` | -32768 ~ 32767 | 小整数、状态值 |
| `integer` | -2147483648 ~ 2147483647 | 普通整数 |
| `bigint` | 约 ±9.22 × 10^18 | 主键、大整数 |
| `numeric(p,s)` / `decimal(p,s)` | 精确十进制 | 金额、税率 |
| `real` | 约 6 位十进制精度 | 对精度要求低的科学计算 |
| `double precision` | 约 15 位十进制精度 | 科学计算、浮点数据 |

```sql
CREATE TABLE accounts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    balance numeric(18, 2) NOT NULL DEFAULT 0,
    rate double precision
);
```

`numeric(18, 2)` 最多 16 位整数和 2 位小数。金额计算应尽量在数据库中使用 `numeric`，避免浮点误差。

## 字符类型

| 类型 | 特点 |
| --- | --- |
| `char(n)` | 定长字符串，不足时补空格，通常不推荐 |
| `varchar(n)` | 带最大长度的变长字符串 |
| `text` | 不限长度的变长字符串 |
| `name` | 内部对象名类型，通常不用于业务数据 |

PostgreSQL 中 `text` 和 `varchar` 的性能基本相同。`varchar(n)` 的价值是约束长度，而不是提升性能。

```sql
CREATE TABLE articles (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title varchar(200) NOT NULL,
    content text NOT NULL
);
```

常用字符串函数：

```sql
SELECT
    concat('hello', ' ', 'world') AS a,
    concat_ws('-', '2026', '11', '27') AS b,
    length('你好') AS c,
    lower('ABC') AS d,
    upper('abc') AS e,
    substring('abcdef' FROM 2 FOR 3) AS f,
    trim('  hello  ') AS g,
    replace('a-b-c', '-', '/') AS h,
    split_part('a,b,c', ',', 2) AS i;
```

## 布尔类型

```sql
CREATE TABLE features (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    enabled boolean NOT NULL DEFAULT true
);

SELECT * FROM features WHERE enabled;
SELECT * FROM features WHERE NOT enabled;
```

PostgreSQL 支持 `true`、`false`、`null`，也常见 `t`、`f`、`yes`、`no`、`1`、`0` 等输入形式。

## 日期与时间类型

| 类型 | 说明 |
| --- | --- |
| `date` | 只包含日期 |
| `time [without time zone]` | 只包含时间 |
| `time with time zone` | 带时区的日内时间 |
| `timestamp [without time zone]` | 不包含时区信息 |
| `timestamp with time zone` / `timestamptz` | 带时区语义的时间点 |
| `interval` | 时间间隔 |

`timestamptz` 不保存原始时区名称，它保存的是一个可以转换为任意时区的时间点。展示时由会话时区决定。

```sql
SHOW timezone;
SET timezone TO 'Asia/Shanghai';

SELECT
    now() AS now_with_tz,
    current_date AS today,
    current_timestamp AS transaction_start,
    date_trunc('month', now()) AS month_start,
    now() + interval '1 day 2 hours' AS later;
```

时间范围：

```sql
SELECT *
FROM orders
WHERE created_at >= '2026-01-01 00:00:00+08'::timestamptz
  AND created_at <  '2026-02-01 00:00:00+08'::timestamptz;
```

对时间列做范围查询时，推荐使用“左闭右开”区间，避免 `BETWEEN` 在毫秒精度下的边界问题。

## UUID

```sql
CREATE TABLE documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title text NOT NULL
);

INSERT INTO documents (title) VALUES ('PostgreSQL') RETURNING id;
```

PostgreSQL 13 起 `gen_random_uuid()` 已内置，不再必须安装 `uuid-ossp`。

UUID 的优缺点：

- 优点：全局唯一，适合分布式系统、外部接口、数据合并。
- 缺点：随机 UUID 体积较大，写入 B-Tree 时更容易造成页分裂和索引膨胀。
- 主键如果使用 UUID，可考虑有序 UUID 或 ULID，但应权衡实现复杂度。

## JSON 与 JSONB

| 类型 | 特点 |
| --- | --- |
| `json` | 保留原始文本，不重复解析输入，不提供索引支持 |
| `jsonb` | 二进制格式，去掉重复键，键顺序不保留，支持 GIN 索引和丰富操作符 |

```sql
CREATE TABLE user_profiles (
    user_id bigint PRIMARY KEY,
    profile jsonb NOT NULL DEFAULT '{}'::jsonb
);

INSERT INTO user_profiles (user_id, profile)
VALUES (1, '{"name":"Alice","age":28,"tags":["admin","vip"]}');

SELECT
    profile ->> 'name' AS name,
    profile -> 'tags' ->> 0 AS first_tag
FROM user_profiles;
```

详细用法见 [JSONB 与数组](../03-advanced-sql/jsonb.md)。

## 数组

PostgreSQL 数组可以保存固定或可变长度的同类型元素：

```sql
CREATE TABLE posts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tags text[] NOT NULL DEFAULT '{}'
);

INSERT INTO posts (tags) VALUES (ARRAY['postgres', 'database']);

SELECT * FROM posts WHERE 'postgres' = ANY(tags);
SELECT * FROM posts WHERE tags @> ARRAY['database'];
```

常见操作：

```sql
SELECT
    array_length(ARRAY[1, 2, 3], 1) AS len,
    array_append(ARRAY[1, 2], 3) AS appended,
    array_cat(ARRAY[1, 2], ARRAY[3, 4]) AS concatenated,
    unnest(ARRAY['a', 'b']) AS item;
```

数组适合标签、简单列表等场景。如果元素本身是复杂实体，通常应设计成独立表并通过外键关联。

## 枚举类型

```sql
CREATE TYPE order_status AS ENUM ('CREATED', 'PAID', 'SHIPPED', 'CANCELLED');

CREATE TABLE orders (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    status order_status NOT NULL DEFAULT 'CREATED'
);
```

枚举的优点：

- 语义清晰，数据库层限制非法值。
- 存储紧凑，比较效率高。

注意事项：

- `ALTER TYPE ... ADD VALUE` 不能在所有旧版本的事务块中随意执行，升级脚本应单独提交。
- 枚举值不能直接删除，通常需要重建类型或改用引用表加检查约束。
- 状态需要频繁扩展、存储额外属性或跨系统共享时，使用状态表更灵活。

## 网络地址类型

| 类型 | 说明 |
| --- | --- |
| `inet` | IPv4 或 IPv6 主机地址，可带子网掩码 |
| `cidr` | 网络地址 |
| `macaddr` | MAC 地址 |
| `macaddr8` | 8 字节 MAC 地址 |

```sql
SELECT '192.168.1.1'::inet;
SELECT '192.168.1.0/24'::cidr;
SELECT inet '192.168.1.1' << inet '192.168.1.0/24' AS contained;
```

## 二进制与其他类型

| 类型 | 说明 |
| --- | --- |
| `bytea` | 二进制数据 |
| `xml` | XML 数据 |
| `money` | 货币类型，但格式化受区域设置影响，业务金额通常仍推荐 `numeric` |
| `tsvector` / `tsquery` | 全文检索类型 |
| `point` / `line` / `lseg` / `box` | 基础几何类型，复杂空间能力使用 PostGIS |

## 序列相关类型

`serial` 是历史写法，内部仍是序列：

```sql
CREATE TABLE old_style (
    id serial PRIMARY KEY,
    name text
);
```

新项目更推荐 Identity：

```sql
CREATE TABLE new_style (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text
);
```

Identity 的所有权由数据库自动管理，删除表时序列也会自动删除。

## 类型转换

```sql
SELECT
    '123'::integer AS a,
    CAST('2026-11-27' AS date) AS b,
    to_number('1,234.56', '9,999.99') AS c,
    to_char(1234.5, 'FM9999990.00') AS d;
```

常见错误：

- 空字符串不能直接转换为整数：`''::integer` 会报错。
- `NULL::integer` 仍然是 `NULL`。
- 字符串转时间时必须明确格式或使用标准 ISO 格式。
- 隐式类型转换可能让索引失效，应保持列与参数类型一致。

## 约束与 Identity 补充

更多 Identity、约束和对象定义内容见 [标识列与 Identity](./identity.md)。

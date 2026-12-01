---
sidebar_position: 1
---
# JSONB 与数组

## JSON 与 JSONB

| 对比项 | `json` | `jsonb` |
| --- | --- | --- |
| 存储格式 | 原始文本 | 解析后的二进制结构 |
| 重复键 | 保留 | 只保留最后一个 |
| 键顺序 | 保留输入顺序 | 不保证保留 |
| 索引 | 不支持 GIN | 支持 GIN |
| 查询操作符 | 支持 | 支持更丰富的操作符 |
| 写入成本 | 较低 | 需要解析和规范化 |

大多数业务场景优先使用 `jsonb`。

## 基础操作

```sql
CREATE TABLE products (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    attrs jsonb NOT NULL DEFAULT '{}'::jsonb
);

INSERT INTO products (name, attrs)
VALUES (
    'Mechanical Keyboard',
    '{
        "brand": "Keychron",
        "price": 699,
        "color": "black",
        "tags": ["wireless", "hot-swap"],
        "dimensions": {"width": 30, "height": 5}
    }'::jsonb
);
```

### 取值

```sql
SELECT
    attrs ->> 'brand' AS brand,
    attrs -> 'price' AS price_json,
    (attrs ->> 'price')::numeric AS price_number,
    attrs -> 'dimensions' ->> 'width' AS width,
    attrs -> 'tags' ->> 0 AS first_tag,
    attrs #>> '{dimensions,height}' AS height
FROM products;
```

- `->` 返回 `jsonb`。
- `->>` 返回文本。
- `#>` 按路径返回 `jsonb`。
- `#>>` 按路径返回文本。

### 判断键和值是否存在

```sql
SELECT * FROM products WHERE attrs ? 'brand';
SELECT * FROM products WHERE attrs ?& ARRAY['brand', 'price'];
SELECT * FROM products WHERE attrs ?| ARRAY['color', 'colour'];
SELECT * FROM products WHERE attrs @> '{"brand":"Keychron"}'::jsonb;
SELECT * FROM products WHERE attrs <@ '{"brand":"Keychron","price":699}'::jsonb;
```

| 操作符 | 含义 |
| --- | --- |
| `?` | 顶层键或数组元素是否存在 |
| `?&` | 所有指定键或元素是否都存在 |
| `?|` | 任意指定键或元素是否存在 |
| `@>` | 包含关系 |
| `<@` | 被包含关系 |
| `||` | 合并 JSONB |

### 修改 JSONB

```sql
UPDATE products
SET attrs = jsonb_set(attrs, '{price}', '599'::jsonb)
WHERE id = 1;

UPDATE products
SET attrs = attrs || '{"in_stock": true}'::jsonb
WHERE id = 1;

UPDATE products
SET attrs = attrs - 'color'
WHERE id = 1;

UPDATE products
SET attrs = attrs #- '{dimensions,width}'
WHERE id = 1;
```

`jsonb_set` 默认不会创建缺失的中间路径，需要时传入第四个参数：

```sql
SELECT jsonb_set(
    '{"a":1}'::jsonb,
    '{b,c}',
    '2'::jsonb,
    true
);
```

### 构造 JSONB

```sql
SELECT jsonb_build_object(
    'id', 1,
    'name', 'Alice',
    'active', true,
    'tags', jsonb_build_array('a', 'b')
);

SELECT jsonb_agg(
    jsonb_build_object('id', id, 'name', name)
    ORDER BY id
)
FROM users;
```

### 展开 JSONB

```sql
SELECT
    p.id,
    p.name,
    item.key,
    item.value
FROM products p
CROSS JOIN LATERAL jsonb_each(p.attrs) AS item;

SELECT
    p.id,
    elem.value AS tag
FROM products p
CROSS JOIN LATERAL jsonb_array_elements_text(p.attrs -> 'tags') AS elem(value);
```

`jsonb_each` 展开对象，`jsonb_each_text` 返回文本值，`jsonb_array_elements` 展开数组。

## JSON Path

PostgreSQL 12 起支持 JSONPath：

```sql
SELECT jsonb_path_query(
    '{"items":[{"name":"a","price":10},{"name":"b","price":20}]}'::jsonb,
    '$.items[*] ? (@.price > 10)'
);

SELECT jsonb_path_query_array(
    '{"items":[{"name":"a"},{"name":"b"}]}'::jsonb,
    '$.items[*].name'
);
```

JSONPath 适合复杂嵌套查询，但普通键值查询使用 `->>`、`@>` 通常更直观。

## GIN 索引

### 默认 GIN 索引

```sql
CREATE INDEX idx_products_attrs
ON products USING gin (attrs);
```

支持：

```sql
WHERE attrs @> '{"brand":"Keychron"}'
WHERE attrs ? 'brand'
WHERE attrs ?| ARRAY['color', 'colour']
```

### jsonb_path_ops

```sql
CREATE INDEX idx_products_attrs_path
ON products USING gin (attrs jsonb_path_ops);
```

`jsonb_path_ops` 更小、查询通常更快，但支持的操作符较少，主要支持包含查询和 JSONPath 查询。

### 表达式索引

```sql
CREATE INDEX idx_products_brand
ON products ((attrs ->> 'brand'));

SELECT * FROM products WHERE attrs ->> 'brand' = 'Keychron';
```

### 部分索引

```sql
CREATE INDEX idx_products_active_attrs
ON products USING gin (attrs)
WHERE (attrs ->> 'in_stock')::boolean = true;
```

部分索引要求查询条件与索引条件匹配。

## 生成列

PostgreSQL 12 起支持生成列，可以把 JSONB 中的常用字段提取为可索引列：

```sql
CREATE TABLE products (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    attrs jsonb NOT NULL,
    brand text GENERATED ALWAYS AS (attrs ->> 'brand') STORED
);

CREATE INDEX idx_products_brand_generated ON products (brand);
```

生成列表达式必须不可变，不能引用其他生成列。

## 数组

### 定义与插入

```sql
CREATE TABLE posts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title text NOT NULL,
    tags text[] NOT NULL DEFAULT '{}'
);

INSERT INTO posts (title, tags)
VALUES ('PostgreSQL Guide', ARRAY['postgres', 'database', 'sql']);
```

多维数组：

```sql
SELECT ARRAY[[1, 2], [3, 4]] AS matrix;
SELECT '{{1,2},{3,4}}'::integer[] AS matrix;
```

### 查询

```sql
SELECT * FROM posts WHERE 'postgres' = ANY(tags);
SELECT * FROM posts WHERE tags @> ARRAY['database'];
SELECT * FROM posts WHERE tags && ARRAY['sql', 'nosql'];
SELECT * FROM posts WHERE array_length(tags, 1) > 1;
```

### 修改

```sql
UPDATE posts
SET tags = array_append(tags, 'backend')
WHERE id = 1;

UPDATE posts
SET tags = array_remove(tags, 'sql')
WHERE id = 1;

UPDATE posts
SET tags[1] = 'PostgreSQL'
WHERE id = 1;
```

### 展开

```sql
SELECT id, unnest(tags) AS tag
FROM posts;
```

### GIN 索引

```sql
CREATE INDEX idx_posts_tags ON posts USING gin (tags);
```

数组索引适合成员查询、包含查询和重叠查询。

## 使用建议

- 频繁查询、过滤、排序的字段尽量提升为独立列，而不是全部塞进 JSONB。
- JSONB 适合结构灵活、变化频繁、整体读取的数据。
- 核心关系和外键不要只存在于 JSONB 中。
- 为常用 JSONPath 或表达式建立合适索引。
- 大 JSON 文档会放大行体积、WAL、备份和网络传输成本。
- 更新 JSONB 会产生新行版本，避免高频修改超大文档。
- 应用层应校验 JSON Schema，数据库约束只能提供部分保障。

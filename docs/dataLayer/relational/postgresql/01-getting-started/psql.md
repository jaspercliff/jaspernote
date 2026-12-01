---
sidebar_position: 2
---
# psql 客户端

运行PostgreSQL的交互式终端程序，它被称为psql， 它允许你交互地输入、编辑和执行SQL命令

```bash 
psql -h localhost -p 5432 -U jasper -d java_lab
```

## 配置 psql 的默认连接参数

```bash 
touch ~/.pgpass
echo localhost:5432:java_lab:jasper:jasper123 > ~/.pgpass
chmod 600 ~/.pgpass
cat <<'EOF' >> ~/.zshrc

# PostgreSQL 默认连接配置
export PGHOST=localhost
export PGPORT=5432
export PGUSER=jasper
export PGDATABASE=java_lab
EOF

source ~/.zshrc
```

## meta-command


PostgreSQL 的 `psql` 自带了很多元命令（Meta-Command），用于数据库管理、查看表结构、用户管理、执行 SQL 文件等。

它们有一个共同特点：以反斜杠 `\` 开头，不是标准 SQL，而是 psql 客户端自己解析执行的命令。


## 1. 数据库相关

| 命令          | 作用         |
| ----------- | ---------- |
| `\l`        | 列出所有数据库    |
| `\l+`       | 列出数据库及详细信息 |
| `\c dbname` | 切换数据库      |
| `\conninfo` | 查看当前连接信息   |
| `\conninfo` | 查看当前连接详情   |
| `\encoding` | 查看客户端编码    |
| `\password` | 修改当前用户密码   |

## 2. Schema 相关

| 命令           | 作用             |
| ------------ | -------------- |
| `\dn`        | 列出所有 Schema    |
| `\dn+`       | 查看 Schema 详细信息 |
| `\dn public` | 查看指定 Schema    |
| `\dt`        | 查看当前搜索路径下的表    |
| `\dt *.*`    | 查看所有 Schema 的表 |
| `\dv`        | 查看视图           |
| `\dm`        | 查看物化视图         |
| `\ds`        | 查看序列           |
| `\di`        | 查看索引           |
| `\dS`        | 查看系统表          |

## 3. 表结构相关（非常常用）

| 命令          | 作用              |
| ----------- | --------------- |
| `\d`        | 查看当前搜索路径下的表、视图等 |
| `\d users`  | 查看 users 表结构    |
| `\d+ users` | 查看表结构详细信息       |
| `\dt`       | 查看表列表           |
| `\d+`       | 查看对象详细信息        |
| `\dT`       | 查看数据类型          |
| `\df`       | 查看函数            |
| `\df+`      | 查看函数详细信息        |
| `\dp`       | 查看表权限           |

例如：

```
\d public.users
```

可以查看：

- 字段名称
- 字段类型
- 是否允许 NULL
- 默认值
- 索引
- 主键
- 外键约束

## 4. 用户和权限相关

| 命令      | 作用        |
| ------- | --------- |
| `\du`   | 查看所有用户和角色 |
| `\du+`  | 查看角色详细信息  |
| `\dp`   | 查看表权限     |
| `\ddp`  | 查看默认权限    |
| `\drds` | 查看角色配置参数  |

例如：

```
\du
```

输出示例：

```
 Role name | Attributes
-----------+----------------
 postgres  | Superuser
 app_user  | Create DB
```

## 5. 扩展和表空间

| 命令     | 作用        |
| ------ | --------- |
| `\dx`  | 查看已安装扩展   |
| `\dx+` | 查看扩展详细信息  |
| `\db`  | 查看表空间     |
| `\db+` | 查看表空间详细信息 |

例如：

```
\dx
```

可以查看当前数据库安装的扩展，例如：

- `pg_stat_statements`
- `uuid-ossp`
- `pgcrypto`

注意：扩展通常是安装在具体数据库中的，不是整个 PostgreSQL 实例共享一份。

## 6. SQL 执行相关

| 命令              | 作用                |
| --------------- | ----------------- |
| `\i file.sql`   | 执行 SQL 文件         |
| `\ir file.sql`  | 相对当前脚本目录执行 SQL 文件 |
| `\o output.txt` | 将查询结果输出到文件        |
| `\q`            | 退出 psql           |
| `\timing`       | 开启或关闭 SQL 执行时间统计  |
| `\watch 2`      | 每隔 2 秒重复执行上一条 SQL |
| `\g`            | 执行当前查询缓冲区         |
| `\r`            | 清空当前查询缓冲区         |
| `\e`            | 使用外部编辑器编辑 SQL     |

例如：

```
\timing

SELECT * FROM users;

\watch 2
```

可以每隔两秒重复查询一次。

## 7. psql 帮助相关

| 命令                | 作用                 |
| ----------------- | ------------------ |
| `\?`              | 查看所有元命令            |
| `\h`              | 查看 SQL 命令帮助        |
| `\h CREATE TABLE` | 查看 CREATE TABLE 语法 |
| `\h SELECT`       | 查看 SELECT 语法       |
| `\!`              | 执行操作系统 Shell 命令    |
| `\echo hello`     | 输出文本               |

这里有两个特别重要：

```
\?
```

查看 psql 所有元命令。

```
\h
```

查看 PostgreSQL SQL 语句的帮助。

## 8. 建议重点掌握的 15 个命令


| 命令               | 用途           |
| ---------------- | ------------ |
| `\l`             | 数据库列表        |
| `\c`             | 切换数据库        |
| `\conninfo`      | 当前连接         |
| `\dn`            | Schema 列表    |
| `\dt`            | 表列表          |
| `\dt *.*`        | 所有 Schema 的表 |
| `\d table_name`  | 表结构          |
| `\d+ table_name` | 表详细信息        |
| `\di`            | 索引           |
| `\dv`            | 视图           |
| `\dx`            | 扩展           |
| `\du`            | 用户和角色        |
| `\timing`        | SQL 执行耗时     |
| `\i`             | 执行 SQL 文件    |
| `\?`             | 元命令帮助        |


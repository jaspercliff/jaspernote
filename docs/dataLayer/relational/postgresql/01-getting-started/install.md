---
sidebar_position: 1
---
# 安装与 Docker 部署

## mac install 

```bash
brew install postgresql@18
brew services start postgresql@18
```

```bash
psql postgres

\du # 查看用户
```

createdb 是一个操作系统 Shell 命令
```bash 
createdb db1
dropdb db1
```

## docker 

```yml
services:
  postgres:
    image: postgres:18
    container_name: postgres18
    restart: unless-stopped
    environment:
      POSTGRES_DB: java_lab
      POSTGRES_USER: jasper
      POSTGRES_PASSWORD: passwd
      TZ: Asia/Shanghai
    ports:
      - "5432:5432"
    volumes:
      - postgres_data:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U jasper -d java_lab"]
      interval: 10s
      timeout: 5s
      retries: 5

volumes:
  postgres_data:
```

pg_isready 是 PostgreSQL 官方提供的一个数据库连接状态检测命令。

它主要用于判断 PostgreSQL 服务是否已经准备好接受客户端连接

默认检测本机 PostgreSQL 的 5432 端口
```bash 
pg_isready -h localhost -p 5432 -U postgres -d learn
```

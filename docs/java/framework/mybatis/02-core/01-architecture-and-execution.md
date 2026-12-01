# 架构与执行流程

> 链路中的 Mapper 与对象均对应 `java-lab` 的 `dataAccess/mybatis` 模块；模块的 `SqlCostPlugin` / `StatementStagePlugin` 可分别观察 Executor 调用与 Statement prepare 次数。

## 1. 三层架构

```mermaid
flowchart TB
    subgraph 接口层
        A["Mapper 接口 / SqlSession API"]
    end
    subgraph 核心处理层
        B["Configuration<br/>解析配置与映射"]
        C["MappedStatement<br/>一条 SQL 的元信息"]
        D["SqlSession / Executor<br/>会话与执行调度"]
        E["StatementHandler / ParameterHandler / ResultSetHandler<br/>JDBC 交互"]
    end
    subgraph 基础支撑层
        F["缓存 Cache"]
        G["TypeHandler 类型转换"]
        H["反射 Reflector / ObjectFactory"]
        I["动态 SQL / OGNL"]
        J["事务 Transaction / 数据源 DataSource"]
    end
    A --> D
    B --> C
    C --> D
    D --> E
    D --> F
    E --> G
    E --> H
    E --> I
    D --> J
    E --> K["JDBC / Database"]
```

## 2. 初始化流程

1. `SqlSessionFactoryBuilder.build(inputStream)` 创建 `XMLConfigBuilder` 解析 `mybatis-config.xml`。
2. `XMLMapperBuilder` 解析每个 Mapper XML，把 `<select>/<insert>/...` 转成 `MappedStatement` 注册进 `Configuration`。
3. `Configuration` 保存所有全局配置与 `MappedStatement` 映射，构建 `SqlSessionFactory`（`DefaultSqlSessionFactory`）。
4. `factory.openSession()` 创建 `DefaultSqlSession`，同时按 `defaultExecutorType` 创建 `Executor`。

`Configuration` 与 `SqlSessionFactory` 是应用级单例；解析只发生一次。

## 3. 一次查询的执行链路

```mermaid
sequenceDiagram
    participant App as 业务代码
    participant Proxy as MapperProxy
    participant Method as MapperMethod
    participant Session as DefaultSqlSession
    participant CacheEx as CachingExecutor
    participant BaseEx as BaseExecutor
    participant SH as StatementHandler
    participant PH as ParameterHandler
    participant DB as JDBC / 数据库
    participant RH as ResultSetHandler

    App->>Proxy: userMapper.selectById(USER_ID)
    Proxy->>Method: execute(sqlSession, args)
    Method->>Session: selectOne(statementId, param)
    Session->>CacheEx: query(ms, param, rowBounds)
    CacheEx->>CacheEx: 查二级缓存
    alt 二级缓存命中
        CacheEx-->>App: 返回结果
    else 未命中
        CacheEx->>BaseEx: query(...)
        BaseEx->>BaseEx: 查一级缓存(localCache)
        alt 一级缓存命中
            BaseEx-->>App: 返回结果
        else 未命中
            BaseEx->>SH: prepare(连接, 超时)
            SH->>PH: setParameters(preparedStatement)
            PH->>DB: 绑定参数
            DB-->>SH: ResultSet
            SH->>RH: handleResultSets(stmt)
            RH-->>App: Java 对象
            BaseEx->>BaseEx: 写入一级缓存
            CacheEx->>CacheEx: 提交时写入二级缓存
        end
    end
```

要点：

- `MapperProxy` 是 JDK 动态代理，接口方法调用被转成 `MapperMethod.execute()`。
- `MapperMethod` 根据返回类型和参数决定调用 `selectOne` / `selectList` / `insert` 等。
- `CachingExecutor` 负责二级缓存，`BaseExecutor` 的 `localCache` 是一级缓存。
- `StatementHandler` 创建并操作 `Statement`；`ParameterHandler` 绑定 `?` 参数；`ResultSetHandler` 把 `ResultSet` 映射成对象。
- 增删走 `Executor.update()`，会清空一级缓存，并在提交时清空对应 namespace 的二级缓存。

## 4. 三种 Executor

| 类型 | 行为 | 适用场景 |
|---|---|---|
| `SIMPLE`（默认） | 每次执行都创建新的 `PreparedStatement` | 常规 CRUD |
| `REUSE` | 按 SQL 复用 `PreparedStatement` | 同 SQL 高频执行 |
| `BATCH` | 复用 Statement 并批量 `addBatch()` | 批量插入/更新，需 `flushStatements()` |

通过 `<setting name="defaultExecutorType" value="BATCH"/>` 全局设置，或 `factory.openSession(ExecutorType.BATCH)` 单独开启。

## 5. SqlSession 与 Spring 的会话边界

原生 MyBatis：一个 `SqlSession` 从打开到关闭，所有查询共享一级缓存。

Spring 集成：`SqlSessionUtils.getSqlSession()` 先查当前线程事务中绑定的 `SqlSessionHolder`：

```mermaid
flowchart TD
    A["Mapper 方法调用"] --> B{"当前事务存在<br/>SqlSessionHolder?"}
    B -->|是| C["复用同一个 SqlSession<br/>一级缓存生效"]
    B -->|否| D["新建 SqlSession<br/>用完即关闭"]
    D --> E["每次调用都是新会话<br/>一级缓存不生效"]
```

因此 Spring Boot 中想让一级缓存生效，需要 `@Transactional` 把多次查询圈在同一个事务/会话里。源码见 [SqlSessionUtils](../05-source/mybatis-spring/SqlSessionUtils.md)。

## 6. 关键对象一览

| 对象 | 创建时机 | 作用域 |
|---|---|---|
| `Configuration` | 解析配置文件时 | 应用级，单例 |
| `MappedStatement` | 解析 Mapper XML 时 | 应用级，与 Configuration 同生命周期 |
| `SqlSessionFactory` | `build()` 完成后 | 应用级，单例 |
| `SqlSession` | `openSession()` | 请求/方法级，非线程安全 |
| `Executor` | 创建 SqlSession 时 | 跟随 SqlSession |
| Mapper 代理 | `getMapper()` | 跟随 SqlSession |
| `StatementHandler` 等 | 每次执行 SQL 时 | 语句级 |

四大核心对象的职责与类结构见 [四大核心对象](02-four-core-objects.md)。

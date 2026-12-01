# MyBatis 知识地图

MyBatis 是半自动 ORM 框架：开发者写 SQL，框架负责参数绑定、结果映射和 JDBC 资源管理。本系列按「基础 → 核心机制 → 进阶 → 整合 → 源码」五个层级组织。

> 版本：MyBatis 3.5.x。所有示例代码统一取自 `java-lab` 的 `dataAccess/mybatis` 模块（`com.jasper.mb.*`，原生 MyBatis + PostgreSQL + Flyway）；Spring Boot 示例沿用同一套 User 实体，并遵循 common 工程规范（`ApiResult` / `IEnum` / MapStruct / trace starter）。

## 一、基础入门

| 主题 | 核心内容 |
|---|---|
| [快速开始](./01-basics/01-quick-start.md) | 依赖、配置文件、Mapper/XML、三大对象生命周期 |
| [核心配置](01-basics/02-core-configuration.md) | 顶层元素顺序、settings、别名、数据源、mappers 四种注册方式 |
| [SQL 映射文件](01-basics/03-sql-mapping.md) | CRUD 标签、`#{}` 与 `${}`、参数传递、resultType/resultMap、主键回填 |
| [动态 SQL](01-basics/04-dynamic-sql.md) | `if/choose/where/set/trim/foreach/bind`、OGNL 判断的坑 |
| [注解开发](01-basics/05-annotation.md) | `@Select` 等 CRUD 注解、`@Results`、`<script>`、Provider |

## 二、核心机制

| 主题 | 核心内容 |
|---|---|
| [架构与执行流程](./02-core/01-architecture-and-execution.md) | 三层架构、初始化、查询链路、Executor 类型、Spring 会话边界 |
| [四大核心对象](02-core/02-four-core-objects.md) | Executor / StatementHandler / ParameterHandler / ResultSetHandler |
| [缓存机制](02-core/03-cache.md) | 一级缓存、二级缓存、命中与失效条件、脏读风险 |
| [插件机制](02-core/04-plugin.md) | 责任链、`@Intercepts/@Signature`、PageHelper、自定义插件 |

## 三、进阶特性

| 主题 | 核心内容 |
|---|---|
| [类型处理器](03-advanced/01-type-handler.md) | TypeHandler 体系、枚举处理、JSON 自定义处理器 |
| [结果映射详解](03-advanced/02-result-mapping.md) | 自动映射、association/collection、延迟加载、构造器映射、N+1 |
| [批量操作](03-advanced/03-batch.md) | foreach 拼接、`ExecutorType.BATCH`、分批提交 |
| [分页](./03-advanced/04-pagination.md) | RowBounds 内存分页、LIMIT 物理分页、PageHelper、深分页优化 |
| [事务](03-advanced/05-transaction.md) | JDBC/MANAGED 事务、Spring 事务边界、失效场景 |

## 四、整合与源码

| 主题 | 核心内容 |
|---|---|
| [mybatis-spring](04-integration/01-mybatis-spring.md) | `@MapperScan`、`SqlSessionFactoryBean`、多数据源、异常转换 |
| [Spring Boot 集成](04-integration/02-spring-boot-integration.md) | starter 自动装配、配置属性、工程规范、排错清单 |
| [源码分析](05-source/mybatis-spring/index.md) | SqlSessionUtils、MapperScannerRegistrar |

## 五、对象关系总览

```mermaid
flowchart TB
    F["SqlSessionFactory<br/>应用级单例"]

    F -->|"openSession()"| A["SqlSession A<br/>请求级 / 非线程安全"]
    F -->|"openSession()"| B["SqlSession B"]
    F -->|"openSession()"| C["SqlSession C"]

    A --> MA["Mapper 代理 / Executor"]
    B --> MB["Mapper 代理 / Executor"]
    C --> MC["Mapper 代理 / Executor"]

    MA --> CA["JDBC Connection"]
    MB --> CB["JDBC Connection"]
    MC --> CC["JDBC Connection"]
```

## 六、常见面试/排错速查

| 问题 | 答案索引 |
|---|---|
| `#{}` 和 `${}` 区别？ | [SQL 映射文件](01-basics/03-sql-mapping.md) |
| 一级缓存为什么在 Spring Boot 不生效？ | [缓存机制](02-core/03-cache.md) |
| 二级缓存什么时候写入？ | [缓存机制](02-core/03-cache.md) |
| 多参数为什么要加 `@Param`？ | [SQL 映射文件](01-basics/03-sql-mapping.md) |
| `Invalid bound statement` 怎么排查？ | [mybatis-spring](04-integration/01-mybatis-spring.md) |
| 动态 SQL 里数字类型如何判空？ | [动态 SQL](01-basics/04-dynamic-sql.md) |
| 一对多结果为什么会丢数据？ | [结果映射详解](03-advanced/02-result-mapping.md) |

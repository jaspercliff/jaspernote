# MyBatis-Plus 知识地图

MyBatis-Plus（MP）是 MyBatis 的增强工具：不改动 MyBatis 本身，在启动阶段基于实体元数据生成通用 `MappedStatement`，提供 BaseMapper、条件构造器、插件链与工程化扩展。本系列按「基础 → 核心机制 → 进阶 → 整合 → 分层与源码」五个层级组织，与 [MyBatis 系列](../mybatis/index.md) 一一对照。

> 版本：MyBatis-Plus 3.5.17 + MyBatis 3.5.19 + Spring Boot 3.5.x。所有示例代码统一取自 `java-lab` 的 `dataAccess/mybatis-plus-demo` 模块（`com.jasper.mp.*`，PostgreSQL + Flyway）；Spring Boot 示例遵循工程规范（`@RequiredArgsConstructor` + final 注入、`IEnum`、全局 `ApiResult` 包装、`common-trace-spring-boot-starter`）。
>
> 3.5.9 起分页、租户、动态表名等 SQL 解析插件拆到独立的 `mybatis-plus-jsqlparser` 模块；3.5.9 起通用 CRUD 抽象由 `IService` 迁移到 `IRepository`，本模块的实际分层是 `Controller → Service → Repository → Mapper`，**不使用 MP 原生 `IService`**。

## 一、基础入门

| 主题 | 核心内容 |
|---|---|
| [快速开始](01-basics/01-quick-start.md) | 依赖与 starter、最小可运行链路、Flyway、`-parameters` 编译参数 |
| [实体注解](01-basics/02-entity-annotations.md) | `@TableName` / `@TableId` / `@TableField` / `@Version` / `@TableLogic` / `@OrderBy` / `@KeySequence` |
| [全局配置](01-basics/03-global-configuration.md) | `application.yml` 与 `MybatisPlusPropertiesCustomizer`、字段策略、优先级 |
| [BaseMapper 与 Repository](01-basics/04-base-mapper-and-repository.md) | BaseMapper 通用 CRUD、`IRepository`/`CrudRepository`、`IService` 兼容层 |

## 二、核心机制

| 主题 | 核心内容 |
|---|---|
| [架构与执行流程](02-core/01-architecture-and-execution.md) | 自动装配、TableInfo 元数据、AbstractMethod 注入、查询与写入链路 |
| [条件构造器](02-core/02-wrapper.md) | Query/Lambda/Update Wrapper、条件开关、`apply/last/inSql` 安全边界 |
| [插件体系](02-core/03-plugin-system.md) | `MybatisPlusInterceptor` + InnerInterceptor 顺序、JSqlParser、原生插件共存 |
| [SQL 注入器](02-core/04-sql-injector.md) | `DefaultSqlInjector`、`AbstractMethod`、`InsertBatchSomeColumn` 真批量 |

## 三、进阶特性

| 主题 | 核心内容 |
|---|---|
| [主键策略](03-advanced/01-id-strategy.md) | AUTO / ASSIGN_ID / ASSIGN_UUID / INPUT + `@KeySequence`、自定义生成器 |
| [乐观锁与逻辑删除](03-advanced/02-optimistic-lock-and-logic-delete.md) | `@Version`、`@TableLogic`、手写 SQL 的绕过行为 |
| [自动填充与字段策略](03-advanced/03-auto-fill-and-field-strategy.md) | `MetaObjectHandler`、`strictInsertFill`、FieldStrategy 四种场景 |
| [分页](03-advanced/04-pagination.md) | `PaginationInnerInterceptor`、`maxLimit`/`overflow`、XML 自定义分页、深分页 |
| [枚举与类型处理器](03-advanced/05-enum-and-type-handler.md) | `IEnum`/`@EnumValue`、JSONB 的 `PGobject`、TypeHandler 三种注册方式 |
| [多租户、动态表名与数据权限](03-advanced/06-tenant-dynamic-table-and-data-permission.md) | TenantLine / DynamicTableName / DataPermission 与 `@InterceptorIgnore` |

## 四、整合实战

| 主题 | 核心内容 |
|---|---|
| [Spring Boot 集成与工程规范](04-integration/01-spring-boot-integration.md) | 依赖、配置、构造器注入、`ApiResult`、MapStruct、排错清单 |
| [自定义 SQL 与 XML](04-integration/02-custom-sql-and-xml.md) | 注解 SQL、`${ew.customSqlSegment}`、XML resultMap 与动态 SQL |
| [链式调用与静态工具](04-integration/03-chain-and-static-utils.md) | `lambdaQuery` / `ChainWrappers` / `Db` / `SqlRunner` |
| [ActiveRecord、事务与缓存](04-integration/04-active-record-transaction-and-cache.md) | `Model<T>`、事务边界、一级/二级缓存、原子增减 |

## 五、分层与源码

| 主题 | 核心内容 |
|---|---|
| [Service 与 Repository 分层](05-layering-and-source/01-service-and-repository.md) | `IRepository`/`CrudRepository` 职责、事务边界、Controller 不碰 Repository |
| [源码导读](05-layering-and-source/02-source-guide.md) | 自动装配入口、`TableInfoHelper`、执行链关键类、调试技巧 |

## 六、核心对象总览

```mermaid
flowchart TB
    E["@TableName 实体"] -->|"TableInfoHelper 解析"| TI["TableInfo 元数据"]
    TI -->|"AbstractMethod 生成"| MS["MappedStatement 集合"]
    MS --> CFG["MyBatis Configuration"]
    U["业务调用<br/>Mapper / Repository / Chain / Db"] --> W["Wrapper 条件构造"]
    W --> MS
    MS --> MP["MybatisPlusInterceptor<br/>插件链改写 SQL"]
    MP --> EX["MyBatis Executor / StatementHandler"]
    EX --> DB[(PostgreSQL)]
```

## 七、常见面试/排错速查

| 问题 | 答案索引 |
|---|---|
| `IService` 还该不该用？ | [BaseMapper 与 Repository](01-basics/04-base-mapper-and-repository.md)、[分层](05-layering-and-source/01-service-and-repository.md) |
| Wrapper 的 Lambda 为什么必须加 `-parameters`？ | [快速开始](01-basics/01-quick-start.md)、[条件构造器](02-core/02-wrapper.md) |
| 分页插件为什么不生效？ | [插件体系](02-core/03-plugin-system.md)、[分页](03-advanced/04-pagination.md) |
| 逻辑删除后手写 SQL 还能查到记录？ | [乐观锁与逻辑删除](03-advanced/02-optimistic-lock-and-logic-delete.md) |
| `@Version` 更新失败怎么排查？ | [乐观锁与逻辑删除](03-advanced/02-optimistic-lock-and-logic-delete.md) |
| 批量插入为什么不触发自动填充？ | [自动填充与字段策略](03-advanced/03-auto-fill-and-field-strategy.md) |
| PG 的 JSONB 列为什么报 `character varying` 类型不匹配？ | [枚举与类型处理器](03-advanced/05-enum-and-type-handler.md) |
| 一级缓存为什么「不生效」？ | [ActiveRecord、事务与缓存](04-integration/04-active-record-transaction-and-cache.md) |
| 插件顺序为什么分页放最后？ | [插件体系](02-core/03-plugin-system.md) |

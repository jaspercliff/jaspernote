# 四大核心对象

一次 SQL 执行由四个可扩展对象协作完成，也是插件能拦截的全部位置。

![四大核心对象类图](./assets/four-core-objects.svg)

<details>
<summary>查看 PlantUML 源码</summary>

```plantuml
@startuml
interface Executor
abstract class BaseExecutor
class SimpleExecutor
class ReuseExecutor
class BatchExecutor
class CachingExecutor
interface StatementHandler
interface ParameterHandler
interface ResultSetHandler
Executor <|.. BaseExecutor
BaseExecutor <|-- SimpleExecutor
BaseExecutor <|-- ReuseExecutor
BaseExecutor <|-- BatchExecutor
Executor <|.. CachingExecutor
CachingExecutor o-- Executor : delegate
StatementHandler <|.. BaseStatementHandler
ParameterHandler <|.. DefaultParameterHandler
ResultSetHandler <|.. DefaultResultSetHandler
@enduml
```

完整源码见 [four-core-objects.puml](./assets/four-core-objects.puml)。

</details>

## 1. Executor：执行器

**职责**：调度 SQL 执行、管理一级/二级缓存与事务。

| 实现 | 说明 |
|---|---|
| `SimpleExecutor` | 默认，每次执行新建 `Statement` |
| `ReuseExecutor` | 缓存并复用 `Statement` |
| `BatchExecutor` | 批量执行，`addBatch()` 后统一 `flushStatements()` |
| `CachingExecutor` | 装饰器，包裹上面三者，增加二级缓存逻辑 |

常用方法：`query()`、`update()`、`commit()`、`rollback()`、`createCacheKey()`、`clearLocalCache()`。

## 2. StatementHandler：语句处理器

**职责**：创建 `Statement`、准备 SQL、调用参数处理器和结果处理器。

| 实现 | 对应 JDBC 对象 |
|---|---|
| `SimpleStatementHandler` | `Statement` |
| `PreparedStatementHandler` | `PreparedStatement`（最常用） |
| `CallableStatementHandler` | `CallableStatement`（存储过程） |
| `RoutingStatementHandler` | 根据 `statementType` 路由到上面三种 |

`RoutingStatementHandler` 是入口：它自己不干活，在构造时根据 `StatementType` 创建真正的处理器并委托。

## 3. ParameterHandler：参数处理器

**职责**：把 Java 参数按 `TypeHandler` 转换成 JDBC 类型，填入 `PreparedStatement` 的 `?`。

默认实现 `DefaultParameterHandler`；自定义类型（如 JSON 字段、加密字段）通过 `TypeHandler` 扩展，见 [类型处理器](../03-advanced/01-type-handler.md)。

## 4. ResultSetHandler：结果处理器

**职责**：把 `ResultSet` 映射成 `List<T>`、单对象、`Map` 或游标。

默认实现 `DefaultResultSetHandler`，处理：

- 自动映射与 `resultMap`
- 嵌套 `association` / `collection`
- 延迟加载代理对象
- 多结果集与 `ResultHandler` 回调

## 5. 四者协作关系

```mermaid
flowchart LR
    E["Executor"] -->|"创建并调用"| SH["StatementHandler"]
    SH -->|"prepare / parameterize"| PH["ParameterHandler"]
    SH -->|"query / update"| DB["JDBC Statement"]
    DB --> RS["ResultSet"]
    SH -->|"handleResultSets"| RH["ResultSetHandler"]
    RH --> RS
    PH --> TH["TypeHandler"]
    RH --> TH
```

## 6. 与插件的对应关系

插件拦截的就是这四个接口的方法，`@Signature` 中的 `type` 必须是这四个接口之一。实际开发最常拦截 `Executor.query/update`（SQL 日志、数据权限）和 `StatementHandler.prepare`（改写 SQL、分页）。

详见 [插件机制](04-plugin.md)。

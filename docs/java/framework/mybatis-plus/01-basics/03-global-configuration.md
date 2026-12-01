# 全局配置

> 示例取自 java-lab `dataAccess/mybatis-plus-demo`（`com.jasper.mp.*`）。源码：`src/main/resources/application.yml`、`config/MybatisPlusPropertiesConfig.java`、`demo/ConfigAndMetadataDemo.java`、`config/MybatisPlusConfig.java`。实体注解与覆盖规则见 [实体注解](02-entity-annotations.md)。

所有 `mybatis-plus.*` 配置最终汇入 `MybatisPlusProperties` → `GlobalConfig` / `DbConfig` 以及原生 `Configuration`，影响全部 Mapper；实体注解只覆盖单个实体。

## 1. `mybatis-plus.*` 配置项总览

| 配置路径 | 模块值 | 作用 |
|---|---|---|
| `mapper-locations` | `classpath*:mapper/**/*.xml` | 自定义 XML 位置 |
| `type-aliases-package` | `com.jasper.mp.entity` | 实体别名扫描包 |
| `type-handlers-package` | 注释掉 | 全局 TypeHandler 扫描，见第 8 节 |
| `configuration.map-underscore-to-camel-case` | `true` | 下划线列 → 驼峰属性 |
| `configuration.log-impl` | `Slf4jImpl` | SQL 日志走 slf4j |
| `configuration.cache-enabled` | `true` | 二级缓存总开关 |
| `configuration.local-cache-scope` | `session` | 一级缓存作用域 |
| `configuration.default-statement-timeout` | `30` | SQL 超时秒数 |
| `configuration.jdbc-type-for-null` | `'null'` | null 参数的 JDBC 类型 |
| `global-config.banner` | `false` | 关闭启动 banner |
| `global-config.enable-sql-runner` | `true` | 开放 `SqlRunner.db()` / `Model.sql()` |
| `global-config.db-config.id-type` | `assign_id` | 全局主键策略 |
| `db-config.logic-delete-field / -value / -not-delete-value` | `isDeleted / 1 / 0` | 全局逻辑删除 |
| `db-config.insert / update / where-strategy` | `not_null` | 字段参与 SQL 的时机 |
| `db-config.table-underline` | `true` | 驼峰表名转下划线 |

## 2. mapper-locations 与 type-aliases-package

```yaml
mybatis-plus:
  mapper-locations: classpath*:mapper/**/*.xml
  type-aliases-package: com.jasper.mp.entity
```

`mapper-locations` 的默认值正是 `classpath*:/mapper/**/*.xml`，这里显式写出只为可读性；XML 与接口分离时必须保证路径匹配，否则报 `Invalid bound statement`。别名包扫描后 `MpUser` 默认别名是 `mpUser`，XML 中可直接用。

## 3. `configuration.*`（透传给原生 MyBatis）

| 配置项 | 作用与建议 |
|---|---|
| `map-underscore-to-camel-case: true` | `is_deleted → isDeleted`，生产项目建议开启 |
| `log-impl: org.apache.ibatis.logging.slf4j.Slf4jImpl` | 配合 `logging.level.com.jasper.mp.mapper: DEBUG` 打印完整 SQL 到 `sql.log` |
| `cache-enabled: true` | 二级缓存总开关，具体 Mapper 仍需 `<cache/>` |
| `local-cache-scope: session` | 改 `statement` 可关闭同一会话内的一级缓存复用 |
| `default-statement-timeout: 30` | 防止慢 SQL 拖垮连接池 |
| `jdbc-type-for-null: 'null'` | PG 下用小写 `null`；不要照搬 Oracle 的 `NULL` 处理习惯 |

## 4. `global-config.db-config.*`

```yaml
global-config:
  banner: false
  enable-sql-runner: true
  db-config:
    id-type: assign_id
    logic-delete-field: isDeleted
    logic-delete-value: 1
    logic-not-delete-value: 0
    insert-strategy: not_null
    update-strategy: not_null
    where-strategy: not_null
    table-underline: true
```

`id-type` 是「未标注 `@TableId` 的实体」的兜底策略，`MpUser` 用 `@TableId(AUTO)` 覆盖。`logic-delete-field` 写属性名而非列名，MP 再按下划线规则映射到 `is_deleted`。`table-prefix` / `schema` / `column-format` 等全局规则按需开启，模块注释中保留示例。

## 5. `enable-sql-runner` 与 `banner`

- `enable-sql-runner: true`：`SqlRunner.db()` 与 ActiveRecord 的 `Model.sql()` 依赖它，默认 `false`，见 [链式调用与静态工具](../04-integration/03-chain-and-static-utils.md)。
- `banner: false`：关闭 MP 启动图案；等价于 `GlobalConfig.setBanner(false)`。

## 6. 等价写法：`MybatisPlusPropertiesCustomizer`

`config/MybatisPlusPropertiesConfig.java` 用 Java Bean 表达同一份配置：

```java
@Configuration
public class MybatisPlusPropertiesConfig {

    @Bean
    public MybatisPlusPropertiesCustomizer mybatisPlusPropertiesCustomizer() {
        return properties -> {
            GlobalConfig globalConfig = properties.getGlobalConfig();
            globalConfig.setBanner(false);
            globalConfig.setEnableSqlRunner(true);

            GlobalConfig.DbConfig dbConfig = globalConfig.getDbConfig();
            dbConfig.setIdType(IdType.ASSIGN_ID);
            dbConfig.setLogicDeleteField("isDeleted");
            dbConfig.setLogicDeleteValue("1");
            dbConfig.setLogicNotDeleteValue("0");
            dbConfig.setInsertStrategy(FieldStrategy.NOT_NULL);
            dbConfig.setUpdateStrategy(FieldStrategy.NOT_NULL);
            dbConfig.setWhereStrategy(FieldStrategy.NOT_NULL);
        };
    }
}
```

两种入口作用于同一个 `MybatisPlusProperties`：yml 适合静态值，Customizer 在属性绑定后执行，适合按环境/Bean 计算出的动态值。同一键不要两边重复设置。

## 7. `TableInfoHelper` 读取最终元数据

`demo/ConfigAndMetadataDemo.java` 把解析结果打印出来（order=1）：

```java
TableInfo info = TableInfoHelper.getTableInfo(MpUser.class);
log.info("TableInfo: 表名={}, 主键列={}, 主键属性={}, 主键策略={}, 逻辑删除={}, 自动 resultMap={}, 字段数={}",
        info.getTableName(), info.getKeyColumn(), info.getKeyProperty(), info.getIdType(),
        info.isWithLogicDelete(), info.isAutoInitResultMap(), info.getFieldList().size());
log.info("全局配置: idType={}, logicDeleteField={}, enableSqlRunner={}, mapperLocations={}",
        properties.getGlobalConfig().getDbConfig().getIdType(),
        properties.getGlobalConfig().getDbConfig().getLogicDeleteField(),
        properties.getGlobalConfig().isEnableSqlRunner(),
        java.util.Arrays.toString(properties.getMapperLocations()));
log.info("插件链：{}", interceptor.getInterceptors().stream()
        .map(p -> p.getClass().getSimpleName()).collect(Collectors.joining(" -> ")));
```

`TableInfoHelper.getTableInfos().size()` 可确认扫描到的实体数量；`@TableName/@TableId/@TableLogic` 注解优先级高于 `DbConfig`，`autoResultMap=true` 是自定义 TypeHandler 生效的前提。

## 8. `type-handlers-package` 为何被注释掉

```yaml
# 不要用 type-handlers-package 全局扫描带参数化泛型的 TypeHandler：
# MyBatis 可能把它误注册为 Object 的默认处理器，导致 BIGINT/INT 列也被当 JSON 解析。
# type-handlers-package: com.jasper.mp.handler
```

`PgJsonbListTypeHandler` 处理 `List<String>`、`PgMapJsonTypeHandler` 处理 `Map<...>`，泛型信息在运行时被擦除；全局扫描会把它们按原始类型 `Object` 注册，污染所有同类型字段。正确做法是在 `@TableField(typeHandler = ...)` 或 XML `<result typeHandler="...">` 上显式指定，详见 [枚举与类型处理器](../03-advanced/05-enum-and-type-handler.md)。

## 9. 配置优先级与生效链路

| 优先级 | 来源 | 示例 |
|---|---|---|
| 1（最高） | 实体注解 | `@TableId(AUTO)` 覆盖全局 `assign_id` |
| 2 | `global-config.db-config` | `id-type: assign_id` |
| 3 | MP 内置默认 | `IdType.ASSIGN_ID` |

```mermaid
flowchart TB
    A["application.yml mybatis-plus.*"] --> P["MybatisPlusProperties"]
    B["MybatisPlusPropertiesCustomizer"] --> P
    P --> C["原生 Configuration"]
    P --> G["GlobalConfig / DbConfig"]
    G --> T["TableInfo 元数据 + 实体注解覆盖"]
    T --> M["MappedStatement / 生成的 SQL"]
```

排错时先看 `ConfigAndMetadataDemo` 的 `TableInfo`，再核对插件链顺序，见 [架构与执行流程](../02-core/01-architecture-and-execution.md)。

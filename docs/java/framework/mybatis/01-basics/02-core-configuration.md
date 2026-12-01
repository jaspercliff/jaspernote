# 核心配置（mybatis-config.xml）

全局配置只有一份，影响所有 Mapper。示例取自 `java-lab` 的 `dataAccess/mybatis/src/main/resources/mybatis-config.xml`；实际项目中大部分配置项由 Spring Boot 的 `mybatis.configuration.*` 提供，含义完全一致。

## 1. 顶层元素及顺序

DTD(Document Type Definition 主要用于定义 XML 文档允许出现哪些元素、属性，以及它们之间的层级和结构关系) 要求 `<configuration>` 的子元素**必须按如下顺序**书写，顺序错误会直接抛 `SAXParseException`：

```text
properties → settings → typeAliases → typeHandlers → objectFactory
→ objectWrapperFactory → reflectorFactory → plugins → environments
→ databaseIdProvider → mappers
```

模块配置中的关键片段：

```xml
<configuration>
    <properties resource="db/jdbc.properties"/>

    <settings>
        <setting name="mapUnderscoreToCamelCase" value="true"/>
        <setting name="defaultStatementTimeout" value="30"/>
        <setting name="localCacheScope" value="SESSION"/>
    </settings>

    <typeAliases>
        <typeAlias type="com.jasper.mb.entity.User" alias="User"/>
        <typeAlias type="com.jasper.mb.dto.UserQuery" alias="UserQuery"/>
        <package name="com.jasper.mb.entity"/>
    </typeAliases>

    <typeHandlers>
        <!-- 只扫描 auto 子包：仅放全局安全的 UserStatusCodeHandler -->
        <package name="com.jasper.mb.typehandler.auto"/>
    </typeHandlers>

    <plugins>
        <plugin interceptor="com.jasper.mb.plugin.SqlCostPlugin">
            <property name="slowThresholdMs" value="0"/>
        </plugin>
    </plugins>

    <environments default="pg"> ... </environments>
    <databaseIdProvider type="DB_VENDOR"> ... </databaseIdProvider>
    <mappers> ... </mappers>
</configuration>
```

## 2. properties：属性替换

三种来源的优先级由低到高：

1. `<properties resource="db/jdbc.properties"/>` 中的文件值
2. `<property name="..." value="..."/>` 中直接声明的值
3. `SqlSessionFactoryBuilder.build(config, props)` 方法参数传入的值

模块把 `jdbc.driver` / `jdbc.url` / `jdbc.username` / `jdbc.password` 集中定义后用 `${...}` 引用；密码等敏感信息应来自环境变量或配置中心，不入库、不进代码。

## 3. settings：高频配置

| 配置项 | 模块值 / 默认值 | 作用与建议 |
|---|---|---|
| `cacheEnabled` | `true` | 二级缓存总开关；关闭后 Mapper 上的 `<cache/>` 不生效 |
| `mapUnderscoreToCamelCase` | `true`（模块显式开启） | `user_name` → `userName`，生产项目建议开启 |
| `defaultExecutorType` | `SIMPLE` | `SIMPLE` / `REUSE` / `BATCH`，批量写场景用 `BATCH` |
| `localCacheScope` | `SESSION` | 改为 `STATEMENT` 可关闭同一会话内的一级缓存复用 |
| `lazyLoadingEnabled` | `false`（演示时在代码里打开） | 延迟加载总开关，具体关系可用 `fetchType` 覆盖 |
| `aggressiveLazyLoading` | `false` | 3.4.1 及以前默认为 `true`（调用任一方法即加载全部延迟属性），新版按需加载 |
| `autoMappingBehavior` | `PARTIAL` | `NONE` / `PARTIAL` / `FULL`；`FULL` 可自动映射嵌套结果，注意与显式 `resultMap` 冲突 |
| `autoMappingUnknownColumnBehavior` | `NONE` | 模块的 `User.tags/profile` 故意靠它静默跳过；排查遗漏时改为 `WARNING` |
| `jdbcTypeForNull` | `OTHER` | 未指定 JDBC 类型的 `null` 参数如何处理，Oracle 常需改为 `NULL` |
| `callSettersOnNulls` | `false` | 列值为 `null` 时是否调用 setter / `Map.put` |
| `defaultStatementTimeout` | `30`（模块设置） | 全局 SQL 超时秒数，防止慢 SQL 拖垮连接池 |
| `defaultFetchSize` | `100`（模块设置） | 给驱动的 fetch size 提示，可被单条语句覆盖 |
| `useGeneratedKeys` | `false` | 全局开关；具体 insert 仍要写 `useGeneratedKeys="true"` |
| `logImpl` | `SLF4J`（模块设置） | 强制指定日志实现，排查 SQL 日志问题时使用 |
| `useActualParamName` | `true` | 依赖编译参数 `-parameters`；模块统一用 `@Param` 规避歧义 |
| `defaultEnumTypeHandler` | `EnumTypeHandler` | 模块用自定义 `UserStatusCodeHandler` 处理业务 code |

不常用的 `multipleResultSetsEnabled`、`proxyFactory` 等保持默认即可，不要为了「炫技」乱配。

## 4. typeAliases：类型别名

```xml
<typeAliases>
    <typeAlias type="com.jasper.mb.entity.User" alias="User"/>
    <typeAlias type="com.jasper.mb.dto.UserQuery" alias="UserQuery"/>
    <package name="com.jasper.mb.entity"/>
</typeAliases>
```


```xml 

<select id="selectById"
        resultType="com.jasper.mb.entity.User">
    SELECT * FROM mb_user WHERE id = #{id}
</select>

<!-- 使用别名后  -->
<select id="selectById"
        resultType="User">
    SELECT * FROM mb_user WHERE id = #{id}
</select>
```


- 包扫描下默认别名是类名首字母小写（`User` → `user`），显式 `alias` 优先。
- 别名不区分大小写，所以 User 和 user 都可以使用。
- 同名类可用 `@Alias` 覆盖；不同包下同名类同时扫描会抛异常。
- MyBatis 内置别名：`int`、`string`、`long`、`map`、`list`、`date`、`decimal`、`bigdecimal` 等。



假设有两个不同包下的类：

com.jasper.mb.entity.User  
com.jasper.mb.dto.User


如果同时扫描：
<typeAliases>
    <package name="com.jasper.mb"/>
</typeAliases>


两个类默认都会使用 user 作为别名。

这时会发生别名冲突，MyBatis 会抛出 TypeException。

可以通过 @Alias 指定不同名称：
```java
@Alias("EntityUser")
public class User {
}

@Alias("DtoUser")
public class User {
}
```


这样就不会冲突。
注意： @Alias 不是覆盖已有别名，而是为当前类指定别名。如果两个类仍然使用相同的别名，依然会冲突。

## 5. typeHandlers：注册策略

```xml
<typeHandlers>
    <package name="com.jasper.mb.typehandler.auto"/>
</typeHandlers>
```

模块刻意把 handler 分两类：

| 类别 | 处理器 | 注册方式 |
|---|---|---|
| 全局安全 | `UserStatusCodeHandler`（`@MappedTypes(UserStatus.class)`） | 扫 `typehandler.auto` 包，所有 `UserStatus` 字段自动生效 |
| 局部专用 | `TrimStringTypeHandler`、`EncryptStringTypeHandler`、`JsonListTypeHandler`、`JsonMapTypeHandler` | 只在 `resultMap` 的 `typeHandler=` 或 `#{...,typeHandler=}` 上指定 |

原因：`@MappedTypes(String/List/Map.class)` 一旦全局注册，会污染所有同类型字段。详见 [类型处理器](../03-advanced/01-type-handler.md)。

## 6. environments：环境与数据源

```xml
<environments default="pg">
    <environment id="pg">
        <transactionManager type="JDBC"/>
        <dataSource type="POOLED">
            <property name="driver" value="${jdbc.driver}"/>
            <property name="url" value="${jdbc.url}"/>
            <property name="username" value="${jdbc.username}"/>
            <property name="password" value="${jdbc.password}"/>
            <property name="poolMaximumActiveConnections" value="10"/>
            <property name="poolMaximumIdleConnections" value="5"/>
            <property name="poolPingQuery" value="SELECT 1"/>
            <property name="poolPingEnabled" value="true"/>
        </dataSource>
    </environment>
    <environment id="pg-managed">
        <transactionManager type="MANAGED"/>
        <dataSource type="POOLED"> ... </dataSource>
    </environment>
</environments>
```

| 类型 | 取值 | 说明 |
|---|---|---|
| 事务管理器 | `JDBC` | 使用 `Connection.commit()` / `rollback()`，自己管理事务边界 |
| 事务管理器 | `MANAGED` | 交给容器管理，默认关闭连接；Spring 集成时用 `SpringManagedTransactionFactory` |
| 数据源 | `UNPOOLED` | 每次打开/关闭连接，仅适合测试对照 |
| 数据源 | `POOLED` | MyBatis 内置连接池，通过 `pool*` 属性调节 |


[NOTE]
Spring Boot 项目中数据源由 HikariCP 等容器管理，这里的 `environments` / `dataSource` 会被 `SqlSessionFactoryBean` 覆盖，不需要重复配置。

## 7. databaseIdProvider：多数据库方言

```xml
<databaseIdProvider type="DB_VENDOR">
    <property name="PostgreSQL" value="pg"/>
    <property name="MySQL" value="mysql"/>
    <property name="H2" value="h2"/>
</databaseIdProvider>
```

DB_VENDOR 是 MyBatis 内置的 DatabaseIdProvider 实现
`DB_VENDOR` 读取 `DatabaseMetaData#getDatabaseProductName()` 匹配 key；Mapper XML 中可写同 id、不同 `databaseId` 的语句，只有匹配当前 databaseId 的会被注册。模块的 `VendorMapper.xml` 有 `pg` 版本示例。

```xml 

    <select id="selectVersionPg" databaseId="pg" resultType="string">
        SELECT version()
    </select>

    <select id="selectVersionMysql" databaseId="mysql" resultType="string">
        SELECT version()
    </select>

    <select id="selectVersionAny" resultType="string">
        SELECT current_database()
    </select>
```

## 8. mappers：映射注册方式

模块同时使用了三种方式：

```xml
<mappers>
    <!-- ① classpath 相对路径：XML 与接口分离时 -->
    <mapper resource="mapper/UserMapper.xml"/>
    <mapper resource="mapper/CacheMapper.xml"/>

    <!-- ② 接口全限定名：纯注解接口，不要再配同名 XML -->
    <mapper class="com.jasper.mb.mapper.annotation.AnnotationMapper"/>

    <!-- ③ 扫描包内接口：纯注解小接口 -->
    <package name="com.jasper.mb.mapper.scanned"/>
</mappers>
```

第四种是本地绝对路径 `<mapper url="file:///var/mappers/..."/>`，项目中很少用。

[WAENING] 重复注册
`resource` / `class` / `package` 指向同一个接口时会抛 `MapperRegistry` 重复注册异常。模块的 `scanned` 子包刻意与前面接口不重叠。

同名方法在 XML 与注解中同时存在时，以 XML 为准。

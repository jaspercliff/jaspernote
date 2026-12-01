# 快速开始

> 本系列示例代码统一取自 `java-lab` 工程的 `dataAccess/mybatis` 模块（原生 MyBatis 3.5.x + PostgreSQL，无 Spring、无 MyBatis-Plus）。完整可运行入口：`com.jasper.mb.demo.KnowledgeDemo`。

MyBatis 是半自动 ORM 框架：SQL 由开发者掌控，框架负责参数绑定、结果映射和 JDBC 资源管理。

## 1. 引入依赖

`dataAccess/mybatis/build.gradle.kts`：

```kotlin
dependencies {
    implementation(libs.mybaits)                 // MyBatis 3.5.x
    implementation(libs.postgresql)              // PostgreSQL 驱动
    implementation(libs.flyway)                  // 建表脚本统一由 Flyway 管理
    implementation(libs.flyway.pg)               // Flyway 10+ 的 PG 支持独立模块
    implementation(platform(libs.spring.boot.dependencies)) // 仅统一三方版本
    implementation("com.fasterxml.jackson.core:jackson-databind") // JSON TypeHandler
}
```

## 2. 准备实体与 Mapper 接口

实体 `com.jasper.mb.entity.User` 的字段与 `mb_user` 表下划线列一一对应，依靠 `mapUnderscoreToCamelCase=true` 自动映射（`user_name → userName`、`state_cd → stateCd`）。

```java
@Data
public class User implements Serializable {
    private Long id;
    private Long deptId;
    private String userName;
    private UserStatus stateCd;    // 业务枚举，走自定义 TypeHandler
    private List<String> tags;     // JSON 列，需显式 resultMap + TypeHandler
    // ... 其余字段见 java-lab 源码
}
```

```java
public interface UserMapper {

    /** XML 实现：resultType 自动映射 */
    User selectById(Long id);

    /** XML 实现：完整 resultMap，TypeHandler / 嵌套对象在这里生效 */
    User selectDetailById(Long id);

    /** 写操作：useGeneratedKeys 回填 PG identity 主键 */
    int insert(User user);
}
```

## 3. 编写全局配置文件


```xml
<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE configuration
        PUBLIC "-//mybatis.org//DTD Config 3.0//EN"
        "https://mybatis.org/dtd/mybatis-3-config.dtd">
<configuration>
    <properties resource="db/jdbc.properties"/>

    <settings>
        <setting name="mapUnderscoreToCamelCase" value="true"/>
        <setting name="defaultStatementTimeout" value="30"/>
    </settings>

    <typeAliases>
        <package name="com.jasper.mb.entity"/>
    </typeAliases>

    <!-- ================================================================
         1) properties：定义可被引用的属性。也支持 <properties resource="db/jdbc.properties"/>
            或 url=...；加载优先级：resource/url < 内联 property < 方法参数传入的 Properties。
            下面这些 ${...} 会被 environments 里的 dataSource 引用。
         ================================================================ -->
    <properties>
        <property name="jdbc.driver" value="org.postgresql.Driver"/>
        <property name="jdbc.url" value="jdbc:postgresql://localhost:5432/java_lab?currentSchema=mybatis_demo"/>
        <property name="jdbc.username" value="jasper"/>
        <property name="jdbc.password" value="passwd"/>
    </properties>

    <mappers>
        <mapper resource="mapper/UserMapper.xml"/>
    </mappers>
</configuration>
```

完整配置（含 settings、typeHandlers、plugins、databaseIdProvider）见 [核心配置](02-core-configuration.md)。

## 4. 编写 SQL 映射文件

```xml
<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE mapper
        PUBLIC "-//mybatis.org//DTD Mapper 3.0//EN"
        "https://mybatis.org/dtd/mybatis-3-mapper.dtd">
<mapper namespace="com.jasper.mb.mapper.UserMapper">

    <select id="selectById" resultType="User">
        SELECT id, dept_id, user_name, state_cd FROM mb_user WHERE id = #{id}
    </select>

    <insert id="insert" useGeneratedKeys="true" keyProperty="id" keyColumn="id">
        INSERT INTO mb_user(user_name, pwd, state_cd, created_at, updated_at)
        VALUES (#{userName}, #{pwd}, #{stateCd}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    </insert>

</mapper>
```

[warning]
模块的 XML 放在 `src/main/resources/mapper/`，由 `<mapper resource="mapper/UserMapper.xml"/>` 显式注册；若用 `<package>` 扫描接口，则 XML 必须与接口同包同名或配置 `mapper-locations`。

## 5. 执行查询

```java
public final class SimpleUsage {

    private static final String CONFIG_RESOURCE = "mybatis-config.xml";
    private static final Long USER_ID = 1L;

    public static void main(String[] args) throws IOException {
        InputStream in = Resources.getResourceAsStream(CONFIG_RESOURCE);
        SqlSessionFactory factory = new SqlSessionFactoryBuilder().build(in);

        try (SqlSession session = factory.openSession()) {
            UserMapper mapper = session.getMapper(UserMapper.class);
            User user = mapper.selectById(USER_ID);
            System.out.println(user.getUserName());
        }
    }
}
```

模块中实际的会话工厂构建封装在 `com.jasper.mb.Bootstrap#newFactory()`，建表由 Flyway 的 `V1__create_schema.sql` 完成，不要手工执行 DDL。

## 6. 三大对象的生命周期

| 对象 | 生命周期 | 是否线程安全 | 说明 |
|---|---|---|---|
| `SqlSessionFactoryBuilder` | 方法局部 | 否 | 用完即弃，只用来构建工厂 |
| `SqlSessionFactory` | 应用级单例 | 是 | 一旦创建，运行期间不要重复创建 |
| `SqlSession` | 请求 / 方法级 | 否 | 每个线程独享，必须关闭；不能放静态字段或实例字段 |
| Mapper 代理 | 方法级 | 否 | 从 `SqlSession` 获取，随会话结束失效 |

## 7. 原生使用与 Spring 集成的差异

原生 MyBatis 中同一个 `SqlSession` 内连续查询可命中一级缓存；Spring Boot 集成后若无事务，每个 Mapper 调用都会获取并关闭一个新的 `SqlSession`，一级缓存表现为「不生效」。详见 [架构与执行流程](../02-core/01-architecture-and-execution.md) 与 [Spring Boot 集成](../04-integration/02-spring-boot-integration.md)。

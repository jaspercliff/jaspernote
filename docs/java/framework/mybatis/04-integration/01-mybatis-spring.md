# mybatis-spring 整合

> [官网](https://mybatis.org/spring/zh_CN/getting-started.html)
>
> 包名示例沿用 `java-lab` 的 `dataAccess/mybatis` 模块（`com.jasper.mb.mapper` / `com.jasper.mb.entity`），便于前后笔记对照；该模块本身是原生 MyBatis，这里的 Spring 配置用于说明集成方式。

MyBatis-Spring 解决三件事：把 Mapper 接口注册为 Spring Bean、把 `SqlSession` 纳入 Spring 事务、把异常转成 Spring 的 `DataAccessException` 体系。

## 1. 核心组件

| 组件 | 作用 |
|---|---|
| `SqlSessionFactoryBean` | 用 Spring 的 DataSource 构建 `SqlSessionFactory` |
| `SqlSessionTemplate` | 线程安全、Spring 管理的 `SqlSession` 实现 |
| `MapperScannerConfigurer` / `@MapperScan` | 扫描接口并注册 Mapper 代理 Bean |
| `MapperFactoryBean` | 单个 Mapper 的工厂 Bean，生成代理对象 |
| `SpringManagedTransactionFactory` | 让 MyBatis 使用 Spring 管理的事务 |

```mermaid
flowchart LR
    DS["DataSource<br/>(HikariCP)"] --> SF["SqlSessionFactoryBean"]
    SF --> SST["SqlSessionTemplate"]
    SST --> MB["MapperFactoryBean<br/>JDK 动态代理"]
    MB --> M["Mapper 接口 Bean"]
    TX["DataSourceTransactionManager"] --> SST
```

## 2. @MapperScan

Mapper 接口没有实现类，Spring 默认不会识别为 Bean。`@MapperScan` 告诉 Spring 扫描这些接口并生成代理注入容器，省去每个接口写 `@Mapper`。

```java
@Configuration
@MapperScan(basePackages = "com.jasper.mb.mapper",
            sqlSessionTemplateRef = "sqlSessionTemplate")
public class MyBatisConfiguration {
}
```

等价的 XML 配置：

```java
@Bean
public MapperScannerConfigurer mapperScannerConfigurer() {
    MapperScannerConfigurer scanner = new MapperScannerConfigurer();
    scanner.setBasePackage("com.jasper.mb.mapper");
    return scanner;
}
```

多数据源场景必须指定 `sqlSessionFactoryBeanName` / `sqlSessionTemplateRef`，否则多个工厂按类型注入会冲突。

## 3. SqlSessionFactoryBean 常用配置

```java
@Bean
public SqlSessionFactory sqlSessionFactory(DataSource dataSource) throws Exception {
    SqlSessionFactoryBean factoryBean = new SqlSessionFactoryBean();
    factoryBean.setDataSource(dataSource);
    factoryBean.setTypeAliasesPackage("com.jasper.mb.entity");
    factoryBean.setMapperLocations(new PathMatchingResourcePatternResolver()
            .getResources("classpath*:**/mapper/*.xml"));

    org.apache.ibatis.session.Configuration configuration =
            new org.apache.ibatis.session.Configuration();
    configuration.setMapUnderscoreToCamelCase(true);
    configuration.setDefaultExecutorType(ExecutorType.SIMPLE);
    factoryBean.setConfiguration(configuration);

    return factoryBean.getObject();
}
```

- `setTypeAliasesPackage`：包下所有类注册别名，XML 中可直接写短类名。
- `setMapperLocations`：XML 不在默认同包路径时（如统一放 `resources/mapper/`）必须指定。
- `setConfiguration`：设置原本写在 `<settings>` 里的项。

## 4. SqlSessionTemplate 与会话复用

`SqlSessionTemplate` 是线程安全的单例，内部通过 `SqlSessionUtils` 获取当前事务绑定的会话：

- 有事务：复用会话，多次调用共享一级缓存。
- 无事务：每次调用创建并关闭新会话。

详细链路见 [架构与执行流程](../02-core/01-architecture-and-execution.md) 与 [SqlSessionUtils](../05-source/mybatis-spring/SqlSessionUtils.md)。

## 5. 多数据源

要点：

1. 每个数据源一套 `DataSource` → `SqlSessionFactory` → `SqlSessionTemplate`。
2. 按包拆分成不同的 `@MapperScan`，各自指定 `sqlSessionTemplateRef`。
3. 每个数据源配独立的 `DataSourceTransactionManager`，用 `@Transactional(transactionManager = "...")` 指定。
4. 跨库事务需要 JTA/Seata 等分布式事务方案，本地事务管不住第二个数据源。

## 6. 异常转换

`SqlSessionTemplate` 会借助 `PersistenceExceptionTranslator` 把 MyBatis 异常转成 Spring 的 `DataAccessException` 子类（如 `DuplicateKeyException`），Service 层可按 Spring 异常体系统一处理。

## 7. 常见错误

| 现象 | 原因 |
|---|---|
| `Invalid bound statement (not found)` | XML 的 `namespace`/`id` 与接口不匹配，或 XML 未被扫描到 |
| `There is no getter for property named 'xxx'` | 参数没加 `@Param` 或属性名拼错 |
| 注入 Mapper 报多个 Bean | 多数据源下 `@MapperScan` 没指定 template，被重复注册 |
| `@Transactional` 无效 | 见 [事务](../03-advanced/05-transaction.md) 的失效场景 |

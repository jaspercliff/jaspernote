# MapperScannerRegistrar

`@MapperScan` 通过 `@Import(MapperScannerRegistrar.class)` 把扫描逻辑交给 Spring 的 `ImportBeanDefinitionRegistrar`。

## 1. 调用链路

```mermaid
flowchart TD
    A["@MapperScan"] --> B["@Import(MapperScannerRegistrar)"]
    B --> C["registerBeanDefinitions()"]
    C --> D["注册 MapperScannerConfigurer BeanDefinition"]
    D --> E["postProcessBeanDefinitionRegistry()"]
    E --> F["ClassPathMapperScanner.doScan()"]
    F --> G["为每个 Mapper 接口注册 MapperFactoryBean"]
    G --> H["Spring 容器中的 Mapper Bean"]
```

## 2. 关键代码（简化）

```java
@Override
public void registerBeanDefinitions(AnnotationMetadata importingClassMetadata,
                                    BeanDefinitionRegistry registry) {
    AnnotationAttributes attributes = AnnotationAttributes.fromMap(
            importingClassMetadata.getAnnotationAttributes(MapperScan.class.getName()));

    if (attributes != null) {
        registerScanners(registry, attributes);
    }
}

private void registerScanners(BeanDefinitionRegistry registry, AnnotationAttributes attributes) {
    BeanDefinitionBuilder builder = BeanDefinitionBuilder.genericBeanDefinition(
            MapperScannerConfigurer.class);
    registry.registerBeanDefinition(generateBeanName(attributes), builder.getBeanDefinition());
}
```

## 3. ClassPathMapperScanner 做了什么

1. 按 `basePackages` 扫描候选接口。
2. 用 `MapperFactoryBean` 替换接口原本的 `BeanDefinition`，并设置 `addToConfig`、工厂类型等信息。
3. `MapperFactoryBean.getObject()` 最终调用 `SqlSession.getMapper(mapperInterface)`，返回 JDK 动态代理对象。

## 4. 多数据源的关键参数

```java
@MapperScan(basePackages = "com.jasper.mb.mapper",
            sqlSessionTemplateRef = "orderSqlSessionTemplate")
```

- 指定 `sqlSessionTemplateRef` 后，扫描到的 Mapper 都绑定到对应模板，避免按类型注入歧义。
- `annotationClass` 可只扫描带指定注解的接口，适合项目内多包混放。

## 5. 常见现象

| 现象 | 原因 |
|---|---|
| Mapper 没注册成 Bean | 扫描包路径写错，或接口不在 basePackages 下 |
| 注入时报多个候选 Bean | 多数据源未指定 `sqlSessionTemplateRef` |
| XML 找不到 | 接口扫描到了，但 XML 路径与接口包路径不一致，需在工厂 Bean 配 `mapperLocations` |

上层用法见 [mybatis-spring 整合](../../04-integration/01-mybatis-spring.md)。

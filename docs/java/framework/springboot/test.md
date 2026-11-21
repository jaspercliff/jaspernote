# test 

```java
   // 不需要启动完整的 Spring Boot 应用，就可以单独测试某个 @Configuration、@Bean、自动配置类以及条件装配逻辑。
    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withConfiguration(AutoConfigurations.of(SecurityAutoConfiguration.class));
```

# i18n 

Spring Boot 国际化（i18n，Internationalization）主要依靠三个核心组件：
1. MessageSource：根据语言获取对应的文本。
2. LocaleResolver：确定当前请求使用什么语言。
3. Locale：表示当前语言和地区，例如 zh_CN、en_US。


## 1. 创建国际化资源文件

在 `src/main/resources` 下创建：

```
resources/
└── i18n/
    ├── messages.properties
    ├── messages_zh_CN.properties
    ├── messages_en_US.properties
```

每个文件代表一种语言。

messages_zh_CN.properties

```
user.create.success=用户创建成功
user.not.found=用户不存在
user.username.not.blank=用户名不能为空
user.username.size=用户名长度必须在 {min} 到 {max} 之间
```

messages_en_US.properties

```
user.create.success=User created successfully
user.not.found=User not found
user.username.not.blank=Username cannot be blank
user.username.size=Username length must be between {min} and {max}
```



`messages.properties` 是默认回退文件，例如：

```
user.create.success=Operation successful
user.not.found=Resource not found
```

注意：Spring Boot 默认需要存在基础的 `messages.properties`，否则不会自动配置 `MessageSource`。


## 2. 配置 application.yml

```
spring:
  messages:
    basename: i18n/messages
    encoding: UTF-8
    fallback-to-system-locale: false
```

这里：

- `basename`：资源文件的位置，不需要写 `.properties`。
- `encoding`：字符编码。
- `fallback-to-system-locale`：找不到对应语言时，不使用服务器操作系统的默认语言。

Spring Boot 会自动配置 `MessageSource`，一般不需要自己创建 Bean。


## 3. 配置 LocaleResolver

对于 REST API，推荐使用 `AcceptHeaderLocaleResolver`。

```
@Configuration
public class I18nConfig {

    @Bean
    public LocaleResolver localeResolver() {
        AcceptHeaderLocaleResolver resolver =
                new AcceptHeaderLocaleResolver();

        resolver.setDefaultLocale(Locale.SIMPLIFIED_CHINESE);

        resolver.setSupportedLocales(List.of(
                Locale.SIMPLIFIED_CHINESE,
                Locale.US,
                Locale.JAPAN
        ));

        return resolver;
    }
}
```

它会根据 HTTP 请求头中的 `Accept-Language` 确定语言。

例如：

```
GET /users
Accept-Language: zh-CN
```

使用中文。

```
GET /users
Accept-Language: en-US
```

使用英文。



## 4. 在 Controller 中使用 MessageSource

这是最核心的使用方式。

```
@RestController
@RequestMapping("/users")
@RequiredArgsConstructor
public class UserController {

    private final MessageSource messageSource;

    @PostMapping
    public ApiResult<String> createUser() {

        String message = messageSource.getMessage(
                "user.create.success",
                null,
                LocaleContextHolder.getLocale()
        );

        return ApiResult.success(message);
    }
}
```

这里有两个关键对象：

MessageSource

```
messageSource.getMessage(
    "user.create.success",
    null,
    LocaleContextHolder.getLocale()
);
```

参数含义：

| 参数    | 含义        |
| ----- | --------- |
| 第一个参数 | 国际化消息 key |
| 第二个参数 | 占位符参数     |
| 第三个参数 | 当前语言      |

LocaleContextHolder

```
LocaleContextHolder.getLocale()
```

获取当前请求线程绑定的 Locale。

你不需要自己解析 `Accept-Language`，Spring MVC 已经帮你完成了。

##  Validation 结合


你之前写过：

```
@NotBlank(message = "用户名不能为空")
private String username;
```


国际化应该改成：

```
@NotBlank(message = "{user.username.not.blank}")
@Size(
    min = 3,
    max = 20,
    message = "{user.username.size}"
)
private String username;
```

这样就可以让校验错误信息也支持多语言。


这里要注意：Bean Validation 的默认消息资源机制和 Spring 的 `MessageSource` 有区别。

如果希望统一使用上面配置的 `i18n/messages_*.properties`，可以显式配置校验器：

```
@Configuration
public class ValidationConfig {

    @Bean
    public LocalValidatorFactoryBean validator(
            MessageSource messageSource) {

        LocalValidatorFactoryBean validator =
                new LocalValidatorFactoryBean();

        validator.setValidationMessageSource(messageSource);

        return validator;
    }
}
```

Spring 会使用当前 Locale 解析校验消息。

这样 Controller 中的国际化消息和 DTO 中的校验消息就可以共用一套资源文件。

## 7. 全局异常处理也可以国际化

例如你有一个全局异常处理器：

```
@RestControllerAdvice
@RequiredArgsConstructor
public class GlobalExceptionHandler {

    private final MessageSource messageSource;

    @ExceptionHandler(BusinessException.class)
    public ApiResult<Void> handle(BusinessException ex) {

        String message = messageSource.getMessage(
                ex.getMessage(),
                null,
                LocaleContextHolder.getLocale()
        );

        return ApiResult.error(message);
    }
}
```

业务代码不再直接写中文：

```
throw new BusinessException("user.not.found");
```


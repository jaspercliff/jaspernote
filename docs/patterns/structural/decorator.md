# 装饰器模式（Decorator Pattern）

装饰器模式是 Java 中非常实用的结构型设计模式。它的核心思想是：不修改原有对象的代码，通过包装对象的方式，动态地给对象增加功能。


## 一、先理解一个生活例子

假设开发一个咖啡系统。


1\. 原始咖啡

基础价格：10 元

一杯普通咖啡，只提供基础功能。


2\. 加牛奶装饰器

牛奶：+3 元

包装原始咖啡，增加牛奶功能。


3\. 再加奶油装饰器

奶油：+5 元

再包装一次，增加奶油功能。

最终价格：18

关键在于：我们没有修改原始咖啡类，而是通过一层层包装来扩展功能。

## 二、Java 21 完整代码

### 1. 定义统一接口

```
public interface Coffee {

    double cost();

    String description();
}
```

原始对象和所有装饰器都实现这个接口，这是装饰器模式的关键。

### 2. 创建原始对象

```
public class SimpleCoffee implements Coffee {

    @Override
    public double cost() {
        return 10.0;
    }

    @Override
    public String description() {
        return "原味咖啡";
    }
}
```

### 3. 创建抽象装饰器

```
public abstract class CoffeeDecorator implements Coffee {

    protected final Coffee coffee;

    protected CoffeeDecorator(Coffee coffee) {
        this.coffee = coffee;
    }
}
```

注意这行代码：

```
protected final Coffee coffee;
```

装饰器内部持有一个 `Coffee` 对象，可以是原始咖啡，也可以是另一个装饰器。

这就允许我们进行嵌套包装。

### 4. 实现牛奶装饰器

```
public class MilkDecorator extends CoffeeDecorator {

    public MilkDecorator(Coffee coffee) {
        super(coffee);
    }

    @Override
    public double cost() {
        return coffee.cost() + 3.0;
    }

    @Override
    public String description() {
        return coffee.description() + " + 牛奶";
    }
}
```

### 5. 实现奶油装饰器

```
public class CreamDecorator extends CoffeeDecorator {

    public CreamDecorator(Coffee coffee) {
        super(coffee);
    }

    @Override
    public double cost() {
        return coffee.cost() + 5.0;
    }

    @Override
    public String description() {
        return coffee.description() + " + 奶油";
    }
}
```

### 6. 测试组合效果

```
public class DecoratorDemo {

    public static void main(String[] args) {

        Coffee coffee = new SimpleCoffee();

        // 加牛奶
        coffee = new MilkDecorator(coffee);

        // 再加奶油
        coffee = new CreamDecorator(coffee);

        System.out.println(coffee.description());
        System.out.println(coffee.cost());
    }
}
```

输出：

```
原味咖啡 + 牛奶 + 奶油
18.0
```


## JDK 中的经典应用


1\. Java IO：最经典的例子

```
InputStream in = new BufferedInputStream(
    new FileInputStream("data.txt")
);
```

`FileInputStream` 负责基础文件读取，`BufferedInputStream` 在外部增加缓冲功能。

2\. 输出流包装

```
OutputStream out = new BufferedOutputStream(
    new FileOutputStream("data.txt")
);
```

在原有输出能力上增加缓冲，减少底层写操作的频率。

3\. `Collections` 工具类

```
List<String> list = new ArrayList<>();

List<String> safeList =
    Collections.synchronizedList(list);
```

通过包装列表，为其增加同步访问能力。这是类似装饰器的包装思路。

尤其推荐你研究 `BufferedInputStream` 的源码。可以重点看：

- 它继承 `FilterInputStream`。
- `FilterInputStream` 内部持有 `InputStream`。
- `BufferedInputStream` 在委托底层读取的基础上增加缓冲区和读取逻辑。

这就是典型的“统一接口 + 持有原对象 + 增强行为”。

## 五、装饰器模式和代理模式有什么区别？

两者都可能通过包装对象来实现，因此代码结构看起来非常相似。

| 对比点     | 装饰器模式        | 代理模式           |
| ------- | ------------ | -------------- |
| 主要目的    | 增加或组合功能      | 控制对目标对象的访问     |
| 典型行为    | 增加缓冲、压缩、附加功能 | 权限检查、延迟加载、远程调用 |
| 关注重点    | 扩展功能         | 访问控制           |
| 是否调用原对象 | 通常会          | 视代理行为而定        |

例如：

- `BufferedInputStream`：为输入流增加缓冲功能，属于典型装饰器。
- Spring AOP：可以通过代理实现事务、日志、权限校验等横切逻辑，主要采用代理机制。

要注意：两者的实现形式可能重叠，区别主要在设计意图，而不是单纯看有没有包装对象。


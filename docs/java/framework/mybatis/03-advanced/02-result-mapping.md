# 结果映射详解

`resultMap` 是 MyBatis 最强大的特性：把结果集列映射成 Java 对象，支持构造器、嵌套对象和集合。示例来自 `java-lab` 的 `UserMapper.xml`。

## 1. 自动映射

`User` 字段与 `mb_user` 下划线列按 `mapUnderscoreToCamelCase=true` 匹配：

| 配置 | 行为 |
|---|---|
| `autoMappingBehavior=NONE` | 关闭自动映射，全部字段必须显式配置 |
| `PARTIAL`（模块默认） | 只自动映射不含嵌套 `resultMap` 的结果 |
| `FULL` | 任意嵌套结果都自动映射，可能与显式映射冲突，慎用 |

配合 `autoMappingUnknownColumnBehavior=WARNING` 可发现「数据库列增多但实体没加字段」的问题；模块保持 `NONE`，因此 `tags/profile` 被静默跳过。

## 2. resultMap 元素

```xml
<resultMap id="userFullResult" type="User" autoMapping="true">
    <id property="id" column="id"/>
    <result property="userName" column="user_name"/>
    <result property="tags" column="tags"
            typeHandler="com.jasper.mb.typehandler.JsonListTypeHandler"/>
    <result property="profile" column="profile"
            typeHandler="com.jasper.mb.typehandler.JsonMapTypeHandler"/>
</resultMap>
```

| 元素 | 作用 |
|---|---|
| `<constructor>` / `<idArg>` / `<arg>` | 按构造器参数映射，支持不可变对象 |
| `<id>` | 主键映射，**参与嵌套结果合并和缓存 key，必须有** |
| `<result>` | 普通字段，可指定 `jdbcType` / `typeHandler` |
| `<association>` | 一对一（JavaBean 属性） |
| `<collection>` | 一对多（集合属性） |
| `<discriminator>` / `<case>` | 根据列值选择不同映射类型 |

注意 `resultMap` 上的 `autoMapping` 只接受 `true/false`；全局的 `PARTIAL/FULL/NONE` 是 `<settings>` 里的枚举，二者别混用。

## 3. 关联映射的两种方式

```mermaid
flowchart TD
    A["association / collection"] --> B{"fetchType /<br/>lazyLoadingEnabled"}
    B -->|"select=嵌套查询"| C["另发一条 SQL<br/>支持延迟加载<br/>有 N+1 风险"]
    B -->|"嵌套结果映射"| D["一条 SQL JOIN<br/>无 N+1<br/>SQL 复杂、数据重复"]
```

### 3.1 嵌套 select（多次查询）

```xml
<resultMap id="userDeptResult" type="com.jasper.mb.dto.UserDeptDTO">
    <id property="id" column="id"/>
    <result property="userName" column="user_name"/>
    <association property="dept" javaType="com.jasper.mb.entity.Dept" columnPrefix="d_">
        <id property="id" column="id"/>
        <result property="deptName" column="dept_name"/>
    </association>
    <collection property="roles"
                column="{userId=id,deptId=dept_id}"
                select="com.jasper.mb.mapper.DeptMapper.selectRolesByComposite"
                fetchType="lazy"/>
</resultMap>
```

- `column` 是传给嵌套查询的参数列；`{userId=id,deptId=dept_id}` 是复合列，嵌套 statement 必须声明 `Map` 参数。
- `columnPrefix="d_"` 让 JOIN 别名 `d_id`、`d_dept_name` 映射到嵌套对象的 `id`、`deptName`。
- `fetchType="lazy"` 需要全局 `lazyLoadingEnabled=true` 才真正延迟加载（模块默认 false，演示时在代码里打开）。
- **N+1 问题**：查 100 个用户会额外执行 100 次角色查询。

### 3.2 嵌套结果（一次 JOIN）

```xml
<resultMap id="userRolesResult" type="com.jasper.mb.dto.UserWithRolesDTO">
    <id property="id" column="user_id"/>
    <result property="userName" column="user_name"/>
    <collection property="roles" ofType="com.jasper.mb.entity.Role" notNullColumn="role_id">
        <id property="id" column="role_id"/>
        <result property="roleName" column="role_name"/>
    </collection>
</resultMap>
```

MyBatis 按 `<id>` 的值判断是否是同一个对象，相同主键的行合并到同一个用户的集合中。因此主键列必须映射，且要写 `<id>` 而不是 `<result>`。

`notNullColumn="role_id"` 用于区分「该用户确实没有角色」和「没查到用户」：该列全为 `NULL` 时不创建空集合。

## 4. 延迟加载

```xml
<settings>
    <setting name="lazyLoadingEnabled" value="true"/>
    <setting name="aggressiveLazyLoading" value="false"/>
</settings>
```

- 全局开启后，`fetchType="eager"` 可局部关闭；`fetchType="lazy"` 可局部开启。
- `aggressiveLazyLoading` 新版默认 `false`，按需加载；旧版为 `true` 时调用 `equals/hashCode/toString` 就会加载全部属性。
- `lazyLoadTriggerMethods` 默认 `equals,clone,hashCode,toString`。
- 模块的 `KnowledgeDemo.lazyLoading()`：访问 `dto.getRoles()` 前后各统计一次 prepare 次数，验证延迟加载是否生效。
- 实现依赖 JAVASSIST/CGLIB 代理，序列化延迟对象可能触发意外 SQL。

## 5. 构造器映射

模块的 `UserBrief` 只有带参构造器，没有 setter：

```xml
<resultMap id="userBriefResult" type="com.jasper.mb.dto.UserBrief">
    <constructor>
        <idArg column="id" javaType="java.lang.Long"/>
        <arg column="user_name" javaType="java.lang.String"/>
        <arg column="nick_name" javaType="java.lang.String"/>
    </constructor>
</resultMap>
```

按位置匹配时 `<arg>` 顺序必须与构造器参数顺序完全一致。`argNameBasedConstructorAutoMapping=true`（3.5.10+）可改为按参数名匹配，但需要 `-parameters` 编译。

## 6. 鉴别器（discriminator）

```xml
<resultMap id="userDiscriminatorResult" type="User">
    <id property="id" column="id"/>
    <result property="userName" column="user_name"/>
    <discriminator javaType="string" column="kind">
        <case value="VIP" resultType="com.jasper.mb.entity.VipUser">
            <id property="id" column="id"/>
            <result property="userName" column="user_name"/>
            <result property="vipLevel" column="opt_version"/>
        </case>
    </discriminator>
</resultMap>
```

坑：`case` 生成的 resultMap **不会自动继承父 resultMap 的 `<result>`**，所以需要的字段要在 `case` 里重声明。

## 7. 常见坑

1. 集合为空但返回了一条全 `NULL` 的行：用 `notNullColumn`，或检查 JOIN 条件。
2. 一对多结果条数变少/合并失败：忘记配 `<id>`，相同主对象没有被合并。
3. 字段值没进去：检查 `autoMappingBehavior`、是否有显式 `resultMap` 覆盖、是否需要 TypeHandler。
4. 延迟加载报会话已关闭：需在会话内完成加载，或关闭延迟加载。

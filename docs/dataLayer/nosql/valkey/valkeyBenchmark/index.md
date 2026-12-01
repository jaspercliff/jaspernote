# valkey benchmark 

Valkey 官方自带的压测工具是 `valkey-benchmark`，相当于 Redis 的 `redis-benchmark`。

官方文档：[Valkey Benchmarking Tool](https://valkey.io/topics/benchmark/?utm_source=chatgpt.com)&#x20;

检查：

```
valkey-benchmark --version
valkey-benchmark --help
```

### **2. 基础压测**

假设你的 Valkey 运行在本机 6379：

```
valkey-benchmark
```

默认：

- 50 个并发客户端
- 100000 次请求
- 默认执行多种命令测试

### **3. 常用压测命令**

**测试 SET / GET**

```
valkey-benchmark -t set,get -n 1000000 -c 50
```

**测试不同并发数**

```
valkey-benchmark -t set,get -n 1000000 -c 100
```

**测试不同数据大小（1KB）**

```
valkey-benchmark -t set,get -d 1024 -n 100000 -c 50
```

**测试 Pipeline**

```
valkey-benchmark -t set,get -n 1000000 -c 50 -P 16
```

**持续压测 60 秒**

```
valkey-benchmark --duration 60 -c 100 -t set,get
```

### **4. 参数速查**

| 参数           | 含义             |
| ------------ | -------------- |
| `-n`         | 请求总数           |
| `-c`         | 并发客户端数量        |
| `-t`         | 指定测试命令         |
| `-d`         | Value 数据大小（字节） |
| `-r`         | 随机 Key 数量范围    |
| `-P`         | Pipeline 请求数量  |
| `--threads`  | 压测客户端线程数       |
| `--duration` | 压测持续时间         |
| `--warmup`   | 正式压测前预热        |
| `-q`         | 只显示 QPS        |
| `--csv`      | CSV 输出         |


```
# 1. 普通并发
valkey-benchmark -t set,get -n 1000000 -c 50

# 2. 提高并发
valkey-benchmark -t set,get -n 1000000 -c 200

# 3. 开启 Pipeline
valkey-benchmark -t set,get -n 1000000 -c 50 -P 16

# 4. 多线程压测客户端
valkey-benchmark -t set,get -n 1000000 -c 100 --threads 4
```

同时开一个终端观察：

```
btop
```

或者：

```
top -H -p $(pgrep -xo valkey-server)
```

观察 CPU、线程和内存变化。

**注意：** `-P` 和 `--threads` 会改变压测负载模型，比较结果时不要混为一谈。官方也特别提醒，压测客户端本身可能成为性能瓶颈。

[image](https://www.google.com/s2/favicons?domain=https://valkey.io\&sz=32)

Benchmarking tool+1



建议下一步学习 QPS、吞吐量、平均延迟、P99 延迟之间的关系。这样你就能真正看懂 Valkey 的压测结果。

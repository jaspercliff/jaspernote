# exporter 

Exporter 负责从某个系统获取运行数据，并将其转换成 Prometheus 能够识别的 Metrics 格式，供 Prometheus 拉取

Prometheus 通过 HTTP 拉取指标，通常是访问：

`http://目标地址:端口/metrics`


但不是所有系统都原生支持 Prometheus 格式。

例如：
- Linux：系统 CPU、内存、磁盘信息。
- MySQL：连接数、查询量、缓存状态。
- Redis：内存、命中率、连接数。
- Nginx：请求量、连接数。
这些系统原本不一定提供 Prometheus 格式的 /metrics 接口

## springboot 

Spring Boot 通常不需要单独部署 Exporter

```
implementation("org.springframework.boot:spring-boot-starter-actuator")
runtimeOnly("io.micrometer:micrometer-registry-prometheus")
```

```
management:
  endpoints:
    web:
      exposure:
        include: health,prometheus
```

http://localhost:8081/actuator/prometheus

# prometheus 

Prometheus（普罗米修斯） 是一个开源的监控和告警系统，主要用于监控服务器、Java 应用、微服务、Docker、Kubernetes 等

负责采集系统运行指标（Metrics）、存储指标数据，并支持查询和告警的监控系统。

- Java JVM 当前使用了多少内存？
- CPU 使用率是多少？
- HTTP 接口每秒请求多少次？
- 接口平均响应时间是多少？
- Resilience4j 熔断器是否打开？
- 数据库连接池是否耗尽？
- 服务是否出现大量异常？

## 主要有几个组件：

Prometheus Server:采集、存储、查询监控指标
Exporter: 将其他系统的指标暴露给 Prometheus
Grafana: 将监控数据可视化，制作仪表盘
Alertmanager: 处理告警、通知
Pushgateway: 接收短生命周期任务推送的指标



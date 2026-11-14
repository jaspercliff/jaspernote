# metric 


时序数据库（Time Series Database，TSDB）是一种专门用来存储和查询随时间变化的数据的数据库

指标名称：jvm_memory_used_bytes
标签：area="heap"
时间戳
数值

## 常见的三种指标类型：

```text
# HELP http_server_requests_seconds HTTP 请求耗时
# TYPE http_server_requests_seconds summary

http_server_requests_seconds_count{method="GET",uri="/user",status="200"} 100
http_server_requests_seconds_sum{method="GET",uri="/user",status="200"} 2.5


# HELP	指标描述
# TYPE	指标类型
指标名称	http_server_requests_seconds_count
Labels	method="GET" 等标签
Value	100、2.5
```


Gauge	用于描述某个时刻的状态(当前瞬时值)	JVM 内存、队列长度
Histogram 用于统计数据的分布情况，最常见的是接口响应时间。
Timer	记录耗时和调用次数	接口响应时间

## counter 

Counter	用于统计累计发生次数(只增不减的累计值)	订单总数、异常次数

访问量前10的http请求

```promQl
topk(10,prometheus_http_requests_total)
```

## Histogram

```text 
# HELP prometheus_http_request_duration_seconds Histogram of latencies for HTTP requests.
# TYPE prometheus_http_request_duration_seconds histogram
prometheus_http_request_duration_seconds_bucket{handler="/api/v1/notifications/live",le="0.1"} 0
prometheus_http_request_duration_seconds_bucket{handler="/api/v1/notifications/live",le="0.2"} 0
prometheus_http_request_duration_seconds_bucket{handler="/api/v1/notifications/live",le="0.4"} 0
prometheus_http_request_duration_seconds_bucket{handler="/api/v1/notifications/live",le="1"} 0
prometheus_http_request_duration_seconds_bucket{handler="/api/v1/notifications/live",le="3"} 1
prometheus_http_request_duration_seconds_bucket{handler="/api/v1/notifications/live",le="8"} 2
prometheus_http_request_duration_seconds_bucket{handler="/api/v1/notifications/live",le="20"} 2
prometheus_http_request_duration_seconds_bucket{handler="/api/v1/notifications/live",le="60"} 2
prometheus_http_request_duration_seconds_bucket{handler="/api/v1/notifications/live",le="120"} 2
prometheus_http_request_duration_seconds_bucket{handler="/api/v1/notifications/live",le="+Inf"} 2

le="0.1"：100ms 以内完成的请求有 0 个。
le="0.5"：500ms 以内完成的请求有 0 个。
le="1.0"：1s 以内完成的请求有 0 个。
```

## Summary

同样用于统计数据分布，但它通常在客户端计算分位数。

```text 
# TYPE http_request_duration_seconds summary

http_request_duration_seconds{quantile="0.5"} 0.1
http_request_duration_seconds{quantile="0.9"} 0.3
http_request_duration_seconds{quantile="0.99"} 0.8

http_request_duration_seconds_sum 25
http_request_duration_seconds_count 100


表示：
- P50：100ms
- P90：300ms
- P99：800ms
```

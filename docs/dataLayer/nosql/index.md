---
sidebar_position: 1
---
# nosql

非关系型数据库：not only sql 不使用固定的，表格模式的存储数据

- 非结构化
- 无关联的
- 不是sql查询
- 不能保证事务ACID BASE理论：



pgrep -alf valkey 
top -H -p pid 

valkey-benchmark -a passwd -t set,get -n 2000000 -c 50 -q

压测发现只有主线程占cpu


valkey 使用io多路复用  少量线程处理大量客户端连接 

I/O 多路复用
10000 个客户端 Socket

epoll
监听多个 Socket 的 I/O 事件

Valkey 事件循环
处理就绪的客户端连接


不需要为每个客户端创建独立线程。


poll	使用 pollfd 数组，没有 select 的固定 FD 位图限制	通用方案
epoll	事件驱动，适合大量连接	Linux 高并发场景

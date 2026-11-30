# pgrep 

pgrep 是 macOS / Linux 自带的一个进程查找命令，用于根据进程名称或正则表达式查找进程。

相比 ps aux | grep，它更简洁。

1. 基本用法
pgrep redis


查找进程名匹配 redis 的进程，输出 PID。
pgrep -l redis


输出 PID 和进程名称。
pgrep -alf redis-server


- -a：显示完整命令行参数。
- -l：显示进程名称。
- -f：匹配完整命令行，而不只是进程名称。

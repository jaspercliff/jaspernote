# strace 

sudo pacman -S strace 


它可以观察一个进程在运行过程中，向 Linux 内核发起了哪些系统调用，以及这些调用的参数、返回值和耗时

系统调用	作用
openat	打开文件
read	读取数据
write	写入数据
close	关闭文件描述符
socket	创建 Socket
bind	绑定地址
listen	监听连接
accept	接受连接
connect	建立连接
epoll_create1	创建 epoll
epoll_ctl	管理 epoll 监听事件
epoll_wait	等待 IO 事件
futex	用户空间线程同步的内核支持

-f	跟踪目标进程及其创建的子进程/线程
-p 4124	附加到 PID 为 4124 的进程
-e trace=...	只观察指定的系统调用
-c 统计系统调用 

```shell 
sudo strace -f -p 4124 \
  -e trace=epoll_wait,epoll_ctl,accept,accept4,read,write
```

# problem 


## 1
java_lab=# create database db1;
ERROR:  source database "template1" is being accessed by other users
DETAIL:  There is 1 other session using the database.

PostgreSQL 创建数据库时，默认会以 template1 作为模板复制数据库
但是 PostgreSQL 不允许在复制模板数据库时，还有其他会话正在连接该模板数据库

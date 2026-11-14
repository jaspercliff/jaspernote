# trigger 


# simple Trigger

固定间隔 / 固定次数

```java 
Trigger trigger = TriggerBuilder.newTrigger()
    .withIdentity("myJob-trigger", "demo")
    .forJob(jobDetail)
    .startNow()
    .withSchedule(SimpleScheduleBuilder.simpleSchedule()
        .withIntervalInSeconds(10)
        .withRepeatCount(5)              // 总共执行 6 次（首次 + 5 次重复）
        .withMisfireHandlingInstructionNextWithRemainingCount())
    .build();
```


repeatCount：

0：只执行一次；
-1（SimpleTrigger.REPEAT_INDEFINITELY）：永久重复；
N：首次 + N 次重复。

## cron trigger 


```java
Trigger trigger = TriggerBuilder.newTrigger()
    .withIdentity("report-trigger", "demo")
    .forJob(jobDetail)
    .withSchedule(CronScheduleBuilder.cronSchedule("0 0 9 * * ?")
        .inTimeZone(TimeZone.getTimeZone("Asia/Shanghai"))
        .withMisfireHandlingInstructionDoNothing())
    .build();

String cron = "0 0 9 ? * MON-FRI";

boolean valid = CronExpression.isValidExpression(cron);
```

Quartz Cron 是 **6 或 7 段**（不是 Linux 的 5 段）：

```text
秒 分 时 日 月 周 [年]
0  0  9  *  *  ?     每天 09:00:00
0  */5 * * * ?       每 5 分钟
0  0  9 ? * MON-FRI  工作日 09:00
0  0  9 L * ?        每月最后一天 09:00
0  0  9 ? * 6#3      每月第三个周五 09:00
0  0  9 ? * 2W       每月最接近周一的那个工作日 09:00
```

要点：

- **日和周必须有一个是 `?`**，不能同时指定；
- `L` = last，`W` = weekday，`#` = 第几个星期几；
- 周字段 `1=周日 ... 7=周六`（Quartz 与 Unix cron 不同）；
- 跨时区/夏令时务必用 `inTimeZone` 显式指定；
- 上线前用 `GET /api/quartz/cron/next` 预览，不要凭感觉。

- `0/5` 从第 0 秒开始，每隔 5 秒
- `*/5` 从该字段允许的最小值开始，每隔 5 个单位

- ? 表示不指定值
- `-` 范围 1-5 
- `/` 间隔  0/10：每隔 10 个单位
- L 最后 日字段 L：每月最后一天
- W 最近的工作日 15W：距离 15 日最近的工作日
- `#` 第几个星期几 6#3：每月第三个星期五

## CalendarIntervalTrigger：自然月/年递增

```java
CalendarIntervalScheduleBuilder.calendarIntervalSchedule()
    .withIntervalInMonths(1);
```

Trigger 的 startAt() 或 startnow() 决定首次执行时间

没有指定 则是月末 
1月31日
2月28日
3月28日
4月28日
它不会自动恢复到每月 31 日。

## DailyTimeIntervalTrigger：每天时间窗口


```java
DailyTimeIntervalScheduleBuilder.dailyTimeIntervalSchedule()
    .onDaysOfTheWeek(DateBuilder.MONDAY, DateBuilder.TUESDAY)
    .startingDailyAt(TimeOfDay.hourAndMinuteOfDay(9, 0))
    .endingDailyAt(TimeOfDay.hourAndMinuteOfDay(18, 0))
    .withIntervalInMinutes(30);
```

适合“只在营业时间每 30 分钟跑一次”的场景。


# 做题统计、年度画像与班级协作（0.7.0 / v1）

## 使用入口

- “学习总结 → 做题统计 / 年度画像”：`/class-summary/statistics`。
- 学生在用户下拉菜单“做题统计与画像”查看自己的数据。
- “班级名单与同步”：`/class-summary/statistics/classes`。
- 非 system 域使用 `/d/<域名>/class-summary/...`，由 Hydro 路由解析域；接口不接受客户端的 domainId 作为授权来源。

统计周期包括指定日期所属周、月、年和最多 366 天的自定义范围；按配置时区解释日期，按周一划分周。

## 统计口径

| 字段 | 含义 |
| --- | --- |
| submissions | 本周期原始评测记录数，重评不额外计数，待评测记录也计入 |
| acceptedSubmissions | 当前状态为 Accepted 的提交数；不会把分数高的错误记录判成通过 |
| attempted | 同一域的不同题目数；同题跨日期、活动、学生去重 |
| solved | 本周期至少有一次 Accepted 的不同题目数；不是首次通过题数 |
| attemptedPairs / solvedPairs | 分别对 UID + 题目去重的做题/通过题次，用于班级汇总 |
| passRate | acceptedSubmissions / submissions × 100；零提交为 0 |
| activeDays | 本周期至少有一次提交的日期数 |

日、周、月表内的题目数在各自分段去重。年度统计重新全段去重，不能相加月度去重题数。来源为当前域 `record`，按 ObjectId 时间统计；排除 uid <= 1、内部试运行与数据生成的 contest。外部测试、课堂快照及阶段总结正文不计入。

MongoDB 在服务器按日期/学员/题目/语言聚合，仅查询统计字段，不读取源码。聚合最长 60 秒；失败时明确报错，不把部分结果当完整年度数据。重评会改变结果。班级使用当前名单，未追溯历史入班时间。未提交的在册学员保留零值行。

## 班级协作

1. 直接复用积分班级：只读 `points.classroom` 的名称、uids、teacherUids、createdBy；没有积分插件时无需额外依赖。
2. “手动拉取 / 同步”将积分班级复制到 `class_summary.classroom`。相同域 + pointsSourceId 通过唯一索引保证重复同步更新同一份副本。名称、学生与教师名单以本次拉取为准。
3. 副本可独立使用，源插件停用后继续保留。独立新建班级也可使用统计。再次手动同步会覆盖副本中的名单调整，界面已有提示。
4. 在班级统计页点击“发布班级汇总供协作插件读取”，保留本次统计与名单口径的快照。积分或其他插件可以按接口读取；不会自动发积分或更改积分名单。

总结插件只读积分集合；所有名单副本、个人标签、已发布汇总都写入总结插件的集合。当前版本没有在积分页面嵌入入口，也没有让积分插件自动消费汇总，避免修改既有插件。后续消费方调用 v1 接口即可。

## 授权

所有接口要求已登录且有当前域访问权限。个人统计和标签限本人、域管理员、所选学员所属班级的创建者/任课教师。班级统计/同步/发布/历史接口限班级创建者、任课教师、域管理员；学生不能凭 UID 或班级 ID 看其他人。全域统计限域管理员。

新建独立班级限有创建作业权限的教师或域管理员；编辑限独立班级创建者/域管理员。积分班级必须在积分插件修改。统计不返回源码；没有隐藏题权限时隐藏题名、链接和题目标签不可见。

POST 使用 Hydro 原有登录会话、CSRF 保护和表单/JSON 解析机制，不提供免登录或跨域密钥旁路。

## v1 接口

### GET `/class-summary/api/v1/statistics`

参数：

```text
scope=student|class|domain          默认 student
uid=3                             个人；留空为本人
classId=points:<原ID>              或 summary:<独立ID>，班级模式使用
period=week|month|year|custom       默认 year
date=2026-10-16                    所属周期内日期，默认今天
startDate=2026-01-01               custom 使用
endDate=2026-12-31                 custom 使用，含末日
granularity=day|week|month         默认 week
problemPage=1                     题目明细每页 50 条；总量不截断
```

响应包括 `schemaVersion:1`、`generatedAt`、`domainId`、`timezone`、`scope`、`range`（含 endAtExclusive）、`totals`、`days`、`series`、`students`、`portrait`、`problems`、`problemPagination`、`summary`、`metricDefinitions`。题目列表分页；汇总和曲线始终覆盖完整所选周期。画像包含语言分布、最长连续提交、单日最高、带依据的自动标签和个人手动标签。

例如查询 `demo` 域的年度个人统计，可使用 `/d/demo/class-summary/api/v1/statistics?scope=student&uid=3&period=year&date=2026-10-16&granularity=month`。

### GET `/class-summary/api/v1/classrooms`

返回调用者有权管理/任课的积分与独立班级。`id` 包含 source 前缀，不可丢弃；响应含 domainId、uids、teacherUids、source。

### POST `/class-summary/api/v1/classrooms/sync`

参数 `scope=class&classId=points:<原ID>&format=json`。服务器重新读取已授权积分班级，不接受客户端任意覆盖源名单。返回 `schemaVersion/domainId/sourceClassId/classId`；未指定 format=json 时作为管理页表单返回跳转。只改变总结插件的副本。

### POST `/class-summary/api/v1/classroom-reports`

参数同统计接口，必须 `scope=class`。重新统计后保存本次班级事实快照，返回 `schemaVersion/domainId/classId/reportId`。不调用 AI、不修改积分。

### GET `/class-summary/api/v1/classroom-reports`

参数 `scope=class&classId=<带前缀ID>`。读取当前有权班级最近 20 次手动发布的汇总；响应含 schemaVersion、domainId、classId、reports。每条保存发布时间、发布人、统计范围与完整统计口径。消费方应按 reportId 幂等处理，是否奖励由积分插件自己的业务决定。

## 个人标签与后续代码检查

个人标签位于 `class_summary.practicePortrait`，按 domainId + uid 唯一；保存 tags、note、updatedAt、updatedBy。最多 20 个标签，每个 30 字，补充描述最多 1000 字。标签在统计页编辑，v1 统计响应的 `portrait.manual` 可读取。

自动标签是当前周期规则计算结果，不写入手动标签；每个含明确 evidence。题目标签分布是接触/通过情况，不宣称知识掌握程度。

课堂 AI 总结通过可注入的 portraitLoader 读取同域同 UID 手动标签；提示词明确其可能由本人填写，仅作关注方向，具体结论仍需当堂源码支持。外站导入学生不会读取本站同号标签。本版本不自动运行 AI 代码检测，也不产生额外 AI 请求。

## 新增存储和回滚

新增 `class_summary.classroom`、`class_summary.practicePortrait`、`class_summary.classReport`；前两者带唯一索引保证同来源名单和个人标签去重。应用索引只作用于这些新集合，不更改 record 或 points 的集合/索引。回滚至 0.6.19 时保留新集合即可，旧版本不读取它们。

# 首轮验证固定报表与保留期运维手册

## 使用边界

本手册面向首轮 3—5 名、后续至多 20—30 名测试参与者。报表直接读取现有 PostgreSQL，不需要新建服务、看板或调度平台。输入是内部用户 UUID，不是 GitHub 用户名；CSV 不含目标、正文、提问或答案原文，但仍含内部 ID，应作为受限分析材料保存。

默认输出到已被 Git 忽略的 `test-results/first-cohort/`。正式分析建议使用只读数据库账号；清理命令是唯一需要写权限的入口，不能在应用业务库上未经预演直接执行。

## 导出四类报表

```bash
pnpm report:v04 -- \
  --users=00000000-0000-4000-8000-000000000001,00000000-0000-4000-8000-000000000002 \
  --from=2026-12-01T00:00:00+08:00 \
  --to=2026-12-15T00:00:00+08:00
```

- `--users` 必填，逗号分隔，单次最多 100 个 UUID；重复值会去重。
- `--from` 是含时区的 ISO 时间，包含边界；`--to` 不包含边界。二者可省略。
- `first_cohort_funnel` 始终分析完整首份计划，不用时间参数截断漏斗；其他三类报表按 Run 排队时间或事件／执行时间过滤。
- `--report=first_cohort_funnel` 可只导出一类，其余可选值为 `generation_failures`、`learning_activity_days`、`model_usage_daily`；默认 `all`。
- 可用 `--output-dir=<路径>` 改输出目录。文件使用 UTF-8 BOM、CRLF 和公式转义，便于受控地用表格软件查看。

固定 SQL 位于 `scripts/first-cohort/`，执行器使用参数绑定和只读事务，并设置 15 秒查询超时。

### `first_cohort_funnel`

- `recordType=USER`：一名参与者一行，只取创建时间最早的第一份计划；首课按 Stage、Task 顺序确定。匿名前置事件通过身份关联解析，历史事件本身不回填。
- 十二个 `*At` 字段保留首次里程碑时间，`farthestStep` 只计算前置步骤齐全且时间有序的路径。后续计划不能补齐首份计划缺口。
- `TECHNICAL_FAILURE` 只表示同一首份计划／首课存在不晚于后续进展的技术失败，仍需结合 Run 排查；`EXPERIENCE_OR_MOTIVATION_REVIEW` 是访谈提示，不是心理动机结论；步骤有缺口或乱序时为 `DATA_INCOMPLETE`。
- `recordType=STEP_SUMMARY` 给出原始人数和相邻步骤转化率。5 人样本先看人数和逐用户位置，不用百分比做市场结论。

### `generation_failures`

- `recordType=RUN` 保留每个 Plan／Course Run、原始 `errorCode`、归类、模型、release 及排队／执行／总耗时。
- `recordType=SUMMARY` 分别给出 ALL、PLAN_GENERATION、COURSE_GENERATION 的样本数、完成样本数、失败数、P50、P95 和最大总耗时。只有已经有 `finishedAt` 的 Run 进入分位数。
- 错误归类仅用于筛选，原始错误码不被覆盖。技术失败应在漏斗中按同一计划／课程关联，不按“用户当天有任意失败”推断。

### `learning_activity_days`

- 只统计 `course_content_viewed`、`exercise_submitted`、`course_passed`，登录和课程 READY 不算主动学习。
- `ACTIVITY` 按用户时区、当地日期、planId、taskId 分组，保留事件数、类型和原始首次／末次时间。Day 0 取第一份计划确认日。
- Day 2—6 只是 `DAY_2_6_CANDIDATE`。必须与外部招募／消息／访谈时间表合并，排除第 7 天访谈或其他召回之后才首次返回的记录，才能称为自然回访。
- `USER_SUMMARY` 汇总 Day 2—6 活跃日数；`REVIEW_WITH_EXTERNAL_RECALL_SCHEDULE` 提醒人工核对，不自动下结论。

### `model_usage_daily`

- 按用户本地日期、release、操作、模型、币种聚合计划、课程、答疑、练习及既有笔记／回答验收账本。
- Token 与 `knownCostMicrounits` 只汇总已知部分；`incompleteUsageCount` 和 `unknownUsageCount` 单独保留未知记录，空值不能当成零。
- CNY、USD 和 UNKNOWN 分行，禁止跨币种求和。`ESTIMATED_FROM_SNAPSHOTS_NOT_A_COMPLETE_INVOICE` 明确表示这是按冻结价格估算的不完整账单，供应商账单才是财务依据。
- 旧笔记 Run 没有 release 或用量时保持 UNKNOWN／空值，不回填。

## 生产一次性报表容器

V04 的第五个 `report` 镜像与四个应用镜像由同一次 CI 构建、验证并按摘要发布。它只包含编译后的报表／清理脚本、`pg` 和 `zod`，不包含 pnpm、GitHub 私钥、模型密钥或 Sentry 凭据。新交付记录使用 `schemaVersion=2`；历史四镜像的 `schemaVersion=1` 记录仍保留兼容回滚能力，但不能提供报表入口。

生产发布前，在 PostgreSQL 中由数据库管理员创建一个独立的只读角色。以下角色名和数据库名是当前部署示例，密码必须现场生成，不能写入仓库或聊天：

```sql
CREATE ROLE knowledgeops_report LOGIN PASSWORD '现场生成的强密码';
GRANT CONNECT ON DATABASE knowledgeops TO knowledgeops_report;
GRANT USAGE ON SCHEMA public TO knowledgeops_report;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO knowledgeops_report;
ALTER DEFAULT PRIVILEGES FOR ROLE knowledgeops IN SCHEMA public
  GRANT SELECT ON TABLES TO knowledgeops_report;
ALTER ROLE knowledgeops_report SET default_transaction_read_only = on;
```

在 VPS 的受限生产 `.env` 中配置 `REPORT_DATABASE_URL=postgresql://knowledgeops_report:实际密码@127.0.0.1:15432/knowledgeops`，然后按 CD03 对新版本执行 `check`／`deploy`。预检会固定并拉取五个镜像、创建权限为 0700 的 `/var/lib/knowledgeops-reports`，并通过 `report --check` 验证角色默认只读；应用 runtime env 不复制报表或清理数据库 URL。没有配置独立只读角色时，新版本预检会停止，不会退回复用应用写账号。

发布成功后，在 VPS 选择当前成功版本的配套执行器：

```bash
NODE=/root/.nvm/versions/node/v24.19.0/bin/node
CURRENT_KIT="$($NODE --input-type=module -e "import {readFileSync} from 'node:fs'; console.log(JSON.parse(readFileSync('/var/lib/knowledgeops-delivery/current.json', 'utf8')).kit)")"
"$NODE" "$CURRENT_KIT/scripts/first-cohort-production.mjs" \
  --users=内部用户UUID1,内部用户UUID2 \
  --from=2026-12-01T00:00:00+08:00 \
  --to=2026-12-15T00:00:00+08:00
```

执行器读取当前成功发布记录中的固定报表镜像摘要，以一次性 `docker run` 启动；使用内部 `knowledgeops_default` 网络、受限 `report.env`、只读根文件系统，并只挂载 `/var/lib/knowledgeops-reports`。进程结束后容器自动删除，PostgreSQL 不需要公网端口。CSV 位于宿主机 `/var/lib/knowledgeops-reports/test-results/first-cohort/`，由 root 通过 SSH/SCP 受控下载；下载后的文件仍按受限分析材料处理。

清理使用同一镜像的不同入口和独立的 `CLEANUP_DATABASE_URL`。只在确实需要执行清理前，把该 URL 加入 VPS 的受限生产 `.env`，不需要重新发布应用；日常报表不会读取它。执行器只有显式传入 `--cleanup` 才读取该值并生成单独、0600 的 `cleanup.env`，以下清理参数仍需全部显式确认：

```bash
"$NODE" "$CURRENT_KIT/scripts/first-cohort-production.mjs" --cleanup \
  --cutoff=2026-12-01T00:00:00+08:00 \
  --execute \
  --acknowledge-delete=product-events
```

先省略 `--execute --acknowledge-delete=product-events` 做预演。2026-12-16 已创建生产只读角色、发布 `8503a74d2daf6208a34a370d707eea1bd4210c14` 并通过生产 `report --check`；真实用户 CSV 导出和清理仍未执行，必须分别授权并记录结果。

## 90 天清理与分析结束后的身份关联

先预演，默认事务会回滚：

```bash
pnpm retention:v04
```

默认截止时间是当前时间减 90 天。需要复核固定边界时显式传入：

```bash
pnpm retention:v04 -- --cutoff=2026-12-01T00:00:00+08:00
```

确认输出数量后才允许实际删除：

```bash
pnpm retention:v04 -- \
  --cutoff=2026-12-01T00:00:00+08:00 \
  --execute \
  --acknowledge-delete=product-events
```

这会删除数据库中所有早于截止时间的原始行为事件，不限于 `--users`；必须提前备份并核对预演数量。本项目首轮不自动安装 cron 或其他调度平台，由运维负责人按发布窗口手动执行并记录结果。

本轮分析全部结束后，才增加 `--analysis-ended=<实际完成时间>`：

```bash
pnpm retention:v04 -- \
  --cutoff=2026-12-20T00:00:00+08:00 \
  --analysis-ended=2026-12-16T00:00:00+08:00 \
  --execute \
  --acknowledge-delete=product-events
```

身份关联必须早于 `analysis-ended`，且不存在截止时间之后仍保留的匿名事件才会删除。只传 `--analysis-ended` 而不传 `--execute` 仍是预演。该操作不影响登录 Session。

## 测试日合成演练

```bash
pnpm test:integration:v04
pnpm exec playwright test tests/e2e/first-cohort-observability.e2e.ts
```

前者验证固定数值、首计划隔离、时区、分币种、未知账本和清理回滚；后者使用合成模型和独立 E2E 数据库走完访客目标、身份关联、计划与首课、业务未通过和最终通过，并用同一套 SQL 核对真实数据库行。OAuth 上游交换由 V02 的合成集成测试覆盖，浏览器演练不访问真实 GitHub 或付费模型。

真实测试用户采集、生产发布和真实付费模型调用仍需分别授权。本手册中的日期与 UUID 都是示例，不能直接当作生产命令执行。

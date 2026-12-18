# 首轮用户验证数据监控：实施设计与验收草案

- 日期：2026-12-11。
- 状态：V01/V02/V03/V04 `DONE`，用户分别实报投入约 2.5 小时、约 2 小时、约 1.5 小时和约 2 小时。V04 固定报表、CSV、清理、独立一次性生产镜像和完整合成演练已实现，定向验收、隔离容器演练、完整 Chromium 26 项与质量检查通过。原课程表单用例的同步等待已修正，导读、短复述和实报耗时已完成；`DONE` 随本次 V04 本地提交生效。
- 上位决策：[ADR 0007](../adr/0007-first-cohort-observability.md)。

## 1. 阶段目标与边界

建议以 M10「首轮用户验证数据监控」推进，最终可观察结果是：给定一位测试参与者的内部用户 UUID，可以导出其第一份计划的逐步漏斗、相关生成失败与耗时、第 2—6 天学习活跃日及模型用量；给定一次异常，可以通过 release、requestId 或 Run ID 找到对应日志／Sentry／数据库记录。

IN：

1. Web、API、Worker 的统一 release 与托管 Sentry 异常采集。
2. PostgreSQL 追加型行为事件、匿名身份关联及核心漏斗埋点。
3. 计划、课程、答疑、练习的 Token／估算成本账本；保留既有笔记验收账本。
4. 四类固定 SQL、CSV 导出和一条使用合成模型的完整浏览器演练。

OUT：

- 产品分析平台、实时看板、告警机器人、完整链路追踪和生产 RUM。
- 招募／访谈表产品化、自动判断用户动机、用停留时长推断掌握度。
- 历史 Token 回填、完整模型质量评估、学习内容进入分析系统。
- 未经单独授权的生产发布、真实付费模型调用和真实测试用户数据采集。

## 2. 建议单元与学习预算

| 单元 | 一个主要目标与可观察结果 | 确认预算 | 当前状态 |
| --- | --- | --- | --- |
| V01 版本与异常关联 | 同一 commit 的 Web/API/Worker 异常按 release 可检索，requestId 与日志互通 | 2.5—3.5 小时，含 Sentry 最小入门 | `DONE`，实际约 2.5 小时 |
| V02 行为事件与匿名身份 | 访客提交经 OAuth 合并到本人；核心里程碑幂等落库，多计划和跨用户不串联 | 4—5 小时 | `DONE`，实际约 2 小时 |
| V03 全模型调用账本 | 成功、业务失败、解析失败和用量未知均有可解释的 Token／费用记录 | 3—4 小时 | `DONE`，实际约 1.5 小时 |
| V04 SQL 与测试日演练 | 四类查询输出逐用户明细，合成全链路通过隐私、幂等、故障和部署检查 | 2.5—3.5 小时 | `DONE`，定向验收与完整 Chromium 26 项通过，实际约 2 小时 |

合计确认 **12—16 小时**，包含实现、验证、导读、短复述和文档，不是完成日期承诺。每个单元只保持一个主要新概念，单元完成后再进入下一个；Sentry 账号或生产配置受阻时记录 `BLOCKED`，不假装异常监控已验收。

用户已于 2026-12-11 明确取消 V02 小手写。本阶段不新增核心手写；V01 的 Sentry 最小入门用于理解真实装配，不人为留下产品代码缺口。

## 3. 数据模型草案

### 3.1 ProductEvent

公共字段：

- `id`：UUID，兼作前端传输幂等的 `event_id`。
- `eventName`：受契约白名单约束的事件名。
- `anonymousId`：登录前匿名标识，可为空。
- `userId`：服务端确认的内部用户 UUID，可为空；浏览器提交的值不被信任。
- `planId`、`taskId`：可选业务关联；不使用 roadmap／lesson 命名。
- `appVersion`：本次写入服务的发布 commit。
- `occurredAt`：服务端业务时间或接收前端事件的服务端时间。
- `deduplicationKey`：服务端里程碑的可选唯一业务键。
- `attributes`：严格白名单 JSON，不保存内容正文。

前端重复发送同一 `event_id` 返回既有结果，不新增行。首次课程阅读、首次计划确认等业务语义使用确定性业务键或查询取首次，不能只靠前端生成新 UUID 去重。事件只追加，不通过更新旧事件修正历史。

### 3.2 AnalyticsIdentityLink

保存 `anonymousId`、`userId`、`linkedAt`。一个匿名标识只能归属一个用户，一个用户可以关联多个匿名标识。

成功登录后关联当前匿名标识并轮换 Cookie；退出或切换账号时也轮换，避免同一浏览器 A → B 后把 A 的访客事件归给 B。若匿名标识已关联其他用户，不得覆盖原关联。Worker 没有浏览器上下文时直接保存业务归属的 `userId`，不伪造匿名标识。

匿名 Cookie 与登录 Session 分离，使用随机不透明值及 Secure、HttpOnly、SameSite=Lax 等现有安全约定。匿名事件接口限制 body 大小、事件名和属性 Schema，并做基础限流；不为了限流持久化原始 IP。

### 3.3 运行与模型账本

生成失败也需要版本归属，因此新接入的 Plan／Course Run、CourseQuestion、CourseExerciseSubmission 账本需保存或可靠关联 `appVersion`，不能只给成功事件加版本。Token 账本沿用结构化 JSON，记录用量、价格快照、币种、费用和完整性；不为本轮新建通用模型调用表。

## 4. 最终事件字典草案

### 4.1 前端事件

| 事件 | 触发时机 | 业务去重 | 允许属性 |
| --- | --- | --- | --- |
| `goal_form_viewed` | 匿名用户实际看到可填写的目标表单 | 每个 anonymousId 首次 | `device`、白名单入口路由、清理后的 referrer origin、是否恢复草稿 |
| `goal_submitted` | 用户提交目标且草稿成功保存；表示提交意图，不代表服务端目标已创建 | 每次提交保留，漏斗取首次 | `device`、目标／当前基础字数、每周投入等数值元数据 |
| `course_content_viewed` | READY 课程正文在内容页签实际渲染完成 | 每个 userId + taskId 首次 | `device`；不保存正文、滚动深度或停留画像 |

`goal_submitted` 到 `learning_goal_created` 之间保留登录和再次提交的真实间隔。若实现时发现必须改变访客表单校验时机才能记录，应先单独说明产品行为变化，不为埋点静默改业务。

### 4.2 服务端事件

| 事件 | 权威触发点 | 关联与去重 |
| --- | --- | --- |
| `login_started` | GitHub 登录入口通过配置与限流检查、准备跳转时 | anonymousId + 随机 OAuth attempt 分析 ID；不保存 state |
| `login_succeeded` | User + Session 事务成功后 | userId、anonymousId、OAuth attempt 分析 ID；一次 attempt 一次 |
| `login_failed` | 已识别的登录失败终态 | anonymousId、可用的 attempt 分析 ID、固定 reason；不保存上游正文 |
| `learning_goal_created` | LearningGoal 持久化成功后 | userId + goalId；重放不新增 |
| `plan_ready` | 完整 Plan 图与 Run SUCCEEDED 原子落库成功后 | userId + planId；`plan-ready:{planId}` |
| `plan_confirmed` | DRAFT → ACTIVE 及初始任务解锁事务成功后 | userId + planId；`plan-confirmed:{planId}` |
| `course_ready` | 首个完整 CourseVersion 与生成 Run SUCCEEDED 原子落库后 | userId + planId + taskId；`course-ready:{taskId}` |
| `course_started` | Task 真正发生 READY → IN_PROGRESS；幂等读取不重复记 | userId + planId + taskId；`course-started:{taskId}` |
| `exercise_submitted` | 新 Submission + Outbox 原子受理后 | userId + planId + taskId + submissionId；每次合法提交一条 |
| `course_passed` | 验收报告 passed=true 且 Task → PASSED 的事务成功后 | userId + planId + taskId + submissionId；每任务首次通过进入漏斗 |

生成失败、生成重试、练习技术失败、练习业务未通过不另造行为事实，直接查询 GenerationRun／Submission。登录耗时由同一 attempt 的开始和成功事件计算；生成耗时由 Run 时间戳计算；练习提交次数由 Submission 计数。

## 5. 四类 SQL 的固定口径

### 5.1 `first_cohort_funnel`

输入测试参与者的内部用户 UUID 集合，输出一行一个「用户 × 第一份计划」：

- 各里程碑首次发生时间、当前最远步骤、最后事件时间、release。
- 第一份计划按 Plan 创建时间确定；首课按 Stage.position、Task.position 确定。
- 前置表单／登录事件通过匿名身份关联合并，后续事件必须属于同一计划和首课。
- 每一步转化率 = 同时具有前一步和有序本步的人数 ÷ 前一步人数。
- `dropoutClass` 分为 `TECHNICAL_FAILURE`、`EXPERIENCE_OR_MOTIVATION_REVIEW`、`DATA_INCOMPLETE`；自动查询只提供访谈分类依据，不自动断言心理动机。

同时输出原始人数和每一步时间，5 人阶段不单独用百分比排序结论。

### 5.2 `generation_run_metrics`

联合 Plan／Course GenerationRun，输出：

- userId、planId、taskId、runId、类型、状态、原始 errorCode、模型和 release。
- 排队耗时 `startedAt - queuedAt`、执行耗时 `finishedAt - startedAt`、总耗时 `finishedAt - queuedAt`。
- 固定报表保留样本数、P50、P95、最大值和每个失败 Run；原始错误码不丢失，报表再归并为超时、上游、输出、配置、中止和其他。
- 技术失败与漏斗按同一计划／课程及相关时间关联，不按“用户当天有任意失败”关联。

### 5.3 `learning_activity_days`

以 User.timezone 将 `course_content_viewed`、`exercise_submitted`、`course_passed` 转为本地学习日，输出 userId、本地日期、事件数、首次／末次学习时间和相关 planId／taskId。

Day 0 默认取第一份计划确认日；Day 2—6 出现至少一个学习事件作为首轮回访信号。SQL 保留原始时间，召回分类与外部招募表合并：

- 第 1 天统一消息作为全组共同背景记录，不自动把所有后续行为说成纯自然增长。
- 第 7 天访谈或其他个别召回之后才首次返回，标记为召回后回访，不计入 Day 2—6 自然回访。
- 不用 page_view、登录或课程 READY 本身证明主动学习。

### 5.4 `model_usage_daily`

按本地日期、release、操作类型、模型和币种汇总：

- 调用／Run 数、成功／失败数、已知 input／output／total Token、已知估算费用。
- `usageComplete=false` 或未知用量的记录数单独展示。
- 不同币种不合并求和；已知费用不能包装成完整账单。
- 笔记验收既有账本纳入报表时保留其 Run 边界，旧记录缺少 release／用量时标为未知，不回填伪造。

原始行为事件 90 天保留通过清理 SQL／运维说明执行，首轮不新增调度平台。匿名身份关联在本轮分析结束后清理。

## 6. V01 首批实现说明

### IN

- 从发布记录向 Web、API、Worker 注入同一 commit，并加入结构化日志和 Sentry release。
- Web／API／Worker 最小异常接入；Web source map 上传但不公开部署。
- Sentry context 仅包含内部用户 UUID、requestId、release 和必要运行 ID，发送前执行白名单／脱敏。
- Sentry 网络不可用时不阻塞页面、API 或 Worker；本地无 DSN 可显式禁用并记录状态。生产测试日仍把“实际收到测试异常”作为放行条件。
- 相应单元测试、部署脚本测试和容器配置检查。

### OUT

- 行为事件表、匿名身份、Token 账本、SQL 和看板。
- 性能追踪、全量 HTTP breadcrumb、学习内容、真实用户异常采集。
- 未经单独授权的正式生产发布。

### 主链路

`release.json commit → 发布环境 → Web/API/Worker release + Sentry 初始化 → 异常白名单化 → Sentry`。API 同时把 requestId 写入响应、JSON 日志和异常 context。Worker 的已分类业务失败通过 Run 查询。2026-12-18 的课程生成修复为这条链路增加了独立的已处理失败事件。

#### 课程生成失败排查

从任务详情的 `course.generationRunId` 或 `course_generation_runs.id` 取本次运行 ID。重试会创建新记录，排查旧失败要取原 ID。

1. 在 Node 项目查 `CourseGenerationFailure`，核对 `service=worker`、release 和 `generationRunId`。Worker 仅在失败或超时事务提交后尝试发送一次，竞争失效或事务回滚时跳过。进程退出、未配 DSN 或传输失败都可能导致事件缺失。
2. 用同一个 ID 查 Worker 的 `course_generation_failed` 日志。Sentry 提供错误码、模型名、可用的输出 Token 数和首条校验路径与代码。日志最多保留五条校验问题。两者均排除正文、未知字段名和原始异常。
3. 对 `MODEL_OUTPUT_INVALID` 检查 `failureType`。上游明确返回 `length` 时标记 `TRUNCATED`。原文无法按 JSON 解析时标记 `JSON_PARSE`。字段校验失败时查看 `SCHEMA_VALIDATION` 的 `validationPath` 和 `validationCode`。知识点引用越界记为 `KNOWLEDGE_REFERENCE`。解析器拒绝且无法从原文确定具体原因时记为 `PARSER_REJECTED`。

失败时仅在内存中复查模型响应。复查结果不会写入课程或触发额外模型调用。数据库保留原业务错误码与用量，历史失败无法补回诊断。可用 `pnpm exec vitest run apps/worker/test/course-generation-failure.spec.ts` 验证本地 Sentry 传输、脱敏与并发失败路径。

### 可演示验收

在测试环境分别触发一次 Web 渲染异常、API 未预期 5xx 和 Worker 未预期异常：三端显示同一 release，Web 堆栈能映射到源码，API 异常能凭 requestId 对上日志；模拟 Sentry 不可达时业务请求和 Worker 消费仍正常。业务未通过和已分类模型超时不得被报成未预期系统异常。

### 关键失败路径

- DSN 缺失或错误：本地显式禁用；测试日不予放行，但不把 Sentry 网络故障变成产品单点故障。
- source map 上传失败：构建／发布检查明确报告，不能把不可读堆栈当成已完成验收。
- context 含答案或 URL query：发送前拒绝／移除，并用测试固定验证。
- 多服务 release 不一致：发布检查失败，先修发布链路再采集测试数据。

首读入口建议为 `scripts/production-release.mjs`、`apps/web/nuxt.config.ts`、`apps/api/src/main.ts`；Worker 与结构化日志按职责补充。Sentry 最小入门先完成初始化、测试异常、release 和禁用观察，再映射到产品装配，入门时间计入 V01。

## 7. 整阶段验证与放行

- 单元：事件属性白名单、匿名身份归属／轮换、并发去重、前端发送失败不阻塞、模型用量与费用完整性。
- PostgreSQL／Redis 集成：业务事务回滚时里程碑事件也回滚；重复确认／提交不重复计数；A → B 不共享匿名历史；多计划不串首课。
- 浏览器：使用合成模型完成访客目标、登录、计划、首课、业务未通过、重答通过、刷新和第二份计划；检查真实事件行和 SQL，而不只检查页面。
- 隐私：检查数据库事件、JSON 日志和 Sentry 测试样本，不包含目标原文、答案、提问、正文、凭据或完整 query。
- 部署：Prisma、模型契约和 Compose／发布配置变化必须运行 `tests/deploy/`、相关构建和容器冒烟；本机 Docker 不可用时如实记录，并在可用 CI 环境完成，不用普通单测替代。
- 回归：按改动范围运行 `pnpm check`、相关集成和完整 Chromium；真实付费模型只用于另行授权的少量最终核对，不用付费调用替代合成故障覆盖。

真实用户放行前，四类 SQL 必须能从同一测试账号导出一致结果，且 Sentry 三端测试异常、requestId 日志关联和隐私样本检查全部通过。生产发布、真实模型调用及正式测试日均需分别确认，不随 V01 或整阶段方案批准自动执行。

## 8. V01 实施与验证记录（2026-12-12）

### 已实现

- `@sentry/node` 与 `@sentry/nuxt` 统一为 11.27.0。`packages/observability/src/sentry-privacy.ts` 以完整 dataCollection 类型关闭请求体、Cookie、URL query、AI 输入输出、数据库／队列数据、日志、指标、追踪和本地变量，发送前再移除异常原文、面包屑、request、上下文和非白名单 tag。
- `apps/api/src/instrument.ts`、`apps/worker/src/instrument.ts` 在应用模块前初始化 Node Sentry；`apps/api/src/observability/unexpected-exception.filter.ts` 只上报未预期异常和 5xx，保留 Nest 原响应。Worker 已分类模型／业务失败不额外上报。
- `apps/web/sentry.client.config.ts`、`apps/web/sentry.server.config.ts` 仅在配置 DSN 时初始化；`apps/web/app/plugins/sentry-user.client.ts` 只同步内部用户 UUID。`apps/web/app/lib/knowledge-ops-api.ts` 把响应 `x-request-id` 保留到 API 异常。
- `StructuredLogger` 增加 release。`scripts/ci-images.mjs`、`scripts/production-release.mjs` 和 Compose 将同一 commit 注入构建与三端运行时；生产 bundle 包含零字节 secret 占位文件，并显式使用 bundle 内路径。
- Web 只有 SENTRY_AUTH_TOKEN／ORG／PROJECT 三者齐全时才生成、上传并删除 source map；上传 Token 使用被 Git／Docker context 排除的 CI `.secrets/` 文件和 Docker secret。无凭据构建关闭客户端／服务端 map，不完整配置立即失败。

### 本地可观察证据

- Node 最小运行使用注入 transport，仅收到一个脱敏异常 envelope，没有进程会话、日志或指标；transport 抛错时捕获调用不抛错。隐私样本中的目标、答案、提问、GitHub 名、Cookie、query、异常原文和堆栈上下文均未进入 envelope。
- 真实 Nest HTTP 用例中，400 不产生异常事件；500 响应的 `x-request-id`、同 release 的 JSON 请求日志和 Sentry envelope 完全一致，原始异常和 query 未泄露。
- 完整 `pnpm check` 通过：87 个测试文件、782 项测试，含格式、ESLint、全 workspace/E2E 类型检查、Prisma validate。
- 完整 `pnpm build` 通过；无凭据 `.output` 中 `.map` 文件为 0。`tests/deploy/` 2 个文件 28 项、R16 PostgreSQL/Redis 集成 11 个文件 221 项、完整 Chromium 21 项均通过。Compose 静态合并配置通过，缺少 source map 三要素时按预期拒绝启动配置。
- 浏览器首次运行因 PostgreSQL/Redis 停止而在启动阶段超时，使用 `pnpm infra:up` 恢复后重跑；首轮 20/21，唯一失败为表单目标偶发清空。该条单独运行及随后完整 21 条均通过，未修改产品或测试掩盖失败；目前只记录一次时序现象，不宣称已定位或修复产品竞态。

### 托管与部署验收状态

2026-12-15，用户在自己的 Sentry 后台配置 Web／Node DSN 和本地 `v01-local-sentry` release，AI 未读取或输出具体凭据。隔离浏览器触发 `V01WebSynthetic` 后，真实 Sentry envelope 返回 HTTP 200；用户随后在 Web Issues 中确认 Issue 可见、release 正确且原始异常正文未泄露。这是浏览器异常的真实托管证据，不扩大为 source map、Nuxt 服务端、API 或 Worker 已验收。

同日，随机本地端口的合成 Nest Controller 经过正式请求日志、异常过滤器和 Node Sentry 配置触发 `V01ApiSynthetic`：HTTP 500 响应头与请求日志的 requestId 均为 `72c9183e-8ec9-4836-88e6-5720a15deab8`，release 为 `v01-local-sentry`，真实 Sentry flush 成功。该方式不给产品增加调试接口。用户随后在 Node Issues 中确认 Issue、release、`service=api`、相同 requestId 和脱敏均符合预期，API 托管关联验收通过。

随后，隔离进程只加载正式 Worker 环境／Sentry 初始化入口，不启动队列消费者；自动未处理异常捕获收到 `V01WorkerSynthetic`，release 正确且真实 Sentry flush 成功。用户随后在 Node Issues 中确认 Issue、`service=worker`、release 和脱敏均符合预期，Worker 托管异常验收通过。

工程检查点 `238bb1d48dd76dd87ed55aa92f8fb172313ba717` 已推送 main，CI 运行 [49463286057](https://github.com/Gerden31145/KnowledgeOps-Agent/actions/runs/49463286057) 的 Quality and build、Core reliability and browser flows 均成功；Verify and publish container images 在四镜像构建步骤失败。该次运行没有形成完整镜像交付或容器冒烟证据。

用户提供的首轮失败日志显示 Docker Bake 拒绝读取构建上下文外的 Runner Token 文件，并明确要求 `--allow=fs.read=/home/runner/work/_temp/sentry-auth-token`，根因是文件系统授权而不是 Sentry 上传失败。第二次 CI [49491490828](https://github.com/Gerden31145/KnowledgeOps-Agent/actions/runs/49491490828) 证明 `--allow` 不是当前 Compose build 的参数，Quality／浏览器回归仍通过。`COMPOSE_BAKE=false` 虽被本机识别，但已提示未来弃用且 daemon 不可用，未采用该绕路。

最终改为 CI 在工作区 `.secrets/sentry-auth-token` 写 0600 文件：`.gitignore` 与 `.dockerignore` 均排除该目录，文件只作为 Docker secret 使用并在结束后删除，路径位于 Compose 工作区内，不开放其他文件权限。部署脚本回归 19/19、`node --check`、相关 Prettier、Compose 静态展开及 Git ignore 检查通过。

第三次 CI [49492758038](https://github.com/Gerden31145/KnowledgeOps-Agent/actions/runs/49492758038) 首次尝试进入 `nuxt prepare` 后发现用户尚未配置上传 Token，三项配置校验按预期失败。用户创建 Organization Token 并写入 Repository Secret 后重跑失败 job；第 2 次尝试整体成功，Quality、浏览器回归、四镜像构建／容器冒烟／GHCR 发布全部通过，提交为 `634a1ee0da5728966a2f69ff0432526979f01304`。交付 artifact `container-release-634a1ee0da5728966a2f69ff0432526979f01304-49492758038-2` 存在且未过期。这证明最终 secret 路径、实际 Bake 构建、容器冒烟和镜像交付闭环，不以本机 Docker 不可用替代或阻塞 CI 证据。

用户最初在 Sentry Releases 中只看到本地 `v01-local-sentry`，没有 CI 提交；随后发现 Repository variable 拼写漏字并修正。CI 49492758038 第 3 次尝试整体成功，生成独立交付 artifact `container-release-634a1ee0da5728966a2f69ff0432526979f01304-49492758038-3`。用户确认 Sentry 已显示 release `634a1ee0da5728966a2f69ff0432526979f01304` 及对应 artifact，source map 上传位置与产物验收通过。

最终在 WSL linux/amd64 Docker 中运行 attempt 3 的精确 Web 镜像，隔离端口 13210，不切换生产。通过生产 chunk 中真实 API `request` 函数请求本地模拟 500，产生 `KnowledgeOpsApiError`，requestId 为 `v01-source-map-634a1ee`，真实 Sentry envelope 返回 HTTP 200。用户确认压缩堆栈正确还原到 `apps/web/app/lib/knowledge-ops-api.ts` 及对应行号，真实 source map 映射验收通过。测试容器与临时公开资源副本已清理，旧 CD01 容器及数据保留。生产发布包路径已经代码复核，但实际生产 bundle 打包与 VPS 部署未执行。

V01 已完成本地真实 HTTP 关联、三端装配导读和短复述，当前为 `DONE`。用户经纠正后说明：API 复用合法入站 requestId 或生成新值，将其写入响应 `x-request-id`、请求完成日志及 5xx Sentry tag；Sentry 是不参与业务决策的旁路；三端运行时用 DSN 上报，由 Sentry 服务端结合 CI 已上传的 source map 还原源码位置，生产运行时不持有上传 Token，避免扩大凭据泄露范围。用户实报累计学习投入约 2.5 小时，在 2.5—3.5 小时预算内，不计 AI 编码和 CI 等待。

V01 本地收尾提交已创建，未推送。用户随后明确授权 V02，当前状态与验证证据见第 9 节。未执行生产发布、真实付费模型调用或真实用户数据采集。V01 首读入口为 `packages/observability/src/sentry-privacy.ts`、`apps/api/src/observability/unexpected-exception.filter.ts`、`apps/web/nuxt.config.ts`；发布版本流入口为 `scripts/production-release.mjs`。

## 9. V02 实施与验证记录（2026-12-15）

### 已实现

- 新增 `product_events` 与 `analytics_identity_links` 两张 PostgreSQL 表及 `20261216090000_product_events` 迁移。事件以 UUID 主键兼作浏览器 `event_id`，可选 `deduplicationKey` 对首次确认、课程阅读、首次通过等业务事实去重；事件只追加，历史匿名事件不回填。本地开发库和独立 E2E 库均已通过 `prisma migrate deploy` 应用迁移。
- `packages/contracts/src/http/product-event.ts` 用 discriminated union 只接受三类前端事实及各自严格属性；完整 referrer URL、任意路由、正文、Cookie、浏览器声明的 userId／planId 和服务端事件名均被拒绝。`packages/database/src/product-events.ts` 提供同事务追加和身份关联，关联冲突不覆盖旧值。
- API 的匿名 Cookie 与 Session／OAuth Cookie 分离，使用 43 字符随机不透明值、HttpOnly、SameSite=Lax、生产 Secure 和 90 天 Max-Age。OAuth 开始保存随机 attemptId 并记录开始事件；成功时 User、Session、身份关联和成功事件同事务提交，随后轮换匿名 Cookie；退出也轮换。匿名标识已属于 A 时，登录或识别为 B 不会改写 A 的关联或历史事件。
- `learning_goal_created`、`plan_confirmed`、`course_started`、`exercise_submitted` 跟 API 权威事务写入；`plan_ready`、`course_ready`、`course_passed` 跟 Worker 原子成功事务写入。`login_started/succeeded/failed` 由 API 记录，事件不保存 state、code、Token、GitHub 正文或上游异常正文。业务未通过和重复终态 Worker 消费不产生 `course_passed`。
- Web 在确认匿名且目标表单可见后记录 `goal_form_viewed`，草稿保存成功／已登录输入校验通过后记录 `goal_submitted`，READY 课程正文在内容页签完成渲染后记录 `course_content_viewed`。目标正文不进入请求，只有字数、设备、每周分钟等白名单元数据。发送有 3 秒上限，网络、HTTP 和响应契约失败均返回 false，不阻塞业务。课程阅读由服务端按 userId + taskId 去重，刷新和切换页签不增加事件行。
- 浏览器事件接口沿用现有 Origin 写请求校验与 100kb JSON 上限，增加每地址每分钟 60 次的内存限流；不持久化 IP。课程阅读由 API 根据 Session 和 taskId 查询真实 planId／userId，浏览器不能跨账号指定归属。

### 验证证据

- V02 PostgreSQL 定向集成：5 个文件、32 项通过。覆盖 OAuth 开始／成功／失败与身份关联轮换、LearningGoal 成功事件及隐私、重复 event_id、同匿名 ID 首次表单去重、A/B 身份冲突不覆盖、多计划课程归属、跨用户 404、课程刷新去重、重复确认／开始／Worker 终态、练习提交与重答通过、业务未通过无通过事件，以及事件写失败回滚 LearningGoal 和 User。
- 完整 `pnpm check` 通过：格式、ESLint、全 workspace／E2E 类型检查、Prisma validate、89 个测试文件共 790 项测试，其中 `tests/deploy/` 28 项通过。完整 `pnpm build` 通过；无 Sentry 上传凭据时仍按 V01 约定关闭 source map，不构成 V02 回归。
- 独立 Chromium 23 项全部通过，包含新增的“埋点请求失败仍保存草稿并进入登录”和“课程正文真实渲染、刷新、页签切换及跨账号均只保留本人一条事件”。未调用真实付费模型。
- WSL Docker Compose 按项目既有三文件入口，以合成 `APP_VERSION=v02-local` 执行 `config --quiet` 通过。首次省略 APP_VERSION 和第二次漏掉基础 Compose 文件的调用分别按配置契约失败，未修改文件绕过；最终以文档标准命令通过。
- 实现提交 `41ea5bd` 推送后，GitHub Actions [CI 49555985486](https://github.com/Gerden31145/KnowledgeOps-Agent/actions/runs/49555985486) 整体成功。Quality and build、Core reliability and browser flows、Verify and publish container images 三个 job 均为 success；容器 job 的“Build the four application images with scoped remote caches”和“Verify migration, HTTP, queue consumption and persisted data”步骤均成功，补齐 V02 新迁移的四镜像构建与容器冒烟证据。

### 学习结论与最终边界

V02 导读理解确认和短复述已完成，无手写关卡。用户能说明前端 `eventId`、服务端业务去重、匿名 Cookie 关联，以及前端失败不阻塞与关键服务端事件同事务回滚的区别；复述后进一步校准了匿名 Cookie 是轮换而非取消、旧关联保留且历史不回填，以及 API／Worker 都会生成业务去重键。课程浏览改成每次计数的最小修改与定向测试已给参考。用户实报累计学习投入约 2 小时，低于 4—5 小时预算，不据此扩大范围。

V02 为 `DONE`。90 天清理 SQL／运维说明、四类分析 SQL 和完整测试日演练属于 V04，Token 账本属于 V03；两者均未启动，需要分别完成首次范围讲解与实现授权。未执行生产发布、真实测试用户采集或真实付费模型调用。


## 10. V03 实施与验证记录（2026-12-16）

### 已实现

- `packages/agent-core/src/models/model-usage.ts` 统一读取 LangChain 原始响应的数字型 `usage_metadata`，提供 `ModelCallResponse<T>`。四类业务包装在候选校验前回调用量；真实适配器的解析、截断错误也携带 usage，旧测试替身仍可只返回候选结果。笔记／追问／回答验收复用同一读取入口，原有预算与账本不变。
- 模型目录支持可选 `pricing`，包含 CNY/USD 和每百万 Token 的输入／输出微货币价格。计划、课程、答疑和练习分别在各自创建／重试时读取当时目录并冻结 `pricing_snapshot`，较晚调用不沿用父 Run 的旧价；后续改价不会改变既有执行的价格。
- `apps/worker/src/model-accounting.ts` 保存 `usage`、`pricing`、`costMicrounits`、`usageComplete` 和 warnings。费用使用整数与 BigInt 计算，沿用笔记账本的微货币向上取整语义；缺少用量、价格或发生溢出时费用为 null，不把未知写成零。只有用量、价格与费用均已知时 `usageComplete=true`。
- `20261216120000_model_usage_accounting` 为四类执行记录增加账本与版本，并为 Plan／Course GenerationRun 增加价格快照；`20261216123000_execution_pricing_snapshots` 再为答疑和练习增加各自的价格快照。全部可空，历史记录不回填；未新增通用模型调用表或队列。本地开发库已成功应用第 25 个迁移，独立 E2E 库在浏览器回归中应用同一组迁移。
- 四类处理器在成功、业务未通过、模型输出无效、上游失败等终态写入账本；练习 `passed=false` 仍保留调用成本。Worker 在实际执行终态写入 `app_version`，保留原有版本栅栏、截止时间和业务状态规则。

### 验证证据

- `pnpm test:integration:v03`：4 个文件、24 项通过。覆盖价格快照从 API 到 Worker、计划与课程使用不同价格、课程与答疑／练习使用不同价格、四类成功账本、业务未通过仍计费、解析失败保留用量、上游失败用量未知、重复终态和版本冲突。
- 完整 `pnpm check` 通过：格式、ESLint、全 workspace／E2E 类型检查、Prisma validate、90 个测试文件共 793 项测试，其中 `tests/deploy/` 28 项通过。完整 `pnpm build` 通过；未配置 Sentry 上传凭据时沿用 V01 的 source map 关闭行为。
- 完整 Chromium 23 项通过，独立 E2E 数据库成功应用新迁移，未调用真实付费模型。
- WSL Docker Compose 以 `APP_VERSION=v03-local` 执行标准 `config --quiet` 通过。
- 实现提交 `506eed8` 推送后，GitHub Actions [CI 49708792076](https://github.com/Gerden31145/KnowledgeOps-Agent/actions/runs/49708792076) 整体成功。Quality and build、Core reliability and browser flows、Verify and publish container images 三个 job 均为 success；容器 job 的四镜像构建以及“Verify migration, HTTP, queue consumption and persisted data”步骤均成功，补齐 V03 新迁移的容器冒烟证据。

### 学习结论与最终边界

V03 导读理解确认和短复述已完成，无手写关卡。用户能说明供应商 usage 经适配器交给 Worker 并写入对应执行记录、用量与业务结果分离，以及上游无响应不能记零；复述后校准了各执行创建／重试时先读取当时目录并写入快照、Worker 后续读取的时机，并补充 `buildModelAccounting` 与 `apps/worker/test/model-accounting.spec.ts` 的定向验证入口。用户实报累计学习投入约 1.5 小时，低于 3—4 小时预算，不据此扩大范围。

V03 为 `DONE`。四类固定 SQL／CSV 与完整测试日演练属于 V04，尚未启动，需要先完成范围讲解与首次实现授权。未执行生产发布、真实测试用户采集或真实付费模型调用。


## 11. V04 实施与验证记录（2026-12-16）

### 已实现

- `scripts/first-cohort/` 提供四类固定 SQL。`first_cohort_funnel` 同时输出逐用户首份计划明细与相邻步骤人数／转化率，只串联首课、有序里程碑和同一计划／课程的技术失败；`generation_failures` 保留逐 Run 原始错误码、排队／执行／总耗时及 ALL／分类样本数、P50、P95、最大值。
- `learning_activity_days` 只统计正文阅读、练习提交和课程通过，按用户时区、当地日期、planId、taskId 分组；Day 2—6 只标为需要外部召回时间表复核的候选，不自动断言自然回访。`model_usage_daily` 覆盖四类新账本及笔记／回答旧账本，按日期、release、操作、模型和币种汇总，未知用量与 incomplete 单独计数，已知费用明确不是完整账单。
- `scripts/first-cohort-report.ts` 使用只读事务、参数绑定和 15 秒超时执行 SQL，导出 UTF-8 BOM、CRLF、公式转义的 CSV；空结果仍保留数据库字段表头，默认写入 Git 忽略的 `test-results/first-cohort/`。`scripts/first-cohort-cleanup.ts` 默认预演并回滚，实际删除必须同时提供 `--execute` 和明确删除确认；只有显式提供本轮分析结束时间才清理不再关联保留事件的匿名身份。
- [固定报表与保留期运维手册](first-cohort-report-runbook.md)说明参数、逐报表口径、只读账号、CSV 隐私、90 天清理和测试日命令。未新增数据表、看板、调度平台或生产发布。
- `tests/e2e/first-cohort-observability.e2e.ts` 使用真实页面、API、队列和合成 Worker，覆盖访客目标、登录开始与合成身份关联、计划输出失败与重试、课程输出失败与重试、正文阅读、练习技术失败、业务未通过、最终通过、刷新和第二份计划；随后查询真实 SQL 并实际调用 CLI 导出四份 CSV，检查私密目标与回答未进入事件或导出。OAuth 上游交换仍由 V02 合成集成覆盖，不访问真实 GitHub 或付费模型。
- 用户在导读中指出原 CLI 无法读取生产数据，并确认采用独立一次性镜像。`deploy/report/` 将既有脚本编译为最小生产包，`deploy/Dockerfile` 输出第五个 `report` 目标；运行时不含 pnpm 或应用密钥，默认强制数据库角色只读，只挂载受限 CSV 目录。清理必须显式切换入口和独立 `CLEANUP_DATABASE_URL`。
- CI／发布记录升级为 `schemaVersion=2`，五个镜像共同构建、记录摘要和发布；历史 `schemaVersion=1` 四镜像记录保留兼容回滚。CI 冒烟增加只读角色和真实 CSV 导出，生产预检执行 `report --check`。`scripts/first-cohort-production.mjs` 从当前成功版本选择固定报表镜像，以一次性 `docker run` 导出，避免把数据库密码放进命令参数或把生产 `.env` 下载到分析电脑。

### 验证证据

- `pnpm test:integration:v04`：1 个文件、5 项通过。覆盖首计划隔离、技术失败关联、原始错误和耗时／分位数、用户时区与 Day 2—6、CNY／USD 分行、旧账本 UNKNOWN、清理预演回滚和分析结束后的关联清理。时间敏感夹具由 PostgreSQL 直接写入，避免 Windows 本地时区影响；测试使用独立 E2E 库。独立镜像增补后再次通过。
- CSV 契约 4 项通过，覆盖时间／JSON／空值、空结果表头、公式转义和 UUID／时间参数。独立镜像增补后的最终 `pnpm check` 通过：92 个测试文件、801 项测试，包含格式、ESLint、全 workspace／E2E 类型检查、Prisma validate 和 `tests/deploy/` 32 项；新增覆盖五镜像记录、旧记录回滚、报表凭据隔离和一次性容器参数。`pnpm build` 通过；使用示例合成配置的 WSL Compose 静态检查通过。
- V04 定向 Chromium 多次通过，最终一次为 22.7 秒，真实生成四个 CSV 并完成隐私断言。此前完整 Chromium 两次均为 23/24：唯一失败是既有 `course-generation.e2e.ts` 在“确认并开始”前等待超时；单独重跑通过。独立调查与修正后的最终结果见下节。
- 用户启动 Docker daemon 后，隔离项目 `knowledgeops-v04-report` 的报表镜像构建成功。首次外部 `docker/dockerfile:1` 前端解析超时后，改用当前 BuildKit 内置前端，既有 cache／secret 挂载和完整镜像构建均通过；最终镜像以 `node` 用户运行，无 pnpm，包含编译脚本和 SQL。
- 隔离 PostgreSQL 成功应用全部 25 个迁移。默认只读角色通过 `report --check`，实际导出首计划漏斗 CSV：1 行指定合成用户明细、12 行步骤汇总，保留空里程碑，不含 GitHub 用户名。换成应用读写角色后 `--check` 按预期拒绝；一次性容器自动删除。随后已清理该隔离项目的容器、网络、临时数据卷和演练文件。
- 实现提交 `8503a74d2daf6208a34a370d707eea1bd4210c14` 推送后，GitHub Actions [CI 49753240223](https://github.com/Gerden31145/KnowledgeOps-Agent/actions/runs/49753240223) attempt 1 为 completed／success，Quality and build、Core reliability and browser flows、Verify and publish container images 三个 job 全部成功，补齐五镜像构建、迁移、HTTP、队列消费、持久化数据与报表 CSV 的远端容器冒烟证据。交付 artifact `container-release-8503a74d2daf6208a34a370d707eea1bd4210c14-49753240223-1` 存在且未过期，大小 1552 字节，artifact digest 为 `sha256:d3ec8a04cf3c05a16e926efce2d419e69c5e194b37350619faaa24cd7cb02d13`。公开 API 的 artifact 下载和 job 日志分别返回 404／403，因此未独立读取 release JSON 内容，不把 artifact 元数据冒充为人工核对五镜像字段的证据。
- 2026-12-16 用户明确授权生产只读角色准备和当前版本发布。VPS 现场生成独立密码并创建 `knowledgeops_report`，只允许登录和 `SELECT`，无建库／建角色权限且 `default_transaction_read_only=on`；密码未输出到聊天或 CI。发布 [check 49756960388](https://github.com/Gerden31145/KnowledgeOps-Agent/actions/runs/49756960388) 与 [deploy 49758212543](https://github.com/Gerden31145/KnowledgeOps-Agent/actions/runs/49758212543) 均成功，deploymentId=`deploy-49758212543-1`，status=`SUCCEEDED`、stage=`complete`，当前 `current.json` 固定五个镜像摘要。备份、迁移、应用启动和激活由发布脚本完成，维护标记已解除。API／Web／Worker 与 PostgreSQL／Redis 正常，本机及 VPS 域名 API readiness 通过，公网主页 302、未登录会话 401；公网 `/health/ready` 403 符合仅本机可访问的既有 Nginx 规则。生产一次性报表容器再次返回 `first-cohort-report-database-ready`，未导出真实用户 CSV、未执行清理。

## 12. 独立课程表单时序调查与修正（2026-12-16）

用户明确授权修复既有 Chromium 红色边界。旧 trace 能证明目标输入与较晚模型目录响应在时间上接近，但代码检查确认模型 watcher 只设置 `form.modelId`，没有清除 `form.title` 的赋值，不能把时间相关直接当成产品因果关系。

新增 `tests/e2e/plan-form-timing.e2e.ts` 两项真实浏览器覆盖：模型响应预先取好、在目标 `fill` 进行中 5ms 立即返回并施加 4 倍 CPU 降速；以及 SSR 输入框可见后会话与模型目录尚未完成时输入。两项在未改产品代码时均通过，原始课程场景连续 8 次也完成业务路径。一次重复运行的 trace 文件冲突来自调查期间误并行启动 Playwright，不是产品失败；后续不再并行启动独占套件。

证据未证明需要产品代码修复，因此 `tests/e2e/course-generation.e2e.ts` 只补充“先等待模型目录就绪再填写目标”的同步条件，消除原用例对请求时序的隐式依赖；新增两个时序用例保留真实输入行为回归，不用等待条件掩盖晚响应。最终定向 3 项通过，完整 Chromium **26/26 通过**，`pnpm check` 再次以 **92 文件、801 项**通过。本次关闭的是测试同步红色边界，不宣称修复了一个未复现的产品缺陷。

### 学习结论与当前边界

V04 无新增手写。用户已确认理解生产执行链路并完成短复述：能正确说明生产服务器上的脚本触发一次性容器、CSV 受控保存后通过 SSH/SCP 下载。复述中先把模型账本说成独立 JSON 并上传 Sentry，已校准为 PostgreSQL 各 Run／Submission 的 JSON 字段，V04 不上传 Sentry；清理权限和最小验证最初不清楚，随后补充了只读角色、独立 `CLEANUP_DATABASE_URL`、默认回滚、显式执行确认、`--analysis-ended` 以及 `pnpm test:integration:v04`／CSV 契约命令。用户确认已理解，实报 V04 累计约 2 小时，低于 2.5—3.5 小时预算，不据此扩大范围。

V04 为 `DONE`。实现、完整质量检查、生产构建、本机隔离容器演练、完整 Chromium、远端 CI、导读与短复述均已完成，实现提交和生产发布均已完成。真实测试用户数据采集、真实付费模型调用、生产 CSV 导出和清理未由本次发布执行，后续分别授权。

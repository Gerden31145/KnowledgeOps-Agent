<script setup lang="ts">
import {
  submitCourseExerciseInputSchema,
  type CourseExerciseSubmission,
  type CourseExerciseSubmissionHistoryResponse,
  type PublicExerciseSet,
  type SubmitCourseExerciseInput,
} from '@knowledgeops/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, onMounted, ref, watch } from 'vue'

import { useCourseApi } from '../composables/use-course-api'
import { useSessionUser } from '../composables/use-session-user'
import { courseQueryKeys } from '../lib/course-query-keys'
import { isTransientReadError } from '../lib/verification-polling'

const props = defineProps<{
  taskId: string
  taskVersion: number
  visible: boolean
  readOnly?: boolean
  exercises: PublicExerciseSet
}>()
const emit = defineEmits<{ settled: [] }>()
const api = useCourseApi()
const queryClient = useQueryClient()
const user = useSessionUser()
const selected = ref<Record<string, string>>({})
const followUpAnswer = ref('')
const skipFollowUp = ref(false)
const retrying = ref(false)
const lastAttempt = ref<SubmitCourseExerciseInput | null>(null)
const storageIssue = ref('')
const validationIssue = ref('')
const storageKey = computed(() => {
  const userId = user.value?.id
  return userId ? `knowledgeops:course-exercise-command:v1:${userId}:${props.taskId}` : null
})
const history = useQuery({
  queryKey: computed(() => courseQueryKeys.courseExercises(props.taskId)),
  queryFn: ({ signal }) => api.getCourseExerciseSubmissions(props.taskId, signal),
  enabled: computed(() => props.visible),
  staleTime: 0,
  refetchInterval: false,
  refetchIntervalInBackground: false,
})
const latest = computed(() => history.data.value?.submissions[0] ?? null)
const followUpReference = computed(() =>
  latest.value?.report?.passed ? history.data.value?.followUpReference : undefined,
)
const active = computed(
  () => latest.value?.status === 'QUEUED' || latest.value?.status === 'RUNNING',
)
const activeQuery = useQuery({
  queryKey: computed(() => courseQueryKeys.courseExerciseActive(props.taskId)),
  queryFn: ({ signal }) => api.getActiveCourseExerciseSubmission(props.taskId, signal),
  enabled: computed(() => props.visible && history.isSuccess.value && active.value),
  staleTime: 0,
  retry: false,
  refetchInterval: (query) => {
    if (query.state.error) return isTransientReadError(query.state.error) ? 1_000 : false
    return query.state.data ? 1_000 : false
  },
  refetchIntervalInBackground: false,
})
// 跳过点评时，首次查询就可能返回 null。以最新提交记录为准，旧轮询缓存不能遮住报告。
watch(
  () => activeQuery.dataUpdatedAt.value,
  async () => {
    if (active.value && activeQuery.data.value === null) {
      await queryClient.invalidateQueries({
        queryKey: courseQueryKeys.courseExercises(props.taskId),
        exact: true,
      })
    }
  },
)
const showForm = computed(
  () => !props.readOnly && (retrying.value || (!active.value && !latest.value?.report)),
)
const failureMessage = computed(() => {
  if (latest.value?.errorCode === 'EXECUTION_CONTEXT_CHANGED')
    return '课程状态已变化，请刷新页面后恢复最新练习状态。'
  if (latest.value?.errorCode === 'RUN_DEADLINE_EXCEEDED')
    return '本次验收超时，答案已保留，可直接重试提交。'
  return '练习验收暂时未完成，答案已保留，可直接重试提交。'
})

function clearAttempt() {
  lastAttempt.value = null
  const key = storageKey.value
  if (!key) return
  try {
    window.sessionStorage.removeItem(key)
    storageIssue.value = ''
  } catch {
    storageIssue.value = '浏览器无法更新本地练习记录，请检查存储设置。'
  }
}

const submit = useMutation({
  mutationFn: (input: SubmitCourseExerciseInput) => api.submitCourseExercise(props.taskId, input),
  onSuccess: async (submission) => {
    retrying.value = false
    clearAttempt()
    const queryKey = courseQueryKeys.courseExercises(props.taskId)
    if (submission.status === 'QUEUED' || submission.status === 'RUNNING') {
      queryClient.setQueryData<CourseExerciseSubmissionHistoryResponse>(queryKey, (previous) => ({
        submissions: [
          submission,
          ...(previous?.submissions ?? []).filter((item) => item.id !== submission.id),
        ].slice(0, 20),
      }))
    } else {
      // 重放同一个请求时，服务端可能直接返回终态。
      await queryClient.invalidateQueries({ queryKey, exact: true })
      emit('settled')
    }
  },
  onError: async () => {
    await queryClient.invalidateQueries({
      queryKey: courseQueryKeys.courseExercises(props.taskId),
    })
  },
})

function restoreAnswers(submission: CourseExerciseSubmission) {
  selected.value = Object.fromEntries(
    submission.answers.multipleChoiceAnswers.map((answer) => [answer.questionId, answer.optionId]),
  )
  followUpAnswer.value = submission.answers.followUpAnswer
  skipFollowUp.value = !submission.answers.followUpAnswer
}

function retry() {
  selected.value = {}
  followUpAnswer.value = ''
  skipFollowUp.value = false
  retrying.value = true
  validationIssue.value = ''
  submit.reset()
}

async function submitAnswers() {
  if (submit.isPending.value || active.value) return
  validationIssue.value = ''
  const inputWithoutId = {
    expectedTaskVersion: props.taskVersion,
    multipleChoiceAnswers: props.exercises.multipleChoice.map((question) => ({
      questionId: question.id,
      optionId: selected.value[question.id] ?? '',
    })),
    followUpAnswer: skipFollowUp.value ? '' : followUpAnswer.value.trim(),
  }
  if (inputWithoutId.multipleChoiceAnswers.some((answer) => !answer.optionId)) {
    validationIssue.value = '请完成全部 4 道选择题。'
    return
  }
  const previous = lastAttempt.value
  const previousInput = previous
    ? {
        expectedTaskVersion: previous.expectedTaskVersion,
        multipleChoiceAnswers: previous.multipleChoiceAnswers,
        followUpAnswer: previous.followUpAnswer,
      }
    : null
  const input = {
    ...inputWithoutId,
    requestId:
      previous && JSON.stringify(previousInput) === JSON.stringify(inputWithoutId)
        ? previous.requestId
        : crypto.randomUUID(),
  }
  const parsed = submitCourseExerciseInputSchema.safeParse(input)
  if (!parsed.success) {
    validationIssue.value = parsed.error.issues.some((issue) => issue.path[0] === 'followUpAnswer')
      ? '开放追问可留空，作答时请填写 2 至 8000 个字符。'
      : '练习答案不完整，请检查后重试。'
    return
  }
  const key = storageKey.value
  if (!key) {
    storageIssue.value = '无法确认当前用户，本次练习尚未提交。请重新登录后再试。'
    return
  }
  try {
    window.sessionStorage.setItem(key, JSON.stringify(parsed.data))
    storageIssue.value = ''
  } catch {
    storageIssue.value = '浏览器无法保存提交记录，本次尚未发送。请检查存储设置后再试。'
    return
  }
  lastAttempt.value = parsed.data
  await submit.mutateAsync(parsed.data).catch(() => undefined)
}

function outcomeLabel(outcome: string) {
  if (outcome === 'PASSED') return '通过'
  if (outcome === 'FAILED') return '需要修正'
  return '证据不足'
}

function optionText(questionId: string, optionId: string) {
  const question = props.exercises.multipleChoice.find((item) => item.id === questionId)
  return question?.options.find((option) => option.id === optionId)?.text ?? optionId
}

watch(
  () => latest.value,
  (current, previous) => {
    if (
      current &&
      previous &&
      (previous.status === 'QUEUED' || previous.status === 'RUNNING') &&
      (current.status === 'SUCCEEDED' || current.status === 'FAILED')
    )
      emit('settled')
    if (current && !current.report && !active.value && !lastAttempt.value) restoreAnswers(current)
  },
)
onMounted(() => {
  const key = storageKey.value
  if (!key) return
  try {
    const raw = window.sessionStorage.getItem(key)
    if (!raw) return
    const restored = submitCourseExerciseInputSchema.parse(JSON.parse(raw))
    if (restored.expectedTaskVersion !== props.taskVersion) {
      clearAttempt()
      return
    }
    lastAttempt.value = restored
    selected.value = Object.fromEntries(
      restored.multipleChoiceAnswers.map((answer) => [answer.questionId, answer.optionId]),
    )
    followUpAnswer.value = restored.followUpAnswer
    skipFollowUp.value = !restored.followUpAnswer
    retrying.value = true
  } catch {
    lastAttempt.value = null
    storageIssue.value = '本地练习提交记录不可用，请重新作答。'
  }
})
</script>

<template>
  <section
    class="min-w-0 scroll-mt-14 lg:border lg:border-hairline-strong lg:bg-surface-soft lg:p-5"
    aria-labelledby="exercise-title"
  >
    <p class="hidden font-mono text-caption tracking-label text-muted uppercase lg:block">
      COURSE PRACTICE
    </p>
    <h2 id="exercise-title" class="mt-2 text-section-title font-medium max-lg:sr-only">
      练习与验收
    </h2>
    <p class="mt-2 hidden text-base text-body lg:block">
      4 道选择题必答，至少答对 3 道即可通过。开放追问选做，AI
      点评不影响验收。即使跳过，通过课程后也能查看参考答案。
    </p>

    <p v-if="history.isPending.value" class="mt-5 text-base text-muted">正在恢复练习记录…</p>
    <div v-else-if="history.isError.value" class="mt-5 text-base text-warning">
      <p>练习记录暂时读取失败。</p>
      <button class="action-button mt-2" type="button" @click="history.refetch()">重新读取</button>
    </div>

    <template v-else>
      <div v-if="active" class="mt-5 border-l-2 border-link pl-4" role="status">
        <p class="text-base font-medium text-ink">正在验收本次练习<AnimatedEllipsis /></p>
        <p v-if="latest?.answers.followUpAnswer" class="mt-1 text-base text-muted">
          AI 正在点评你的回答。
        </p>
      </div>

      <div
        v-if="latest?.status === 'FAILED' && !retrying"
        class="mt-5 text-base text-warning"
        role="alert"
      >
        {{ failureMessage }}
      </div>

      <div v-if="latest?.report && !active && !retrying" class="mt-5" data-testid="exercise-report">
        <p class="text-base font-medium text-ink">
          选择题 {{ latest.report.correctCount }}/4 ·
          {{ latest.report.passed ? '课程通过' : '尚需修订' }}
        </p>
        <p
          v-if="!latest.report.passed && latest.report.correctCount >= 3"
          class="mt-1 text-sm text-muted"
        >
          此次提交按旧规则验收，当时还需通过开放追问。重新作答时只看选择题成绩。
        </p>
        <nav class="mt-4 flex gap-3 lg:hidden" aria-label="查看各题结果">
          <a
            v-for="(result, index) in latest.report.multipleChoice"
            :key="result.questionId"
            :href="`#exercise-result-${index}`"
            :aria-label="`第 ${index + 1} 题，${result.correct ? '正确' : '错误'}`"
            class="flex size-11 items-center justify-center rounded-full border text-sm focus-visible:outline-2 focus-visible:outline-link"
            :class="result.correct ? 'text-success' : 'text-error'"
          >
            {{ index + 1 }} {{ result.correct ? '✓' : '×' }}
          </a>
        </nav>
        <div class="mt-4 space-y-4">
          <article
            v-for="(result, index) in latest.report.multipleChoice"
            :id="`exercise-result-${index}`"
            :key="`${latest.id}:${result.questionId}`"
            class="scroll-mt-14 border-t border-hairline pt-4 wrap-anywhere"
          >
            <h3 class="mb-2 text-sm text-muted">第 {{ index + 1 }} 题</h3>
            <CourseRichText
              :text="
                exercises.multipleChoice.find((question) => question.id === result.questionId)
                  ?.prompt ?? ''
              "
              class="text-base font-medium [&>p]:text-ink"
            />
            <div
              class="mt-2 text-base font-medium"
              :class="result.correct ? 'text-success' : 'text-error'"
            >
              {{ result.correct ? '回答正确' : '回答错误' }}
              <CourseRichText :text="optionText(result.questionId, result.selectedOptionId)" />
            </div>
            <details class="group mt-2">
              <summary
                class="min-h-11 w-fit cursor-pointer py-3 text-sm text-link focus-visible:outline-2 focus-visible:outline-link"
              >
                <span class="sr-only">第 {{ index + 1 }} 题</span>
                <span class="group-open:hidden">查看解析</span>
                <span class="hidden group-open:inline">收起解析</span>
              </summary>
              <CourseRichText :text="result.explanation" class="text-base leading-7" />
            </details>
          </article>
        </div>
        <div class="mt-5 border-t border-hairline pt-4">
          <p class="text-base font-medium text-ink">{{ exercises.followUp.prompt }}</p>
          <template v-if="latest.answers.followUpAnswer">
            <h3 class="mt-4 text-base font-medium text-ink">你的回答</h3>
            <p class="mt-2 whitespace-pre-wrap wrap-anywhere text-base text-body">
              {{ latest.answers.followUpAnswer }}
            </p>
          </template>
        </div>
        <div v-if="latest.report.followUp" class="mt-4">
          <p class="text-base font-medium text-ink">
            开放追问：{{ outcomeLabel(latest.report.followUp.outcome) }}
          </p>
          <p class="mt-2 whitespace-pre-line text-base text-body">
            {{ latest.report.followUp.rationale }}
          </p>
          <ul
            v-if="latest.report.followUp.suggestions.length"
            class="mt-2 list-disc pl-5 text-base text-body"
          >
            <li v-for="suggestion in latest.report.followUp.suggestions" :key="suggestion">
              {{ suggestion }}
            </li>
          </ul>
        </div>
        <p v-else class="mt-2 text-base text-muted">
          {{
            latest.answers.followUpAnswer ? '开放追问：暂时无法生成点评。' : '开放追问：已跳过。'
          }}
        </p>
        <div v-if="followUpReference" class="mt-5 border-t border-hairline pt-4">
          <template v-if="'answer' in followUpReference">
            <h3 class="text-base font-medium text-ink">参考答案</h3>
            <CourseRichText :text="followUpReference.answer" class="mt-2 wrap-anywhere text-base" />
          </template>
          <template v-else>
            <h3 class="text-base font-medium text-ink">参考要点</h3>
            <p class="mt-1 text-sm text-muted">这道旧版练习仅保存了作答要点。</p>
            <ul class="mt-2 list-disc pl-5 text-base text-body">
              <li v-for="(point, index) in followUpReference.points" :key="index">{{ point }}</li>
            </ul>
          </template>
        </div>
        <button
          v-if="!readOnly && !latest.report.passed"
          class="action-button mt-5 border-ink"
          type="button"
          @click="retry"
        >
          重新作答
        </button>
      </div>

      <form v-if="showForm && !active" class="lg:mt-5" @submit.prevent="submitAnswers">
        <CourseExerciseQuestions
          :key="taskId"
          v-model="selected"
          :questions="exercises.multipleChoice"
          :disabled="submit.isPending.value"
        >
          <div class="mt-4 flex flex-wrap items-center justify-between gap-x-4">
            <p id="follow-up-hint" class="text-sm text-muted">开放追问（选做）</p>
            <label class="flex min-h-11 cursor-pointer items-center gap-2 text-base text-body">
              <input
                v-model="skipFollowUp"
                type="checkbox"
                :disabled="submit.isPending.value"
                @change="validationIssue = ''"
              />
              跳过本题
            </label>
          </div>
          <label for="follow-up-answer" class="mt-1 block text-base font-medium text-ink">{{
            exercises.followUp.prompt
          }}</label>
          <p v-if="skipFollowUp" class="mt-2 text-sm text-muted">
            本次只提交选择题。取消勾选可继续作答。
          </p>
          <textarea
            v-show="!skipFollowUp"
            id="follow-up-answer"
            v-model="followUpAnswer"
            aria-describedby="follow-up-hint"
            class="mt-2 min-h-32 w-full resize-y border border-hairline-strong bg-transparent p-3 text-base text-ink outline-none focus:border-link"
            maxlength="8000"
            :disabled="skipFollowUp || submit.isPending.value"
          />
          <p v-if="storageIssue" class="mt-2 text-sm text-warning" role="alert">
            {{ storageIssue }}
          </p>
          <p
            v-if="validationIssue || submit.error.value"
            class="mt-2 text-sm text-warning"
            role="alert"
          >
            {{ validationIssue || submit.error.value?.message }}
          </p>
          <button
            class="action-button mt-4 w-full border-ink"
            type="submit"
            :disabled="submit.isPending.value"
          >
            {{
              submit.isPending.value ? '正在提交…' : submit.error.value ? '重试提交' : '提交练习'
            }}
          </button>
        </CourseExerciseQuestions>
      </form>
    </template>
  </section>
</template>

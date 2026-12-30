import { continuousBaselineRequest, courseBaselineCases } from './m11-course-baseline.js'
import { beyondScope, searchDraft, wrongCode, wrongHistory } from './m12-course-review.js'

// Each variant changes only the task and its matching teaching objective.
const variations = {
  search: [
    '模拟 iPhone 请求在输入 iPad 后、下一次 300ms 防抖触发前返回，验证过期结果不会写入。',
    '模拟先搜 iPhone 再搜 iPad，旧请求最后失败，验证新结果、错误提示和加载状态都不受影响。',
  ],
  switch: [
    '用创建订单的例子验证 400 不重试、503 最多重试两次，同一次下单始终复用同一个幂等键。',
    '模拟订单已创建但响应丢失，区分原操作重试与另一笔相同商品的新订单，解释服务端如何去重。',
  ],
  principle: [
    '用嵌套微任务和两个定时器验证日志先后，说明微任务清空后浏览器何时有机会渲染。',
    '用最小实验比较 Promise、requestAnimationFrame 和零延迟定时器，区分确定的顺序与受帧时机影响的顺序。',
  ],
  branch: [
    '模拟动态请求在 100ms 失败、资料请求在 500ms 成功，验证聚合拒绝后仍可得到资料并显示。',
    '先让资料成功、动态失败，再反过来。验证两次都能分别展示可用结果和失败提示，说明是否发生取消。',
  ],
}

export const evaluationInputs = courseBaselineCases.flatMap((sample) =>
  [sample.request.course.description, ...variations[sample.id]].map((description, variant) => {
    const request = structuredClone(continuousBaselineRequest(sample))
    request.course.description = description
    request.context!.teachingPlan!.expectedResult = description
    return { id: sample.id, variant, request }
  }),
)

// These are known-answer probes. Never include their labels in the model payload.
export const evaluationProbes = {
  clean: searchDraft,
  code: wrongCode,
  history: wrongHistory,
  scope: beyondScope,
}

// Q11 keeps S1–S4 unchanged. S6 contains two errors so both locations must be checked.
const summary = structuredClone(searchDraft)
summary.teachingSummary.progress = '序号检查会取消已经发出的旧网络请求。'
const combined = structuredClone(wrongHistory)
combined.teachingSummary.progress = '沿用上节的 500ms 防抖，再通过请求序号限制写入。'
const answer = structuredClone(searchDraft)
answer.exercises.multipleChoice[2]!.correctOptionId = 'a'
const followUp = structuredClone(searchDraft)
followUp.exercises.followUp.referenceAnswer =
  '第二次先返回并写入 iPad，第一次的编号 1 小于 2，所以随后允许第一次覆盖列表，最终显示 iPhone。'

export const q11Probes = { ...evaluationProbes, summary, combined, answer, followUp }
export const q11Inputs = [0, 3, 6, 9, 1, 4, 8, 10, 2, 5, 7, 11].map((i) => evaluationInputs[i]!)

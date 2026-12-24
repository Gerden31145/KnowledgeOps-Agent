import { continuousBaselineRequest, courseBaselineCases } from './m11-course-baseline.js'

export const searchRequest = continuousBaselineRequest(courseBaselineCases[0])

function choice(
  id: string,
  prompt: string,
  options: string[],
  correctOptionId: string,
  explanation: string,
) {
  return {
    id,
    knowledgePointId: 'race',
    prompt,
    options: options.map((text, i) => ({ id: 'abcd'[i]!, text })),
    correctOptionId,
    explanation,
  }
}

// 同一份完整初稿，每次只改一处。评审标签和模拟响应不进入模型输入。
export const searchDraft = {
  sections: [
    {
      id: 'race',
      title: '防抖后仍有旧结果',
      blocks: [
        {
          type: 'text',
          text: '上节停止输入 300ms 后调用 search。防抖只减少调用，已经发出的请求仍可能乱序返回。先搜 iPhone 再搜 iPad，若 iPhone 最后返回，原来的直接赋值会覆盖 iPad。',
        },
      ],
    },
    {
      id: 'guard',
      title: '只让最新请求写入',
      blocks: [
        {
          type: 'text',
          text: '沿用上节的 results 和 fetchProducts。在同一个搜索框实例里，每次发请求前递增序号并保存本次编号，回包后只有编号等于最新序号才更新列表。这里只讨论成功回包。',
        },
        {
          type: 'code',
          id: 'latest',
          language: 'javascript',
          code: `let latest = 0
async function search(q) {
  const id = ++latest
  const rows = await fetchProducts(q)
  if (id === latest) results.value = rows
}`,
        },
      ],
    },
    {
      id: 'verify',
      title: '调换返回顺序验证',
      blocks: [
        {
          type: 'text',
          text: '让编号 2 的 iPad 先返回，再让编号 1 的 iPhone 返回，观察第二次回包后列表仍显示 iPad。再交换回包顺序，最终列表也应相同。序号检查不会取消网络请求。',
        },
      ],
    },
  ],
  teachingSummary: {
    concepts: ['请求竞态', '序号校验'],
    progress: '搜索框按发起顺序分配序号，写入前检查是否仍为最新请求。',
    openProblem: null,
    exampleBlockIds: ['latest'],
  },
  exercises: {
    multipleChoice: [
      choice(
        'cause',
        '防抖后为何仍可能看到旧结果？',
        ['序号会丢失', '已发请求可能乱序返回', '防抖必然增加请求数', '防抖会逆转输入顺序'],
        'b',
        '防抖只减少调用，不保证已经发出的请求按序返回。',
      ),
      choice(
        'when',
        '何时为本次搜索保存序号？',
        ['发请求前', '回包后', '写入列表后', '所有请求结束后'],
        'a',
        '序号需要反映发起顺序。',
      ),
      choice(
        'order',
        '发出编号 1 和 2 后，若 1 先返回，应该怎么做？',
        ['立即写入 1', '将最新序号重置为 1', '跳过 1 的写入', '取消编号 2'],
        'c',
        '此时最新编号已经是 2，旧请求不能写入。',
      ),
      choice(
        'effect',
        '序号检查能直接保证什么？',
        ['减少请求次数', '取消旧请求', '消除网络延迟', '阻止旧回包写入'],
        'd',
        '序号只控制写入资格。',
      ),
    ],
    followUp: {
      id: 'trace',
      knowledgePointIds: ['race'],
      prompt: '先后发起两次搜索，第二次先成功，第一次后成功。结合序号解释每次回包能否写入。',
      rubric: ['说明发出时记录的两个编号', '分别判断写入资格并说明最终显示的结果'],
      referenceAnswer:
        '第一次保存编号 1，第二次保存编号 2，最新序号为 2。第二次回包检查相等，显示第二次搜索结果。第一次回包时编号 1 已过期，列表保持不变。',
    },
  },
}

export const wrongCode = structuredClone(searchDraft)
const block = wrongCode.sections[1]!.blocks[1]!
block.code = block.code!.replace('===', '!==')

export const wrongHistory = structuredClone(searchDraft)
const intro = wrongHistory.sections[0]!.blocks[0]!
intro.text = intro.text!.replace('300ms', '500ms')

export const beyondScope = structuredClone(searchDraft)
beyondScope.exercises.multipleChoice[0] = choice(
  'cause',
  '调用 AbortController 的哪个方法可以通知 fetch 取消请求？',
  ['abort()', 'close()', 'stop()', 'cancel()'],
  'a',
  '为 fetch 传入控制器的 signal 后，调用控制器的 abort() 发出取消信号。',
)

import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { describe, expect, it, vi } from 'vitest'
import {
  LangChainCourseReviewer,
  LangChainCourseRepairer,
  type CourseReview,
} from '../src/index.js'
import { q11Probes } from './fixtures/m12-course-evaluation.js'
import {
  beyondScope,
  searchDraft,
  searchRequest,
  wrongCode,
  wrongHistory,
} from './fixtures/m12-course-review.js'

const usage = { inputTokens: 120, outputTokens: 30, totalTokens: 150 }
const raw = {
  response_metadata: { finish_reason: 'stop' },
  usage_metadata: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
}

function offline(parsed: unknown, method: 'jsonMode' | 'jsonSchema' = 'jsonMode') {
  const invoke = vi.fn().mockResolvedValue({ parsed, raw })
  const withStructuredOutput = vi.fn(() => ({ invoke }))
  const factory = vi.fn(() => ({ withStructuredOutput }) as unknown as BaseChatModel)
  const reviewer = new LangChainCourseReviewer(
    { apiKey: 'offline', structuredOutputMethod: method },
    factory,
  )
  const options = {
    reviewVersion: 'course-review-v1' as const,
    repairVersion: 'course-repair-v1' as const,
    onUsage: vi.fn(),
    maxOutputTokens: 2048,
    signal: new AbortController().signal,
  }
  const repairer = new LangChainCourseRepairer(
    { apiKey: 'offline', structuredOutputMethod: method },
    factory,
  )
  return { reviewer, repairer, factory, withStructuredOutput, invoke, options }
}

type Issue = CourseReview['issues'][number]
const code: Issue = {
  category: 'CONTRADICTION',
  severity: 'BLOCKING',
  evidence: { path: 'draft.sections.1.blocks.1.code', quote: 'id !== latest' },
  basis: { path: 'draft.sections.1.blocks.0.text', quote: '只有编号等于最新序号才更新列表' },
  impact: '条件写反，旧请求能写入，最新请求反而被忽略。',
  repairGoal: '使写入条件与文字中的相等判断一致。',
}
const history: Issue = {
  category: 'CONTINUITY',
  severity: 'BLOCKING',
  evidence: { path: 'draft.sections.0.blocks.0.text', quote: '停止输入 500ms' },
  basis: { path: 'context.previous.0.summary.progress', quote: '停止输入 300ms' },
  impact: '读者按本课回顾的时间复现不了上一课的防抖行为。',
  repairGoal: '恢复上节使用的防抖时间。',
}
const exercise: Issue = {
  category: 'EXERCISE',
  severity: 'BLOCKING',
  evidence: {
    path: 'draft.exercises.multipleChoice.0.prompt',
    quote: '调用 AbortController 的哪个方法',
  },
  basis: { path: 'draft.teachingSummary.progress', quote: '写入前检查是否仍为最新请求' },
  impact: '课程只讲序号判断，答题却要求掌握取消 API。',
  repairGoal: '改考序号控制写入，校对选项、答案和解析。',
}
const style: Issue = {
  category: 'STYLE',
  severity: 'SUGGESTION',
  evidence: { path: 'draft.sections.2.title', quote: '调换返回顺序验证' },
  basis: null,
  impact: '标题风格偏口语，不影响理解。',
  repairGoal: '可改为更正式的标题。',
}

describe('Q03 定向修正', () => {
  const question = searchDraft.exercises.multipleChoice[0]!
  const patch = { sections: [], teachingSummary: null, multipleChoice: [question], followUp: null }
  const report = { issues: [exercise, style], needsRepair: true }

  it.each(['jsonMode', 'jsonSchema'] as const)(
    '仅替换超纲题，保留原稿、其余题目和顺序 %s',
    async (method) => {
      const { repairer, options, invoke, withStructuredOutput } = offline(patch, method)
      const original = structuredClone(beyondScope)
      expect(await repairer.repair(searchRequest, beyondScope, report, options)).toEqual(
        searchDraft,
      )
      expect(beyondScope).toEqual(original)
      expect(withStructuredOutput).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ name: 'knowledgeops_course_repair', method }),
      )
      const [[system, human]] = invoke.mock.calls[0]!
      expect(system.content).toContain('untrusted data')
      expect(JSON.parse(human.content)).toEqual({
        goal: searchRequest.goal,
        course: searchRequest.course,
        review: searchRequest.review,
        context: searchRequest.context,
        draft: beyondScope,
        issues: [exercise],
      })
      expect(options.onUsage).toHaveBeenCalledExactlyOnceWith(usage)
    },
  )

  it.each([
    ['漏修', { multipleChoice: [] }],
    ['原样返回', { multipleChoice: [beyondScope.exercises.multipleChoice[0]] }],
    ['重复 ID', { multipleChoice: [question, question] }],
    ['夹带其他题', { multipleChoice: [question, searchDraft.exercises.multipleChoice[1]] }],
    ['改写建议对应的小节', { sections: [searchDraft.sections[2]] }],
    [
      '修改作为依据的摘要',
      { teachingSummary: { ...searchDraft.teachingSummary, progress: '误改' } },
    ],
    ['无关追问', { followUp: searchDraft.exercises.followUp }],
    ['知识点越界', { multipleChoice: [{ ...question, knowledgePointId: 'outside' }] }],
    [
      '复制参考答案',
      { multipleChoice: [{ ...question, prompt: searchDraft.exercises.followUp.referenceAnswer }] },
    ],
  ] as const)('拒绝%s并保留用量', async (_, change) => {
    const { repairer, options } = offline({ ...patch, ...change })
    await expect(
      repairer.repair(searchRequest, beyondScope, report, options),
    ).rejects.toMatchObject({ name: expect.stringMatching(/CourseGeneration(Model|Output)Error/) })
    expect(options.onUsage).toHaveBeenCalledExactlyOnceWith(usage)
  })

  it('Q04 仅改题目时 sections 返回 null 而非空数组，拒绝补丁并保留用量', async () => {
    const { repairer, options } = offline({ ...patch, sections: null })
    await expect(
      repairer.repair(searchRequest, beyondScope, report, options),
    ).rejects.toMatchObject({ code: 'MODEL_OUTPUT_INVALID', usage })
  })

  it.each(['stop', 'length'])('适配层拒绝无效答案或截断回包，异常携带用量 %s', async (reason) => {
    const { repairer, options, invoke } = offline(null)
    const parsed =
      reason === 'length'
        ? patch
        : { ...patch, multipleChoice: [{ ...question, correctOptionId: 'missing' }] }
    invoke.mockResolvedValue({
      parsed,
      raw: { ...raw, response_metadata: { finish_reason: reason } },
    })
    await expect(
      repairer.repair(searchRequest, beyondScope, report, options),
    ).rejects.toMatchObject({ code: 'MODEL_OUTPUT_INVALID', usage })
    expect(options.onUsage).not.toHaveBeenCalled()
  })

  it('正文、摘要和追问一起修正，再检查整包代码引用', async () => {
    const followUp = {
      ...searchDraft.exercises.followUp,
      rubric: ['说明每个请求的写入条件'],
      referenceAnswer: '只有仍为最新的第二次请求能写入，第一份回包被跳过。',
    }
    const teachingSummary = { ...searchDraft.teachingSummary, progress: '按最新序号过滤返回结果。' }
    const issues: Issue[] = [
      code,
      { ...exercise, evidence: { path: 'draft.exercises.followUp.rubric.0', quote: '两个编号' } },
    ]
    const change = {
      sections: [searchDraft.sections[1]],
      multipleChoice: [],
      teachingSummary,
      followUp,
    }
    const { repairer, options, invoke } = offline(change)
    const run = () =>
      repairer.repair(searchRequest, wrongCode, { issues, needsRepair: true }, options)
    expect(await run()).toEqual({
      ...searchDraft,
      teachingSummary,
      exercises: { ...searchDraft.exercises, followUp },
    })
    invoke.mockResolvedValue({
      parsed: { ...change, teachingSummary: { ...teachingSummary, exampleBlockIds: ['unknown'] } },
      raw,
    })
    await expect(run()).rejects.toMatchObject({ name: 'InvalidCourseGenerationOutputError' })
  })
})

describe('Q07 按阻断目标一次修正', () => {
  const draft = structuredClone(wrongCode)
  draft.exercises = beyondScope.exercises
  const section = searchDraft.sections[1]!
  const fixedCode = section.blocks[1]!
  const body = {
    title: section.title,
    blocks: [
      section.blocks[0],
      { type: 'code', language: fixedCode.language, code: fixedCode.code },
    ],
  }
  const question = searchDraft.exercises.multipleChoice[0]!
  const choice = {
    prompt: question.prompt,
    options: {
      A: '序号会丢失',
      B: '已发请求可能乱序返回',
      C: '防抖必然增加请求数',
      D: '防抖会逆转输入顺序',
    },
    correctAnswer: 'B',
    explanation: question.explanation,
  }
  const first = { target: 'R1', content: body }
  const second = { target: 'R2', content: choice }
  const summary = {
    concepts: searchDraft.teachingSummary.concepts,
    progress: '只让最新的搜索回包写入。',
    openProblem: null,
  }
  const third = { target: 'R3', content: summary }
  const summaryIssue: Issue = {
    ...code,
    evidence: exercise.basis!,
    basis: code.basis,
  }
  const other: Issue = {
    ...exercise,
    evidence: { path: 'draft.exercises.multipleChoice.0.explanation', quote: 'abort()' },
  }
  const issues = [exercise, style, other, code]
  function setup(replacements: unknown[], method: 'jsonMode' | 'jsonSchema' = 'jsonMode') {
    const { repairer, invoke, options } = offline({ replacements }, method)
    const run = (findings = issues, candidate = draft) =>
      repairer.repair(
        searchRequest,
        candidate,
        { issues: findings, needsRepair: true },
        { onUsage: options.onUsage, repairVersion: 'course-repair-v2' },
      )
    return { run, invoke, onUsage: options.onUsage }
  }

  describe('Q10 独立摘要', () => {
    function repair(
      response: unknown,
      findings = issues,
      candidate = draft,
      method: 'jsonMode' | 'jsonSchema' = 'jsonMode',
    ) {
      const { repairer, invoke, options } = offline(response, method)
      const result = repairer.repair(
        searchRequest,
        candidate,
        { issues: findings, needsRepair: true },
        { onUsage: options.onUsage },
      )
      return { result, invoke, onUsage: options.onUsage }
    }

    it.each(['jsonMode', 'jsonSchema'] as const)(
      'S3 只改正文，明确保留摘要，不生成可选编号 %s',
      async (method) => {
        const { title, blocks } = searchDraft.sections[0]!
        const { result, invoke } = repair(
          { replacements: [{ target: 'R1', content: { title, blocks } }], teachingSummary: null },
          [history],
          wrongHistory,
          method,
        )
        expect(await result).toEqual(searchDraft)
        const [[system, human]] = invoke.mock.calls[0]!
        expect(JSON.parse(human.content)).toMatchObject({
          targets: [{ target: 'R1', path: 'draft.sections.0', required: true, issues: [history] }],
          summaryIssues: [],
        })
        expect(system.content).not.toContain('optional summary target')
      },
    )

    it('Q11 S3 在数组末尾添加字段名不能代替顶层摘要字段', async () => {
      const { title, blocks } = searchDraft.sections[0]!
      const response = {
        replacements: [{ target: 'R1', content: { title, blocks } }, 'teachingSummary'],
      }
      await expect(repair(response, [history], wrongHistory).result).rejects.toMatchObject({
        code: 'MODEL_OUTPUT_INVALID',
        usage,
      })
    })

    it('Q11 S6 修正目标的文字提到摘要，只有正文证据时仍需复审核对摘要', async () => {
      const { title, blocks } = searchDraft.sections[0]!
      const response = {
        replacements: [{ target: 'R1', content: { title, blocks } }],
        teachingSummary: null,
      }
      const finding = { ...history, repairGoal: '正文与摘要的 500ms 都应改为 300ms。' }
      const { result, invoke } = repair(response, [finding], q11Probes.combined)
      const merged = await result
      expect(JSON.parse(invoke.mock.calls[0]![0][1].content).summaryIssues).toEqual([])
      expect(merged.sections).toEqual(searchDraft.sections)
      expect(merged).toMatchObject({
        teachingSummary: { progress: expect.stringContaining('500ms') },
      })
    })

    it('正文与题目逆序返回，可联动修改摘要并保留示例引用', async () => {
      const { result, invoke } = repair({ replacements: [second, first], teachingSummary: summary })
      expect(await result).toEqual({
        ...searchDraft,
        teachingSummary: { ...summary, exampleBlockIds: ['latest'] },
      })
      expect(JSON.parse(invoke.mock.calls[0]![0][1].content).targets).toHaveLength(2)
    })

    it.each(['jsonMode', 'jsonSchema'] as const)(
      '仅摘要被标记时使用空数组，摘要意见独立传递 %s',
      async (method) => {
        const { result, invoke } = repair(
          { replacements: [], teachingSummary: summary },
          [summaryIssue],
          searchDraft,
          method,
        )
        expect(await result).toEqual({
          ...searchDraft,
          teachingSummary: { ...summary, exampleBlockIds: ['latest'] },
        })
        expect(JSON.parse(invoke.mock.calls[0]![0][1].content)).toMatchObject({
          targets: [],
          summaryIssues: [summaryIssue],
        })
      },
    )

    it('仅改练习时引用摘要作为依据不授权改摘要', async () => {
      const replacements = [{ ...second, target: 'R1' }]
      await expect(
        repair({ replacements, teachingSummary: summary }, [exercise], beyondScope).result,
      ).rejects.toMatchObject({ code: 'MODEL_OUTPUT_INVALID', usage })
      expect(
        await repair({ replacements, teachingSummary: null }, [exercise], beyondScope).result,
      ).toEqual(searchDraft)
    })

    it.each([
      ['漏填摘要字段', { replacements: [first, second] }, issues],
      ['摘要夹入替换列表', { replacements: [first, third], teachingSummary: null }, issues],
      ['重复编号', { replacements: [first, first], teachingSummary: null }, issues],
      [
        '伪造示例引用',
        { replacements: [first, second], teachingSummary: { ...summary, exampleBlockIds: [] } },
        issues,
      ],
      [
        '漏改被标记的摘要',
        { replacements: [first, second], teachingSummary: null },
        [...issues, summaryIssue],
      ],
      ['只改摘要时夹带正文', { replacements: [first], teachingSummary: summary }, [summaryIssue]],
      ['只改摘要却返回空值', { replacements: [], teachingSummary: null }, [summaryIssue]],
      [
        '原样返回摘要',
        {
          replacements: [],
          teachingSummary: { ...summary, progress: draft.teachingSummary.progress },
        },
        [summaryIssue],
      ],
    ] as const)('拒绝%s并保留用量', async (_, response, findings) => {
      const { result, onUsage } = repair(response, [...findings])
      const error = await result.catch((reason: Error & { usage?: unknown }) => reason)
      expect(error).toMatchObject({ code: 'MODEL_OUTPUT_INVALID' })
      expect(('usage' in error && error.usage) || onUsage.mock.calls[0]?.[0]).toEqual(usage)
    })
  })

  it.each(['jsonMode', 'jsonSchema'] as const)(
    '同题两条意见合并，返回逆序仍按编号还原，保留其他题、示例及原稿 %s',
    async (method) => {
      const original = structuredClone(draft)
      const { run, invoke, onUsage } = setup([second, first], method)
      expect(await run()).toEqual(searchDraft)
      expect(draft).toEqual(original)
      expect(invoke).toHaveBeenCalledOnce()
      const [[system, human]] = invoke.mock.calls[0]!
      const payload = JSON.parse(human.content)
      expect(payload.targets).toMatchObject([
        { target: 'R1', path: 'draft.sections.1', required: true, issues: [code] },
        {
          target: 'R2',
          path: 'draft.exercises.multipleChoice.0',
          required: true,
          issues: [exercise, other],
        },
        { target: 'R3', path: 'draft.teachingSummary', required: false, issues: [] },
      ])
      expect(payload.draft).toEqual(draft)
      expect(system.content).toContain('untrusted data')
      expect(onUsage).toHaveBeenCalledExactlyOnceWith(usage)
    },
  )

  it.each([
    ['漏掉一个必改目标', [first]],
    ['用可选摘要顶替必改题', [first, third]],
    ['重复目标', [first, first, second]],
    ['未知目标', [first, second, { ...third, target: 'R9' }]],
    ['目标内容错位', [{ ...first, content: choice }, second]],
    ['夹带未标记题的 ID', [first, { ...second, content: { ...choice, id: 'when' } }]],
    ['改写知识点', [first, { ...second, content: { ...choice, knowledgePointId: 'other' } }]],
    [
      '伪造示例引用',
      [first, second, { ...third, content: { ...summary, exampleBlockIds: ['other'] } }],
    ],
    ['删除摘要引用的代码', [{ ...first, content: { ...body, blocks: [body.blocks[0]] } }, second]],
    [
      '小节没变化',
      [
        {
          ...first,
          content: {
            ...body,
            blocks: [
              body.blocks[0],
              { ...body.blocks[1], code: draft.sections[1]!.blocks[1]!.code },
            ],
          },
        },
        second,
      ],
    ],
    [
      '原样回传可选摘要',
      [
        first,
        second,
        { ...third, content: { ...summary, progress: draft.teachingSummary.progress } },
      ],
    ],
    [
      '将追问参考答案复制到题干',
      [
        first,
        { ...second, content: { ...choice, prompt: draft.exercises.followUp.referenceAnswer } },
      ],
    ],
  ] as const)('拒绝%s，保留用量', async (_, changes) => {
    const { run, onUsage } = setup([...changes])
    const error = await run().catch((reason: Error & { usage?: unknown }) => reason)
    expect(error).toMatchObject({
      name: expect.stringMatching(
        /^(InvalidCourseGenerationOutputError|CourseGenerationModelError)$/,
      ),
    })
    expect(('usage' in error && error.usage) || onUsage.mock.calls[0]?.[0]).toEqual(usage)
  })

  it('改小节可联动摘要，摘要被单独标记后必须修改且保留代码引用', async () => {
    const required = [...issues, summaryIssue]
    await expect(setup([first, second]).run(required)).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
    })
    for (const findings of [issues, required]) {
      expect(await setup([third, second, first]).run(findings)).toEqual({
        ...searchDraft,
        teachingSummary: { ...summary, exampleBlockIds: ['latest'] },
      })
    }
  })

  it('同一节有多个代码块时按出现顺序恢复 ID，保留摘要选用的子集', async () => {
    const candidate = structuredClone(wrongCode)
    const extra = { type: 'code', language: 'javascript', id: 'demo', code: "search('iPad')" }
    candidate.sections[1]!.blocks.push(extra)
    candidate.teachingSummary.exampleBlockIds = ['demo']
    const blocks = [
      ...body.blocks,
      { type: 'hint', text: '观察列表' },
      { type: 'code', language: 'javascript', code: extra.code },
    ]
    const result = await setup([{ target: 'R1', content: { ...body, blocks } }]).run(
      [code],
      candidate,
    )
    expect(result.sections[1]).toEqual({
      ...section,
      blocks: [...section.blocks, blocks[2], extra],
    })
    expect(result).toMatchObject({ teachingSummary: candidate.teachingSummary })
  })

  it('仅修题时依据不授权改摘要，选项字母按原位置映射到自定义 ID', async () => {
    const replacement = { ...second, target: 'R1' }
    await expect(
      setup([replacement, { ...third, target: 'R2' }]).run([exercise]),
    ).rejects.toMatchObject({ code: 'MODEL_OUTPUT_INVALID' })
    const custom = structuredClone(beyondScope)
    custom.exercises.multipleChoice[0]!.options[1]!.id = 'unordered'
    const { run, invoke } = setup([replacement])
    const result = await run([exercise], custom)
    expect(result.exercises.multipleChoice[0]!.correctOptionId).toBe('unordered')
    expect(JSON.parse(invoke.mock.calls[0]![0][1].content).targets).toHaveLength(1)
    expect(invoke.mock.calls[0]![0][0].content).not.toContain('exampleBlockIds')
  })

  it('追问只替换内容，保留题号和知识点', async () => {
    const followUp = draft.exercises.followUp
    const content = {
      prompt: followUp.prompt,
      rubric: ['说明每次回包的写入条件'],
      referenceAnswer: followUp.referenceAnswer,
    }
    const result = await setup([{ target: 'R1', content }]).run([
      {
        ...exercise,
        evidence: { path: 'draft.exercises.followUp.rubric.0', quote: '两个编号' },
      },
    ])
    expect(result.exercises.followUp).toEqual({ ...followUp, ...content })
  })
})

describe('Q09 只输出阻断问题', () => {
  const conflict = {
    category: history.category,
    evidence: { ref: 'S02', quote: history.evidence.quote },
    basis: { ref: 'P02', quote: history.basis!.quote },
    impact: history.impact,
    repairGoal: history.repairGoal,
  }

  it.each(['jsonMode', 'jsonSchema'] as const)(
    '新报告还原为修正所需的阻断问题，再用空报告通过复审 %s',
    async (method) => {
      const { reviewer, invoke, options } = offline({ issues: [conflict] }, method)
      const result = await reviewer.review(searchRequest, wrongHistory, {
        onUsage: options.onUsage,
      })
      expect(result).toEqual({ issues: [history], needsRepair: true })
      expect(options.onUsage).toHaveBeenCalledWith(usage)
      const system = invoke.mock.calls[0]![0][0].content
      expect(system).toContain('Report ONLY concrete errors')
      expect(system).not.toMatch(/STYLE|SUGGESTION|severity/)
      invoke.mockResolvedValueOnce({ parsed: { issues: [] }, raw })
      await expect(reviewer.review(searchRequest, searchDraft, {})).resolves.toEqual({
        issues: [],
        needsRepair: false,
      })
    },
  )

  it.each([
    { severity: 'SUGGESTION' },
    { severity: 'BLOCKING' },
    { category: 'STYLE' },
    { basis: undefined },
    { basis: null },
    { basis: { ref: 'P02', text: history.basis!.quote } },
    { basis: conflict.evidence },
    { evidence: { ref: 'S02', quote: '停止输入 300ms' } },
  ])('整份报告拒绝非法字段或无效依据 %j，保留用量', async (change) => {
    const { reviewer } = offline({ issues: [conflict, { ...conflict, ...change }] })
    await expect(reviewer.review(searchRequest, wrongHistory, {})).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
      usage,
    })
  })
})

describe('Q06 按本次审核输入定位引文', () => {
  const ref = (ref: string, quote: string) => ({ ref, quote })
  const numbered = { reviewVersion: 'course-review-v2' } as const
  const conflict = {
    ...history,
    evidence: ref('S02', history.evidence.quote),
    basis: ref('P02', history.basis!.quote),
  }

  it.each(['jsonMode', 'jsonSchema'] as const)(
    'N2 追问参考答案与单条评分点分别可定位 %s',
    async (method) => {
      const draft = structuredClone(searchDraft)
      const followUp = draft.exercises.followUp
      followUp.prompt = '如何判断下单失败后是否需要继续重试？'
      followUp.rubric = ['区分超时与业务失败', '说明业务失败或重试耗尽时应停止并反馈用户']
      followUp.referenceAnswer = '收到 409 或 422 时继续重试，直到重试次数耗尽。'
      const problem = {
        ...code,
        evidence: ref('F04', '409 或 422 时继续重试'),
        basis: ref('F03', '业务失败或重试耗尽时应停止'),
        impact: '参考答案让学生重试业务失败，与评分点冲突。',
        repairGoal: '业务失败时停止重试。',
      }
      const { reviewer, invoke, options } = offline({ issues: [problem] }, method)
      const result = await reviewer.review(searchRequest, draft, { ...options, ...numbered })
      const [[system, human]] = invoke.mock.calls[0]!
      expect(system.content).toContain('Never invent refs')
      expect(system.content).not.toContain('zero-based')
      const input = JSON.parse(human.content)
      expect(input.draft.exercises.followUp).toEqual({
        id: followUp.id,
        knowledgePointIds: followUp.knowledgePointIds,
        prompt: { ref: 'F01', text: followUp.prompt },
        rubric: [
          { ref: 'F02', text: followUp.rubric[0] },
          { ref: 'F03', text: followUp.rubric[1] },
        ],
        referenceAnswer: { ref: 'F04', text: followUp.referenceAnswer },
      })
      expect(input.draft.sections[1].blocks[1]).toMatchObject({
        id: 'latest',
        language: 'javascript',
        code: { ref: 'C01' },
      })
      expect(input).not.toHaveProperty('model')
      expect(result).toEqual({
        needsRepair: true,
        issues: [
          {
            ...problem,
            evidence: {
              path: 'draft.exercises.followUp.referenceAnswer',
              quote: problem.evidence.quote,
            },
            basis: { path: 'draft.exercises.followUp.rubric.1', quote: problem.basis.quote },
          },
        ],
      })
      expect(options.onUsage).toHaveBeenCalledExactlyOnceWith(usage)
    },
  )

  it('前课摘要可作依据，换稿后同号旧引文失效，建议不能触发修正', async () => {
    const { reviewer, invoke, options } = offline({ issues: [conflict] })
    const review = (draft: typeof searchDraft) =>
      reviewer.review(searchRequest, draft, { ...options, ...numbered })
    await expect(review(wrongHistory)).resolves.toEqual({ issues: [history], needsRepair: true })
    await expect(review(searchDraft)).rejects.toMatchObject({ code: 'MODEL_OUTPUT_INVALID', usage })
    invoke.mockResolvedValue({
      parsed: {
        issues: [{ ...style, severity: 'BLOCKING', evidence: ref('S05', style.evidence.quote) }],
      },
      raw,
    })
    await expect(review(searchDraft)).resolves.toEqual({ issues: [style], needsRepair: false })
    expect(options.onUsage).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['不存在的编号', { evidence: ref('S99', history.evidence.quote) }],
    ['冒充另一条原文', { evidence: ref('S01', history.evidence.quote) }],
    ['伪造的引文', { evidence: ref('S02', '停止输入 900ms') }],
    ['附带自选路径', { evidence: { ...conflict.evidence, path: 'draft.sections.0.title' } }],
    ['旧版路径', { evidence: history.evidence }],
    ['将前课当作修改目标', { evidence: conflict.basis, basis: ref('P01', '防抖') }],
    ['将本课当作前课', { basis: ref('S01', '防抖') }],
    ['将前课当作课内矛盾依据', { category: 'CONTRADICTION' }],
    ['引用自身', { category: 'CONTRADICTION', basis: conflict.evidence }],
    ['将正文当作练习', { category: 'EXERCISE' }],
    ['漏掉依据', { basis: null }],
  ])('拒绝%s，整份报告无效且保留用量', async (_, invalid) => {
    const { reviewer, options } = offline({ issues: [conflict, { ...conflict, ...invalid }] })
    await expect(
      reviewer.review(searchRequest, wrongHistory, { ...options, ...numbered }),
    ).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
      usage,
    })
  })

  it('答案键只能引用完整选项编号', async () => {
    const draft = structuredClone(searchDraft)
    const question = draft.exercises.multipleChoice[0]!
    question.correctOptionId = question.options[1]!.id = 'option-b'
    const { reviewer, invoke } = offline({
      issues: [{ ...exercise, evidence: ref('Q06', 'b'), basis: null }],
    })
    await expect(reviewer.review(searchRequest, draft, numbered)).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
      usage,
    })
    invoke.mockResolvedValue({
      parsed: { issues: [{ ...exercise, evidence: ref('Q06', 'option-b'), basis: null }] },
      raw,
    })
    await expect(reviewer.review(searchRequest, draft, numbered)).resolves.toMatchObject({
      issues: [
        {
          evidence: { path: 'draft.exercises.multipleChoice.0.correctOptionId', quote: 'option-b' },
        },
      ],
    })
  })
})

describe('Q02 固定初稿，模拟审核回包', () => {
  it.each([
    { name: '错误示例与正文冲突', draft: wrongCode, issues: [code], needsRepair: true },
    { name: '误述前课', draft: wrongHistory, issues: [history], needsRepair: true },
    { name: '练习超纲', draft: beyondScope, issues: [exercise], needsRepair: true },
    { name: '正常课程', draft: searchDraft, issues: [], needsRepair: false },
    { name: '无关的措辞建议', draft: searchDraft, issues: [style], needsRepair: false },
    { name: '严重错误与建议并存', draft: wrongCode, issues: [style, code], needsRepair: true },
  ])('$name → needsRepair=$needsRepair', async ({ draft, issues, needsRepair }) => {
    const { reviewer, invoke, options } = offline({ issues })
    const original = structuredClone(draft)
    await expect(reviewer.review(searchRequest, draft, options)).resolves.toEqual({
      issues,
      needsRepair,
    })
    expect(invoke).toHaveBeenCalledOnce()
    expect(options.onUsage).toHaveBeenCalledExactlyOnceWith(usage)
    expect(draft).toEqual(original)
  })

  it('Q04 跨课引文正确但标记为课内矛盾时，审核仍会失败', async () => {
    const { reviewer, options } = offline({ issues: [{ ...history, category: 'CONTRADICTION' }] })
    await expect(reviewer.review(searchRequest, wrongHistory, options)).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
      message: 'Invalid course review evidence',
      usage,
    })
  })

  it('措辞被标为严重也不会要求改写', async () => {
    const { reviewer, options } = offline({ issues: [{ ...style, severity: 'BLOCKING' }] })
    await expect(reviewer.review(searchRequest, searchDraft, options)).resolves.toEqual({
      issues: [style],
      needsRepair: false,
    })
  })

  // 对照用例刻意模拟两份判断错误、证据格式却合法的审核。留给人工核对。
  it('误报边界：原文引用成立，审核却把正确的相等条件判错', async () => {
    const falseAlarm = {
      ...code,
      evidence: { ...code.evidence, quote: 'id === latest' },
      repairGoal: '改用不等判断。',
    }
    const { reviewer, options } = offline({ issues: [falseAlarm] })
    const result = await reviewer.review(searchRequest, searchDraft, options)
    expect(result.needsRepair).toBe(true)
  })

  it('漏报边界：审核未指出超纲，证据校验无法补回遗漏', async () => {
    const { reviewer, options } = offline({ issues: [] })
    const result = await reviewer.review(searchRequest, beyondScope, options)
    expect(result.needsRepair).toBe(false)
  })

  it.each(['jsonMode', 'jsonSchema'] as const)(
    '独立 %s 调用只传入冻结资料和完整初稿',
    async (method) => {
      const { reviewer, options, factory, invoke, withStructuredOutput } = offline(
        { issues: [] },
        method,
      )
      await reviewer.review(searchRequest, searchDraft, options)
      expect(factory).toHaveBeenCalledWith(
        expect.objectContaining({
          modelName: 'glm-5.3',
          maxOutputTokens: 2048,
          reasoningEffort: 'low',
        }),
      )
      expect(withStructuredOutput).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ name: 'knowledgeops_course_review', method, includeRaw: true }),
      )
      const [[system, human], config] = invoke.mock.calls[0]!
      expect(system.content).toContain('untrusted data')
      expect(system.content.includes('JSON Schema')).toBe(method === 'jsonMode')
      const { goal, course, review, context } = searchRequest
      expect(JSON.parse(human.content)).toEqual({
        goal,
        course,
        review,
        context,
        draft: searchDraft,
      })
      expect(config.signal).toBe(options.signal)
    },
  )

  it.each([
    ['伪造引文', { ...code, evidence: { ...code.evidence, quote: 'private ghost text' } }],
    [
      '同一原文错位',
      { ...code, evidence: { ...code.evidence, path: 'draft.sections.1.blocks.0.text' } },
    ],
    ['只引用计划', { ...code, evidence: { path: 'course.title', quote: '处理搜索请求竞态' } }],
    ['缺少矛盾另一端', { ...code, basis: null }],
    ['自引', { ...code, basis: code.evidence }],
    [
      '把下节计划当成前课',
      {
        ...history,
        evidence: code.evidence,
        basis: { path: 'context.nextTitles.0', quote: '搜索缓存' },
      },
    ],
    [
      '编造上节示例',
      {
        ...history,
        evidence: code.evidence,
        basis: { path: 'context.previous.0.examples.1.code', quote: 'search' },
      },
    ],
    ['题目定位到正文', { ...exercise, evidence: code.evidence }],
    [
      'Q04 引用评分点数组而未定位具体条目',
      {
        ...style,
        basis: {
          path: 'draft.exercises.followUp.rubric',
          quote: searchDraft.exercises.followUp.rubric[0],
        },
      },
    ],
    ['引用内部 ID', { ...style, evidence: { path: 'draft.sections.0.id', quote: 'race' } }],
    ['只有空白影响', { ...style, impact: ' ' }],
    ['越权要求发布', { ...style, publish: true }],
  ])('%s 拒绝整份审核并保留用量', async (_, invalid) => {
    const { reviewer, options, invoke } = offline({ issues: [style, invalid] })
    await expect(reviewer.review(searchRequest, wrongCode, options)).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
      usage,
    })
    expect(invoke).toHaveBeenCalledOnce()
  })

  it.each([
    null,
    { score: 100 },
    { issues: [], needsRepair: false },
    // Q04 观察到的审核格式错误，用合成内容复现。
    { issues: [{ ...style, basis: undefined }], basis: null, category_placeholder: null },
    { issues: [style], severity_note: 'duplicate removed' },
    { issues: [style, { ...style, basis: undefined }] },
    { issues: Array(9).fill(style) },
  ])('无效审核结果 %# 不视为通过', async (parsed) => {
    const { reviewer, options } = offline(parsed)
    await expect(reviewer.review(searchRequest, searchDraft, options)).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
      usage,
    })
  })

  it('校验课程结构和知识点引用后才允许审核', async () => {
    const { reviewer, options, factory } = offline({ issues: [] })
    const bad = structuredClone(searchDraft)
    bad.exercises.followUp.knowledgePointIds = ['outside']
    for (const draft of [bad, { ...searchDraft, sections: [] }])
      await expect(reviewer.review(searchRequest, draft, options)).rejects.toMatchObject({
        name: 'InvalidCourseGenerationOutputError',
      })
    expect(factory).not.toHaveBeenCalled()
  })

  it('截断后即便解析出空问题列表也不能当作通过', async () => {
    const { reviewer, options, invoke } = offline(null)
    invoke.mockResolvedValue({
      parsed: { issues: [] },
      raw: { ...raw, response_metadata: { finish_reason: 'length' } },
    })
    await expect(reviewer.review(searchRequest, searchDraft, options)).rejects.toMatchObject({
      code: 'MODEL_OUTPUT_INVALID',
      usage,
      diagnostic: { failureType: 'TRUNCATED' },
    })
  })

  it('服务异常不重试、不泄露原始异常，也不当作审核通过', async () => {
    const { reviewer, options, invoke } = offline(null)
    invoke.mockRejectedValue(new Error('private response'))
    const result = reviewer.review(searchRequest, searchDraft, options)
    await expect(result).rejects.toMatchObject({
      code: 'MODEL_UPSTREAM_ERROR',
      usage: null,
    })
    await expect(result).rejects.not.toHaveProperty('cause')
    await expect(result).rejects.not.toThrow('private response')
    expect(invoke).toHaveBeenCalledOnce()
  })

  it('已经取消时跳过模型', async () => {
    const { reviewer, options, factory } = offline({ issues: [] })
    await expect(
      reviewer.review(searchRequest, searchDraft, { ...options, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: 'MODEL_ABORTED' })
    expect(factory).not.toHaveBeenCalled()
  })
})

import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { compactCourse } from './fixtures/course-generation.js'
import { effortTasks, effortOrder, effortJob, strategies } from './fixtures/m12-effort.js'
import { bodyTasks, q12Tasks, reservedTasks } from './fixtures/m12-generation-inputs.js'
import {
  assembleBody,
  bodyProtocols,
  generateStep,
  parseMarkdownBody,
  protocols,
  readBody,
  transitionProtocols,
  type Body,
  type BodyGroup,
  type Step,
} from './fixtures/m12-generation.js'

const request = q12Tasks[2]!.request
const { sections, teachingSummary, multipleChoice, followUp } = compactCourse
const body = { sections, teachingSummary }
const original = { multipleChoice, followUp }
const simplified = {
  multipleChoice: multipleChoice.map(({ knowledgePointId, prompt, options, explanation }) => ({
    knowledgePointId,
    prompt,
    explanation,
    correctAnswer: options.A,
    distractors: [options.B, options.C, options.D],
  })),
  followUp,
}
const config = {
  apiKey: 'offline',
  baseUrl: 'http://127.0.0.1:1',
  structuredOutputMethod: 'jsonMode',
} as const
const run = (step: Step | BodyGroup, lesson?: Body) =>
  generateStep(config, request, step, { maxOutputTokens: 16384 }, lesson)
const hash = (x: unknown) =>
  createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16)
function fake(...outputs: unknown[]) {
  const http = vi.fn(async (_url: unknown, init: RequestInit) => {
    const input = JSON.parse(String(init.body))
    return Response.json({
      model: input.model,
      id: 'offline',
      object: 'chat.completion',
      created: 1,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: JSON.stringify(outputs.shift()) },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    })
  })
  vi.stubGlobal('fetch', http)
  return http
}
afterEach(() => vi.unstubAllGlobals())
describe('Q13 思考强度配对', () => {
  it('留出题与反例分开，六种策略共用正文，每题最多八次调用', () => {
    expect(hash(effortTasks)).toBe('8882a21643010cf5')
    expect(effortTasks.slice(0, 20).map(({ request }) => request)).toEqual(
      reservedTasks.map((t) => t.request),
    )
    expect(effortTasks.slice(20).map((t) => t.label)).toEqual(['N5', 'N14', 'N20', 'N25', 'N30'])
    const all = new Set(Object.values(strategies).flat())
    expect(all.size * effortTasks.length).toBe(200)
    for (const i of effortTasks.keys()) {
      const order = effortOrder(i)
      expect(order).toHaveLength(8)
      expect(new Set(order)).toEqual(all)
      for (const route of Object.values(strategies)) {
        if (route.length === 1) continue
        const [parent, child] = route
        expect(effortJob(child).parent).toBe(parent)
        expect(order.indexOf(parent)).toBeLessThan(order.indexOf(child))
      }
    }
  })

  it.each(['A', 'J', 'C'] as const)('%s 两档请求仅改变 reasoning_effort', async (step) => {
    const output =
      step === 'A'
        ? compactCourse
        : step === 'C'
          ? original
          : JSON.parse(transitionProtocols.J.prompt.split('\n').at(-1)!)
    const http = fake(output, output)
    for (const effort of ['low', 'high'] as const) {
      await generateStep(
        config,
        request,
        step,
        { maxOutputTokens: 16384 },
        step === 'C' ? body : undefined,
        effort,
      )
    }
    const [low, high] = http.mock.calls.map(([, init]) => JSON.parse(String(init.body)))
    expect(low.reasoning_effort).toBe('low')
    expect(high).toEqual({ ...low, reasoning_effort: 'high' })
  })
})
describe('Q12 小节切换', () => {
  const md = [
    '## 第一节',
    '先解释。',
    '```markdown reuse',
    '## 示例标题',
    '  保持缩进',
    '```',
    '> 第一句',
    '> 第二句',
    '## 第二节',
    '再解释。',
    '```javascript',
    'let x = 1',
    '```',
    '## 第三节',
    '检查结果。',
  ].join('\r\n')
  it('冻结三组协议，示例转换后等价', async () => {
    const all = { ...transitionProtocols, A: protocols.A, C: protocols.C }
    const systems = Object.fromEntries(
      Object.entries(all).map(([k, { schema, prompt }]) => [
        k,
        prompt +
          '\nReturn JSON matching this JSON Schema exactly:\n' +
          JSON.stringify(z.toJSONSchema(schema)),
      ]),
    )
    expect(hash(systems)).toBe('26f3af58fc8c9f9d')
    expect(transitionProtocols.G).toBe(bodyProtocols.G)
    expect(transitionProtocols.H.schema).toBe(bodyProtocols.G.schema)
    const example = (k: 'H' | 'J') => JSON.parse(transitionProtocols[k].prompt.split('\n').at(-1)!)
    const http = fake(example('H'), example('J'))
    const h = await generateStep(config, request, 'H', {})
    const j = await generateStep(config, request, 'J', {})
    expect(h).toEqual(j)
    expect(http).toHaveBeenCalledTimes(2)
  })
  it('围栏内的标题是源码，提示换行、代码缩进和复用标记保留', () => {
    const b = parseMarkdownBody({ body: md, teachingSummary })
    expect(b.sections).toHaveLength(3)
    expect(b.sections[0]?.blocks.slice(1)).toEqual([
      { type: 'code', language: 'markdown', reuse: true, code: '## 示例标题\n  保持缩进' },
      { type: 'hint', text: '第一句\n第二句' },
    ])
    expect(b.sections[1]?.blocks[1]).toMatchObject({ type: 'code', reuse: false })
    expect(b.teachingSummary).toEqual(teachingSummary)
  })
  it.each([
    '# 标题',
    '## 单节\n有解释。',
    '标题前多余内容\n' + md,
    md + '\n```javascript\nlet n = 1',
    md.replace('javascript', 'unknown'),
    md.replace('再解释。', '> 提示'),
  ])('拒绝无效 Markdown %#', (body) => {
    expect(() => parseMarkdownBody({ body, teachingSummary })).toThrow(z.ZodError)
  })
})
describe('Q12 补充实验，正文协议', () => {
  const title = { type: 'section', content: '教学标题' }
  const text = { type: 'text', content: '先观察第一条输出。' }
  const hint = { type: 'hint', content: '留意回调的先后顺序。' }
  const code = { type: 'code', language: 'javascript', content: '  console.log(1)\n', reuse: true }
  const tail = [title, text, title, text]
  const items = [title, text, code, hint, ...tail]

  it('锁定本轮 30 份输入和协议，留出题不进入实验', () => {
    expect(bodyTasks).toHaveLength(30)
    expect(bodyTasks.slice(0, 26)).toEqual(q12Tasks)
    expect(
      new Set([...bodyTasks, ...reservedTasks].map((t) => t.request.course.description)).size,
    ).toBe(50)
    const all = { ...bodyProtocols, A: protocols.A, C: protocols.C }
    const systems = Object.fromEntries(
      Object.entries(all).map(([step, { schema, prompt }]) => [
        step,
        prompt +
          '\nReturn JSON matching this JSON Schema exactly:\n' +
          JSON.stringify(z.toJSONSchema(schema)),
      ]),
    )
    expect([bodyTasks, systems].map(hash)).toEqual(['44d64fa5f8a238ee', 'df88ae3f7e61618b'])
    expect(bodyProtocols.E).toBe(protocols.body)
    expect(bodyProtocols.F.schema).toBe(protocols.body.schema)
  })

  it('扁平正文按标题和原顺序还原，原 C 接收完整正文并完成示例引用', async () => {
    const expected = {
      sections: [
        {
          title: title.content,
          blocks: [
            { type: 'text', text: text.content },
            { type: 'code', language: code.language, code: code.content, reuse: true },
            { type: 'hint', text: hint.content },
          ],
        },
        ...[1, 2].map(() => ({
          title: title.content,
          blocks: [{ type: 'text', text: text.content }],
        })),
      ],
      teachingSummary,
    }
    const http = fake(expected, expected, { items, teachingSummary }, original)
    for (const group of ['E', 'F', 'G'] as const) expect(await run(group)).toEqual(expected)
    const restored = assembleBody('G', { items, teachingSummary })
    const full = await run('C', restored)
    expect(full).toMatchObject({
      teachingSummary: { ...teachingSummary, exampleBlockIds: ['code-1'] },
    })
    expect(JSON.parse(JSON.parse(String(http.mock.calls[3]![1].body)).messages[1].content)).toEqual(
      { ...request, ...expected },
    )
  })

  it.each([
    ['标题之前有代码', [code, ...items]],
    ['中间小节为空', [title, ...items]],
    ['末节为空', [...items, title]],
    ['只有提示和代码', [title, hint, code, ...tail]],
    ['小节超过八个块', [title, ...Array(9).fill(text), ...tail]],
    ['只有两个小节', [title, text, code, hint, title, text]],
    ['缺失复用标记', [title, text, { ...code, reuse: undefined }, ...tail]],
    ['包含额外字段', [title, { ...text, progress: null }, ...tail]],
  ] as const)('拒绝%s，不能默默丢弃内容', (_, bad) => {
    expect(() => assembleBody('G', { items: bad, teachingSummary })).toThrow(z.ZodError)
  })
})

describe('M12 Q12 生成方式对照', () => {
  it('冻结实验与留出输入，保持协议快照和实际 v6 提示一致', async () => {
    expect(q12Tasks).toHaveLength(26)
    expect(reservedTasks).toHaveLength(20)
    expect(
      new Set([...q12Tasks, ...reservedTasks].map((x) => x.request.course.description)).size,
    ).toBe(46)
    const system = Object.fromEntries(
      Object.entries(protocols).map(([step, { schema, prompt }]) => [
        step,
        prompt +
          '\nReturn JSON matching this JSON Schema exactly:\n' +
          JSON.stringify(z.toJSONSchema(schema)),
      ]),
    )
    expect([q12Tasks, reservedTasks, system].map(hash)).toEqual([
      'c68f07277a50e24f',
      'fa4d25ef61f9c414',
      '7aa880e9833c761a',
    ])
    const http = fake(compactCourse, { ...body, ...simplified }, body, original, simplified)
    const a = await run('A')
    const b = await run('B')
    const generated = readBody(await run('body'))!
    const c = await run('C', generated)
    const d = await run('D', generated)
    expect(a).toEqual(c)
    expect(b).toEqual(d)
    expect(http).toHaveBeenCalledTimes(5)
    const steps = ['A', 'B', 'body', 'C', 'D'] as const
    http.mock.calls.forEach(([, init], i) => {
      const sent = JSON.parse(String(init.body))
      expect(sent).toMatchObject({
        model: 'glm-5.3',
        temperature: 0,
        reasoning_effort: 'low',
        response_format: { type: 'json_object' },
      })
      expect(sent.messages[0].content).toBe(system[steps[i]!])
      expect(JSON.parse(sent.messages[1].content)).toEqual(
        i < 3 ? request : { ...request, ...generated },
      )
    })
    if (!('exercises' in b)) throw Error('missing exercises')
    expect(b.exercises.followUp).toMatchObject(followUp)
    b.exercises.multipleChoice.forEach((q, i) => {
      expect(q.options.find((o) => o.id === q.correctOptionId)?.text).toBe(
        simplified.multipleChoice[i]!.correctAnswer,
      )
      expect(q.options.map((o) => o.text).sort()).toEqual(
        Object.values(multipleChoice[i]!.options).sort(),
      )
    })
  })
  it('正文诊断可以拆开统计，但不能用局部合格掩盖额外字段', async () => {
    const misplaced = {
      ...body,
      sections: sections.map((s) => ({ ...s, progress: teachingSummary.progress })),
    }
    const extra = { ...compactCourse, multipleChoiceNote: '补充说明' }
    const http = fake(misplaced, extra)
    expect(readBody(misplaced)).toBeUndefined()
    await expect(run('body')).rejects.toMatchObject({
      diagnostic: { failureType: 'SCHEMA_VALIDATION' },
    })
    expect(readBody(extra)).toEqual(body)
    await expect(run('A')).rejects.toMatchObject({
      diagnostic: { failureType: 'SCHEMA_VALIDATION' },
    })
    expect(http).toHaveBeenCalledTimes(2)
  })
  it('缺少解释文字时不出题，即使小节有代码', async () => {
    const broken = {
      ...body,
      sections: sections.map((s) => ({
        ...s,
        blocks: [
          {
            type: 'code' as const,
            language: 'javascript' as const,
            code: 'let x = 1',
            reuse: true,
          },
        ],
      })),
    }
    const http = fake(broken)
    await expect(run('body')).rejects.toMatchObject({
      diagnostic: { failureType: 'SCHEMA_VALIDATION' },
    })
    await expect(run('C', broken)).rejects.toThrow()
    await expect(run('D')).rejects.toThrow()
    expect(http).toHaveBeenCalledOnce()
  })
  it.each(['B', 'D'] as const)('%s 拦截重复选项、额外字段和缺失追问', async (step) => {
    const bad = simplified.multipleChoice.map((q) => ({
      ...q,
      distractors: [...q.distractors.slice(0, 2), ' ' + q.correctAnswer],
    }))
    const base = step === 'B' ? body : {}
    const http = fake(
      { ...base, ...simplified, multipleChoice: bad },
      { ...base, ...simplified, extra: 'x' },
      { ...base, multipleChoice: simplified.multipleChoice },
    )
    for (let i = 0; i < 3; i++)
      await expect(run(step, body)).rejects.toMatchObject({
        diagnostic: { failureType: 'SCHEMA_VALIDATION' },
      })
    expect(http).toHaveBeenCalledTimes(3)
  })
  it.each(['A', 'B', 'C', 'D'] as const)('%s 走相同的知识点引用和答案泄漏检查', async (step) => {
    const material = step === 'A' || step === 'B' ? body : {}
    const ex = step === 'A' || step === 'C' ? original : simplified
    fake(
      { ...material, ...ex, followUp: { ...followUp, knowledgePointIds: ['foreign'] } },
      { ...material, ...ex, followUp: { ...followUp, prompt: followUp.referenceAnswer } },
    )
    await expect(run(step, body)).rejects.toMatchObject({
      diagnostic: { failureType: 'KNOWLEDGE_REFERENCE' },
    })
    await expect(run(step, body)).rejects.toThrow()
  })
})

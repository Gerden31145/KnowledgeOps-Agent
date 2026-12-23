import { describe, expect, it } from 'vitest'

import { courseReadingBlocks, isCourseSelection } from '../src/domain/course-reading.js'
import { courseContentSchema, type CourseSection } from '../src/domain/course.js'

const section: CourseSection = {
  id: 'search',
  title: '只采用最新结果',
  blocks: [
    { type: 'text', text: '给每次输入分配一个 `id`。' },
    { type: 'code', id: 'query', language: 'typescript', code: 'const key = `query-${id}`' },
    { type: 'text', text: '校验后再写入列表。' },
    { type: 'code', id: 'guard', language: 'typescript', code: 'if (id === latest) show(key)' },
  ],
}

describe('visible course text', () => {
  it('uses only rendered prose and literal source, including across adjacent blocks', () => {
    expect(courseReadingBlocks(section).map((block) => block.type)).toEqual([
      'text',
      'code',
      'text',
      'code',
    ])
    expect(isCourseSelection(section, '分配一个 id。\r\n\nconst key = `query-${id}`')).toBe(true)
    expect(isCourseSelection(section, '=== latest) show')).toBe(true)
    for (const hidden of [
      '易错点',
      '示例',
      '`id`',
      'typescript',
      'guard',
      'key = query-${id}',
      '  ',
    ])
      expect(isCourseSelection(section, hidden)).toBe(false)
  })

  it('includes the visible hint label in the correct position only when supplied', () => {
    const withHint: CourseSection = {
      id: section.id,
      title: section.title,
      blocks: [
        { type: 'text', text: '先保存序号。' },
        { type: 'hint', text: '不要等请求结束才递增。' },
        { type: 'text', text: '再发请求。' },
      ],
    }
    expect(isCourseSelection(withHint, '易错点：不要等请求结束才递增。\n再发请求。')).toBe(true)
    expect(isCourseSelection(withHint, '先保存序号。 再发请求。')).toBe(false)
  })

  it('preserves legacy headings, fence contents and punctuation without accepting fence syntax', () => {
    const legacy: CourseSection = {
      id: 'old',
      title: '旧课示例',
      explanation: '在搜索框里连续输入几个不同的关键词，观察结果更新的顺序。',
      scenario: '用户在搜索框输入两个关键词。',
      example: '```js\nsearch(`Vue`)\n```',
      misconception: '输入次序不一定是返回次序。',
    }
    expect(isCourseSelection(legacy, '开发情景\n用户在搜索框')).toBe(true)
    expect(isCourseSelection(legacy, '示例\nsearch(`Vue`)\n易错点：输入次序')).toBe(true)
    expect(isCourseSelection(legacy, '```js')).toBe(false)
  })

  it('rejects ambiguous section IDs or hidden fields attached to the published body', () => {
    expect(courseContentSchema.safeParse({ sections: [section, section] }).success).toBe(false)
    expect(courseContentSchema.safeParse({ sections: [section], exercises: {} }).success).toBe(
      false,
    )
  })
})

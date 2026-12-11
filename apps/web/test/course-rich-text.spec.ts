import { describe, expect, it } from 'vitest'

import {
  parseCourseInlineText,
  parseCourseRichText,
  resolveCourseCodeLanguage,
} from '../app/lib/course-rich-text.js'

describe('course rich text', () => {
  it('separates prose, multiple fenced blocks, and inline code without interpreting HTML', () => {
    const blocks = parseCourseRichText(
      '先运行 `pnpm dev`，再观察输出。\n```js\nconst markup = "<img src=x onerror=alert(1)>";\n```\n中间文字\n```json\n{"ok":true}\n```',
    )

    expect(blocks).toEqual([
      { type: 'text', text: '先运行 `pnpm dev`，再观察输出。' },
      { type: 'code', language: 'js', code: 'const markup = "<img src=x onerror=alert(1)>";' },
      { type: 'text', text: '中间文字' },
      { type: 'code', language: 'json', code: '{"ok":true}' },
    ])
    expect(parseCourseInlineText('先运行 `pnpm dev`，再观察输出。')).toEqual([
      { type: 'text', text: '先运行 ' },
      { type: 'code', text: 'pnpm dev' },
      { type: 'text', text: '，再观察输出。' },
    ])
  })

  it('keeps legacy plain text and unmatched inline backticks readable', () => {
    const text = '旧课程只有纯文本。\n保留 `nextTick 和原始换行。'
    expect(parseCourseRichText(text)).toEqual([{ type: 'text', text }])
    expect(parseCourseInlineText('保留 `nextTick')).toEqual([
      { type: 'text', text: '保留 `nextTick' },
    ])
  })

  it('keeps unknown languages copyable without selecting a highlighter', () => {
    expect(parseCourseRichText('```python\nprint("hello")\n```')).toEqual([
      { type: 'code', language: 'python', code: 'print("hello")' },
    ])
    expect(resolveCourseCodeLanguage('python')).toBeNull()
  })

  it('treats an unclosed fence as plain text instead of swallowing the rest', () => {
    const text = '说明\n```typescript\nconst value = 1\n后续正文'
    expect(parseCourseRichText(text)).toEqual([{ type: 'text', text }])
  })

  it('normalizes supported aliases and preserves empty fenced code', () => {
    expect(resolveCourseCodeLanguage('TS')).toBe('typescript')
    expect(resolveCourseCodeLanguage('html')).toBe('xml')
    expect(resolveCourseCodeLanguage('bash')).toBe('shell')
    expect(parseCourseRichText('```css\r\n\r\n```')).toEqual([
      { type: 'code', language: 'css', code: '' },
    ])
  })
})

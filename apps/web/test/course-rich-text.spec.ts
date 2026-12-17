import { describe, expect, it } from 'vitest'

import { loadCourseHighlighter } from '../app/lib/course-highlighter.js'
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
    expect(parseCourseRichText('```unknown\nprint("hello")\n```')).toEqual([
      { type: 'code', language: 'unknown', code: 'print("hello")' },
    ])
    expect(resolveCourseCodeLanguage('unknown')).toBeNull()
    expect(resolveCourseCodeLanguage('constructor')).toBeNull()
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

describe('course code highlighting', () => {
  it.each([
    ['Java', 'java', 'public class Demo {}'],
    ['Golang', 'go', 'func main() {}'],
    ['RS', 'rust', 'fn main() {}'],
    ['py', 'python', 'def greet(): pass'],
    ['SQL', 'sql', 'SELECT name FROM users'],
  ] as const)('highlights %s keywords', async (label, language, code) => {
    expect(resolveCourseCodeLanguage(label)).toBe(language)
    const highlighter = await loadCourseHighlighter(language)
    expect(highlighter.highlight(code, { language }).value).toContain('hljs-keyword')
  })

  it.each(['React', 'jsx', 'tsx', 'typescriptreact'])('highlights tags in %s', async (label) => {
    const language = resolveCourseCodeLanguage(label)!
    const highlighter = await loadCourseHighlighter(language)
    const code = 'const App = () => <button>OK</button>'
    const { value } = highlighter.highlight(code, { language })
    expect(value).toContain('hljs-keyword')
    expect(value).toContain('hljs-name">button')
    expect(value).not.toContain('<button>')
  })

  it('recognizes standalone JSX tags and script-only Vue snippets', () => {
    expect(resolveCourseCodeLanguage('tsx', '<Button disabled={true} />')).toBe('xml')
    expect(resolveCourseCodeLanguage('react', '<p>Hello</p>')).toBe('xml')
    expect(resolveCourseCodeLanguage('ts', '<T>(x: T) => x')).toBe('typescript')
    expect(resolveCourseCodeLanguage('vue', 'const n = ref<number>(0)')).toBe('typescript')
  })

  it('highlights Vue templates, TypeScript, interpolations and styles independently', async () => {
    const language = resolveCourseCodeLanguage('Vue')!
    const highlighter = await loadCourseHighlighter(language)
    const code = [
      '<script setup lang="ts">interface Props { count: number }</script>',
      '<template><p>{{ count + 1 }}</p></template>',
      '<style scoped>p { color: teal }</style>',
    ].join('\n')
    const { value } = highlighter.highlight(code, { language })
    expect(value).toContain('hljs-keyword">interface')
    expect(value).toContain('hljs-name">template')
    expect(value).toContain('hljs-number">1')
    expect(value).toContain('language-css')
    expect(highlighter.getLanguage('html')).toBe(highlighter.getLanguage('xml'))
  })
})

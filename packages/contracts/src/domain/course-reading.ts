import type { CourseSection } from './course.js'

export type CourseRichTextBlock =
  { type: 'text'; text: string } | { type: 'code'; code: string; language: string | null }

export type CourseInlineTextPart = { type: 'text' | 'code'; text: string }

export function parseCourseRichText(value: string): CourseRichTextBlock[] {
  const lines = value.split(/\r\n|\n|\r/)
  const blocks: CourseRichTextBlock[] = []
  const textLines: string[] = []

  function flushText() {
    if (textLines.length === 0) return
    blocks.push({ type: 'text', text: textLines.join('\n') })
    textLines.length = 0
  }

  for (let index = 0; index < lines.length; index += 1) {
    const opening = /^```([^`\s]*)[\t ]*$/.exec(lines[index]!)
    if (!opening) {
      textLines.push(lines[index]!)
      continue
    }

    let closing = index + 1
    while (closing < lines.length && !/^```[\t ]*$/.test(lines[closing]!)) closing += 1
    if (closing === lines.length) {
      textLines.push(lines[index]!)
      continue
    }

    flushText()
    blocks.push({
      type: 'code',
      code: lines.slice(index + 1, closing).join('\n'),
      language: opening[1] || null,
    })
    index = closing
  }

  flushText()
  return blocks
}

export function parseCourseInlineText(value: string): CourseInlineTextPart[] {
  const parts: CourseInlineTextPart[] = []
  const inlineCode = /`([^`\n]+)`/g
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = inlineCode.exec(value))) {
    if (match.index > cursor) parts.push({ type: 'text', text: value.slice(cursor, match.index) })
    parts.push({ type: 'code', text: match[1]! })
    cursor = match.index + match[0].length
  }
  if (cursor < value.length) parts.push({ type: 'text', text: value.slice(cursor) })
  return parts.length > 0 ? parts : [{ type: 'text', text: value }]
}

type ReadingBlock =
  | { type: 'heading' | 'text' | 'hint'; text: string }
  | { type: 'code'; code: string; language: string }

// 旧课保留原来的小标题。新课只显示实际存在的块，代码原样交给高亮器。
export function courseReadingBlocks(section: CourseSection): ReadingBlock[] {
  if ('blocks' in section) {
    return section.blocks.map((block) =>
      block.type === 'hint' ? { type: 'hint', text: `易错点：${block.text}` } : block,
    )
  }
  return [
    { type: 'text', text: section.explanation },
    { type: 'heading', text: '开发情景' },
    { type: 'text', text: section.scenario },
    { type: 'heading', text: '示例' },
    { type: 'text', text: section.example },
    { type: 'hint', text: `易错点：${section.misconception}` },
  ]
}

export function visibleBlockText(block: ReadingBlock): string {
  if (block.type === 'heading') return block.text
  if (block.type === 'code') return block.code
  return visibleRichText(block.text)
}

export function visibleRichText(text: string): string {
  return parseCourseRichText(text)
    .map((part) =>
      part.type === 'code'
        ? part.code
        : parseCourseInlineText(part.text)
            .map((span) => span.text)
            .join(''),
    )
    .join('\n')
}

function normalizeWhitespace(value: string) {
  return value.replace(/\s+/gu, ' ').trim()
}

export function isCourseSelection(section: CourseSection, selectedText: string): boolean {
  const selection = normalizeWhitespace(selectedText)
  if (!selection) return false
  // 只解析正文里的标记。浏览器选文和源码里的反引号都是字面字符。
  const visible = [section.title, ...courseReadingBlocks(section).map(visibleBlockText)]
  return normalizeWhitespace(visible.join('\n')).includes(selection)
}

export const courseCodeLanguageAliases = {
  js: 'javascript',
  javascript: 'javascript',
  jsx: 'javascript',
  react: 'javascript',
  javascriptreact: 'javascript',
  ts: 'typescript',
  typescript: 'typescript',
  tsx: 'typescript',
  typescriptreact: 'typescript',
  vue: 'vue',
  vue3: 'vue',
  java: 'java',
  go: 'go',
  golang: 'go',
  rust: 'rust',
  rs: 'rust',
  python: 'python',
  py: 'python',
  sql: 'sql',
  html: 'xml',
  xml: 'xml',
  css: 'css',
  json: 'json',
  sh: 'shell',
  shell: 'shell',
  bash: 'shell',
  md: 'markdown',
  markdown: 'markdown',
} as const

export type CourseCodeLanguage =
  (typeof courseCodeLanguageAliases)[keyof typeof courseCodeLanguageAliases]

export type CourseRichTextBlock =
  { type: 'text'; text: string } | { type: 'code'; code: string; language: string | null }

export type CourseInlineTextPart = { type: 'text' | 'code'; text: string }

export function resolveCourseCodeLanguage(
  language: string | null,
  code = '',
): CourseCodeLanguage | null {
  if (!language) return null
  const key = language.toLowerCase()
  if (!Object.hasOwn(courseCodeLanguageAliases, key)) return null
  const grammar = courseCodeLanguageAliases[key as keyof typeof courseCodeLanguageAliases]

  // A standalone JSX tag has no surrounding JS expression to trigger embedded XML.
  if (
    (grammar === 'javascript' || grammar === 'typescript') &&
    /^\s*</.test(code) &&
    />;?$/.test(code.trimEnd())
  ) {
    return 'xml'
  }
  if (grammar === 'vue' && code && !/^[ \t]*<|\{\{/m.test(code)) return 'typescript'
  return grammar
}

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

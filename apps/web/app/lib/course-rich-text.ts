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

export { parseCourseInlineText, parseCourseRichText } from '@knowledgeops/contracts'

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

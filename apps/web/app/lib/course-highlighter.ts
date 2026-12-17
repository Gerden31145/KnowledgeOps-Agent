import type { HLJSApi, LanguageFn } from 'highlight.js'

import type { CourseCodeLanguage } from './course-rich-text'

const grammars = {
  javascript: () => import('highlight.js/lib/languages/javascript'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  xml: () => import('highlight.js/lib/languages/xml'),
  css: () => import('highlight.js/lib/languages/css'),
  json: () => import('highlight.js/lib/languages/json'),
  shell: () => import('highlight.js/lib/languages/shell'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  java: () => import('highlight.js/lib/languages/java'),
  go: () => import('highlight.js/lib/languages/go'),
  rust: () => import('highlight.js/lib/languages/rust'),
  python: () => import('highlight.js/lib/languages/python'),
  sql: () => import('highlight.js/lib/languages/sql'),
  vue: async () => {
    const { default: xml } = await import('highlight.js/lib/languages/xml')
    const vue: LanguageFn = (hljs) => {
      // Use a fresh XML grammar so Vue's script and interpolation rules stay local.
      const template = xml(hljs)
      for (const mode of template.contains) {
        if (mode.starts?.subLanguage === 'javascript') mode.starts.subLanguage = 'typescript'
      }
      template.contains.unshift({
        begin: /\{\{/,
        end: /\}\}/,
        subLanguage: 'javascript',
        excludeBegin: true,
        excludeEnd: true,
      })
      return { ...template, name: 'Vue', aliases: [] }
    }
    return { default: vue }
  },
} satisfies Record<CourseCodeLanguage, () => Promise<{ default: LanguageFn }>>

// JSX/TSX embed XML, which in turn can contain scripts and styles.
const embeddedLanguages: Partial<Record<CourseCodeLanguage, CourseCodeLanguage[]>> = {
  javascript: ['xml', 'css'],
  typescript: ['xml', 'javascript', 'css'],
  xml: ['javascript', 'css'],
  markdown: ['xml', 'javascript', 'css'],
  vue: ['xml', 'javascript', 'typescript', 'css'],
}

export async function loadCourseHighlighter(language: CourseCodeLanguage): Promise<HLJSApi> {
  const languages = [language, ...(embeddedLanguages[language] ?? [])]
  const { default: highlighter } = await import('highlight.js/lib/core')
  await Promise.all(
    languages.map(async (name) => {
      if (highlighter.getLanguage(name)) return
      const { default: grammar } = await grammars[name]()
      if (!highlighter.getLanguage(name)) highlighter.registerLanguage(name, grammar)
    }),
  )
  return highlighter
}

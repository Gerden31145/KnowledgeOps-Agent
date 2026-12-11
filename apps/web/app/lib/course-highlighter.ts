import type { HLJSApi } from 'highlight.js'

let highlighterPromise: Promise<HLJSApi> | null = null

export function loadCourseHighlighter(): Promise<HLJSApi> {
  if (!highlighterPromise) {
    highlighterPromise = Promise.all([
      import('highlight.js/lib/core'),
      import('highlight.js/lib/languages/javascript'),
      import('highlight.js/lib/languages/typescript'),
      import('highlight.js/lib/languages/xml'),
      import('highlight.js/lib/languages/css'),
      import('highlight.js/lib/languages/json'),
      import('highlight.js/lib/languages/shell'),
      import('highlight.js/lib/languages/markdown'),
    ])
      .then(([core, javascript, typescript, xml, css, json, shell, markdown]) => {
        const highlighter = core.default
        highlighter.registerLanguage('javascript', javascript.default)
        highlighter.registerLanguage('typescript', typescript.default)
        highlighter.registerLanguage('xml', xml.default)
        highlighter.registerLanguage('css', css.default)
        highlighter.registerLanguage('json', json.default)
        highlighter.registerLanguage('shell', shell.default)
        highlighter.registerLanguage('markdown', markdown.default)
        return highlighter
      })
      .catch((error: unknown) => {
        highlighterPromise = null
        throw error
      })
  }
  return highlighterPromise
}

<script lang="ts">
import MarkdownIt, { type Token } from 'markdown-it'
import { defineComponent, h, type VNodeChild } from 'vue'

import CourseCodeBlock from './CourseCodeBlock.vue'

const markdown = new MarkdownIt({ html: false })
markdown.validateLink = (url) => /^https?:\/\//i.test(url)

const styles: Record<string, string> = {
  p: '',
  strong: 'font-semibold text-ink',
  em: 'italic',
  s: 'line-through',
  h2: 'mt-6 text-lg leading-snug font-semibold text-ink first:mt-0 [@container(width>=40rem)]:text-section-title',
  h3: 'mt-5 text-base font-semibold text-ink first:mt-0 [@container(width>=40rem)]:text-lg',
  ul: 'list-disc space-y-1.5 pl-5 marker:text-muted',
  ol: 'list-decimal space-y-1.5 pl-6 marker:text-body-strong',
  li: 'space-y-2 pl-1',
  blockquote: 'space-y-2 border-l-2 border-link pl-4 text-body',
  thead: 'border-b border-hairline-strong text-ink',
  tbody: 'divide-y divide-hairline-strong',
  tr: '',
  th: 'min-w-24 py-2 pr-4 align-top font-semibold last:pr-0',
  td: 'min-w-24 py-2.5 pr-4 align-top last:pr-0',
}

// 只把允许的 Markdown 节点转成 Vue 元素，模型文本和属性不作为 HTML 执行。
function container(token: Token, children: VNodeChild[]): VNodeChild {
  if (token.tag === 'a') {
    return h(
      'a',
      {
        href: token.attrGet('href'),
        target: '_blank',
        rel: 'noopener noreferrer',
        class: 'text-link underline underline-offset-4 focus-visible:outline-2',
      },
      children,
    )
  }
  if (token.tag === 'table') {
    return h(
      'div',
      {
        tabindex: 0,
        role: 'region',
        'aria-label': '回答表格，可横向滚动',
        class: 'overflow-x-auto focus-visible:outline-2 focus-visible:outline-link',
      },
      [h('table', { class: 'w-full text-left text-sm leading-6' }, children)],
    )
  }
  let tag = token.tag
  if (token.type === 'heading_open') tag = ['h1', 'h2'].includes(tag) ? 'h2' : 'h3'
  if (!Object.hasOwn(styles, tag)) return children
  const attrs = tag === 'ol' ? { start: token.attrGet('start') } : {}
  return h(tag, { class: styles[tag], ...attrs }, children)
}

function renderTokens(tokens: Token[]): VNodeChild[] {
  let index = 0
  // markdown-it 的开始和结束标记成对出现，列表、引用中也可能嵌套代码块。
  function readChildren(): VNodeChild[] {
    const nodes: VNodeChild[] = []
    while (index < tokens.length) {
      const token = tokens[index++]!
      if (token.hidden) continue
      if (token.nesting === -1) break
      if (token.nesting === 1) {
        nodes.push(container(token, readChildren()))
      } else if (token.type === 'inline') {
        nodes.push(...renderTokens(token.children ?? []))
      } else if (token.type === 'fence' || token.type === 'code_block') {
        nodes.push(
          h(CourseCodeBlock, {
            language: token.info.trim().split(/\s+/)[0] || null,
            code: token.content.replace(/\n$/, ''),
          }),
        )
      } else if (token.type === 'code_inline') {
        nodes.push(
          h(
            'code',
            { class: 'rounded bg-surface-soft px-1 py-0.5 font-mono text-sm text-ink' },
            token.content,
          ),
        )
      } else if (token.type === 'softbreak' || token.type === 'hardbreak') {
        nodes.push(h('br'))
      } else if (token.type === 'hr') {
        nodes.push(h('hr', { class: 'border-hairline-strong' }))
      } else {
        nodes.push(token.content)
      }
    }
    return nodes
  }
  return readChildren()
}

export default defineComponent({
  props: { text: { type: String, required: true } },
  setup(props) {
    return () =>
      h(
        'div',
        {
          class:
            'min-w-0 space-y-3 text-base leading-7 text-body-strong [@container(width>=40rem)]:space-y-4',
        },
        renderTokens(markdown.parse(props.text, {})),
      )
  },
})
</script>

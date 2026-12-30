// Formatted text in replies and comments. The text comes from reporters and agents, so nothing here builds HTML: the
// Markdown is parsed to a tree and React elements are made for the node types listed below, and only for those.
// Raw HTML comes out as the text it is, pictures are never loaded, and links lead to http, https or mailto only.
import { createElement as h, type ReactNode } from 'react'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes, RootContent } from 'mdast'

/** Marks in the text that become buttons, such as `[img1]`. `pattern` is global with one group, the number. */
export interface Refs {
  pattern: RegExp
  /** null leaves the text as it is. */
  render: (n: number) => ReactNode | null
}

const PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
/** Deeper quotes and lists are shown as they were written. */
const MAX_DEPTH = 12

/** The address, when it may be linked to. Relative addresses may not: they would lead into the console. */
export function safeHref(url: string): string | null {
  try {
    const parsed = new URL(url)
    return PROTOCOLS.has(parsed.protocol) ? parsed.href : null
  } catch {
    return null
  }
}

export function renderMarkdown(source: string, refs?: Refs): ReactNode[] {
  const asWritten = (node: Nodes) => source.slice(node.position!.start.offset, node.position!.end.offset)

  // A single line break stays one, as in the box where it was typed.
  function lines(value: string, key: string): ReactNode[] {
    return value.split('\n').flatMap((line, i) => (i === 0 ? [line] : [h('br', { key: `${key}br${i}` }), line]))
  }

  function text(value: string, key: string): ReactNode[] {
    if (!refs) return lines(value, key)
    const out: ReactNode[] = []
    let last = 0
    for (const match of value.matchAll(refs.pattern)) {
      const ref = refs.render(Number(match[1]))
      if (ref === null) continue
      out.push(...lines(value.slice(last, match.index), `${key}.${match.index}`), h('span', { key: `${key}ref${match.index}` }, ref))
      last = match.index + match[0].length
    }
    out.push(...lines(value.slice(last), `${key}.end`))
    return out
  }

  const all = (nodes: RootContent[], depth: number, key: string): ReactNode[] => nodes.flatMap((n, i) => one(n, depth, `${key}-${i}`))

  function one(node: RootContent, depth: number, key: string): ReactNode | ReactNode[] {
    if (depth > MAX_DEPTH) return text(asWritten(node), key)
    const inside = () => all('children' in node ? (node.children as RootContent[]) : [], depth + 1, key)
    switch (node.type) {
      case 'text':
        return text(node.value, key)
      // Shown, not interpreted.
      case 'html':
        return text(node.value, key)
      case 'paragraph':
        return h('p', { key }, inside())
      // Under the page's own headings.
      case 'heading':
        return h(`h${Math.min(6, node.depth + 2)}`, { key }, inside())
      case 'strong':
        return h('strong', { key }, inside())
      case 'emphasis':
        return h('em', { key }, inside())
      case 'blockquote':
        return h('blockquote', { key }, inside())
      case 'list':
        return h(node.ordered ? 'ol' : 'ul', { key, start: node.ordered && node.start != null && node.start !== 1 ? node.start : undefined }, inside())
      case 'listItem':
        // A tight list's items hold their text directly.
        return h(
          'li',
          { key },
          node.children.flatMap((child, i) => (child.type === 'paragraph' && !node.spread ? all(child.children, depth + 2, `${key}-${i}`) : one(child, depth + 1, `${key}-${i}`))),
        )
      case 'inlineCode':
        return h('code', { key }, node.value)
      case 'code':
        return h('pre', { key, tabIndex: 0 }, h('code', null, node.value))
      case 'thematicBreak':
        return h('hr', { key })
      case 'break':
        return h('br', { key })
      case 'link': {
        const href = safeHref(node.url)
        return href === null ? inside() : h('a', { key, href, title: href, target: '_blank', rel: 'noopener noreferrer nofollow' }, inside())
      }
      // Loading it would tell its server who is reading, so it is a link at most.
      case 'image': {
        const href = safeHref(node.url)
        const label = node.alt || 'picture'
        return href === null ? text(label, key) : h('a', { key, href, title: href, target: '_blank', rel: 'noopener noreferrer nofollow' }, label)
      }
      // References and their definitions, and anything else, as they were written.
      default:
        return text(asWritten(node), key)
    }
  }

  return all(fromMarkdown(source).children, 0, 'm')
}

/** Roughly what the text says, without its formatting, for a one-line summary. */
export function plainText(source: string): string {
  const words = (node: Nodes): string => ('value' in node ? node.value : 'children' in node ? (node.children as Nodes[]).map(words).join(node.type === 'root' || node.type === 'list' ? ' ' : '') : ' ')
  return words(fromMarkdown(source)).replace(/\s+/g, ' ').trim()
}

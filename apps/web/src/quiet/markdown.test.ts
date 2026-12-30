/// <reference types="node" />
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { plainText, renderMarkdown, safeHref, type Refs } from './markdown.ts'

const html = (source: string, refs?: Refs) => renderToStaticMarkup(createElement('div', null, renderMarkdown(source, refs))).slice(5, -6)

/** Every element and attribute of the output. The text between them is escaped, so it can hold no tag. */
function assertHarmless(source: string): string {
  const out = html(source)
  for (const [, tag, attributes] of out.matchAll(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g)) {
    assert.match(tag!, /^(p|h[3-6]|strong|em|blockquote|ul|ol|li|code|pre|hr|br|a|span)$/, `<${tag}> from ${source}`)
    for (const [, name, value] of attributes!.matchAll(/ ([^\s=/]+)(?:="([^"]*)")?/g)) {
      assert.match(name!, /^(href|title|target|rel|start|tabindex)$/i, `${name} from ${source}`)
      if (name === 'href') assert.match(value!, /^(https?:\/\/|mailto:)/, `${value} from ${source}`)
    }
  }
  return out
}

describe('renderMarkdown', () => {
  it('formats headings, lists, bold and code', () => {
    assert.equal(
      html('## Snap\n\n- one **bold** `code`\n- two\n\n```\nx < 1\n```\n\n1. a'),
      '<h4>Snap</h4><ul><li>one <strong>bold</strong> <code>code</code></li><li>two</li></ul><pre tabindex="0"><code>x &lt; 1</code></pre><ol><li>a</li></ol>',
    )
    assert.ok(!html('**really**').includes('*'))
  })

  it('keeps single line breaks', () => {
    assert.equal(html('one\ntwo'), '<p>one<br/>two</p>')
  })

  it('shows raw HTML as text', () => {
    for (const source of [
      '<script>alert(1)</script>',
      'a <img src=x onerror=alert(1)> b',
      '<iframe src="javascript:alert(1)"></iframe>',
      '<a href="javascript:alert(1)">x</a>',
      '<style>body{display:none}</style>',
      '<!-- <script> -->',
      '<svg><script>alert(1)</script></svg>',
      '<div\nonclick="alert(1)">x</div>',
      '- <form action=https://evil.example><input></form>',
      '# <img src=x onerror=alert(1)>',
      '**<script>x</script>**',
      '[<script>](https://example.com)',
    ]) {
      const out = assertHarmless(source)
      assert.match(out, /&lt;/, source)
    }
  })

  it('links only to http, https and mailto', () => {
    for (const source of [
      '[x](javascript:alert(1))',
      '[x](JaVaScRiPt:alert(1))',
      '[x]( javascript:alert(1))',
      '[x](&#106;avascript:alert(1))',
      '[x](&#x6A;&#x61;vascript&colon;alert(1))',
      '[x](<java\tscript:alert(1)>)',
      '[x](data:text/html;base64,PHNjcmlwdD4=)',
      '[x](vbscript:msgbox)',
      '[x](file:///etc/passwd)',
      '[x](/api/projects)',
      '[x](//evil.example)',
      '<javascript:alert(1)>',
      '![x](javascript:alert(1))',
      '[x][r]\n\n[r]: javascript:alert(1)',
      '![x][r]\n\n[r]: data:image/svg+xml,<svg onload=alert(1)>',
    ]) {
      assert.ok(!assertHarmless(source).includes('<a'), source)
    }
    assert.equal(html('[x](https://example.com/a)'), '<p><a href="https://example.com/a" title="https://example.com/a" target="_blank" rel="noopener noreferrer nofollow">x</a></p>')
    assert.match(html('<mailto:a@example.com>'), /href="mailto:a@example\.com"/)
    assert.equal(safeHref('java\nscript:alert(1)'), null)
  })

  it('cannot be broken out of an attribute', () => {
    for (const source of ['[x](https://example.com/"onmouseover="alert(1))', '[x](https://example.com "a\\" onmouseover=\\"alert(1)")', '```"><script>\ncode\n```', '[x](https://e.example/<script>)']) {
      assert.ok(!assertHarmless(source).includes('onmouseover="'), source)
    }
  })

  it('loads no pictures', () => {
    const out = assertHarmless('![tracker](https://evil.example/pixel.png)')
    assert.ok(!out.includes('<img'))
    assert.match(out, />tracker<\/a>/)
  })

  it('shows deep nesting as it was written, and does not fall over on long runs', () => {
    const deep = html(`${'> '.repeat(40)}end`)
    assert.ok(deep.split('<blockquote>').length < 20)
    assert.ok(deep.includes('end'))
    for (const source of ['> '.repeat(2000), '['.repeat(4000), '*a '.repeat(1300), '- '.repeat(2000)]) assertHarmless(source)
  })

  it('turns marks into buttons, but not inside code or unknown ones', () => {
    const refs: Refs = { pattern: /\[img(\d+)\]/g, render: (n) => (n === 1 ? createElement('a', { href: 'https://one.example/' }, 'image 1') : null) }
    assert.equal(html('See [img1] and [img2], `[img1]`', refs), '<p>See <span><a href="https://one.example/">image 1</a></span> and [img2], <code>[img1]</code></p>')
    assert.ok(html('- **at [img1]**', refs).includes('<strong>at <span>'))
  })
})

describe('plainText', () => {
  it('drops the formatting', () => {
    assert.equal(plainText('## Done\n\n- **moved** the `deck`\n- tested'), 'Done moved the deck tested')
  })
})

import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown } from '../Credits'

describe('Markdown', () => {
  it('renders headings, lists, paragraphs and several links in a line', () => {
    const html = renderToStaticMarkup(<Markdown text={'# One\n\nPlain <b>.\n\n- [a](https://a.test): x [b](https://b.test).\n- last\n'} />)
    expect(html).toMatch(/<h1[^>]*>One<\/h1><p>Plain &lt;b&gt;\.<\/p>/)
    expect(html).toMatch(/<a href="https:\/\/a\.test"[^>]*>a<\/a>: x <a href="https:\/\/b\.test"[^>]*>b<\/a>\.<\/li>/)
    expect(html.match(/<li/g)).toHaveLength(2)
  })

  it('leaves no markdown showing in the real credits', () => {
    const text = renderToStaticMarkup(<Markdown text={readFileSync('CREDITS.md', 'utf8')} />).replace(/<[^>]+>/g, '')
    expect(text).not.toMatch(/\]\(|^#|^- /m)
  })
})

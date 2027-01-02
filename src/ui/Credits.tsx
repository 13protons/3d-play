import { Fragment, type ReactNode } from 'react'
import credits from '../../CREDITS.md?raw'
import { mainPath } from '../appRoutes'

const LINK = /\[([^\]]+)\]\((https?:[^)\s]+)\)/

function withLinks(text: string): ReactNode {
  // Splitting on a pattern with two groups gives: text, label, address, text, …
  return text.split(LINK).map((piece, i, all) => {
    if (i % 3 === 2) return null
    return i % 3 === 1 ? <a key={i} href={all[i + 1]} style={{ color: '#9cd8ff' }}>{piece}</a> : <Fragment key={i}>{piece}</Fragment>
  })
}

/** shortcut: only headings, `- ` lists, one-line paragraphs and links; take a markdown library when CREDITS.md needs more. */
export function Markdown({ text }: { text: string }) {
  return text.split(/\n{2,}/).filter((block) => block.trim()).map((block, i) => {
    const heading = /^(#{1,3}) (.+)/.exec(block)
    if (heading) {
      const Level = `h${heading[1].length}` as 'h1' | 'h2' | 'h3'
      return <Level key={i} style={{ fontWeight: 400 }}>{heading[2]}</Level>
    }
    if (block.startsWith('- ')) {
      return <ul key={i} style={{ paddingLeft: 20 }}>{block.trim().split('\n').map((line) => <li key={line} style={{ marginBottom: 8 }}>{withLinks(line.slice(2))}</li>)}</ul>
    }
    return <p key={i}>{withLinks(block)}</p>
  })
}

export function Credits() {
  return (
    <div style={{ position: 'absolute', inset: 0, overflowY: 'auto', background: '#0a0a12', color: 'white', fontFamily: 'monospace' }}>
      <main style={{ maxWidth: 760, margin: '0 auto', padding: '32px 20px 64px', lineHeight: 1.6 }}>
        <a href={mainPath} style={{ color: '#9cd8ff' }}>Back to main</a>
        <Markdown text={credits} />
      </main>
    </div>
  )
}

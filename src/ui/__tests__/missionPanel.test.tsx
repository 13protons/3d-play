import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MissionPanel } from '../MissionPanel'

const state = vi.hoisted(() => ({ mission: { title: 'Land on the Moon', landOn: 'moon' }, status: 'active' }))
vi.mock('../../state/mission', () => ({ useMissionStore: (select: (s: typeof state) => unknown) => select(state) }))

function panel(status: 'active' | 'success' | 'failed') {
  state.status = status
  const markup = renderToStaticMarkup(<MissionPanel onRetry={() => {}} onExit={() => {}} />)
  return {
    markup,
    box: /^<div[^>]*>/.exec(markup)![0],
    buttons: [...markup.matchAll(/<button[^>]*?(?:pointer-events:(\w+))?"?>([^<]*)</g)].map(([, pointer, label]) => [label, pointer]),
  }
}

describe('MissionPanel', () => {
  it('keeps to a banner at the top after a landing, and takes only clicks on its buttons', () => {
    const { markup, box, buttons } = panel('success')
    expect(markup).toContain('Mission complete')
    expect(box).toContain('top:16px')
    expect(box).toContain('pointer-events:none')
    expect(buttons).toEqual([['Fly again', 'auto'], ['Exit to Menu', 'auto']])
  })

  it('shows a dialog after a crash', () => {
    const { markup, box, buttons } = panel('failed')
    expect(markup).toContain('The craft was destroyed')
    expect(box).toContain('top:30%')
    expect(box).toContain('pointer-events:auto')
    expect(buttons.map(([label]) => label)).toEqual(['Try again', 'Exit to Menu'])
  })

  it('shows only the objective while flying', () => {
    expect(panel('active').buttons).toEqual([])
  })
})

// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Row } from '@agentmux/automation'
import { AutomationWorkbench } from '../src/automation'

it('keeps focus on the original receiver as its full identity arrives, until explicit selection', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const create = vi.fn()
  const row = (id: string, label: string): Row => ({
    ref: { kind: 'schedule', hostId: 'local', scheduleId: id },
    targetHostId: 'remote',
    target: { kind: 'agent', id, label },
    title: id, ruleLabel: 'Daily', origin: 'manual', state: 'active', basis: id, actions: ['inspect'],
  })
  const render = (receiver: Row) => act(() => root.render(
    <AutomationWorkbench
      hosts={[
        { hostId: 'local', label: 'Laptop', page: { rows: [row('other', 'Review'), receiver], coverage: [], asOf: 1 } },
        { hostId: 'remote', label: 'Studio' },
      ]}
      renderTarget={item => <strong>{item.target.label}</strong>}
      onRefresh={vi.fn()} onManage={vi.fn()} onCreate={create}
    />
  ))
  try {
    render(row('receiver', 'receiver'))
    const directory = container.querySelector('.aw-directory')!
    const all = directory.querySelector('button')!
    all.focus()
    act(() => { all.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    const focused = directory.querySelector<HTMLButtonElement>('button:last-of-type')!
    expect(document.activeElement).toBe(focused)
    const receiver = row('receiver', 'Review · Frontend')
    render(receiver)
    expect(document.activeElement).toBe(focused)
    expect(focused.title).toBe('Review · Frontend · Studio · receiver')
    expect(all.getAttribute('aria-pressed')).toBe('true')
    const menu = container.querySelector<HTMLButtonElement>('.aw-target-menu')!
    expect(menu.textContent).toContain('All targets')
    act(() => menu.click())
    expect(menu.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('.aw-target-panel button[title*="Studio · receiver"]')).toBe(focused)
    expect(container.querySelectorAll('.aw-rule')).toHaveLength(2)
    act(() => focused.click())
    expect(menu.textContent).toContain('Review · Frontend')
    expect(menu.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(menu)
    expect(container.querySelectorAll('.aw-rule')).toHaveLength(1)
    act(() => container.querySelector<HTMLButtonElement>('.aw-create')!.click())
    expect(create).toHaveBeenCalledExactlyOnceWith(receiver)
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})

// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentTimelineSnapshot } from '@agentmux/core'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { FocusContextRow } from '../src/renderer/src/components/FocusContextRow'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'

vi.mock('../src/renderer/src/components/AgentAvatar', async original => ({ ...await original<typeof import('../src/renderer/src/components/AgentAvatar')>(), AgentAvatar: () => createElement('span') }))
const dom = composerDOM({ agentInformation: true }), select = vi.fn()
const reply = '已核对原会话的长回复。保留这段完整历史摘录，不将它当作正在执行或新的结果。'
const reason = 'Runtime interrupted the original Run; the original Session and its retained records remain available.'
function facts(id: string, interrupted = false) {
  const session = composerSession(id), now = Date.now()
  session.processState = interrupted ? 'interrupted' : 'running'
  session.status = { state: 'running', source: 'run-process', observedAt: now, ...(interrupted ? { detail: reason } : {}) }
  const timeline: AgentTimelineSnapshot = { agentSessionId: id, sourceHostId: 'local', revision: 1, items: [{
    id: 'reply-' + id, agentSessionId: id, kind: 'assistant_message', source: 'native-hook', status: 'complete',
    title: 'Reply', content: reply + ' ' + id, createdAt: now - 1000, updatedAt: now - 1000
  }] }
  return { session, timeline, context: agentContextForSession(session, timeline, '同名任务', composerConfig.workspaces[0], null) }
}
const card = (id: string) => dom.container.querySelector<HTMLButtonElement>(`button.focus-context[data-session-id="${id}"]`)!
beforeEach(() => { select.mockClear() })

it('keeps the historical excerpt, exact time and a short route back to the interrupted session', async () => {
  const f = facts('interrupted-summary', true), reads = vi.spyOn(api.sessions, 'historyPage')
  useAppStore.setState({ sessions: [f.session], timelines: { [f.session.id]: f.timeline } })
  const before = useAppStore.getState()
  await dom.render(<FocusContextRow context={f.context} topic={{ id: 'group-original', name: '原 Topic', summary: null }} selected={false} onSelect={select} />)
  const node = card(f.session.id)
  expect(node.querySelector('.focus-context__recap')?.textContent).toBe(reply + ' ' + f.session.id)
  expect(node.querySelector('.focus-context__recap')?.getAttribute('title')).toContain('Last reply observation')
  expect(node.querySelector('.focus-context__activity')).toBeNull()
  const footer = node.parentElement?.querySelector('[data-focus-card-footer]')
  const recovery = footer?.querySelector<HTMLButtonElement>('.focus-context__recovery-route')
  expect(footer?.querySelector('[data-focus-zone-tags]')?.textContent).toBe('原 Topic')
  expect(recovery?.getAttribute('aria-label')).toContain('Open session')
  expect(recovery?.getAttribute('aria-description')).toBe(reason)
  expect(recovery?.querySelector('[data-recovery="unconfirmed"]')?.getAttribute('title')).toBe(reason)
  expect(footer?.querySelector('.focus-context__state')?.getAttribute('title')).toBe('Run interrupted · ' + reason)
  expect(recovery?.textContent).toBe('Recovery unconfirmed')
  expect(footer?.querySelector('.focus-context__footer-status')).toBeNull()
  expect(footer?.querySelectorAll('[data-focus-state-icon]')).toHaveLength(1)
  const time = node.querySelector<HTMLTimeElement>('.focus-context__scan-meta time')
  expect(time?.dateTime).toBe(new Date(f.timeline.items[0]!.updatedAt).toISOString())
  expect(time?.title).toContain('Last activity')
  expect(node.querySelector('.focus-context__identity time')).toBe(time)
  expect(node.parentElement?.querySelector('[data-focus-card-footer] [data-focus-state-icon]')?.getAttribute('data-focus-state-icon')).toBe('unknown')
  expect(node.getAttribute('aria-label')).toContain(reason)
  expect(reads).not.toHaveBeenCalled(); expect(select).not.toHaveBeenCalled()
  await act(async () => recovery?.click())
  expect(select).toHaveBeenCalledExactlyOnceWith(f.session.id, expect.any(Object))
  for (const key of ['sessions', 'timelines', 'agentComposerDrafts', 'agentFocus'] as const) expect(useAppStore.getState()[key]).toBe(before[key])
})

it('unclutters an old excerpt while keeping the actual unconfirmed activity explanation available', async () => {
  const f = facts('unknown-summary')
  expect(f.context.detailKind).toBe('observation')
  useAppStore.setState({ sessions: [f.session], timelines: { [f.session.id]: f.timeline } })
  await dom.render(<FocusContextRow context={f.context} selected={false} onSelect={select} />)
  expect(card(f.session.id).querySelector('.focus-context__recap')?.textContent).toContain(reply)
  expect(card(f.session.id).querySelector('.focus-context__activity')).toBeNull()
  expect(card(f.session.id).parentElement?.querySelector('[data-focus-card-footer] .focus-context__state')?.getAttribute('title')).toBe(f.context.detail)
  expect(card(f.session.id).getAttribute('aria-label')).toContain(f.context.detail)
  expect(card(f.session.id).parentElement?.querySelector('.focus-context__footer-status')).toBeNull()
  expect(card(f.session.id).parentElement?.querySelector('[data-focus-card-footer] [data-focus-state-icon="unknown"]')).not.toBeNull()
  expect(card(f.session.id).parentElement?.querySelector('[data-focus-card-footer] [data-icon-animation="work"]')).toBeNull()
})

it('keeps one labelled time slot and leaves it empty without known evidence', async () => {
  const f = facts('clock-summary'), interactionAt = Date.now() - 12 * 60_000
  await dom.render(<FocusContextRow context={f.context} interactionAt={interactionAt} selected={false} onSelect={select} />)
  const node = card(f.session.id)
  const times = node.querySelectorAll<HTMLTimeElement>('time')
  expect(times).toHaveLength(1)
  expect(times[0]!.title).toContain('Last interaction')
  expect(times[0]!.dateTime).toBe(new Date(interactionAt).toISOString())
  await dom.render(<FocusContextRow context={{ ...f.context, lastActivityAt: null }} selected={false} onSelect={select} />)
  expect(card(f.session.id).querySelector('time')).toBeNull()
})

it('keeps an unknown Run visible beside the held excerpt and provides the full cause on demand', async () => {
  const f = facts('unobserved-summary', true)
  f.session.runUnobserved = true
  const missing = 'Original Run observation unavailable'
  f.session.status = { ...f.session.status, detail: missing }
  const context = agentContextForSession(f.session, f.timeline, '原任务', composerConfig.workspaces[0], null)
  useAppStore.setState({ sessions: [f.session], timelines: { [f.session.id]: f.timeline } })
  await dom.render(<FocusContextRow context={context} selected={false} onSelect={select} />)
  const node = card(f.session.id)
  expect(node.querySelector('.focus-context__recap')?.textContent).toContain(reply)
  expect(node.querySelector('.focus-context__activity')).toBeNull()
  expect(node.getAttribute('aria-label')).toContain('Run not observed')
  expect(node.getAttribute('aria-label')).not.toContain('Run interrupted')
  expect(context.detail).toBe('Run not observed · ' + missing)
  expect(node.parentElement?.querySelector('[data-focus-card-footer] .focus-context__state')?.getAttribute('title')).toBe(context.detail)
  const route = node.parentElement?.querySelector<HTMLButtonElement>('.focus-context__recovery-route')
  expect(route?.textContent).toBe('Recovery unconfirmed')
  expect(route?.getAttribute('aria-description')).toBe(missing)
  expect(node.parentElement?.querySelector('[data-focus-card-footer] [data-focus-state-icon="unknown"]')).not.toBeNull()
  await act(async () => { node.focus(); node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  expect(document.querySelector('.focus-context-hover .agent-information-reader__service')?.textContent).toContain(missing)
  expect(select).not.toHaveBeenCalled()
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
})

it('selects the exact same-name Agent while retaining separate excerpts and original Runs', async () => {
  const first = facts('summary-first', true), second = facts('summary-second', true)
  useAppStore.setState({ sessions: [first.session, second.session], timelines: { [first.session.id]: first.timeline, [second.session.id]: second.timeline } })
  const before = useAppStore.getState()
  await dom.render(<><FocusContextRow context={first.context} selected={false} onSelect={select} /><FocusContextRow context={second.context} selected={false} onSelect={select} /></>)
  expect(dom.container.querySelectorAll('.focus-context')).toHaveLength(2)
  expect(card(first.session.id).querySelector('.focus-context__recap')?.textContent).toContain(first.session.id)
  expect(card(second.session.id).querySelector('.focus-context__recap')?.textContent).toContain(second.session.id)
  expect(dom.container.querySelectorAll('button button')).toHaveLength(0)
  await act(async () => card(second.session.id).click())
  expect(select).toHaveBeenCalledExactlyOnceWith(second.session.id, expect.any(Object))
  select.mockClear()
  const route = card(second.session.id).parentElement?.querySelector<HTMLButtonElement>('.focus-context__recovery-route')
  await act(async () => route?.click())
  expect(select).toHaveBeenCalledExactlyOnceWith(second.session.id, expect.any(Object))
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it('uses the original keyboard reader for the full title and cause without choosing or recovering an Agent', async () => {
  const f = facts('keyboard-summary', true)
  const name = '检查原会话的恢复布局、长标题和 Collection 标签在不同窗口宽度下的完整呈现'
  useAppStore.setState({ sessions: [f.session], timelines: { [f.session.id]: f.timeline } })
  const before = useAppStore.getState()
  await dom.render(<FocusContextRow context={{ ...f.context, name }} selected={false} onSelect={select} />)
  const node = card(f.session.id)
  expect(node.querySelector('.focus-context__identity strong')?.getAttribute('title')).toBe(name)
  expect(node.getAttribute('aria-keyshortcuts')?.split(' ')).toContain('ArrowDown')
  await act(async () => { node.focus(); node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  const preview = document.querySelector<HTMLElement>('.focus-context-hover')
  expect(preview).not.toBeNull()
  expect(preview!.hasAttribute('data-focus-card-reader')).toBe(true)
  expect(preview!.querySelector('.agent-information-reader__name strong')?.textContent).toBe(name)
  expect(preview!.querySelector('.agent-information-reader__service')?.textContent).toContain(reason)
  expect(select).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
})

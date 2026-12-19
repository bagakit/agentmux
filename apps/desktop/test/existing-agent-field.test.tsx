// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { ExistingAgentTarget } from '../src/renderer/src/lib/session-presentation'
import { ExistingAgentField } from '../src/renderer/src/components/ExistingAgentField'
import { handoffAgentTask } from '../src/renderer/src/lib/agent-task-handoff'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { focusRecipients, queueFocusQuery, selectFocusAgent } from '../src/renderer/src/lib/focus-selection'
import { createAgentDirectorySelector } from '../src/renderer/src/lib/agent-directory'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { installFocusDirectorySource } from './helpers/focus-agent-directory-source'

const dom = composerDOM()
const trigger = () => dom.container.querySelector<HTMLButtonElement>('[aria-label="Existing Agent"]')!
const open = () => act(async () => trigger().click())
const rows = () => [...document.querySelectorAll<HTMLButtonElement>('.selection-field__menu [role="option"]')]
const rowIds = () => rows().map(row => JSON.parse(row.dataset.value!)[1])
const sources = [{ hostId: 'local', agentSessionId: 'agent-1' }]
const render = (onSelect: (target: ExistingAgentTarget) => void, target: ExistingAgentTarget | null = null, allowedExecutorIds?: string[]) =>
  dom.render(<ExistingAgentField target={target} sources={sources} allowedExecutorIds={allowedExecutorIds} busy={false} container={null} onSelect={onSelect} />)
async function search(text: string) {
  const input = document.querySelector<HTMLInputElement>('[aria-label="Find existing agent"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('preserves the directory pin and ranks exact, prefix and substring matches across visible and indexed fields', async () => {
  const pick = vi.fn()
  useAppStore.setState({ sessions: ['agent-1', 'exact', 'prefix', 'part'].map(id => composerSession(id)),
    pinnedItems: { 'focus:agents:any-project': ['pinned-only:' + JSON.stringify(['host', 'local', 'part'])] },
    agentNames: { exact: 'Read', part: 'A quick read', prefix: 'Reading' } })
  await render(pick)
  await open()
  expect(rowIds()).toEqual(['part', 'exact', 'prefix'])
  await search(' ReAD ')
  expect(rowIds()).toEqual(['exact', 'prefix', 'part'])
  await search('Project')
  expect(rowIds()).toEqual(['part', 'exact', 'prefix'])
  await search('This Mac')
  expect(rowIds()).toEqual(['part', 'exact', 'prefix'])
  expect(pick).not.toHaveBeenCalled()
})

it('retains reference-only rows with a reason while allowing a bound local session without a unique @ link', async () => {
  installFocusDirectorySource()
  const entries = createAgentDirectorySelector()(useAppStore.getState())
  expect(entries.find(entry => entry.agentSessionId === 'pinned-foreign')?.reference).toContain('remote-worker')
  expect(entries.find(entry => entry.hostId === 'local' && entry.agentSessionId === 'same')?.reference).toBeNull()
  const pick = vi.fn()
  await render(pick)
  await open()
  const published = rows()[0]!
  expect(published.textContent).toContain('pinned-foreign')
  expect(published.textContent).toContain('仅有来源记录，无法投递')
  expect(published.disabled).toBe(true)
  await act(async () => published.click())
  expect(pick).not.toHaveBeenCalled()
  const local = rows().find(row => row.textContent?.includes('Local task'))!
  expect(local.disabled).toBe(false)
  await act(async () => local.click())
  expect(pick).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', sessionId: 'same', presentationSessionId: 'same', runtimeId: 'space-runtime' })
})

it('excludes the exact source, retains a different Host, and explains action and identity restrictions', async () => {
  const source = composerSession(), remote = { ...source, id: 'workface', hostId: 'remote', control: { ...source.control, hostId: 'remote' } }
  const pick = vi.fn()
  useAppStore.setState({ sessions: [source, remote, composerSession('restricted', 'other'), { ...composerSession('moved'), hostId: 'changed' }] })
  await render(pick, null, ['codex'])
  await open()
  expect(rows()).toHaveLength(3)
  expect(rows().filter(row => row.disabled).map(row => row.textContent).join()).toContain('此动作不支持 other')
  expect(rows().filter(row => row.disabled).map(row => row.textContent).join()).toContain('无法确认原会话身份')
  const enabled = rows().filter(row => !row.disabled)
  expect(enabled).toHaveLength(1)
  expect(enabled[0]!.textContent).toContain('remote · agent-1')
  await act(async () => enabled[0]!.click())
  expect(pick).toHaveBeenCalledExactlyOnceWith({ hostId: 'remote', sessionId: 'agent-1', presentationSessionId: 'workface' })
})

it('requires explicit selection of a replacement presentation for the same Host and SID', async () => {
  const pick = vi.fn()
  useAppStore.setState({ sessions: [{ ...composerSession('same'), id: 'new' }] })
  await render(pick, { hostId: 'local', sessionId: 'same', presentationSessionId: 'old' })
  expect(dom.container.textContent).toContain('无法确认原目标')
  await open()
  expect(rows()[0]!.getAttribute('aria-selected')).toBe('false')
  expect(pick).not.toHaveBeenCalled()
  await act(async () => rows()[0]!.click())
  expect(pick).toHaveBeenCalledExactlyOnceWith({ hostId: 'local', sessionId: 'same', presentationSessionId: 'new' })
})

it.each([1, 1000])('reads no candidate labels when closed with %i other agents, before or after picking', async count => {
  let reads = 0
  const sessions = Array.from({ length: count }, (_, i) => ({ ...composerSession('other-' + i), get label() { reads++; return 'Neighbor' } }))
  useAppStore.setState({ sessions: [composerSession('selected'), ...sessions] })
  const pick = vi.fn()
  await render(pick)
  expect(reads).toBe(0)
  await open()
  expect(reads).toBeGreaterThanOrEqual(count)
  await act(async () => rows().find(row => row.textContent?.includes('selected'))!.click())
  expect(pick).toHaveBeenCalledOnce()
  reads = 0
  await render(pick, pick.mock.calls[0]![0])
  await act(async () => useAppStore.setState({ agentNames: { selected: 'Later name' } }))
  expect(trigger().textContent).toContain('Later name')
  expect(reads).toBe(0)
})

const transport = (runtimeId: string) => ({ runtimeId, state: 'connected', transport: 'ssh', fallback: false, establishedAt: 1, observedAt: 2 } as const)
function routedAgent(hostId: string, sid = 'agent-1') {
  const agent = composerSession(sid)
  return { ...agent, id: hostId + '-' + sid, hostId, control: { ...agent.control, hostId } }
}

it('keeps ordinary routes separate from mounted access and counts each known Runtime/SID once', () => {
  const sessions = [routedAgent('first'), routedAgent('alias'), routedAgent('peer'), routedAgent('unconfirmed'), routedAgent('alias', 'second')]
  useAppStore.setState({ sessions, hostTransports: { first: transport('same'), alias: transport('same'), peer: transport('different') } })
  const selection = new Map(sessions.map(session => [session.id, selectFocusAgent(agentContextForSession(session, undefined, undefined, undefined, null))]))
  expect(selection.get('first-agent-1')).toMatchObject({ sid: 'agent-1', hostId: 'first', runtimeId: 'same' })
  expect(selection.get('first-agent-1')!.source).toBeUndefined()
  expect(selection.get('unconfirmed-agent-1')!.runtimeId).toBeUndefined()
  expect(focusRecipients(selection).map(item => item.contextId)).toEqual(['first-agent-1', 'peer-agent-1', 'unconfirmed-agent-1', 'alias-second'])
  useAppStore.setState({ hostTransports: { unconfirmed: transport('same') } })
  const confirmed = focusRecipients(selection)
  expect(confirmed.map(item => item.contextId)).toEqual(['first-agent-1', 'peer-agent-1', 'alias-second'])
  expect(confirmed[0]).toBe(selection.get('first-agent-1'))
})

it('excludes same-Runtime aliases in the open and closed picker and rechecks a previously selected target before handoff', async () => {
  const pick = vi.fn(), send = vi.fn(() => true)
  const target = { hostId: 'alias', sessionId: 'agent-1', presentationSessionId: 'alias-agent-1' }
  const source = { hostId: 'first', agentSessionId: 'agent-1', runtimeId: 'original-runtime' }
  const sessions = [routedAgent('first'), routedAgent('alias'), routedAgent('peer'), routedAgent('alias', 'second')]
  const routes = { alias: transport('original-runtime'), peer: transport('other-runtime') }
  useAppStore.setState({ sessions, send, hostTransports: { peer: routes.peer }, agentNames: { [target.presentationSessionId]: 'Preselected Agent' } })
  await dom.render(<ExistingAgentField target={target} sources={[source]} onSelect={pick} busy={false} container={null} />)
  expect(trigger().textContent).toContain('Preselected Agent')
  await act(async () => useAppStore.setState({ hostTransports: routes }))
  expect(dom.container.textContent).toContain('无法确认原目标')
  await open()
  expect(rows().map(row => JSON.parse(row.dataset.value!)).sort()).toEqual([['alias', 'second'], ['peer', 'agent-1']])
  const task = { prompt: 'Inspect this selection.' }
  expect(handoffAgentTask(target, task, vi.fn(), [source]).state).toBe('not-queued')
  expect(send).not.toHaveBeenCalled()
  const peer = { ...target, hostId: 'peer', presentationSessionId: 'peer-agent-1' }
  expect(handoffAgentTask(peer, task, vi.fn(), [source]).state).toBe('queued')
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0]).toContain(peer.presentationSessionId)
  expect(pick).not.toHaveBeenCalled()
})

it('resolves missing source Runtime evidence from the current route without matching an unrelated SID', async () => {
  const send = vi.fn(() => true)
  useAppStore.setState({ sessions: [composerSession(), routedAgent('alias'), routedAgent('alias', 'second')], send,
    hostTransports: { local: transport('one'), alias: transport('one') } })
  await render(vi.fn())
  await open()
  expect(rowIds()).toEqual(['second'])
  const alias = { hostId: 'alias', sessionId: 'agent-1', presentationSessionId: 'alias-agent-1' }
  expect(handoffAgentTask(alias, { prompt: 'Existing task' }, vi.fn(), sources).state).toBe('not-queued')
  expect(send).not.toHaveBeenCalled()
})

it('does not queue a selected query on a different confirmed Runtime that reused the same Host and SID', () => {
  const session = routedAgent('route'), send = vi.fn(() => true)
  useAppStore.setState({ sessions: [session], send, hostTransports: { route: transport('original') } })
  const selected = selectFocusAgent(agentContextForSession(session, undefined, undefined, undefined, null))
  const submit = () => queueFocusQuery([selected], 'Read this.', [], vi.fn()).get(selected)
  useAppStore.setState({ hostTransports: { route: transport('replacement') } })
  expect(submit()).toBe('Not queued')
  useAppStore.setState({ hostTransports: {} })
  expect(submit()).toBe('Not queued')
  expect(send).not.toHaveBeenCalled()
  useAppStore.setState({ hostTransports: { route: transport('original') } })
  expect(submit()).toBe('Queued')
  expect(send).toHaveBeenCalledTimes(1)
})

it.each(['replacement', 'conflict'] as const)('keeps the selected Runtime through a Host %s with the same presentation and SID', async change => {
  const pick = vi.fn<(target: ExistingAgentTarget) => void>(), send = vi.fn(() => true)
  const session = routedAgent('route')
  useAppStore.setState({ sessions: [session], send, hostTransports: { route: transport('original') } })
  const field = (target: ExistingAgentTarget | null) =>
    dom.render(<ExistingAgentField target={target} sources={[]} onSelect={pick} busy={false} container={null} />)
  await field(null)
  await open()
  await act(async () => rows()[0]!.click())
  const original = pick.mock.calls[0]![0]
  expect(original).toEqual({ hostId: 'route', sessionId: 'agent-1', presentationSessionId: session.id, runtimeId: 'original' })
  await field(original)
  const submit = () => handoffAgentTask(original, { prompt: 'Check this input.' }, vi.fn(), []).state
  await act(async () => useAppStore.setState({
    hostTransports: { route: transport('replacement') },
    ...(change === 'conflict' && { config: { ...composerConfig, hosts: [...composerConfig.hosts,
      { id: 'route', kind: 'ssh' as const, label: 'Route', hostname: 'route.invalid', runtimeId: 'original' }] } })
  }))
  expect(dom.container.textContent).toContain('无法确认原目标')
  await open()
  expect(rows()[0]!.getAttribute('aria-selected')).toBe('false')
  expect(submit()).toBe('not-queued')
  expect(send).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ hostTransports: { route: transport('original') } }))
  expect(rows()[0]!.getAttribute('aria-selected')).toBe('true')
  expect(submit()).toBe('queued')
  expect(send).toHaveBeenCalledTimes(1)
})

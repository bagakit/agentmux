// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { Row } from '@agentmux/automation'
import { nameTargetKey } from '@agentmux/core/spatial-graph'
import { conversationRevision } from '@agentmux/core/conversation'
import { applyAgentTimelineMutation } from '@agentmux/core/timeline'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { CreateArrangement } from '../src/renderer/src/components/automation/CreateArrangement'
import { agentReference, createAutomationAgentSelector } from '../src/renderer/src/components/automation/automation-agents'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { agentScheduleTarget } from '../src/renderer/src/lib/schedule-draft'
import { sessionNameMetadataKey } from '../src/renderer/src/lib/session-name-metadata'
import { replaceSessionPresentationAt } from '../src/renderer/src/lib/session-presentation'
import { patchSessionTimelines } from '../src/renderer/src/lib/session-timeline-patch'
import { useAppStore } from '../src/renderer/src/store'
import { deferred } from './helpers/deferred'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM({ agentInformation: true })
const original = composerSession('view')
const agent = { ...original, control: { ...original.control, agentSessionId: 'session' } }
const retained = { hostId: 'local', agentSessionId: 'session', state: 'retired' as const, providerId: agent.providerId,
  executorId: agent.executorId, label: 'Codex', workspacePath: agent.workspacePath, promptTitle: 'Release notes' }
function rule(id: string, agentSessionId: string): Row {
  return { target: { kind: 'agent', id, label: id }, title: 'Check ' + agentSessionId,
    ref: { kind: 'schedule', hostId: 'local', scheduleId: id }, agentSessionId,
    ruleLabel: 'Daily', origin: 'manual', state: 'active', basis: 'basis', actions: ['inspect'] }
}
async function show(rows: Row[], onClose = vi.fn()) {
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const list = vi.spyOn(api.automation, 'workspace').mockResolvedValue({ rows, asOf: 1, coverage: [] })
  await dom.render(<AutomationOverview onBack={undefined} onClose={onClose} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  await vi.waitFor(() => expect(dom.container.querySelector('.aw-rule')).toBeTruthy())
  return list
}

it('recognizes an archived subject and keeps the selected receiver when its live Focus name arrives', async () => {
  useAppStore.setState({ sessions: [] })
  const list = await show([rule('durable-1', 'session'), rule('durable-2', 'other')])
  const selected = '.aw-directory [data-level="item"]'
  await dom.click(selected)
  const button = dom.container.querySelector<HTMLButtonElement>(selected)!
  expect(button.textContent).toContain('durable-1')
  await act(async () => useAppStore.setState({ sessionNameMetadata: { [sessionNameMetadataKey('local', 'session')]: retained } }))
  expect(button.querySelector('.focus-task-list__title')?.textContent).toBe('Release notes')
  expect(button.querySelector('.agent-avatar')?.getAttribute('data-executor-id')).toBe(agent.executorId)
  expect(button.title).toContain('durable-1')
  await dom.click('.aw-rule')
  await act(async () => useAppStore.setState({ sessions: [agent], agentNames: { view: '发布审查', session: 'Wrong projection' } }))
  expect(button.getAttribute('aria-pressed')).toBe('true')
  expect(button.textContent).toContain('发布审查')
  for (const selector of ['.aw-detail .automation-agent', '.aw-rule-pair .automation-agent']) {
    expect(dom.container.querySelector(selector)?.textContent, selector).toContain('发布审查')
  }
  expect(dom.container.querySelectorAll('.aw-rule')).toHaveLength(1)
  expect(dom.container.querySelector('.aw-target-menu')?.textContent).toContain('发布审查')
  expect(list).toHaveBeenCalledOnce()
})

it('keeps same-name destinations distinct in both layouts and still searches the original durable ID', async () => {
  useAppStore.setState({ sessions: [agent, composerSession('other')], agentNames: { view: 'Reviewer', other: 'Reviewer' } })
  await show([rule('durable-1', 'session'), rule('durable-2', 'other')])
  const buttons = Array.from(dom.container.querySelectorAll('.aw-directory [data-level="item"]'))
  expect(buttons).toHaveLength(2)
  expect(buttons[0]!.textContent).not.toBe(buttons[1]!.textContent)
  await dom.click('.aw-target-menu')
  expect(dom.container.querySelector('.aw-targets[data-expanded=true]')?.textContent).toContain('able-2')
  await dom.click('.aw-target-menu')
  const names = Array.from(dom.container.querySelectorAll('.aw-rule-pair .automation-agent'), item => item.textContent)
  expect(names.some(label => label?.includes('Reviewer · able-1'))).toBe(true)
  expect(names.some(label => label?.includes('Reviewer · able-2'))).toBe(true)
  await dom.click('.aw-filter-button')
  const search = dom.container.querySelector<HTMLInputElement>('input[type="search"]')!
  expect(search.getAttribute('aria-label')).toBe('Search rules or targets')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'DURABLE-2')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(dom.container.querySelectorAll('.aw-rule')).toHaveLength(1)
  expect(dom.container.querySelector('.aw-rule')?.textContent).toContain('Check other')
})

it.each(['schedule', 'progress'] as const)('only preselects a confirmed current Session from a %s', async kind => {
  const successor = composerSession('successor')
  useAppStore.setState({ sessions: [agent, successor] })
  const saved = rule('owner', agent.control.agentSessionId)
  const row: Row = { ...saved, targetHostId: 'local', ref: kind === 'schedule' ? saved.ref
    : { hostId: 'local', kind, loopId: 'loop', agentId: saved.target.id } }
  const schedules = vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const list = await show([row])
  await dom.click('.aw-directory [data-level="item"]')
  const picker = () => document.querySelector<HTMLSelectElement>('[aria-label="Automation destination"]')!
  await dom.click('.aw-create')
  expect(picker().value).toBe('')
  expect(schedules).not.toHaveBeenCalled()
  expect(picker().options).toHaveLength(3)
  await act(async () => document.querySelector<HTMLButtonElement>('.automation-window__target header button')!.click())
  list.mockResolvedValue({ asOf: 2, coverage: [], rows: [{ ...row, currentAgentSessionId: successor.control.agentSessionId }] })
  await dom.click('[aria-label="Refresh"]')
  await dom.click('.aw-create')
  expect(picker().value).toBe(JSON.stringify(agentScheduleTarget(successor)))
  expect(schedules).toHaveBeenCalledExactlyOnceWith({ target: agentScheduleTarget(successor) })
})

it('updates the destination text without switching the schedule or its draft', async () => {
  useAppStore.setState({ sessions: [agent], agentNames: { view: 'Reviewer' } })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  await dom.render(<CreateArrangement initialAgent={agent} onSaved={vi.fn()} />)
  const picker = dom.container.querySelector<HTMLSelectElement>('[aria-label="Automation destination"]')!
  const target = picker.value
  const draft = dom.container.querySelector('[aria-label="Arranged message"]')
  expect(picker.selectedOptions[0]?.textContent).toContain('Reviewer')
  await act(async () => useAppStore.setState({ agentNames: { view: 'Renamed' } }))
  expect(picker.value).toBe(target)
  expect(picker.selectedOptions[0]?.textContent).toContain('Renamed')
  expect(dom.container.querySelector('[aria-label="Arranged message"]')).toBe(draft)
})

function firstInput(agentSessionId: string, text: string) {
  return { agentSessionId, revision: 1, sourceHostId: 'local', items: [{
    agentSessionId, id: 'question', title: 'User', kind: 'user_message' as const, status: 'complete' as const,
    source: 'native-hook' as const, content: text, createdAt: 1, updatedAt: 1
  }] }
}

function acknowledgeName(id: string, value: string | null, nameRevision: number) {
  useAppStore.setState(state => {
    const target = { kind: 'agent-session', id }
    const agentNames = { ...state.agentNames }
    if (value) agentNames[id] = value
    else delete agentNames[id]
    return { agentNames, nameLabels: { ...state.nameLabels,
      [nameTargetKey(target)]: { target, value, nameRevision, operationId: 'edit-' + nameRevision, source: 'manual' } } }
  })
}

it('refreshes only the original local rule titles after a confirmed Agent name changes', async () => {
  const id = 'receiver'
  const peer = { id: 'studio', kind: 'ssh' as const, label: 'Studio', hostname: 'studio' }
  useAppStore.setState({ sessions: [composerSession(id)], config: { ...composerConfig, hosts: [...composerConfig.hosts, peer] },
    hostTransports: { studio: { state: 'connected', runtimeId: 'peer', transport: 'ssh', fallback: false, observedAt: 1, establishedAt: 1 } } })
  acknowledgeName(id, 'Editor', 1)
  const task = { ...rule('durable', id), targetHostId: 'local' }
  const explicit = { ...rule('explicit', id), title: 'Saved label' }
  const otherHost = { ...rule('elsewhere', 'outside'), targetHostId: 'studio' }
  let title = 'Editor的LOOP任务-01'
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const list = vi.spyOn(api.automation, 'workspace').mockImplementation(async host => ({
    rows: host === 'local' ? [{ ...task, title }, explicit, otherHost] : [rule('remote', id)], asOf: 1, coverage: []
  }))
  await dom.render(<AutomationOverview onBack={undefined} onClose={vi.fn()} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  await dom.click('.aw-rule[title^="Editor的LOOP任务-01"]')
  list.mockClear()
  await act(async () => {
    acknowledgeName('outside', 'Studio', 1)
    acknowledgeName('not-listed', 'Unrelated', 1)
    acknowledgeName(id, 'Editor', 2)
    useAppStore.setState({ timelines: { [id]: firstInput(id, 'New activity') } })
  })
  expect(list).not.toHaveBeenCalled()
  title = 'Publisher的LOOP任务-01'
  await act(async () => acknowledgeName(id, 'Publisher', 3))
  expect(dom.container.querySelector('.aw-detail .automation-agent')?.textContent).toContain('Publisher')
  expect(dom.container.querySelector('.aw-detail h2')?.textContent).toBe(title)
  expect(dom.container.querySelector('.aw-rule[title^="Saved label"]')).toBeTruthy()
  expect(list.mock.calls.map(([host, method]) => [host, method])).toEqual([['local', 'automation.list']])
  title = 'Every 1 min'
  await act(async () => acknowledgeName(id, null, 4))
  expect(dom.container.querySelector('.aw-detail h2')?.textContent).toBe(title)
  expect(list).toHaveBeenCalledTimes(2)
})

it('rechecks a label changed during pagination against the saved Session, not its successor', async () => {
  const first = rule('first', 'elsewhere')
  const second = { ...rule('second', 'original'), targetHostId: 'local', currentAgentSessionId: 'successor' }
  const pending = deferred<{ rows: Row[]; asOf: number; coverage: [] }>()
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const list = vi.spyOn(api.automation, 'workspace')
    .mockResolvedValueOnce({ rows: [first], asOf: 1, coverage: [], nextCursor: 'before' })
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ rows: [first], asOf: 2, coverage: [], nextCursor: 'after' })
    .mockResolvedValueOnce({ rows: [{ ...second, title: 'Updated' }], asOf: 2, coverage: [] })
  await dom.render(<AutomationOverview onBack={undefined} onClose={vi.fn()} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-calendar-more button')
  await act(async () => acknowledgeName('original', 'Renamed', 1))
  expect(list).toHaveBeenCalledTimes(2)
  await act(async () => pending.resolve({ rows: [second], asOf: 1, coverage: [] }))
  await dom.click('.aw-tabs [data-view=all]')
  expect(dom.container.querySelector('.aw-rule[title^="Updated"]')).toBeTruthy()
  await act(async () => acknowledgeName('successor', 'New receiver', 1))
  expect(list.mock.calls.map(([, , input]) => 'cursor' in input ? input.cursor : undefined)).toEqual([undefined, 'before', undefined, 'after'])
})

it.each([1, 100, 1000])('projects only changed subjects beside %i other receivers', count => {
  let peerReads = 0, workspaceReads = 0
  const peers = Array.from({ length: count }, (_, index) => ({
    ...composerSession('peer-' + index), get label() { peerReads++; return 'Neighbor' }
  }))
  const workspaces = Array.from({ length: 50 }, (_, index) => ({
    ...composerConfig.workspaces[0]!, id: String(index), path: 'other-' + index,
    get hostId() { workspaceReads++; return 'local' }
  }))
  const sessions = [...peers, agent]
  const state = { ...useAppStore.getState(), sessions, config: { ...composerConfig, workspaces } }
  const select = createAutomationAgentSelector(sessions.map(session => session.control))
  const before = select(state)
  const subject = sessionNameMetadataKey('local', 'session')
  expect(before.size).toBe(count + 1)
  expect(peerReads).toBeGreaterThan(0)
  expect.soft(workspaceReads).toBeLessThanOrEqual(workspaces.length)
  peerReads = workspaceReads = 0
  const other = patchSessionTimelines(state.timelines, { outside: firstInput('outside', 'Elsewhere') })
  expect(select({ ...state, timelines: other })).toBe(before)
  expect.soft({ peerReads, workspaceReads }).toEqual({ peerReads: 0, workspaceReads: 0 })
  peerReads = workspaceReads = 0
  const timelines = patchSessionTimelines(other, { view: firstInput('session', 'New title') })
  const updated = replaceSessionPresentationAt(sessions, count, { ...agent, updatedAt: 2 })
  const result = select({ ...state, sessions: updated, timelines })
  expect(result.get(subject)?.name).toBe('New title')
  expect.soft({ peerReads, workspaceReads }).toEqual({ peerReads: 0, workspaceReads: 0 })
  const removed = patchSessionTimelines(timelines, { view: null })
  const renamed = replaceSessionPresentationAt(updated, 0, { ...peers[0]!, label: 'New neighbor' })
  const both = select({ ...state, sessions: renamed, timelines: removed })
  expect(both.get(subject)?.name).toBe(agent.label)
  expect(both.get(sessionNameMetadataKey('local', 'peer-0'))?.name).toBe('New neighbor')
  const skipped = patchSessionTimelines(removed, { view: firstInput('session', 'Recovered title') })
  const latest = patchSessionTimelines(skipped, { outside: null })
  expect(select({ ...state, sessions: renamed, timelines: latest }).get(subject)?.name).toBe('Recovered title')
  expect(select({ ...state, config: composerConfig }).get(subject)?.project).toBe('Project')
})

it('keeps unrelated recipients out of a live Store update while the directory is open', async () => {
  let reads = 0
  const peer = { ...composerSession('peer'), get label() { reads++; return 'Neighbor' } }
  useAppStore.setState({ sessions: [peer, agent], timelines: {} })
  const list = await show([rule('one', 'peer'), rule('two', 'session')])
  expect(reads).toBeGreaterThan(0)
  reads = 0
  const item = firstInput('session', 'New review').items[0]!
  const mutation = { type: 'append' as const, agentSessionId: 'session', item }
  const [normalized] = applyAgentTimelineMutation([], mutation)
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
    type: 'agent-timeline', agentSessionId: 'session', sourceHostId: 'local', revision: 1, mutation,
    stream: { epoch: 'directory', revision: 1, sequence: 1, origin: 'beginning', gaps: [] },
    position: { id: item.id, firstSequence: 1, sequence: 1, revision: conversationRevision(normalized!) },
    evidence: { source: 'native-hook', observedAt: 2, run: agent.control.run }
  } }))
  expect(useAppStore.getState().timelines.view?.revision).toBe(1)
  expect(dom.container.querySelector('.aw-directory')?.textContent).toContain('New review')
  expect(reads).toBe(0)
  expect(list).toHaveBeenCalledOnce()
})

it('reads only a matching original timeline and does not invalidate names for unrelated activity', () => {
  const state = { ...useAppStore.getState(), sessions: [agent] }
  const select = createAutomationAgentSelector(Array(100).fill(agent.control))
  const timeline = firstInput('session', 'Review the layout')
  const current = select({ ...state, timelines: { view: timeline } })
  expect(current.size).toBe(1)
  expect([...current.values()][0]?.name).toBe('Review the layout')
  for (let i = 0; i < 100; i++) {
    expect(select({ ...state, timelines: { view: timeline, other: { ...timeline, revision: i } } })).toBe(current)
  }
  for (const wrong of [{ sourceHostId: 'peer' }, { agentSessionId: 'other' }]) {
    expect([...select({ ...state, timelines: { view: { ...timeline, ...wrong } } }).values()][0]?.name).toBe(agent.label)
  }
  expect(agentReference({ ...rule('original', 'session'), ref: { kind: 'schedule', scheduleId: '1', hostId: 'peer' }, targetHostId: 'third' })).toBeUndefined()
  expect([...select({ ...state, sessions: [agent, { ...agent, id: 'duplicate' }], agentNames: { view: 'Wrong' } })]).toEqual([])
})

it('follows the current original Session independently of the filter, and keeps the calendar if navigation fails', async () => {
  const selectSession = vi.fn().mockReturnValueOnce(false).mockReturnValue(true)
  const close = vi.fn()
  useAppStore.setState({ sessions: [agent, composerSession('previous')], selectSession, agentNames: { view: 'Receiver' } })
  const list = await show([{ ...rule('durable', 'previous'), currentAgentSessionId: 'session' }], close)
  const filter = dom.container.querySelector<HTMLButtonElement>('.aw-target-entry [data-level=item]')!
  const avatar = '.aw-target-action .automation-agent'
  const face = dom.container.querySelector<HTMLButtonElement>(avatar)!
  expect(face.tabIndex).toBe(-1)
  await dom.press('ArrowLeft', {}, filter)
  expect(document.activeElement).toBe(face)
  await dom.press('ArrowRight', {}, face)
  expect(document.activeElement).toBe(filter)
  expect(filter.getAttribute('aria-pressed')).toBe('false')
  await dom.click(avatar)
  expect(selectSession).toHaveBeenCalledWith('view')
  expect(close).not.toHaveBeenCalled()
  expect(dom.container.querySelector('.automation-location-issue[role=status]')?.textContent).toContain('unconfirmed')
  expect(filter.getAttribute('aria-pressed')).toBe('false')
  await dom.click('.aw-target-entry [data-level=item]')
  await dom.click('.aw-rule')
  expect(selectSession).toHaveBeenCalledTimes(1)
  expect(dom.container.querySelector('button button')).toBeNull()
  await dom.click('.aw-detail .automation-agent')
  expect(selectSession).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledOnce()
  expect(list).toHaveBeenCalledOnce()
})

it('keeps both the Reader and the Agent menu on the original projection and never uses a same-name replacement', async () => {
  const selectSession = vi.fn()
  useAppStore.setState({ sessions: [agent], selectSession, agentNames: { view: 'Calendar reviewer' } })
  const list = await show([rule('durable', 'session')])
  const link = dom.container.querySelector<HTMLButtonElement>('.aw-rule-pair .automation-agent')!
  await dom.press('ArrowRight', {}, link)
  await vi.waitFor(() => expect(document.querySelector('.agent-information-reader')?.textContent).toContain('Calendar reviewer'))
  await dom.press('F10', { shiftKey: true }, link)
  const menu = () => document.querySelector('.focus-context-menu')
  await vi.waitFor(() => expect(menu()?.getAttribute('data-agent-session-id')).toBe('view'))
  expect(menu()?.textContent).toContain('Rename Agent')
  expect(menu()?.textContent).toContain('Conversation history')
  expect(selectSession).not.toHaveBeenCalled()
  await dom.press('Escape', {}, menu() as HTMLElement)
  await vi.waitFor(() => expect(menu()).toBeNull())
  await act(async () => {
    useAppStore.setState({ sessions: [agent, composerSession('view')] })
    link.click()
  })
  expect(selectSession).not.toHaveBeenCalled()
  expect(dom.container.querySelector('.aw-rule-pair .automation-agent')).toBeNull()
  expect(dom.container.querySelector('.aw-rule')?.textContent).toContain('Check session')
  expect(list).toHaveBeenCalledOnce()
})

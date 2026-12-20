// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { continuousProgressRequestDigest, type ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import type { Row } from '@agentmux/automation'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { deferred } from './helpers/deferred'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { agentScheduleTarget } from '../src/renderer/src/lib/schedule-draft'
import { useAppStore } from '../src/renderer/src/store'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { AutomationEntry } from '../src/renderer/src/components/automation/AutomationEntry'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { ContinuousProgressControl } from '../src/renderer/src/components/ContinuousProgressControl'
import { CreateArrangement } from '../src/renderer/src/components/automation/CreateArrangement'
import { automationSession, mergeAutomationPage, useAutomationDirectory } from '../src/renderer/src/components/automation/use-automation-directory'

const dom = composerDOM()
beforeEach(() => { useLauncherState.setState({ drafts: {}, persistenceIssue: null }) })
async function change(selector: string, value: string) {
  const input = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector)!
  await act(async () => {
    const type = input instanceof HTMLSelectElement ? HTMLSelectElement : input instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement
    Object.getOwnPropertyDescriptor(type.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

it('requires a destination, invalidates review after editing and keeps separate same-name drafts', async () => {
  useAppStore.setState({ sessions: [composerSession(), composerSession('neighbor')] })
  vi.spyOn(api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const create = vi.spyOn(api.schedule, 'create').mockRejectedValue(Error('lost reply'))
  const saved = vi.fn()
  await dom.render(<CreateArrangement onSaved={saved} />)
  const picker = '[aria-label="Automation destination"]', prompt = '[aria-label="Arranged message"]'
  const choices = dom.container.querySelector<HTMLSelectElement>(picker)!.options
  expect(dom.container.querySelector(prompt)).toBeNull()
  await change(picker, choices[1]!.value)
  await change(prompt, 'Original draft')
  await dom.click('.automation-submit')
  expect(dom.container.querySelector('.automation-review')?.textContent).toContain('Original draft')
  await change(prompt, 'Edited draft')
  expect(dom.container.querySelector('.automation-review')).toBeNull()
  await change(picker, choices[2]!.value)
  expect(dom.container.querySelector<HTMLTextAreaElement>(prompt)!.value).toBe('')
  await change(picker, choices[1]!.value)
  expect(dom.container.querySelector<HTMLTextAreaElement>(prompt)!.value).toBe('Edited draft')
  await dom.click('.automation-submit')
  expect(create).not.toHaveBeenCalled()
  await dom.click('.automation-submit')
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  const request = create.mock.calls[0]![0]
  expect(request).toMatchObject({ target: { agentSessionId: 'agent-1', hostId: 'local' }, prompt: 'Edited draft' })
  expect(saved).not.toHaveBeenCalled()
  await dom.render(<CreateArrangement fixed={composerSession()} draft="Fresh copy" onSaved={saved} />)
  expect(Object.values(useLauncherState.getState().drafts).map(d => d.schedule?.pending?.params.operationId)).toContain(request.operationId)
  expect(dom.container.querySelector<HTMLButtonElement>('.automation-submit')?.disabled).toBe(true)
  vi.spyOn(api.schedule, 'inspect').mockResolvedValue({ schedule: { ...request.target!, loopId: 'held', creationOperationId: request.operationId,
    prompt: request.prompt, intervalMs: 300000, everyMs: 300000, status: 'paused', nextCheckAt: 1, pause: { reason: 'preparation' } },
    executionScope: 'connected-host' })
  await dom.click('.calendar-schedules__actions button')
  expect(saved).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('still unconfirmed')
  expect(dom.draft()).toBe('Keep my draft')
})

it('avoids background queries for closed entries and routes a remote rule only to its own host', async () => {
  const list = vi.spyOn(api.automation, 'workspace'), progress = vi.spyOn(api.continuousProgress, 'list')
  const schedules = vi.spyOn(api.schedule, 'list')
  const local = composerSession()
  const remote = { ...local, hostId: 'other', control: { ...local.control, hostId: 'other' } }
  for (const count of [1, 256]) {
    await dom.render(<>{Array.from({ length: count }, (_, i) => <AutomationEntry key={i} session={local} />)}</>)
    expect(dom.container.querySelectorAll('button').length).toBe(count)
    expect([list, progress, schedules].map(spy => spy.mock.calls.length)).toEqual([0, 0, 0])
  }
  const rows = mergeAutomationPage('other', { asOf: 1, coverage: [], rows: [{
    ref: { kind: 'schedule', hostId: 'local', scheduleId: 'rule' }, agentSessionId: local.control.agentSessionId,
    target: { kind: 'agent', id: 'original', label: 'same' }, targetHostId: 'local', title: 'check',
    ruleLabel: 'daily', origin: 'manual', state: 'active', basis: 'one', actions: ['inspect']
  }] })
  const entry = [...rows.values()][0]!
  expect(automationSession([local, remote], entry)).toBe(remote)
  expect(automationSession([local], entry)).toBeUndefined()
  expect(() => mergeAutomationPage('local', { asOf: 1, coverage: [], rows: [entry] })).toThrow()
})

it('never offers a replacement loop when source management was opened for the stopped original', async () => {
  const session = composerSession()
  const target = { hostId: session.hostId, agentSessionId: session.control.agentSessionId, providerId: session.providerId, workspacePath: session.workspacePath }
  const common = { ...target, intervalMs: 60000, nextCheckAt: 120000, targetAgentId: 'durable' }
  const source = vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [
    { ...common, loopId: 'old', prompt: 'Original content', status: 'stopped' },
    { ...common, loopId: 'new', prompt: 'Other content', status: 'active' }
  ], agentScope: { agentId: 'durable', target } })
  await dom.render(<ContinuousProgressControl session={session} selectedRule={{ agentId: 'durable', loopId: 'old' }} />)
  await vi.waitFor(() => expect(source).toHaveBeenCalled())
  expect(dom.container.textContent).toContain('Original content')
  expect(dom.container.textContent).not.toContain('Other content')
  expect(dom.container.textContent).not.toContain('Pause')
  await dom.render(<ContinuousProgressControl session={session} selectedRule={{ agentId: 'different', loopId: 'old' }} />)
  expect(dom.container.textContent).not.toContain('Original content')
  expect(dom.container.querySelector('button')).toBeNull()
})

const clickControl = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
const backToRule = () => clickControl('.automation-window__target header button')

async function openRule(kind: 'progress' | 'schedule', peers: number) {
  const target = agentScheduleTarget(composerSession())
  const agentId = 'owner'
  const loopId = 'rule'
  const owner: { current: ContinuousProgressLoop } = { current: {
    ...target, loopId, targetAgentId: agentId, revision: 1, intervalMs: 60_000,
    status: 'active', nextCheckAt: 60_000, prompt: 'Keep working',
    ...(kind === 'schedule' && { everyMs: 60_000, futureIntentId: 'intent', creationOperationId: 'original' })
  } }
  const hosts = Array.from({ length: peers }, (_, index) => ({ id: 'peer-' + index, label: 'Peer', kind: 'ssh' as const, hostname: 'remote' }))
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, ...hosts] },
    hostTransports: Object.fromEntries(hosts.map(({ id }) => [id, { state: 'connected', runtimeId: id, transport: 'ssh', fallback: false, observedAt: 2, establishedAt: 1 }])) })
  vi.spyOn(desktopUserFragments, 'load').mockResolvedValue(null)
  const inventory = vi.spyOn(api.automation, 'workspace').mockImplementation((async host => {
    const row: Row = { ref: kind === 'schedule' ? { kind, hostId: 'local', scheduleId: loopId } : { kind, hostId: 'local', agentId, loopId },
      target: { kind: 'agent', id: agentId, label: 'Writer' }, targetHostId: 'local', currentAgentSessionId: target.agentSessionId,
      title: 'Original rule', ruleLabel: owner.current.intervalMs / 60_000 + ' min', state: owner.current.status,
      origin: 'manual', basis: String(owner.current.revision), actions: ['manage'] }
    return { rows: host === 'local' ? [row] : [], asOf: 1, coverage: [] }
  }) as typeof api.automation.workspace)
  const agentScope = { agentId, target }
  vi.spyOn(api.continuousProgress, 'list').mockImplementation(async () => ({ loops: [owner.current], agentScope }))
  const inspect = vi.spyOn(api.schedule, 'inspect').mockImplementation(async () => ({ schedule: owner.current, executionScope: 'connected-host' }))
  await dom.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />)
  await dom.click('.aw-tabs [data-view=all]')
  await dom.click('.aw-rule')
  await dom.click('.aw-detail section button.small-button')
  expect(inventory).toHaveBeenCalledTimes(1 + peers)
  inventory.mockClear()
  return { owner, agentScope, inspect, reads: () => inventory.mock.calls.map(([host]) => host) }
}

it.each([{ peers: 1 }, { peers: 8 }, { peers: 1, recovered: true }])('refreshes only the progress owner on a late or recovered pause %o', async ({ peers, recovered }) => {
  const { owner, agentScope, reads } = await openRule('progress', peers)
  const response = deferred<void>()
  const pause = vi.spyOn(api.continuousProgress, 'action').mockImplementation(async (target, loopId, action, expectedLoop, operationId) => {
    await response.promise
    owner.current = { ...expectedLoop, status: 'paused', revision: 2,
      lastMutation: { operationId, action, expectedRevision: 1, phase: 'settled',
        requestDigest: continuousProgressRequestDigest({ target, loopId, action, expectedLoop, operationId }) } }
    if (recovered) throw Error('Reply lost')
    return { loop: owner.current, diskDurability: 'confirmed', agentScope }
  })
  await clickControl('[aria-label="Pause continuous progress"]')
  expect(pause).toHaveBeenCalledOnce()
  if (!recovered) await backToRule()
  expect(dom.container.querySelector('.aw-detail section')?.textContent).toContain('Enabled')
  await act(async () => response.resolve())
  if (recovered) {
    expect(reads()).toEqual([])
    await clickControl('[aria-label="Original progress request"] button')
    await backToRule()
  }
  expect(dom.container.querySelector('.aw-detail section')?.textContent).toContain('Paused')
  expect(reads()).toEqual(['local'])
  expect(pause).toHaveBeenCalledOnce()
})

it('keeps a mounted member receipt separate from an identical local progress address', async () => {
  const target = agentScheduleTarget(composerSession())
  const original: ContinuousProgressLoop = { ...target, loopId: 'rule', prompt: 'Mounted', intervalMs: 60_000,
    status: 'active', nextCheckAt: 60_000, revision: 1 }
  const response = deferred<void>()
  const action = vi.fn<typeof api.continuousProgress.action>(async (target, loopId, action, expectedLoop, operationId) => {
    await response.promise
    return { loop: { ...original, status: 'paused', revision: 2,
      lastMutation: { operationId, action, expectedRevision: 1, phase: 'settled',
        requestDigest: continuousProgressRequestDigest({ target, loopId, action, expectedLoop, operationId }) } }, diskDurability: 'confirmed' }
  })
  await dom.render(<ContinuousProgressControl original={{ target, identity: 'mounted', executionState: 'unknown',
    readInputEpoch: async () => null, port: { list: async () => ({ loops: [original] }), action, create: vi.fn(), update: vi.fn() } }} />)
  await clickControl('[aria-label="Pause continuous progress"]')
  expect(action).toHaveBeenCalledOnce()
  const held = () => Object.values(useLauncherState.getState().drafts).some(draft => draft.progressRequest)
  expect(held()).toBe(true)
  await dom.render(null)
  const { reads } = await openRule('progress', 1)
  await act(async () => response.resolve())
  expect(held()).toBe(false)
  expect(reads()).toEqual([])
  expect(dom.container.querySelector('.aw-detail section')?.textContent).toContain('Enabled')
})

it('publishes a confirmed progress update after leaving the editor', async () => {
  const { owner, agentScope, reads } = await openRule('progress', 1)
  const response = deferred<void>()
  const update = vi.spyOn(api.continuousProgress, 'update').mockImplementation(async request => {
    await response.promise
    owner.current = { ...owner.current, intervalMs: request.intervalMs, revision: 2,
      lastMutation: { operationId: request.operationId, action: 'update', expectedRevision: 1, requestDigest: continuousProgressRequestDigest(request) } }
    return { loop: owner.current, diskDurability: 'confirmed', agentScope }
  })
  const form = 'form[aria-label="Continuous progress setup"]'
  const field = document.querySelector<HTMLInputElement>(form + ' input[type="number"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '17')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await clickControl(form + ' button[type="submit"]')
  expect(update).toHaveBeenCalledOnce()
  await backToRule()
  await act(async () => response.resolve())
  const trigger = [...dom.container.querySelectorAll('.aw-detail dt')].find(term => term.textContent === 'Trigger')
  expect(trigger?.nextElementSibling?.textContent).toBe('17 min')
  expect(reads()).toEqual(['local'])
})

it.each(['before back', 'after back', 'missing'])('keeps a lost save pending when inspecting the original schedule %s', async order => {
  const { owner, inspect, reads } = await openRule('schedule', 1)
  const pause = vi.spyOn(api.schedule, 'pause').mockRejectedValue(Error('Reply lost'))
  await clickControl('.schedule-arrangement__toggle')
  const request = pause.mock.calls[0]![0]
  const pending = () => useLauncherState.getState().drafts['schedule-operation:' + JSON.stringify(['local', request.scheduleId])]?.schedule?.pending
  const response = deferred<void>()
  inspect.mockImplementationOnce(async () => {
    await response.promise
    return { executionScope: 'connected-host', schedule: order === 'missing' ? null : owner.current }
  })
  await clickControl('.calendar-schedules__notice .calendar-schedules__actions button')
  expect(inspect).toHaveBeenLastCalledWith({ operationId: request.operationId })
  if (order === 'after back') await backToRule()
  expect(reads()).toEqual([])
  owner.current = { ...owner.current, status: 'paused', revision: 2,
    lastMutation: { action: 'pause', operationId: request.operationId, expectedRevision: 1, phase: 'settled' } }
  await act(async () => response.resolve())
  if (order !== 'after back') await backToRule()
  expect(dom.container.querySelector('.aw-detail section')?.textContent).toContain(order === 'missing' ? 'Enabled' : 'Paused')
  expect(reads()).toEqual(order === 'missing' ? [] : ['local'])
  expect(pending()?.params).toEqual(request)
  expect(pause).toHaveBeenCalledOnce()
})

it('keeps the loaded range on refresh, publishes pages together and drops revoked rows', async () => {
  function Directory() {
    const { hosts, refresh, more } = useAutomationDirectory()
    const host = hosts[0]
    return <><button id="refresh" onClick={refresh} /><button id="more" onClick={() => more('local')} />
      <output>{host?.page?.rows.map(row => row.title).join(',')}</output><span>{host?.issue}</span></>
  }
  function page(id: string, title: string, nextCursor?: string) {
    return { asOf: 1, coverage: [], nextCursor, rows: [{
      ref: { kind: 'schedule' as const, hostId: 'local', scheduleId: id },
      target: { kind: 'agent' as const, id: 'agent-1', label: 'Writer' }, title, ruleLabel: 'daily',
      origin: 'manual' as const, state: 'active' as const, basis: 'one', actions: ['inspect']
    }] }
  }
  const list = vi.spyOn(api.automation, 'workspace')
    .mockResolvedValueOnce(page('a', 'A', 'cursor'))
    .mockResolvedValueOnce(page('b', 'B'))
    .mockResolvedValueOnce(page('a', 'Changed', 'next'))
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce(page('a', 'New A', 'new'))
    .mockResolvedValueOnce(page('b', 'New B', 'further'))
    .mockRejectedValueOnce(Object.assign(new Error('revoked'), { code: 'CONTROL_PERMISSION_DENIED' }))
  const labels = () => dom.container.querySelector('output')?.textContent
  await dom.render(<Directory />)
  expect(labels()).toBe('A')
  await dom.click('#more')
  expect(labels()).toBe('A,B')
  await dom.click('#refresh')
  expect(labels()).toBe('A,B')
  expect(dom.container.querySelector('span')?.textContent).toContain('unavailable')
  await dom.click('#refresh')
  expect(labels()).toBe('New A,New B')
  expect(list.mock.calls.map(([, , args]) => 'cursor' in args ? args.cursor : undefined))
    .toEqual([undefined, 'cursor', undefined, 'next', undefined, 'new'])
  await dom.click('#refresh')
  expect(labels()).toBe('')
})

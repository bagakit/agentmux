// @vitest-environment happy-dom
import type { AutomationHook, AutomationHookExecution, AutomationHookReceipt } from '@agentmux/core'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { moteScheduleInputOperationId, validateScheduleRpcResult } from '@agentmux/core/schedule-rpc'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { topicContentSpaceId } from '@agentmux/host/topic-categories'
import { contextScopeId } from '@agentmux/core/mote-preferences'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { composerDOM } from './helpers/composer-dom-fixture'
import { moteConfig, moteTopics, scratchWorkspace } from './fixtures/mote-workface'

const dom = composerDOM()
const rule = { subscriptionId: 'first', source: { adapterId: 'fixture', accountId: 'user-a', channelId: 'room-a' }, enabled: false }
const page = { hooks: [rule], next: null }
async function open(count = 1, archived = false, topics = moteTopics) {
  useAppStore.setState({ config: moteConfig, refreshScratchTopics: vi.fn(), scratchTopicSnapshots: {
    [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), topics: topics.slice(0, count).map(topic =>
      archived ? { ...topic, moteArchive: { state: 'archived' as const, version: 'v1' } } : topic),
      revision: 1, error: null, reading: false }
  } })
  await dom.render(<SettingsPanel visible initialSection="automation-hooks" onClose={() => {}} />)
}
const pane = () => dom.container.querySelector('[data-settings-pane="automation-hooks"]')!
async function select(index: number) {
  if (!pane().querySelector('[aria-label="Local Motes"]')) await click('Change Mote')
  const item = pane().querySelectorAll<HTMLButtonElement>('[aria-label="Local Motes"] button')[index - 1]!
  await act(async () => item.click())
}
async function click(text: string) {
  const button = [...pane().querySelectorAll('button')].find(node => node.textContent === text)!
  await act(async () => button.click())
}
async function expandSource(index: number) {
  const source = pane().querySelectorAll('.hook-source:not([hidden])')[index]!
  const button = source.querySelector<HTMLButtonElement>('[aria-label^="View rules for"]')!
  await act(async () => button.click())
}
const toggle = () => pane().querySelector<HTMLInputElement>('[role=switch]')!

it('changes the exact original rule, refreshes its receipt and never grants or collects on behalf of the user', async () => {
  const grants = vi.spyOn(api.userContext, 'call')
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...rule, enabled: true }).mockResolvedValueOnce({ hooks: [{ ...rule, enabled: true }], next: null })
  await open()
  expect(call).toHaveBeenCalledOnce()
  const { target } = call.mock.calls[0]![1]
  expect(target.expectedResource.hostId).toBe('local')
  expect(pane().textContent).toContain(rule.source.accountId)
  expect(toggle().checked).toBe(false)
  await act(async () => toggle().click())
  expect(call.mock.calls).toEqual([['automation.hooks', { target }],
    ['automation.hook', { target, subscriptionId: rule.subscriptionId, enabled: true }],
    ['automation.hooks', { target }]])
  expect(toggle().checked).toBe(true)
  expect(grants).not.toHaveBeenCalled()
})

it('discards a stale list after changing Home, passes the cursor only to its original owner, and surfaces uncertain writes', async () => {
  let late!: (value: typeof page) => void
  const original = new Promise<typeof page>(resolve => { late = resolve })
  const next = { ...rule, subscriptionId: 'second', source: { ...rule.source, channelId: 'room-b' } }
  const call = vi.spyOn(api.automation, 'call').mockReturnValueOnce(original)
    .mockResolvedValueOnce({ hooks: [next], next: 'cursor' }).mockResolvedValueOnce({ hooks: [next], next: null })
    .mockRejectedValueOnce(new Error('Unconfirmed change')).mockResolvedValueOnce({ hooks: [], next: null })
  await open(2)
  expect(call).not.toHaveBeenCalled()
  await select(1)
  await select(2)
  await act(async () => late(page))
  expect(pane().textContent).not.toContain('room-a')
  expect(pane().textContent).toContain('room-b')
  const { target } = call.mock.calls[1]![1]
  expect(call.mock.calls[0]![1].target).not.toEqual(target)
  await click('Next page')
  expect(call).toHaveBeenLastCalledWith('automation.hooks', { target, after: 'cursor' })
  await act(async () => toggle().click())
  expect(call).toHaveBeenLastCalledWith('automation.hook', { target, subscriptionId: 'second', enabled: true })
  expect(pane().querySelector('[role=alert]')?.textContent).toContain('Unconfirmed change')
  expect(toggle().checked).toBe(false)
  await click('First page')
  expect(call).toHaveBeenLastCalledWith('automation.hooks', { target })
  expect(pane().textContent).toContain('Share a source')
})

it('keeps the latest refresh for the same Home when a previous read returns late', async () => {
  let late!: (value: typeof page) => void
  const original = new Promise<typeof page>(resolve => { late = resolve })
  const call = vi.spyOn(api.automation, 'call').mockReturnValueOnce(original)
    .mockResolvedValueOnce({ hooks: [{ ...rule, enabled: true }], next: null })
  await open()
  await click('Refresh')
  expect(call).toHaveBeenCalledTimes(2)
  await act(async () => late(page))
  expect(toggle().checked).toBe(true)
})

const source = { ...rule, executable: true, delegated: false, enabled: true }
const group = {
  event: 'group' as const, thread: 'shared' as const, prompt: 'Review outstanding questions.',
  debounceMs: 30000, maxWaitMs: 120000, revision: 0
}
const saved = { ...source, rules: [{ ...group, revision: 1, enabled: true }] }

async function field(name: string, value: string) {
  const input = pane().querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[aria-label="${name}"]`)!
  const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}
async function action(label: string) {
  const button = pane().querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  await act(async () => button.click())
}

it('keeps automation delegation separate from Calendar recording and never broadens a subscription', async () => {
  const grants = vi.spyOn(api.userContext, 'call')
  const delegated = { ...source, delegated: true }
  const next = { ...rule, subscriptionId: 'second', source: { ...rule.source, channelId: 'room-b', accountId: 'user-b' } }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [source, next], next: null })
    .mockResolvedValueOnce(delegated).mockResolvedValueOnce({ hooks: [delegated], next: null })
  await open()
  await expandSource(0)
  await expandSource(1)
  const { target } = call.mock.calls[0]![1]
  expect(pane().textContent).toContain('Event execution unavailable')
  expect(pane().textContent).toContain('Calendar records')
  expect(pane().textContent).toContain('This does not run a Hook')
  expect(pane().textContent).toContain('Event execution rules')
  expect(pane().querySelectorAll('[aria-label="Set up Group messages"]')).toHaveLength(1)
  expect(pane().textContent).toContain('subscription ID, account, chat and calendar setting')
  expect(pane().textContent).toContain('Managing hooks grants no message access')
  expect(pane().textContent).toContain('Turn this on to let this Mote’s current and future private Main')
  const manage = () => pane().querySelector<HTMLInputElement>('[aria-label^="Allow Main"]')!
  const controls = pane().querySelectorAll<HTMLDetailsElement>('.hook-controls')
  for (const [index, item] of [source, next].entries()) {
    const control = controls[index]!
    await act(async () => control.querySelector('summary')!.click())
    const target = control.querySelector('.context-grant-target')?.textContent
    expect(target).toContain('Mote')
    expect(target).toContain(item.source.channelId)
    expect(target).toContain(item.source.accountId)
  }
  await act(async () => manage().click())
  expect(call.mock.calls[1]).toEqual(['automation.hook', { target, subscriptionId: source.subscriptionId, enabled: true, delegated: true }])
  expect(manage().checked && toggle().checked).toBe(true)
  expect(pane().textContent).toContain('Permission stays with this Mote when Main changes')
  expect(pane().textContent).toContain('pauses hooks last saved by Main')
  expect(grants).not.toHaveBeenCalled()
})

it('applies only the selected observation scope to the original live subscription and can return to counts', async () => {
  const grants = vi.spyOn(api.userContext, 'call')
  const delegated = { ...source, delegated: true, enabled: false }
  const name = 'Observation permission for room-a · user-a'
  const select = () => pane().querySelector<HTMLSelectElement>(`[aria-label="${name}"]`)!
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [delegated], next: null })
  await open()
  const { target } = call.mock.calls[0]![1]
  expect(select().value).toBe('')
  for (const scope of ['main', 'hits', 'around', ''] as const) {
    const permission = scope ? { delegatedObservation: scope } : {}
    const saved = { ...delegated, ...permission }
    call.mockResolvedValueOnce(saved).mockResolvedValueOnce({ hooks: [saved], next: null })
    await field(name, scope)
    expect(call.mock.calls.at(-2)).toEqual(['automation.hook', {
      target, subscriptionId: source.subscriptionId, enabled: false, delegated: true, ...permission
    }])
    expect(select().value).toBe(scope)
  }
  expect(grants).not.toHaveBeenCalled()
})

it('keeps the confirmed scope and ownership visible after an unconfirmed permission change', async () => {
  const managed = { ...source, delegated: true, delegatedObservation: 'hits' as const, rules: [
    { ...group, enabled: true, revision: 1, thread: 'reuse' as const, access: 'hits' as const, managedByMain: true as const }
  ] }
  vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [managed], next: null })
    .mockRejectedValueOnce(new Error('Permission unconfirmed'))
  await open()
  await field('Observation permission for room-a · user-a', 'around')
  expect(pane().querySelector<HTMLSelectElement>('[aria-label^="Observation permission"]')?.value).toBe('hits')
  expect(pane().querySelector('[role=alert]')?.textContent).toContain('Permission unconfirmed')
  expect(pane().textContent).toContain('Managed by Main')
})

it('creates, pauses and edits a shared group hook without silently resuming or altering recorded activity', async () => {
  const paused = { ...saved, rules: [{ ...group, revision: 2, enabled: false }] }
  const updated = { ...paused, rules: [{ ...paused.rules[0]!, thread: 'reuse' as const, revision: 3, debounceMs: 1250 }] }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [source], next: null })
    .mockResolvedValueOnce(saved).mockResolvedValueOnce({ hooks: [saved], next: null })
    .mockResolvedValueOnce(paused).mockResolvedValueOnce({ hooks: [paused], next: null })
    .mockResolvedValueOnce(updated).mockResolvedValueOnce({ hooks: [updated], next: null })
  await open()
  const { target } = call.mock.calls[0]![1]
  const base = { target, subscriptionId: source.subscriptionId }
  await action('Set up Group messages')
  await field('Hook prompt', group.prompt)
  await field('Hook Thread', 'shared')
  expect(call).toHaveBeenCalledOnce()
  await click('Enable hook')
  expect(call.mock.calls[1]).toEqual(['automation.hook', { ...base, enabled: true, rule: group }])
  await action('Pause Group messages')
  expect(call.mock.calls[3]).toEqual(['automation.hook', { ...base, enabled: false, rule: { ...group, revision: 1 } }])
  await action('Edit Group messages')
  await click('Save paused rule')
  expect(call).toHaveBeenCalledTimes(5)
  await field('Hook Thread', 'reuse')
  await field('Quiet time (s)', '121')
  expect(pane().querySelector('[role=alert]')?.textContent).toContain('Max wait')
  await click('Save paused rule')
  expect(call).toHaveBeenCalledTimes(5)
  await field('Quiet time (s)', '1.25')
  await click('Save paused rule')
  expect(call.mock.calls[5]).toEqual(['automation.hook', { ...base, enabled: false, rule: { ...group, revision: 2, thread: 'reuse', debounceMs: 1250 } }])
  expect(toggle().checked).toBe(true)
  expect(pane().textContent).toContain('Paused · Dedicated Thread · v3')
})

it('keeps the Mote and source identity beside an open rule editor', async () => {
  const updated = { ...saved, rules: [{ ...saved.rules[0]!, prompt: 'Only changes', revision: 2 }] }
  let finish!: (value: typeof saved) => void
  const pending = new Promise<typeof saved>(resolve => { finish = resolve })
  vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [saved], next: null })
    .mockReturnValueOnce(pending).mockResolvedValueOnce({ hooks: [updated], next: null })
  await open()
  await action('Edit Group messages')
  const context = pane().querySelector('[data-hook-edit-context]')!
  expect(context.textContent).toContain('Editing for Mote')
  expect(context.textContent).toContain('room-a')
  expect(context.textContent).toContain('user-a')
  expect(context.textContent).toContain('first')
  const saveContext = pane().querySelector('[data-hook-edit-context-save]')!
  for (const label of ['Group messages', 'Mote', 'room-a', 'user-a', 'first', 'Shared automation Thread']) {
    expect(saveContext.textContent).toContain(label)
  }
  expect(saveContext.textContent).not.toContain('Saving')
  await field('Hook prompt', updated.rules[0]!.prompt)
  await action('Set up Direct messages')
  const current = pane().querySelector('.hook-rule[aria-label="Group messages"]')!
  const adjacent = pane().querySelector('.hook-rule[aria-label="Direct messages"]')!
  await click('Save changes')
  expect(current.textContent).toContain('Saving…')
  expect(adjacent.textContent).not.toContain('Saving')
  await act(async () => finish(updated))
  expect(current.querySelector('[role=status]')?.textContent).toContain('Group messages saved')
  expect(current.textContent).not.toContain('Saving')
  expect(adjacent.textContent).not.toContain('saved')
  expect(adjacent.querySelector('[data-hook-edit-context-save]')?.textContent).toContain('Direct messages')
})

it('never labels an open draft as saving when the original rule is being paused', async () => {
  const paused = { ...saved, rules: [{ ...saved.rules[0]!, enabled: false, revision: 2 }] }
  let finish!: (value: typeof paused) => void
  const pending = new Promise<typeof paused>(resolve => { finish = resolve })
  vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [saved], next: null })
    .mockReturnValueOnce(pending).mockResolvedValueOnce({ hooks: [paused], next: null })
  await open()
  await action('Edit Group messages')
  await field('Hook prompt', 'Draft only')
  await action('Pause Group messages')
  const current = pane().querySelector('.hook-rule[aria-label="Group messages"]')!
  expect(current.textContent).not.toContain('Saving…')
  await act(async () => finish(paused))
  expect(current.textContent).not.toContain('Group messages saved')
  expect(current.querySelector('textarea')?.value).toBe('Draft only')
  expect(current.textContent).toContain('The saved rule changed')
})

it.each([['Group @mentions of me', 'mention'], ['Direct messages', 'direct']])('retains the %s draft across uncertain writes and rejects stale edits on refresh', async (title, event) => {
  const changed = { ...source, rules: [{ ...group, event: event as 'mention' | 'direct', revision: 1, enabled: true, issue: 'Source unavailable' }] }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [source], next: null })
    .mockRejectedValueOnce(new Error('Write unknown')).mockResolvedValueOnce({ hooks: [changed], next: null })
  await open()
  await action('Set up ' + title)
  await field('Hook prompt', 'Check the current source')
  await click('Enable hook')
  expect(call.mock.calls[1]?.[1]).toMatchObject({ enabled: true, rule: { event, revision: 0, thread: 'reuse', debounceMs: 1000, maxWaitMs: 10000 } })
  expect(pane().textContent).toContain('Write unknown')
  await click('Refresh')
  const value = () => pane().querySelector<HTMLTextAreaElement>('textarea')!.value
  expect(value()).toBe('Check the current source')
  expect(pane().textContent).toContain('Source unavailable')
  await click('Reload rule')
  expect(value()).toBe(group.prompt)
  expect(call).toHaveBeenCalledTimes(3)
})

it('keeps revocation and pausing available if the source loses event support', async () => {
  const unavailable = { ...saved, executable: false, delegated: true }
  const paused = { ...unavailable, rules: [{ ...group, revision: 2, enabled: false }] }
  const revoked = { ...paused, delegated: false }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [unavailable], next: null })
    .mockResolvedValueOnce(paused).mockResolvedValueOnce({ hooks: [paused], next: null })
    .mockResolvedValueOnce(revoked).mockResolvedValueOnce({ hooks: [revoked], next: null })
  await open()
  expect(pane().querySelector('[aria-label^="Set up "]')).toBeNull()
  await action('Pause Group messages')
  expect(call.mock.calls[1]?.[1]).toMatchObject({ enabled: false, rule: { ...group, revision: 1 } })
  expect(pane().querySelector<HTMLButtonElement>('[aria-label="Resume Group messages"]')!.disabled).toBe(true)
  await act(async () => pane().querySelector<HTMLInputElement>('[aria-label^="Allow Main"]')!.click())
  expect(call.mock.calls[3]?.[1]).toMatchObject({ enabled: true, delegated: false })
  expect(toggle().checked).toBe(true)
})

it.each(['hits', 'around'] as const)('requires an explicit %s choice on a dedicated Thread and preserves it across pause', async access => {
  const original = { ...group, enabled: true, thread: 'reuse' as const, revision: 1 }
  const updated = { ...source, rules: [{ ...original, access, revision: 2 }] }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [{ ...source, rules: [original] }], next: null })
    .mockResolvedValueOnce(updated).mockResolvedValueOnce({ hooks: [updated], next: null })
    .mockResolvedValueOnce(updated).mockResolvedValueOnce({ hooks: [updated], next: null })
  await open()
  await action('Edit Group messages')
  expect(pane().querySelector<HTMLSelectElement>('[aria-label="Hook message access"]')?.value).toBe('')
  await field('Hook message access', access)
  expect(call).toHaveBeenCalledOnce()
  await click('Save changes')
  expect(call.mock.calls[1]?.[1]).toMatchObject({ enabled: true, rule: { access, revision: 1, thread: 'reuse' } })
  await action('Pause Group messages')
  expect(call.mock.calls[3]?.[1]).toMatchObject({ enabled: false, rule: { access, revision: 2, thread: 'reuse' } })
})

it('clears message access on switching to a shared Thread and never silently restores it', async () => {
  const original = { ...group, enabled: true, thread: 'reuse' as const, revision: 1, access: 'around' as const }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [{ ...source, rules: [original] }], next: null })
    .mockResolvedValueOnce(saved).mockResolvedValueOnce({ hooks: [saved], next: null })
  await open()
  await action('Edit Group messages')
  const access = () => pane().querySelector<HTMLSelectElement>('[aria-label="Hook message access"]')
  expect(access()?.value).toBe('around')
  await field('Hook Thread', 'shared')
  expect(access()).toBeNull()
  await field('Hook Thread', 'reuse')
  expect(access()?.value).toBe('')
  await field('Hook message access', 'hits')
  await field('Hook Thread', 'shared')
  await click('Save changes')
  expect(call.mock.calls[1]?.[1]).toMatchObject({ enabled: true, rule: { thread: 'shared', revision: 1 } })
  expect(call.mock.calls[1]?.[1]).not.toHaveProperty('rule.access')
})


it.each([
  ['agent', 'member-agent', {kind:'agent',agentId:'member-agent'}],
  ['thread', 'saved-thread', {kind:'thread',threadId:'saved-thread'}],
  ['mote', '', {kind:'mote'}]
] as const)('keeps the %s destination on pause and does not transfer message access', async (where,id,destination) => {
  const {thread:_, ...fields} = group
  const input = {...fields,revision:1,destination}
  const updated = {...source,rules:[{...input,revision:2,enabled:true}]}
  const call = vi.spyOn(api.automation,'call').mockResolvedValueOnce({hooks:[{...source,rules:[
    {...fields,thread:'reuse',access:'hits',revision:1,enabled:true}
  ]}],next:null}).mockResolvedValueOnce(updated).mockResolvedValueOnce({hooks:[updated],next:null})
    .mockResolvedValueOnce(updated).mockResolvedValueOnce({hooks:[updated],next:null})
  await open()
  await action('Edit Group messages')
  await field('Hook Thread',where)
  expect(pane().querySelector('[aria-label="Hook message access"]')).toBeNull()
  if (id) {
    await click('Save changes')
    expect(call).toHaveBeenCalledTimes(1)
    await field('Hook destination ID',id)
    expect(pane().querySelector('[data-hook-edit-context-save]')?.textContent).toContain(id)
  }
  await click('Save changes')
  expect(call.mock.calls[1]?.[1]).toMatchObject({enabled:true})
  expect(call.mock.calls[1]?.[1]).toHaveProperty('rule',input)
  await action('Pause Group messages')
  expect(call.mock.calls[3]?.[1]).toHaveProperty('rule',{...input,revision:2})
})

const live = { receiving: true, archive: false, read: 'summary', retention: 'full' } as const
const dedicated = { ...saved.rules[0]!, thread: 'reuse' as const, access: 'around' as const }
const mention = { ...saved.rules[0]!, event: 'mention' as const, debounceMs: 1250, maxWaitMs: 4000, prompt: 'Check the mention.' }
const direct = { ...dedicated, event: 'direct' as const, access: 'hits' as const, debounceMs: 0 }
const preview = () => pane().querySelector('[aria-label="Preview the next message"] [role="status"]')!.textContent
const configured = { ...source, rules: [dedicated, mention, direct], context: live }

const destinationField = () => pane().querySelector<HTMLTextAreaElement>('[aria-label="Hook destination ID"]')!
const destinationIds = () => [...pane().querySelectorAll('[aria-label="Hook destinations"] code')].map(node => node.textContent)
async function pickDestination(id: string) {
  const row = [...pane().querySelectorAll('[aria-label="Hook destinations"] code')].find(node => node.textContent === id)!
  await act(async () => row.closest('button')!.click())
}
const scheduleScope = { status: 'confirmed' as const, moteId: moteTopics[0]!.id, directoryPaths: [moteTopics[0]!.directoryPath] }
function arrangement(loopId: string, changes: Partial<ContinuousProgressLoop> = {}): ContinuousProgressLoop {
  return { loopId, hostId: 'local', workspacePath: scheduleScope.directoryPaths[0]!, agentSessionId: 'unrelated-session', providerId: 'fixture',
    intervalMs: 1000, nextCheckAt: 100000, afterMs: 90000, status: 'active', revision: 1, creationOperationId: 'create-' + loopId,
    prompt: 'Sensitive schedule instructions', ...(!changes.moteWork && !changes.threadSpace && { futureIntentId: 'intent-' + loopId }), ...changes }
}
function internalSchedule(mote: MotePreferencesTarget, loopId: string, conversationId: string, thread: 'shared' | 'reuse' | 'per-occurrence') {
  return arrangement(loopId, { agentSessionId: '', providerId: '', moteWork: { kind: 'internal', mote, thread }, lastOccurrenceAt: 1000,
    lastMotePublication: { conversationId, agentSessionId: 'private-session', runId: 'private-run', occurrenceAt: 1000,
      operationId: `scheduled/${loopId}/1000`, messageId: moteScheduleInputOperationId(loopId, 1000) } })
}

it.each(['thread', 'agent'] as const)('chooses the first %s destination from this Home’s schedules without any existing hook', async kind => {
  const context = vi.spyOn(api.userContext, 'call')
  const inspect = vi.spyOn(api.schedule, 'inspect')
  const history = vi.spyOn(api.schedule, 'history')
  const list = vi.spyOn(api.schedule, 'list')
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [source], next: null })
    .mockRejectedValueOnce(new Error('Host could not confirm this destination'))
  await open()
  const { target } = call.mock.calls[0]![1]
  const threadSpace = { ...target, expectedResource: { ...target.expectedResource, workspacePath: scheduleScope.directoryPaths[0]! } }
  const schedules = [
    internalSchedule(target, 'first', 'internal-thread', 'reuse'), internalSchedule(target, 'single', 'one-off', 'per-occurrence'),
    internalSchedule(target, 'second', 'shared-thread', 'shared'), internalSchedule(target, 'third', 'shared-thread', 'shared'),
    arrangement('member', { targetAgentId: 'persistent-member', threadSpace }),
    arrangement('other', { targetAgentId: 'another-member' }), arrangement('duplicate', { targetAgentId: 'persistent-member' }),
    arrangement('no-binding'), arrangement('other-space', { targetAgentId: 'foreign-member', threadSpace: { ...threadSpace, spaceId: 'other' } })
  ]
  list.mockImplementationOnce(async request => validateScheduleRpcResult('schedule.list', {
    executionScope: 'connected-host', moteScope: scheduleScope, schedules
  }, request))
  await action('Set up Group messages')
  await field('Hook prompt', group.prompt)
  await field('Hook message access', 'around')
  await field('Hook Thread', kind)
  expect(list).not.toHaveBeenCalled()
  await click('From schedules')
  expect(list.mock.calls).toEqual([[{ mote: target, limit: 20 }]])
  expect(destinationField().value).toBe('')
  expect(destinationIds()).toEqual(kind === 'thread' ? ['internal-thread', 'shared-thread'] : ['persistent-member', 'another-member'])
  expect(pane().textContent).not.toMatch(/Sensitive schedule|private-session|private-run|unrelated-session|foreign-member/)
  expect(pane().textContent).toContain('Host checks eligibility')
  expect(pane().textContent).toContain('Current access is unconfirmed')
  const id = kind === 'thread' ? 'shared-thread' : 'persistent-member'
  await field('Filter destination IDs', id.toUpperCase())
  expect(destinationIds()).toEqual([id])
  await pickDestination(id)
  expect(document.activeElement).toBe(destinationField())
  expect(destinationField().value).toBe(id)
  expect(call).toHaveBeenCalledOnce()
  await click('Enable hook')
  const { thread: _, ...input } = group
  const destination = kind === 'thread' ? { kind, threadId: id } : { kind, agentId: id }
  expect(call.mock.calls[1]).toEqual(['automation.hook', { target, subscriptionId: source.subscriptionId, enabled: true, rule: { ...input, destination } }])
  expect(pane().textContent).toContain('Host could not confirm this destination')
  expect(destinationField().value).toBe(id)
  expect(list).toHaveBeenCalledOnce()
  expect(context).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
  expect(history).not.toHaveBeenCalled()
})

it('retries the exact schedule page without replacing the manual draft or exposing a failed read', async () => {
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [source], next: null })
  const cursor = 'a'.repeat(64) + ':0:2'
  const result = { executionScope: 'connected-host' as const, moteScope: scheduleScope }
  const list = vi.spyOn(api.schedule, 'list')
    .mockResolvedValueOnce({ ...result, schedules: [arrangement('unbound')], nextCursor: cursor })
    .mockRejectedValueOnce(new Error('Private server response'))
    .mockResolvedValueOnce({ ...result, schedules: [arrangement('found', { targetAgentId: 'second-page' })] })
    .mockResolvedValueOnce({ ...result, schedules: [], moteScope: { status: 'unconfirmed', reason: 'Private directory' } })
  await open()
  const { target } = call.mock.calls[0]![1]
  await action('Set up Group messages')
  await field('Hook Thread', 'agent')
  await field('Hook destination ID', 'manual')
  await click('From schedules')
  expect(pane().textContent).toContain('No Agent IDs on this page')
  expect(list).toHaveBeenCalledOnce()
  await click('Next schedules')
  expect(pane().textContent).toContain('You can still enter an ID')
  expect(pane().textContent).not.toContain('Private server response')
  await click('Retry')
  expect(list.mock.calls.slice(1)).toEqual(Array(2).fill([{ mote: target, limit: 20, cursor }]))
  expect(destinationIds()).toEqual(['second-page'])
  await click('Back to first page')
  expect(list.mock.calls.at(-1)).toEqual([{ mote: target, limit: 20 }])
  expect(pane().textContent).toContain('Some schedule locations are unconfirmed')
  expect(pane().textContent).not.toMatch(/Private directory|Private server response/)
  expect(destinationIds()).toEqual([])
  expect(destinationField().value).toBe('manual')
  expect(call).toHaveBeenCalledOnce()
})

function hookRun(id: number, changes?: Partial<AutomationHookExecution>): AutomationHookReceipt {
  return { id, subscriptionId: source.subscriptionId, at: id, scheduleId: 'schedule', submissionId: 'submission', through: id,
    ...(changes && { execution: { event: 'group', count: 1, revision: 1, status: 'accepted', agentSessionId: 'private-session', ...changes } }) }
}

it('uses original hook destinations and exact count-only Thread revisions, replacing each history page', async () => {
  const list = vi.spyOn(api.schedule, 'list')
  const events = [
    hookRun(25, { event: 'mention', threadId: 'reusable' }), hookRun(24, { threadId: 'reads-messages' }),
    hookRun(23, { event: 'mention', revision: 2, threadId: 'different-revision' }),
    hookRun(22, { destination: { kind: 'agent', agentId: 'persistent-id' }, issue: 'Private details' }),
    hookRun(21, { status: 'unknown', destination: { kind: 'agent', agentId: 'unknown-agent' } }),
    hookRun(20, { status: 'completed', threadId: 'explicit', destination: { kind: 'thread', threadId: 'explicit' } }),
    ...Array.from({ length: 14 }, (_, index) => hookRun(19 - index))
  ]
  const first = { events, buckets: [], next: 6 }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [configured], next: null })
    .mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('Private failure')).mockResolvedValueOnce({
      events: [hookRun(5, { event: 'mention', threadId: 'older' })], buckets: [], next: null
    }).mockResolvedValueOnce(first)
  await open()
  const { target } = call.mock.calls[0]![1]
  const request = { target, from: 0, to: Number.MAX_SAFE_INTEGER, limit: 20 }
  await action('Edit Group messages')
  await field('Hook Thread', 'thread')
  await click('From hooks')
  expect(call.mock.calls[1]).toEqual(['automation.history', request])
  expect(destinationIds()).toEqual(['reusable', 'explicit'])
  await click('Next hook runs')
  expect(pane().textContent).toContain('Showing the previous page')
  expect(pane().textContent).not.toContain('Private failure')
  expect(destinationIds()).toEqual(['reusable', 'explicit'])
  await click('Retry')
  expect(call.mock.calls.slice(-2)).toEqual(Array(2).fill(['automation.history', { ...request, before: 6 }]))
  expect(destinationIds()).toEqual(['older'])
  await pickDestination('older')
  expect(destinationField().value).toBe('older')
  await field('Hook Thread', 'agent')
  expect(destinationField().value).toBe('')
  await click('From hooks')
  expect(destinationIds()).toEqual(['persistent-id'])
  expect(pane().textContent).not.toMatch(/private-session|Private details/)
  await pickDestination('persistent-id')
  expect(destinationField().value).toBe('persistent-id')
  expect(call).toHaveBeenCalledTimes(5)
  expect(list).not.toHaveBeenCalled()
})

it('keeps enabled same-Home IDs usable while history is offline without exposing other prompts or promising delivery', async () => {
  const { thread: _, ...fields } = group
  const previous: AutomationHook = { ...source, subscriptionId: 'previous', rules: [
    { ...fields, prompt: 'Private prompt', revision: 2, enabled: true, destination: { kind: 'agent', agentId: 'saved-agent' } },
    { ...fields, event: 'mention', revision: 1, enabled: false, destination: { kind: 'agent', agentId: 'paused-agent' } }
  ] }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [source, previous], next: null })
    .mockRejectedValueOnce(new Error('Offline'))
  await open()
  await expandSource(0)
  await action('Set up Group messages')
  await field('Hook Thread', 'agent')
  await click('From hooks')
  expect(destinationIds()).toEqual(['saved-agent'])
  expect(pane().querySelector('[aria-label="Hook destinations"]')?.textContent).not.toContain('Private prompt')
  await pickDestination('saved-agent')
  expect(destinationField().value).toBe('saved-agent')
  expect(pane().textContent).toContain('Host checks eligibility')
  expect(call.mock.calls.map(([method]) => method)).toEqual(['automation.hooks', 'automation.history'])
})

function pendingDestinationPage<Page>() {
  let resolve!: (page: Page) => void
  const promise = new Promise<Page>(finish => { resolve = finish })
  return { promise, resolve }
}

it('retires late destination reads on a change of type or Home', async () => {
  const oldSchedules = pendingDestinationPage<Awaited<ReturnType<typeof api.schedule.list>>>()
  const oldHistory = pendingDestinationPage<{ events: AutomationHookReceipt[]; next: null; buckets: [] }>()
  const list = vi.spyOn(api.schedule, 'list').mockReturnValueOnce(oldSchedules.promise)
  const opened = { hooks: [source], next: null }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(opened).mockReturnValueOnce(oldHistory.promise).mockResolvedValueOnce(opened)
  await open(2)
  await select(1)
  const { target } = call.mock.calls[0]![1]
  await action('Set up Group messages')
  await field('Hook Thread', 'agent')
  await click('From schedules')
  await field('Hook Thread', 'thread')
  await click('From hooks')
  await act(async () => oldSchedules.resolve({ executionScope: 'connected-host', moteScope: scheduleScope,
    schedules: [arrangement('old', { targetAgentId: 'late-agent' })] }))
  expect(pane().textContent).toContain('Reading hook history')
  expect(pane().textContent).not.toContain('late-agent')
  await select(2)
  await action('Set up Group messages')
  await field('Hook Thread', 'thread')
  await field('Hook destination ID', 'new-home')
  await act(async () => oldHistory.resolve({ events: [hookRun(1, { threadId: 'late-thread',
    destination: { kind: 'thread', threadId: 'late-thread' } })], next: null, buckets: [] }))
  expect(pane().textContent).not.toContain('late-thread')
  expect(destinationField().value).toBe('new-home')
  expect(list.mock.calls).toEqual([[{ mote: target, limit: 20 }]])
  expect(call.mock.calls[1]?.[1].target).toEqual(target)
  expect(call.mock.calls[2]?.[1].target).not.toEqual(target)
  expect(call).toHaveBeenCalledTimes(3)
})

it.each([0, 49])('previews saved routes without reading, writing or revisiting %i unrelated subscriptions', async count => {
  const other = vi.fn(() => configured.rules)
  const unrelated = Array.from({ length: count }, (_, index) => ({
    ...configured, subscriptionId: 'other-' + index, source: { ...source.source, channelId: 'room-' + index },
    get rules() { return other() }
  }))
  const grants = vi.spyOn(api.userContext, 'call')
  const call = vi.spyOn(api.automation, 'call').mockResolvedValue({ hooks: [configured, ...unrelated], next: null })
  await open()
  if (count) await expandSource(0)
  expect(preview()).toContain('Dedicated Thread')
  expect(preview()).toContain('240 characters')
  expect(preview()).toContain('5 shared messages before and 5 after')
  expect(preview()).toContain('30 s without another match')
  expect(preview()).toContain('120 s from the first match')
  await action('Edit Group messages')
  await field('Hook prompt', 'Unsaved instructions')
  await field('Hook Thread', 'shared')
  expect(other.mock.calls.length).toBeGreaterThanOrEqual(count)
  other.mockClear()
  await click('Group @me')
  expect(preview()).toContain('takes priority')
  expect(preview()).toContain('Shared automation Thread')
  expect(preview()).toContain('Event and count only')
  expect(preview()).toContain('1.25 s without another match')
  expect(preview()).not.toContain(dedicated.prompt)
  await click('Direct message')
  expect(preview()).toContain('as soon as a match is detected')
  expect(preview()).not.toContain('5 shared messages')
  await click('Group message')
  expect(preview()).toContain(dedicated.prompt)
  expect(preview()).toContain('Dedicated Thread')
  expect(pane().querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Unsaved instructions')
  expect(other).not.toHaveBeenCalled()
  expect(call).toHaveBeenCalledOnce()
  expect(grants).not.toHaveBeenCalled()
})

it('uses the group rule for a native mention when mention handling is paused and withholds its preview', async () => {
  vi.spyOn(api.automation, 'call').mockResolvedValue({ hooks: [
    { ...configured, rules: [dedicated, { ...mention, enabled: false }] }
  ], next: null })
  await open()
  await click('Group @me')
  expect(preview()).toContain('group rule handles this once')
  expect(preview()).toContain('Previews hide mentions')
  expect(preview()).not.toContain('240 characters')
  const radio = () => pane().querySelector<HTMLButtonElement>('[role="radio"][aria-checked=true]')!
  expect(radio().textContent).toBe('Group @me')
  await dom.press('ArrowRight', {}, radio())
  expect(radio().textContent).toBe('Direct message')
  expect(preview()).toContain('No run')
  expect(preview()).not.toContain('Goes to')
})

it('keeps live rules and their pause action visible when a Mote is archived', async () => {
  vi.spyOn(api.automation, 'call').mockResolvedValue({ hooks: [configured], next: null })
  await open(1, true)
  expect(preview()).toContain('Pause this rule')
  expect(preview()).toContain('Goes to')
  expect(pane().textContent).not.toContain('Unavailable')
  expect(pane().querySelector<HTMLButtonElement>('button[aria-label^="Pause "]')?.disabled).toBe(false)
})

it.each<[AutomationHook, string]>([
  [{ ...configured, context: { ...live, receiving: false } }, 'Receiving is off'],
  [{ ...configured, context: { ...live, archive: true }, executable: false }, 'History only'],
  [{ ...configured, rules: [{ ...dedicated, enabled: false }] }, 'This rule is paused'],
  [{ ...source, rules: configured.rules }, 'reading limits are unknown'],
  [{ ...configured, executable: false }, 'Event execution unavailable']
])('does not promise a run when %s is restricted', async (hook, reason) => {
  vi.spyOn(api.automation, 'call').mockResolvedValue({ hooks: [hook], next: null })
  await open()
  expect(preview()).toContain(reason)
  expect(preview()).not.toContain('Goes to')
  expect(preview()).not.toContain(dedicated.prompt)
})

it.each([
  ['metadata', 'full', 'cannot read text'],
  ['full', 'metadata', 'keeps no text'],
  ['full', 'full', 'Full text of the matched message']
] as const)('applies the %s read and %s retention limits to matched content', async (read, retention, expected) => {
  vi.spyOn(api.automation, 'call').mockResolvedValue({ hooks: [
    { ...configured, context: { ...live, read, retention } }
  ], next: null })
  await open()
  expect(preview()).toContain(expected)
  expect(preview()).not.toContain('240 characters')
})

it('opens just the requested chat, handles missing access, and returns to all chats in that Home', async () => {
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ hooks: [], next: null }).mockResolvedValueOnce({ hooks: [configured], next: null })
  await open(2)
  await select(2)
  const { target } = call.mock.calls[0]![1]
  const field = JSON.stringify({ target, subscriptionId: ' chosen chat ' })
  await dom.render(<SettingsPanel visible navigationRequest={{ section: 'automation-hooks', field }} onClose={() => {}} />)
  expect(call.mock.calls[1]).toEqual(['automation.hooks', { target, subscriptionId: ' chosen chat ' }])
  expect(pane().querySelector('[data-settings-target-issue]')).toBeNull()
  expect(pane().textContent).toContain('subscription is unavailable')
  expect(pane().textContent).not.toContain('room-a')
  await click('Show all')
  expect(call.mock.calls[2]).toEqual(['automation.hooks', { target }])
  expect(preview()).toContain('Dedicated Thread')
})

it('keeps unsaved edits with the exact subscription when returning to all chats', async () => {
  const other = { ...configured, subscriptionId: 'other' }
  const call = vi.spyOn(api.automation, 'call')
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ hooks: [configured], next: null })
    .mockResolvedValueOnce({ hooks: [other, configured], next: null })
  await open()
  const { target } = call.mock.calls[0]![1]
  const address = JSON.stringify({ target, subscriptionId: configured.subscriptionId })
  await dom.render(<SettingsPanel visible navigationRequest={{ section: 'automation-hooks', field: address }} onClose={() => {}} />)
  await action('Edit Group messages')
  await field('Hook prompt', 'Keep the unsubmitted draft')
  await click('Show all')
  const rows = pane().querySelectorAll('.hook-source')
  expect(rows[0]?.querySelector('textarea')).toBeNull()
  expect(rows[1]?.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Keep the unsubmitted draft')
  expect(call.mock.calls.map(([method]) => method)).toEqual(['automation.hooks', 'automation.hooks', 'automation.hooks'])
})

it.each(['Subscriptions', 'Access & Permissions'])('takes the same chat and Home to %s without changing the grant', async label => {
  const call = vi.spyOn(api.automation, 'call').mockResolvedValue({ hooks: [configured], next: null })
  const context = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce({ subscriptions: [], next: null }).mockResolvedValue({ connectors: [] })
  await open(2)
  await select(2)
  const { target } = call.mock.calls[0]![1]
  await click(label)
  expect(context.mock.calls[0]).toEqual(['context.ls', { target, subscriptionId: configured.subscriptionId }])
  expect(context.mock.calls.map(([method]) => method)).toEqual(label === 'Subscriptions'
    ? ['context.ls'] : ['context.ls', 'context.connectors'])
  expect(call).toHaveBeenCalledOnce()
})

it('marks retained rules after a failed refresh and keeps that distinction while retrying', async () => {
  let finish!: (result: typeof page) => void
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new Error('Reading failed')).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await open()
  await click('Refresh')
  expect(pane().textContent).toContain('Reading failed')
  expect(pane().textContent).toContain('Last confirmed')
  expect(toggle().disabled).toBe(false)
  await click('Refresh')
  expect(pane().textContent).toContain('Last confirmed')
  expect(pane().textContent).toContain('Refreshing')
  await act(async () => finish(page))
  expect(pane().textContent).not.toContain('Last confirmed')
  expect(call).toHaveBeenCalledTimes(3)
})

it('offers only the source’s declared document rule and sends the original subscription on enable', async () => {
  const document: AutomationHook = { ...source, eventTypes:['document'],
    source:{adapterId:'feishu-docx',accountId:'ou_reader',channelId:'DocFirst'},
    context:{receiving:true,archive:false,read:'metadata',retention:'metadata'} }
  const result = { ...document, rules:[{ ...group, event:'document' as const, revision:1, enabled:true }] }
  const call = vi.spyOn(api.automation,'call').mockResolvedValueOnce({hooks:[document],next:null})
    .mockResolvedValueOnce(result).mockResolvedValueOnce({hooks:[result],next:null})
  await open()
  expect(pane().textContent).toContain('When another person edits the document')
  expect(pane().querySelector('[aria-label="Set up Group messages"]')).toBeNull()
  await action('Set up Document edits')
  await field('Hook prompt','Check this edit')
  await click('Enable hook')
  expect(call.mock.calls[1]).toMatchObject(['automation.hook',{subscriptionId:source.subscriptionId,enabled:true,
    rule:{event:'document',prompt:'Check this edit'}}])
})

function batchHookFixture(rows: AutomationHook[]) {
  let concurrent = 0, peak = 0
  const call = vi.spyOn(api.automation, 'call').mockImplementation(async (method, input) => {
    if (!('subscriptionId' in input)) return { hooks: rows, next: null }
    const row = rows.find(item => item.subscriptionId === input.subscriptionId)
    if (method === 'automation.hooks') {
      concurrent++
      peak = Math.max(peak, concurrent)
      await Promise.resolve()
      concurrent--
      return { hooks: row ? [row] : [], next: null }
    }
    if (!row || method !== 'automation.hook' || !('rule' in input) || !input.rule) throw Error('Unexpected write')
    return { ...row, rules: [{ ...input.rule, revision: 1, enabled: true }] }
  })
  return { call, peakReads: () => peak }
}

it('names only selected hooks without text and lets users verify access before enabling event triggers', async () => {
  const grants = vi.spyOn(api.userContext, 'call')
  const rows: AutomationHook[] = (['metadata', 'full', 'summary', 'full'] as const).map((read, index) => ({
    ...source, subscriptionId: 'grant-' + index,
    source: { ...source.source, channelId: 'room-' + (index === 1 ? 0 : index), accountId: index === 1 ? 'user-b' : 'user-a' },
    context: { receiving: true, archive: false, retention: index === 1 ? 'metadata' : 'full', read }, rules: []
  }))
  const { call } = batchHookFixture(rows)
  await open()
  await click('Set up multiple hooks')
  await field('Batch event', 'group')
  await field('Batch prompt', 'Notify me if the release date changes.')
  const limits = () => [...pane().querySelectorAll<HTMLDetailsElement>('.hook-batch-limit details')]
  const names = () => limits().map(row => row.querySelector('summary code')?.textContent)
  expect(names()).toEqual(['room-0', 'room-0'])
  expect(limits()[0]!.querySelector('summary')?.textContent).toContain('user-a')
  expect(limits()[1]!.querySelector('summary')?.textContent).toContain('user-b')
  expect(pane().querySelector('.hook-batch-limit')?.textContent).toContain('cannot tell what changed')
  const check = limits()[0]!
  await act(async () => check.querySelector('summary')!.click())
  expect(check.open).toBe(true)
  for (const label of ['user-a', 'grant-0', 'Retention · Full messages', 'Reading access · Metadata only']) {
    expect(check.textContent).toContain(label)
  }
  expect(limits()[1]?.textContent).toContain('Retention · Metadata only')
  expect(limits()[1]?.textContent).toContain('Reading access · Full messages')
  await action('Include room-0 · user-b')
  expect(names()).toEqual(['room-0'])
  await field('Batch event', 'mention')
  expect(names()).toEqual(['room-0', 'room-2'])
  expect(limits()[1]?.textContent).toContain('Mention text withheld')
  await field('Batch destination', 'shared')
  expect(names()).toEqual([])
  expect(pane().querySelector('.hook-batch-limit')?.textContent).toContain('Count only')
  await field('Batch destination', 'hits')
  expect(names()).toEqual(['room-0', 'room-2'])
  expect(call).toHaveBeenCalledTimes(5)
  await click('Enable 3 hooks')
  const writes = call.mock.calls.filter(([method]) => method === 'automation.hook')
  expect(writes).toHaveLength(3)
  expect(writes[0]?.[1]).toMatchObject({
    subscriptionId: 'grant-0', expectedContext: rows[0]!.context, rule: { event: 'mention', access: 'hits' }
  })
  expect(pane().textContent).toContain('3 of 3 changes confirmed')
  expect(grants).not.toHaveBeenCalled()
})

it('keeps a batch editable after two grants become one, without adding a replacement or resetting exclusions', async () => {
  const rows: AutomationHook[] = [0, 1].map(index => ({
    ...source, subscriptionId: 'grant-' + index, source: { ...source.source, channelId: 'room-' + index }, context: live, rules: []
  }))
  const { call } = batchHookFixture(rows)
  await open()
  await click('Set up multiple hooks')
  await field('Batch event', 'group')
  await field('Batch destination', 'hits')
  await field('Batch prompt', 'Keep this selection')
  await action('Include room-1 · user-a')
  const batch = () => pane().querySelector('.hook-batch')!
  const prompt = () => batch().querySelector<HTMLTextAreaElement>('[aria-label="Batch prompt"]')!
  const editor = prompt()
  const removed = rows.shift()!
  await click('Refresh')
  expect(prompt()).toBe(editor)
  expect(batch().textContent).toContain('Enable 0 hooks')
  await click('Close')
  await click('Continue hook setup')
  expect(prompt().value).toBe('Keep this selection')
  expect(batch().textContent).toContain('Grant unavailable')
  rows.push({ ...removed, subscriptionId: 'replacement' })
  await click('Refresh')
  expect(batch().querySelector<HTMLSelectElement>('[aria-label="Batch event"]')?.value).toBe('group')
  expect(batch().querySelector<HTMLSelectElement>('[aria-label="Batch destination"]')?.value).toBe('hits')
  expect(batch().querySelector<HTMLInputElement>('[aria-label="Include room-0 · user-a"]')?.disabled).toBe(true)
  expect(batch().querySelector<HTMLInputElement>('[aria-label="Include room-1 · user-a"]')?.checked).toBe(false)
  await action('Include room-1 · user-a')
  await click('Enable 1 hook')
  expect(call.mock.calls.filter(([method]) => method === 'automation.hook')).toMatchObject([
    ['automation.hook', { subscriptionId: 'grant-1', expectedContext: live, rule: { event: 'group', access: 'hits', prompt: 'Keep this selection' } }]
  ])
})

it.each(['settled', 'late recheck', 'late list'])('keeps the newer batch review without another page of targeted reads (%s)', async order => {
  const rows: AutomationHook[] = [0, 1, 2].map(index => ({
    ...source, subscriptionId: 'grant-' + index, source: { ...source.source, channelId: 'room-' + index },
    context: live, rules: []
  }))
  const { call } = batchHookFixture(rows)
  await open()
  await click('Set up multiple hooks')
  await field('Batch event', 'group')
  await field('Batch prompt', 'Only confirmed changes')
  await action('Include room-2 · user-a')
  const batch = () => pane().querySelector('.hook-batch')!
  expect(batch().textContent).toContain('Enable 2 hooks')

  const original = rows[0]!
  let finish!: () => void
  if (order !== 'settled') {
    const hooks = order === 'late list' ? [...rows] : [original]
    call.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ hooks, next: null }) }))
    await click(order === 'late list' ? 'Refresh' : 'Recheck')
    if (order === 'late recheck') expect(batch().textContent).toContain('Checking…')
  }
  rows[0] = { ...original, context: { ...live, receiving: false } }
  const reads = call.mock.calls.length
  await click(order === 'late list' ? 'Recheck' : 'Refresh')
  expect(pane().querySelector('.hook-source')?.textContent).toContain('Receiving off')
  if (order !== 'settled') await act(async () => finish())
  expect(pane().querySelector('.hook-source')?.textContent).toContain('Receiving off')
  expect(batch().textContent).toContain('Receiving off')
  expect(batch().textContent).toContain('Enable 1 hook')
  expect(batch().querySelector<HTMLTextAreaElement>('[aria-label="Batch prompt"]')?.value).toBe('Only confirmed changes')
  const { target } = call.mock.calls[0]![1]
  expect(call.mock.calls.slice(reads)).toEqual(order === 'late list'
    ? rows.map(({ subscriptionId }) => ['automation.hooks', { target, subscriptionId }])
    : [['automation.hooks', { target }]])
  await click('Enable 1 hook')
  expect(call.mock.calls.filter(([method]) => method === 'automation.hook')).toMatchObject([
    ['automation.hook', { subscriptionId: 'grant-1', expectedContext: live, rule: { prompt: 'Only confirmed changes' } }]
  ])
})

it('reviews five sources with bounded reads, honors exclusions and rechecks access before creating each new rule', async () => {
  const grants = vi.spyOn(api.userContext, 'call')
  const rows: AutomationHook[] = Array.from({ length: 5 }, (_, index) => ({
    ...source, subscriptionId: 'grant-' + index, source: { ...source.source, channelId: 'room-' + index },
    context: { receiving: true, archive: false, retention: 'full', read: 'full' }, rules: []
  }))
  const { call, peakReads } = batchHookFixture(rows)
  await open()
  await click('Set up multiple hooks')
  await field('Batch event', 'group')
  await field('Batch prompt', 'Only confirmed changes')
  expect(pane().textContent).toContain('Enable 5 hooks')
  expect(peakReads()).toBe(4)
  expect(call).toHaveBeenCalledTimes(6)
  await action('Include room-0 · user-a')
  await field('Batch destination', 'shared')
  expect(pane().textContent).toContain('cannot tell what changed')
  await field('Batch destination', 'main')
  expect(pane().textContent).not.toContain('cannot tell what changed')
  expect(call).toHaveBeenCalledTimes(6)
  await click('Close')
  await click('Continue hook setup')
  expect(pane().querySelector<HTMLTextAreaElement>('[aria-label="Batch prompt"]')?.value).toBe('Only confirmed changes')
  expect(pane().textContent).toContain('Enable 4 hooks')
  rows[1] = { ...rows[1]!, context: { ...rows[1]!.context!, receiving: false } }
  rows[2] = { ...rows[2]!, rules: [{ ...group, enabled: false, revision: 1 }] }
  rows[3] = { ...rows[3]!, context: { ...rows[3]!.context!, read: 'metadata' } }
  await click('Enable 4 hooks')
  const writes = call.mock.calls.filter(([method]) => method === 'automation.hook')
  expect(writes).toHaveLength(1)
  expect(pane().textContent).toContain('Access changed')
  expect(writes[0]?.[1]).toMatchObject({
    enabled: true, subscriptionId: 'grant-4', expectedContext: rows[4]!.context, rule: { event: 'group', revision: 0, destination: { kind: 'mote' } }
  })
  expect(grants).not.toHaveBeenCalled()
})

it('reserves queued hooks across Home switches until all five original requests settle', async () => {
  const rows: AutomationHook[] = Array.from({ length: 5 }, (_, index) => ({
    ...source, subscriptionId: 'id-' + index, source: { ...source.source, channelId: 'group-' + index },
    context: { receiving: true, archive: false, retention: 'full', read: 'full' }, rules: []
  }))
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const writes: string[] = []
  const call = vi.spyOn(api.automation, 'call').mockImplementation(async (method, input) => {
    if (!('subscriptionId' in input)) return { hooks: rows, next: null }
    const row = rows.find(item => item.subscriptionId === input.subscriptionId)!
    if (method === 'automation.hooks') return { hooks: [row], next: null }
    if (method !== 'automation.hook' || !('rule' in input) || !input.rule) throw Error('Unexpected request')
    writes.push(row.subscriptionId)
    await pending
    row.rules = [{ ...input.rule, revision: 1, enabled: true }]
    return row
  })
  await open(2)
  await select(1)
  const { target } = call.mock.calls[0]![1]
  await click('Set up multiple hooks')
  await field('Batch event', 'group')
  await field('Batch prompt', 'Keep these together')
  await click('Enable 5 hooks')
  expect(writes).toHaveLength(4)
  await select(2)
  expect(pane().textContent).not.toContain('Continue hook setup')
  await select(1)
  await click('Continue hook setup')
  expect(pane().querySelector<HTMLFieldSetElement>('.hook-batch fieldset')?.disabled).toBe(true)
  expect(pane().querySelector<HTMLTextAreaElement>('[aria-label="Batch prompt"]')?.value).toBe('Keep these together')
  await act(async () => { release(); await new Promise(resolve => setImmediate(resolve)) })
  expect(writes).toEqual(rows.map(row => row.subscriptionId))
  for (const [method, input] of call.mock.calls) if (method === 'automation.hook')
    expect(input).toMatchObject({ target, rule: { prompt: 'Keep these together', revision: 0 } })
  expect(pane().querySelector<HTMLFieldSetElement>('.hook-batch fieldset')?.disabled).toBe(false)
  expect(pane().querySelector('.hook-batch')?.textContent).toContain('Enable 0 hooks')
})

it('does not restore an unavailable grant when a previous list arrives after the targeted recheck', async () => {
  const rows: AutomationHook[] = [0, 1].map(index => ({
    ...source, subscriptionId: 'grant-' + index, source: { ...source.source, channelId: 'room-' + index }, context: live, rules: []
  }))
  const { call } = batchHookFixture(rows)
  await open()
  await click('Set up multiple hooks')
  await field('Batch event', 'group')
  await field('Batch prompt', 'Review remaining grants')
  const hooks = [...rows]
  let finish!: () => void
  call.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ hooks, next: null }) }))
  await click('Refresh')
  rows.shift()
  await click('Recheck')
  await act(async () => finish())
  expect(pane().querySelector('.hook-batch')?.textContent).toContain('Grant unavailable')
  expect(pane().querySelectorAll('.hook-source')).toHaveLength(1)
  expect(pane().querySelector('.hook-source')?.textContent).toContain('room-1')
  await click('Enable 1 hook')
  expect(call.mock.calls.filter(([method]) => method === 'automation.hook')).toMatchObject([
    ['automation.hook', { subscriptionId: 'grant-1', expectedContext: live }]
  ])
})

it('observes receiving changes for the current Home without replacing an open prompt or saving it', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [saved], next: null })
    .mockResolvedValueOnce({ hooks: [{ ...saved, context: { receiving: false, archive: false, read: 'full', retention: 'full' } }], next: null })
  await open()
  await action('Edit Group messages')
  await field('Hook prompt', 'Keep my changes')
  const prompt = pane().querySelector<HTMLTextAreaElement>('[aria-label="Hook prompt"]')!
  prompt.focus()
  const { target } = call.mock.calls[0]![1]
  const notify = watch.mock.calls[0]![0]
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const event = { kind: 'subscription', scopeId: contextScopeId(target), source: saved.source, subscriptionId: saved.subscriptionId } as const
    notify({ ...event, scopeId: contextScopeId({ ...target, zoneId: 'another' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(call).toHaveBeenCalledOnce()
    notify(event)
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(pane().textContent).toContain('Receiving off')
    expect(document.activeElement).toBe(prompt)
    expect(prompt.value).toBe('Keep my changes')
    expect(call.mock.calls.map(([method]) => method)).toEqual(['automation.hooks', 'automation.hooks'])
  } finally { vi.useRealTimers() }
})

it('rechecks a source changed in flight on the next hooks page and skips unrelated sources', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const slow = Promise.withResolvers<typeof page>()
  const next = { ...rule, subscriptionId: 'second', source: { ...rule.source, channelId: 'room-b' } }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ ...page, next: 'cursor' })
    .mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ hooks: [{ ...next, enabled: true }], next: null })
  await open()
  await click('Next page')
  const notify = watch.mock.calls[0]![0]
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    notify({ kind: 'source', source: next.source })
    await act(async () => slow.resolve({ hooks: [next], next: null }))
    expect(pane().textContent).not.toContain(next.source.channelId)
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(call.mock.calls[2]).toEqual(call.mock.calls[1])
    expect(toggle().checked).toBe(true)
    notify({ kind: 'source', source: rule.source })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(call).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

const privateSource: AutomationHook = {
  ...source, context: { ...live, read: 'full' }, triageSupported: true,
  eventTypes: ['group', 'mention', 'direct', 'command', 'broadcast', 'reaction'], rules: []
}

it('saves independent command templates for the signed-in person and preserves them on pause', async () => {
  const shortcuts = [{ key: '!', prompt: 'Review privately' }, { key: '!swarm', prompt: 'Compare reviews' }]
  const input = { event: 'command' as const, prompt: 'Check the release', destination: { kind: 'mote' as const },
    triage: { shortcuts, followUpMs: 1800000 }, debounceMs: 1000, maxWaitMs: 10000, revision: 0 }
  const enabled = { ...privateSource, rules: [{ ...input, enabled: true, revision: 1 }] }
  const paused = { ...enabled, rules: [{ ...input, enabled: false, revision: 2 }] }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [privateSource], next: null })
    .mockResolvedValueOnce(enabled).mockResolvedValueOnce({ hooks: [enabled], next: null })
    .mockResolvedValueOnce(paused).mockResolvedValueOnce({ hooks: [paused], next: null })
  const grants = vi.spyOn(api.userContext, 'call')
  await open()
  const { target } = call.mock.calls[0]![1]
  await action('Set up My commands')
  expect(pane().querySelector<HTMLInputElement>('[aria-label="Command 1"]')!.value).toBe('!')
  expect(pane().querySelector('[aria-label="Hook Thread"]')).toBeNull()
  await field('Hook prompt', input.prompt)
  await field('Template 1', shortcuts[0]!.prompt)
  await click('Add command')
  await field('Template 2', shortcuts[1]!.prompt)
  for (const key of ['!', 'swarm', '!bad key', '!9']) {
    await field('Command 2', key)
    await click('Enable hook')
    expect(call).toHaveBeenCalledOnce()
  }
  await field('Command 2', '!swarm')
  await click('Enable hook')
  const base = { target, subscriptionId: source.subscriptionId }
  expect(call.mock.calls[1]).toEqual(['automation.hook', { ...base, enabled: true, rule: input }])
  await field('Example event', 'command')
  expect(preview()).toContain('!swarm')
  expect(preview()).toContain('Compare reviews')
  expect(preview()).toContain('Private Main triage')
  await action('Pause My commands')
  expect(call.mock.calls[3]).toEqual(['automation.hook', { ...base, enabled: false, rule: { ...input, revision: 1 } }])
  expect(preview()).toContain('paused')
  expect(grants).not.toHaveBeenCalled()
})

it('keeps old and limited subscriptions usable without offering unauthorized private triage', async () => {
  const old = { ...configured, subscriptionId: 'legacy' }
  const low = { ...privateSource, context: live }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValue({ hooks: [old, low], next: null })
  await open()
  await expandSource(0)
  await expandSource(1)
  const [legacy, limited] = pane().querySelectorAll('.hook-source')
  expect(legacy?.querySelector('[aria-label="Set up My commands"]')).toBeNull()
  expect(legacy?.textContent).toContain('Not supported by this source')
  expect(limited?.querySelector<HTMLButtonElement>('[aria-label="Set up My commands"]')!.disabled).toBe(true)
  expect(limited?.textContent).toContain('requires full message access')
  await action('Edit Group messages')
  expect(legacy?.querySelector('option[value="triage"]')).toBeNull()
  expect(call).toHaveBeenCalledOnce()
})

it.each([
  ['reaction', 'My reactions', { shortcuts: [{ key: 'review', prompt: 'Investigate' }] }],
  ['broadcast', 'Group @all', {}],
  ['direct', 'Direct messages', { excludedSenderIds: ['peer-1', 'peer-2'] }],
  ['document-mention', 'Document @mentions of me', {}]
] as const)('edits %s triage only on the original subscription and validates the follow-up window', async (event, label, options) => {
  const hook: AutomationHook = event === 'document-mention' ? { ...privateSource, eventTypes: ['document', 'document-mention'],
    context: { ...live, read: 'metadata', retention: 'metadata' } } : privateSource
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [hook], next: null })
    .mockRejectedValueOnce(new Error('Write unconfirmed'))
  await open()
  await action('Set up ' + label)
  if (event === 'direct') {
    await field('Hook Thread', 'triage')
    await field('Excluded sender IDs', 'peer-1\npeer-2')
  }
  await field('Hook prompt', 'Check privately')
  if (event === 'reaction') {
    await field('Reaction key 1', 'two keys')
    await field('Template 1', 'Investigate')
    await click('Enable hook')
    expect(call).toHaveBeenCalledOnce()
    await field('Reaction key 1', 'review')
  }
  if (event === 'document-mention') expect(pane().textContent).toContain('Document activity details only')
  for (const value of ['0.5', '1441', '']) {
    await field('Observation window (minutes)', value)
    await click('Enable hook')
    expect(call).toHaveBeenCalledOnce()
  }
  await field('Observation window (minutes)', '0')
  await click('Enable hook')
  expect(call.mock.calls[1]).toEqual(['automation.hook', {
    target: call.mock.calls[0]![1].target, subscriptionId: source.subscriptionId, enabled: true,
    rule: { event, prompt: 'Check privately', revision: 0, destination: { kind: 'mote' },
      triage: { ...options, followUpMs: 0 }, debounceMs: 1000, maxWaitMs: 10000 }
  }])
  expect(pane().textContent).toContain('Write unconfirmed')
  expect(pane().querySelector<HTMLInputElement>('[aria-label="Observation window (minutes)"]')?.value).toBe('0')
})

it('uses the original receipt to renew or stop a follow-up and rechecks activity after the write', async () => {
  let until = Date.now() + 60_000
  const call = vi.spyOn(api.automation, 'call').mockImplementation(async (method, input) => {
    if (method === 'automation.hooks') return { hooks: [privateSource], next: null }
    if (method === 'automation.history') return {
      events: [hookRun(25, { event: 'command', status: 'completed', following: 19, ...(until && { observingUntil: until }) })],
      next: null, buckets: []
    }
    if (method === 'automation.hook' && 'followUp' in input && input.followUp) {
      until = input.followUp.action === 'renew' ? until + 60_000 : 0
      return privateSource
    }
    throw new Error('Unexpected call')
  })
  await open()
  await click('View activity')
  expect(pane().querySelector('.hook-activity')?.textContent).toContain('My commands · Run completed')
  expect(pane().textContent).toContain('Following receipt #19')
  await action('Renew observation for receipt 25')
  expect(pane().textContent).toContain(new Date(until).toLocaleString())
  await action('Stop observing for receipt 25')
  expect(pane().querySelector('[aria-label="Stop observing for receipt 25"]')).toBeNull()
  expect(call.mock.calls.filter(([method]) => method === 'automation.hook')).toEqual(['renew','stop'].map(action =>
    ['automation.hook', { target: call.mock.calls[0]![1].target, subscriptionId: source.subscriptionId,
      enabled: true, followUp: { receiptId: 25, action } }]))
})

const discovery = { adapterId: 'private', accountId: 'me', event: 'command' as const }
const intake = { ...discovery, supported: true, active: 0 }
const commandPolicy = {
  enabled: true, revision: 0, mode: 'continuous' as const, prompt: 'Find new assignments',
  triage: { followUpMs: 1800000, shortcuts: [{ key: '!', prompt: 'List decisions' }] }
}

function discoveryDirectory(accountIds = ['me'], allHistory = true) {
  return vi.spyOn(api.userContext, 'call').mockResolvedValueOnce({ connectors: [
    { adapterId: 'bot', identity: 'agent', capabilities: ['automation'] },
    { adapterId: 'manual', identity: 'human', capabilities: ['account', 'discover'] },
    { adapterId: 'documents', identity: 'human', capabilities: ['document', 'automation'] },
    { adapterId: discovery.adapterId, identity: 'human', capabilities: allHistory ? ['automation', 'all-history'] : ['automation'] }
  ] }).mockResolvedValueOnce({
    adapterId: discovery.adapterId, custom: false, hasDefault: !accountIds.length, accountIds
  })
}

const discoveryField = (name: string) => pane().querySelector<HTMLInputElement>(`[aria-label="Discovery ${name}"]`)?.value

it('enables separate account search only after explicit consent and pauses the saved policy without applying edits', async () => {
  const directory = discoveryDirectory()
  const policy = { ...commandPolicy, revision: 1 }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [], next: null }).mockResolvedValueOnce(intake)
    .mockResolvedValueOnce({ ...intake, policy, active: 2, checkedAt: 123 })
    .mockResolvedValueOnce({ ...intake, policy: { ...policy, revision: 2, enabled: false } })
  await open()
  expect(directory).not.toHaveBeenCalled()
  const target = call.mock.calls[0]![1].target
  await click('Set up discovery')
  expect(directory.mock.calls).toEqual([
    ['context.connectors', { acceptCapabilities: ['all-history', 'scheduled-history'] }], ['context.accounts', { adapterId: 'private' }]
  ])
  expect(call.mock.calls[1]).toEqual(['automation.intake', { target, ...discovery }])
  expect(discoveryField('collection')).toBe('continuous')
  expect(pane().textContent).toContain('My commands · Off')
  const consent = () => pane().querySelector('[aria-label="Account discovery"] .hook-edit-context')!.textContent
  expect(consent()).toContain('Keep collecting')
  expect(consent()).toContain('Private Main · 30 min')
  expect(pane().textContent).toContain('account-wide search')
  expect(pane().textContent).toContain('full message access')
  await field('Discovery prompt', commandPolicy.prompt)
  await click('Enable account discovery')
  expect(call).toHaveBeenCalledTimes(2)
  await field('Template 1', commandPolicy.triage.shortcuts[0]!.prompt)
  await click('Enable account discovery')
  expect(call.mock.calls[2]).toEqual(['automation.intake', { target, ...discovery, policy: commandPolicy }])
  expect(pane().textContent).toContain('2 active chats')
  await field('Discovery collection', 'snapshot')
  expect(consent()).toContain('Import once')
  await field('Discovery prompt', 'Pending')
  await click('Pause discovery')
  expect(call.mock.calls[3]).toEqual(['automation.intake', { target, ...discovery, policy: { ...policy, enabled: false } }])
  expect(discoveryField('prompt')).toBe('Pending')
  expect(pane().textContent).toContain('My commands · Off')
  expect(directory).toHaveBeenCalledTimes(2)
})

it('separates direct message discovery, enforces a positive window and requires review after a conflicting save', async () => {
  discoveryDirectory()
  const direct = { ...intake, event: 'direct' as const }
  const policy = { enabled: true, revision: 0, mode: 'temporary' as const, prompt: 'Flag questions',
    triage: { followUpMs: 60000, excludedSenderIds: ['sender-2'] } }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page).mockResolvedValueOnce(intake)
    .mockResolvedValueOnce(direct).mockRejectedValueOnce(new Error('Status unknown'))
    .mockResolvedValueOnce({ ...direct, policy: { ...policy, revision: 1, prompt: 'Changed elsewhere' } })
    .mockResolvedValueOnce(intake)
  await open()
  const target = call.mock.calls[0]![1].target
  await click('Set up discovery')
  await field('Discovery prompt', 'Only commands')
  await field('Discovery event', 'direct')
  expect(discoveryField('prompt')).toBe('')
  expect(discoveryField('collection')).toBe('temporary')
  expect(pane().querySelector('[aria-label="Command 1"]')).toBeNull()
  await field('Discovery prompt', policy.prompt)
  await field('Excluded sender IDs', 'sender-2')
  await field('Observation window (minutes)', '0')
  await click('Enable account discovery')
  expect(call).toHaveBeenCalledTimes(3)
  await field('Observation window (minutes)', '1')
  const consent = pane().querySelector('[aria-label="Account discovery"] .hook-edit-context')!.textContent
  expect(consent).toContain('Temporary only')
  expect(consent).toContain('Private Main · 1 min')
  await click('Enable account discovery')
  expect(call.mock.calls[3]).toEqual(['automation.intake', { target, ...discovery, event: 'direct', policy }])
  expect(pane().textContent).toContain('Status unknown')
  await click('Refresh discovery')
  expect(discoveryField('prompt')).toBe(policy.prompt)
  await click('Save discovery changes')
  expect(call).toHaveBeenCalledTimes(5)
  await click('Reset draft')
  expect(discoveryField('prompt')).toBe('Changed elsewhere')
  await field('Discovery event', 'command')
  expect(discoveryField('prompt')).toBe('Only commands')
})

it('never transfers discovery support or a draft to a different account when a read returns late', async () => {
  discoveryDirectory(['me', 'other'])
  let finish!: (value: typeof intake) => void
  const response = new Promise<typeof intake>(resolve => { finish = resolve })
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page).mockResolvedValueOnce(intake)
    .mockReturnValueOnce(response).mockResolvedValueOnce({ ...intake, accountId: 'other', supported: false, issue: 'Scope unavailable' })
    .mockRejectedValueOnce(new Error('Method unavailable'))
  await open()
  await click('Set up discovery')
  expect(call).toHaveBeenCalledOnce()
  await field('Discovery account', 'me')
  await field('Discovery prompt', 'Personal prompt')
  await click('Refresh discovery')
  await field('Discovery account', 'other')
  await act(async () => finish(intake))
  expect(call.mock.calls[3]).toEqual(['automation.intake', { target: call.mock.calls[0]![1].target, ...discovery, accountId: 'other' }])
  expect(discoveryField('prompt')).toBeUndefined()
  expect(pane().textContent).toContain('Scope unavailable')
  expect(pane().textContent).not.toContain('Enable account discovery')
  await click('Refresh discovery')
  expect(pane().textContent).toContain('Method unavailable')
  expect(pane().textContent).not.toContain('Enable account discovery')
  expect(toggle().disabled).toBe(false)
})

it('checks a file account only on request and uses the exact verified identity for one-time history', async () => {
  const directory = discoveryDirectory([]).mockResolvedValueOnce({ adapterId: 'private', accountId: 'file-account' })
  const address = { ...discovery, accountId: 'file-account' }
  const policy = { ...commandPolicy, mode: 'snapshot' as const }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page).mockResolvedValueOnce({ ...intake, ...address })
    .mockResolvedValueOnce({ ...intake, ...address, policy: { ...policy, revision: 1 } })
  await open()
  await click('Set up discovery')
  expect(directory).toHaveBeenCalledTimes(2)
  expect(call).toHaveBeenCalledOnce()
  await click('Check token file account')
  expect(directory).toHaveBeenLastCalledWith('context.account', { adapterId: 'private' })
  await field('Discovery collection', 'snapshot')
  await field('Discovery prompt', commandPolicy.prompt)
  await field('Template 1', commandPolicy.triage.shortcuts[0]!.prompt)
  await click('Enable account discovery')
  expect(call.mock.calls[2]).toEqual(['automation.intake', { target: call.mock.calls[0]![1].target, ...address, policy }])
})

it('limits a search-only connection to temporary discovery and preserves a pause route after support is lost', async () => {
  discoveryDirectory(['me'], false)
  const policy = { ...commandPolicy, mode: 'temporary' as const, revision: 3 }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page).mockResolvedValueOnce(intake)
    .mockResolvedValueOnce({ ...intake, policy, supported: false })
    .mockResolvedValueOnce({ ...intake, supported: false, policy: { ...policy, enabled: false, revision: 4 } })
  await open()
  await click('Set up discovery')
  expect(discoveryField('collection')).toBe('temporary')
  expect(pane().querySelector<HTMLOptionElement>('[aria-label="Discovery collection"] option[value="continuous"]')!.disabled).toBe(true)
  await field('Discovery prompt', commandPolicy.prompt)
  await field('Template 1', commandPolicy.triage.shortcuts[0]!.prompt)
  await field('Discovery collection', 'snapshot')
  await click('Enable account discovery')
  expect(call).toHaveBeenCalledTimes(2)
  await click('Refresh discovery')
  expect(discoveryField('prompt')).toBeUndefined()
  await click('Pause discovery')
  expect(call.mock.calls[3]).toEqual(['automation.intake', {
    target: call.mock.calls[0]![1].target, ...discovery, policy: { ...policy, enabled: false }
  }])
})

it('opens a source editor at its prompt, returns focus on cancel and preserves the source when discovery is toggled', async () => {
  discoveryDirectory()
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [privateSource], next: null }).mockResolvedValueOnce(intake)
  await open()
  const sourcePanel = pane().querySelector('[aria-label="Existing subscriptions"]')!
  expect(sourcePanel.textContent).toContain('Sending replies requires separate permission')
  const editor = () => sourcePanel.querySelector<HTMLButtonElement>('[aria-label="Set up Group messages"]')!
  editor().focus()
  await action('Set up Group messages')
  const input = sourcePanel.querySelector<HTMLTextAreaElement>('[aria-label="Hook prompt"]')!
  expect(document.activeElement).toBe(input)
  await field('Hook prompt', 'Review changes only here')
  const disclosure = [...pane().querySelectorAll('button')].find(item => item.textContent === 'Set up discovery')!
  expect(disclosure.getAttribute('aria-expanded')).toBe('false')
  await click('Set up discovery')
  const discoveryPanel = document.getElementById(disclosure.getAttribute('aria-controls')!)!
  expect(disclosure.getAttribute('aria-expanded')).toBe('true')
  expect(discoveryPanel.hidden).toBe(false)
  expect(discoveryField('prompt')).toBe('')
  await click('Hide discovery')
  expect(discoveryPanel.hidden).toBe(true)
  expect(input.value).toBe('Review changes only here')
  await click('Cancel')
  expect(document.activeElement).toBe(editor())
  expect(call).toHaveBeenCalledTimes(2)
})

it('does not end ongoing follow-ups when a discovery draft is reverted to the saved settings', async () => {
  discoveryDirectory()
  const policy = { ...commandPolicy, revision: 7 }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page).mockResolvedValueOnce({ ...intake, policy, active: 3 })
  await open()
  await click('Set up discovery')
  expect(pane().textContent).toContain('3 active chats')
  expect(pane().textContent).toContain('ends observation of these chats. Private plans are unchanged.')
  await field('Discovery collection', 'snapshot')
  await field('Discovery collection', policy.mode)
  await field('Observation window (minutes)', '30.0')
  await click('Save discovery changes')
  expect(call).toHaveBeenCalledTimes(2)
  await field('Template 1', 'This is an actual change')
  expect([...pane().querySelectorAll('button')].find(button => button.textContent === 'Save discovery changes')?.disabled).toBe(false)
})

it('rejoins a pending account write after collapse without repeating it or reverting to the old revision', async () => {
  const directory = discoveryDirectory()
  directory.mockResolvedValueOnce({ connectors: [{ adapterId: 'private', identity: 'human', capabilities: ['automation', 'all-history'] }] })
    .mockResolvedValueOnce({ adapterId: 'private', accountIds: ['me'], custom: false, hasDefault: false })
  const result = { ...intake, policy: { ...commandPolicy, revision: 1 } }
  let finish!: (value: typeof result) => void
  const pending = new Promise<typeof result>(resolve => { finish = resolve })
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page).mockResolvedValueOnce(intake).mockReturnValueOnce(pending)
  await open()
  await click('Set up discovery')
  await field('Discovery prompt', commandPolicy.prompt)
  await field('Template 1', commandPolicy.triage.shortcuts[0]!.prompt)
  await click('Enable account discovery')
  expect(pane().querySelector('[aria-label="Discovery settings"]')?.getAttribute('aria-busy')).toBe('true')
  await click('Enable account discovery')
  await click('Hide discovery')
  await click('Set up discovery')
  expect(pane().textContent).not.toContain('Enable account discovery')
  expect(call).toHaveBeenCalledTimes(3)
  await act(async () => finish(result))
  expect(pane().textContent).toContain('My commands · On')
  expect(discoveryField('prompt')).toBe(commandPolicy.prompt)
  expect(pane().textContent).not.toContain('The saved policy changed')
  await click('Save discovery changes')
  expect(call).toHaveBeenCalledTimes(3)
})

it('keeps edits resumable on the confirmed new revision after pausing a discovery policy', async () => {
  discoveryDirectory()
  const policy = { ...commandPolicy, revision: 2 }
  const paused = { ...policy, enabled: false, revision: 3 }
  const prompt = 'New instructions for a future chat'
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page).mockResolvedValueOnce({ ...intake, policy })
    .mockResolvedValueOnce({ ...intake, policy: paused }).mockResolvedValueOnce({ ...intake, policy: { ...policy, prompt, revision: 4 } })
  await open()
  await click('Set up discovery')
  await field('Discovery prompt', prompt)
  await click('Pause discovery')
  expect(discoveryField('prompt')).toBe(prompt)
  expect(pane().textContent).not.toContain('The saved policy changed')
  await click('Enable account discovery')
  expect(call.mock.calls[3]).toEqual(['automation.intake', {
    target: call.mock.calls[0]![1].target, ...discovery, policy: { ...policy, prompt, revision: 3 }
  }])
})

it('returns to the same personal account and event after hiding discovery and rechecks support before restoring the prompt', async () => {
  const directory = discoveryDirectory(['me', 'other'])
  directory.mockResolvedValueOnce({ connectors: [{ adapterId: 'private', identity: 'human', capabilities: ['automation'] }] })
    .mockResolvedValueOnce({ adapterId: 'private', accountIds: ['me', 'other'], custom: false, hasDefault: false })
  const other = { ...intake, accountId: 'other' }
  const direct = { ...other, event: 'direct' as const }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page).mockResolvedValueOnce(other)
    .mockResolvedValueOnce(direct).mockResolvedValueOnce(direct)
  await open()
  await click('Set up discovery')
  await field('Discovery account', other.accountId)
  await field('Discovery event', 'direct')
  await field('Discovery prompt', 'Only direct messages on this account')
  await click('Hide discovery')
  await click('Set up discovery')
  expect(call.mock.calls[3]).toEqual(['automation.intake', {
    target: call.mock.calls[0]![1].target, adapterId: 'private', accountId: 'other', event: 'direct'
  }])
  expect(discoveryField('account')).toBe('other')
  expect(discoveryField('event')).toBe('direct')
  expect(discoveryField('prompt')).toBe('Only direct messages on this account')
})

it('shows which group rules still handle mentions or broadcasts without a separate rule', async () => {
  const ordinary = { ...group, enabled: true, revision: 1 }
  const { thread: _, ...base } = ordinary
  const triage = { ...base, destination: { kind: 'mote' as const }, triage: { followUpMs: 0 } }
  vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [{ ...privateSource, rules: [ordinary] }], next: null })
    .mockResolvedValueOnce({ hooks: [{ ...privateSource, rules: [triage] }], next: null })
  await open()
  const rule = (label: string) => pane().querySelector(`.hook-rule[aria-label="${label}"]`)!.textContent
  expect(rule('Group @mentions of me')).toContain('Uses the Group messages rule')
  expect(rule('Group @all')).toContain('Uses the Group messages rule')
  await field('Example event', 'broadcast')
  expect(preview()).toContain('regular group rule')
  await click('Refresh')
  expect(rule('Group @mentions of me')).toContain('Uses the Group messages rule')
  expect(rule('Group @all')).not.toContain('Uses the Group messages rule')
  expect(preview()).toContain('No run.')
})

it('shows a personal name first, distinguishes duplicates and keeps the exact subscription in edit, permissions and activity', async () => {
  const named = { ...privateSource, displayName: 'Release planning' }
  const duplicate = (channelId: string) => ({ ...named, subscriptionId: 'grant-' + channelId, displayName: 'Studio',
    source: { ...source.source, channelId } })
  const unnamed = { ...privateSource, subscriptionId: 'other', source: { ...source.source, channelId: 'fallback-name' } }
  const grants = vi.spyOn(api.userContext, 'call')
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({
    hooks: [named, duplicate('alpha'), duplicate('beta'), unnamed], next: null
  }).mockResolvedValueOnce({ events: [], next: null, buckets: [] })
  await open()
  await expandSource(0)
  const headings = [...pane().querySelectorAll('.hook-source h3')].map(node => node.textContent)
  expect(headings[0]).toBe(named.displayName)
  expect(headings[1]).toContain('Studio · alpha')
  expect(headings[2]).toContain('Studio · beta')
  expect(headings[3]).toContain('fallback-name')
  await action('Set up My commands')
  for (const selector of ['[data-hook-edit-context]', '[data-hook-edit-context-save]', '.hook-controls .context-grant-target']) {
    const details = pane().querySelector(selector)!.textContent
    expect(details).toContain(named.displayName)
    expect(details).toContain(named.source.accountId)
    expect(details).toContain(named.source.channelId)
  }
  await click('View activity')
  expect(pane().querySelector('.hook-activity .context-grant-target')?.textContent).toContain(named.displayName)
  expect(call).toHaveBeenLastCalledWith('automation.history', expect.objectContaining({
    target: call.mock.calls[0]![1].target, subscriptionId: named.subscriptionId
  }))
  expect(grants).not.toHaveBeenCalled()
})

it('opens active follow-ups for the selected Mote without changing an event rule or granting access', async () => {
  const directory = vi.spyOn(api.userContext, 'call')
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page).mockResolvedValueOnce({ items: [], next: null })
  await open(2)
  await select(2)
  const { target } = call.mock.calls[0]![1]
  await click('Follow-ups')
  expect(call.mock.calls).toEqual([
    ['automation.hooks', { target }], ['automation.matters', { target, filter: 'active' }]
  ])
  expect(directory).not.toHaveBeenCalled()
})

it('finds an exact Mote locally, keeps names distinguishable and returns focus without changing any permissions', async () => {
  const grants = vi.spyOn(api.userContext, 'call')
  const call = vi.spyOn(api.automation, 'call').mockResolvedValue(page)
  await open(3, false, moteTopics.map((topic, index) => ({
    ...topic, title: index === 0 ? 'Launch' : 'Studio', summary: index === 1 ? 'Release notes' : 'Editorial review'
  })))
  expect(pane().querySelector('.mote-destination select')).toBeNull()
  const list = () => pane().querySelector('[aria-label="Local Motes"]')!
  const rows = () => [...list().querySelectorAll('button')]
  expect(rows()).toHaveLength(3)
  expect(rows()[1]!.textContent).toContain('Release notes')
  expect(rows()[1]!.textContent).toContain('analyst')
  expect(rows()[2]!.textContent).toContain('quiet')
  await field('Find a Mote', 'missing')
  expect(pane().textContent).toContain('No matching Motes')
  await field('Find a Mote', 'QUIET')
  expect(rows()).toHaveLength(1)
  expect(call).not.toHaveBeenCalled()
  await select(1)
  expect(call).toHaveBeenCalledOnce()
  expect(call.mock.calls[0]![1].target.spaceId).toBe(topicContentSpaceId(scratchWorkspace, moteTopics[2]!))
  expect(pane().querySelector('.mote-destination')?.textContent).toContain('Rules for Studio')
  const change = document.activeElement
  expect(change?.textContent).toBe('Change Mote')
  await click('Change Mote')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Find a Mote')
  expect(rows().map(row => row.getAttribute('aria-current'))).toEqual([null, null, 'true'])
  await field('Find a Mote', 'release')
  expect(rows()).toHaveLength(1)
  const escape = () => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await escape()
  expect(rows()).toHaveLength(3)
  await escape()
  expect(list()).toBeNull()
  expect(document.activeElement).toBe(change)
  expect(call).toHaveBeenCalledOnce()
  expect(grants).not.toHaveBeenCalled()
})

it('scans sources before opening a rule, filters the loaded page locally and keeps one draft with its source', async () => {
  const named = { ...configured, displayName: 'Release' }
  const next = { ...source, displayName: 'Planning', subscriptionId: 'other', source: { ...source.source, channelId: 'other-chat' } }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValue({ hooks: [named, next], next: null })
  await open()
  const rows = () => [...pane().querySelectorAll('.hook-source:not([hidden])')]
  expect(rows()).toHaveLength(2)
  expect(rows()[0]!.textContent).toContain('Group messages')
  expect(rows()[0]!.textContent).toContain('Dedicated Thread')
  expect(rows()[0]!.querySelector('.hook-rule')).toBeNull()
  await field('Find a subscription', 'OTHER-chat')
  expect(rows()).toHaveLength(1)
  expect(rows()[0]!.textContent).toContain('Planning')
  await expandSource(0)
  await action('Set up Group messages')
  await field('Hook prompt', 'Draft for Planning')
  await field('Find a subscription', 'reLeaSe')
  expect(rows()).toHaveLength(1)
  expect(rows()[0]!.textContent).toContain('Release')
  expect(rows()[0]!.querySelector('.hook-rule')).toBeNull()
  await field('Find a subscription', '')
  expect(rows()[1]!.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Draft for Planning')
  expect(call).toHaveBeenCalledOnce()
})

it('keeps a saving source open and only submits the draft once after hiding and reopening its rules', async () => {
  const updated = { ...saved, rules: [{ ...saved.rules[0]!, prompt: 'Keep the plan private', revision: 2 }] }
  const other = { ...source, subscriptionId: 'second', source: { ...source.source, channelId: 'room-b' } }
  const pending = Promise.withResolvers<AutomationHook>()
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [saved, other], next: null })
    .mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ hooks: [updated, other], next: null })
  await open()
  await expandSource(0)
  await action('Edit Group messages')
  await field('Hook prompt', updated.rules[0]!.prompt)
  await click('Hide rules')
  await expandSource(0)
  expect(pane().querySelector<HTMLTextAreaElement>('textarea')!.value).toBe(updated.rules[0]!.prompt)
  const save = [...pane().querySelectorAll('button')].find(button => button.textContent === 'Save changes')!
  await act(async () => { save.click(); save.click() })
  expect(pane().querySelector<HTMLButtonElement>('[aria-label^="Hide rules for"]')!.disabled).toBe(true)
  expect(call.mock.calls[1]).toEqual(['automation.hook', { target: call.mock.calls[0]![1].target,
    subscriptionId: saved.subscriptionId, enabled: true, rule: { ...group, revision: 1, prompt: updated.rules[0]!.prompt } }])
  await act(async () => pending.resolve(updated))
  expect(pane().querySelector<HTMLButtonElement>('[aria-label^="Hide rules for"]')!.disabled).toBe(false)
  expect(pane().querySelector('textarea')).toBeNull()
  expect(call.mock.calls.map(([method]) => method)).toEqual(['automation.hooks', 'automation.hook', 'automation.hooks'])
})

it.each([
  ['Private note', 'reaction-digest', 'Private to-do list'],
  ['Private to-do list', 'reaction-task', 'Private note']
] as const)('prepares a %s for my own reaction only after explicit enable', async (label, template, other) => {
  const read = vi.spyOn(api.userContext, 'call').mockResolvedValueOnce({ source: source.source, next:null, events:[], reactions:[
    {messageId:'original', reactions:[{key:'BOOK',label:'Book',emoji:'📖',count:2}]},
    {messageId:'second', reactions:[{key:'BOOK',label:'Book',emoji:'📖',count:1}]}] })
  const call = vi.spyOn(api.automation,'call').mockResolvedValueOnce({hooks:[privateSource],next:null})
    .mockRejectedValueOnce(new Error('Outcome unknown'))
  await open()
  const reactions = pane().querySelector('[aria-label="My reactions"]')!
  expect(reactions.textContent).toContain('private note or to-do')
  await action('Set up My reactions')
  expect(document.activeElement).toBe(reactions.querySelector('[aria-label="Reaction key 1"]'))
  expect(reactions.textContent).toContain('you add')
  expect(reactions.textContent).toContain('relevant context')
  expect(reactions.textContent).toContain('private Main conversation')
  expect(reactions.textContent).toContain('does not post a reply')
  expect(read).not.toHaveBeenCalled()
  await click('Choose a recent reaction')
  expect(read.mock.calls).toEqual([['context.history',{source:source.source,recent:true,order:'sent',limit:20,
    bodies:true,rich:'structured',reactions:true}]])
  expect(pane().querySelectorAll('[aria-label="Choose BOOK"]')).toHaveLength(1)
  await action('Choose BOOK')
  const entry = reactions.querySelector<HTMLTextAreaElement>('[aria-label="Template 1"]')!
  expect(document.activeElement).toBe(entry)
  await click(other)
  const otherPrompt = entry.value
  await click(label)
  expect(entry.value).toBe(renderAmuxProtocol('schedule-input', template))
  expect(reactions.textContent).toContain('When you add BOOK in room-a')
  expect(reactions.textContent).toContain(label === 'Private note' ? 'prepare a private note' : 'prepare a private to-do list')
  expect(entry.value).not.toBe(otherPrompt)
  expect(document.activeElement).toBe(entry)
  expect(reactions.querySelector('[aria-pressed="true"]')?.textContent).toBe(label)
  expect(call).toHaveBeenCalledOnce()
  await click('Enable hook')
  expect(call.mock.calls[1]).toMatchObject(['automation.hook', {subscriptionId:source.subscriptionId,enabled:true,rule:{
    event:'reaction',destination:{kind:'mote'},prompt:renderAmuxProtocol('schedule-input', 'reaction-private'),triage:{
      followUpMs:0,shortcuts:[{key:'BOOK',prompt:renderAmuxProtocol('schedule-input', template)}]}}}])
  expect(read).toHaveBeenCalledOnce()
})

it('keeps a custom reaction template intact when another reaction gets a private to-do', async () => {
  const call = vi.spyOn(api.automation,'call').mockResolvedValueOnce({hooks:[privateSource],next:null})
    .mockRejectedValueOnce(new Error('Write unconfirmed'))
  await open()
  await action('Set up My reactions')
  await field('Reaction key 1', 'REVIEW')
  await field('Template 1', 'My own instructions')
  await click('Add reaction')
  await field('Reaction key 2', 'DONE')
  await click('Private to-do list')
  expect(call).toHaveBeenCalledOnce()
  await click('Enable hook')
  expect(call.mock.calls[1]).toMatchObject(['automation.hook',{rule:{event:'reaction',triage:{shortcuts:[
    {key:'REVIEW',prompt:'My own instructions'},
    {key:'DONE',prompt:renderAmuxProtocol('schedule-input','reaction-task')}
  ]}}}])
  expect(pane().querySelector<HTMLTextAreaElement>('[aria-label="Template 1"]')?.value).toBe('My own instructions')
})

const savedReaction: AutomationHook = { ...privateSource, rules: [{event:'reaction', enabled:true, revision:3,
  destination:{kind:'mote'}, prompt:'Review privately.', debounceMs:1000, maxWaitMs:10000,
  triage:{followUpMs:0,shortcuts:[{key:'STAR',prompt:'Keep a note.'}]}}] }
const checkPage = {hooks:[savedReaction],next:null}
const checked = {...checkPage,preview:{outcome:'match',ruleEvent:'reaction',latest:{
  reason:'duplicate',key:'STAR',at:100_000,sequence:72,revision:3,receiptId:35,
  execution:{count:2,event:'reaction',revision:3,status:'accepted',following:29}
}}} as const

it('checks only the saved subscription and shows the actual reaction and receipt independently of the example',async()=>{
  const call=vi.spyOn(api.automation,'call').mockResolvedValueOnce(checkPage)
    .mockResolvedValueOnce({...checkPage,preview:checked.preview})
    .mockResolvedValueOnce({...checkPage,preview:{...checked.preview,outcome:'unlisted-key'}})
    .mockResolvedValueOnce({receiptId:35,source:source.source,hit:{sequence:72,state:'current',preview:'The agreed deadline'}})
    .mockRejectedValueOnce(new Error('Not confirmed'))
  await open()
  const {target}=call.mock.calls[0]![1]
  const area=pane().querySelector('[aria-label="My reactions"]')!
  expect(area.querySelector<HTMLInputElement>('[aria-label="Example reaction key"]')!.value).toBe('STAR')
  expect(call).toHaveBeenCalledOnce()
  await click('Check rule')
  expect(call.mock.calls[1]).toEqual(['automation.hooks',{target,subscriptionId:'first',preview:{event:'reaction',key:'STAR'}}])
  expect(area.textContent).toContain('Would match')
  await field('Example reaction key','BOOK')
  expect(area.textContent).not.toContain('Would match')
  await click('Check rule')
  expect(call.mock.calls[2]![1]).toMatchObject({preview:{event:'reaction',key:'BOOK'}})
  expect(area.textContent).toContain('not on the saved rule')
  const actual=area.querySelector('[aria-label="Latest verified reaction"]')!
  for(const detail of ['STAR','Already recorded','Receipt #35','Completion unconfirmed','2 matches grouped','Following receipt #29'])
    expect(actual.textContent).toContain(detail)
  expect(actual.textContent).not.toContain('BOOK')
  await click('View original')
  expect(call.mock.calls[3]).toEqual(['automation.hit',{target,receiptId:35,sequence:72}])
  expect(actual.textContent).toContain('The agreed deadline')
  await click('Check rule')
  expect(area.textContent).toContain('Showing the previous check')
  expect(call.mock.calls.every(([method])=>method==='automation.hooks'||method==='automation.hit')).toBe(true)
})

it('rejects late checks, different source proofs and an original returned for a different account',async()=>{
  const late=Promise.withResolvers<typeof checkPage & {preview:typeof checked.preview}>()
  const other={...source.source,accountId:'another'}
  const call=vi.spyOn(api.automation,'call').mockResolvedValueOnce(checkPage)
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({...checkPage,preview:checked.preview,hooks:[{...savedReaction,source:other}]})
    .mockResolvedValueOnce({...checkPage,preview:checked.preview})
    .mockResolvedValueOnce({receiptId:35,source:other,hit:{sequence:72,state:'current',preview:'Outside this account'}})
  await open()
  await click('Check rule')
  await field('Example reaction key','BAD')
  await act(async()=>late.resolve({...checkPage,preview:checked.preview}))
  expect(pane().textContent).not.toContain('Receipt #35')
  await click('Check rule')
  expect(pane().textContent).toContain('Subscription or rule changed')
  expect(pane().textContent).not.toContain('Receipt #35')
  await field('Example reaction key','STAR')
  await click('Check rule')
  await click('View original')
  expect(pane().textContent).toContain('Original unavailable')
  expect(pane().textContent).not.toContain('Outside this account')
  expect(call).toHaveBeenCalledTimes(5)
})

it('keeps receipt matches on demand and refuses another account on a later page',async()=>{
  const call=vi.spyOn(api.automation,'call').mockResolvedValueOnce(checkPage)
    .mockResolvedValueOnce({events:[hookRun(25,{event:'reaction',status:'accepted'})],next:null,buckets:[]})
    .mockResolvedValueOnce({receiptId:25,source:source.source,items:[{sequence:7,state:'current',preview:'Item seven'}],next:7})
    .mockResolvedValueOnce({receiptId:25,source:{...source.source,accountId:'other'},items:[{sequence:8,state:'current',preview:'Private elsewhere'}],next:null})
  await open()
  await click('View activity')
  const details=pane().querySelector<HTMLDetailsElement>('.hook-activity details')!
  await act(async()=>{details.open=true;details.dispatchEvent(new Event('toggle'))})
  expect(call).toHaveBeenCalledTimes(2)
  await action('Show matches for receipt 25')
  expect(call.mock.calls[2]).toEqual(['automation.hits',{target:call.mock.calls[0]![1].target,receiptId:25,limit:3}])
  expect(details.textContent).toContain('Item seven')
  await action('Next matches for receipt 25')
  expect(call.mock.calls[3]![1]).toMatchObject({receiptId:25,after:7})
  expect(details.textContent).toContain('Couldn’t check matching messages')
  expect(details.textContent).not.toContain('Private elsewhere')
})

it('checks native samples against saved rules only when requested',async()=>{
  const call=vi.spyOn(api.automation,'call').mockResolvedValueOnce(checkPage)
    .mockResolvedValueOnce({...checkPage,preview:{outcome:'no-rule'}})
    .mockResolvedValueOnce({...checkPage,preview:{outcome:'no-rule'}})
  await open()
  await field('Example event','command')
  await field('Example command','!review')
  expect(call).toHaveBeenCalledOnce()
  await click('Check command')
  expect(call.mock.calls[1]![1]).toMatchObject({subscriptionId:'first',preview:{event:'command',key:'!review'}})
  expect(pane().textContent).toContain('No saved rule handles this event')
  await field('Example event','direct')
  expect(pane().textContent).not.toContain('No saved rule handles this event')
  await field('Sender ID (optional)','native-identity')
  await click('Check direct message')
  expect(call.mock.calls[2]![1]).toMatchObject({subscriptionId:'first',preview:{event:'direct',senderId:'native-identity'}})
})

it('distinguishes a full original, shortened preview and restricted metadata on the same receipt', async()=>{
  const record={receiptId:35,source:source.source,hit:{sequence:72,state:'current' as const}}
  vi.spyOn(api.automation,'call').mockResolvedValueOnce(checkPage)
    .mockResolvedValueOnce({...checkPage,preview:checked.preview})
    .mockResolvedValueOnce({...record,hit:{...record.hit,preview:'Short',truncated:true},
      event:{id:'example',at:1,senderId:'writer',kind:'text',text:'Full original'}})
    .mockResolvedValueOnce({...record,hit:{...record.hit,preview:'Short',truncated:true}})
    .mockResolvedValueOnce({...record,hit:{...record.hit,issue:'Only metadata was retained.'}})
  await open()
  await click('Check rule')
  for(const text of ['Full original','Short…','Only metadata was retained.']) {
    await click('View original')
    expect(pane().querySelector('.hook-check blockquote')?.textContent).toBe(text)
    await click('Hide original')
    expect(pane().querySelector('.hook-check blockquote')).toBeNull()
  }
})

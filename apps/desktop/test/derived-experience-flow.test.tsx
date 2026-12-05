// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { act, StrictMode, useMemo, useRef, useState } from 'react'
import type { Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import * as derive from '@agentmux/core/agent-derived-actions'
import { learningPublicFixture } from '../../host/test/agent-learning-public-fixture'
import { FocusContextRow } from '../src/renderer/src/components/FocusContextRow'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { SessionLearningSurface } from '../src/renderer/src/components/SessionLearningSurface'
import { api } from '../src/renderer/src/lib/api'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { WORKBENCH_USER_STATE_KEY } from '../src/renderer/src/lib/workbench-user-storage'
import { useAppStore } from '../src/renderer/src/store'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div /> }))

const initial = useAppStore.getState()
let host: HTMLDivElement, root: Root
let dispose: (() => void) | undefined
beforeAll(async () => { dispose = await useAppStore.getState().initialize() })
afterAll(() => dispose?.())
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  host = document.createElement('div')
  document.body.append(host)
  root = createClientUiRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

async function waitFor(assertion: () => void) {
  const deadline = Date.now() + 5_000
  let lastFailure: unknown
  do {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
    try { assertion(); return } catch (error) { lastFailure = error }
  } while (Date.now() < deadline)
  throw lastFailure
}

function press(node: HTMLElement, key: string, extra: KeyboardEventInit = {}, nativeKeyCode?: number) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
  if (nativeKeyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: nativeKeyCode })
  return node.dispatchEvent(event)
}

async function learningScenario() {
  const f = await learningPublicFixture()
  vi.spyOn(api.agentLearning, 'call').mockImplementation((method, input) => f.client.call(method, input))
  vi.spyOn(api.agentLearning, 'confirm').mockImplementation(input => f.authority.confirm(input))
  vi.spyOn(api.topics, 'call').mockImplementation((method, input) => f.client.call(method, input))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => f.spatial.read())
  useAppStore.setState({ config: { ...composerConfig, ...f.config }, executorDetections: {}, hostExecutorInventories: {},
    executeControl: async () => ({ operation: 'space.ls', ...(await f.client.call('space.ls', { target: {} })) }) })
  const operation = await f.propose(await f.prepare())
  return { ...f, operation }
}

const stage = () => host.querySelector<HTMLElement>('[data-derived-action="pass-on-experience"]')
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.getAttribute('aria-label') === label || node.textContent === label)!

async function choose(label: string, choice: string) {
  const trigger = button(label)
  await waitFor(() => expect(trigger.disabled).toBe(false))
  await act(async () => { trigger.focus(); press(trigger, 'ArrowDown') })
  const matches = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter(row => row.textContent?.includes(choice))
  await waitFor(() => expect(matches(), `One readable ${label} option for ${choice}`).toHaveLength(1))
  await act(async () => { const option = matches()[0]!; option.focus(); press(option, 'Enter') })
  await waitFor(() => expect(matches()).toHaveLength(0))
}

function offerLearningDestination(only: 'experience-mote' | 'topic') {
  const resolve = derive.agentDeriveDefinition
  vi.spyOn(derive, 'agentDeriveDefinition').mockImplementation(input => {
    const definition = resolve(input)
    if (input !== 'pass-on-experience') return definition
    return { ...definition, single: definition.single.map(route =>
      route.target === only ? route : { ...route, trigger: 'send-task' as const }) }
  })
}

it.each([
  ['experience-mote', 'Mote', 'Topic', 0],
  ['topic', 'Topic', 'Mote', 1]
] as const)('offers only the %s review route for a new learning choice', async (route, allowed, excluded, targetIndex) => {
  const f = await learningScenario()
  offerLearningDestination(route)
  await act(async () => root.render(<SessionLearningSurface active source={f.operation.source} label="Original work" onClose={() => {}} />))
  await waitFor(() => {
    expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content)
    expect(api.topics.call).toHaveBeenCalledWith('topic.ls', {})
    expect(stage()?.textContent).not.toContain('Reading Topics')
  })
  const trigger = button('Learning destination')
  expect(trigger.textContent).toContain('Choose a ' + allowed)
  await act(async () => { trigger.focus(); press(trigger, 'ArrowDown') })
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  await waitFor(() => expect(options().some(item => item.textContent?.includes(allowed + ' · local'))).toBe(true))
  expect(options().some(item => item.textContent?.includes(excluded + ' · local'))).toBe(false)
  const option = options().find(item => item.textContent?.includes(allowed + ' · local'))!
  await act(async () => { option.focus(); press(option, 'Enter') })
  await choose('Learning Executor', 'Original saved Executor')
  expect(api.agentLearning.confirm).not.toHaveBeenCalled()
  await act(async () => button('Confirm & send for learning').click())
  await waitFor(() => expect(stage()?.textContent).toContain('Reviewed candidate confirmed'))
  expect(vi.mocked(api.agentLearning.confirm).mock.calls[0]![0].target).toEqual(f.targets[targetIndex])
})

it('distinguishes same-name Topics through explicit review and records the actual chosen Topic', async () => {
  const f = await learningScenario()
  const first = f.targets[1]!
  const before = await f.client.call('topic.inspect', { topicId: first.topicId })
  const other = (await f.client.call('topic.create', { topicId: 'view:same-name-second-topic', title: before.topic!.title })).topic
  expect(other.title).toBe(before.topic!.title)
  expect(other.categorySpaceIds).toEqual(before.topic!.categorySpaceIds)
  expect(other.directoryPath).not.toBe(before.topic!.directoryPath)
  await act(async () => root.render(<SessionLearningSurface active source={{ hostId: 'local', agentSessionId: 'source' }} label="Original work" onClose={() => {}} />))
  await waitFor(() => expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content))
  await choose('Learning destination', before.topic!.directoryPath)
  const confirm = button('Confirm & send for learning')
  const description = () => document.getElementById(confirm.getAttribute('aria-describedby') ?? '')?.textContent
  expect(description()).toContain(before.topic!.directoryPath)
  await choose('Learning destination', other.directoryPath)
  expect(description()).toContain(other.directoryPath)
  expect(description()).not.toContain(before.topic!.directoryPath)
  await choose('Learning Executor', 'Original saved Executor')
  expect(f.started).toHaveLength(1)
  await act(async () => confirm.click())
  await waitFor(() => expect(stage()?.querySelector('.session-learning__status')?.textContent).toContain(other.directoryPath))
  const { operation } = await f.client.call('agent.learning.inspect', { hostId: 'local', operationId: f.operation.operationId })
  expect(operation?.approved?.target).toMatchObject({ topicId: other.topicId, zoneId: other.zoneId })
  expect(operation?.learner?.context).toBe('confirmed')
  expect(f.started).toHaveLength(2)
})

it.each([false, true])('checks a retained confirmation without resending it after a reply is lost (approved: %s)', async delivered => {
  const f = await learningScenario()
  const source = { hostId: 'local', agentSessionId: 'source' }
  const key = JSON.stringify([source.hostId, source.agentSessionId])
  let written: string | null = null
  const confirm = vi.mocked(api.agentLearning.confirm).mockImplementationOnce(async input => {
    written = localStorage.getItem(WORKBENCH_USER_STATE_KEY)
    if (delivered) await f.authority.confirm(input)
    throw new Error('The original confirmation reply was lost.')
  })
  const render = () => root.render(<SessionLearningSurface active source={source} label="Original work" onClose={() => {}} />)
  await act(async () => render())
  await waitFor(() => expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content))
  await choose('Learning destination', 'Mote · local')
  await choose('Learning Executor', 'Original saved Executor')
  await act(async () => button('Confirm & send for learning').click())
  await waitFor(() => expect(stage()?.textContent).toContain('The original confirmation reply was lost.'))
  expect(button('Learning destination').disabled).toBe(true)
  expect(button('Learning Executor').disabled).toBe(true)
  expect(stage()?.textContent).not.toContain('Retry exact confirmation')
  expect(confirm).toHaveBeenCalledOnce()
  const input = confirm.mock.calls[0]![0]
  expect(written).not.toBeNull()
  const saved = JSON.parse(written!).state
  expect(saved.agentLearningReviewDrafts[key]).toMatchObject({
    operationId: f.operation.operationId, target: f.targets[0], executorId: input.executorId,
    confirmation: { attemptId: input.confirmationId, ownerRuntimeId: input.ownerRuntimeId, expectedRevision: f.operation.revision, candidateDigest: input.candidateDigest }
  })

  const call = vi.mocked(api.agentLearning.call)
  call.mockClear()
  // A change to new choices must not erase a persisted Mote request or prevent its inspection.
  offerLearningDestination('topic')
  let inspectAvailable = false
  call.mockImplementation((method, params) => {
    if (method === 'agent.learning.ls') return Promise.reject(new Error('The operation list is unavailable.'))
    if (method === 'agent.learning.inspect' && !inspectAvailable) return Promise.reject(new Error('The exact operation read is unavailable.'))
    return f.client.call<Parameters<typeof api.agentLearning.call>[0]>(method, params)
  })
  await act(async () => {
    root.unmount()
    const restored = useAppStore.persist.getOptions().merge!(saved, useAppStore.getState())
    useAppStore.setState(restored, true)
    root = createClientUiRoot(host)
    render()
  })
  await waitFor(() => expect(stage()?.textContent).toContain('The exact operation read is unavailable.'))
  expect(useAppStore.getState().agentLearningReviewDrafts[key]).toMatchObject({ confirmation: { attemptId: input.confirmationId }, target: f.targets[0] })
  expect(confirm).toHaveBeenCalledOnce()
  inspectAvailable = true
  const inspect = [...stage()!.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Inspect original request')!
  await act(async () => inspect.click())
  await waitFor(() => expect(useAppStore.getState().agentLearningReviewDrafts[key]!.confirmation).toBeUndefined())
  expect(call.mock.calls.filter(([method]) => method === 'agent.learning.ls')).toEqual([])
  expect(call.mock.calls.filter(([method]) => method === 'agent.learning.inspect')).toEqual([
    ['agent.learning.inspect', { hostId: source.hostId, operationId: f.operation.operationId }],
    ['agent.learning.inspect', { hostId: source.hostId, operationId: f.operation.operationId }]
  ])
  expect(confirm).toHaveBeenCalledOnce()

  let operation = (await f.client.call('agent.learning.inspect', { hostId: source.hostId, operationId: f.operation.operationId })).operation!
  if (delivered) {
    expect(stage()?.textContent).toContain('Reviewed candidate confirmed')
    expect(operation.approved?.target).toEqual(f.targets[0])
    expect(stage()?.querySelector('.session-learning__status')?.textContent).toContain('Mote · local')
  } else {
    expect(operation.approved).toBeNull()
    expect(f.started).toHaveLength(1)
    expect(button('Learning destination').dataset.value).toBe(JSON.stringify(f.targets[0]))
    await waitFor(() => expect(button('Learning destination').title).toContain('Mote · local'))
    await choose('Learning destination', 'Topic · local')
    await act(async () => button('Confirm & send for learning').click())
    await waitFor(() => expect(stage()?.textContent).toContain('Reviewed candidate confirmed'))
    operation = (await f.client.call('agent.learning.inspect', { hostId: source.hostId, operationId: f.operation.operationId })).operation!
    expect(operation.approved?.target).toEqual(f.targets[1])
    expect(confirm).toHaveBeenCalledTimes(2)
  }
  expect(operation.learner?.context).toBe('confirmed')
  expect(f.started).toHaveLength(2)
})

it('retains the original choices when confirmation cannot checkpoint and sends only on a new click', async () => {
  const f = await learningScenario()
  const source = { hostId: 'local', agentSessionId: 'source' }
  await act(async () => root.render(<SessionLearningSurface active source={source} label="Original work" onClose={() => {}} />))
  await waitFor(() => expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content))
  await choose('Learning destination', 'Mote · local')
  await choose('Learning Executor', 'Original saved Executor')
  const flush = vi.spyOn(api.ui, 'requestStorageFlush').mockRejectedValue(new Error('The original review checkpoint was unavailable.'))
  await act(async () => button('Confirm & send for learning').click())
  await waitFor(() => expect(stage()?.textContent).toContain('The original review checkpoint was unavailable.'))
  expect(api.agentLearning.confirm).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentLearningReviewDrafts[JSON.stringify(['local', 'source'])]).toMatchObject({
    operationId: f.operation.operationId, target: f.targets[0], executorId: 'saved'
  })
  expect(button('Confirm & send for learning').disabled).toBe(false)
  flush.mockResolvedValue(undefined)
  await act(async () => button('Confirm & send for learning').click())
  await waitFor(() => expect(stage()?.textContent).toContain('Reviewed candidate confirmed'))
  expect(api.agentLearning.confirm).toHaveBeenCalledOnce()
  const inspected = (await f.client.call('agent.learning.inspect', { hostId: source.hostId, operationId: f.operation.operationId })).operation!
  expect(inspected.approved?.target).toEqual(f.targets[0])
})

it.each(['partial topic list', 'missing spatial snapshot', 'failed spatial read'] as const)('keeps only the selected original Topic identifiable after a %s', async unavailable => {
  const f = await learningScenario()
  const first = (await f.client.call('topic.inspect', { topicId: f.targets[1]!.topicId })).topic!
  const selected = (await f.client.call('topic.create', { topicId: 'view:selected-topic', title: first.title })).topic
  expect(selected.categorySpaceIds).toEqual(first.categorySpaceIds)
  expect(selected.directoryPath).not.toBe(first.directoryPath)
  await act(async () => root.render(<SessionLearningSurface active source={{ hostId: 'local', agentSessionId: 'source' }} label="Original work" onClose={() => {}} />))
  await waitFor(() => expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content))
  await choose('Learning destination', selected.directoryPath)
  await choose('Learning Executor', 'Original saved Executor')
  const chosen = button('Learning destination')
  const confirm = button('Confirm & send for learning')
  const caption = () => document.getElementById(confirm.getAttribute('aria-describedby') ?? '')?.textContent ?? ''
  const exactValue = chosen.dataset.value
  const refresh = () => [...stage()!.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Check original')!
  const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  async function openChoices() {
    await act(async () => { chosen.focus(); press(chosen, 'ArrowDown') })
    await waitFor(() => expect(options().length).toBeGreaterThan(1))
  }
  async function closeChoices() {
    await act(async () => press(document.activeElement as HTMLElement, 'Escape'))
    await waitFor(() => expect(options()).toHaveLength(0))
  }
  async function confirmSelected(label: string) {
    await act(async () => confirm.click())
    await waitFor(() => expect(stage()?.querySelector('.session-learning__status')?.textContent).toContain(label))
    const { operation } = await f.client.call('agent.learning.inspect', { hostId: 'local', operationId: f.operation.operationId })
    expect(operation?.approved?.target).toMatchObject({ topicId: selected.topicId, zoneId: selected.zoneId })
    expect(operation?.learner?.context).toBe('confirmed')
    expect(f.started).toHaveLength(2)
  }
  expect(caption()).toContain(selected.directoryPath)
  const collaborators = join(selected.directoryPath, '.agents'), parked = join(selected.directoryPath, '.agents-parked')
  if (unavailable === 'partial topic list') {
    await rename(collaborators, parked)
    const partial = await f.client.call('topic.ls', {})
    expect(partial.unavailable.map(item => item.source)).toContain(selected.topicId)
    expect(partial.topics.find(topic => topic.topicId === selected.topicId)?.readError).toBeTruthy()
    expect(partial.topics.find(topic => topic.topicId === first.topicId)?.readError).toBeUndefined()
  } else if (unavailable === 'missing spatial snapshot') vi.mocked(api.spatial.read).mockResolvedValueOnce(null)
  else vi.mocked(api.spatial.read).mockRejectedValueOnce(new Error('The original spatial observation was interrupted'))
  await act(async () => refresh().click())
  await waitFor(() => expect(caption()).toContain('Current details unconfirmed'))
  expect(chosen.textContent).toContain(first.title)
  expect(chosen.dataset.value).toBe(exactValue)
  expect(caption()).toContain(selected.directoryPath)
  expect(confirm.disabled).toBe(false)
  expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content)
  await openChoices()
  const retained = options().find(row => row.dataset.value === exactValue)!
  expect(retained.getAttribute('aria-selected')).toBe('true')
  expect(retained.disabled).toBe(true)
  expect(options().some(row => row.textContent?.includes(first.directoryPath))).toBe(unavailable === 'partial topic list')
  await closeChoices()
  expect(f.started).toHaveLength(1)

  if (unavailable === 'failed spatial read') {
    await confirmSelected('Current details unconfirmed')
    return
  }

  if (unavailable === 'partial topic list') {
    await choose('Learning destination', first.directoryPath)
    await openChoices()
    expect(options().some(row => row.dataset.value === exactValue)).toBe(false)
    await closeChoices()
    await rename(parked, collaborators)
  } else if (unavailable === 'missing spatial snapshot') {
    const temporarilyRemoved = join(f.root, 'test-removed-topic')
    await rename(selected.directoryPath, temporarilyRemoved)
    const complete = await f.client.call('topic.ls', {})
    expect(complete.unavailable).toHaveLength(0)
    expect(complete.topics.some(topic => topic.topicId === selected.topicId)).toBe(false)
    const unrelated = join(first.directoryPath, '.agents'), unavailableUnrelated = join(first.directoryPath, '.agents-parked')
    await rename(unrelated, unavailableUnrelated)
    const scoped = await f.client.call('topic.ls', {})
    expect(scoped.unavailable.map(item => item.source)).toEqual([first.topicId])
    await act(async () => refresh().click())
    await waitFor(() => expect(chosen.textContent).toContain('Not in current options'))
    expect(confirm.disabled).toBe(true)
    expect(chosen.dataset.value).toBe(exactValue)
    await rename(unavailableUnrelated, unrelated)
    await rename(temporarilyRemoved, selected.directoryPath)
  }
  await f.topics.renameTitle(f.workspace, selected.topicId, 'Updated learning destination')
  await act(async () => (unavailable === 'partial topic list' ? button('Refresh destinations') : refresh()).click())
  if (unavailable === 'partial topic list') await choose('Learning destination', 'Updated learning destination')
  await waitFor(() => expect(chosen.textContent).toContain('Updated learning destination'))
  expect(chosen.dataset.value).toBe(exactValue)
  expect(caption()).not.toContain('Current details unconfirmed')
  await openChoices()
  const updated = options().filter(row => row.dataset.value === exactValue)
  expect(updated).toHaveLength(1)
  expect(updated[0]!.disabled).toBe(false)
  await closeChoices()
  await confirmSelected('Updated learning destination')
  if (unavailable === 'partial topic list') {
    await rename(collaborators, parked)
    await act(async () => refresh().click())
    await waitFor(() => expect(stage()?.querySelector('.session-learning__status')?.textContent).toContain('Current details unconfirmed'))
    expect(stage()?.querySelector('.session-learning__status')?.textContent).toContain('Updated learning destination')
    expect(stage()?.querySelector('.session-learning__status')?.textContent).toContain(selected.directoryPath)
    await rename(parked, collaborators)
    expect(f.started).toHaveLength(2)
  }
})

it('confirms an original Mote while independent Topic discovery is still waiting', async () => {
  const f = await learningScenario()
  const source = { hostId: 'local', agentSessionId: 'source' }
  const originalTopic = (await f.client.call('topic.inspect', { topicId: f.targets[1]!.topicId })).topic!
  const collaborators = join(originalTopic.directoryPath, '.agents'), parked = collaborators + '-parked'
  await rename(collaborators, parked)
  const originalRead = vi.mocked(api.topics.call).getMockImplementation()!
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const read = vi.mocked(api.topics.call).mockImplementationOnce(async (method, input) => {
    const snapshot = await originalRead(method, input)
    expect(snapshot).toMatchObject({ unavailable: [{ source: originalTopic.topicId }] })
    await held
    return snapshot
  })
  const inspect = () => f.client.call('agent.learning.inspect', { hostId: source.hostId, operationId: f.operation.operationId })
  try {
    await act(async () => root.render(<StrictMode><SessionLearningSurface active source={source} label="Original work" onClose={() => {}} /></StrictMode>))
    await waitFor(() => expect(read).toHaveBeenCalledExactlyOnceWith('topic.ls', {}))
    expect(button('Learning destination').textContent).toContain('Choose a Mote or Topic')
    await choose('Learning destination', 'Mote · local')
    await choose('Learning Executor', 'Original saved Executor')
    const confirm = button('Confirm & send for learning')
    expect(confirm.disabled).toBe(false)
    await act(async () => { confirm.click(); confirm.click() })
    await waitFor(() => expect(stage()?.textContent).toContain('Reviewed candidate confirmed'))
    const before = (await inspect()).operation!
    expect(before.approved?.target).toEqual(f.targets[0])
    expect(before.learner?.context).toBe('confirmed')
    expect(api.agentLearning.confirm).toHaveBeenCalledOnce()
    expect(stage()?.textContent).toContain('Reading Topics…')

    await rename(parked, collaborators)
    const refresh = [...stage()!.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Check original')!
    expect(refresh.disabled).toBe(false)
    await act(async () => refresh.click())
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(stage()?.textContent).not.toContain('Reading Topics…'))
    await act(async () => { release(); await read.mock.results[0]!.value })
    expect(stage()?.textContent).toContain('Same displayed destination')
    expect(stage()?.textContent).not.toContain('Original result needs attention')
    expect((await inspect()).operation).toEqual(before)
    expect(useAppStore.getState().agentLearningReviewDrafts[JSON.stringify(['local', 'source'])]?.target).toEqual(f.targets[0])
    expect(f.started).toHaveLength(2)
  } finally {
    await act(async () => release())
    await waitFor(() => expect(stage()?.textContent).not.toContain('Reading Topics…'))
  }
})

it('keeps IME Escape in the candidate and returns a Focus handoff to the exact Region menu', async () => {
  const f = await learningScenario()
  const session = composerSession('source')
  const origin = { workspaceId: 'workspace', tabGroupId: 'source-group', tabId: 'source-tab', regionId: 'source-region' }
  const tab = createWorkbenchTab(origin.tabId, { kind: 'agent', phase: 'attached', regionId: origin.regionId, workspaceId: origin.workspaceId, sessionId: session.id })
  useAppStore.setState({ config: { ...composerConfig, ...f.config, workspaces: [...composerConfig.workspaces, ...f.config.workspaces] },
    sessions: [session], tabs: { [tab.id]: tab }, layouts: { [origin.workspaceId]: createWorkspaceLayout(origin.tabGroupId, [tab.id]) },
    spaceZoneBindings: {}, scratchTopicSnapshots: {}, mainSurface: 'agents', activeWorkspaceId: origin.workspaceId, timelines: {},
    viewModes: { [session.id]: 'terminal' }, agentComposerDrafts: { [session.id]: 'Original unsent draft' },
    agentFocus: { execution: { sessionId: session.id, history: [] }, pmo: { sessionId: null } } })
  function Focus() {
    const select = useMemo(createFocusProjectionSelector, [])
    const { contexts } = useAppStore(select)
    return <>{contexts.map(context => <FocusContextRow key={context.id} context={context} selected onSelect={() => {}} />)}</>
  }
  await act(async () => root.render(<><Focus /><SessionPane sessionId={session.id} surfaceKind="agent" visible interactiveResize={false} linkOrigin={origin} />
    <input aria-label="Later work in another Region" /></>))
  const trigger = host.querySelector<HTMLButtonElement>(`.agent-region-header[data-owner-region-id="${origin.regionId}"] .agent-region-header__more`)!
  const openFocusExperience = async () => {
    const card = host.querySelector<HTMLButtonElement>(`.focus-context[data-session-id="${session.id}"]`)!
    expect(card).toBeTruthy()
    await act(async () => { card.focus(); press(card, 'F10', { shiftKey: true }) })
    const item = () => [...document.querySelectorAll<HTMLElement>('.focus-context-menu [role="menuitem"]')].find(row => row.textContent === 'Pass on experience')
    await waitFor(() => expect(item()).toBeTruthy())
    await act(async () => item()!.click())
    await waitFor(() => expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content))
    expect(useAppStore.getState().regionDerivedActionRequest).toBeNull()
  }
  await openFocusExperience()
  const editor = stage()!.querySelector('textarea')!
  await act(async () => editor.focus())
  for (const [flags, keyCode] of [[{ isComposing: true }, undefined], [{}, 229]] as const) {
    await act(async () => expect(press(editor, 'Escape', flags, keyCode)).toBe(true))
    expect(stage()).not.toBeNull()
    expect(document.activeElement).toBe(editor)
    expect(editor.value).toBe(f.operation.candidate!.content)
  }
  await act(async () => expect(press(editor, 'Escape')).toBe(false))
  expect(stage()).toBeNull()
  expect(document.activeElement).toBe(trigger)

  await act(async () => { trigger.focus(); press(trigger, 'ArrowDown') })
  const regionAction = () => [...document.querySelectorAll<HTMLElement>('.agent-region-menu [role="menuitem"]')].find(row => row.textContent === 'Pass on experience')
  await waitFor(() => expect(regionAction()).toBeTruthy())
  await act(async () => regionAction()!.click())
  await waitFor(() => expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content))
  const later = host.querySelector<HTMLInputElement>('input[aria-label="Later work in another Region"]')!
  await act(async () => later.focus())
  expect(document.activeElement).toBe(later)
  await act(async () => button('Close experience review').click())
  expect(stage()).toBeNull()
  expect(document.activeElement).toBe(later)
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Original unsent draft')
  expect(f.started).toHaveLength(1)
})

it('keeps a later adjacent focus when the original experience entry is still eligible', async () => {
  vi.spyOn(api.agentLearning, 'call').mockRejectedValue(new Error('Original learning observation unavailable'))
  function Workface() {
    const [open, setOpen] = useState(false)
    const original = useRef<HTMLButtonElement>(null)
    return <>
      <button ref={original} type="button" aria-label="Original experience entry" onClick={() => setOpen(true)}>Pass on experience</button>
      <div>{open ? <SessionLearningSurface source={{ hostId: 'local', agentSessionId: 'source' }} label="Original work" active
        returnTrigger={original.current} onClose={() => setOpen(false)} /> : null}</div>
      <input aria-label="Later document input" />
    </>
  }
  await act(async () => root.render(<Workface />))
  const original = button('Original experience entry')
  await act(async () => { original.focus(); original.click() })
  expect(document.activeElement).toBe(button('Close experience review'))
  const later = host.querySelector<HTMLInputElement>('input')!
  await act(async () => later.focus())
  expect(original.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull()
  const attemptedReturn = vi.spyOn(original, 'focus')
  await act(async () => button('Close experience review').click())
  expect(stage()).toBeNull()
  expect(attemptedReturn).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(later)
})

it.each([false, true])('does not regress a confirmed receipt when another mounted view receives a delayed same-revision read (previous confirmation lost: %s)', async lost => {
  const f = await learningScenario()
  const source = { hostId: 'local', agentSessionId: 'source' }
  const props = { source, label: 'Original work', onClose() {} }
  function Workfaces({ showSecond }: { showSecond: boolean }) {
    return <><div data-view="first"><SessionLearningSurface {...props} active={lost || !showSecond} /></div>
      {showSecond ? <div data-view="second"><SessionLearningSurface {...props} active /></div> : null}</>
  }
  const second = () => host.querySelector<HTMLElement>('[data-view="second"]')
  await act(async () => root.render(<Workfaces showSecond={false} />))
  await waitFor(() => expect(stage()?.querySelector('textarea')?.value).toBe(f.operation.candidate!.content))
  await choose('Learning destination', 'Mote · local')
  await choose('Learning Executor', 'Original saved Executor')
  let releaseConfirm!: () => void, releaseInspect!: () => void
  const confirmGate = new Promise<void>(resolve => { releaseConfirm = resolve })
  const inspectGate = new Promise<void>(resolve => { releaseInspect = resolve })
  const confirm = vi.mocked(api.agentLearning.confirm).mockImplementationOnce(async input => {
    if (lost) throw new Error('The first confirmation did not return.')
    await confirmGate
    return f.authority.confirm(input)
  })
  try {
    await act(async () => button('Confirm & send for learning').click())
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce())
    if (lost) await waitFor(() => expect(stage()?.textContent).toContain('The first confirmation did not return.'))
    let observed: Awaited<ReturnType<typeof f.client.call<'agent.learning.inspect'>>> | undefined
    let pending: Promise<unknown> | undefined
    vi.mocked(api.agentLearning.call).mockImplementation((method, input) => {
      const response = f.client.call(method, input)
      if (method !== 'agent.learning.inspect' || pending) return response
      const held = response.then(async result => {
        observed = result as typeof observed
        await inspectGate
        return result
      })
      pending = held
      return held
    })
    await act(async () => root.render(<Workfaces showSecond />))
    await waitFor(() => expect(observed?.operation).toMatchObject({ revision: f.operation.revision, approved: null }))
    if (lost) {
      await act(async () => button('Inspect original request').click())
      await waitFor(() => expect(stage()?.textContent).toContain('The original Host confirms this operation has no approval'))
      await act(async () => button('Confirm & send for learning').click())
    } else await act(async () => releaseConfirm())
    await waitFor(() => expect(second()?.textContent).toContain('Reviewed candidate confirmed'))
    const confirmation = await f.client.call('agent.learning.inspect', { hostId: source.hostId, operationId: f.operation.operationId })
    expect(confirmation.operation).toMatchObject({ revision: f.operation.revision, approved: { target: f.targets[0] } })
    await act(async () => { releaseInspect(); await pending })
    expect(second()?.textContent).toContain('Reviewed candidate confirmed')
    expect(second()?.textContent).not.toContain('The original Host confirms this operation has no approval')
  } finally {
    await act(async () => { releaseConfirm(); releaseInspect() })
  }
})

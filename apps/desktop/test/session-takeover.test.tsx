import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import type { AgentCatalogEntry } from '@agentmux/core'
import { act, useState } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { api } from '../src/renderer/src/lib/api'
import { promptCarrierUnknown } from './helpers/prompt-carrier-receipt'
import { useAppStore, executorDetectionKey, prepareRendererUpdate } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { inspectTakeoverOperation, takeOverSession, takeoverExecution, takeoverInput, takeoverRequestId, type TakeoverSource } from '../src/renderer/src/lib/session-takeover'
import { FocusContextRow } from '../src/renderer/src/components/FocusContextRow'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { SessionTakeoverSurface } from '../src/renderer/src/components/SessionTakeoverSurface'
import { AgentOperationFeedback } from '../src/renderer/src/components/AgentOperationFeedback'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { chooseField } from './helpers/selection-field'
import { createClientUiRoot } from './helpers/client-ui-render'
import { agentCreationFixture } from './helpers/agent-creation-fixture'
import type { AgentLaunchResult, AppConfig, ExecutorDetectionInput, SessionSnapshot, ProviderCatalogObservation } from '../src/shared/contracts'

const initial = useAppStore.getState()
let container: HTMLDivElement, root: Root, dispose: (() => void) | undefined
let config: AppConfig, original: Extract<SessionSnapshot, { kind: 'agent' }>, source: Extract<TakeoverSource, { kind?: 'region' }> & { origin: { workspaceId: string } }
let nameOwner: AgentMuxSpatialStateStore, ownerDirectory: string
const creations = new Map<string, Awaited<ReturnType<typeof api.sessions.creation>>>()
const diagnostic = 'Original diagnostic ' + 'all retained details; '.repeat(100)
vi.mock('electron', () => ({ app: {}, nativeImage: {} }))
// These cases exercise the containing SessionPane and original operation UI.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div /> }))
function emptyProviderCatalog(options: { observation: true }): Promise<ProviderCatalogObservation>
function emptyProviderCatalog(): Promise<AgentCatalogEntry[]>
async function emptyProviderCatalog(options?: { observation: true }): Promise<ProviderCatalogObservation | AgentCatalogEntry[]> {
  return options?.observation ? { catalog: [], catalogsByHost: {}, warnings: [] } : []
}
beforeEach(async () => {
  creations.clear()
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  localStorage.clear()
  config = { ...await api.config.get(), hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
    executors: { fixture: { label: 'Fixture', providerId: 'codex', command: 'fixture', args: [], env: {}, injectAgentMuxGuide: false } },
    workspaces: [{ id: 'repo', hostId: 'local', name: 'Repo', path: _hygiene_fixturePath("repo"), kind: 'folder' }] }
  const seed = (await api.sessions.snapshot()).sessions.find(item => item.kind === 'agent')
  if (!seed || seed.kind !== 'agent') throw new Error('A nonempty Agent fixture is required')
  original = { ...seed, id: 'original', executorId: 'fixture', hostId: 'local', workspacePath: _hygiene_fixturePath("repo"),
    label: 'Original Agent', control: { ...seed.control, hostId: 'local', agentSessionId: 'original' }, status: { ...seed.status, detail: diagnostic } }
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(emptyProviderCatalog)
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'snapshot').mockImplementation(async () => ({sessions:useAppStore.getState().sessions.length?useAppStore.getState().sessions:[original],timelines:{},recoveryCandidates:[]}))
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'creation').mockImplementation(async (_hostId, id) => {
    const created = creations.get(id)
    if (!created) throw new Error('The exact fixture creation is not observed')
    return structuredClone(created)
  })
  // Each scenario has a fresh external Core spatial store. The Desktop's real
  // persistence and spatial orchestrator consume it; prior preview cases cannot
  // reintroduce another case's durable creation intent.
  ownerDirectory = await mkdtemp(join(tmpdir(), 'amux-takeover-name-'))
  nameOwner = new AgentMuxSpatialStateStore(join(ownerDirectory, 'spatial.json'))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => nameOwner.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => nameOwner.commit(input))
  vi.spyOn(api.spatial, 'renameLabel').mockImplementation(input => nameOwner.mutateDisplayLabel(input, {
    actor: {kind:'device',id:'private-takeover-fixture',verified:true},source:'desktop-ui',entryPoint:'spatial:renameLabel',transport:'electron-ipc',location:{windowId:'private-window'}}))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(() => () => {})
  useAppStore.setState({ ...initial, config: null, restoredWorkbench: null, tabs: {}, layouts: {}, spatialRequests: {}, spaceZoneBindings: {} }, true)
  dispose = await useAppStore.getState().initialize()
  const tab = createWorkbenchTab('source-tab', { regionId: 'source-region', kind: 'agent', phase: 'attached', workspaceId: 'repo', sessionId: original.id })
  useAppStore.setState({ config, sessions: [original], tabs: { [tab.id]: tab }, layouts: { repo: createWorkspaceLayout('source-group', [tab.id]) },
    activeWorkspaceId: 'repo', mainSurface: 'workbench', viewModes: { original: 'terminal' },
    agentComposerDrafts: { original: 'Unsent draft stays with the original.' },
    executorDetections: { [executorDetectionKey('local', 'fixture')]: { state: 'error', detail: 'Discovery unavailable' } } })
  source = { agentSessionId: original.id, hostId: 'local', cwd: _hygiene_fixturePath("repo"), label: original.label, executorId: 'fixture', diagnostic,
    origin: { workspaceId: 'repo', tabGroupId: 'source-group', tabId: tab.id, regionId: 'source-region' } }
  await useAppStore.getState().retryWorkbenchSave()
  container = document.createElement('div'); document.body.append(container); root = createClientUiRoot(container)
})
afterEach(async () => {
  await act(async () => { root.unmount(); await prepareRendererUpdate() })
  dispose?.(); dispose = undefined; document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useAppStore.setState(initial, true)
  await rm(ownerDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
})
function launched(id: string, operationId: string, hostId = 'local', executorId = original.executorId): AgentLaunchResult {
  const session = { ...original, id, hostId, executorId, label: 'Successor', createdAt: Date.now(), control: { ...original.control, hostId, agentSessionId: id, run: { runId: `new:${id}` } } }
  const { continuity: _continuity, continuityOperations: _operations, ...identity } = agentCreationFixture(session)
  const created = { ...identity, hostId, creation: { createOperationId: operationId, initialPrompt: 'confirmed' as const } }
  creations.set(id, created)
  return { created,
    creation: { createOperationId: operationId, initialPrompt: 'confirmed' }, session,
    timeline: { agentSessionId: id, revision: 0, items: [] }, projectionFailures: [] }
}
function launchBoundary() {
  return vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launched(input.agentSessionId!, input.createOperationId!))
}
async function menuKey(item: HTMLElement, key: string) {
  await act(async () => item.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
}
async function mountPicker(onClose = vi.fn()) {
  function Host() {
    const [open, setOpen] = useState(true)
    return <>
      {source.hostId ? <AgentOperationFeedback subject={{ hostId: source.hostId, agentSessionId: source.agentSessionId, regionId: source.origin.regionId }} /> : null}
      {open ? <SessionTakeoverSurface source={source} active onClose={() => { setOpen(false); onClose() }} /> : null}
    </>
  }
  await act(async () => root.render(<Host />))
  return onClose
}

// Built-in Takeover creation is owned by takeover-flow and takeover-flow-main.
// This suite owns original menu/Stage cancellation, experience review and custom derived actions.

it('reuses the original presentation lookup across Regions and preserves conflicting source facts', () => {
  let unrelatedReads = 0
  const unrelated = { ...original, get id() { unrelatedReads++; return 'other-presentation' } }
  useAppStore.setState({ sessions: [original, unrelated] })
  expect(takeoverExecution(original.id, [])?.hostId).toBe(original.control.hostId)
  const afterFirstLookup = unrelatedReads
  for (let i = 0; i < 100; i++) expect(takeoverExecution(original.id, [])?.executorId).toBe(original.executorId)
  expect(unrelatedReads).toBe(afterFirstLookup)
  useAppStore.setState({ sessions: [original, { ...original }] })
  expect(takeoverExecution(original.id, [])).toBeNull()
})

it('the real Agent Region exposes Take over and opening/cancelling keeps its draft without launching', async () => {
  const launch = launchBoundary(), stop = vi.spyOn(api.sessions, 'stop')
  await act(async () => root.render(<SessionPane sessionId={original.id} surfaceKind="agent" visible interactiveResize={false} linkOrigin={source.origin} />))
  const trigger = document.querySelector<HTMLButtonElement>('.agent-region-header__more')!
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await act(async () => { await vi.waitFor(() => expect(document.querySelector('.agent-region-menu')).not.toBeNull()) })
  const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Take over')
  expect(entry, 'The actual Region production entry must be reachable').toBeDefined()
  await act(async () => entry!.click())
  expect(document.querySelector('.session-takeover')).not.toBeNull()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await act(async () => document.querySelector('.session-takeover')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(document.querySelector('.session-takeover')!.hasAttribute('inert')).toBe(true)
  await vi.waitFor(async () => { await act(async () => {}); expect(document.querySelector('.session-takeover')).toBeNull() })
  expect(launch).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Unsent draft stays with the original.')
})

it('the original Agent Region opens experience review without extracting, delivering or stopping work', async () => {
  const launch = launchBoundary(), stop = vi.spyOn(api.sessions, 'stop')
  const read = vi.spyOn(api.agentLearning, 'call').mockRejectedValue(new Error('Original learning owner is temporarily unavailable'))
  await act(async () => root.render(<SessionPane sessionId={original.id} surfaceKind="agent" visible interactiveResize={false} linkOrigin={source.origin} />))
  const trigger = document.querySelector<HTMLButtonElement>('.agent-region-header__more')!
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await act(async () => { await vi.waitFor(() => expect(document.querySelector('.agent-region-menu')).not.toBeNull()) })
  const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Pass on experience')
  expect(entry).toBeDefined(); await act(async () => entry!.click())
  expect(document.querySelector('[data-derived-page].session-learning .session-takeover__heading')).not.toBeNull()
  expect(read.mock.calls.map(([method]) => method)).toEqual(['agent.learning.ls'])
  expect(launch).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Unsent draft stays with the original.')
})

it('a Focus card hands Take over and Pass on experience to its exact Region, which opens them in place', async () => {
  const launch = launchBoundary(), stop = vi.spyOn(api.sessions, 'stop')
  vi.spyOn(api.agentLearning, 'call').mockRejectedValue(new Error('Original learning owner is temporarily unavailable'))
  await act(async () => root.render(<SessionPane sessionId={original.id} surfaceKind="agent" visible interactiveResize={false} linkOrigin={source.origin} />))
  const exact = { tabId: 'source-tab', regionId: 'source-region', sessionId: original.id, control: original.control }
  await act(async () => useAppStore.getState().requestRegionDerivedAction({ ...exact, actionId: 'take-over' }))
  expect(document.querySelector('[data-derived-page]:not(.session-learning) .session-takeover__heading')).not.toBeNull()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(useAppStore.getState().regionDerivedActionRequest).toBeNull()
  await act(async () => useAppStore.getState().requestRegionDerivedAction({ ...exact, actionId: 'pass-on-experience' }))
  expect(document.querySelectorAll('[data-derived-page]')).toHaveLength(1)
  expect(document.querySelector('[data-derived-page].session-learning .session-takeover__heading')).not.toBeNull()
  await act(async () => useAppStore.getState().requestRegionDerivedAction({ ...exact, actionId: 'take-over' }))
  expect(document.querySelectorAll('[data-derived-page]')).toHaveLength(1)
  expect(document.querySelector('[data-derived-page]:not(.session-learning)')?.hasAttribute('inert')).toBe(false)
  expect(launch).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Unsent draft stays with the original.')
})

it.each(['original', 'different Host', 'different canonical Session'] as const)('a Focus card hands the locally edited instruction to its exact Region even if Settings change before it opens (%s)', async change => {
  const launch = launchBoundary()
  const action = { id: 'focus-review', label: 'Review in this Region', base: 'new-agent' as const, instruction: 'Original settings instruction.', executorId: 'fixture' }
  const edited = '  Use this exact edit from the Focus card.\n\nKeep context.  '
  useAppStore.setState({ mainSurface: 'agents', config: { ...config, agentDerivedActions: { actions: [action] } } })
  const select = createFocusProjectionSelector()
  function Scene({ visible }: { visible: boolean }) {
    const context = useAppStore(select).contexts.find(item => item.id === original.id)!
    return <><FocusContextRow context={context} selected onSelect={() => {}} />
      <SessionPane sessionId={original.id} surfaceKind="agent" visible={visible} interactiveResize={false} linkOrigin={source.origin} /></>
  }
  await act(async () => root.render(<Scene visible={false} />))
  const card = container.querySelector<HTMLElement>('button.focus-context')!
  await act(async () => card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  const menu = document.querySelector<HTMLElement>('.focus-context-menu')!
  const item = menu.querySelector<HTMLElement>('[data-derived-action="focus-review"]')!
  await act(async () => item.focus())
  await menuKey(item, 'ArrowRight')
  await act(async () => [...menu.querySelectorAll('button')].find(button => button.textContent === 'Edit instruction')!.click())
  const editor = menu.querySelector<HTMLTextAreaElement>('[aria-label="Instruction for this run"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, edited)
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => [...menu.querySelectorAll('button')].find(button => button.textContent === 'Use edits')!.click())
  await menuKey(menu.querySelector<HTMLElement>('[aria-label="Full instruction"]')!, 'ArrowLeft')
  await act(async () => item.click())
  expect(useAppStore.getState().regionDerivedActionRequest).toMatchObject({
    tabId: 'source-tab', regionId: 'source-region', sessionId: original.id, control: original.control,
    actionId: action.id, derived: { ...action, instruction: edited }
  })
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, agentDerivedActions: { actions: [] } } })))
  if (change !== 'original') {
    const control = change === 'different Host' ? { ...original.control, hostId: 'another-host' }
      : { ...original.control, agentSessionId: 'another-canonical-session' }
    await act(async () => useAppStore.setState({ sessions: [{ ...original, control }] }))
  }
  await act(async () => root.render(<Scene visible />))
  const surface = document.querySelector<HTMLElement>('.session-takeover[data-derived-action="focus-review"]')!
  if (change !== 'original') {
    expect(surface).toBeNull()
    expect(useAppStore.getState().regionDerivedActionRequest).toBeNull()
    expect(launch).not.toHaveBeenCalled()
    return
  }
  expect(surface).not.toBeNull()
  expect(surface.querySelector('.session-takeover__instruction > p')?.textContent).toBe(edited)
  expect(surface.querySelector('[data-executor-id="fixture"] .agent-pick__default')).not.toBeNull()
  expect(useAppStore.getState().regionDerivedActionRequest).toBeNull()
  expect(launch).not.toHaveBeenCalled()
})

it('a custom new-agent action creates its own Agent from the same source with its own identity, instruction and name', async () => {
  const launch = launchBoundary(), stop = vi.spyOn(api.sessions, 'stop')
  const derived = { id: 'review', label: 'Review this work', instruction: 'Review the changes and list concrete bugs.' }
  expect(await takeoverRequestId(source)).toMatch(/^takeover:/)
  const derivedId = await takeoverRequestId({ ...source, derived })
  expect(derivedId).toMatch(/^derived:/); expect(derivedId).not.toBe(await takeoverRequestId(source))
  expect(await takeoverRequestId({ ...source, derived: { ...derived, instruction: 'Another instruction.' } })).not.toBe(derivedId)
  const report = await takeOverSession({ ...source, derived }, 'fixture', () => true)
  expect(report.outcome, JSON.stringify(report.issues)).toBe('opened'); expect(report.requestId).toBe(derivedId)
  const prompt = launch.mock.calls[0]![0].prompt!
  expect(prompt).toContain('<amux:ref kind="agent-context"')
  expect(prompt).toContain('Read Host: local\nOriginal Agent Session: original')
  expect(prompt.split('</amux:ref>').at(-1)?.trim()).toBe(derived.instruction)
  expect(prompt).not.toContain('Take over the unfinished work')
  await vi.waitFor(() => expect(useAppStore.getState().agentNames[report.agent!.agentSessionId]).toBe('Original Agent - Review this work'))
  expect(launch).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().sessions.find(session => session.id === original.id)).toEqual(original)
  expect(stop).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Unsent draft stays with the original.')

  // Older Region records lack a frozen control. Their admitted operation still identifies the receipt.
  useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id !== original.id) }))
  const inspected = await inspectTakeoverOperation({ ...source, derived }, derivedId)
  expect(inspected.requestId).toBe(derivedId)
  expect(inspected.agent?.agentSessionId).toBe(report.agent!.agentSessionId)
  expect(launch).toHaveBeenCalledTimes(1)
})

it('submits a local custom Derive to the confirmed Source owner with the original Session and Run', async () => {
  const launch = launchBoundary()
  vi.spyOn(api.spatial, 'owner').mockResolvedValue({ owner: {
    runtimeId: 'source-runtime', ownerInstanceId: 'source-instance', protocolVersion: 2, processId: 123,
    availability: 'connected', ctxmux: null
  } })
  const open = vi.spyOn(api.spatial, 'openAgent').mockImplementation(async input => ({
    operationId: input.operationId!, outcome: 'unknown', from: null, to: null, agent: null, resource: null,
    save: { layoutApplied: false, clientStateWritten: false, storageFlushRequested: false, diskDurability: 'unconfirmed', reason: null },
    issues: []
  }))
  const derived = { id: 'review', label: 'Review', instruction: 'Review the selected work.' }
  const report = await takeOverSession({ ...source, expectedControl: original.control, derived }, 'fixture', () => true)
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    operationId: report.requestId, focus: false, content: expect.objectContaining({
      kind: 'new-agent', derivedFrom: { agentSessionId: original.control.agentSessionId, expectedRun: original.control.run },
      prompt: expect.stringContaining(derived.instruction)
    })
  }), 'source-runtime')
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Unsent draft stays with the original.')
})

it('keeps separate Region creation receipts when its presentation is rebound, and reads the older operation directly', async () => {
  const launch = launchBoundary()
  const derived = { id: 'review', label: 'Review', instruction: 'Review the selected work.' }
  const first = { ...source, expectedControl: original.control, derived }
  const firstReport = await takeOverSession(first, 'fixture', () => true)
  expect(firstReport.outcome).toBe('opened')
  const replacement = { ...original, control: { ...original.control, agentSessionId: 'replacement-canonical' } }
  useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === original.id ? replacement : session) }))
  const second = { ...source, expectedControl: replacement.control, derived }
  const secondReport = await takeOverSession(second, 'fixture', () => true)
  expect(secondReport.outcome).toBe('opened')
  expect(secondReport.requestId).not.toBe(firstReport.requestId)
  expect(secondReport.agent!.agentSessionId).not.toBe(firstReport.agent!.agentSessionId)
  expect(launch.mock.calls[1]![0].prompt).toContain('Original Agent Session: replacement-canonical')
  const repeated = await takeOverSession(second, 'fixture', () => true)
  expect(repeated.requestId).toBe(secondReport.requestId)
  const inspected = await inspectTakeoverOperation(first, firstReport.requestId)
  expect(inspected.agent?.agentSessionId).toBe(firstReport.agent!.agentSessionId)
  expect(launch).toHaveBeenCalledTimes(2)
})

it.each(['unplaced', 'multiple'] as const)('a %s Focus custom action selects its exact resource and display group before creating once', async mode => {
  const launch = launchBoundary()
  const executeControl = vi.fn(useAppStore.getState().executeControl)
  const action = { id: 'review-placement', label: 'Review placement', base: 'new-agent' as const, instruction: 'Review this exact source.' }
  const another = { ...config.workspaces[0]!, id: 'other', path: _hygiene_fixturePath('other'), name: 'Other project' }
  const second = createWorkbenchTab('second-tab', { kind: 'agent', phase: 'attached', regionId: 'second-region', workspaceId: 'repo', sessionId: original.id })
  const sourceTabs = mode === 'multiple' ? { ...useAppStore.getState().tabs, [second.id]: second } : {}
  useAppStore.setState({
    config: { ...config, workspaces: [...config.workspaces, another], agentDerivedActions: { actions: [action] } },
    executeControl, tabs: sourceTabs, layouts: { repo: createWorkspaceLayout('source-group', Object.keys(sourceTabs)), other: createWorkspaceLayout('picked-group', []) },
    mainSurface: 'agents'
  })
  const select = createFocusProjectionSelector()
  function FocusCard() {
    const context = useAppStore(select).contexts.find(item => item.id === original.id)!
    return <section className="global-focus-surface"><FocusContextRow context={context} selected onSelect={() => {}} /><aside className="global-session-workspace" /></section>
  }
  await act(async () => root.render(<FocusCard />))
  const card = container.querySelector<HTMLElement>(`[data-session-id="${original.id}"]`)!
  await act(async () => card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  await act(async () => { await vi.waitFor(() => expect(document.querySelector('[role=menuitem][data-derived-action="review-placement"]')).toBeTruthy()) })
  await act(async () => document.querySelector<HTMLElement>('[role=menuitem][data-derived-action="review-placement"]')!.click())
  const stage = await vi.waitFor(() => {
    const node = document.querySelector<HTMLElement>('.focus-workspace-stage [data-derived-page]')
    expect(node).toBeTruthy()
    return node!
  })
  expect(stage.querySelector('.agent-pick')).toBeNull()
  async function openChoices(field: string) {
    const trigger = stage.querySelector<HTMLElement>(`[aria-label="${field}"]`)
    expect(trigger, field).toBeTruthy()
    await act(async () => trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
    return [...document.querySelectorAll<HTMLElement>('[role=option][data-value]')]
  }
  const displays = await openChoices('Takeover display location')
  const picked = displays.find(row => row.dataset.value === JSON.stringify(['other', 'picked-group']))
  expect(picked).toBeDefined()
  await act(async () => picked!.click())
  const resources = await openChoices('Takeover destination')
  // The other project supplies a display Group, never a second execution directory.
  expect(resources).toHaveLength(1)
  expect(JSON.parse(resources[0]!.dataset.value!)).toMatchObject({ displayWorkspaceId: 'other', groupId: 'picked-group' })
  expect(resources[0]!.textContent).toContain(original.workspacePath)
  await act(async () => resources[0]!.click())
  expect(launch).not.toHaveBeenCalled()
  await act(async () => stage.querySelector<HTMLButtonElement>('.agent-pick[data-executor-id=fixture]')!.click())
  await vi.waitFor(() => expect(executeControl).toHaveBeenCalledTimes(1))
  const result = await executeControl.mock.results[0]!.value
  expect(result).toMatchObject({ operation: 'agent.open', outcome: 'opened', to: { displayWorkspaceId: 'other', groupId: 'picked-group' } })
  expect(launch).toHaveBeenCalledTimes(1)
  const input = launch.mock.calls[0]![0]
  expect(input).toMatchObject({ hostId: 'local', workspacePath: original.workspacePath, executorId: 'fixture' })
  expect(input.prompt).toContain('Original Agent Session: original')
  expect(input.prompt).toContain(action.instruction)
  await vi.waitFor(() => expect(useAppStore.getState().agentNames[input.agentSessionId!]).toContain(action.label))
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Unsent draft stays with the original.')
  expect(useAppStore.getState().sessions.find(session => session.id === original.id)?.control.run).toEqual(original.control.run)
})

it.each([true, false])('the Region applies the scoped default with readiness %s', async ready => {
  const launch = launchBoundary()
  const control = vi.spyOn(useAppStore.getState(), 'executeControl')
  const action = { id: 'direct-review', label: 'Review this work', base: 'new-agent' as const, instruction: 'Review the original changes.',
    executorId: 'fixture', allowedExecutorIds: ['fixture'], skipDerivePage: true }
  const input: ExecutorDetectionInput = { executorId: 'fixture', providerId: 'codex', command: 'fixture', host: config.hosts[0]! }
  await act(async () => useAppStore.setState(state => ({
    config: { ...state.config!, executors: { ...state.config!.executors, other: { ...state.config!.executors.fixture!, label: 'Other' } },
      agentDerivedActions: { actions: [action] } },
    executorDetections: { [executorDetectionKey('local', 'fixture')]: ready ? { state: 'ready', input } : { state: 'error', input, detail: 'Unconfirmed' } }
  })))
  await act(async () => root.render(<SessionPane sessionId={original.id} surfaceKind="agent" visible interactiveResize={false} linkOrigin={source.origin} />))
  const trigger = document.querySelector<HTMLButtonElement>('.agent-region-header__more')!
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  const actionRow = await vi.waitFor(() => {
    const row = document.querySelector<HTMLElement>('[data-derived-action="direct-review"]')
    expect(row).not.toBeNull()
    return row!
  })
  expect(launch).not.toHaveBeenCalled()
  await act(async () => actionRow.click())
  const review = document.querySelector('.session-takeover[data-derived-action="direct-review"]')
  if (ready) {
    expect(review).toBeNull()
  } else {
    expect(launch).not.toHaveBeenCalled()
    const choices = [...review!.querySelectorAll<HTMLButtonElement>('.agent-pick')]
    expect(choices.map(item => item.dataset.executorId)).toEqual(['fixture'])
    await act(async () => useAppStore.setState({ executorDetections: { [executorDetectionKey('local', 'fixture')]: { state: 'ready', input } } }))
    expect(launch).not.toHaveBeenCalled()
    await act(async () => choices[0]!.click())
  }
  await act(async () => {
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 5000 })
    const submitted = launch.mock.calls[0]![0]
    const index = control.mock.calls.findIndex(([request]) => request.operation === 'agent.open')
    const admitted = control.mock.calls[index]?.[0]
    expect(admitted).toMatchObject({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture' } })
    const receipt = await control.mock.results[index]!.value
    expect(receipt).toMatchObject({ requestId: (admitted as { requestId: string }).requestId, agent: { agentSessionId: submitted.agentSessionId } })
  })
  expect(launch.mock.calls[0]![0]).toMatchObject({ executorId: 'fixture', hostId: 'local', workspacePath: original.workspacePath })
  expect(launch.mock.calls[0]![0].prompt).toContain(action.instruction)
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Unsent draft stays with the original.')
})

it('the Region opens a custom action from its menu in place and preselects its default Agent', async () => {
  const launch = launchBoundary()
  const action = { id: 'review', label: 'Review this work', base: 'new-agent' as const, instruction: 'Review the changes.', executorId: 'fixture' }
  const edited = '  Review my changed instruction.\n\nLeave the draft in this workface.  '
  // Two Agents on the same Host; the action's default must lead, not the configuration order.
  useAppStore.setState(state => ({ sessions: [{ ...original, capabilities: { ...original.capabilities, providerFork: { current: true } } }],
    config: { ...state.config!, executors: { first: { ...state.config!.executors.fixture!, label: 'First' }, ...state.config!.executors },
    agentDerivedActions: { actions: [action] } } }))
  await act(async () => root.render(<SessionPane sessionId={original.id} surfaceKind="agent" visible interactiveResize={false} linkOrigin={source.origin} />))
  const trigger = document.querySelector<HTMLButtonElement>('.agent-region-header__more')!
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await act(async () => { await vi.waitFor(() => expect(document.querySelector('.agent-region-menu [data-derived-action="review"]')).not.toBeNull()) })
  const item = document.querySelector<HTMLElement>('.agent-region-menu [data-derived-action="review"]')!
  await act(async () => item.focus())
  await menuKey(item, 'ArrowRight')
  const menu = item.closest('.agent-region-menu')!
  const reading = menu.querySelector<HTMLElement>('[aria-label="Full instruction"]')!
  expect(reading.textContent).toBe(action.instruction)
  expect(document.activeElement).toBe(reading)
  await menuKey(reading, 'Tab')
  const edit = [...menu.querySelectorAll('button')].find(button => button.textContent === 'Edit instruction')!
  expect(document.activeElement).toBe(edit)
  await act(async () => edit.click())
  const editor = menu.querySelector<HTMLTextAreaElement>('[aria-label="Instruction for this run"]')!
  expect(document.activeElement).toBe(editor)
  expect(editor.value).toBe(action.instruction)
  const changedNew = { ...action, label: 'Use another executor', instruction: 'A different saved instruction.', executorId: 'first' }
  await act(async () => useAppStore.setState(state => ({
    config: { ...state.config!, agentDerivedActions: { actions: [changedNew] } }
  })))
  expect(editor.value).toBe(action.instruction)
  const changedFork = { id: action.id, label: 'Try a fork instead', base: 'fork' as const, instruction: 'The newly saved fork instruction.' }
  await act(async () => useAppStore.setState(state => ({
    config: { ...state.config!, agentDerivedActions: { actions: [changedFork] } }
  })))
  expect(document.activeElement).toBe(editor)
  expect(editor.value).toBe(action.instruction)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, edited)
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => [...menu.querySelectorAll('button')].find(button => button.textContent === 'Use edits')!.click())
  expect(menu.querySelector('[aria-label="Full instruction"]')?.textContent).toBe(edited)
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().config?.agentDerivedActions?.actions).toEqual([changedFork])
  await menuKey(menu.querySelector<HTMLElement>('[aria-label="Full instruction"]')!, 'ArrowLeft')
  await act(async () => menu.querySelector<HTMLElement>('[data-derived-action="review"]')!.click())
  const surface = document.querySelector<HTMLElement>('.session-takeover[data-derived-action="review"]')!
  expect(surface).not.toBeNull(); expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(surface.querySelector('h2')!.textContent).toBe('Review this work')
  expect(surface.querySelector('.session-takeover__instruction > p')!.textContent).toBe(edited)
  expect(surface.querySelector('.agent-pick[data-executor-id="fixture"] .agent-pick__default')?.getAttribute('aria-label')).toBe('Default Executor for this action')
  expect([...surface.querySelectorAll<HTMLButtonElement>('.agent-pick')].map(pick => pick.dataset.executorId)).toEqual(['fixture', 'first'])
  expect(launch).not.toHaveBeenCalled()
  await act(async () => surface.querySelector<HTMLButtonElement>('.agent-pick[data-executor-id="fixture"]')!.click())
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 5000 })
  expect(launch.mock.calls[0]![0].prompt).toContain(edited)
  expect(launch.mock.calls[0]![0].prompt).toContain('Original Agent Session: original')
  expect(Object.values(useAppStore.getState().agentOperations)).toContainEqual(expect.objectContaining({
    kind: 'takeover', takeoverSource: expect.objectContaining({ expectedControl: original.control })
  }))
  const createdId = launch.mock.calls[0]![0].agentSessionId!
  await vi.waitFor(() => expect(useAppStore.getState().agentNames[createdId]).toContain(action.label))
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Unsent draft stays with the original.')
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  const forkItem = await vi.waitFor(() => {
    const current = document.querySelector<HTMLElement>('.agent-region-menu [data-derived-action="review"]')
    expect(current?.textContent).toBe('Try a fork instead…')
    return current!
  })
  await act(async () => forkItem.focus())
  await menuKey(forkItem, 'ArrowRight')
  expect(document.querySelector('.agent-region-menu [aria-label="Full instruction"]')?.textContent).toBe(changedFork.instruction)
})

it.each(['Run', 'canonical Session'] as const)('More keeps the source from preview when the Region changes its %s', async changed => {
  let submittedControl: typeof original.control | undefined
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
    const intent = Object.values(useAppStore.getState().agentOperations).find(item => item.operationId === input.createOperationId)
    if (intent?.kind === 'takeover' && intent.takeoverSource.kind === undefined) submittedControl = intent.takeoverSource.expectedControl
    return launched(input.agentSessionId!, input.createOperationId!)
  })
  const action = { id: 'review', label: 'Review this work', base: 'new-agent' as const, instruction: 'Review this source.' }
  useAppStore.setState({ config: { ...config, agentDerivedActions: { actions: [action] } } })
  await act(async () => root.render(<SessionPane sessionId={original.id} surfaceKind="agent" visible interactiveResize={false} linkOrigin={source.origin} />))
  const trigger = document.querySelector<HTMLButtonElement>('.agent-region-header__more')!
  async function openMore() {
    await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
    return await vi.waitFor(() => {
      const item = document.querySelector<HTMLElement>('.agent-region-menu [data-derived-action="review"]')
      expect(item).not.toBeNull()
      return item!
    })
  }
  const reviewed = await openMore()
  await act(async () => reviewed.focus())
  await menuKey(reviewed, 'ArrowRight')
  expect(document.querySelector('.agent-region-menu [aria-label="Full instruction"]')?.textContent).toBe(action.instruction)
  const menu = document.querySelector<HTMLElement>('.agent-region-menu')!
  const button = (label: string) => [...menu.querySelectorAll('button')].find(item => item.textContent === label)
  const draft = 'Keep my original edit for copying.'
  if (changed === 'Run') {
    await act(async () => button('Edit instruction')!.click())
    const field = menu.querySelector<HTMLTextAreaElement>('[aria-label="Instruction for this run"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, draft)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const control = changed === 'Run' ? { ...original.control, run: { runId: 'reviewed-run-replaced' } }
    : { ...original.control, agentSessionId: 'reviewed-session-replaced' }
  await act(async () => useAppStore.setState({ sessions: [{ ...original, control }] }))
  if (changed === 'Run') {
    const originalField = menu.querySelector<HTMLTextAreaElement>('[aria-label="Instruction for this run"]')!
    expect(originalField.readOnly).toBe(true)
    expect(originalField.value).toBe(draft)
    expect(button('Use edits')?.disabled).toBe(true)
    await act(async () => button('Cancel')!.click())
  }
  expect(menu.querySelector('[aria-label="Full instruction"]')?.textContent).toBe(action.instruction)
  expect(button('Edit instruction')).toBeUndefined()
  expect(menu.querySelector('[role="status"]')?.textContent).toContain('original Agent or Run changed')
  expect(menu.querySelector('[data-derived-action="review"]')).toBeNull()
  expect(menu.querySelector('[aria-label="Session lifecycle"]')).not.toBeNull()
  expect(launch).not.toHaveBeenCalled()
  await menuKey(menu.querySelector<HTMLElement>('[aria-label="Full instruction"]')!, 'Escape')
  expect(document.querySelector('.agent-region-menu')).toBe(menu)
  await menuKey(menu, 'Escape')
  await vi.waitFor(() => expect(document.querySelector('.agent-region-menu')).toBeNull())
  const current = await openMore()
  await act(async () => current.click())
  const picker = document.querySelector<HTMLButtonElement>('.session-takeover .agent-pick[data-executor-id="fixture"]')!
  await act(async () => picker.click())
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 5000 })
  expect(launch.mock.calls[0]![0].prompt).toContain('Original Agent Session: ' + control.agentSessionId)
  await vi.waitFor(() => expect(useAppStore.getState().agentNames[launch.mock.calls[0]![0].agentSessionId!]).toContain(action.label))
  expect(submittedControl).toEqual(control)
})

it.each(['Run', 'canonical Session'] as const)('the Region derived creation rejects an original %s change during asynchronous confirmation', async changed => {
  const launch = launchBoundary()
  const executeControl = vi.spyOn(useAppStore.getState(), 'executeControl')
  const digest = webcrypto.subtle.digest.bind(webcrypto.subtle)
  let enter!: () => void
  let release!: () => void
  const entered = new Promise<void>(done => { enter = done })
  const waiting = new Promise<void>(done => { release = done })
  vi.spyOn(webcrypto.subtle, 'digest').mockImplementationOnce(async (...args) => {
    enter()
    await waiting
    return await digest(...args)
  })
  const frozen: TakeoverSource = { kind: 'region', agentSessionId: original.id, expectedControl: original.control,
    hostId: source.hostId, cwd: source.cwd, label: source.label, executorId: source.executorId, diagnostic: source.diagnostic, origin: source.origin,
    derived: { id: 'review', label: 'Review this work', instruction: 'Review the original work.' } }
  const pending = takeOverSession(frozen, 'fixture', () => true)
  await entered
  const control = changed === 'Run' ? { ...original.control, run: { runId: 'replaced-run' } }
    : { ...original.control, agentSessionId: 'replaced-canonical-session' }
  useAppStore.setState({ sessions: [{ ...original, control }] })
  release()
  await expect(pending).rejects.toThrow('The original execution identity changed.')
  expect(executeControl).not.toHaveBeenCalled()
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions[0]?.control).toEqual(control)
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Unsent draft stays with the original.')
})

it('retries the original SSH inventory and launches a custom action using its remote-only Executor', async () => {
  const host = { id: 'ssh-owner', kind: 'ssh' as const, label: 'Original SSH Host', hostname: 'fixture.invalid' }
  const remoteExecutor = { executorId: 'remote-only', providerId: 'codex', label: 'Remote review Executor',
    command: 'fixture', configRevision: 'fixture-revision', source: 'configured' as const, launchOptions: [], availability: 'available' as const }
  const discover = vi.spyOn(api.executors, 'discover').mockRejectedValueOnce(new Error('SSH inventory read failed'))
    .mockResolvedValue({ routeHostId: host.id, runtimeId: 'original-ssh-runtime', executors: [remoteExecutor] })
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launched(input.agentSessionId!, input.createOperationId!, input.hostId, input.executorId))
  const derived = { id: 'remote-review', label: 'Review at the original Host', base: 'new-agent' as const, instruction: 'Review these changes.' }
  original = { ...original, hostId: host.id, control: { ...original.control, hostId: host.id } }
  config = { ...config, hosts: [...config.hosts, host], workspaces: [{ ...config.workspaces[0]!, hostId: host.id }],
    agentDerivedActions: { actions: [derived] } }
  useAppStore.setState({ config, sessions: [original], hostExecutorInventories: {} })
  const execute = vi.spyOn(useAppStore.getState(), 'executeControl')
  await act(async () => root.render(<SessionPane sessionId={original.id} surfaceKind="agent" visible interactiveResize={false} linkOrigin={source.origin} />))
  const trigger = document.querySelector<HTMLButtonElement>('.agent-region-header__more')!
  await act(async () => { trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
  await act(async () => { await vi.waitFor(() => expect(document.querySelector('.agent-region-menu [data-derived-action="remote-review"]')).not.toBeNull()) })
  await act(async () => document.querySelector<HTMLElement>('.agent-region-menu [data-derived-action="remote-review"]')!.click())
  const surface = document.querySelector<HTMLElement>('.session-takeover[data-derived-action="remote-review"]')!
  await vi.waitFor(() => expect(surface.textContent).toContain('SSH inventory read failed'))
  expect(surface.textContent).not.toContain('No Executor is configured')
  expect(launch).not.toHaveBeenCalled()
  const retry = [...surface.querySelectorAll('button')].find(button => button.textContent === 'Check this Host again')
  expect(retry).toBeDefined()
  await act(async () => retry!.click())
  const pick = surface.querySelector<HTMLButtonElement>('[data-executor-id="remote-only"]')
  expect(pick, 'The retry exposes the configuration confirmed by the original Host').not.toBeNull()
  await act(async () => pick!.click())
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 5000 })
  expect(discover.mock.calls.map(([hostId]) => hostId)).toEqual([host.id, host.id])
  expect(launch.mock.calls[0]![0]).toMatchObject({ hostId: host.id, workspacePath: original.workspacePath, executorId: remoteExecutor.executorId, inputRuntimeId: 'original-ssh-runtime' })
  expect(launch.mock.calls[0]![0].prompt).toContain('Read Host: local\nOriginal Agent Session: original')
  expect(launch.mock.calls[0]![0].prompt).toContain(derived.instruction)
  const operationId = launch.mock.calls[0]![0].createOperationId
  const request = execute.mock.calls.findIndex(([input]) => input.operation === 'agent.open' && input.requestId === operationId)
  expect(request).toBeGreaterThanOrEqual(0)
  await act(async () => {
    const result = await execute.mock.results[request]!.value
    expect(result).toMatchObject({ outcome: 'opened', agent: { hostId: host.id, executorId: remoteExecutor.executorId, initialPrompt: 'confirmed' } })
    await vi.waitFor(() => expect(useAppStore.getState().agentNames[launch.mock.calls[0]![0].agentSessionId!]).toBe('Original Agent - ' + derived.label))
  })
  expect(useAppStore.getState().sessions).toContain(original)
  expect(useAppStore.getState().agentComposerDrafts.original).toBe('Unsent draft stays with the original.')
})

it('a request that arrives while the Region is still hidden opens once it is shown', async () => {
  const render = (visible: boolean) => root.render(<SessionPane sessionId={original.id} surfaceKind="agent" visible={visible} interactiveResize={false} linkOrigin={source.origin} />)
  await act(async () => render(false))
  await act(async () => useAppStore.getState().requestRegionDerivedAction({ tabId: 'source-tab', regionId: 'source-region', sessionId: original.id, control: original.control, actionId: 'take-over' }))
  expect(useAppStore.getState().regionDerivedActionRequest).not.toBeNull()
  await act(async () => render(true))
  expect(document.querySelector('.session-takeover:not([hidden])')).not.toBeNull()
  expect(useAppStore.getState().regionDerivedActionRequest).toBeNull()
})

it('a derived action request for another Region is left alone, and a changed Run opens nothing', async () => {
  const report = vi.spyOn(useAppStore.getState(), 'reportError')
  await act(async () => root.render(<SessionPane sessionId={original.id} surfaceKind="agent" visible interactiveResize={false} linkOrigin={source.origin} />))
  await act(async () => useAppStore.getState().requestRegionDerivedAction({ tabId: 'source-tab', regionId: 'another-region', sessionId: original.id, control: original.control, actionId: 'take-over' }))
  expect(document.querySelector('.session-takeover')).toBeNull()
  expect(useAppStore.getState().regionDerivedActionRequest?.regionId).toBe('another-region')
  await act(async () => useAppStore.getState().requestRegionDerivedAction({ tabId: 'source-tab', regionId: 'source-region', sessionId: original.id, control: { ...original.control, run: { runId: 'replaced-run' } }, actionId: 'take-over' }))
  expect(document.querySelector('.session-takeover')).toBeNull()
  expect(useAppStore.getState().regionDerivedActionRequest).toBeNull()
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Agent or Run in this Region changed') }), expect.anything())
})

it('the shared Launcher picker retains unknown choices and has no warm-terminal side effect in takeover', async () => {
  const prewarm = vi.spyOn(useAppStore.getState(), 'prewarmTerminal'), launch = launchBoundary()
  const tab = createWorkbenchTab('launcher-tab', { regionId: 'launcher-region', kind: 'launcher', workspaceId: 'repo' })
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [tab.id]: tab } }))
  await act(async () => root.render(<NewTabSurface tabGroupId="source-group" tabId={tab.id} regionId="launcher-region" visible={false} />))
  expect(document.querySelector('.agent-catalog .agent-pick[data-executor-id="fixture"]')).not.toBeNull()
  await mountPicker()
  expect(document.querySelector('.agent-catalog .agent-pick[data-executor-id="fixture"]')).not.toBeNull()
  expect(document.querySelector('.agent-pick')!.hasAttribute('disabled')).toBe(false)
  expect(document.querySelectorAll('select')).toHaveLength(0)
  expect(document.querySelector('.session-takeover')!.textContent).not.toMatch(/history source/i)
  expect(prewarm).not.toHaveBeenCalled(); expect(launch).not.toHaveBeenCalled()
})

it('custom derived instructions and original diagnostic remain complete at the prompt boundary', () => {
  const instruction = 'Review each independent finding and preserve its source. '.repeat(50) + 'End of authored instruction.'
  const input = takeoverInput({ ...source, derived: { id: 'full-review', label: 'Review all findings', instruction } })
  expect(input.prompt.endsWith('\n\n' + instruction)).toBe(true)
  expect(input.prompt).toContain('read-via="agent context --help"')
  expect(input.prompt).toContain('Original Agent Session: original')
})

async function mountTakeoverExitFocus() {
  const triggerPanel = document.createElement('div'), trigger = document.createElement('button'), later = document.createElement('input')
  trigger.textContent = 'Invoking Agent More'; later.setAttribute('aria-label', 'Neighbor draft')
  triggerPanel.append(trigger); document.body.append(triggerPanel, later)
  const onClose = vi.fn()
  await act(async () => root.render(<SessionTakeoverSurface source={source} active onClose={onClose} returnTrigger={trigger} />))
  return { triggerPanel, trigger, later, onClose }
}
async function cancelTakeoverExitFocus() {
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Cancel takeover"]')!.click())
}
it('later deliberate focus survives takeover cancellation exit', async () => {
  const { later, onClose } = await mountTakeoverExitFocus()
  await cancelTakeoverExitFocus()
  await act(async () => later.focus())
  expect(document.activeElement).toBe(later)
  await act(async () => new Promise(resolve => setTimeout(resolve, 200)))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(document.activeElement, 'Later explicit neighbor input must retain focus after exit').toBe(later)
})

it('normal cancellation still returns to the invoking More', async () => {
  const { trigger, onClose } = await mountTakeoverExitFocus()
  await cancelTakeoverExitFocus()
  await act(async () => new Promise(resolve => setTimeout(resolve, 200)))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(trigger)
})

it.each(['hidden', 'inert', 'aria-hidden'] as const)('cancellation rejects a now %s invoking trigger in both return paths', async attribute => {
  const { triggerPanel, trigger, onClose } = await mountTakeoverExitFocus()
  triggerPanel.setAttribute(attribute, attribute === 'aria-hidden' ? 'true' : '')
  const attemptedFocus = vi.spyOn(trigger, 'focus')
  await cancelTakeoverExitFocus()
  const cleanupAttempts = attemptedFocus.mock.calls.length
  await act(async () => new Promise(resolve => setTimeout(resolve, 200)))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect({ cleanupAttempts, allAttempts: attemptedFocus.mock.calls.length }, 'Neither cleanup nor exit timer may focus a hidden/inert origin').toEqual({ cleanupAttempts: 0, allAttempts: 0 })
})

it.each(['disabled', 'aria-disabled'] as const)('cancellation rejects a now %s invoking button in both return paths', async attribute => {
  const { trigger, onClose } = await mountTakeoverExitFocus()
  trigger.setAttribute(attribute, attribute === 'aria-disabled' ? 'true' : '')
  const attemptedFocus = vi.spyOn(trigger, 'focus')
  await cancelTakeoverExitFocus()
  const cleanupAttempts = attemptedFocus.mock.calls.length
  await act(async () => new Promise(resolve => setTimeout(resolve, 200)))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect({ cleanupAttempts, allAttempts: attemptedFocus.mock.calls.length }).toEqual({ cleanupAttempts: 0, allAttempts: 0 })
})

async function chooseExistingAgent(hostId = 'local') {
  const recipient = { ...original, id: 'review', hostId, label: 'Review Agent', processState: 'running' as const,
    control: { ...original.control, hostId, agentSessionId: 'review', run: { runId: 'review-run' } } }
  useAppStore.setState(state => ({ sessions: [original, recipient],
    agentComposerDrafts: { ...state.agentComposerDrafts, review: 'Retain recipient draft' } }))
  await mountPicker()
  await act(async () => document.querySelector<HTMLButtonElement>('[data-derive-target="existing-agent"]')!.click())
  expect(document.querySelector('.agent-pick')).toBeNull()
  await chooseField(document.querySelector<HTMLButtonElement>('.existing-agent-field .selection-field')!, JSON.stringify([hostId, recipient.id]))
  return recipient
}
const actionNamed = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('.derive-recipient__actions button')]
  .find(button => button.textContent === name)!

it.each(['lost reply', 'missing input proof'])('hands over to a selected existing Run, checks %s without sending, and continues the exact operation', async problem => {
  const launch = launchBoundary(), open = vi.spyOn(api.spatial, 'openAgent'), stop = vi.spyOn(api.sessions, 'stop')
  const deliver = vi.spyOn(api.sessions, 'takeoverDeliver').mockImplementationOnce(async input => {
    if (problem === 'lost reply') throw new Error('Lost reply')
    return { ...input, handoff: 'confirmed', issues: [], inputKey: {
      kind: 'prompt', agentSessionId: input.recipient.agentSessionId, expectedRun: input.recipient.expectedRun, submissionId: input.operationId } }
  })
    .mockImplementation(async input => ({ ...input, handoff: 'confirmed', inputStatus: 'admitted', issues: [], inputKey: {
      kind: 'prompt', agentSessionId: input.recipient.agentSessionId, expectedRun: input.recipient.expectedRun, submissionId: input.operationId } }))
  const inspect = vi.spyOn(api.sessions, 'takeoverDeliverInspect').mockImplementation(async input => ({ ...input, handoff: 'not-found', issues: [] }))
  const target = await chooseExistingAgent()
  expect(deliver).not.toHaveBeenCalled()
  await act(async () => {
    const send = actionNamed('Hand over')
    send.click()
    send.click()
  })
  await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1))
  const request = deliver.mock.calls[0]![0]
  expect(request).toMatchObject({ source: { agentSessionId: original.id, expectedRun: original.control.run },
    recipient: { hostId: 'local', agentSessionId: target.id, expectedRun: target.control.run } })
  expect(request.source.closeOperationId).toBeUndefined()
  expect(request.source.automationOperationId).toBeUndefined()
  const feedback = document.querySelector('.derive-recipient')?.textContent
  expect(feedback).not.toContain('Handoff confirmed')
  if (problem === 'lost reply') expect(feedback).toContain('Lost reply')
  await act(async () => actionNamed('Check handoff').click())
  expect(inspect).toHaveBeenCalledWith(request)
  expect(deliver).toHaveBeenCalledTimes(1)
  await act(async () => actionNamed('Continue handoff').click())
  await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(2))
  expect(deliver.mock.calls[1]![0]).toEqual(request)
  await vi.waitFor(() => expect(document.querySelector('.derive-recipient')?.textContent).toContain('Handoff accepted.'))
  expect(useAppStore.getState().agentComposerDrafts).toMatchObject({ original: 'Unsent draft stays with the original.', review: 'Retain recipient draft' })
  expect(launch).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
})

it('distinguishes native queue admission from adoption and rechecks the same completed handoff without a send', async () => {
  const accepted = (input: Parameters<typeof api.sessions.takeoverDeliver>[0]) => ({ ...input,
    handoff: 'confirmed' as const, inputStatus: 'admitted' as const, issues: [], inputKey: {
      kind: 'prompt' as const, agentSessionId: input.recipient.agentSessionId,
      expectedRun: input.recipient.expectedRun, submissionId: input.operationId } })
  const deliver = vi.spyOn(api.sessions, 'takeoverDeliver').mockImplementation(async input => accepted(input))
  const inspect = vi.spyOn(api.sessions, 'takeoverDeliverInspect').mockImplementation(async input => accepted(input))
  const plan = { kind: 'native-rpc', sourceId: 'original', actorId: 'recipient', protocolId: 'native', threadId: 'thread', operation: 'queue-idle' } as const
  const status = vi.spyOn(api.sessions, 'inspectInput').mockImplementation(async (_, key, check) => {
    if (key.kind !== 'prompt') throw new Error('Unexpected message')
    const { agentSessionId, expectedRun: run, submissionId } = key
    return { ...promptCarrierUnknown(agentSessionId, run.runId, submissionId), status: 'admitted',
      admission: { agentSessionId, run, admission: { submissionId, operationId: submissionId, inputKey: key, acknowledged: true,
        transport: 'native', native: { plan, outcome: 'admitted', queuedSubmissionId: 'original-item' } } },
      ...(check ? { nativeAdoption: { state: 'observed' as const, recordId: 'original-record' } } : {}) }
  })
  await chooseExistingAgent()
  const text = () => document.querySelector('.derive-recipient')?.textContent
  await act(async () => actionNamed('Hand over').click())
  await vi.waitFor(() => expect(text()).toContain('Queued until the Agent is idle'))
  const request = deliver.mock.calls[0]![0]
  expect(actionNamed('Continue handoff')).toBeUndefined()
  expect(text()).not.toContain('Handoff confirmed')
  await act(async () => actionNamed('Check handoff').click())
  await vi.waitFor(() => expect(text()).toContain('reached the receiving conversation'))
  expect(inspect).toHaveBeenCalledWith(request)
  expect(status).toHaveBeenLastCalledWith({ kind: 'agent', hostId: 'local', agentSessionId: 'review', run: request.recipient.expectedRun },
    accepted(request).inputKey, true)
  expect(deliver).toHaveBeenCalledOnce()
  expect(actionNamed('Continue handoff')).toBeUndefined()
})

it('freezes the exact existing recipient and both selected source operations without performing a local Stop', async () => {
  const deliver = vi.spyOn(api.sessions, 'takeoverDeliver').mockImplementation(async input => ({ ...input, handoff: 'unconfirmed', issues: [],
    inputKey: { kind: 'prompt', agentSessionId: input.recipient.agentSessionId, expectedRun: input.recipient.expectedRun, submissionId: input.operationId } }))
  const stop = vi.spyOn(api.sessions, 'stop')
  const target = await chooseExistingAgent()
  for (const input of document.querySelectorAll<HTMLInputElement>('.session-takeover__handoff-options input')) await act(async () => input.click())
  await act(async () => actionNamed('Hand over').click())
  await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1))
  const request = deliver.mock.calls[0]![0]
  expect(request.recipient.expectedRun).toEqual(target.control.run)
  expect(request.source).toMatchObject({ expectedRun: original.control.run, closeOperationId: expect.any(String), automationOperationId: expect.any(String) })
  expect(new Set([request.source.closeOperationId, request.source.automationOperationId, request.operationId]).size).toBe(3)
  expect(stop).not.toHaveBeenCalled()
  expect(actionNamed('Continue handoff')).toBeTruthy()
})

it('sends a custom Derive to an existing conversation without a selection reference, creation or takeover', async () => {
  source = { ...source, derived: { id: 'review', label: 'Review', instruction: 'Review this exact change.' } }
  const launch = launchBoundary(), deliver = vi.spyOn(api.sessions, 'takeoverDeliver')
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(true)
  const target = await chooseExistingAgent()
  expect(send).not.toHaveBeenCalled()
  await act(async () => actionNamed('Send task').click())
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0]![0]).toBe(target.id)
  expect(send.mock.calls[0]![1]).toBe(takeoverInput(source).prompt)
  expect(send.mock.calls[0]![5]).toMatchObject({ taskDelivery: true })
  expect(send.mock.calls[0]![5]?.focusTask).toBeUndefined()
  expect(launch).not.toHaveBeenCalled()
  expect(deliver).not.toHaveBeenCalled()
})

it('retains the original source when the recipient cannot use the source Host namespace', async () => {
  source = { ...source, derived: { id: 'review', label: 'Review', instruction: 'Review this exact change.' } }
  const send = vi.spyOn(useAppStore.getState(), 'send').mockReturnValue(true)
  const target = await chooseExistingAgent('other-host')
  await act(async () => actionNamed('Send task').click())
  expect(send).toHaveBeenCalledOnce()
  const [id, prompt] = send.mock.calls[0]!
  expect(id).toBe(target.id)
  expect(prompt).toContain('Original Host: local. Original source: original.')
  expect(prompt).not.toContain('Read Host: local')
  expect(prompt).toContain('Review this exact change.')
})

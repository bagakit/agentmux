const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import { parseAgentMuxControlRequest, parseAgentMuxControlReceipt, type AgentMuxSpaceControlRequest } from '@agentmux/core'
import { rpcControlResult, parseRpcControlResult } from '../../../packages/core/src/rpc-business-codec'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { AgentLaunchResult, AppConfig, BrowserControlHandoff, SessionSnapshot } from '../src/shared/contracts'
import { directoryIdentity, spatialSources, workspaceZoneId } from '../src/shared/space-addresses'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { addWorkbenchRegion, createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { dispatchWorkbenchCommand, focusedSessionId } from '../src/renderer/src/lib/workbench-shortcuts'
import { layoutForLogicalRegionFocus } from '../src/renderer/src/lib/region-focus'
import { historySourcesReader, providerCatalogReader } from './helpers/startup-observation-api-fixture'
import { projectDesktopRecoverySession } from '../src/main/session-continuity-display'
import { agentCreationFixture } from './helpers/agent-creation-fixture'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { createBrowserAgent } from '../src/renderer/src/lib/browser-agent-creation'
import { act, createElement } from 'react'
import { createClientUiRoot } from './helpers/client-ui-render'
import { BrowserPane } from '../src/renderer/src/components/BrowserPane'
import { WorkbenchPresentationContext } from '../src/renderer/src/lib/workbench-presentation'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control'

const initial = useAppStore.getState()
const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private' }],
  executors: { fixture: { label: 'Fixture', providerId: 'codex', command: 'fixture', args: [], env: {}, injectAgentMuxGuide: false } },
  workspaces: [{ id: 'repo', hostId: 'local', name: 'Repo', path: _hygiene_fixturePath("repo"), kind: 'folder' },
    { id: 'other', hostId: 'local', name: 'Other', path: _hygiene_fixturePath("other"), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
function agent(id: string, cwd = _hygiene_fixturePath("repo")): Extract<SessionSnapshot, { kind: 'agent' }> {
  return { id, kind: 'agent', providerId: 'codex', executorId: 'fixture', hostId: 'local', workspacePath: cwd, label: id,
    capabilities: { terminal: true, timeline: 'streaming', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1, latestOutputBytes: 0, processState: 'running',
    status: { state: 'running', source: 'run-process', observedAt: 1 },
    control: { kind: 'agent', agentSessionId: id, hostId: 'local', run: { runId: `run:${id}` } } }
}
const recoverySession = (session: ReturnType<typeof agent>) => projectDesktopRecoverySession(agentCreationFixture(session))
function handoffTarget(input: BrowserControlHandoff | undefined) {
  if (!input || !('agent' in input)) throw new Error('A new Browser Agent requires its exact control target.')
  return { hostId: input.agent.hostId, agentSessionId: input.agent.agentSessionId }
}
function launch(session: Extract<SessionSnapshot, { kind: 'agent' }>, requestId: string): AgentLaunchResult {
  return { created: { ...recoverySession(session), creation: { createOperationId: requestId, initialPrompt: 'unknown' } },
    creation: { createOperationId: requestId, initialPrompt: 'confirmed' }, session,
    timeline: { agentSessionId: session.id, revision: 0, items: [] }, projectionFailures: [] }
}
function request(value: Record<string, unknown>): AgentMuxSpaceControlRequest {
  return parseAgentMuxControlRequest({ schemaVersion: 5, requestId: `private:${crypto.randomUUID()}`, ...value }) as AgentMuxSpaceControlRequest
}
async function control(value: Record<string, unknown>) { return await useAppStore.getState().executeControl(request(value)) }
/** Like Core: an operation has a confirmed creation only after its launch actually ran for that Session. */
function launchedCreation<T>(launched: { mock: { calls: unknown[][] } }, read: (id: string) => T) {
  return async (_hostId: string, id: string): Promise<T> => {
    if (!launched.mock.calls.some(([input]) => (input as { agentSessionId?: string }).agentSessionId === id)) {
      throw new Error('The original creation has no confirmed Session or prepared start. Inspect the same operation without replaying.')
    }
    return read(id)
  }
}
let dispose: (() => void) | undefined
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
  useAppStore.setState({ ...initial, config: null, restoredWorkbench: null, spaceZoneBindings: {}, spatialRequests: {}, retainedSpatialFocus: null }, true)
  vi.spyOn(api.config, 'get').mockResolvedValue(structuredClone(config))
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], recoveryCandidates: [] })
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  let spatial: Awaited<ReturnType<typeof api.spatial.read>> = null
  vi.spyOn(api.spatial, 'read').mockImplementation(async () => structuredClone(spatial))
  vi.spyOn(api.spatial, 'commit').mockImplementation(async input => {
    if ((spatial?.revision ?? 0) !== input.expectedRevision) throw new Error('Spatial state changed.')
    spatial = { schemaVersion: 1, revision: input.expectedRevision + 1, graph: structuredClone(input.graph) }
    return structuredClone(spatial)
  })
  vi.spyOn(api.spatial, 'onChange').mockImplementation(() => () => {})
  dispose = await useAppStore.getState().initialize()
  expect(useAppStore.getState().config, useAppStore.getState().error ?? 'Store initialized without its configuration').not.toBeNull()
})
afterEach(() => { dispose?.(); dispose = undefined; vi.restoreAllMocks(); useAppStore.setState(initial, true); vi.unstubAllGlobals() })

function browserAgentSource() {
  const source = { displayWorkspaceId: 'repo', groupId: 'browser-group', tabId: 'browser-tab', regionId: 'browser-region' }
  const browser = { regionId: source.regionId, kind: 'browser' as const, workspaceId: 'repo', browserId: 'original-browser', id: 'original-browser',
    navigationId: 'original-navigation', mode: 'normal' as const, profileId: 'original-profile', url: 'https://example.test/original', title: 'Original page',
    loading: false, canGoBack: false, canGoForward: false, viewport: 'responsive' as const, error: null, driving: false, appLinkPrompt: null,
    control: { owner: 'human' as const, agent: null, activeOperationId: null, revision: 3, inputIsolation: 'inactive' as const } }
  const tab = createWorkbenchTab(source.tabId, browser)
  useAppStore.setState({ tabs: { [tab.id]: tab }, layouts: { repo: createWorkspaceLayout(source.groupId, [tab.id]) }, activeWorkspaceId: 'repo', mainSurface: 'workbench', agentSteerQueues: {} })
  return { source, browser }
}

describe('public Desktop spatial Control owner', () => {
  it('external Coordinator references refuse only this legacy consumer before any local Session lookup or write', async () => {
    const existing = agent('same-SID')
    useAppStore.setState({ sessions: [existing], agentComposerDrafts: { [existing.id]: 'Original B draft' } })
    const before = useAppStore.getState()
    const lookup = vi.spyOn(api.sessions, 'creation'), resolve = vi.spyOn(api.sessions, 'resolveCreationSessionId')
    const start = vi.spyOn(api.sessions, 'launchAgent'), commit = vi.mocked(api.spatial.commit); commit.mockClear()
    // A decoded future Source DTO enters the original legacy port. This deliberately
    // does not call a new parser or claim current Main accepts the public protocol.
    const input: Extract<AgentMuxSpaceControlRequest, { operation: 'agent.open' }> = JSON.parse(JSON.stringify({ schemaVersion: 5, requestId: 'future-original-L', operation: 'agent.open', content: { kind: 'agent-session',
      reference: { kind: 'coordinator-agent', runtimeId: 'original-A', binding: { bindingId: 'A-binding', agentSessionId: existing.id, createOperationId: 'A-C' } },
      expectedResource: { runtimeId: 'original-B', workspaceId: 'repo', workspacePath: config.workspaces[0]!.path } },
      destination: { spaceId: 'original-B-space', zoneId: 'original-B-zone', newTab: true }, focus: false }))
    expect(Object.hasOwn(input.content, 'agentSessionId')).toBe(false)
    const result = await useAppStore.getState().executeControl(input)
    expect(result).toMatchObject({ operation: 'agent.open', agent: null, issues: [{ code: 'AGENT_OPEN_CONTRACT_UNCONFIRMED' }] })
    expect(lookup).not.toHaveBeenCalled(); expect(resolve).not.toHaveBeenCalled(); expect(start).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled()
    const after = useAppStore.getState()
    expect(after.sessions).toBe(before.sessions); expect(after.tabs).toBe(before.tabs); expect(after.layouts).toBe(before.layouts)
    expect(after.spatialRequests).toBe(before.spatialRequests); expect(after.agentComposerDrafts).toBe(before.agentComposerDrafts)
  })
  it.each(['none', 'save', 'launch'] as const)('mounted Survey Browser creation keeps local focus and later %s navigation', async later => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    const { source, browser } = browserAgentSource()
    const zone = spatialCatalog(useAppStore.getState(), []).tabs.find(tab => tab.tabId === source.tabId)!.zoneId!
    const workTab = createWorkbenchTab('held-work', { kind: 'launcher', regionId: 'held-work-region', workspaceId: 'other' })
    useAppStore.setState(state => ({ tabs: { ...state.tabs, [workTab.id]: workTab }, layouts: { ...state.layouts, other: createWorkspaceLayout('held-work-group', [workTab.id]) } }))
    useAppStore.getState().focusRegion('other', workTab.id, 'held-work-region', 'navigation', 'held-work-group')
    const heldWork = structuredClone(useAppStore.getState().workbenchSpaceSelection)
    const survey = { zoneId: zone, selection: [source], active: source }
    useAppStore.setState({ mainSurface: 'survey', surveyCollectedZones: { [zone]: true }, surveyZoneSelection: survey })
    vi.spyOn(api.browser, 'create').mockResolvedValue(browser as never)
    vi.spyOn(api.browser, 'restore').mockResolvedValue(browser as never)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let saved = false, launching = false
    vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(async () => {
      if (later === 'save' && Object.values(useAppStore.getState().tabs[source.tabId]!.regions).some(region => region.kind === 'agent')) {
        saved = true; await gate
      }
    })
    const launchAgent = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
      launching = true
      if (later === 'launch') await gate
      return launch(agent(input.agentSessionId!), input.createOperationId!)
    })
    const handoff = vi.spyOn(api.browser, 'returnControl').mockImplementation(async (_id, input) => ({ ...browser,
      control: { ...browser.control, owner: 'agent', revision: 4, agent: handoffTarget(input) } }))
    const input = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
    const host = document.createElement('div'); document.body.append(host)
    const root = createClientUiRoot(host)
    try {
      await act(async () => root.render(createElement(WorkbenchPresentationContext.Provider, { value: { active: true, retainedRegionId: source.regionId,
        surface: 'survey', reference: source } }, createElement(BrowserPane, { tab: browser, visible: true }))))
      const button = host.querySelector<HTMLButtonElement>('[aria-label="在右侧创建 Agent"]')
      expect(button, 'The actual Browser creation entry is mounted').not.toBeNull()
      await act(async () => button!.click())
      if (later !== 'none') {
        await act(async () => vi.waitFor(() => expect(later === 'save' ? saved : launching).toBe(true)))
        expect(useAppStore.getState().mainSurface).toBe('survey')
        expect(useAppStore.getState().workbenchSpaceSelection).toEqual(heldWork)
        // Leaving and returning must still supersede the original async focus.
        await act(async () => { useAppStore.getState().setMainSurface('board'); useAppStore.getState().setMainSurface('survey') })
        const laterSelection = { zoneId: zone, selection: [source], active: source }
        useAppStore.getState().setSurveyZoneSelection(laterSelection)
        await act(async () => release())
      }
      await act(async () => vi.waitFor(() => expect(input).toHaveBeenCalledTimes(1)))
      const state = useAppStore.getState(), record = Object.values(state.spatialRequests).find(item => item.purpose === 'browser-agent')!
      expect(state.mainSurface).toBe('survey'); expect(state.workbenchSpaceSelection).toEqual(heldWork)
      expect(state.surveyCollectedZones).toEqual({ [zone]: true })
      expect(state.surveyZoneSelection?.active).toEqual(later === 'none' ? { tabId: source.tabId, regionId: record.regionId } : { tabId: source.tabId, regionId: source.regionId })
      expect(state.tabs[source.tabId]!.layout.root).toMatchObject({ type: 'split', direction: 'horizontal', first: { regionId: source.regionId }, second: { regionId: record.regionId } })
      expect(state.tabs[source.tabId]!.regions[source.regionId]).toMatchObject({ browserId: browser.id, url: browser.url, navigationId: browser.navigationId, control: { owner: 'agent' } })
      expect(launchAgent).toHaveBeenCalledTimes(1); expect(handoff).toHaveBeenCalledTimes(1)
      expect(input).toHaveBeenCalledWith(record.agentSessionId, record.browserAgent!.messageOperationId)
      expect(state.sessions.some(session => session.id === record.agentSessionId)).toBe(true)
    } finally { release(); await act(async () => root.unmount()); host.remove() }
  })
  it('holds the admitted first task against background drains while its save waits and a newer Take arrives', async () => {
    const { source, browser } = browserAgentSource()
    let handed = false, recipient = ''
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launch(agent(input.agentSessionId!), input.createOperationId!))
    vi.spyOn(api.browser, 'returnControl').mockImplementation(async (_id, input) => {
      handed = true; recipient = handoffTarget(input).agentSessionId
      return { ...browser, control: { ...browser.control, owner: 'agent', revision: 4, agent: { hostId: 'local', agentSessionId: recipient } } }
    })
    const submit = vi.spyOn(api.sessions, 'submitPrompt')
    vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(async () => {
      if (!handed) return
      const state = useAppStore.getState(), entry = state.agentSteerQueues[recipient]?.[0]
      expect(entry).toMatchObject({ awaitingExplicitSend: true, promptCondition: null, status: 'queued' })
      state.applyBrowserEvent({ type: 'updated', browser: { ...browser, control: { ...browser.control, revision: 5 } } })
      await useAppStore.getState().flushAgentSteerQueue(recipient)
      expect(useAppStore.getState().agentSteerQueues[recipient]?.[0]).toMatchObject({ awaitingExplicitSend: true, promptCondition: null, status: 'queued' })
      expect(submit).not.toHaveBeenCalled()
    })
    await expect(createBrowserAgent(browser.id, source)).rejects.toThrow('control changed before initial input')
    expect(submit).not.toHaveBeenCalled()
  })

  it('does not create against a changed execution directory after the original click', async () => {
    const { source, browser } = browserAgentSource()
    const created = vi.spyOn(api.sessions, 'launchAgent')
    const originalDigest = crypto.subtle.digest.bind(crypto.subtle)
    vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (...args) => {
      useAppStore.setState(state => ({ config: { ...state.config!, workspaces: state.config!.workspaces.map(item => item.id === 'repo' ? { ...item, path: _hygiene_fixturePath('changed') } : item) } }))
      return originalDigest(...args)
    })
    await expect(createBrowserAgent(browser.id, source)).rejects.toThrow('original recovery selection changed')
    expect(created).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs[source.tabId]!.regions[source.regionId]).toMatchObject({ browserId: browser.id, url: browser.url })
  })

  it('keeps a newer Take event when the older handoff acknowledgement arrives last', async () => {
    const { source, browser } = browserAgentSource()
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launch(agent(input.agentSessionId!), input.createOperationId!))
    const enqueue = vi.spyOn(useAppStore.getState(), 'enqueueAgentSteer')
    vi.spyOn(api.browser, 'returnControl').mockImplementation(async (_id, input) => {
      useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...browser, control: { ...browser.control, revision: 5 } } })
      return { ...browser, control: { ...browser.control, owner: 'agent', revision: 4, agent: handoffTarget(input) } }
    })
    await expect(createBrowserAgent(browser.id, source)).rejects.toThrow('newer Browser page or control decision')
    expect(enqueue).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs[source.tabId]!.regions[source.regionId]).toMatchObject({ control: { owner: 'human', revision: 5 } })
    expect(Object.values(useAppStore.getState().spatialRequests).find(item => item.purpose === 'browser-agent')?.browserAgent?.recipient).toBeDefined()
  })

  it.each(['original', 'another'] as const)('checks the recipient at the same control revision without replacing the page (%s Agent)', async recipient => {
    const { source, browser } = browserAgentSource()
    const appLinkPrompt = { requestId: 'current-link', scheme: 'example-app', url: 'example-app://open' }
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launch(agent(input.agentSessionId!), input.createOperationId!))
    const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
    const enqueue = vi.spyOn(useAppStore.getState(), 'enqueueAgentSteer')
    vi.spyOn(api.browser, 'returnControl').mockImplementation(async (id, input) => {
      const control = { ...browser.control, owner: 'agent' as const, revision: 4, agent: handoffTarget(input) }
      const agent = recipient === 'original' ? control.agent : { ...control.agent, agentSessionId: 'other-session' }
      useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...browser, appLinkPrompt, control: { ...control, agent } } })
      return { id, navigationId: browser.navigationId, control }
    })
    const creation = createBrowserAgent(browser.id, source)
    if (recipient === 'original') {
      await expect(creation).resolves.toEqual({ kind: 'confirmed' })
      expect(send).toHaveBeenCalledOnce()
    } else {
      await expect(creation).rejects.toThrow('handoff is unconfirmed')
      expect(enqueue).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    }
    expect(useAppStore.getState().tabs[source.tabId]!.regions[source.regionId]).toMatchObject({ appLinkPrompt })
  })

  it('retries a refused queue admission with the original Agent and message, without another creation or handoff', async () => {
    const { source, browser } = browserAgentSource()
    const created = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launch(agent(input.agentSessionId!), input.createOperationId!))
    const handoff = vi.spyOn(api.browser, 'returnControl').mockImplementation(async (_id, input) => ({ ...browser,
      control: { ...browser.control, owner: 'agent', revision: 4, agent: handoffTarget(input) } }))
    const enqueue = vi.spyOn(useAppStore.getState(), 'enqueueAgentSteer').mockReturnValueOnce(false)
    await expect(createBrowserAgent(browser.id, source)).rejects.toThrow('not queued')
    const record = Object.values(useAppStore.getState().spatialRequests).find(item => item.purpose === 'browser-agent')!
    expect(record.browserAgent?.inputStarted).toBeUndefined()
    vi.spyOn(api.sessions, 'creation').mockResolvedValue({ ...recoverySession(agent(record.agentSessionId)), creation: { createOperationId: record.requestId, initialPrompt: 'not-requested' } })
    vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockResolvedValue('submitted')
    expect(await createBrowserAgent(browser.id, source)).toEqual({ kind: 'confirmed' })
    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(enqueue.mock.calls[0]![3]).toBe(enqueue.mock.calls[1]![3])
    expect(created).toHaveBeenCalledTimes(1); expect(handoff).toHaveBeenCalledTimes(1)
  })

  it('keeps a created Agent when the original Browser navigates during creation', async () => {
    const { source, browser } = browserAgentSource()
    const created = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
      useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...browser, navigationId: 'newer-navigation', url: 'https://example.test/newer' } })
      return launch(agent(input.agentSessionId!), input.createOperationId!)
    })
    const handoff = vi.spyOn(api.browser, 'returnControl'), enqueue = vi.spyOn(useAppStore.getState(), 'enqueueAgentSteer')
    await expect(createBrowserAgent(browser.id, source)).rejects.toThrow('Browser changed')
    expect(created).toHaveBeenCalledTimes(1); expect(handoff).not.toHaveBeenCalled(); expect(enqueue).not.toHaveBeenCalled()
    expect(Object.values(useAppStore.getState().tabs[source.tabId]!.regions).filter(item => item.kind === 'agent')).toHaveLength(1)
    expect(useAppStore.getState().tabs[source.tabId]!.regions[source.regionId]).toMatchObject({ navigationId: 'newer-navigation', control: { owner: 'human' } })
  })
  it.each(['normal', 'private'] as const)('creates one right Agent without a prompt, then hands off the original %s Browser before its frozen first queue input', async mode => {
    const source = { displayWorkspaceId: 'repo', groupId: 'browser-group', tabId: 'browser-tab', regionId: 'browser-region' }
    const browser = { regionId: source.regionId, kind: 'browser' as const, workspaceId: 'repo', browserId: 'original-browser', id: 'original-browser',
      navigationId: 'original-navigation', mode, profileId: 'original-profile', url: 'https://example.test/original', title: 'Original page',
      loading: false, canGoBack: false, canGoForward: false, viewport: 'responsive' as const, error: null, driving: false, appLinkPrompt: null,
      control: { owner: 'human' as const, agent: null, activeOperationId: null, revision: 3, inputIsolation: 'inactive' as const } }
    const tab = createWorkbenchTab(source.tabId, browser)
    useAppStore.setState({ tabs: { [tab.id]: tab }, layouts: { repo: createWorkspaceLayout(source.groupId, [tab.id]) }, activeWorkspaceId: 'repo', mainSurface: 'workbench', agentSteerQueues: {} })
    const stages: string[] = []
    const created = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
      stages.push('create')
      expect(input.prompt).toBeUndefined(); expect(input.agentMuxNote).toBeUndefined()
      expect(input.workspacePath).toBe(config.workspaces[0]!.path)
      const disk = JSON.parse(localStorage.getItem('agentmux-workbench-v1')!).state
      expect(disk.spatialRequests[input.createOperationId!].browserAgent).toMatchObject({ browserId: browser.id, navigationId: browser.navigationId, prompt: expect.stringContaining('browser --skill') })
      return launch(agent(input.agentSessionId!, input.workspacePath), input.createOperationId!)
    })
    const handoff = vi.spyOn(api.browser, 'returnControl').mockImplementation(async (id, input) => {
      stages.push('handoff'); expect(id).toBe(browser.id)
      expect(input).toMatchObject({ navigationId: browser.navigationId, expectedRevision: 3, agent: { hostId: 'local', run: { runId: expect.any(String) } } })
      return { ...browser, control: { ...browser.control, owner: 'agent', revision: 4, agent: handoffTarget(input) } }
    })
    const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer').mockImplementation(async (id, messageId) => {
      stages.push('input')
      expect(stages).toEqual(['create', 'handoff', 'input'])
      const entry = useAppStore.getState().agentSteerQueues[id]!.find(item => item.operationId === messageId)!
      expect(entry.browserRecipient).toEqual(agent(id).control)
      expect(entry.agentMuxNote).toContain(browser.navigationId)
      if (mode === 'private') { expect(entry.agentMuxNote).not.toContain(browser.url); expect(entry.agentMuxNote).not.toContain(browser.title) }
      expect(entry.text).toContain('space --skill')
      const binding = Object.values(useAppStore.getState().spatialRequests).find(item => item.browserAgent?.messageOperationId === messageId)!
      expect(binding.browserAgent?.inputStarted).toBe(true)
      return 'submitted'
    })
    const first = createBrowserAgent(browser.id, source), duplicate = createBrowserAgent(browser.id, source)
    expect(duplicate).toBe(first)
    expect(await first).toEqual({ kind: 'confirmed' })
    expect(stages).toEqual(['create', 'handoff', 'input']); expect(created).toHaveBeenCalledTimes(1); expect(handoff).toHaveBeenCalledTimes(1); expect(send).toHaveBeenCalledTimes(1)
    const record = Object.values(useAppStore.getState().spatialRequests).find(item => item.purpose === 'browser-agent')!
    expect(record.target).toMatchObject(source)
    const placed = useAppStore.getState().tabs[source.tabId]!
    expect(placed.layout.root).toMatchObject({ type: 'split', direction: 'horizontal', first: { type: 'leaf', regionId: source.regionId }, second: { type: 'leaf', regionId: record.regionId } })
    expect(placed.regions[source.regionId]).toMatchObject({ browserId: browser.id, url: browser.url, agentCreationRequestId: record.requestId })
    vi.spyOn(api.sessions, 'creation').mockResolvedValue({ ...recoverySession(agent(record.agentSessionId)), creation: { createOperationId: record.requestId, initialPrompt: 'not-requested' } })
    vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
    expect(await createBrowserAgent(browser.id, source)).toMatchObject({ kind: 'input-unconfirmed', message: expect.stringContaining('No input was resent'),
      messageOperationId: record.browserAgent!.messageOperationId, agentSessionId: record.agentSessionId, runId: agent(record.agentSessionId).control.run.runId })
    expect(created).toHaveBeenCalledTimes(1); expect(send).toHaveBeenCalledTimes(1)
  })
  it('generates a fixed-width Base58 identity at the real Desktop launch boundary', async () => {
    useAppStore.setState({ config: structuredClone(config), activeWorkspaceId: 'repo', mainSurface: 'workbench' })
    const created = vi.spyOn(api.sessions, 'launchAgent').mockRejectedValue(new Error('Creation receipt unavailable'))
    const zoneId = workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other')
    const receipt = await control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture' }, destination: { zoneId }, focus: false })
    if (receipt.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(created).toHaveBeenCalledTimes(1)
    const agentSessionId = created.mock.calls[0]![0].agentSessionId!
    expect(agentSessionId).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/u)
    expect(useAppStore.getState().spatialRequests[receipt.requestId]!.agentSessionId).toBe(agentSessionId)
    expect(created.mock.calls[0]![0]).toMatchObject({ workspacePath: _hygiene_fixturePath("other"), createOperationId: receipt.requestId })
    expect(receipt.issues).toContainEqual(expect.objectContaining({ message: 'Creation receipt unavailable' }))
  })

  it('discovers another Space without navigation or body/readiness reads, and opens its first Tab with one first prompt', async () => {
    useAppStore.setState({ activeWorkspaceId: 'repo', mainSurface: 'workbench', agentComposerDrafts: { untouched: 'kept' } })
    const snapshot = vi.spyOn(api.sessions, 'snapshot')
    const timeline = vi.spyOn(api.sessions, 'timeline')
    const refresh = vi.spyOn(api.sessions, 'refresh')
    const stop = vi.spyOn(api.sessions, 'stop')
    const created = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launch(agent(input.agentSessionId!, input.workspacePath), input.createOperationId!))
    const discovery = await control({ operation: 'space.ls', target: {} })
    if (discovery.operation !== 'space.ls') throw new Error('Wrong operation')
    expect(discovery.catalog.spaces.map(space => space.directoryPath)).toEqual([_hygiene_fixturePath("repo"), _hygiene_fixturePath("other")])
    const zoneId = discovery.catalog.zones.find(zone => zone.directoryPath === _hygiene_fixturePath("other"))!.zoneId
    const receipt = await control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture', prompt: 'first task' }, destination: { zoneId }, focus: false })
    if (receipt.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(receipt.outcome).toBe('opened')
    expect(receipt.agent).toMatchObject({ cwd: _hygiene_fixturePath("other"), initialPrompt: 'confirmed' })
    expect(receipt.to).toMatchObject({ zoneId, workspaceId: 'other' })
    expect(receipt.save).toEqual({ layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'confirmed', reason: null })
    expect(created).toHaveBeenCalledTimes(1)
    expect(created.mock.calls[0]![0]).toMatchObject({ workspacePath: _hygiene_fixturePath("other"), prompt: 'first task', createOperationId: receipt.requestId })
    expect(useAppStore.getState().activeWorkspaceId).toBe('repo')
    expect(useAppStore.getState().agentComposerDrafts).toEqual({ untouched: 'kept' })
    expect(snapshot).not.toHaveBeenCalled()
    expect(timeline).not.toHaveBeenCalled(); expect(refresh).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
    const stored = JSON.parse(localStorage.getItem('agentmux-workbench-v1')!).state
    expect(stored.restoredWorkbench).toBeUndefined()
    expect((await api.spatial.read())!.graph.tabs.find(tab => tab.tabId === receipt.to!.tabId)).toMatchObject({ zoneId })
    expect(stored.spatialRequests[receipt.requestId].agentSessionId).toBe(receipt.agent!.agentSessionId)
    expect(JSON.stringify(stored.spatialRequests)).not.toContain('first task')
  })

  it('returns reusable Zone candidates rather than guessing main/current, and checks parent consistency before effects', async () => {
    useAppStore.setState({ config: { ...config, workspaces: [...config.workspaces, { id: 'wt', name: 'branch', hostId: 'local', path: _hygiene_fixturePath("repo/.worktrees/b"), repoPath: _hygiene_fixturePath("repo"), kind: 'worktree', branch: 'b' }] } })
    const launchAgent = vi.spyOn(api.sessions, 'launchAgent')
    const ambiguous = await control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture' }, destination: { spaceId: directoryIdentity('local', _hygiene_fixturePath("repo")) }, focus: false })
    if (ambiguous.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(ambiguous.issues[0]?.candidates).toEqual([
      { spaceId: directoryIdentity('local', _hygiene_fixturePath("repo")), zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("repo")), 'repo') },
      { spaceId: directoryIdentity('local', _hygiene_fixturePath("repo")), zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("repo")), 'wt') }])
    expect(useAppStore.getState().tabs).toEqual({})
    const conflicting = await control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture' },
      destination: { spaceId: directoryIdentity('local', _hygiene_fixturePath("other")), zoneId: ambiguous.issues[0]!.candidates![0]!.zoneId }, focus: true })
    if (conflicting.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(conflicting.issues[0]?.code).toBe('SPACE_PARENT_MISMATCH')
    expect(conflicting.issues[0]?.recovery).toBe('Use amux space ls, then choose the exact Space/Zone/Tab/Region.')
    expect(launchAgent).not.toHaveBeenCalled()
  })

  it('keeps an exact background creation on its original public owner when that request fails', async () => {
    const original = request({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture', prompt: 'original first task' },
      destination: { spaceId: directoryIdentity('local', _hygiene_fixturePath('repo')),
        zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath('repo')), 'repo'), newTab: true }, focus: false })
    if (original.operation !== 'agent.open') throw new Error('Wrong operation')
    const failure = new Error('The original semantic Host is unavailable.')
    const openAgent = vi.spyOn(api.spatial, 'openAgent').mockRejectedValue(failure)
    const launchAgent = vi.spyOn(api.sessions, 'launchAgent')
    await expect(useAppStore.getState().executeControl(original)).rejects.toBe(failure)
    expect(openAgent).toHaveBeenCalledExactlyOnceWith({ operationId: original.requestId, content: original.content,
      destination: original.destination, focus: false }, undefined)
    expect(launchAgent).not.toHaveBeenCalled()
    expect(useAppStore.getState().spatialRequests).toEqual({})
    expect(useAppStore.getState().tabs).toEqual({})
  })

  it('keeps confirmed foreign Zone creation on the original Desktop execution owner', async () => {
    const original = (await api.spatial.read())!
    const spaceId = directoryIdentity('local', _hygiene_fixturePath('repo'))
    const zoneId = workspaceZoneId(spaceId, 'repo')
    const graph = structuredClone(original.graph)
    graph.zones.find(zone => zone.zoneId === zoneId)!.hostId = 'remote'
    graph.spaces.find(space => space.spaceId === spaceId)!.hostId = 'remote'
    await api.spatial.commit({ expectedRevision: original.revision, graph })
    const remoteConfig: AppConfig = { ...config,
      hosts: [...config.hosts, { id: 'remote', kind: 'ssh', label: 'Original foreign Host', hostname: 'private.invalid' }],
      workspaces: config.workspaces.map(workspace => workspace.id === 'repo' ? { ...workspace, hostId: 'remote' } : workspace) }
    vi.spyOn(api.config, 'get').mockResolvedValue(remoteConfig)
    dispose?.(); dispose = await useAppStore.getState().initialize()
    const openAgent = vi.spyOn(api.spatial, 'openAgent')
    const launchAgent = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
      const session = agent(input.agentSessionId!, input.workspacePath)
      return launch({ ...session, hostId: 'remote', control: { ...session.control, hostId: 'remote' } }, input.createOperationId!)
    })
    const receipt = await control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture', prompt: 'Original foreign first task' },
      destination: { spaceId, zoneId, newTab: true }, focus: false })
    if (receipt.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(receipt.outcome).toBe('opened')
    expect(receipt.agent).toMatchObject({ hostId: 'remote', cwd: _hygiene_fixturePath('repo'), initialPrompt: 'confirmed' })
    expect(launchAgent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ hostId: 'remote',
      prompt: 'Original foreign first task', createOperationId: receipt.requestId }))
    expect(openAgent).not.toHaveBeenCalled()
  })

  it('moves exactly one projection across Space, consumes an empty Region, and keeps execution and another projection', async () => {
    const session = agent('a')
    const source = createWorkbenchTab('source', { regionId: 'source-region', kind: 'agent', phase: 'attached', workspaceId: 'repo', sessionId: 'a' })
    const duplicate = createWorkbenchTab('duplicate', { regionId: 'duplicate-region', kind: 'agent', phase: 'attached', workspaceId: 'other', sessionId: 'a' })
    const empty = createWorkbenchTab('empty', { regionId: 'empty-region', kind: 'launcher', workspaceId: 'other' })
    useAppStore.setState({ sessions: [session], tabs: { source, duplicate, empty },
      layouts: { repo: createWorkspaceLayout('g1', ['source']), other: createWorkspaceLayout('g2', ['duplicate', 'empty']) }, activeWorkspaceId: 'repo' })
    const stop = vi.spyOn(api.sessions, 'stop'); const start = vi.spyOn(api.sessions, 'launchAgent')
    const moved = await control({ operation: 'space.mv', fromRegionId: 'source-region', expectedAgentSessionId: 'a', destination: { regionId: 'empty-region' }, focus: false })
    if (moved.operation !== 'space.mv') throw new Error('Wrong operation')
    expect(moved.outcome).toBe('moved')
    expect(moved.to).toMatchObject({ tabId: 'empty', regionId: 'source-region', workspaceId: 'other' })
    expect(moved.agent).toMatchObject({ agentSessionId: 'a', runId: 'run:a', hostId: 'local', cwd: _hygiene_fixturePath("repo") })
    expect(useAppStore.getState().tabs.source).toBeUndefined()
    expect(Object.keys(useAppStore.getState().tabs.empty!.regions)).toEqual(['source-region'])
    expect(useAppStore.getState().tabs.duplicate).toEqual({ ...duplicate, space: { spaceId: directoryIdentity('local', _hygiene_fixturePath("other")), zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') } })
    expect(useAppStore.getState().sessions).toEqual([session])
    expect(stop).not.toHaveBeenCalled(); expect(start).not.toHaveBeenCalled()
  })

  it.each([false, true])('preserves active-source logical focus and makes the next close/split neutral (split source=%s)', async split => {
    let source = createWorkbenchTab('source', { regionId: 'a', kind: 'agent', phase: 'attached', workspaceId: 'repo', sessionId: 'session-a' })
    if (split) {
      source = addWorkbenchRegion(source, 'a', 'right', { regionId: 'b', kind: 'agent', phase: 'attached', workspaceId: 'repo', sessionId: 'session-b' })
      source = addWorkbenchRegion(source, 'b', 'down', { regionId: 'c', kind: 'agent', phase: 'attached', workspaceId: 'repo', sessionId: 'session-c' })
    }
    source = { ...source, layout: { ...source.layout, activeRegionId: 'a' } }
    const other = createWorkbenchTab('other-tab', { regionId: 'c', kind: 'agent', phase: 'attached', workspaceId: 'repo', sessionId: 'session-c' })
    useAppStore.setState({ sessions: [agent('session-a'), agent('session-b'), agent('session-c')], tabs: { source, 'other-tab': other },
      layouts: { repo: createWorkspaceLayout('g', ['source', 'other-tab']), other: createWorkspaceLayout('g2') }, activeWorkspaceId: 'repo', mainSurface: 'workbench' })
    const selected = await useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5,
      requestId: 'private-desktop-focus-before-move', operation: 'focus', target: { kind: 'space', regionId: 'a' } }))
    if (selected.operation !== 'focus') throw new Error('Wrong focus operation')
    expect(selected.navigation.selection.space).toMatchObject({ workspaceId: 'repo', tabId: 'source', regionId: 'a' })
    const beforeFocus = useAppStore.getState().agentFocus
    const moved = await control({ operation: 'space.mv', fromRegionId: 'a', expectedAgentSessionId: 'session-a', destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') }, focus: false })
    if (moved.operation !== 'space.mv') throw new Error('Wrong operation')
    expect(moved.outcome).toBe('moved')
    const state = useAppStore.getState()
    expect(state.activeWorkspaceId).toBe('repo'); expect(state.agentFocus).toEqual(beforeFocus)
    expect(state.retainedSpatialFocus).toMatchObject({ regionId: 'a', tabId: 'source', workspaceId: 'repo' })
    expect(state.workbenchSpaceSelection).toMatchObject({ spaceId: directoryIdentity('local', _hygiene_fixturePath("repo")),
      zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("repo")), 'repo'), workspaceId: 'repo',
      tabId: split ? 'source' : null, groupId: split ? 'g' : null, regionId: null })
    expect(layoutForLogicalRegionFocus(state.layouts.repo!, state.tabs, state.retainedSpatialFocus).groups[0]?.activeTabId).toBe(split ? 'source' : null)
    if (split) expect(Object.keys(state.tabs.source!.regions)).toEqual(['b', 'c'])
    expect(focusedSessionId(state)).toBeNull()
    const close = vi.spyOn(state, 'requestCloseRegion'); const closeTab = vi.spyOn(state, 'requestCloseTab'); const add = vi.spyOn(state, 'splitRegion')
    expect(dispatchWorkbenchCommand({ kind: 'close-region' }, state)).toBe(false)
    expect(dispatchWorkbenchCommand({ kind: 'split', direction: 'right' }, state)).toBe(false)
    expect(close).not.toHaveBeenCalled(); expect(closeTab).not.toHaveBeenCalled(); expect(add).not.toHaveBeenCalled()
    useAppStore.getState().activateTab('repo', 'g', 'other-tab')
    expect(useAppStore.getState().retainedSpatialFocus).toBeNull()
    expect(focusedSessionId(useAppStore.getState())).toBe('session-c')
  })

  it('keeps a removed source neutral when its only leaf moves to another Tab in the same Zone', async () => {
    const source = createWorkbenchTab('source', { regionId: 'r', kind: 'agent', phase: 'attached', workspaceId: 'repo', sessionId: 'a' })
    useAppStore.setState({ sessions: [agent('a')], tabs: { source }, layouts: { repo: createWorkspaceLayout('g', ['source']) }, activeWorkspaceId: 'repo', mainSurface: 'workbench' })
    useAppStore.getState().focusRegion('repo', 'source', 'r')
    const beforeFocus = useAppStore.getState().agentFocus
    const moved = await control({ operation: 'space.mv', fromRegionId: 'r', expectedAgentSessionId: 'a',
      destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("repo")), 'repo'), newTab: true }, focus: false })
    if (moved.operation !== 'space.mv') throw new Error('Wrong operation')
    expect(moved.outcome).toBe('moved'); expect(moved.to?.tabId).not.toBe('source')
    const state = useAppStore.getState()
    expect(state.tabs.source).toBeUndefined(); expect(state.agentFocus).toEqual(beforeFocus)
    expect(state.retainedSpatialFocus).toMatchObject({ tabId: 'source', regionId: 'r' })
    expect(layoutForLogicalRegionFocus(state.layouts.repo!, state.tabs, state.retainedSpatialFocus).groups[0]?.activeTabId).toBeNull()
    expect(focusedSessionId(state)).toBeNull()
    expect(dispatchWorkbenchCommand({ kind: 'close-region' }, state)).toBe(false)
  })

  it('binds self-unchanged intent, rejects changed input on that ID, and never copies or moves on replay', async () => {
    const source = createWorkbenchTab('source', { regionId: 'r', kind: 'agent', phase: 'attached', workspaceId: 'repo', sessionId: 'a' })
    useAppStore.setState({ sessions: [agent('a')], tabs: { source }, layouts: { repo: createWorkspaceLayout('g', ['source']) } })
    const same = request({ operation: 'space.mv', fromRegionId: 'r', expectedAgentSessionId: 'a', destination: { regionId: 'r' }, focus: false })
    if (same.operation !== 'space.mv') throw new Error('Wrong operation')
    const first = await useAppStore.getState().executeControl(same)
    expect(first).toMatchObject({ outcome: 'unchanged' })
    expect(await useAppStore.getState().executeControl(same)).toMatchObject({ outcome: 'unchanged' })
    const different = { ...same, destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') } }
    expect(await useAppStore.getState().executeControl(different)).toMatchObject({ issues: [{ code: 'SPACE_REQUEST_CONFLICT' }] })
    expect(useAppStore.getState().tabs).toEqual({ source: { ...source, space: { spaceId: directoryIdentity('local', _hygiene_fixturePath("repo")), zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("repo")), 'repo') } } })
  })

  it.each(['board', 'survey'] as const)('explicit focus navigates from %s to the exact visible target and clears held focus', async surface => {
    useAppStore.setState({ activeWorkspaceId: 'repo', mainSurface: surface, retainedSpatialFocus: {
      spaceId: directoryIdentity('local', _hygiene_fixturePath("repo")), zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("repo")), 'repo'),
      workspaceId: 'repo', displayWorkspaceId: 'repo', groupId: 'old-group', tabId: 'old', regionId: 'held' } })
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launch(agent(input.agentSessionId!, _hygiene_fixturePath("other")), input.createOperationId!))
    const opened = await control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture' },
      destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') }, focus: true })
    if (opened.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(useAppStore.getState().activeWorkspaceId).toBe('other')
    expect(useAppStore.getState().mainSurface).toBe('workbench')
    expect(useAppStore.getState().retainedSpatialFocus).toBeNull()
    expect(focusedSessionId(useAppStore.getState())).toBe(opened.agent!.agentSessionId)
    expect(useAppStore.getState().regionCaretFocus?.regionId).toBe(opened.to!.regionId)
  })

  it('classifies a newly focused Mote only after Core attachment and preserves the prior execution lane', async () => {
    useAppStore.setState({ config: { ...config, workspaces: [...config.workspaces,
      { id: SCRATCH_WORKSPACE_ID, hostId: 'local', name: 'Topics', path: _hygiene_fixturePath("scratch"), kind: 'folder' }] },
      sessions: [agent('execution')], agentFocus: { execution: { sessionId: 'execution', history: [{ sessionId: 'execution', focusedAt: 1 }] }, pmo: { sessionId: null } } })
    vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([{ id: PMO_TEAMS_TOPIC_ID, directoryPath: 'topic--launcher--leader',
      topicPath: 'topic--launcher--leader/topic.md', title: 'Mote', summary: '', collaborators: [] }])
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
      expect(input).toMatchObject({ workspacePath: _hygiene_fixturePath("scratch"), scratchTopicId: PMO_TEAMS_TOPIC_ID })
      expect(useAppStore.getState().agentFocus.execution.sessionId).toBe('execution')
      return launch(agent(input.agentSessionId!, _hygiene_fixturePath("scratch/topic--launcher--leader")), input.createOperationId!)
    })
    const opened = await control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture' },
      destination: { spaceId: directoryIdentity('local', _hygiene_fixturePath("scratch/topic--launcher--leader")) }, focus: true })
    if (opened.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(useAppStore.getState().agentFocus).toEqual({ execution: { sessionId: 'execution', history: [{ sessionId: 'execution', focusedAt: 1 }] },
      pmo: { sessionId: opened.agent!.agentSessionId } })
    expect(useAppStore.getState().activeWorkspaceId).toBe(SCRATCH_WORKSPACE_ID)
  })

  it('a delayed focused launch does not take back the Workspace or lane after explicit navigation elsewhere', async () => {
    let fulfill!: (result: AgentLaunchResult) => void
    let input: Parameters<typeof api.sessions.launchAgent>[0] | undefined
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(value => { input = value; return new Promise(resolve => { fulfill = resolve }) })
    const opening = control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture' },
      destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') }, focus: true })
    await vi.waitFor(() => expect(input).toBeDefined())
    await useAppStore.getState().selectWorkspace('repo')
    useAppStore.setState({ mainSurface: 'board' })
    const focus = useAppStore.getState().agentFocus
    fulfill(launch(agent(input!.agentSessionId!, _hygiene_fixturePath("other")), input!.createOperationId!))
    await opening
    expect(useAppStore.getState().activeWorkspaceId).toBe('repo')
    expect(useAppStore.getState().mainSurface).toBe('board')
    expect(useAppStore.getState().agentFocus).toEqual(focus)
  })

  it('does not assign another Session projection to an Agent that finishes after the exact Region was rebound', async () => {
    let fulfill!: (result: AgentLaunchResult) => void
    let launchedInput: Parameters<typeof api.sessions.launchAgent>[0] | undefined
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(input => {
      launchedInput = input
      return new Promise(resolve => { fulfill = resolve })
    })
    const stop = vi.spyOn(api.sessions, 'stop')
    const opening = control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture', prompt: 'one task' },
      destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') }, focus: false })
    await vi.waitFor(() => expect(launchedInput).toBeDefined())
    const tab = Object.values(useAppStore.getState().tabs)[0]!
    const regionId = Object.keys(tab.regions)[0]!
    useAppStore.setState(state => ({ sessions: [agent('replacement', _hygiene_fixturePath("other"))], tabs: { ...state.tabs,
      [tab.id]: { ...tab, regions: { ...tab.regions, [regionId]: { regionId, kind: 'agent', phase: 'attached', workspaceId: 'other', sessionId: 'replacement' } } } } }))
    fulfill(launch(agent(launchedInput!.agentSessionId!, _hygiene_fixturePath("other")), launchedInput!.createOperationId!))
    const receipt = await opening
    expect(receipt).toMatchObject({ outcome: 'partial', to: null, agent: { agentSessionId: launchedInput!.agentSessionId }, issues: [{ code: 'SPACE_PLACEMENT_UNKNOWN' }] })
    expect(useAppStore.getState().tabs[tab.id]!.regions[regionId]).toMatchObject({ kind: 'agent', sessionId: 'replacement' })
    expect(useAppStore.getState().sessions.map(session => session.id)).toEqual(['replacement', launchedInput!.agentSessionId])
    expect(useAppStore.getState().displacedAgentSessionIds).toContain(launchedInput!.agentSessionId)
    expect(stop).not.toHaveBeenCalled()
  })

  it('retains a healthy Agent when the caller aborts and returns partial first-prompt/projection/save facts without stop', async () => {
    const abort = new AbortController()
    const stop = vi.spyOn(api.sessions, 'stop')
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
      abort.abort(new Error('Lost caller'))
      return { ...launch(agent(input.agentSessionId!, input.workspacePath), input.createOperationId!),
        creation: { createOperationId: input.createOperationId!, initialPrompt: 'unconfirmed' }, projectionFailures: [{ step: 'timeline', message: 'Display read failed' }] }
    })
    const input = request({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture', prompt: 'first only' },
      destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') }, focus: false })
    const result = await useAppStore.getState().executeControl(input, abort.signal)
    expect(result).toMatchObject({ outcome: 'partial', agent: { initialPrompt: 'unconfirmed' } })
    if (result.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(result.issues.map(issue => issue.code)).toEqual(['AGENT_DISPLAY_UNCONFIRMED', 'INITIAL_PROMPT_UNCONFIRMED', 'CONTROL_RECEIPT_INTERRUPTED'])
    expect(useAppStore.getState().sessions.map(session => session.id)).toEqual([result.agent!.agentSessionId])
    expect(useAppStore.getState().tabs[result.to!.tabId]?.regions[result.to!.regionId]).toMatchObject({ phase: 'attached', sessionId: result.agent!.agentSessionId })
    expect(stop).not.toHaveBeenCalled()
    expect(useAppStore.getState().error).toContain('Inspect the request ID')
  })

  it('same request and inspection read original Core owner without respawn/resend, even after a later cross-host display move', async () => {
    const created = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launch(agent(input.agentSessionId!, input.workspacePath), input.createOperationId!))
    const input = request({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture', prompt: 'once' }, destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') }, focus: false })
    const creation = vi.spyOn(api.sessions, 'creation').mockImplementation(launchedCreation(created, id => ({ ...recoverySession(agent(id, _hygiene_fixturePath("other"))), creation: { createOperationId: input.requestId, initialPrompt: 'confirmed' as const } })))
    const opened = await useAppStore.getState().executeControl(input)
    if (opened.operation !== 'agent.open') throw new Error('Wrong operation')
    const replay = await useAppStore.getState().executeControl(input)
    expect(replay).toMatchObject({ outcome: 'opened', to: opened.to })
    expect(created).toHaveBeenCalledTimes(1)
    const conflict = await useAppStore.getState().executeControl({ ...input,
      content: { kind: 'new-agent', executorId: 'fixture', prompt: 'A different task on the existing ID' } } as AgentMuxSpaceControlRequest)
    expect(conflict).toMatchObject({ issues: [{ code: 'SPACE_REQUEST_CONFLICT' }] })
    expect(useAppStore.getState().spatialRequests[input.requestId]!.originalFailure).toBeUndefined()
    useAppStore.setState(state => ({ config: { ...state.config!, hosts: [...state.config!.hosts, { id: 'remote', kind: 'ssh', label: 'Remote', hostname: 'private.invalid', user: 'fixture', port: 22 }],
      workspaces: [...state.config!.workspaces, { id: 'remote-dir', hostId: 'remote', name: 'Remote', path: _hygiene_fixturePath("remote"), kind: 'folder' }] } }))
    await control({ operation: 'space.mv', fromRegionId: opened.to!.regionId, expectedAgentSessionId: opened.agent!.agentSessionId,
      destination: { zoneId: workspaceZoneId(directoryIdentity('remote', _hygiene_fixturePath("remote")), 'remote-dir') }, focus: false })
    const inspected = await control({ operation: 'space.inspect', target: { requestId: input.requestId } })
    expect(inspected).toMatchObject({ request: { known: true, report: { outcome: 'unknown', agent: { hostId: 'local', cwd: _hygiene_fixturePath("other") } } } })
    // Admission, the replay and the inspection each read the one original Core; a display move never reroutes them.
    expect(creation.mock.calls.map(call => call[0])).toEqual(['local', 'local', 'local'])
    expect(created).toHaveBeenCalledTimes(1)
  })

  it.each(['retained', 'removed'] as const)('reports retired creation through public readback with %s target placement and no replay', async placement => {
    const created = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launch(agent(input.agentSessionId!, input.workspacePath), input.createOperationId!))
    const refresh = vi.spyOn(api.sessions, 'refresh'), stop = vi.spyOn(api.sessions, 'stop')
    const input = request({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture', prompt: 'once' },
      destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') }, focus: false })
    const opened = await useAppStore.getState().executeControl(input)
    if (opened.operation !== 'agent.open') throw new Error('Wrong operation')
    const original = agentCreationFixture(agent(opened.agent!.agentSessionId, _hygiene_fixturePath("other")))
    const retirement = { source: 'user' as const, observedAt: 42 }
    vi.spyOn(api.sessions, 'creation').mockResolvedValue({ kind: 'retired-agent', agentSessionId: original.agentSessionId,
      hostId: 'local', run: original.run, ...retirement, history: { providerId: original.providerId, executorId: original.executorId,
        workspacePath: original.workspacePath, createdAt: original.createdAt, creation: { createOperationId: input.requestId, initialPrompt: 'confirmed' } } })
    if (placement === 'removed') useAppStore.setState({ sessions: [], tabs: {}, layouts: {} })
    const before = { tabs: useAppStore.getState().tabs, layouts: useAppStore.getState().layouts, sessions: useAppStore.getState().sessions }
    const query = request({ operation: 'space.inspect', target: { requestId: input.requestId } })
    const inspected = await useAppStore.getState().executeControl(query)
    if (inspected.operation !== 'space.inspect') throw new Error('Wrong operation')
    expect(inspected.request!.report).toMatchObject({ outcome: 'retired', agent: {
      agentSessionId: original.agentSessionId, runId: original.run.runId, createOperationId: input.requestId, retirement }, issues: [] })
    const receipt = parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: query.requestId, ok: true, operation: inspected.operation,
      result: Object.fromEntries(Object.entries(inspected).filter(([key]) => key !== 'operation')) })
    expect(receipt).toMatchObject({ requestId: query.requestId, operation: query.operation })
    expect(receipt).toMatchObject({ result: { request: { report: { outcome: 'retired', agent: { retirement } } } } })
    const publicResult = parseRpcControlResult('space.inspect', rpcControlResult('space.inspect', inspected), { target: { operationId: input.requestId } })
    expect(publicResult).toMatchObject({ request: { operationId: input.requestId, report: { outcome: 'retired', agent: { retirement } } } })
    expect(await useAppStore.getState().executeControl(input)).toMatchObject({ outcome: 'retired' })
    expect(useAppStore.getState()).toMatchObject(before)
    expect(created).toHaveBeenCalledTimes(1); expect(refresh).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
    vi.mocked(api.sessions.creation).mockRejectedValue(new Error('Exact retirement read unavailable'))
    expect(await useAppStore.getState().executeControl(query)).toMatchObject({ request: { report: { outcome: 'unknown', issues: expect.arrayContaining([expect.objectContaining({ code: 'AGENT_CREATION_UNKNOWN' })]) } } })
    expect(created).toHaveBeenCalledTimes(1)
  })

  it('retains the first launch error across persistence reload and public readback without replaying', async () => {
    const original = Object.assign(new Error('Runtime durable database is full'), { code: 'CTXMUX_DURABILITY_FAILED' })
    const created = vi.spyOn(api.sessions, 'launchAgent').mockRejectedValue(original)
    const stop = vi.spyOn(api.sessions, 'stop')
    vi.spyOn(api.sessions, 'creation').mockRejectedValue(new Error('No confirmed Session or prepared start'))
    const input = request({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture', prompt: 'Do not replay this task' },
      destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') }, focus: false })
    const failed = await useAppStore.getState().executeControl(input)
    if (failed.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(failed.issues[0]).toMatchObject({ step: 'owner', code: original.code, message: original.message })
    const persisted = localStorage.getItem('agentmux-workbench-v1')!
    const { state: { pendingAgentLaunches, ...otherState }, ...envelope } = JSON.parse(persisted)
    const binding = otherState.spatialRequests[input.requestId]
    expect(binding.originalFailure).toEqual(failed.issues[0])
    // Only the original private launch request retains editable input. Spatial receipts never carry it.
    expect(pendingAgentLaunches).toEqual({ [binding.agentSessionId]: {
      request: { executorId: 'fixture', hostId: 'local', workspacePath: _hygiene_fixturePath('other'),
        createOperationId: input.requestId, prompt: 'Do not replay this task' },
      requestIssue: { code: original.code, message: original.message }
    } })
    expect(JSON.stringify([envelope, otherState])).not.toContain('Do not replay this task')
    const saved = await api.spatial.read()
    expect(saved).not.toBeNull()
    expect(JSON.stringify(saved)).not.toContain('Do not replay this task')
    const before = { tabs: useAppStore.getState().tabs, layouts: useAppStore.getState().layouts }
    useAppStore.setState({ spatialRequests: {}, pendingAgentLaunches: {} })
    await useAppStore.getState().retryWorkbenchSave()
    localStorage.setItem('agentmux-workbench-v1', persisted)
    await useAppStore.persist.rehydrate()
    expect(useAppStore.getState().spatialRequests[input.requestId]!.originalFailure).toEqual(failed.issues[0])
    expect(useAppStore.getState().pendingAgentLaunches[binding.agentSessionId]).toMatchObject(pendingAgentLaunches[binding.agentSessionId])
    const query = request({ operation: 'space.inspect', target: { requestId: input.requestId } })
    const inspected = await useAppStore.getState().executeControl(query)
    if (inspected.operation !== 'space.inspect') throw new Error('Wrong operation')
    const receipt = parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: query.requestId, ok: true, operation: inspected.operation,
      result: Object.fromEntries(Object.entries(inspected).filter(([key]) => key !== 'operation')) })
    expect(receipt).toMatchObject({ requestId: query.requestId, operation: query.operation })
    expect(receipt).toMatchObject({ result: { request: { report: { outcome: 'unknown', issues: [
      { step: 'original-owner', code: original.code, message: 'Original operation failure: Runtime durable database is full' },
      { step: 'creation-read', message: 'Current creation check: No confirmed Session or prepared start' }
    ] } } } })
    const wire = rpcControlResult('space.inspect', inspected)
    expect(JSON.stringify([receipt, wire])).not.toContain('Do not replay this task')
    const publicResult = parseRpcControlResult('space.inspect', wire, { target: { operationId: input.requestId } })
    expect(publicResult).toMatchObject({ request: { operationId: input.requestId, report: {
      operationId: input.requestId, issues: inspected.request!.report!.issues
    } } })
    const repeated = await useAppStore.getState().executeControl(input)
    expect(repeated).toMatchObject({ issues: inspected.request!.report!.issues })
    expect(useAppStore.getState().tabs).toEqual(before.tabs)
    expect(useAppStore.getState().layouts).toEqual(before.layouts)
    expect(created).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()
  })

  it('keeps the original failure visible when saving the failure receipt is unavailable', async () => {
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async () => {
      vi.mocked(api.ui.requestStorageFlush).mockRejectedValue(new Error('Failure receipt flush unavailable'))
      throw new Error('Original launch response unavailable')
    })
    const failed = await control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture' },
      destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') }, focus: false })
    if (failed.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(failed).toMatchObject({ outcome: 'partial', save: { diskDurability: 'unconfirmed', storageFlushRequested: false }, issues: [
      { step: 'owner', message: 'Original launch response unavailable' },
      { step: 'failure-save', code: 'SPACE_FAILURE_SAVE_UNCONFIRMED', message: 'Failure receipt flush unavailable' }
    ] })
    expect(useAppStore.getState().spatialRequests[failed.requestId]!.originalFailure?.message).toBe('Original launch response unavailable')
    expect(api.sessions.launchAgent).toHaveBeenCalledTimes(1)
  })

  it('opens an SSH fork using the original Host and an Executor absent from local templates', async () => {
    const path = _hygiene_fixturePath('remote/repo')
    const remote = (id: string): Extract<SessionSnapshot, { kind: 'agent' }> => {
      const session = agent(id, path)
      return { ...session, hostId: 'remote', executorId: 'remote-only', control: { ...session.control, hostId: 'remote' },
        capabilities: { ...session.capabilities, providerFork: { current: true } } }
    }
    const parent = remote('fork-parent')
    const source = { agentSessionId: parent.id, expectedRun: parent.control.run,
      expectedNativeHandle: { kind: 'provider' as const, providerId: parent.providerId, sessionId: 'native-parent' } }
    const tab = createWorkbenchTab('remote-tab', { kind: 'agent', phase: 'attached', regionId: 'parent-region',
      workspaceId: 'remote-workspace', sessionId: parent.id })
    useAppStore.setState({ config: { ...config, hosts: [...config.hosts, { id: 'remote', kind: 'ssh', label: 'Remote', hostname: 'fixture.invalid' }],
      workspaces: [...config.workspaces, { id: 'remote-workspace', hostId: 'remote', name: 'Remote', path, kind: 'folder' }] },
      sessions: [parent], tabs: { [tab.id]: tab }, layouts: { 'remote-workspace': createWorkspaceLayout('remote-group', [tab.id]) } })
    vi.spyOn(api.sessions, 'creation').mockImplementation(async (_hostId, id) => {
      if (id !== parent.id) throw new Error('Child has no creation yet')
      return { ...recoverySession(parent), hostId: 'local', nativeHandle: source.expectedNativeHandle }
    })
    const created = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
      const result = launch(remote(input.agentSessionId!), input.createOperationId!)
      return { ...result, created: { ...result.created, forkedFrom: source },
        creation: { ...result.creation!, agentMuxContext: 'confirmed' as const } }
    })
    const result = await control({ operation: 'agent.open', content: { kind: 'fork-agent', source, prompt: 'Side question' },
      destination: { tabId: tab.id, regionId: 'parent-region', split: 'right' }, focus: true })
    expect(result).toMatchObject({ outcome: 'opened', agent: { hostId: 'remote', forkedFrom: source } })
    expect(created).toHaveBeenCalledOnce()
    expect(created.mock.calls[0]![0]).toMatchObject({ hostId: 'remote', executorId: parent.executorId, workspacePath: path,
      forkSource: source, prompt: 'Side question' })
    expect(useAppStore.getState().tabs[tab.id]!.regions['parent-region']).toMatchObject({ sessionId: parent.id })
  })

  it.each(['Group', 'Tab', 'Zone'] as const)('reads a remote split creation after reload and reports a later display move to another %s without replaying', async destination => {
    const local = createWorkbenchTab('local-tab', { kind: 'agent', phase: 'attached', regionId: 'local-region', workspaceId: 'repo', sessionId: 'local-agent' })
    const sibling = createWorkbenchTab('sibling-tab', { kind: 'agent', phase: 'attached', regionId: 'sibling-region', workspaceId: 'repo', sessionId: 'sibling-agent' })
    useAppStore.setState({ config: { ...config, hosts: [...config.hosts, { id: 'remote', kind: 'ssh', label: 'Remote', hostname: 'fixture.invalid' }],
      workspaces: [...config.workspaces, { id: 'remote-workspace', hostId: 'remote', name: 'Remote', path: _hygiene_fixturePath("remote/repo"), kind: 'folder' }] },
      sessions: [agent('local-agent'), agent('sibling-agent')], tabs: { [local.id]: local, [sibling.id]: sibling },
      layouts: { repo: createWorkspaceLayout('local-group', [local.id, sibling.id]) } })
    const remoteAgent = (id: string): Extract<SessionSnapshot, { kind: 'agent' }> => ({ ...agent(id, _hygiene_fixturePath("remote/repo")), executorId: 'remote-only', hostId: 'remote',
      control: { kind: 'agent', hostId: 'remote', agentSessionId: id, run: { runId: 'remote-run' } } })
    const created = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
      return launch(remoteAgent(input.agentSessionId!), input.createOperationId!)
    })
    const creation = vi.spyOn(api.sessions, 'creation').mockImplementation(launchedCreation(created, id => ({
      ...recoverySession(remoteAgent(id)), creation: { createOperationId: input.requestId, initialPrompt: 'confirmed' as const }
    })))
    const stop = vi.spyOn(api.sessions, 'stop'), write = vi.spyOn(api.sessions, 'write'), submit = vi.spyOn(api.sessions, 'submitPrompt')
    const input = request({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'remote-only', executionWorkspaceId: 'remote-workspace', prompt: 'once' },
      destination: { regionId: 'local-region', split: 'down' }, focus: false })
    const result = await useAppStore.getState().executeControl(input)
    expect(result).toMatchObject({ operation: 'agent.open', outcome: 'opened', agent: { hostId: 'remote', cwd: _hygiene_fixturePath("remote/repo") },
      to: { tabId: local.id, workspaceId: 'repo', displayWorkspaceId: 'repo' } })
    if (result.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(created).toHaveBeenCalledTimes(1)
    expect(created.mock.calls[0]![0]).toMatchObject({ hostId: 'remote', workspacePath: _hygiene_fixturePath("remote/repo"), executorId: 'remote-only', prompt: 'once' })
    expect(created.mock.calls[0]![0]).not.toHaveProperty('forkSource')
    expect(useAppStore.getState().tabs[local.id]!.regions[result.to!.regionId]).toMatchObject({ workspaceId: 'remote-workspace' })
    const expectedAgent = { agentSessionId: result.agent!.agentSessionId, runId: 'remote-run', hostId: 'remote', cwd: _hygiene_fixturePath("remote/repo"),
      executorId: 'remote-only', createOperationId: input.requestId, initialPrompt: 'confirmed' }
    const before = { tabs: useAppStore.getState().tabs, layouts: useAppStore.getState().layouts }
    const inspect = () => control({ operation: 'space.inspect', target: { requestId: input.requestId } })
    expect(await inspect()).toMatchObject({ request: { known: true, report: { outcome: 'opened', to: result.to, agent: expectedAgent, issues: [] } } })
    expect(await useAppStore.getState().executeControl(input)).toMatchObject({ outcome: 'opened', to: result.to, agent: expectedAgent, issues: [] })
    expect(useAppStore.getState()).toMatchObject(before)

    // Rehydrate the original operation and restore its real layout from the Core spatial owner.
    const persisted = localStorage.getItem('agentmux-workbench-v1')!
    const savedBinding = JSON.parse(persisted).state.spatialRequests[input.requestId]
    expect(savedBinding).toMatchObject({ regionId: result.to!.regionId, target: { regionId: 'local-region', tabId: local.id, groupId: 'local-group' } })
    expect(persisted).not.toContain('"prompt":"once"')
    vi.mocked(api.config.get).mockResolvedValue(structuredClone(useAppStore.getState().config!))
    vi.mocked(api.sessions.snapshot).mockResolvedValue({ sessions: useAppStore.getState().sessions, recoveryCandidates: [] })
    dispose?.(); dispose = undefined
    useAppStore.setState({ ...initial, config: null, restoredWorkbench: null, spatialRequests: {}, spaceZoneBindings: {}, retainedSpatialFocus: null }, true)
    localStorage.setItem('agentmux-workbench-v1', persisted)
    await useAppStore.persist.rehydrate()
    dispose = await useAppStore.getState().initialize()
    expect(useAppStore.getState().spatialRequests[input.requestId]).toEqual(savedBinding)
    expect(useAppStore.getState().tabs[local.id]!.regions[result.to!.regionId]).toMatchObject({ workspaceId: 'remote-workspace', sessionId: result.agent!.agentSessionId })
    expect(await inspect()).toMatchObject({ request: { known: true, report: { outcome: 'opened', to: result.to, agent: expectedAgent, issues: [] } } })
    expect(await useAppStore.getState().executeControl(input)).toMatchObject({ outcome: 'opened', to: result.to, agent: expectedAgent, issues: [] })

    if (destination === 'Group') useAppStore.getState().moveTabToNewGroup('repo', local.id, 'local-group', 'local-group', 'right')
    else await control({ operation: 'space.mv', fromRegionId: result.to!.regionId, expectedAgentSessionId: result.agent!.agentSessionId,
      destination: { zoneId: workspaceZoneId(directoryIdentity('local', destination === 'Tab' ? _hygiene_fixturePath("repo") : _hygiene_fixturePath("other")), destination === 'Tab' ? 'repo' : 'other'),
        ...(destination === 'Tab' ? { groupId: 'local-group' } : {}), newTab: true }, focus: false })
    const moved = Object.values(useAppStore.getState().tabs).flatMap(tab => Object.values(tab.regions)).find(surface => surface.kind === 'agent' && surface.sessionId === result.agent!.agentSessionId)
    expect(moved).toMatchObject({ workspaceId: 'remote-workspace' })
    useAppStore.setState(state => ({ config: { ...state.config!, workspaces: state.config!.workspaces.map(workspace => workspace.id === 'remote-workspace' ? { ...workspace, path: _hygiene_fixturePath("later/changed") } : workspace) } }))
    useAppStore.setState({ sessions: [agent(result.agent!.agentSessionId, _hygiene_fixturePath("wrong-local-projection"))] })
    const inspected = await inspect()
    expect(inspected).toMatchObject({ request: { known: true, report: { outcome: 'unknown', agent: expectedAgent,
      to: { regionId: result.to!.regionId }, issues: [{ code: 'SPACE_PLACEMENT_UNKNOWN' }] } } })
    if (inspected.operation !== 'space.inspect') throw new Error('Wrong operation')
    const current = inspected.request!.report!.to!
    if (destination === 'Group') {
      expect(current).toMatchObject({ ...result.to, groupId: expect.any(String) })
      expect(current.groupId).not.toBe('local-group')
    } else if (destination === 'Tab') {
      expect(current).toMatchObject({ ...result.to, tabId: expect.any(String) })
      expect(current.tabId).not.toBe(local.id)
    } else expect(current).toMatchObject({ workspaceId: 'other', displayWorkspaceId: 'other' })
    expect(await useAppStore.getState().executeControl(input)).toMatchObject({ outcome: 'unknown', to: current, agent: expectedAgent,
      issues: [{ code: 'SPACE_PLACEMENT_UNKNOWN' }] })
    expect(creation).toHaveBeenCalledWith('remote', result.agent!.agentSessionId)
    expect(creation.mock.calls.every(([hostId]) => hostId === 'remote')).toBe(true)
    expect(created).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled()
  })

  it('refuses an unknown execution Workspace before layout, resource or creation side effects', async () => {
    const before = { tabs: useAppStore.getState().tabs, layouts: useAppStore.getState().layouts, spatialRequests: useAppStore.getState().spatialRequests }
    const created = vi.spyOn(api.sessions, 'launchAgent'), resource = vi.spyOn(api.workspaces, 'createZoneResource')
    const result = await control({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture', executionWorkspaceId: 'missing' },
      destination: { zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("repo")), 'repo'), newTab: true }, focus: false })
    expect(result).toMatchObject({ outcome: 'unknown', issues: expect.arrayContaining([expect.objectContaining({ code: 'SPACE_EXECUTION_WORKSPACE_UNKNOWN' })]) })
    expect(created).not.toHaveBeenCalled(); expect(resource).not.toHaveBeenCalled()
    expect(useAppStore.getState()).toMatchObject(before)
  })

  it('reports admission-only mv as unknown at its actual source, and does not execute it when queried', async () => {
    const source = createWorkbenchTab('source', { regionId: 'r', kind: 'agent', phase: 'attached', workspaceId: 'repo', sessionId: 'a' })
    useAppStore.setState({ sessions: [agent('a')], tabs: { source }, layouts: { repo: createWorkspaceLayout('g', ['source']) },
      spatialRequests: { interrupted: { requestId: 'interrupted', inputDigest: 'digest', operation: 'space.mv', tabId: 'reserved-target', regionId: 'r', agentSessionId: 'a', createAgent: false,
        from: { spaceId: directoryIdentity('local', _hygiene_fixturePath("repo")), zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("repo")), 'repo'), workspaceId: 'repo', displayWorkspaceId: 'repo', groupId: 'g', tabId: 'source', regionId: 'r' },
        target: { spaceId: directoryIdentity('local', _hygiene_fixturePath("other")), zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("other")), 'other') } } } })
    const observed = await control({ operation: 'space.inspect', target: { requestId: 'interrupted' } })
    expect(observed).toMatchObject({ request: { known: true, report: { outcome: 'unknown', to: { tabId: 'source', regionId: 'r' }, issues: [{ code: 'SPACE_PLACEMENT_UNKNOWN' }] } } })
    expect(useAppStore.getState().tabs).toEqual({ source: { ...source, space: { spaceId: directoryIdentity('local', _hygiene_fixturePath("repo")), zoneId: workspaceZoneId(directoryIdentity('local', _hygiene_fixturePath("repo")), 'repo') } } })
  })

  it('puts a new Project Zone first Tab in the exact requested display Group while keeping its execution resource', async () => {
    const display = createWorkspaceLayout('display-group')
    useAppStore.setState(state => ({ config: { ...state.config!, hosts: [...state.config!.hosts,
      { id: 'remote', kind: 'ssh', hostname: 'fixture.invalid', label: 'Display' }],
      workspaces: [...state.config!.workspaces, { id: 'display', hostId: 'remote', name: 'Display', path: _hygiene_fixturePath("display"), kind: 'folder' }] },
      layouts: { ...state.layouts, display } }))
    const createResource = vi.spyOn(api.workspaces, 'createZoneResource').mockImplementation(async input => {
      expect(input.resource).toEqual({ kind: 'directory', projectId: directoryIdentity('local', _hygiene_fixturePath("repo")), path: _hygiene_fixturePath("new-dir") })
      const workspace = { id: 'new-zone-workspace', hostId: 'local', name: 'New', path: _hygiene_fixturePath("new-dir"), kind: 'folder' as const }
      return { config: { ...useAppStore.getState().config!, workspaces: [...useAppStore.getState().config!.workspaces, workspace] }, workspace,
        resource: { projectId: directoryIdentity('local', _hygiene_fixturePath("repo")), sourceWorkspaceId: 'repo', hostId: 'local', path: _hygiene_fixturePath("new-dir"),
          workspaceId: workspace.id, kind: 'directory', branch: null } }
    })
    const created = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
      expect(input).toMatchObject({ hostId: 'local', workspacePath: _hygiene_fixturePath("new-dir"), prompt: 'one first task' })
      return launch(agent(input.agentSessionId!, input.workspacePath), input.createOperationId!)
    })
    const stop = vi.spyOn(api.sessions, 'stop')
    const opening = { operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture', prompt: 'one first task' },
      destination: { spaceId: directoryIdentity('local', _hygiene_fixturePath("other")), displayWorkspaceId: 'display', groupId: 'display-group',
        newZone: { kind: 'directory', projectId: directoryIdentity('local', _hygiene_fixturePath("repo")), path: _hygiene_fixturePath("new-dir") } }, focus: false }
    const opened = await control(opening)
    if (opened.operation !== 'agent.open') throw new Error('Wrong operation')
    expect(opened.outcome, JSON.stringify(opened)).toBe('opened')
    expect(opened.to).toMatchObject({ displayWorkspaceId: 'display', groupId: 'display-group', workspaceId: 'new-zone-workspace' })
    expect(opened.agent).toMatchObject({ hostId: 'local', cwd: _hygiene_fixturePath("new-dir"), initialPrompt: 'confirmed' })
    expect(useAppStore.getState().layouts.display?.groups[0]?.tabOrder).toEqual([opened.to!.tabId])
    expect(useAppStore.getState().layouts['new-zone-workspace']).toBeUndefined()
    expect(useAppStore.getState().spatialRequests[opened.requestId]?.target).toMatchObject({ displayWorkspaceId: 'display', groupId: 'display-group' })
    vi.spyOn(api.sessions, 'creation').mockImplementation(async (_host, id) => ({ ...recoverySession(agent(id, _hygiene_fixturePath("new-dir"))),
      creation: { createOperationId: opened.requestId, initialPrompt: 'confirmed' } }))
    useAppStore.setState(state => ({ layouts: { ...state.layouts, other: createWorkspaceLayout('later-group', [opened.to!.tabId]) } }))
    const writeReadback = await control({ ...opening, requestId: opened.requestId })
    expect(writeReadback).toMatchObject({ operation: 'agent.open', outcome: 'opened', agent: { agentSessionId: opened.agent!.agentSessionId }, to: opened.to })
    const repeated = await control({ operation: 'space.inspect', target: { requestId: opened.requestId } })
    expect(repeated).toMatchObject({ request: { known: true, report: { outcome: 'opened',
      to: { displayWorkspaceId: 'display', groupId: 'display-group', tabId: opened.to!.tabId, regionId: opened.to!.regionId } } } })
    expect(createResource).toHaveBeenCalledTimes(1); expect(created).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()
  })

  it('new Zone receipts and repeat inspection conform to strict wire fields, while resource failure retains the resource', async () => {
    vi.spyOn(api.workspaces, 'createZoneResource').mockImplementation(async input => {
      const workspace = { id: 'new-resource', hostId: 'local', name: 'New', path: input.resource.path, kind: 'folder' as const }
      return { config: { ...config, workspaces: [...config.workspaces, workspace] }, workspace,
        resource: { projectId: input.resource.projectId, sourceWorkspaceId: 'repo', hostId: 'local', path: workspace.path, workspaceId: workspace.id, kind: 'directory', branch: null } }
    })
    const launched = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => launch(agent(input.agentSessionId!, input.workspacePath), input.createOperationId!))
    const input = request({ operation: 'agent.open', content: { kind: 'new-agent', executorId: 'fixture' },
      destination: { spaceId: directoryIdentity('local', _hygiene_fixturePath("repo")), newZone: { kind: 'directory', projectId: directoryIdentity('local', _hygiene_fixturePath("repo")), path: _hygiene_fixturePath("new-dir") } }, focus: false })
    vi.spyOn(api.sessions, 'creation').mockImplementation(launchedCreation(launched, id => ({ ...recoverySession(agent(id, _hygiene_fixturePath("new-dir"))), creation: { createOperationId: input.requestId, initialPrompt: 'confirmed' as const } })))
    const opened = await useAppStore.getState().executeControl(input)
    expect(opened).toMatchObject({ outcome: 'opened', resource: { workspaceId: 'new-resource' } })
    const queried = request({ operation: 'space.inspect', target: { requestId: input.requestId } })
    const result = await useAppStore.getState().executeControl(queried)
    const receipt = parseAgentMuxControlReceipt({ schemaVersion: 5, requestId: queried.requestId, ok: true, operation: result.operation,
      result: Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'operation')) })
    expect(receipt).toMatchObject({ requestId: queried.requestId, operation: queried.operation })
    expect(result).toMatchObject({ request: { report: { outcome: 'opened', resource: { path: _hygiene_fixturePath("new-dir"), workspaceId: 'new-resource' } } } })
    expect(api.workspaces.createZoneResource).toHaveBeenCalledTimes(1)
  })
})

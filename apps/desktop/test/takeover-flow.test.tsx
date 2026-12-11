// @vitest-environment happy-dom
import { createWorkbenchViewLayout, createWorkspaceLayout, moveTabToNewGroup } from '@agentmux/layout'
import { webcrypto } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { act } from 'react'
import { afterAll, afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { createTakeoverOwnerFixture } from '../../../packages/core/test/helpers/takeover-owner'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc'
import { AgentMuxNotesStorage } from '../../../packages/core/src/notes-storage'
import { MoteDialogueStore } from '../../../packages/core/src/mote/dialogue-store'
import { spatialCatalog as coreSpatialCatalog } from '../../../packages/core/src/spatial-graph'
import { moteMainBindingInput, spatialAgentOpenRecord } from '../../../packages/core/src/spatial-agent-open-contract'
import { moteQuickBaseline } from '../../../packages/core/src/mote/preferences'
import { createHostContent } from '../../host/src/content-owner'
import { createHostMoteDialogue, createHostMoteMainReader } from '../../host/src/mote-dialogue'
import { HostMoteQuickPreferences } from '../../host/src/mote-quick-preferences'
import { OrdinaryWorkspaceFiles } from '../../host/src/ordinary-files'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import * as storeModule from '../src/renderer/src/store'
import { beginAgentOperation } from '../src/renderer/src/lib/agent-operation-feedback'
import { persistedAgentOperations, restoredAgentOperations } from '../src/renderer/src/lib/agent-operation'
import { SessionTakeoverSurface } from '../src/renderer/src/components/SessionTakeoverSurface'
import { resolveBrandHero } from '../src/renderer/src/lib/brand-hero'
import { projectDesktopRecoverySession } from '../src/main/session-continuity-display'
import { SettingsNavigation } from '../src/renderer/src/components/SettingsNavigation'
import { AgentOperationFeedback } from '../src/renderer/src/components/AgentOperationFeedback'
import { continueTakeoverOperation, inspectTakeoverOperation, takeOverSession, type TakeoverSource } from '../src/renderer/src/lib/session-takeover'
import { agentNewTabDestinations } from '../src/renderer/src/lib/agent-new-tab-destination'
import { spatialCatalog } from '../src/renderer/src/lib/space-agent-control'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { mintObjectId } from '@agentmux/core/object-id'
import { readConfiguredExecutorChoices, ScratchTopics } from '@agentmux/host/mote-resources'
import { topicContentSpaceId } from '@agentmux/host/topic-categories'
import { MOTE_STATE_PATH, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { homeZoneId } from '../src/shared/space-addresses'
import { DEFAULT_MOTE_FACE } from '../src/shared/mote-avatars'
import { ipcResult, unwrapIpcResult } from '../src/shared/ipc-result'
import type { AgentOperationFeedback as Operation } from '../src/renderer/src/lib/agent-operation'

const dom = composerDOM(), cleanup: Array<() => unknown | Promise<unknown>> = []
const transfers: string[] = []
let f: Awaited<ReturnType<typeof createTakeoverOwnerFixture>>, source: TakeoverSource
let preferences: HostMoteQuickPreferences
let beforeFilesWrite: (() => Promise<void>) | undefined
let afterTransfer: (() => Promise<void>) | undefined
let original: ReturnType<typeof composerSession>
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  beforeFilesWrite = undefined
  afterTransfer = undefined
  transfers.length = 0
  f = await createTakeoverOwnerFixture(cleanup, { motePorts({ root, client, spatial, configurationPath }) {
    const content = createHostContent({ configurationPath, spatial, files: new OrdinaryWorkspaceFiles({ beforeWrite: async () => { await beforeFilesWrite?.() } }),
      storage: new AgentMuxNotesStorage(join(root, 'notes-location.json'), join(root, 'notes')) })
    const files = content.files!
    const main = createHostMoteMainReader({ configurationPath, spatial, files })
    const dialogue = createHostMoteDialogue({ main, spatial, store: new MoteDialogueStore(join(root, 'dialogue.sqlite')), clientForHost: () => client })
    preferences = new HostMoteQuickPreferences({ main, files, prepareMainSource: dialogue.prepareMainSource, recordMainSource: dialogue.recordMainSource,
      catalog: async () => coreSpatialCatalog((await spatial.read())!.graph), executors: () => readConfiguredExecutorChoices(configurationPath) })
    const schedules = { async takeoverAutomation(input: import('@agentmux/core/agent-takeover').TakeoverAutomationIdentity, advance?: { assertCurrent(): Promise<void> }) {
      if (!advance) return null
      await advance.assertCurrent()
      transfers.push(input.operationId)
      await afterTransfer?.()
      return { ...input, arrangementIds: [], sourceAgentId: 'old-owner', recipientAgentId: 'new-owner' }
    } }
    return { schedules: schedules as never, moteDialogue: dialogue, moteQuickPreferences: preferences, ...(content.topics ? { topics: content.topics } : {}) }
  } })
  const graph = (await f.spatial.read())!.graph
  original = { ...composerSession('presentation-source'), workspacePath: f.source.workspacePath,
    control: { kind: 'agent', hostId: 'local', agentSessionId: f.source.agentSessionId, run: f.source.run } }
  const tab = createWorkbenchTab('original-tab', { kind: 'agent', phase: 'attached', workspaceId: 'project-a', regionId: 'original-region', sessionId: original.id })
  const config = { ...composerConfig, executors: { codex: { ...composerConfig.executors.codex!, injectAgentMuxGuide: false } },
    workspaces: [{ id: 'project-a', hostId: 'local', path: f.source.workspacePath, name: 'Original Project', kind: 'folder' as const },
      { id: 'project-b', hostId: 'local', path: f.directory, name: 'Target Project', kind: 'folder' as const }] }
  useAppStore.setState({ config, loading: false, sessions: [original], tabs: { [tab.id]: tab }, layouts: graph.layouts,
    activeWorkspaceId: 'project-a', mainSurface: 'workbench', agentNames: {},
    agentComposerDrafts: { [original.id]: 'Keep the unsent original.' }, agentOperations: {}, spatialRequests: {},
    spaceZoneBindings: {}, topicCategories: [], scratchTopicSnapshots: {}, executorDetections: {}, hostExecutorInventories: {} })
  source = { kind: 'session', agentSessionId: f.source.agentSessionId, presentationSessionId: original.id,
    expectedRun: f.source.run, hostId: 'local', cwd: f.source.workspacePath, executorId: 'codex', label: 'Original work', diagnostic: '',
    organization: { runtimeId: f.owner.runtimeId, spaceId: f.a.spaceId },
    origin: { workspaceId: 'project-a', tabGroupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' } }
  vi.spyOn(api.spatial, 'owner').mockImplementation(() => f.rpc.call('runtime.owner.identity', {}))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => f.spatial.readForLayout())
  vi.spyOn(api.spatial, 'openAgent').mockImplementation(input => f.rpc.call('agent.open', JSON.parse(JSON.stringify(input))))
  vi.spyOn(api.spatial, 'inspectOperation').mockImplementation(input => f.rpc.call('space.inspect', input))
  vi.spyOn(api.motePreferences, 'read').mockImplementation(input => f.rpc.call('space.mote.preferences.read', input))
  vi.spyOn(api.sessions, 'creation').mockImplementation(async (hostId, sid) => {
    const result = await f.client.inspectAgentCreation(sid)
    return { ...(result.kind === 'agent' ? projectDesktopRecoverySession(result) : result), hostId }
  })
  vi.spyOn(useAppStore.getState(), 'renameAgent').mockResolvedValue(true)
  vi.spyOn(useAppStore.getState(), 'refreshSpatialState').mockResolvedValue(undefined)
  vi.spyOn(useAppStore.getState(), 'detectExecutors').mockResolvedValue(undefined)
  vi.spyOn(useAppStore.getState(), 'executeControl').mockRejectedValue(Error('A new Takeover cannot use a Renderer lifecycle owner.'))
  vi.spyOn(storeModule, 'currentCoreSpatialGraph').mockReturnValue(graph)
  // This slice controls only the Desktop fragment ACK; the complete Main test uses its real file owner.
  vi.spyOn(storeModule, 'checkpointAgentOperations').mockResolvedValue(undefined)
})
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
afterAll(() => vi.unstubAllGlobals())
function destination() {
  const state = useAppStore.getState()
  const exact = agentNewTabDestinations(spatialCatalog(state, []), state.layouts).find(item => item.destination.spaceId === f.b.spaceId && item.destination.displayWorkspaceId === 'project-a')
  if (!exact) throw Error('The existing target must be present in the original destination catalogue')
  return exact.destination
}
function retained(): Extract<Operation, { kind: 'takeover' }> {
  const list = retainedOperations()
  expect(list).toHaveLength(1)
  return list[0]!
}
function retainedOperations() {
  return Object.values(useAppStore.getState().agentOperations).filter((item): item is Extract<Operation, { kind: 'takeover' }> => item.kind === 'takeover')
}
async function expectTakeoverInput(operationId: string, task: 'initialize' | 'integrate' | 'ordinary') {
  const record = spatialAgentOpenRecord((await f.spatial.read())!.graph, operationId)!
  const prompt = record.takeoverContent!.prompt!
  expect(prompt).toContain("Take over the original Agent's unfinished work")
  const wire = f.started[0].args.find((arg: string) => arg.includes(prompt))
  expect(wire).toContain('Original Agent Session: ' + f.source.agentSessionId)
  if (task === 'ordinary') {
    expect(prompt).not.toContain('Destination Mote Space:')
    expect(prompt).not.toContain('amux knowledge playbook')
  } else {
    expect(prompt).toContain('Destination Mote Space: ' + f.b.spaceId)
    expect(prompt).toContain((task === 'initialize' ? 'Destination home Zone: ' : 'Destination Zone: ') + f.b.zoneId)
    expect(prompt).toContain('amux knowledge playbook consolidate')
    expect(prompt).not.toContain('Compare with the closest existing entry')
    expect(prompt).toContain('MEMORY.md')
  }
  if (task === 'initialize') expect(prompt).toContain('Initialize this Mote')
  else expect(prompt).not.toContain('Initialize this Mote')
  if (task === 'integrate') expect(prompt).toContain('Continue in this Mote as a work Thread')
}
async function chooseDestination(spaceId: string, displayWorkspaceId = 'project-a') {
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"][data-value]')].find(item => {
    const value = item.dataset.value
    return value && JSON.parse(value).spaceId === spaceId && JSON.parse(value).displayWorkspaceId === displayWorkspaceId
  })
  expect(option, 'The actual destination control exposes the exact original Space').toBeDefined()
  await act(async () => option!.click())
}
async function showAllProjects() {
  const toggle = document.querySelector<HTMLButtonElement>('.selection-field__menu[aria-label="Takeover display location"] .selection-field__footer button')!
  expect(toggle.textContent).toBe('Show all projects')
  await act(async () => { toggle.focus(); toggle.click() })
  expect(document.activeElement).toBe(toggle)
}
async function makeClub(topicId = 'launcher:' + mintObjectId()) {
  const config = useAppStore.getState().config!
  const scratch = { ...config.workspaces[1]!, id: SCRATCH_WORKSPACE_ID, path: join(f.root, 'scratch'), name: 'Clubs' }
  await mkdir(scratch.path, { recursive: true })
  const contents = new ScratchTopics(), topic = await contents.ensureMote(scratch, topicId)
  const state = (await f.spatial.read())!, graph = state.graph, oldSpaceId = f.b.spaceId, oldZoneId = f.b.zoneId
  f.b.spaceId = topicContentSpaceId(scratch, topic); f.b.zoneId = homeZoneId(f.b.spaceId)
  f.directory = topic.physicalDirectoryPath!
  Object.assign(graph.spaces.find(space => space.spaceId === oldSpaceId)!, { spaceId: f.b.spaceId,
    kind: 'mote', name: 'Existing Research Club', topicId: topic.id, directoryPath: f.directory, projectId: null })
  Object.assign(graph.zones.find(zone => zone.zoneId === oldZoneId)!, { zoneId: f.b.zoneId,
    workspaceId: SCRATCH_WORKSPACE_ID, directoryPath: f.directory, kind: 'home' })
  for (const binding of graph.bindings) {
    if (binding.zoneId === oldZoneId) binding.zoneId = f.b.zoneId
    if (binding.spaceId === oldSpaceId) binding.spaceId = f.b.spaceId
  }
  graph.resources['zone:' + f.b.zoneId] = { spaceId: f.b.spaceId, workspaceId: SCRATCH_WORKSPACE_ID, topicId: topic.id, contentKind: 'mote' }
  await f.spatial.commit({ expectedRevision: state.revision, graph, allowEntityRemoval: true })
  await writeFile(f.configurationPath, JSON.stringify({ workspaces: [config.workspaces[0], scratch], executors: config.executors, promotion: { enabled: true } }))
  useAppStore.setState({ config: { ...config, workspaces: [config.workspaces[0]!, scratch] },
    spaceZoneBindings: { [f.b.zoneId]: { spaceId: f.b.spaceId, workspaceId: scratch.id, directoryPath: f.directory,
      topicId: topic.id, contentKind: 'mote' } },
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), topics: [topic], revision: 1, reading: false, error: null } } })
  vi.mocked(storeModule.currentCoreSpatialGraph).mockReturnValue(graph)
  return { contents, scratch, topic }
}

it.each(['confirmed', 'executor-override', 'interrupted', 'before-writer', 'unknown-write', 'lost-write-reply', 'cancelled', 'cancel-at-writer'] as const)('one new Club confirmation uses the original Executor and establishes Main (%s)', async mode => {
  const config = useAppStore.getState().config!
  const scratch = { ...config.workspaces[1]!, id: SCRATCH_WORKSPACE_ID, path: join(f.root, 'scratch'), name: 'Clubs' }
  const overrideId = 'codex-review'
  const override = { ...config.executors.codex!, label: 'Codex Review' }
  const changesExecutor = mode === 'executor-override'
  const expectedExecutor = changesExecutor ? overrideId : 'codex'
  if (changesExecutor) await f.inner.hostExecutorOwner!.configure({ executorId: overrideId, config: override })
  useAppStore.setState({ config: { ...config, workspaces: [config.workspaces[0]!, scratch],
    executors: changesExecutor ? { [overrideId]: override, ...config.executors } : config.executors } })
  vi.spyOn(api.scratch, 'readTopic').mockResolvedValue(null)
  vi.spyOn(api.scratch, 'ensureMote').mockImplementation(async (_workspace, topicId) => (await makeClub(topicId)).topic)
  vi.spyOn(storeModule, 'checkpointSpatialWorkbench').mockResolvedValue(undefined)
  let save: MockInstance<HostMoteQuickPreferences['save']> | undefined
  if (mode === 'interrupted' || mode === 'cancelled') {
    vi.mocked(api.motePreferences.read).mockImplementationOnce(async input => {
      const baseline = await f.rpc.call('space.mote.preferences.read', input)
      vi.spyOn(preferences, 'read').mockRejectedValueOnce(Error('Original Main settings read interrupted after start'))
      return baseline
    })
  }
  if (mode === 'before-writer') {
    save = vi.spyOn(preferences, 'save')
    beforeFilesWrite = async () => { beforeFilesWrite = undefined; throw new Error('The save did not reach the Files CAS') }
  }
  if (mode === 'cancel-at-writer') beforeFilesWrite = async () => {
    beforeFilesWrite = undefined
    const request = retained().takeoverSource.coreRequest!
    const result = await f.rpc.call('agent.takeover.cancel', { expectedRuntimeId: f.owner.runtimeId, operationId: 'cancel-at-files-intake', request })
    expect(result).toMatchObject({ cancellationAdmission: 'observed', outcome: 'created' })
  }
  if (mode === 'unknown-write') save = vi.spyOn(preferences, 'save').mockImplementationOnce(async (_input, context) => {
    await context?.beforeWrite?.()
    throw new Error('The original Files response is unknown')
  })
  if (mode === 'lost-write-reply') {
    const originalSave = preferences.save.bind(preferences)
    save = vi.spyOn(preferences, 'save').mockImplementationOnce(async (...args) => {
      expect((await originalSave(...args)).status).toBe('saved')
      throw new Error('Lost reply from the original Files write')
    })
  }
  await dom.render(<SessionTakeoverSurface source={{ ...source, destinationKind: 'club' }} active onClose={() => {}} />)
  const executor = document.querySelector<HTMLButtonElement>('[aria-label="New Mote Executor"]')
  expect(executor?.dataset.value, 'Prefill uses the exact source Executor, even with another configuration of this Provider').toBe('codex')
  expect(executor?.textContent).toContain(config.executors.codex!.label)
  if (changesExecutor) {
    expect(executor?.parentElement?.querySelector('label')?.textContent).toContain('From current Agent')
    expect(executor?.querySelector('.selection-field__icon svg')).not.toBeNull()
    await act(async () => executor!.click())
    const menu = document.querySelector('[aria-label="New Mote Executor"].selection-field__menu')
    expect(menu?.getAttribute('data-appearance')).toBe('identity')
    const choices = [...menu!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(choices.map(row => row.dataset.value)).toEqual(['codex', overrideId])
    expect(choices.every(row => row.querySelector('.selection-field__icon svg'))).toBe(true)
    expect(choices[0]?.getAttribute('aria-selected')).toBe('true')
    await act(async () => choices[1]!.click())
    expect(executor?.dataset.value).toBe(overrideId)
    expect(executor?.parentElement?.querySelector('label')?.textContent).not.toContain('From current Agent')
  }
  expect(f.started).toHaveLength(0)
  await stageButton('Create Mote and take over')
  if (mode !== 'confirmed' && !changesExecutor) {
    await vi.waitFor(() => expect(retained().report?.issues).toContainEqual(expect.objectContaining({ step: 'mote-main' })))
    const operation = retained(), request = operation.takeoverSource.coreRequest!
    expect(f.started).toHaveLength(1)
    const setup = { target: request.moteMain!.target, creation: { hostId: 'local', operationId: request.operationId } }
    const observed = await f.rpc.call('space.mote.dialogue.setup.inspect', setup)
    expect(observed).toMatchObject({ initialTakeover: true, binding: mode === 'lost-write-reply' ? 'confirmed' : 'unconfirmed' })
    expect((await f.rpc.call('space.inspect', { target: { operationId: operation.operationId } })).request?.report).toMatchObject({
      outcome: mode === 'lost-write-reply' ? 'opened' : 'partial', agent: { agentSessionId: operation.report!.agent!.agentSessionId } })
    if (mode === 'interrupted') {
      expect(document.querySelector('.session-takeover__promotion-path')?.textContent).toContain('Initial Main')
      expect(document.querySelector('[aria-label="Takeover destination"]')).toBeNull()
      const refresh = vi.mocked(useAppStore.getState().refreshSpatialState)
      refresh.mockClear()
      await stageButton('Open created Agent')
      await vi.waitFor(() => expect(document.body.textContent).toContain('Its workface is still unavailable'))
      expect(refresh).toHaveBeenCalledOnce()
      expect(document.body.textContent).toContain('Main setup is incomplete')
      expect(document.body.textContent).toContain('Continue original Takeover')
    }
    if (mode === 'cancel-at-writer') {
      expect(observed.bindingNext).toBe('settings')
      expect((await f.rpc.call('space.mote.dialogue.read', { target: setup.target })).main.current).toBeNull()
      expect(f.started).toHaveLength(1)
      expect(operation.report?.issues).toContainEqual(expect.objectContaining({ code: 'MOTE_PROMOTION_MAIN_REVIEW_SETTINGS' }))
      return
    }
    if (mode === 'lost-write-reply' || mode === 'unknown-write') {
      expect(observed.bindingNext).toBe(mode === 'unknown-write' ? 'inspect' : undefined)
      expect(document.body.textContent).not.toContain('Continue original Takeover')
      const activate = vi.spyOn(useAppStore.getState(), 'activateTab').mockImplementation(() => {})
      const focus = vi.spyOn(useAppStore.getState(), 'focusRegion').mockImplementation(() => {})
      if (mode === 'lost-write-reply') {
        const graph = (await f.spatial.read())!.graph
        vi.mocked(storeModule.currentCoreSpatialGraph).mockReturnValue(graph)
        const { to, agent } = operation.report!
        const tab = createWorkbenchTab(to!.tabId, { kind: 'agent', phase: 'attached',
          workspaceId: to!.displayWorkspaceId, regionId: to!.regionId, sessionId: agent!.agentSessionId })
        await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [tab.id]: tab }, layouts: graph.layouts })))
      }
      await stageButton('Check Main binding')
      expect(activate).not.toHaveBeenCalled()
      expect(focus).not.toHaveBeenCalled()
      if (mode === 'lost-write-reply') {
        expect(document.querySelector('[data-promotion-review] h2')?.textContent).toBe('Handoff confirmed')
        await stageButton('Open created Agent')
        expect(focus).toHaveBeenCalledOnce()
      }
      if (mode === 'unknown-write') {
        expect(await f.rpc.call('space.mote.dialogue.setup.advance', setup)).toMatchObject({ binding: 'unconfirmed', bindingNext: 'inspect' })
        expect((await f.rpc.call('space.mote.dialogue.read', { target: setup.target })).main.current).toBeNull()
        expect(save).toHaveBeenCalledOnce()
        expect(f.started).toHaveLength(1)
        return
      }
    } else {
      expect(observed.bindingNext).toBe('advance')
      expect((await f.rpc.call('space.mote.dialogue.read', { target: setup.target })).main.current).toBeNull()
      if (mode === 'cancelled') {
        const cancellation = { expectedRuntimeId: f.owner.runtimeId, operationId: 'cancel-prepared-promotion', request }
        const inputPath = join(f.root, 'cancel-promotion.json')
        await writeFile(inputPath, JSON.stringify(cancellation))
        const cli = await runSourceObjectCli(['--endpoint', 'unix:' + f.endpointPath, 'agent', 'takeover', 'cancel', '--input', inputPath], objectCliEnvironment(f.root))
        expect(cli.code, cli.stderr || cli.stdout).toBe(0)
        expect(JSON.parse(cli.stdout).result).toMatchObject({ cancellationAdmission: 'observed', outcome: 'created', diskDurability: 'confirmed' })
        const resumed = await f.rpc.call('space.mote.dialogue.setup.advance', setup)
        expect(resumed).toMatchObject({ initialTakeover: true, binding: 'unconfirmed', bindingNext: 'settings', issue: expect.stringContaining('cancelled before the Main binding') })
        const record = spatialAgentOpenRecord((await f.spatial.read())!.graph, request.operationId)!
        const baseline = moteQuickBaseline(await f.rpc.call('space.mote.preferences.read', { kind: 'quick', target: setup.target }))!
        const direct = await f.rpc.call('space.mote.preferences.save', moteMainBindingInput(record, baseline))
        expect(direct).toMatchObject({ status: 'refused-before-write', message: expect.stringContaining('cancelled before the Main binding') })
        expect((await f.rpc.call('space.mote.dialogue.read', { target: setup.target })).main.current).toBeNull()
        expect(await f.client.readAgentSession(operation.report!.agent!.agentSessionId)).toMatchObject({ creation: { createOperationId: request.operationId } })
        expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
        expect(f.started).toHaveLength(1)
        return
      }
      if (mode === 'before-writer') {
        const inputPath = join(f.root, 'inspect-promotion.json')
        await writeFile(inputPath, JSON.stringify(setup))
        const cli = await runSourceObjectCli(['--endpoint', 'unix:' + f.endpointPath, 'space', 'mote', 'dialogue', 'setup', 'inspect', '--input', inputPath], objectCliEnvironment(f.root))
        expect(cli.code, cli.stderr || cli.stdout).toBe(0)
        expect(JSON.parse(cli.stdout).result).toMatchObject({ bindingNext: 'advance', operationId: request.operationId })
        expect(save).toHaveBeenCalledOnce()
      }
      await stageButton('Continue original Takeover')
      expect(vi.mocked(api.spatial.openAgent).mock.lastCall?.[0]).toEqual(request)
      if (mode === 'before-writer') expect(save).toHaveBeenCalledTimes(2)
    }
  }
  await vi.waitFor(() => expect(retained().phase, document.querySelector('.session-takeover__issue')?.textContent ?? JSON.stringify(retained())).toBe('succeeded'))
  expect(api.scratch.ensureMote).toHaveBeenCalledOnce()
  expect(f.started).toHaveLength(1)
  const request = retained().takeoverSource.coreRequest!, result = retained().report!
  if (mode === 'confirmed' || changesExecutor) {
    expect(result.agent?.initialPrompt).toBe('confirmed')
    expect(document.querySelector('[data-promotion-complete] h2')?.textContent).toBe('Your Mote is ready.')
  }
  expect(request.content).toMatchObject({ kind: 'takeover-agent', executorId: expectedExecutor, source: { agentSessionId: f.source.agentSessionId } })
  expect(result.agent?.executorId).toBe(expectedExecutor)
  const main = await f.rpc.call('space.mote.dialogue.read', { target: request.moteMain!.target })
  expect(main.main.current).toMatchObject({ sessionId: result.agent!.agentSessionId, tabId: result.to!.tabId, regionId: result.to!.regionId })
  const setup = await f.rpc.call('space.mote.dialogue.setup.inspect', { target: request.moteMain!.target, creation: { hostId: 'local', operationId: request.operationId } })
  expect(setup).toMatchObject({ initialTakeover: true, binding: 'confirmed', record: { requestId: request.operationId } })
  if (mode === 'lost-write-reply') {
    expect(setup.bindingObserved).toMatchObject({ kind: 'preferences' })
    expect(save).toHaveBeenCalledOnce()
  } else expect(setup.bindingReceipt?.status).toBe('saved')
  expect(setup.record).not.toHaveProperty('takeoverContent')
  expect(setup.record).not.toHaveProperty('takeoverSourceAgentMuxNote')
  expect(await readFile(join(f.directory, 'MOTE.md'), 'utf8')).toContain(`executorId: ${expectedExecutor}`)
  await expectTakeoverInput(request.operationId, 'initialize')
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
  expect(await f.rpc.call('agent.open', request)).toMatchObject({ outcome: 'opened', agent: { agentSessionId: result.agent!.agentSessionId } })
  expect(f.started).toHaveLength(1)
  if (mode === 'confirmed' && request.content.kind === 'takeover-agent') {
    const sourcePath = join(f.root, 'original-source.json'), mainPath = join(f.root, 'original-main.json')
    await writeFile(sourcePath, JSON.stringify(request.content.source))
    await writeFile(mainPath, JSON.stringify(request.moteMain))
    const cli = await runSourceObjectCli(['--endpoint', 'unix:' + f.endpointPath, 'agent', 'open', '--executor', request.content.executorId,
      '--takeover-source', sourcePath, '--mote-main', mainPath, '--operation-id', request.operationId, '--space', request.destination.spaceId!,
      '--zone', request.destination.zoneId!, '--new-tab', '--display-workspace', request.destination.displayWorkspaceId!, '--group', request.destination.groupId!],
    objectCliEnvironment(f.root))
    expect(cli.code, cli.stderr || cli.stdout).toBe(0)
    expect(JSON.parse(cli.stdout).result).toMatchObject({ outcome: 'opened', agent: { agentSessionId: result.agent!.agentSessionId } })
    expect(f.started).toHaveLength(1)
  }
})

it('the actual shared picker sends typed Takeover through SDK/Core/Host, with the destination directory independent of its source', async () => {
  const saved = (await f.spatial.read())!
  saved.graph.layouts['project-b'] = createWorkspaceLayout('target-group')
  const current = await f.spatial.commit({ expectedRevision: saved.revision, graph: saved.graph })
  vi.mocked(storeModule.currentCoreSpatialGraph).mockReturnValue(current.graph)
  useAppStore.setState({ layouts: current.graph.layouts })
  const { organization: _selected, ...regionSource } = source
  await dom.render(<SessionTakeoverSurface source={regionSource} active onClose={() => {}} />)
  const page = document.querySelector('[aria-label="Take over this work"]')!
  expect(page.querySelector('h2')?.textContent).toBe('Take over this work')
  expect(page.querySelector('.session-takeover__origin')?.textContent).toContain(source.label)
  expect(page.querySelector('img.session-takeover__banner')?.getAttribute('src')).toBe(resolveBrandHero('derived', undefined).art)
  expect(page.querySelector('[aria-label="Takeover destination"]')?.getAttribute('data-appearance')).toBe('identity')
  expect(page.querySelector('[aria-label="Takeover display location"]')?.getAttribute('data-appearance')).toBe('identity')
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  const nature = () => page.querySelector('.session-takeover__route [role="status"]')?.textContent
  await vi.waitFor(() => expect(nature()).toBe('Takeover'))
  await chooseDestination(f.b.spaceId)
  await vi.waitFor(() => expect(nature()).toBe('Transfer'))
  expect(api.spatial.owner).toHaveBeenCalledTimes(1)
  expect(api.spatial.read).not.toHaveBeenCalled()
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(Object.keys(useAppStore.getState().agentOperations)).toHaveLength(1))
  const operation = retained()
  await vi.waitFor(() => expect(useAppStore.getState().agentOperations[JSON.stringify(['local', f.source.agentSessionId, 'takeover', operation.operationId])]?.phase).toBe('succeeded'), { timeout: 5000 })
  expect(api.spatial.openAgent).toHaveBeenCalledOnce()
  expect(vi.mocked(api.spatial.openAgent).mock.calls[0]![0].destination).toMatchObject({
    zoneId: f.b.zoneId, spaceId: f.b.spaceId, displayWorkspaceId: 'project-b', groupId: 'target-group'
  })
  expect(retained().report?.to).toMatchObject({ displayWorkspaceId: 'project-b', groupId: 'target-group' })
  expect(vi.mocked(api.spatial.openAgent).mock.calls[0]![0].content).toMatchObject({ kind: 'takeover-agent', executorId: 'codex', source: { agentSessionId: f.source.agentSessionId, expectedRun: f.source.run } })
  expect(vi.mocked(api.spatial.openAgent).mock.calls[0]![0].content).not.toHaveProperty('prompt')
  expect(f.started).toHaveLength(1); expect(f.started[0].cwd).toBe(f.directory)
  expect(retained().report?.agent?.takeover?.nature).toBe('transfer')
  await expectTakeoverInput(operation.operationId, 'ordinary')
  expect(useAppStore.getState().executeControl).not.toHaveBeenCalled()
  expect(useAppStore.getState().sessions).toEqual([original]); expect(dom.draft(original.id)).toBe('Keep the unsent original.')
  const graph = (await f.spatial.read())!.graph
  expect(graph.regions.find(region => region.regionId === 'original-region')?.agentSessionId).toBe(f.source.agentSessionId)
  expect(graph.resources['region:original-region']).toMatchObject({ draft: 'Keep the unsent original.' })
})

it.each(['exited', 'interrupted'] as const)('starts one explicit successor when the earlier Takeover first Run is %s', async state => {
  const nativeStatus = f.inner.kernel.status.getMockImplementation()
  const end = state === 'exited' ? { type: 'exited', code: 13, signal: null } : { type: 'interrupted', reason: 'daemon_restart' }
  f.inner.kernel.status.mockImplementation(async (runId: string) => {
    const run = await nativeStatus(runId)
    return runId === 'fixture-run-0' ? { ...run, state: end } : run
  })
  const originalDestination = destination()
  const start = async () => act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  const optIn = async () => act(async () => {
    for (const option of document.querySelectorAll<HTMLInputElement>('.session-takeover__handoff-options input')) option.click()
  })
  const button = (label: string) => [...document.querySelectorAll('button')].find(element => element.textContent?.trim() === label)
  const expectSuccessorChoice = () => vi.waitFor(() => expect(button('Start another Takeover'), document.querySelector('.session-takeover')?.textContent).toBeDefined(), { timeout: 8000 })
  const reopen = async (key: string) => dom.render(<SessionTakeoverSurface key={key} source={{ ...source, destination: originalDestination }} active onClose={() => {}} />)
  await reopen('first')
  if (state === 'interrupted') await optIn()
  await start()
  await expectSuccessorChoice()
  expect(document.body.textContent).toContain('Whether the previous Agent received the handoff is unconfirmed.')
  expect(button('Open exited Agent')).toBeDefined()
  const first = retained()
  if (state === 'interrupted') expect(first.report?.agent?.takeover?.source).toEqual(expect.objectContaining({ closeOperationId: expect.any(String), automationOperationId: expect.any(String) }))
  expect(first.report?.agent?.takeoverRecipient).toMatchObject({ run: { runId: 'fixture-run-0', state }, initialInput: 'launch-carried', nativeIdentity: 'unconfirmed' })
  expect(f.started).toHaveLength(1)
  await act(async () => button('Check original attempt')!.click())
  await vi.waitFor(() => expect(button('Start another Takeover')?.disabled).toBe(false), { timeout: 8000 })
  expect(api.spatial.openAgent).toHaveBeenCalledTimes(1)
  await act(async () => button('Start another Takeover')!.click())
  expect(api.spatial.openAgent).toHaveBeenCalledTimes(1)
  await start()
  await vi.waitFor(() => expect(retainedOperations().some(item => item.operationId !== first.operationId && item.phase === 'succeeded')).toBe(true), { timeout: 8000 })
  const successor = retainedOperations().find(item => item.operationId !== first.operationId)!
  expect(successor.takeoverSource.coreRequest).not.toHaveProperty('moteMain')
  expect(successor.report?.agent?.takeover?.source).toMatchObject({ agentSessionId: f.source.agentSessionId, run: f.source.run })
  expect(successor.report?.agent?.takeover?.source).not.toHaveProperty('closeOperationId')
  expect(successor.report?.agent?.takeover?.source).not.toHaveProperty('automationOperationId')
  expect(successor.report?.agent?.agentSessionId).not.toBe(first.report?.agent?.agentSessionId)
  expect(f.started).toHaveLength(2)
  // Reopen with no local operation cache; Core still owns both existing creation IDs.
  await act(async () => useAppStore.setState({ agentOperations: {} }))
  await reopen('reopened')
  if (state === 'interrupted') await optIn()
  await start()
  await expectSuccessorChoice()
  await act(async () => button('Start another Takeover')!.click())
  await start()
  await vi.waitFor(() => expect(retainedOperations().find(item => item.operationId === successor.operationId)?.report?.agent?.agentSessionId).toBe(successor.report?.agent?.agentSessionId), { timeout: 8000 })
  expect(f.started).toHaveLength(2)
  expect(api.spatial.openAgent).toHaveBeenCalledTimes(2)
  expect(dom.draft(original.id)).toBe('Keep the unsent original.')
  expect((await f.client.readAgentSession(first.report!.agent!.agentSessionId))?.run.runId).toBe('fixture-run-0')
  expect((await f.spatial.read())!.graph.regions.filter(region => region.kind === 'agent').map(region => region.agentSessionId)).toEqual(expect.arrayContaining([
    f.source.agentSessionId, first.report?.agent?.agentSessionId, successor.report?.agent?.agentSessionId,
  ]))
})

it('shows the Takeover nature as unconfirmed when its preview read fails and still submits the exact choice', async () => {
  vi.mocked(api.spatial.owner).mockRejectedValueOnce(new Error('Original preview observation unavailable'))
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  await chooseDestination(f.b.spaceId)
  const page = dom.container.querySelector('[aria-label="Take over this work"]')!
  expect(page.querySelector('.session-takeover__route [role="status"]')?.textContent).toBe('Nature unconfirmed')
  expect(api.spatial.owner).toHaveBeenCalledTimes(1)
  expect(api.spatial.read).not.toHaveBeenCalled()
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  const executor = page.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!
  expect(executor.disabled).toBe(false)
  await act(async () => executor.click())
  await vi.waitFor(() => expect(retained().phase, JSON.stringify(retained())).toBe('succeeded'), { timeout: 10000 })
  expect(vi.mocked(api.spatial.openAgent).mock.calls[0]![0].destination).toMatchObject({ spaceId: f.b.spaceId, zoneId: f.b.zoneId })
  expect(retained().report?.agent?.takeover?.nature).toBe('transfer')
  expect(f.started.map(agent => agent.cwd)).toEqual([f.directory])
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
}, 15000)

it('updates the open Takeover nature when Core publishes a changed organization binding without changing the choice', async () => {
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  await chooseDestination(f.b.spaceId)
  const route = dom.container.querySelector('.session-takeover__route')!
  const destination = route.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!
  const selected = destination.dataset.value
  const nature = () => route.querySelector('[role="status"]')?.textContent
  await vi.waitFor(() => expect(nature()).toBe('Transfer'))

  const previous = (await f.spatial.read())!, withoutMembership = structuredClone(previous.graph)
  withoutMembership.bindings = withoutMembership.bindings.filter(binding => binding.zoneId !== f.b.zoneId)
  const changed = await f.spatial.commit({ expectedRevision: previous.revision, graph: withoutMembership })
  // The accepted graph can change when the renderer's displayed tabs/layouts don't.
  const notifyAcceptedGraph = async (accepted: typeof changed) => {
    vi.mocked(storeModule.currentCoreSpatialGraph).mockReturnValue(accepted.graph)
    await act(async () => useAppStore.setState({ nameAuthorityRevision: accepted.revision }))
  }
  await notifyAcceptedGraph(changed)
  expect(nature()).toBe('Nature unconfirmed')
  expect(destination.dataset.value).toBe(selected)
  expect(dom.container.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')?.disabled).toBe(false)

  const restored = await f.spatial.commit({ expectedRevision: changed.revision, graph: previous.graph })
  await notifyAcceptedGraph(restored)
  expect(nature()).toBe('Transfer')
  expect(destination.dataset.value).toBe(selected)
  expect(api.spatial.owner).toHaveBeenCalledTimes(1)
  expect(api.spatial.read).not.toHaveBeenCalled()
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
})

it('an unsupported SSH directory stays visible without disabling a local Takeover', async () => {
  const state = useAppStore.getState(), config = state.config!
  const ssh = { id: 'ssh-target', kind: 'ssh' as const, hostname: 'fixture.invalid', label: 'SSH target' }
  useAppStore.setState({ config: { ...config, hosts: [...config.hosts, ssh],
    workspaces: config.workspaces.map(workspace => workspace.id === 'project-b' ? { ...workspace, hostId: ssh.id } : workspace) } })
  const current = useAppStore.getState(), catalogue = spatialCatalog(current, []), remoteZones = catalogue.zones.filter(zone => zone.hostId === ssh.id)
  expect(remoteZones).toHaveLength(1)
  const remote = agentNewTabDestinations(catalogue, current.layouts).find(item => item.destination.zoneId === remoteZones[0]!.zoneId)!
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  await chooseDestination(remote.destination.spaceId!)
  expect(document.querySelector('[aria-label="Take over this work"]')?.textContent).toContain('cannot start in the selected directory on another device')
  expect(document.querySelector('.agent-pick')).toBeNull()
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  expect(retainedOperations()).toHaveLength(0)
  await chooseDestination(f.a.spaceId)
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(retained().phase).toBe('succeeded'), { timeout: 5000 })
  expect(f.started).toHaveLength(1)
  expect(f.started[0]!.cwd).toBe(f.source.workspacePath)
  expect(dom.draft(original.id)).toBe('Keep the unsent original.')
})

it.each(['destination', 'Executor'] as const)('the original Host pre-admission refusal survives IPC and permits an in-place %s change', async change => {
  const ownerState = (await f.spatial.read())!, graph = ownerState.graph
  graph.zones.find(zone => zone.zoneId === f.b.zoneId)!.hostId = 'new-ssh-target'
  await f.spatial.commit({ expectedRevision: ownerState.revision, graph })
  let originalRefusal: unknown
  vi.mocked(api.spatial.openAgent).mockImplementationOnce(async input => {
    const result = structuredClone(await ipcResult(() => f.rpc.call('agent.open', JSON.parse(JSON.stringify(input)))))
    originalRefusal = result
    return unwrapIpcResult(result)
  })
  // Renderer still sees the formerly local target. The actual Host decides whether this command could be admitted.
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  await chooseDestination(f.b.spaceId)
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(retained().phase).toBe('failed'))
  expect(originalRefusal).toMatchObject({ ok: false, error: { creationFailure: { operationId: retained().operationId, disposition: 'not_applied' } } })
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')?.disabled).toBe(false)
  expect(document.querySelector('.session-takeover__issue')?.textContent).not.toContain('Check again')
  expect(f.started).toHaveLength(0)
  let nextExecutor = 'codex'
  if (change === 'Executor') {
    const repaired = (await f.spatial.read())!
    repaired.graph.zones.find(zone => zone.zoneId === f.b.zoneId)!.hostId = 'local'
    await f.spatial.commit({ expectedRevision: repaired.revision, graph: repaired.graph })
    nextExecutor = 'alternate'
    const alternate = { ...useAppStore.getState().config!.executors.codex!, label: 'Alternate Executor' }
    await f.inner.hostExecutorOwner!.configure({ executorId: nextExecutor, config: alternate })
    await act(async () => useAppStore.setState(state => ({
      config: { ...state.config!, executors: { ...state.config!.executors, [nextExecutor]: alternate } }
    })))
  } else {
    await chooseDestination(f.a.spaceId)
  }
  await act(async () => document.querySelector<HTMLButtonElement>(`button.agent-pick[data-executor-id="${nextExecutor}"]`)!.click())
  await vi.waitFor(() => expect(retainedOperations().map(item => item.phase).sort()).toEqual(['failed', 'succeeded']), { timeout: 5000 })
  expect(vi.mocked(api.spatial.openAgent).mock.lastCall?.[0]).toMatchObject({ content: { executorId: nextExecutor },
    destination: { spaceId: change === 'Executor' ? f.b.spaceId : f.a.spaceId } })
  expect(f.started).toHaveLength(1)
  expect(dom.draft(original.id)).toBe('Keep the unsent original.')
})

it.each(['another creation', 'invalid receipt', 'unknown disposition', 'local save error'] as const)('a refusal with %s cannot release the exact frozen Takeover', async mode => {
  vi.mocked(api.spatial.openAgent).mockImplementationOnce(async input => {
    const creationFailure = { operationId: mode === 'another creation' ? 'another-operation' : input.operationId,
      disposition: mode === 'unknown disposition' ? 'unknown' : 'not_applied', ...(mode === 'invalid receipt' ? { extra: true } : {}) }
    const error = Object.assign(new Error('The original creation is unconfirmed.'), { creationFailure })
    return unwrapIpcResult(structuredClone(await ipcResult(() => { throw error })))
  })
  if (mode === 'local save error') {
    vi.mocked(storeModule.checkpointAgentOperations).mockImplementationOnce(async () => {
      const request = retained().takeoverSource.coreRequest!
      throw Object.assign(new Error('The local save did not complete.'), {
        creationFailure: { operationId: request.operationId, disposition: 'not_applied' }
      })
    })
  }
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  await chooseDestination(f.b.spaceId)
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(retained().phase).toBe('unconfirmed'))
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')?.disabled).toBe(true)
  expect(retained().takeoverSource.coreRequest?.destination.spaceId).toBe(f.b.spaceId)
  if (mode === 'local save error') expect(api.spatial.openAgent).not.toHaveBeenCalled()
  expect(f.started).toHaveLength(0)
  expect(dom.draft(original.id)).toBe('Keep the unsent original.')
})

it('restores only the exact refusal and clears it when the same choice has a new unknown dispatch', async () => {
  const state = useAppStore.getState()
  const originalTarget = agentNewTabDestinations(spatialCatalog(state, []), state.layouts)
    .find(item => item.destination.spaceId === f.a.spaceId)!.destination
  vi.mocked(api.spatial.openAgent).mockImplementationOnce(async input => {
    await f.rpc.call('agent.open', input)
    throw Error('The independent original request lost its reply.')
  })
  await expect(takeOverSession({ ...source, destination: originalTarget }, 'codex', () => true)).rejects.toThrow('independent original request')
  const unrelated = retained()
  const ownerState = (await f.spatial.read())!, graph = ownerState.graph
  graph.zones.find(zone => zone.zoneId === f.b.zoneId)!.hostId = 'changed-route'
  await f.spatial.commit({ expectedRevision: ownerState.revision, graph })
  vi.mocked(api.spatial.openAgent).mockImplementationOnce(async input => {
    return unwrapIpcResult(structuredClone(await ipcResult(() => f.rpc.call('agent.open', input))))
  })
  await dom.render(<SessionTakeoverSurface key="first" source={source} active onClose={() => {}} />)
  await chooseDestination(f.b.spaceId)
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  const readRefused = () => retainedOperations().find(item => item.operationId !== unrelated.operationId)
  await vi.waitFor(() => expect(readRefused()?.phase).toBe('failed'))
  const refused = readRefused()!
  expect(refused.creationFailure).toEqual({ operationId: refused.operationId, disposition: 'not_applied' })
  expect(refused.takeoverSource.coreRequest).toMatchObject({ destination: { spaceId: f.b.spaceId }, content: { executorId: 'codex' } })
  const { creationFailure: _missingInOldRecord, ...legacyFailure } = refused
  expect(restoredAgentOperations({ legacyFailure }).legacyFailure?.phase).toBe('unconfirmed')

  await act(async () => useAppStore.setState({ agentOperations: restoredAgentOperations(JSON.parse(JSON.stringify(persistedAgentOperations(useAppStore.getState().agentOperations)))) }))
  await dom.render(<SessionTakeoverSurface key="restored" source={source} active onClose={() => {}} />)
  expect(readRefused()?.phase).toBe('failed')
  expect(dom.container.querySelector('.session-takeover__retained summary')?.textContent).toContain('· 1')
  const otherAfterRestoration = retainedOperations().find(item => item.operationId === unrelated.operationId)
  expect(otherAfterRestoration?.takeoverSource.coreRequest).toEqual(unrelated.takeoverSource.coreRequest)
  const { inspectAgentOperation } = await import('../src/renderer/src/lib/agent-operation-feedback')
  await act(async () => { await inspectAgentOperation(refused) })
  expect(readRefused()).toMatchObject({ phase: 'failed', creationFailure: refused.creationFailure })

  const repaired = (await f.spatial.read())!
  repaired.graph.zones.find(zone => zone.zoneId === f.b.zoneId)!.hostId = 'local'
  await f.spatial.commit({ expectedRevision: repaired.revision, graph: repaired.graph })
  vi.mocked(api.spatial.openAgent).mockImplementationOnce(async input => {
    expect(readRefused()?.creationFailure).toBeUndefined()
    await f.rpc.call('agent.open', input)
    throw Error('This later attempt was admitted but its reply was lost.')
  })
  await chooseDestination(f.b.spaceId)
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(readRefused()?.phase).toBe('unconfirmed'))
  expect(readRefused()?.creationFailure).toBeUndefined()
  expect(readRefused()?.canContinue).toBeUndefined()
  expect(document.querySelector('.session-takeover__issue')?.textContent).toContain('Check again')
  expect(vi.mocked(api.spatial.openAgent).mock.lastCall?.[0]).toEqual(refused.takeoverSource.coreRequest)
  expect(retainedOperations().find(item => item.operationId === unrelated.operationId)).toBe(otherAfterRestoration)
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')?.disabled).toBe(true)
  expect(f.started).toHaveLength(2)
  expect(dom.draft(original.id)).toBe('Keep the unsent original.')
})
it.each(['left', 'up'] as const)('uses visual Group order after a %s split, searches same-named locations, and keeps the chosen resource', async direction => {
  const saved = (await f.spatial.read())!, graph = saved.graph
  graph.tabs.push({ tabId: 'nearby-tab', workspaceId: 'project-a', zoneId: f.a.zoneId, name: null, regionIds: ['nearby-region'] })
  graph.regions.push({ tabId: 'nearby-tab', regionId: 'nearby-region', kind: 'launcher', agentSessionId: null, runId: null, execution: null })
  graph.tabLayouts['nearby-tab'] = createWorkbenchViewLayout('nearby-region')
  graph.layouts['project-a'] = moveTabToNewGroup(createWorkspaceLayout('original-group', ['original-tab', 'nearby-tab']),
    'nearby-tab', 'original-group', 'original-group', direction, 'earlier-group')
  graph.layouts['project-b'] = createWorkspaceLayout('other-project-group')
  const current = (await f.spatial.commit({ expectedRevision: saved.revision, graph })).graph
  vi.mocked(storeModule.currentCoreSpatialGraph).mockReturnValue(current)
  useAppStore.setState(state => ({ layouts: current.layouts, config: { ...state.config!,
    workspaces: state.config!.workspaces.map(workspace => ({ ...workspace, name: 'Same Project' })) } }))
  const close = vi.fn()
  await dom.render(<SessionTakeoverSurface source={source} active onClose={close} />)
  await chooseDestination(f.b.spaceId)
  const placement = dom.container.querySelector<HTMLButtonElement>('button[aria-label="Takeover display location"]')!
  expect(placement).toBeInstanceOf(HTMLButtonElement)
  expect(placement.disabled).toBe(false)
  const openLocations = async () => {
    await act(async () => placement.click())
    return document.querySelector<HTMLElement>('.selection-field__menu[aria-label="Takeover display location"]')!
  }
  await act(async () => placement.focus())
  const firstMenu = await openLocations()
  const keyboard = (node: HTMLElement, key: string) => act(async () => { node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  expect(placement.dataset.value).toBe(JSON.stringify(['project-b', 'other-project-group']))
  expect([...firstMenu.querySelectorAll<HTMLElement>('[role="option"]')].map(row => row.dataset.value)).toEqual([placement.dataset.value])
  await showAllProjects()
  expect(firstMenu.querySelectorAll('[role="option"]')).toHaveLength(3)
  const allMatches = [...firstMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].filter(row => row.textContent?.includes('Same Project · Group 1'))
  expect(allMatches).toHaveLength(2)
  expect(allMatches.map(row => row.querySelector('small')?.textContent)).toEqual([
    expect.stringContaining(f.source.workspacePath), expect.stringContaining(f.directory)
  ])
  const escape = firstMenu.querySelector<HTMLInputElement>('input')!
  expect(escape).not.toBeNull()
  await keyboard(escape, 'Escape')
  await vi.waitFor(() => expect(document.activeElement).toBe(placement))
  expect(firstMenu.isConnected).toBe(false)
  expect(close).not.toHaveBeenCalled()

  const menu = await openLocations()
  await showAllProjects()
  const search = menu.querySelector<HTMLInputElement>('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, f.directory)
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect([...menu.querySelectorAll('[role="option"]')].map(row => row.textContent)).toEqual([expect.stringContaining(f.directory)])
  await keyboard(search, 'Escape')
  await vi.waitFor(() => expect(document.activeElement).toBe(placement))
  const allLocations = await openLocations()
  await showAllProjects()
  await keyboard(allLocations.querySelector<HTMLInputElement>('input')!, 'ArrowDown')
  const selected = document.activeElement as HTMLButtonElement
  expect(selected.textContent).toContain('Same Project · Group 1')
  await keyboard(selected, 'Enter')
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  await dom.click('button.agent-pick[data-executor-id="codex"]')
  await vi.waitFor(() => expect(retained().phase, JSON.stringify(retained())).toBe('succeeded'), { timeout: 10000 })
  expect(vi.mocked(api.spatial.openAgent).mock.calls[0]![0].destination).toMatchObject({
    displayWorkspaceId: 'project-a', groupId: 'earlier-group', spaceId: f.b.spaceId, zoneId: f.b.zoneId
  })
  expect(retained().report?.to).toMatchObject({ displayWorkspaceId: 'project-a', groupId: 'earlier-group' })
  expect(f.started.map(agent => agent.cwd)).toEqual([f.directory])
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
  expect(dom.draft(original.id)).toBe('Keep the unsent original.')
}, 15000)
it('takes over a saved source without a Region and follows the exact Core result', async () => {
  const other = { ...composerSession(f.source.agentSessionId), hostId: 'other-host' }
  other.control = { ...other.control, hostId: 'other-host' }
  useAppStore.setState({ sessions: [other] })
  const receiver = 'takeover-renderer-alias'
  vi.mocked(useAppStore.getState().refreshSpatialState).mockImplementation(async () => {
    const graph = (await f.spatial.read())!.graph
    vi.mocked(storeModule.currentCoreSpatialGraph).mockReturnValue(graph)
    const created = graph.regions.find(region => region.regionId !== 'original-region')!
    const tab = createWorkbenchTab(created.tabId, { kind: 'agent', phase: 'attached',
      workspaceId: 'project-b', regionId: created.regionId, sessionId: receiver })
    useAppStore.setState(state => ({ tabs: { ...state.tabs, [tab.id]: tab }, layouts: graph.layouts }))
  })
  const activate = vi.spyOn(useAppStore.getState(), 'activateTab').mockImplementation(() => {})
  const focus = vi.spyOn(useAppStore.getState(), 'focusRegion').mockImplementation(() => {})
  const saved: TakeoverSource = { kind: 'saved', agentSessionId: f.source.agentSessionId, hostId: 'local',
    cwd: f.source.workspacePath, executorId: 'codex', label: 'Saved original work', diagnostic: '', origin: {} }
  await dom.render(<SessionTakeoverSurface source={saved} active onClose={() => {}} />)
  expect(document.querySelector('[aria-label="Take over this work"] .session-takeover__notice')?.textContent).toBe('Choose where to show the new Agent.')
  expect(document.querySelector('[aria-label="Takeover destination"]')).toBeNull()
  const display = document.querySelector<HTMLButtonElement>('[aria-label="Takeover display location"]')!
  await act(async () => display.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  const group = [...document.querySelectorAll<HTMLElement>('[role="option"][data-value]')]
    .find(item => item.dataset.value === JSON.stringify(['project-a', 'original-group']))
  expect(group).toBeDefined()
  await act(async () => group!.click())
  await chooseDestination(f.b.spaceId)
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(retained().phase).toBe('succeeded'), { timeout: 5000 })
  expect(api.spatial.openAgent).toHaveBeenCalledOnce()
  const content = vi.mocked(api.spatial.openAgent).mock.calls[0]![0].content
  expect(content).toMatchObject({ kind: 'takeover-agent', source: { hostId: 'local', agentSessionId: f.source.agentSessionId } })
  expect(content).not.toHaveProperty('source.expectedRun')
  const result = retained().report!.to!
  await vi.waitFor(() => expect(activate).toHaveBeenCalledWith(result.displayWorkspaceId, result.groupId, result.tabId))
  expect(focus).toHaveBeenCalledWith(result.displayWorkspaceId, result.tabId, result.regionId, 'pointer', result.groupId)
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
  expect(dom.draft(original.id)).toBe('Keep the unsent original.')
})
it('does not preselect a target Executor with the same ID on a different Host', async () => {
  await makeClub()
  await dom.render(<SessionTakeoverSurface source={{ ...source, hostId: 'source-host', destinationKind: 'club' }} active onClose={() => {}} />)
  const executor = document.querySelector<HTMLButtonElement>('[aria-label="New Mote Executor"]')!
  expect(executor.dataset.value).toBeUndefined()
  expect(executor.textContent).toContain('Choose an Executor')
  expect(executor.parentElement?.textContent).not.toContain('From current Agent')
  const create = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Create Mote and take over')!
  expect(create().disabled).toBe(true)
  await act(async () => executor.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[role="option"][data-value="codex"]')!.click())
  expect(create().disabled).toBe(false)
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
})

it('keeps the exact original new-Mote preparation when a Main is configured before the first receiver', async () => {
  const config = useAppStore.getState().config!
  const scratch = { ...config.workspaces[1]!, id: SCRATCH_WORKSPACE_ID, path: join(f.root, 'scratch'), name: 'Motes' }
  useAppStore.setState({ config: { ...config, workspaces: [config.workspaces[0]!, scratch] } })
  vi.spyOn(api.scratch, 'readTopic').mockResolvedValue(null)
  vi.spyOn(api.scratch, 'ensureMote').mockImplementation(async (_workspace, topicId) => (await makeClub(topicId)).topic)
  vi.spyOn(storeModule, 'checkpointSpatialWorkbench').mockResolvedValue(undefined)
  const existing = '---\nversion: 1\ndefaults:\n  conversation: { hostId: local, sessionId: existing-main, displayWorkspaceId: project-a, groupId: original-group, tabId: existing-tab, regionId: existing-region }\n---\n'
  vi.mocked(api.motePreferences.read).mockImplementationOnce(async input => {
    await writeFile(join(f.directory, 'MOTE.md'), existing)
    return f.rpc.call('space.mote.preferences.read', input)
  })
  await dom.render(<SessionTakeoverSurface source={{ ...source, destinationKind: 'club' }} active onClose={() => {}} />)
  await stageButton('Create Mote and take over')
  await vi.waitFor(() => expect(document.body.textContent).toContain('This Mote already has a Main'))
  expect(f.started).toHaveLength(0)
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  expect(retained().takeoverSource.clubPreparation?.launch?.executorId).toBe('codex')
  expect(retained().takeoverSource.coreRequest).toBeUndefined()
  expect(document.querySelector('[data-promotion-complete]')).toBeNull()
  expect(await readFile(join(f.directory, 'MOTE.md'), 'utf8')).toBe(existing)
})

it('selects a remote Mote for review, explains dispatch availability and leaves the local route open', async () => {
  const { scratch, topic } = await makeClub()
  const state = useAppStore.getState()
  const binding = state.spaceZoneBindings[f.b.zoneId]!
  useAppStore.setState({
    spaceZoneBindings: { ...state.spaceZoneBindings, [f.b.zoneId]: { ...binding, resource: {
      kind: 'home', hostId: 'other-device', directoryPath: '/work/shared-mote', branch: null,
    } } },
    scratchTopicSnapshots: { ...state.scratchTopicSnapshots, [scratch.id]: { ...state.scratchTopicSnapshots[scratch.id]!,
      topics: [{ ...topic, readError: 'SOUL.md is temporarily unavailable' }],
    } },
  })
  await dom.render(<SessionTakeoverSurface source={{ ...source, destinationKind: 'club' }} active onClose={() => {}} />)
  await chooseDestination(f.b.spaceId)
  expect(document.body.textContent).toContain('This Mote is on another device')
  expect(document.body.textContent).not.toContain('Continue this work in a new Thread.')
  expect(document.querySelector('button.agent-pick')).toBeNull()
  await stageButton('Clear Mote selection')
  expect(document.querySelector('[aria-label="New Mote Executor"]')?.getAttribute('data-value')).toBe('codex')
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  expect(f.started).toHaveLength(0)
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
})

it('Promotion uses the same stage, never picks the first Mote, and the original owner creates a new Thread', async () => {
  await makeClub()
  const activate = vi.spyOn(useAppStore.getState(), 'activateTab').mockImplementation(() => {})
  const focus = vi.spyOn(useAppStore.getState(), 'focusRegion').mockImplementation(() => {})
  vi.mocked(useAppStore.getState().refreshSpatialState).mockImplementation(async () => {
    const graph = (await f.spatial.read())!.graph
    vi.mocked(storeModule.currentCoreSpatialGraph).mockReturnValue(graph)
    const created = graph.regions.find(region => region.regionId !== 'original-region')!
    const tab = createWorkbenchTab(created.tabId, { kind: 'agent', phase: 'attached',
      workspaceId: 'project-a', regionId: created.regionId, sessionId: created.agentSessionId! })
    useAppStore.setState(state => ({ tabs: { ...state.tabs, [tab.id]: tab }, layouts: graph.layouts }))
  })
  useAppStore.setState({ spaceObjectIcons: { [f.b.spaceId]: { ...DEFAULT_MOTE_FACE, palette: 'rose' } } })
  await dom.render(<><section data-original-agent-region><SessionTakeoverSurface source={{ ...source, destinationKind: 'club' }} active onClose={() => {}} /></section><button data-neighbor>Neighboring work</button></>)
  const promotion = document.querySelector('section[aria-label="Agent Promotion"]')!
  expect(promotion.parentElement).toBe(dom.container.querySelector('[data-original-agent-region]'))
  expect(dom.container.querySelector('[data-neighbor]')?.closest('[inert]')).toBeNull()
  expect([...promotion.querySelectorAll('h3')].map(heading => heading.textContent)).toEqual(['Join an existing Mote', 'Start a new Mote'])
  expect(promotion.querySelector('h2')?.textContent).toBe('Continue in a Mote.')
  expect(promotion.querySelector('img[alt=""]')?.getAttribute('src') ?? '').toContain('agent-promotion-jade.jpg')
  expect(document.querySelector('[aria-label="Takeover destination"]')?.textContent).toContain('Choose an existing Mote')
  expect(document.querySelector('button.agent-pick[data-executor-id]')).toBeNull()
  expect(f.started).toHaveLength(0)
  await chooseDestination(f.b.spaceId)
  expect(document.querySelector('[aria-label="Takeover destination"] [data-space-icon-source="face"]')).not.toBeNull()
  await stageButton('Clear Mote selection')
  expect(promotion.textContent).toContain('Start a new Mote')
  expect(document.querySelector('[aria-label="New Mote Executor"]')?.getAttribute('data-value')).toBe('codex')
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  await chooseDestination(f.b.spaceId)
  expect(promotion.textContent).toContain('Choose an Executor to start the Thread’s new Agent.')
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(retained().phase, JSON.stringify(retained())).toBe('succeeded'), { timeout: 10000 })
  expect(document.querySelector('[data-promotion-complete] h2')?.textContent).toBe('The work continues.')
  expect(focus).not.toHaveBeenCalled()
  expect(retained().report?.agent?.takeover?.nature).toBe('promotion')
  await expectTakeoverInput(retained().operationId, 'integrate')
  const target = retained().report!.to!
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id !== original.id) })))
  await stageButton('Open new Thread')
  expect(activate).toHaveBeenCalledWith(target.displayWorkspaceId, target.groupId, target.tabId)
  expect(focus).toHaveBeenCalledWith(target.displayWorkspaceId, target.tabId, target.regionId, 'pointer', target.groupId)
  expect(retained().report?.agent?.agentSessionId).not.toBe(f.source.agentSessionId)
  expect(await f.spatial.readSpaceAgentMembership({ spaceId: f.b.spaceId, hostId: 'local', agentSessionId: retained().report!.agent!.agentSessionId })).toMatchObject({ member: true })
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
})

it('an unconfirmed Takeover source organization preserves the original task without a new Mote consolidation request', async () => {
  await makeClub()
  const operationId = 'unknown-organization-to-mote'
  const result = await f.rpc.call('agent.open', { operationId, focus: false,
    destination: { spaceId: f.b.spaceId, zoneId: f.b.zoneId, newTab: true },
    content: { kind: 'takeover-agent', executorId: 'codex', source: { hostId: 'local',
      agentSessionId: f.source.agentSessionId, expectedRun: f.source.run, organization: null } } })
  expect(result).toMatchObject({ outcome: 'opened', agent: { takeover: { nature: null } } })
  await expectTakeoverInput(operationId, 'ordinary')
})

it('archived Motes leave the Promotion chooser and a new exact destination becomes available after restore', async () => {
  const { contents, scratch, topic } = await makeClub()
  const object = f.b.spaceId, originalArchive = topic.moteArchive
  if (!originalArchive || originalArchive.state !== 'active') throw Error('Expected the original Host to confirm an active Mote')
  const archived = await contents.setMoteArchived(scratch, topic.id, true, object, originalArchive.version)
  async function observe(moteArchive: NonNullable<typeof topic.moteArchive>) {
    await act(async () => useAppStore.setState(state => ({
      scratchTopicSnapshots: { ...state.scratchTopicSnapshots, [scratch.id]: { ...state.scratchTopicSnapshots[scratch.id]!,
        topics: [{ ...topic, moteArchive }], revision: state.scratchTopicSnapshots[scratch.id]!.revision + 1 } },
    })))
  }
  const intent: TakeoverSource = { ...source, destinationKind: 'club' }
  await observe(archived)
  await dom.render(<SessionTakeoverSurface source={intent} active onClose={() => {}} />)
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!
  const visibleOptions = () => [...document.querySelectorAll<HTMLElement>('[role="option"][data-value]')]
  await act(async () => trigger.click())
  expect(document.querySelector('.selection-field__menu[data-appearance="identity"]')).not.toBeNull()
  expect(visibleOptions()).toHaveLength(0)
  const state = useAppStore.getState()
  const exact = agentNewTabDestinations(spatialCatalog(state, [topic]), state.layouts, undefined,
    { displayWorkspaceId: 'project-a', groupId: 'original-group' }).find(item => item.destination.spaceId === object)!

  // A previously opened chooser can observe an older receipt. Submit through
  // the real stage and Host, then recover only the rejected draft.
  await observe(originalArchive)
  await act(async () => visibleOptions()[0]!.click())
  vi.spyOn(api.scratch, 'readTopic').mockImplementation(async (_workspace, id) => contents.read(scratch, id))
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => {
    expect(document.querySelector('[role="status"]')?.textContent ?? '').toContain('The selected Mote was archived')
    const recoveredTrigger = document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!
    expect(recoveredTrigger.disabled).toBe(false)
    expect(recoveredTrigger.textContent).toContain('Choose an existing Mote')
  })
  expect(document.body.textContent).not.toContain('Unfinished Takeovers')
  expect(api.spatial.openAgent).toHaveBeenCalledTimes(1)
  expect(retained()).toMatchObject({ phase: 'failed', canContinue: false })
  expect(f.started).toHaveLength(0)

  const cli = await runSourceObjectCli(['--endpoint', 'unix:' + f.endpointPath, 'topic', 'ls', '--motes', 'new-targets'], objectCliEnvironment(f.root))
  expect(cli.code, cli.stderr || cli.stdout).toBe(0)
  expect(JSON.parse(cli.stdout).result.topics).not.toEqual(expect.arrayContaining([expect.objectContaining({ topicId: topic.id })]))
  const all = await f.rpc.call('topic.ls', { motes: 'all', topicId: topic.id })
  expect(all.topics).toEqual([expect.objectContaining({ topicId: topic.id, contentKind: 'mote', archiveState: 'archived' })])

  const restored = await contents.setMoteArchived(scratch, topic.id, false, object, archived.version)
  await observe(restored)
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!.click())
  const only = visibleOptions()
  expect(only).toHaveLength(1)
  expect(only[0]!.dataset.value).toBe(exact.value)
  expect(only[0]!.textContent).not.toContain('Group 1')
  expect(only[0]!.textContent).not.toContain(f.directory)
  await observe({ state: 'unknown', issue: 'Owner observation is temporarily unavailable.' })
  expect(visibleOptions()[0]!.textContent).toContain('Archive status unconfirmed')
  await act(async () => visibleOptions()[0]!.click())
  expect(document.querySelector('button.agent-pick[data-executor-id="codex"]')).not.toBeNull()
  const archivedAgain = await contents.setMoteArchived(scratch, topic.id, true, object, restored.version)
  await observe(archivedAgain)
  expect(document.querySelector('[role="status"]')?.textContent).toContain('The selected Mote was archived')
  expect(document.querySelector('button.agent-pick[data-executor-id="codex"]')).toBeNull()
  expect(document.querySelector('[aria-label="New Mote Executor"]')).not.toBeNull()
  expect(useAppStore.getState().agentComposerDrafts[original.id]).toBe('Keep the unsent original.')
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)

  await writeFile(join(topic.physicalDirectoryPath!, MOTE_STATE_PATH), '{}')
  const unconfirmed = await f.rpc.call('topic.ls', { motes: 'new-targets', topicId: topic.id })
  expect(unconfirmed.topics).toEqual([expect.objectContaining({ topicId: topic.id, archiveState: 'unknown' })])
  expect(unconfirmed.unavailable).toHaveLength(1)
  const opened = await f.rpc.call('agent.open', { operationId: 'promotion-with-unconfirmed-mote-archive', focus: false,
    destination: exact.destination,
    content: { kind: 'takeover-agent', executorId: 'codex', source: { hostId: 'local', expectedRuntimeId: f.owner.runtimeId,
      agentSessionId: f.source.agentSessionId, expectedRun: f.source.run, organization: { runtimeId: f.owner.runtimeId, spaceId: f.a.spaceId } } } })
  expect(opened).toMatchObject({ outcome: 'opened', issues: [expect.objectContaining({ code: 'MOTE_ARCHIVE_OBSERVATION_UNCONFIRMED' })] })
  expect(f.started).toHaveLength(1)
})

it('reads only the exact Mote directory and reports an unconfirmed original', async () => {
  const { contents, scratch, topic } = await makeClub()
  const sibling = await contents.ensureMote(scratch, 'launcher:' + mintObjectId())
  const read = vi.spyOn(ScratchTopics.prototype, 'read')
  const list = vi.spyOn(ScratchTopics.prototype, 'list')

  const exact = await runSourceObjectCli(['--endpoint', 'unix:' + f.endpointPath, 'topic', 'ls', '--motes', 'all', '--topic', topic.id],
    objectCliEnvironment(f.root))
  expect(exact.code, exact.stderr || exact.stdout).toBe(0)
  expect(JSON.parse(exact.stdout).result).toEqual({ topics: [expect.objectContaining({ topicId: topic.id, archiveState: 'active' })], unavailable: [] })
  expect(read.mock.calls.map(([, id]) => id)).toEqual([topic.id])
  expect(list).not.toHaveBeenCalled()

  const library = await f.rpc.call('topic.ls', { motes: 'all' })
  expect(library.topics).toEqual(expect.arrayContaining([
    expect.objectContaining({ topicId: topic.id }), expect.objectContaining({ topicId: sibling.id }),
  ]))
  expect(list).toHaveBeenCalledOnce()

  const absent = await f.rpc.call('topic.ls', { motes: 'all', topicId: 'launcher:' + mintObjectId() })
  expect(absent).toEqual({ topics: [], unavailable: [] })

  const directory = topic.physicalDirectoryPath!
  await rename(directory, directory + '.retained')
  await writeFile(directory, 'The exact address is temporarily obstructed.')
  const unavailable = await f.rpc.call('topic.ls', { motes: 'new-targets', topicId: topic.id })
  expect(unavailable).toEqual({
    topics: [],
    unavailable: [expect.objectContaining({ source: topic.id, code: 'TOPIC_CONTENT_UNAVAILABLE' })],
  })
})

it.each(['archive-first', 'admission-first'] as const)('orders archiving and admission on the exact Mote (%s)', async order => {
  const { contents, scratch, topic } = await makeClub()
  const archive = topic.moteArchive
  if (!archive || archive.state !== 'active') throw Error('The original Mote must be active')
  const collaboratorDirectory = join(topic.physicalDirectoryPath!, '.agents')
  const originalCollaborators = await readdir(collaboratorDirectory)
  const request = { operationId: 'promotion-order-' + order, focus: false as const,
    destination: { spaceId: f.b.spaceId, zoneId: f.b.zoneId, displayWorkspaceId: 'project-a', groupId: 'original-group', newTab: true as const },
    content: { kind: 'takeover-agent' as const, executorId: 'codex', source: { hostId: 'local', expectedRuntimeId: f.owner.runtimeId,
      agentSessionId: f.source.agentSessionId, expectedRun: f.source.run, organization: { runtimeId: f.owner.runtimeId, spaceId: f.a.spaceId } } } }
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  // Both competing paths use the actual owners and their filesystem persistence.
  const files = new OrdinaryWorkspaceFiles()
  const writer = new ScratchTopics({ files })
  if (order === 'archive-first') {
    const write = files.writeContent.bind(files)
    vi.spyOn(files, 'writeContent').mockImplementationOnce(async (...input) => {
      entered.resolve(); await release.promise
      return await write(...input)
    })
  }
  if (order === 'admission-first') {
    const originalAdmit = f.spatial.admitAgentOpen.bind(f.spatial)
    vi.spyOn(f.spatial, 'admitAgentOpen').mockImplementationOnce(async (...input) => {
      entered.resolve(); await release.promise
      return await originalAdmit(...input)
    })
  }
  const submit = () => f.rpc.call('agent.open', request)
  const archiveMote = () => writer.setMoteArchived(scratch, topic.id, true, f.b.spaceId, archive.version)
  const first = order === 'archive-first' ? archiveMote() : submit()
  let results: Promise<PromiseSettledResult<unknown>[]> | undefined
  try {
    await Promise.race([entered.promise, first.then(() => { throw Error('The original owner did not hold its write boundary.') })])
    const second = order === 'archive-first' ? submit() : archiveMote()
    // Observe both outcomes so failures are never mistaken for a held write.
    results = Promise.allSettled([first, second])
    const native = createRequire(resolve(process.cwd(), 'apps/host/package.json')).resolve('fs-native-extensions')
    const lockPath = join(topic.physicalDirectoryPath!, '.agentmux/mote-state.lock')
    const peer = await promisify(execFile)(process.execPath, ['-e',
      'const fd = require("node:fs").openSync(process.argv[1], "r+"); process.stdout.write(String(require(process.argv[2]).tryLock(fd)))',
      lockPath, native])
    expect(peer.stdout).toBe('false')
    expect(spatialAgentOpenRecord((await f.spatial.read())!.graph, request.operationId)).toBeNull()
    if (order === 'archive-first') {
      const neighbor = await contents.ensureMote(scratch, 'launcher:' + mintObjectId())
      if (neighbor.moteArchive?.state !== 'active') throw Error('The neighboring Mote must be active')
      await expect(contents.setMoteArchived(scratch, neighbor.id, true, topicContentSpaceId(scratch, neighbor),
        neighbor.moteArchive.version)).resolves.toMatchObject({ state: 'archived' })
    }
    release.resolve()
    const [earlier, later] = await results
    expect(earlier?.status, JSON.stringify(earlier)).toBe('fulfilled')
    if (order === 'archive-first') {
      expect(later).toMatchObject({ status: 'rejected', reason: { code: 'MOTE_ARCHIVED' } })
      expect(spatialAgentOpenRecord((await f.spatial.read())!.graph, request.operationId)).toBeNull()
      expect(f.started).toHaveLength(0)
      expect(await readdir(collaboratorDirectory)).toEqual(originalCollaborators)
    } else {
      expect(later).toMatchObject({ status: 'fulfilled', value: { state: 'archived' } })
      const continued = await submit()
      expect(continued).toMatchObject({ outcome: 'opened', agent: { createOperationId: request.operationId } })
      expect(f.started).toHaveLength(1)
    }
    expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
  } finally {
    release.resolve()
    await (results ?? Promise.allSettled([first]))
  }
})
it('a lost reply keeps the exact source, destination and executor for explicit continuation and reads without launching', async () => {
  const request = { ...source, destination: destination() }
  let frozen: Parameters<typeof api.spatial.openAgent>[0] | undefined
  vi.mocked(api.spatial.openAgent).mockImplementationOnce(async input => { frozen = structuredClone(input); await f.rpc.call('agent.open', input); throw Error('The reply was lost after original admission.') })
  await expect(takeOverSession(request, 'codex', () => true)).rejects.toThrow('reply was lost')
  const operation = retained()
  expect(operation.phase).toBe('unconfirmed'); expect(f.started).toHaveLength(1)
  const sourceRead = vi.spyOn(f.client, 'readAgentSession').mockRejectedValue(Error('The source is temporarily unobservable.'))
  const creationCalls = vi.mocked(api.spatial.openAgent).mock.calls.length
  const read = await inspectTakeoverOperation(operation.takeoverSource, operation.operationId)
  expect(read.outcome).toBe('opened'); expect(f.started).toHaveLength(1)
  expect(api.spatial.openAgent).toHaveBeenCalledTimes(creationCalls)
  const result = await continueTakeoverOperation(operation)
  expect(result.outcome).toBe('opened'); expect(vi.mocked(api.spatial.openAgent).mock.calls.at(-1)![0]).toEqual(frozen)
  expect(f.started).toHaveLength(1); expect(sourceRead).not.toHaveBeenCalled()
})
it('retains the full request before a failed original fragment checkpoint and admits no Core creation', async () => {
  vi.spyOn(storeModule, 'checkpointAgentOperations').mockRejectedValueOnce(Error('The original fragment checkpoint failed.'))
  const submitted = vi.fn()
  const result = await takeOverSession({ ...source, destination: destination() }, 'codex', () => true, undefined, submitted).catch(error => error)
  expect(result).toBeInstanceOf(Error)
  expect(result.message).toContain('fragment checkpoint failed')
  expect(retained().phase).toBe('unconfirmed')
  expect(retained().takeoverSource.coreRequest?.content.kind).toBe('takeover-agent')
  expect(submitted.mock.calls[0]![0].takeoverSource.coreRequest).toEqual(retained().takeoverSource.coreRequest)
  expect(api.spatial.openAgent).not.toHaveBeenCalled(); expect(f.started).toHaveLength(0)
  expect(useAppStore.getState().sessions).toEqual([original]); expect(dom.draft(original.id)).toBe('Keep the unsent original.')
})
it.each(['both', 'transfer', 'stop'] as const)('explains the remaining handoff actions (%s) and continues only on explicit request', async choice => {
  const close = choice !== 'transfer', transfer = choice !== 'stop'
  const stop = vi.spyOn(f.client, 'stopAgent')
  const initial = await takeOverSession({ ...source, destination: destination(), handoff: {
    ...(close ? { 'close-original': f.source.run } : {}), ...(transfer ? { 'transfer-automation': true as const } : {})
  } }, 'codex', () => true)
  const child = initial.agent!, operation = retained(), frozen = structuredClone(operation.takeoverSource.coreRequest)
  expect(child.takeoverRecipient?.handoff).toBe('unconfirmed')
  await dom.render(<AgentOperationFeedback subject={operation.subject} />)
  const action = (name: string) => document.querySelector<HTMLButtonElement>(`[data-operation-action="${name}"]`)!
  await act(async () => action('details').click())
  const summary = () => document.querySelector('.agent-operation-feedback__popover .agent-operation-feedback__summary')?.textContent
  await vi.waitFor(() => expect(summary()).toContain('新 Agent 已创建，尚未确认就绪'))
  await f.inner.registry.update(child.agentSessionId, child.createdRun!,
    (value: import('../../../packages/core/src/types').AgentMuxStoredAgentSession) => ({ ...value,
      nativeHandle: { kind: 'provider', providerId: value.providerId, sessionId: 'recipient-native' } }))
  await act(async () => action('check').click())
  await vi.waitFor(() => expect(summary()).toContain('新 Agent 已就绪'))
  expect(summary()?.includes('转移 Automation')).toBe(transfer)
  expect(summary()?.includes('关闭原会话')).toBe(close)
  const next = transfer ? close ? '待转移并关闭' : '待转移 Automation' : '待关闭原会话'
  const delivered = '交接已送达 · ' + next
  expect(dom.container.textContent).toContain(delivered)
  expect(action('details').textContent).toBe('后续操作')
  expect(action('details').getAttribute('aria-label')).toContain('后续操作')
  // A restored receipt from a different Run cannot confirm this delivery.
  const saved = JSON.parse(JSON.stringify(persistedAgentOperations(useAppStore.getState().agentOperations)))
  const stale = restoredAgentOperations(structuredClone(saved))
  const earlier = Object.values(stale).find(item => item.operationId === operation.operationId)!
  earlier.report!.agent!.takeoverRecipient!.run.runId = 'unrelated-run'
  await act(async () => useAppStore.setState({ agentOperations: stale }))
  expect(dom.container.textContent).not.toContain('交接已送达')
  const unrelated = structuredClone(stale)
  Object.values(unrelated).find(item => item.operationId === operation.operationId)!.phase = 'partial'
  await act(async () => useAppStore.setState({ agentOperations: unrelated }))
  expect(dom.container.textContent).not.toContain('交接已送达')
  // Creation can already be open when a separate source action lacks its receipt.
  const created = restoredAgentOperations(structuredClone(saved))
  Object.values(created).find(item => item.operationId === operation.operationId)!.report!.outcome = 'opened'
  await act(async () => useAppStore.setState({ agentOperations: created }))
  expect(dom.container.textContent).toContain('交接已送达 · 后续待核对')
  // Restoring the exact original receipt neither transfers nor stops anything.
  await act(async () => useAppStore.setState({ agentOperations: restoredAgentOperations(saved) }))
  expect(retained().phase).toBe('unconfirmed')
  expect(dom.container.textContent).toContain('交接已送达 · 后续待核对')
  expect(action('cancel').textContent).toBe('取消后续操作')
  expect(action('details').getAttribute('aria-label')).toContain('交接已送达')
  expect(summary()).toContain('新 Agent 已收到交接')
  expect(summary()).toContain('自动核对')
  expect(summary()?.includes('转移 Automation')).toBe(transfer)
  expect(summary()?.includes('关闭原会话')).toBe(close)
  expect(stop).not.toHaveBeenCalled()
  expect(transfers).toHaveLength(0)
  expect(api.spatial.openAgent).toHaveBeenCalledTimes(1)
  // The creation still resolves when the status reader is temporarily unavailable.
  // Its historical delivery can survive a second restore without supplying live authority.
  const status = f.client.statusAgent.bind(f.client)
  const outage = vi.spyOn(f.client, 'statusAgent').mockImplementation((id, options) =>
    id === child.agentSessionId && options?.inspectTakeover === operation.operationId
      ? Promise.reject(Error('Recipient status unavailable')) : status(id, options))
  await act(async () => action('check').click())
  await vi.waitFor(() => expect(retained().report?.issues.some(issue => issue.step === 'takeover-recipient-observation')).toBe(true))
  outage.mockRestore()
  expect(retained().report?.agent?.takeoverRecipient).toBeUndefined()
  expect(dom.container.textContent).toContain('交接已送达 · 后续待核对')
  expect(summary()).toContain('新 Agent 已收到交接')
  expect(summary()).not.toContain('已就绪')
  const interrupted = JSON.parse(JSON.stringify(persistedAgentOperations(useAppStore.getState().agentOperations)))
  for (const change of ['agentSessionId', 'hostId', 'runId', 'runtimeId'] as const) {
    const changed = restoredAgentOperations(structuredClone(interrupted))
    const agent = Object.values(changed).find(item => item.operationId === operation.operationId)!.report!.agent!
    if (change === 'runtimeId') agent.takeover!.destination.owner.runtimeId = 'other-owner'
    else agent[change] = 'different-recipient'
    if (change === 'runId') agent.createdRun!.runId = 'different-recipient'
    await act(async () => useAppStore.setState({ agentOperations: changed }))
    expect(dom.container.textContent).not.toContain('交接已送达')
  }
  await act(async () => useAppStore.setState({ agentOperations: restoredAgentOperations(interrupted) }))
  expect(dom.container.textContent).toContain('交接已送达 · 后续待核对')
  expect(action('cancel').textContent).toBe('取消后续操作')
  expect(api.spatial.openAgent).toHaveBeenCalledTimes(1)
  expect(transfers).toHaveLength(0)
  expect(stop).not.toHaveBeenCalled()
  // An exited Run can have received its original input. Keep that evidence even
  // though Core has withdrawn permission to start any new source action.
  const exited = vi.spyOn(f.client, 'statusAgent').mockImplementation(async (id, options) => {
    const observed = await status(id, options)
    const recipient = observed.takeoverRecipient
    if (recipient && id === child.agentSessionId && options?.inspectTakeover === operation.operationId)
      return { ...observed, takeoverRecipient: { ...recipient, handoff: 'unconfirmed' as const, initialInput: 'native-admitted' as const,
        run: { ...recipient.run, state: 'exited' as const } } }
    return observed
  })
  await act(async () => action('check').click())
  await vi.waitFor(() => expect(retained().report?.agent?.takeoverRecipient).toMatchObject({
    run: { state: 'exited' }, handoff: 'unconfirmed', initialInput: 'native-admitted'
  }))
  exited.mockRestore()
  expect(dom.container.textContent).toContain('交接已送达 · 后续待核对')
  expect(summary()).not.toContain('已就绪')
  expect(transfers).toHaveLength(0)
  expect(stop).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ agentOperations: restoredAgentOperations(interrupted) }))
  // Checking after restore must preserve delivery. Opening the named action is read-only too.
  await act(async () => action('check').click())
  await vi.waitFor(() => expect(dom.container.textContent).toContain(delivered))
  expect(summary()).toContain('不会重发')
  await act(async () => action('details').click())
  await vi.waitFor(() => expect(action('details').getAttribute('aria-expanded')).toBe('false'))
  await act(async () => action('details').click())
  await vi.waitFor(() => expect(action('continue')).toBeTruthy())
  expect(api.spatial.openAgent).toHaveBeenCalledTimes(1)
  expect(transfers).toHaveLength(0)
  expect(stop).not.toHaveBeenCalled()
  const button = action('continue')
  expect(button.textContent).toBe(close ? transfer ? '继续转移并关闭原会话' : '继续关闭原会话' : '继续转移 Automation')
  await act(async () => button.click())
  await vi.waitFor(() => expect(retained().phase).toBe('succeeded'), { timeout: 5000 })
  expect(vi.mocked(api.spatial.openAgent).mock.calls.at(-1)![0]).toEqual(frozen)
  expect(f.started).toHaveLength(1)
  expect(transfers).toHaveLength(transfer ? 1 : 0)
  expect(stop).toHaveBeenCalledTimes(close ? 1 : 0)
  expect(dom.draft(original.id)).toBe('Keep the unsent original.')
})
it('retained continuation is available on the original operation feedback and never invents a second intent', async () => {
  vi.mocked(api.spatial.openAgent).mockRejectedValueOnce(Error('The original Core reply is unconfirmed.'))
  await expect(takeOverSession({ ...source, destination: destination() }, 'codex', () => true)).rejects.toThrow('unconfirmed')
  const operation = retained(), frozen = structuredClone(operation.takeoverSource.coreRequest)
  await dom.render(<AgentOperationFeedback subject={operation.subject} />)
  const details = document.querySelector<HTMLButtonElement>('[data-operation-action="details"]')!
  await act(async () => details.click())
  await vi.waitFor(() => expect(document.querySelector('.agent-operation-feedback__popover')).not.toBeNull())
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '继续原接手')!
  expect(button).toBeDefined(); await act(async () => button.click())
  await vi.waitFor(() => expect(retained().phase, JSON.stringify(retained())).toBe('succeeded'), { timeout: 5000 })
  expect(vi.mocked(api.spatial.openAgent).mock.calls.at(-1)![0]).toEqual(frozen); expect(f.started).toHaveLength(1)
})
it('the exact selected destination is checked again when it disappears, without starting or stopping the source', async () => {
  const selected = destination(), state = useAppStore.getState()
  useAppStore.setState({ config: { ...state.config!, workspaces: [state.config!.workspaces[0]!] } })
  await expect(takeOverSession({ ...source, destination: selected }, 'codex', () => true)).rejects.toThrow('chosen Space')
  expect(f.started).toHaveLength(0); expect(api.spatial.openAgent).not.toHaveBeenCalled()
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
})
it('read gaps and a disabled Promotion are reported for this action while the original Agent remains available', async () => {
  await makeClub(); await writeFile(f.configurationPath, JSON.stringify({ promotion: { enabled: false } }))
  const state = useAppStore.getState(), target = agentNewTabDestinations(spatialCatalog(state, state.scratchTopicSnapshots[SCRATCH_WORKSPACE_ID]!.topics!), state.layouts).find(item => item.destination.spaceId === f.b.spaceId)!.destination
  await expect(takeOverSession({ ...source, destination: target }, 'codex', () => true)).rejects.toMatchObject({ code: 'PROMOTION_DISABLED' })
  expect(f.started).toHaveLength(0); expect(useAppStore.getState().sessions).toEqual([original]); expect(dom.draft(original.id)).toBe('Keep the unsent original.')
})

it('an authoritative Promotion policy refusal keeps the selected Mote and opens the existing settings route', async () => {
  await makeClub()
  await writeFile(f.configurationPath, JSON.stringify({ promotion: { enabled: false } }))
  const open = vi.fn()
  await dom.render(<SettingsNavigation.Provider value={{ open, openToolkit: vi.fn(), openHost: vi.fn(), openChannel: vi.fn(),
    channelEntries: [], channelPresentation: () => null, openMoteConnection: vi.fn(), chooseAgent: vi.fn() }}><SessionTakeoverSurface
    source={{ ...source, destinationKind: 'club' }} active onClose={() => {}} />
  </SettingsNavigation.Provider>)
  await chooseDestination(f.b.spaceId)
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(document.body.textContent).toContain('New promotions are turned off'))
  const destinationValue = document.querySelector('[aria-label="Takeover destination"]')?.getAttribute('data-value')
  expect(JSON.parse(destinationValue ?? '{}').spaceId).toBe(f.b.spaceId)
  expect(document.body.textContent).not.toContain('Takeover is not confirmed')
  expect(retained()).toMatchObject({ phase: 'failed', canContinue: false })
  await stageButton('Open Promotion settings')
  expect(open).toHaveBeenCalledWith('mote-promotion', undefined, 'promotion.enabled')
  expect(f.started).toHaveLength(0)
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
})

async function stageButton(text: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('.session-takeover button')].find(button => button.textContent?.trim() === text)
  expect(button, text).toBeDefined()
  await act(async () => button!.click())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(document.querySelector('.session-takeover')?.getAttribute('aria-busy')).not.toBe('true')
  }, { timeout: 15000 })
}
async function retainedClub() {
  const club = await makeClub()
  const prepared = { operationId: 'original-club-preparation', topicId: club.topic.id, tabId: 'original-club-draft',
    expectedResource: { hostId: club.scratch.hostId, workspaceId: club.scratch.id, workspacePath: club.scratch.path } }
  const held: TakeoverSource = { ...source, destinationKind: 'club', clubPreparation: prepared }
  beginAgentOperation({ kind: 'takeover', operationId: prepared.operationId, subject: { hostId: 'local', agentSessionId: f.source.agentSessionId },
    startedAt: 1, phase: 'unconfirmed', takeoverSource: held })
  vi.spyOn(api.scratch, 'readTopic').mockImplementation((_workspace, topic) => club.contents.read(club.scratch, topic))
  vi.spyOn(api.scratch, 'ensureMote').mockImplementation((_workspace, topic) => club.contents.ensureMote(club.scratch, topic))
  vi.spyOn(storeModule, 'checkpointSpatialWorkbench').mockImplementation(async () => {
    const graph = (await f.spatial.read())!.graph
    expect(graph.spaces.some(space => space.spaceId === f.b.spaceId)).toBe(true)
  })
  await dom.render(<SessionTakeoverSurface source={{ ...source, destinationKind: 'club' }} active onClose={() => {}} />)
  expect(document.querySelector('.session-takeover__club-blocked')?.textContent).toContain('unfinished Mote preparation')
  const resume = [...document.querySelectorAll<HTMLButtonElement>('.session-takeover__retained button')].find(button => button.textContent?.startsWith('Review Mote preparation'))!
  await act(async () => resume.click())
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!.disabled).toBe(true)
  return { ...club, prepared, held }
}
it('dismisses the prepared Club card across restore and retains the original Promotion', async () => {
  const { prepared, held } = await retainedClub()
  await dom.render(<AgentOperationFeedback subject={{ hostId: 'local', agentSessionId: f.source.agentSessionId }} />)
  const card = document.querySelector<HTMLButtonElement>('[aria-label="查看晋升进度"]')!
  expect(card).not.toBeNull()
  await act(async () => card.click())
  const result = document.querySelector('.agent-operation-feedback__popover')!
  expect(result.textContent).toContain('从原 Agent 的 Promotion 继续')
  expect(result.textContent).not.toContain('旧记录缺少完整请求')
  await act(async () => result.querySelector<HTMLButtonElement>('[data-operation-action="check"]')!.click())
  await vi.waitFor(() => expect(retained().phase).toBe('partial'), { timeout: 5000 })
  expect(result.textContent).toContain('Mote 已建立')
  expect(result.textContent).toContain('接手尚未提交')
  expect(result.textContent).not.toContain('接手部分完成')
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
  await act(async () => result.querySelector<HTMLButtonElement>('[aria-label="关闭操作详情"]')!.click())
  const dismiss = document.querySelector<HTMLButtonElement>('[aria-label="关闭晋升提示"]')!
  expect(dismiss).not.toBeNull()
  await act(async () => dismiss.click())
  expect(document.querySelector('[aria-label="查看晋升进度"]')).toBeNull()
  expect(retained().takeoverSource).toEqual(held)
  const persisted = persistedAgentOperations(useAppStore.getState().agentOperations)
  await act(async () => useAppStore.setState({ agentOperations: restoredAgentOperations(persisted) }))
  expect(document.querySelector('[aria-label="查看晋升进度"]')).toBeNull()
  expect(retained().cardFeedbackDismissed).toBe(true)
  expect(retained().takeoverSource.clubPreparation).toEqual(prepared)
  await dom.render(<SessionTakeoverSurface source={{ ...source, destinationKind: 'club' }} active onClose={() => {}} />)
  expect(document.querySelector('.session-takeover__retained code')?.textContent).toBe(prepared.operationId)
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
})

it('reopening and continuing a retained Club preparation unlocks the real second step without creating another Club', async () => {
  const { prepared } = await retainedClub()
  await stageButton('Continue original Mote preparation')
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!.disabled).toBe(false)
  expect(retained().takeoverSource.clubPreparation).toEqual(prepared)
  expect(api.scratch.ensureMote).not.toHaveBeenCalled(); expect(f.started).toHaveLength(0)
  await chooseDestination(f.b.spaceId)
  expect(document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.disabled).toBe(false)
})
it('Club preparation becoming an unconfirmed Core creation keeps Check and Continue on the exact frozen C', async () => {
  await retainedClub(); await stageButton('Continue original Mote preparation'); await chooseDestination(f.b.spaceId)
  vi.mocked(api.spatial.openAgent).mockRejectedValueOnce(Error('Original creation reply unavailable'))
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(retained().phase, document.querySelector('.session-takeover__issue')?.textContent).toBe('unconfirmed'))
  const frozen = retained().takeoverSource.coreRequest
  expect(frozen?.operationId).toBe('original-club-preparation')
  expect([...document.querySelectorAll('button')].some(button => button.textContent === 'Continue original Takeover')).toBe(true)
  const checks = vi.mocked(api.spatial.inspectOperation).mock.calls.length
  await stageButton('Check again')
  expect(api.spatial.inspectOperation).toHaveBeenCalledTimes(checks + 1)
  expect(api.spatial.inspectOperation).toHaveBeenLastCalledWith({ target: { operationId: frozen!.operationId } }, f.owner.runtimeId)
  expect(retained().takeoverSource.coreRuntimeId).toBe(f.owner.runtimeId)
  await stageButton('Continue original Takeover')
  await vi.waitFor(() => expect(retained().phase, JSON.stringify(retained())).toBe('succeeded'))
  expect(document.querySelector('[data-promotion-complete]')).toBeNull()
  expect(vi.mocked(api.spatial.openAgent).mock.calls.at(-1)![0]).toEqual(frozen)
  expect(api.scratch.ensureMote).not.toHaveBeenCalled(); expect(f.started).toHaveLength(1)
})
it('Club content cannot make an unfinished Core binding pass Check or enter the Agent step', async () => {
  const { prepared } = await retainedClub(), state = (await f.spatial.read())!, graph = state.graph
  graph.bindings = graph.bindings.filter(binding => binding.zoneId !== f.b.zoneId)
  await f.spatial.commit({ expectedRevision: state.revision, graph })
  await stageButton('Check again')
  expect(document.body.textContent).toContain('original Core binding is not yet confirmed')
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!.disabled).toBe(true)
  expect(api.spatial.openAgent).not.toHaveBeenCalled(); expect(f.started).toHaveLength(0)
  vi.mocked(storeModule.checkpointSpatialWorkbench).mockRejectedValueOnce(Error('The original spatial checkpoint is unconfirmed.'))
  await stageButton('Continue original Mote preparation')
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!.disabled).toBe(true)
  expect(retained().takeoverSource.clubPreparation).toEqual(prepared)
  const current = (await f.spatial.read())!, restored = current.graph
  restored.bindings.push({ spaceId: f.b.spaceId, zoneId: f.b.zoneId })
  await f.spatial.commit({ expectedRevision: current.revision, graph: restored })
  await stageButton('Continue original Mote preparation')
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!.disabled).toBe(false)
  expect(retained().takeoverSource.clubPreparation).toEqual(prepared)
})
it('a closed receiving Agent is shown before an explicit successor starts with the same destination and executor', async () => {
  const selected = { ...source, destination: destination() }, first = await takeOverSession(selected, 'codex', () => true)
  f.inner.kernel.prepareStop = async (runId: string, operationKey: string) => ({ daemonInstance: 'fixture-runtime', operationKey, runId })
  f.inner.kernel.remove = async () => {}
  await f.client.stopAgent(first.agent!.agentSessionId, { runId: first.agent!.runId! }, { operationId: 'close-private-receiver' })
  // A newly observed project Group cannot redirect the previous receiving Agent or its successor.
  useAppStore.setState(state => ({ layouts: { ...state.layouts, 'project-b': createWorkspaceLayout('new-group') } }))
  await dom.render(<SessionTakeoverSurface source={selected} active onClose={() => {}} />)
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(document.body.textContent).toContain('Takeover Agent was closed'))
  expect(f.started).toHaveLength(1)
  await stageButton('Choose another Executor')
  await act(async () => document.querySelector<HTMLButtonElement>('button.agent-pick[data-executor-id="codex"]')!.click())
  await vi.waitFor(() => expect(f.started).toHaveLength(2))
  const requests = vi.mocked(api.spatial.openAgent).mock.calls.map(args => args[0])
  expect(requests).toHaveLength(2); expect(requests[1]!.operationId).not.toBe(first.requestId)
  expect(requests[1]!.destination).toEqual(requests[0]!.destination)
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toEqual(f.source)
})


it('Resume with an unmounted Launcher defaults its exact local Workspace and shows Executors', async () => {
  source = { ...source, kind: 'saved', origin: { ...source.origin, tabId: 'new-launcher-tab', regionId: 'new-launcher-region' } }
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!
  expect(JSON.parse(trigger.dataset.value!)).toMatchObject({ zoneId: f.a.zoneId, spaceId: f.a.spaceId,
    displayWorkspaceId: 'project-a', groupId: 'original-group' })
  expect(document.querySelector('button.agent-pick[data-executor-id="codex"]')).not.toBeNull()
  expect(f.started).toHaveLength(0)
  expect(useAppStore.getState().agentComposerDrafts[original.id]).toBe('Keep the unsent original.')
})

it('a projected source follows its resource Group until a display is explicitly chosen', async () => {
  const project = moveTabToNewGroup(createWorkspaceLayout('left', ['one', 'two']), 'two', 'left', 'left', 'right', 'right')
  const layouts = { 'project-a': project, 'project-b': createWorkspaceLayout('projection', ['original-tab']) }
  useAppStore.setState(state => ({ layouts, tabs: { ...state.tabs,
    one: createWorkbenchTab('one', { kind: 'launcher', workspaceId: 'project-a', regionId: 'one-region' }),
    two: createWorkbenchTab('two', { kind: 'launcher', workspaceId: 'project-a', regionId: 'two-region' }) } }))
  const projected = { ...source, origin: { ...source.origin, workspaceId: 'project-b', tabGroupId: 'projection' } }
  await dom.render(<SessionTakeoverSurface source={projected} active onClose={() => {}} />)
  const display = document.querySelector<HTMLButtonElement>('[aria-label="Takeover display location"]')!
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!
  expect(JSON.parse(trigger.dataset.value!)).toMatchObject({ zoneId: f.a.zoneId, displayWorkspaceId: 'project-a', groupId: 'right' })
  await chooseDestination(f.b.spaceId)
  expect(display.dataset.value).toBe(JSON.stringify(['project-b', 'projection']))
  await chooseDestination(f.a.spaceId, 'project-b')
  expect(display.dataset.value).toBe(JSON.stringify(['project-a', 'right']))
  await act(async () => display.click())
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(row => JSON.parse(row.dataset.value!))).toEqual([['project-a', 'left'], ['project-a', 'right']])
  await act(async () => options[0]!.click())
  await act(async () => useAppStore.setState({ layouts: { ...layouts, 'project-a': createWorkspaceLayout('right', ['two']) } }))
  expect(display.textContent).toContain('Selected display location unavailable')
  expect(display.dataset.value).toBe(JSON.stringify(['project-a', 'left']))
  expect(document.querySelector('button.agent-pick')).toBeNull()
  await act(async () => display.click())
  const remaining = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(remaining.map(row => JSON.parse(row.dataset.value!))).toEqual([['project-a', 'left'], ['project-a', 'right']])
  expect(remaining[0]!.textContent).toContain('Selected display location unavailable')
  expect(remaining[1]!.disabled).toBe(false)
  await showAllProjects()
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(3)
  await act(async () => useAppStore.setState({ layouts }))
  expect(JSON.parse(trigger.dataset.value!)).toMatchObject({ zoneId: f.a.zoneId, displayWorkspaceId: 'project-a', groupId: 'left' })
  expect(api.spatial.openAgent).not.toHaveBeenCalled()
})

it('destination menus grow by resource rather than unrelated display combinations and preserve explicit choices', async () => {
  const state = useAppStore.getState(), count = 45
  const extra = Array.from({ length: count }, (_, i) => ({ id: `unrelated-${i}`, hostId: 'local', path: `${f.root}/project-${i}`, name: `Unrelated ${i}`, kind: 'folder' as const }))
  useAppStore.setState({ config: { ...state.config!, workspaces: [...state.config!.workspaces, ...extra] },
    layouts: { ...state.layouts, ...Object.fromEntries(extra.map(w => [w.id, createWorkspaceLayout(`${w.id}-group`, [])])) } })
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"][data-value]')].filter(item => item.dataset.value)
  expect(options.length).toBeGreaterThan(count)
  expect(options.length).toBeLessThan(count * 3)
  expect(new Set(options.map(item => JSON.parse(item.dataset.value!).groupId))).toEqual(new Set(['original-group']))
  const target = options.find(item => JSON.parse(item.dataset.value!).spaceId === f.b.spaceId)!
  await act(async () => target.click())
  expect(JSON.parse(trigger.dataset.value!).zoneId).toBe(f.b.zoneId)
  await act(async () => useAppStore.setState({ executorDetections: {} }))
  expect(JSON.parse(trigger.dataset.value!).zoneId).toBe(f.b.zoneId)
  const display = document.querySelector<HTMLButtonElement>('[aria-label="Takeover display location"]')!
  expect(display.closest('details')).toBeNull()
  await act(async () => display.click())
  // This project has no layout. Keep the current display usable without suggesting every other project.
  expect([...document.querySelectorAll<HTMLElement>('[role="option"]')].map(row => row.dataset.value))
    .toEqual([JSON.stringify(['project-a', 'original-group'])])
  await showAllProjects()
  const place = [...document.querySelectorAll<HTMLElement>('[role="option"][data-value]')]
    .find(item => item.dataset.value === JSON.stringify(['unrelated-0', 'unrelated-0-group']))!
  expect(place).toBeDefined()
  await act(async () => place.click())
  expect(JSON.parse(trigger.dataset.value!)).toMatchObject({ zoneId: f.b.zoneId, displayWorkspaceId: 'unrelated-0', groupId: 'unrelated-0-group' })
  const config = useAppStore.getState().config!, retainedValue = trigger.dataset.value
  await act(async () => useAppStore.setState({ config: { ...config, workspaces: config.workspaces.filter(workspace => workspace.id !== 'project-b') } }))
  expect(trigger.textContent).toContain('Selected destination unavailable')
  expect(trigger.dataset.value).toBe(retainedValue)
  await act(async () => useAppStore.setState({ config }))
  expect(trigger.dataset.value).toBe(retainedValue)
  expect(trigger.textContent).toContain('Target Project')
  await act(async () => trigger.click())
  const clear = document.querySelector<HTMLButtonElement>('.selection-field__menu [role="option"][data-value=""]')!
  await act(async () => clear.click())
  expect(trigger.hasAttribute('data-value')).toBe(false)
  expect(trigger.textContent).toContain('Choose a destination')
  await act(async () => useAppStore.setState(current => ({ layouts: { ...current.layouts } })))
  expect(display.dataset.value).toBe(JSON.stringify(['unrelated-0', 'unrelated-0-group']))
  expect(trigger.hasAttribute('data-value')).toBe(false)
  await chooseDestination(f.a.spaceId, 'unrelated-0')
  expect(display.dataset.value).toBe(JSON.stringify(['project-a', 'original-group']))
  expect(f.started).toHaveLength(0)
})


it('Resume fills its local default when the original spatial facts arrive after mounting', async () => {
  const held = useAppStore.getState()
  useAppStore.setState({ config: { ...held.config!, workspaces: [] }, tabs: {}, layouts: {} })
  await dom.render(<SessionTakeoverSurface source={source} active onClose={() => {}} />)
  const waiting = document.querySelector<HTMLButtonElement>('[aria-label="Takeover destination"]')!
  expect(waiting.hasAttribute('data-value')).toBe(false)
  expect(waiting.textContent).toContain('Choose a destination')
  await act(async () => useAppStore.setState({ config: held.config, tabs: held.tabs, layouts: held.layouts }))
  expect(JSON.parse(document.querySelector<HTMLElement>('[aria-label="Takeover destination"]')!.dataset.value!)).toMatchObject({
    zoneId: f.a.zoneId, displayWorkspaceId: 'project-a', groupId: 'original-group' })
  expect(document.querySelector('button.agent-pick[data-executor-id="codex"]')).not.toBeNull()
})

it.each(['late confirmation', 'restored', 'lost reply'] as const)('automatic handoff finishes selected source actions after %s without a card or a second open', async scenario => {
  const { observeTakeoverActions } = await import('../src/renderer/src/lib/takeover-actions')
  const { registerAgentTakeoverIpc } = await import('../src/main/agent-takeover-ipc')
  const handlers = new Map<string, (...args: any[]) => Promise<unknown>>()
  registerAgentTakeoverIpc({ handleWithEvent: (name, handler) => handlers.set(name, handler),
    call: (method, params) => f.rpc.call(method, params), runtime: { callOriginalCore: vi.fn() } })
  const advance = vi.spyOn(api.sessions, 'takeoverAdvance').mockImplementation(async input => {
    const result = await handlers.get('sessions:takeoverAdvance')!({}, input)
    return result as Awaited<ReturnType<typeof api.sessions.takeoverAdvance>>
  })
  const stop = vi.spyOn(f.client, 'stopAgent')
  if (scenario === 'late confirmation') cleanup.push(observeTakeoverActions())
  const initial = await takeOverSession({ ...source, destination: destination(),
    handoff: { 'close-original': f.source.run, 'transfer-automation': true } }, 'codex', () => true)
  const originalRequest = structuredClone(retained().takeoverSource.coreRequest!)
  const child = initial.agent!
  expect(child.takeoverRecipient?.handoff).toBe('unconfirmed')
  if (scenario === 'late confirmation') {
    await vi.waitFor(() => expect(advance).toHaveBeenCalledOnce(), { timeout: 5000 })
    await advance.mock.results[0]!.value
    expect(stop).not.toHaveBeenCalled()
    expect(transfers).toHaveLength(0)
  }
  await f.inner.registry.update(child.agentSessionId, child.createdRun!,
    (value: import('../../../packages/core/src/types').AgentMuxStoredAgentSession) => ({ ...value,
      nativeHandle: { kind: 'provider', providerId: value.providerId, sessionId: 'confirmed-recipient' } }))
  if (scenario !== 'late confirmation') {
    const restored = restoredAgentOperations(structuredClone(persistedAgentOperations(useAppStore.getState().agentOperations)))
    if (scenario === 'lost reply') {
      delete Object.values(restored)[0]!.report
      advance.mockRejectedValueOnce(new Error('Observation unavailable'))
    }
    useAppStore.setState({ agentOperations: restored })
    cleanup.push(observeTakeoverActions())
  }
  await vi.waitFor(() => expect(retained().phase, JSON.stringify({ message: retained().message, report: retained().report?.issues, save: retained().report?.save, calls: advance.mock.calls.length })).toBe('succeeded'), { timeout: 10000 })
  expect(advance).toHaveBeenLastCalledWith({ request: originalRequest, expectedRuntimeId: f.owner.runtimeId })
  expect(retained().report).toMatchObject({ requestId: originalRequest.operationId, automationTransfer: {
    sourceSessionId: f.source.agentSessionId, recipientSessionId: child.agentSessionId, arrangementIds: [] },
    sourceStop: { expectedRun: f.source.run } })
  expect(transfers).toEqual([initial.agent!.takeover!.source.automationOperationId])
  expect(stop).toHaveBeenCalledOnce()
  expect(api.spatial.openAgent).toHaveBeenCalledOnce()
  expect(f.started).toHaveLength(1)
  expect(dom.draft(original.id)).toBe('Keep the unsent original.')
})

it.each(['source', 'recipient', 'recipient after transfer'] as const)('automatic handoff never acts on a replacement %s Run', async scenario => {
  const stop = vi.spyOn(f.client, 'stopAgent')
  const initial = await takeOverSession({ ...source, destination: destination(),
    handoff: { 'close-original': f.source.run, 'transfer-automation': true } }, 'codex', () => true)
  const child = initial.agent!
  await f.inner.registry.update(child.agentSessionId, child.createdRun!,
    (value: import('../../../packages/core/src/types').AgentMuxStoredAgentSession) => ({ ...value,
      nativeHandle: { kind: 'provider', providerId: value.providerId, sessionId: 'confirmed-recipient' } }))
  const replace = async () => {
    const id = scenario === 'source' ? f.source.agentSessionId : child.agentSessionId
    const previous = (await f.store.readMetadata(id))!
    await f.store.compareAndSwapMetadata(previous, { ...previous, run: { runId: 'replacement-run' },
      retiredRuns: [previous.run], updatedAt: previous.updatedAt + 1 })
    await f.inner.registry.refresh(id)
  }
  if (scenario === 'recipient after transfer') afterTransfer = replace
  else await replace()
  const checked = await f.rpc.call('agent.takeover.advance', {
    expectedRuntimeId: f.owner.runtimeId, request: retained().takeoverSource.coreRequest! })
  expect(checked.outcome).toBe('partial')
  expect(checked.sourceStop).toBeUndefined()
  expect(stop).not.toHaveBeenCalled()
  expect(transfers).toHaveLength(scenario === 'recipient after transfer' ? 1 : 0)
  expect(f.started).toHaveLength(1)
})

it('automatic handoff coalesces store updates and discards late results after disposal', async () => {
  const { observeTakeoverActions } = await import('../src/renderer/src/lib/takeover-actions')
  await takeOverSession({ ...source, destination: destination(), handoff: { 'close-original': f.source.run } }, 'codex', () => true)
  const held = retained()
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.sessions.takeoverAdvance>>>()
  const advance = vi.spyOn(api.sessions, 'takeoverAdvance').mockReturnValue(pending.promise)
  vi.useFakeTimers()
  try {
    const dispose = observeTakeoverActions()
    for (let n = 0; n < 64; n++) useAppStore.setState(state => ({ agentOperations: { ...state.agentOperations } }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(advance).toHaveBeenCalledOnce()
    dispose()
    pending.reject(new Error('Late observation'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(advance).toHaveBeenCalledOnce()
    expect(retained()).toBe(held)
  } finally { vi.useRealTimers() }
})

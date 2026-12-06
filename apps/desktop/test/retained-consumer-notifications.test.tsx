import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { createRequire } from 'node:module'
import { act, useLayoutEffect, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { editComposerDraft } from '../src/renderer/src/lib/composer-draft-edits'
import { observeTerminalAssociation, useObservedAppStore } from '../src/renderer/src/lib/use-observed-app-store'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { indexScratchTopicPaths, scratchTopicDirectoryName, scratchTopicIdFromWorkspacePath } from '@agentmux/host/mote-model'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { AgentLifecycleFeedback } from '../src/renderer/src/components/AgentLifecycleFeedback'
import { TerminalServiceNotices } from '../src/renderer/src/components/TerminalServiceNotices'
import { ComposerResubmitGuard, RESUBMIT_WINDOW_MS } from '../src/renderer/src/lib/composer-resubmit-guard'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { useWorkbenchBrowserPresentation, workbenchSessionStageHostId } from '../src/renderer/src/lib/workbench-presentation'
import { GlobalSystemNotices } from '../src/renderer/src/components/GlobalSystemNotices'
import { currentNotificationRows, expandNotificationGroups, toggleNotificationCenter } from './helpers/notification-center'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { useAppStore } from '../src/renderer/src/store'
import * as storeModule from '../src/renderer/src/store'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { goalDiscussionBindingKey } from '@agentmux/host/goal-discussion-bindings'
import { CONNECTION_OBSERVATION_SOURCE_STEP, type RuntimeEndpointWarning, type RuntimeEvent } from '../src/shared/contracts'
import { useWorkspaceZoneContext } from '../src/renderer/src/lib/workspace-zone-context'
import { useLauncherMotePreferences } from '../src/renderer/src/lib/workbench-session-subscriptions'
import { workbenchNavigationCatalog, workbenchNavigationSources, workbenchNavigationTabs } from '../src/renderer/src/lib/workbench-navigation-catalog'
import { useWorkbenchObjectLayout } from '../src/renderer/src/hooks/useWorkbenchObjectLayout'
import { api } from '../src/renderer/src/lib/api'
import { rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { sessionServiceNotices } from '../src/renderer/src/lib/session-service-notices'
import { serviceNoticeFingerprint, useServiceNotices, type ServiceNoticeItem } from '../src/renderer/src/lib/use-service-notices'
import * as topics from '../src/renderer/src/lib/scratch-topic-snapshots'
import * as spatial from '../src/renderer/src/lib/space-agent-control'
import * as workbenchTabs from '../src/renderer/src/lib/workbench-tabs'
import * as spatialAddresses from '../src/shared/space-addresses'
import { workspaceProjectId } from '../src/renderer/src/lib/workspace-projects'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { sessionNameMetadataRecord } from '../src/renderer/src/lib/session-name-metadata'
import { createSessionProjectFileContextSelector } from '../src/renderer/src/lib/session-project-file-context'
import { topicSpaceIconTarget } from '../src/renderer/src/lib/space-object-appearance'
import { replaceSessionPresentation, sessionPresentationById, sessionTakeoverPresentations, uniqueSessionPresentation } from '../src/renderer/src/lib/session-presentation'
import { composerDOM, composerSession, composerConfig } from './helpers/composer-dom-fixture'
import { defaultAgent, defaultTab, executionAgent, moteTopic, moteTopics, neighborAgent, ordinaryTopicId, scratchWorkspace, seedMoteWorkface } from './fixtures/mote-workface'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import type { AgentMuxAgentSession, AgentMuxClientEvent } from '@agentmux/core'
import { projectDesktopRuntimeEvent } from '../src/main/session-continuity-display'
import { nativeHistoryFixture } from '../../../packages/core/test/fixtures/native-history-session'

vi.mock('react-resizable-panels', () => createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js'))
// Only PTY painting is outside this test; the production Pane, Composer, rich editor and Store remain mounted.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: ({ autoFocus, session }: {
  autoFocus?: boolean; session: import('../src/shared/contracts').SessionSnapshot
}) => <div data-pty-paint data-pane-autofocus={String(autoFocus)} data-pane-observed-at={session.status.observedAt}
  data-pane-activity={session.kind === 'agent' ? session.currentActivity?.hookReceiptId : undefined}
  data-pane-detail={session.status.detail} data-pane-binding-at={session.kind === 'agent' ? session.nativeBinding?.observedAt : undefined} /> }))
const dom = composerDOM()
const speakerMetadataReads = { count: 0 }
const sessionNotificationChecks: string[] = []
let sessionIndexVisits = 0
const speakerFixtureCleanup: Array<() => unknown | Promise<unknown>> = []
beforeEach(() => {
  speakerMetadataReads.count = 0
  sessionNotificationChecks.length = 0
  sessionIndexVisits = 0
  vi.stubGlobal('__agentmuxConversationSpeakerMetadataRead', () => speakerMetadataReads.count++)
  vi.stubGlobal('__agentmuxSessionNotificationCheck', (id: string) => sessionNotificationChecks.push(id))
  vi.stubGlobal('__agentmuxSessionIndexVisit', () => { sessionIndexVisits++ })
})
afterEach(async () => {
  Reflect.deleteProperty(globalThis, '__agentmuxConversationSpeakerMetadataRead')
  Reflect.deleteProperty(globalThis, '__agentmuxSessionNotificationCheck')
  Reflect.deleteProperty(globalThis, '__agentmuxRetainedListener')
  Reflect.deleteProperty(globalThis, '__agentmuxSessionIndexVisit')
  if (speakerFixtureCleanup.length) { await dom.render(null); for (const close of speakerFixtureCleanup.splice(0).reverse()) await close() }
})
const browser = { id: 'browser', browserId: 'browser', kind: 'browser' as const, mode: 'normal' as const,
  regionId: 'browser-region', workspaceId: 'workspace', navigationId: 'navigation',
  url: 'https://example.test/original', title: 'Original', profileId: 'profile',
  driving: false, appLinkPrompt: null, loading: false, canGoBack: false, canGoForward: false,
  viewport: 'responsive' as const, error: null }
async function unrelatedUpdates() {
  for (let index = 0; index < 8; index++) {
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
      type: 'agent-status', agentSessionId: 'unrelated', state: 'working', evidence: { source: 'native-hook', observedAt: Date.now() + index }
    } }))
    await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: {
      ...browser, navigationId: `navigation-${index}`, title: `Page ${index}`, url: `https://example.test/${index}`, loading: index % 2 === 0
    } }))
    await act(async () => useAppStore.setState({ mainSurface: 'board', activeWorkspaceId: 'other', workbenchNavigationInputPolicy: 'target' }))
    await act(async () => useAppStore.setState({ mainSurface: 'workbench', activeWorkspaceId: 'workspace', workbenchNavigationInputPolicy: null }))
    await act(async () => useAppStore.setState(state => ({
      agentNames: { ...state.agentNames, unrelated: `Name ${index}` },
      agentComposerDrafts: { ...state.agentComposerDrafts, unrelated: `Draft ${index}` },
      timelines: { ...state.timelines, unrelated: { agentSessionId: 'unrelated', revision: index, items: [] } },
      sessionNameMetadata: sessionNameMetadataRecord([
        ...Object.values(state.sessionNameMetadata).filter(entry => entry.agentSessionId !== 'unrelated'),
        ...(index % 3 === 2 ? [] : [{ agentSessionId: 'unrelated', hostId: index < 4 ? 'local' : 'other-host',
          providerId: 'codex', executorId: 'codex', workspacePath: _hygiene_fixturePath('repo'),
          label: `Unrelated snapshot ${index}`, state: 'active' as const }])
      ], state.sessionNameMetadata)
    })))
  }
}
function checks() {
  const snapshot = rendererPerformance.snapshot().consumers
  return { pane: snapshot.sessionPane.hidden.checks, composer: snapshot.composer.hidden.checks,
    commits: snapshot.sessionPane.hidden.commits + snapshot.composer.hidden.commits }
}

it('retained navigation shares a live address read with an unread Browser projection', () => {
  const tab = createWorkbenchTab('browser-zone', browser)
  tab.space = { spaceId: 'browser-space', zoneId: 'browser-zone' }
  const projection = workbenchNavigationTabs({ [tab.id]: tab })
  const live = { [tab.id]: { ...tab, regions: { [browser.regionId]: { ...browser, title: 'Another page' } } } }
  const retained = workbenchTabs.navigationSourceTabs(live)
  expect(retained).toEqual([{ workspaceId: tab.workspaceId, space: tab.space }])
  expect(workbenchNavigationTabs(live)).toBe(projection)
  expect(workbenchTabs.navigationSourceTabs(projection)).toBe(retained)
  expect(workbenchTabs.navigationSourceTabs(live)).toBe(retained)
})

it('keeps a Browser-only update on one navigation snapshot after an interleaved Zone read', () => {
  const tab = createWorkbenchTab('browser-zone', browser)
  const current = { ...tab, space: { spaceId: 'browser-space', zoneId: 'current-zone' } }
  const facts = { config: composerConfig, spaceZoneBindings: {}, layouts: {}, tabs: { [tab.id]: current } }
  const parked = { ...facts, tabs: { [tab.id]: { ...current, space: { ...current.space, zoneId: 'parked-zone' } } } }
  const other = workbenchNavigationCatalog(parked)
  const original = workbenchNavigationCatalog(facts)
  expect(other.zones.some(zone => zone.zoneId === 'parked-zone')).toBe(true)
  expect(original.zones.some(zone => zone.zoneId === 'current-zone')).toBe(true)
  const sources = workbenchNavigationSources(facts)
  expect(workbenchNavigationCatalog(parked)).toBe(other)
  const page = { ...facts, tabs: { [tab.id]: { ...current, regions: { [browser.regionId]: { ...browser, title: 'New page' } } } } }
  const first = workbenchNavigationSources(page)
  const next = workbenchNavigationCatalog(page)
  expect(workbenchNavigationCatalog(page)).toBe(next)
  expect(first).toBe(sources)
  expect(next).toBe(original)
})

it.each([0, 240])('retained navigation keeps the project Zone through background Run removal (%i extra Tabs)', async extraCount => {
  const workspace = composerConfig.workspaces[0]!
  const other = { ...workspace, id: 'other-workspace', name: 'Other project', path: _hygiene_fixturePath('other-repo') }
  const config = { ...composerConfig, workspaces: [workspace, other] }
  const foreground = composerSession('foreground-zone')
  const projected = composerSession('projected-background')
  const retiring = Array.from({ length: 4 }, (_, index) => composerSession(`background-zone-${index}`))
  const owner = { ...composerSession('other-zone-owner'), workspacePath: other.path }
  const extra = Array.from({ length: extraCount }, (_, index) => ({ ...composerSession(`extra-zone-${index}`), workspacePath: other.path }))
  const sessions = [foreground, ...retiring, projected, owner, ...extra]
  const tabs = Object.fromEntries(sessions.map(session => [session.id, createWorkbenchTab(session.id, {
    kind: 'agent', phase: 'attached', regionId: `region-${session.id}`,
    workspaceId: session.workspacePath === other.path ? other.id : workspace.id, sessionId: session.id
  })]))
  const otherSpace = workspaceProjectId(other)
  tabs[owner.id]!.space = { spaceId: otherSpace, zoneId: spatialAddresses.homeZoneId(otherSpace) }
  // Keep these absent addresses non-enumerable. A persistence spread must not turn into an address lookup.
  let addressReads = 0
  for (const session of [foreground, ...extra]) {
    Object.defineProperty(tabs[session.id]!, 'space', { get() { addressReads++; return undefined } })
  }
  const layouts = {
    [workspace.id]: createWorkspaceLayout('group', [foreground, ...retiring, projected].map(session => session.id)),
    [other.id]: createWorkspaceLayout('other-group', [owner, ...extra].map(session => session.id))
  }
  useAppStore.setState({ config, sessions, tabs, layouts,
    activeWorkspaceId: workspace.id, workbenchSpaceSelection: null, spaceZoneBindings: {}, scratchTopicSnapshots: {}, topicCategories: [] })
  const build = vi.spyOn(spatial, 'spatialCatalog')
  const sourceBuild = vi.spyOn(spatialAddresses, 'spatialSources')
  // A mounted Workbench needs the new Tab/Region graph. Count its separate Zone input reads.
  let sourceAddressReads = 0
  const readSources = workbenchTabs.navigationSourceTabs
  vi.spyOn(workbenchTabs, 'navigationSourceTabs').mockImplementation((...args) => {
    const start = addressReads
    const result = readSources(...args)
    sourceAddressReads += addressReads - start
    return result
  })
  const renders = vi.fn()
  function ZoneReader({ resource }: { resource: typeof workspace }) {
    const context = useWorkspaceZoneContext(resource)
    renders(context)
    return <output data-workspace={resource.id} data-zone={context.selectedZoneId} data-zone-count={context.zones.length}>{context.files?.directoryPath}</output>
  }
  const readers = <><ZoneReader resource={workspace} /><ZoneReader resource={other} /></>
  await dom.render(readers)
  const original = dom.container.querySelector<HTMLOutputElement>(`output[data-workspace="${workspace.id}"]`)!
  const originalZone = original.dataset.zone
  expect(originalZone).toBeTruthy()
  expect(original.textContent).toBe(workspace.path)
  expect(original.dataset.zoneCount).toBe('1')
  const otherOutput = dom.container.querySelector<HTMLOutputElement>(`output[data-workspace="${other.id}"]`)!
  expect(otherOutput.textContent).toBe(other.path)
  expect(otherOutput.dataset.zoneCount).toBe('2')
  expect(sourceBuild).toHaveBeenCalledTimes(1)
  expect(addressReads).toBeGreaterThanOrEqual(extraCount + 1)
  expect(sourceAddressReads).toBe(extraCount + 1)
  addressReads = 0
  build.mockClear(); sourceBuild.mockClear(); renders.mockClear()
  async function removeRun(session: typeof foreground) {
    const { run } = session.control
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event: {
      type: 'run-removed', agentSessionId: session.id, run,
      evidence: { source: 'user', observedAt: Date.now(), run }
    } }))
    expect(useAppStore.getState().tabs[session.id]).toBeUndefined()
  }
  for (const session of retiring) await removeRun(session)
  expect(useAppStore.getState().sessions[0]?.control).toBe(foreground.control)
  expect(dom.container.querySelector('output')).toBe(original)
  expect(original.dataset.zone).toBe(originalZone)
  expect(build).toHaveBeenCalledTimes(0)
  expect(sourceBuild).toHaveBeenCalledTimes(0)
  expect(renders).toHaveBeenCalledTimes(0)
  expect(addressReads).toBe(0)
  expect(otherOutput.dataset.zoneCount).toBe('2')

  const spaceId = workspaceProjectId(workspace), zoneId = spatialAddresses.homeZoneId(spaceId)
  const sourceTab = createWorkbenchTab('original-zone-source', { kind: 'file', regionId: 'original-zone-file',
    workspaceId: workspace.id, path: 'original.md' })
  await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [sourceTab.id]: { ...sourceTab, space: { spaceId, zoneId } } } })))
  expect(sourceBuild).toHaveBeenCalledTimes(1)
  expect(original.dataset.zoneCount).toBe('2')
  expect(original.dataset.zone).toBe(originalZone)
  expect(original.textContent).toBe(workspace.path)

  sourceBuild.mockClear()
  await removeRun(owner)
  expect(sourceBuild).toHaveBeenCalledTimes(1)
  expect(otherOutput.dataset.zoneCount).toBe('1')
  expect(otherOutput.textContent).toBe(other.path)
  expect(original.dataset.zone).toBe(originalZone)
  expect(original.dataset.zoneCount).toBe('2')

  function WorkbenchReader() {
    const { layout } = useWorkbenchObjectLayout(workspace.id)
    return <output data-workbench>{layout?.groups[0]?.activeTabId}</output>
  }
  await dom.render(<>{readers}<WorkbenchReader /></>)
  expect(dom.container.querySelector('[data-workbench]')?.textContent).toBe(foreground.id)
  expect(sourceBuild).toHaveBeenCalledTimes(1)
  expect(build).toHaveBeenCalledTimes(1)

  sourceAddressReads = 0
  await removeRun(projected)
  expect(dom.container.querySelector('[data-workbench]')?.textContent).toBe(foreground.id)
  expect(build).toHaveBeenCalledTimes(2)
  expect(sourceBuild).toHaveBeenCalledTimes(1)
  expect(sourceAddressReads).toBe(0)
})

for (const count of [1, 32, 100]) it(`production mounted ${count} retained Pane/Composer pairs admit related facts and skip unrelated notifications`, async () => {
  const ids = Array.from({ length: count }, (_, n) => `retained-${n}`)
  const browserTab = createWorkbenchTab('browser-tab', browser)
  useAppStore.setState({ sessions: [...ids.map(id => composerSession(id)), composerSession('unrelated')],
    demands: { other: { id: 'other', title: 'Project', description: '', status: 'in_progress', priority: 'normal',
      projectId: null, projectName: null, sessionIds: [], createdAt: 1, updatedAt: 1, source: 'session' } },
    agentComposerDrafts: Object.fromEntries(ids.map(id => [id, `Draft ${id}`])),
    viewModes: Object.fromEntries(ids.map(id => [id, 'terminal' as const])), tabs: { [browserTab.id]: browserTab },
    timelines: {}, recoveryCandidates: [], pendingAgentLaunches: {}, scratchTopicSnapshots: {} })
  const scene = (reveal: boolean | 'visited') => <>{ids.map((id, n) => <SessionPane key={id} sessionId={id} surfaceKind="agent"
    interactiveResize={false} visible={reveal === 'visited' || reveal && n === 0} linkOrigin={{ workspaceId: 'workspace' }} />)}</>
  await dom.render(scene('visited'))
  await dom.render(scene(false))
  const editors = [...dom.container.querySelectorAll<HTMLElement>('.ProseMirror')]
  expect(editors).toHaveLength(count)
  expect(editors[0]!.textContent).toBe('Draft retained-0')
  const before = checks()
  sessionNotificationChecks.length = 0
  await unrelatedUpdates()
  await act(async () => useAppStore.setState(state => ({ demands: { other: { ...state.demands.other!, projectId: 'another-project' } } })))
  expect(useAppStore.getState().demands.other?.projectId).toBe('another-project')
  expect(sessionNotificationChecks, 'an event with no mounted consumer checks no retained row').toEqual([])
  const after = checks()
  expect(after, JSON.stringify({ count, before, after })).toEqual(before)
  expect(useAppStore.getState().sessions.find(session => session.id === 'unrelated')?.status.state).toBe('working')
  expect(useAppStore.getState().tabs['browser-tab']?.regions['browser-region']).toMatchObject({ title: 'Page 7', loading: false })
  await act(async () => useAppStore.getState().setAgentComposerDraft(ids[0]!, 'Fresh hidden draft'))
  expect(dom.container.querySelector('.ProseMirror')).toBe(editors[0])
  expect(editors[0]!.textContent).toBe('Fresh hidden draft')
  const afterDraft = checks()
  expect(afterDraft.composer).toBeGreaterThan(before.composer)
  expect(afterDraft.pane - before.pane, 'Composer draft must not wake the hidden Pane selectors').toBe(0)
  // Hidden capability changes remain live; visibility is never a blanket state freeze.
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
    type: 'agent-status', agentSessionId: ids[0]!, state: 'working', evidence: { source: 'native-hook', observedAt: Date.now() + 100 }
  } }))
  expect(dom.container.querySelector('button[aria-label="Interrupt the current turn"]')).not.toBeNull()
  expect(checks().pane).toBeGreaterThan(afterDraft.pane)
  const beforeName = checks()
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, [ids[0]!]: 'Fresh identity' } })))
  expect(checks()).toEqual(beforeName)
  await dom.render(scene(true))
  expect(dom.container.textContent).toContain('Fresh identity')
  expect(dom.container.querySelector('.ProseMirror')).toBe(editors[0])
  expect(editors[0]!.textContent).toBe('Fresh hidden draft')
  expect(useAppStore.getState().sessions.find(session => session.id === ids[0])?.control.run.runId).toBe('run-retained-0')
  expect([...dom.container.querySelectorAll('.ProseMirror')]).toEqual(editors)
})

it.each([0, 480])('hidden working observations advance the original clock without committing either retained consumer (%i unrelated directory entries)', async extraCount => {
  const session = composerSession('background-working')
  const others = Array.from({ length: 31 }, (_, index) => composerSession(`retained-neighbour-${index}`))
  const directory = Array.from({ length: extraCount }, (_, index) => composerSession(`directory-${index}`))
  useAppStore.setState({ sessions: [session, ...others, ...directory], agentComposerDrafts: { [session.id]: 'Original input draft' },
    timelines: {}, viewModes: { [session.id]: 'terminal' }, recoveryCandidates: [], pendingAgentLaunches: {} })
  const scene = (visible: boolean) => <>{[session, ...others].map(item => <SessionPane key={item.id} sessionId={item.id}
    surfaceKind="agent" interactiveResize={false} visible={visible && item === session} linkOrigin={{ workspaceId: 'workspace' }} />)}</>
  const start = Date.now()
  const publish = async (index: number, state: 'working' | 'waiting' = 'working') => act(async () => useAppStore.getState().applyEvent({
    type: 'core', hostId: session.hostId, event: { type: 'agent-status', agentSessionId: session.id, state,
      evidence: { source: 'native-hook', observedAt: start + index } }
  }))
  await dom.render(scene(true)); await dom.render(scene(false)); await publish(0)
  const editor = dom.container.querySelector('.ProseMirror'), terminal = dom.container.querySelector('[data-pty-paint]')
  expect(editor?.textContent).toBe('Original input draft')
  expect(dom.container.querySelector('button[aria-label="Interrupt the current turn"]')).not.toBeNull()
  const before = rendererPerformance.snapshot().consumers
  expect(sessionIndexVisits).toBeGreaterThanOrEqual(32 + extraCount)
  sessionIndexVisits = 0
  sessionNotificationChecks.length = 0
  const started = performance.now()
  for (let index = 1; index <= 8; index++) await publish(index)
  const elapsedMs = performance.now() - started
  const after = rendererPerformance.snapshot().consumers
  const changes = { paneChecks: after.sessionPane.hidden.checks - before.sessionPane.hidden.checks,
    paneCommits: after.sessionPane.hidden.commits - before.sessionPane.hidden.commits,
    composerChecks: after.composer.hidden.checks - before.composer.hidden.checks,
    composerCommits: after.composer.hidden.commits - before.composer.hidden.commits }
  console.log('HIDDEN_WORKING_COST ' + JSON.stringify({ events: 8, panes: 32, sessions: 32 + extraCount, elapsedMs,
    sessionRowsChecked: sessionNotificationChecks.length, indexRowsVisited: sessionIndexVisits, ...changes }))
  expect(sessionIndexVisits, 'an exact row update does not rebuild the presentation directory').toBe(0)
  expect(sessionNotificationChecks).toEqual(Array.from({ length: 8 }, () => session.id))
  expect(useAppStore.getState().sessions[0]?.status.observedAt).toBe(start + 8)
  expect(useAppStore.getState().sessions[0]?.control).toBe(session.control)
  expect(changes, 'ordinary clock updates must not check or commit a hidden Pane or Composer')
    .toEqual({ paneChecks: 0, paneCommits: 0, composerChecks: 0, composerCommits: 0 })
  await dom.render(scene(true))
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(dom.container.querySelector('[data-pty-paint]')).toBe(terminal)
  expect(terminal?.getAttribute('data-pane-observed-at')).toBe(String(start + 8))
  await dom.render(scene(false))
  const beforeWaiting = checks()
  await publish(9, 'waiting')
  expect(terminal?.getAttribute('data-pane-observed-at')).toBe(String(start + 9))
  expect(checks().commits).toBeGreaterThan(beforeWaiting.commits)
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(dom.draft(session.id)).toBe('Original input draft')
})

it('Session presentation positions retain duplicate order and read the current row and takeovers', () => {
  const first = composerSession('duplicate'), standalone = composerSession('standalone')
  const takeover: typeof first = { ...first, label: 'Taking over', creation: {
    createOperationId: 'takeover-creation', createdRun: first.control.run, initialPrompt: 'not-requested',
    takeover: { nature: null, source: { hostId: 'local', runtimeId: 'original-runtime', agentSessionId: 'original-session',
      run: { runId: 'original-run' }, organization: null }, destination: { owner: { runtimeId: 'local-runtime' },
      address: { spaceId: null, zoneId: null, workspaceId: 'workspace', displayWorkspaceId: 'workspace',
        groupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }, organization: null } }
  } }
  const original = [first, standalone, takeover]
  const originalIndex = sessionPresentationById(original)
  expect([...originalIndex.values()]).toEqual([takeover, standalone])
  expect(uniqueSessionPresentation(original, first.id)).toBeNull()
  expect(sessionTakeoverPresentations(original)).toEqual([takeover])
  const changed = { ...takeover, label: 'Latest original label' }
  const next = replaceSessionPresentation(original, takeover, changed)
  expect(sessionPresentationById(next).get(first.id)).toBe(changed)
  expect(uniqueSessionPresentation(next, first.id)).toBeNull()
  expect(sessionTakeoverPresentations(next)[0]).toBe(changed)
  expect(originalIndex.get(first.id)).toBe(takeover)
  const restored = replaceSessionPresentation(next, changed, first)
  expect(sessionTakeoverPresentations(restored)).toEqual([])
  const moved = replaceSessionPresentation(restored, first, takeover)
  expect(sessionTakeoverPresentations(moved)).toEqual([takeover])
  expect(sessionPresentationById(moved).get(first.id)).toBe(first)
  expect(uniqueSessionPresentation([...moved.slice(1)].reverse(), first.id)).toBe(first)
})

it('compares the published collection when a Session replacement skips its predecessor', async () => {
  const first = composerSession('first-replacement'), second = composerSession('second-replacement')
  const original = [first, second]
  useAppStore.setState({ sessions: original })
  function Status({ id }: { id: string }) {
    const scope = useMemo(() => ({ sessionIds: [id], navigation: false }), [id])
    const status = useObservedAppStore('sessionPane', true, scope, state => state.sessions.find(session => session.id === id)?.status.state)
    return <output data-owner={id}>{status}</output>
  }
  await dom.render(<><Status id={first.id} /><Status id={second.id} /></>)
  const working = replaceSessionPresentation(original, first, { ...first, status: { ...first.status, state: 'working' } })
  const waiting = replaceSessionPresentation(working, second, { ...second, status: { ...second.status, state: 'waiting' } })
  sessionNotificationChecks.length = 0
  await act(async () => useAppStore.setState({ sessions: waiting }))
  expect(sessionNotificationChecks).toEqual([first.id, second.id])
  expect(dom.container.querySelector(`[data-owner="${first.id}"]`)?.textContent).toBe('working')
  expect(dom.container.querySelector(`[data-owner="${second.id}"]`)?.textContent).toBe('waiting')
  await act(async () => useAppStore.setState({ sessions: original }))
  expect(dom.container.querySelector(`[data-owner="${first.id}"]`)?.textContent).toBe(first.status.state)
  expect(dom.container.querySelector(`[data-owner="${second.id}"]`)?.textContent).toBe(second.status.state)
})

it('reads only the edited Composer scope and refreshes all changed drafts on full replacement', async () => {
  let unrelatedReads = 0
  const drafts = new Proxy<Record<string, string>>({ first: 'First', second: 'Second' }, {
    get(target, key, receiver) { if (key === 'second') unrelatedReads++; return Reflect.get(target, key, receiver) }
  })
  useAppStore.setState({ agentComposerDrafts: drafts })
  function Draft({ id }: { id: string }) {
    const scope = useMemo(() => ({ sessionIds: [id], navigation: false }), [id])
    const text = useObservedAppStore('composer', true, scope, state => state.agentComposerDrafts[id])
    return <span data-owner={id}>{text}</span>
  }
  await dom.render(<><Draft id="first" /><Draft id="second" /></>)
  const updated = editComposerDraft(drafts, 'first', 'Edited')
  unrelatedReads = 0
  await act(async () => useAppStore.setState({ agentComposerDrafts: updated }))
  expect(unrelatedReads).toBe(0)
  expect(dom.container.querySelector('[data-owner="first"]')?.textContent).toBe('Edited')
  expect(dom.container.querySelector('[data-owner="second"]')?.textContent).toBe('Second')

  const replacement = editComposerDraft({ second: 'Restored' }, 'first', 'Replaced')
  await act(async () => useAppStore.setState({ agentComposerDrafts: replacement }))
  expect(dom.container.querySelector('[data-owner="first"]')?.textContent).toBe('Replaced')
  expect(dom.container.querySelector('[data-owner="second"]')?.textContent).toBe('Restored')
})

it('an unrelated diagnostic preserves original notices without waking retained Composers', async () => {
  const ids = Array.from({ length: 32 }, (_, n) => `diagnostic-retained-${n}`)
  const sessions = ids.map(id => composerSession(id)), target = sessions[0]!
  const browserTab = createWorkbenchTab('browser-tab', browser)
  const originalDrafts = Object.fromEntries(ids.map(id => [id, `Original draft ${id}`]))
  const queued = { operationId: 'original-pending-message', text: 'Original queued message', enqueuedAt: 1,
    status: 'deferred', awaitingExplicitSend: true, promptCondition: null, runId: target.control.run.runId,
    origin: 'manual', freshComposerIntent: true } as const
  useAppStore.setState({ sessions, agentComposerDrafts: originalDrafts, agentSteerQueues: { [target.id]: [queued] },
    viewModes: Object.fromEntries(ids.map(id => [id, 'terminal' as const])), tabs: { [browserTab.id]: browserTab },
    timelines: {}, recoveryCandidates: [], pendingAgentLaunches: {}, scratchTopicSnapshots: {},
    error: null, lastError: null, errorNoticeContext: null, errorDismissed: false, notificationEvents: [] })
  const scene = (visible: boolean) => <>{ids.map(id => <SessionPane key={id} sessionId={id} surfaceKind="agent"
    interactiveResize={false} visible={visible} linkOrigin={{ workspaceId: 'workspace' }} />)}</>
  await dom.render(scene(true))
  await dom.render(scene(false))
  const editors = [...dom.container.querySelectorAll<HTMLElement>('.ProseMirror')]
  expect(editors).toHaveLength(ids.length)
  const before = checks()
  await act(async () => useAppStore.getState().reportError(new Error('An independent source observation failed.')))
  const state = useAppStore.getState()
  expect(state.error).toBe('An independent source observation failed.')
  expect(state.lastError).toBe(state.error)
  expect(state.errorNoticeContext?.event?.source).toBe('operation')
  expect(state.notificationEvents).toHaveLength(1)
  expect(state.notificationEvents[0]).toMatchObject({ message: state.error, context: state.errorNoticeContext })
  expect(checks()).toEqual(before)
  expect(state.sessions).toBe(sessions)
  expect(state.agentComposerDrafts).toEqual(originalDrafts)
  expect(state.agentSteerQueues[target.id]).toEqual([queued])

  await act(async () => useAppStore.getState().setAgentComposerDraft(target.id, 'Fresh related draft'))
  expect(editors[0]!.textContent).toBe('Fresh related draft')
  expect(checks().composer).toBeGreaterThan(before.composer)
  const beforeQueue = checks()
  await act(async () => useAppStore.getState().editQueuedAgentSteer(target.id, queued.operationId, queued.text, 'Fresh related queued message'))
  expect(useAppStore.getState().agentSteerQueues[target.id]?.[0]?.text).toBe('Fresh related queued message')
  expect(checks().composer).toBeGreaterThan(beforeQueue.composer)
  expect(checks().commits).toBeGreaterThan(beforeQueue.commits)
  expect(useAppStore.getState().notificationEvents[0]).toBe(state.notificationEvents[0])
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect([...dom.container.querySelectorAll('.ProseMirror')]).toEqual(editors)
})

it('the original pending Pane reads current exact name metadata on reveal, rename and removal', async () => {
  const id = 'pending-original-name'
  const original = { agentSessionId: id, hostId: 'local', providerId: 'codex', executorId: 'codex',
    workspacePath: _hygiene_fixturePath('repo'), label: 'Original retained identity', state: 'active' as const }
  useAppStore.setState({ sessions: [], pendingAgentLaunches: { [id]: { events: [], overflowed: false,
    request: { executorId: 'codex', hostId: 'local', workspacePath: original.workspacePath } } },
    sessionNameMetadata: sessionNameMetadataRecord([original]), agentComposerDrafts: { [id]: 'Original unsent draft' },
    recoveryCandidates: [], timelines: {} })
  const pane = (visible: boolean) => <SessionPane sessionId={id} surfaceKind="agent" interactiveResize={false}
    visible={visible} linkOrigin={{ workspaceId: 'workspace' }} />
  await dom.render(pane(true))
  expect(dom.container.textContent).toContain(original.label)
  const editor = dom.container.querySelector('.ProseMirror')
  await dom.render(pane(false))
  const before = checks()
  await act(async () => useAppStore.setState(state => ({ sessionNameMetadata: sessionNameMetadataRecord([
    { ...original, label: 'Renamed retained identity' }, { ...original, hostId: 'remote', label: 'Foreign identity' }
  ], state.sessionNameMetadata) })))
  expect(checks()).toEqual(before)
  await dom.render(pane(true))
  expect(dom.container.textContent).toContain('Renamed retained identity')
  expect(dom.container.textContent).not.toContain('Foreign identity')
  await act(async () => useAppStore.setState(state => ({ sessionNameMetadata: sessionNameMetadataRecord([
    { ...original, hostId: 'remote', label: 'Foreign identity' }
  ], state.sessionNameMetadata) })))
  expect(dom.container.textContent).not.toContain('Renamed retained identity')
  expect(dom.container.textContent).not.toContain('Foreign identity')
  await act(async () => useAppStore.setState(state => ({ sessionNameMetadata: sessionNameMetadataRecord([
    { ...original, label: 'Reinserted original identity' }
  ], state.sessionNameMetadata) })))
  expect(dom.container.textContent).toContain('Reinserted original identity')
  await dom.render(pane(true))
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(dom.draft(id)).toBe('Original unsent draft')
  expect(useAppStore.getState().pendingAgentLaunches[id]?.request?.hostId).toBe('local')
})

it.each([1, 8])('Region topic checks use current preferences at close, not unrelated runtime updates across %i split Tabs', async count => {
  seedMoteWorkface()
  const workspaceId = scratchWorkspace.id, groupId = 'mote-group'
  const tabs = Array.from({ length: count }, (_, index) => {
    const base = index === 0 ? defaultTab : { ...createWorkbenchTab(`split-${index}`, {
      kind: 'agent', phase: 'attached', regionId: `agent-${index}`, workspaceId, sessionId: `other-${index}`
    }), topicId: defaultTab.topicId }
    return workbenchTabs.addWorkbenchRegion(base, base.layout.activeRegionId, 'right', {
      kind: 'launcher', workspaceId, regionId: `neighbor-${index}`
    })
  })
  const prepare = vi.fn().mockRejectedValue(new Error('Stop at the captured close request'))
  const reportError = vi.fn()
  useAppStore.setState(state => ({
    tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])),
    sessions: [...state.sessions, ...tabs.slice(1).map((_, index) => composerSession(`other-${index + 1}`))],
    layouts: { [workspaceId]: createWorkspaceLayout(groupId, tabs.map(tab => tab.id)) },
    activeWorkspaceId: workspaceId, prepareWorkbenchClose: prepare, reportError
  }))
  const reads = vi.spyOn(topics, 'scratchTopicsForWorkspace')
  const surface = (visible: boolean) => <WorkspaceWorkbench workspaceId={workspaceId} topicId={defaultTab.topicId} interactiveResize={false} visible={visible} />
  await dom.render(surface(true))
  const close = () => dom.container.querySelector<HTMLButtonElement>('[data-workbench-region-id="default-region"] .workbench-region__close')!
  expect(dom.container.querySelectorAll('[data-workbench-region-id] .workbench-region__close')).toHaveLength(count * 2)
  const launcher = () => dom.container.querySelector('[data-workbench-region-id="neighbor-0"]')?.textContent
  expect(close()).toBeTruthy()
  reads.mockClear()
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: {
    type: 'agent-status', agentSessionId: executionAgent.id, state: 'working',
    evidence: { source: 'native-hook', observedAt: 3, run: executionAgent.control.run }
  } }))
  expect(sessionPresentationById(useAppStore.getState().sessions).get(executionAgent.id)?.status.observedAt).toBe(3)
  expect(reads).not.toHaveBeenCalled()
  await dom.render(surface(false))
  const conversation = { hostId: defaultAgent.hostId, sessionId: defaultAgent.id, displayWorkspaceId: workspaceId,
    groupId, tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }
  const pinned = { ...moteTopics[0]!, quickMode: { status: 'saved' as const, defaults: { executorId: 'saved-missing', conversation }, version: 'saved' } }
  const publish = (topic: typeof moteTopics[number]) => useAppStore.setState({ scratchTopicSnapshots: { [workspaceId]: {
    scope: topics.scratchTopicsScope(scratchWorkspace), revision: 1, topics: [topic], error: null, reading: false
  } } })
  await act(async () => publish(pinned))
  await dom.render(surface(true))
  expect(launcher()).toContain('saved-missing')
  await act(async () => close().click())
  expect(prepare).not.toHaveBeenCalled()
  expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('main Agent conversation stays open') }), expect.anything())
  await act(async () => publish(moteTopics[0]!))
  expect(launcher()).not.toContain('saved-missing')
  await act(async () => close().click())
  expect(prepare).toHaveBeenCalledExactlyOnceWith({ target: { kind: 'region', displayWorkspaceId: workspaceId,
    groupId, tabId: defaultTab.id, regionId: conversation.regionId }, keepAgentSessions: false })
})

it('the mounted Workbench uses its cheap-facts mode cache and preserves invalidation', async () => {
  const ids = Array.from({ length: 32 }, (_, n) => `workbench-${n}`)
  const tabs = Object.fromEntries(ids.map((id, n) => {
    const tab = createWorkbenchTab(`tab-${n}`, { kind: 'agent', phase: 'attached', regionId: `region-${n}`, workspaceId: 'workspace', sessionId: id })
    return [tab.id, tab]
  }))
  useAppStore.setState({ sessions: [...ids.map(id => composerSession(id)), composerSession('unrelated')], tabs,
    layouts: { workspace: createWorkspaceLayout('group', Object.keys(tabs)) }, viewModes: {}, scratchTopicSnapshots: {},
    agentComposerDrafts: {}, timelines: {}, workbenchSpaceSelection: null })
  const walks = vi.spyOn(topics, 'scratchTopicsForConfig')
  await dom.render(<WorkspaceWorkbench workspaceId="workspace" interactiveResize={false} visible />)
  expect(dom.container.querySelectorAll('[data-workbench-tab-id]').length).toBeGreaterThan(0)
  expect(walks.mock.calls.length).toBeGreaterThan(0)
  expect(speakerMetadataReads.count).toBeGreaterThan(0)
  walks.mockClear()
  speakerMetadataReads.count = 0
  for (let n = 0; n < 8; n++) await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session, updatedAt: n + 2 })) })))
  expect(speakerMetadataReads.count).toBe(0)
  expect(walks.mock.calls.length).toBe(0)
  await act(async () => useAppStore.setState({ config: structuredClone(composerConfig) }))
  expect(walks.mock.calls.length).toBe(0)
  await act(async () => useAppStore.setState({ config: { ...composerConfig, workspaces: [scratchWorkspace, ...composerConfig.workspaces] } }))
  expect(walks.mock.calls.length).toBeGreaterThan(0)
  await act(async () => useAppStore.setState(state => ({ viewModes: { ...state.viewModes, [ids[0]!]: 'activity' } })))
  expect(dom.container.querySelector('.activity-feed')).not.toBeNull()
  await act(async () => useAppStore.setState(state => ({ viewModes: { ...state.viewModes, [ids[0]!]: 'terminal' } })))
  expect(useAppStore.getState().viewModes[ids[0]!]).toBe('terminal')
})

it('accepted submits protect an immediate remount duplicate, release expired prompts and preserve failed retries', async () => {
  const guard = new ComposerResubmitGuard()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] })
  try {
    vi.setSystemTime(_tailFixtureEpoch(0, 0, 10_000))
    const retained = Object.getOwnPropertyDescriptor(guard, 'submissions')!.value as Map<string, { text: string; at: number }>
    for (let n = 0; n < 100; n++) guard.record(`guard-${n}`, 'Large accepted prompt '.repeat(1000))
    expect(vi.getTimerCount()).toBe(1)
    expect(retained.size).toBe(100)
    expect(guard.isDuplicate('guard-0', 'Large accepted prompt '.repeat(1000))).toBe(true)
    vi.setSystemTime(_tailFixtureEpoch(0, 0, -1_000_000)) // A wall-clock adjustment must not extend a transient duplicate gate.
    await vi.advanceTimersByTimeAsync(400)
    guard.record('guard-0', 'new prompt')
    await vi.advanceTimersByTimeAsync(400)
    expect(retained.size).toBe(1)
    expect(guard.isDuplicate('guard-0', 'new prompt')).toBe(true)
    await vi.advanceTimersByTimeAsync(400)
    expect(retained.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(guard.isDuplicate('guard-0', 'new prompt')).toBe(false)
  } finally { vi.useRealTimers() }

  const send = vi.fn<ReturnType<typeof useAppStore.getState>['send']>(() => true)
  const session = composerSession('resubmit')
  useAppStore.setState({ sessions: [session], agentComposerDrafts: { resubmit: 'Exact accepted prompt' }, send })
  await dom.render(<AgentSessionComposer sessionId="resubmit" />)
  const submit = async () => { await act(async () => dom.container.querySelector('.ProseMirror')!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))) }
  await submit()
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0]).toEqual(['resubmit', 'Exact accepted prompt', expect.any(Function), 'manual', undefined,
    expect.objectContaining({ originalSession: expect.objectContaining({ control: session.control }) })])
  await dom.render(<div />)
  await act(async () => useAppStore.getState().setAgentComposerDraft('resubmit', 'Exact accepted prompt'))
  await dom.render(<AgentSessionComposer sessionId="resubmit" />)
  await submit()
  expect(send).toHaveBeenCalledTimes(1)
  // A refusal never enters the application-run guard and keeps the exact draft retryable.
  send.mockReturnValueOnce(false)
  await act(async () => useAppStore.getState().setAgentComposerDraft('resubmit', 'Retry refused prompt'))
  await submit()
  expect(dom.draft('resubmit')).toBe('Retry refused prompt')
  await submit()
  expect(send).toHaveBeenCalledTimes(3)
  await act(async () => useAppStore.getState().setAgentComposerDraft('resubmit', 'Exact accepted prompt'))
  await new Promise(resolve => setTimeout(resolve, RESUBMIT_WINDOW_MS + 20))
  await submit()
  expect(send).toHaveBeenCalledTimes(4)
})

it('the actual Pane keeps cross-session speaker identity and its reading Range through hidden updates', async () => {
  const native = await nativeHistoryFixture('codex', '', { agentSessionId: 'speaker-recipient' })
  speakerFixtureCleanup.push(async () => { expect(native.controls.every(control => control.mock.calls.length === 0)).toBe(true); await native.close() })
  const recipient = { ...composerSession('speaker-recipient'), workspacePath: native.root }, speaker = { ...composerSession('recorded-speaker'), workspacePath: native.root }
  const captured = { id: 'recorded-agent-input', agentSessionId: recipient.id, kind: 'user_message' as const,
    source: 'user' as const, status: 'complete' as const, createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1),
    title: 'Captured agent input', content: 'Original related speaker passage', authorAgentSessionId: speaker.id }
  await native.store.applyTimelineMutation({ type: 'append', agentSessionId: recipient.id, item: captured })
  await desktopConversationReadBridge(native, speakerFixtureCleanup)
  const reading = vi.spyOn(api.conversation, 'readAgentConversation'), watching = vi.spyOn(api.conversation, 'observeConversation')
  useAppStore.setState({ config: { ...composerConfig, workspaces: [{ ...composerConfig.workspaces[0]!, path: native.root }] }, sessions: [recipient, speaker, composerSession('unrelated')],
    agentNames: { [speaker.id]: 'Original related speaker' }, viewModes: { [recipient.id]: 'activity' },
    timelines: { [recipient.id]: { agentSessionId: recipient.id, revision: 1, items: [captured] } },
    agentComposerDrafts: { [recipient.id]: 'Keep exact input' }, recoveryCandidates: [], pendingAgentLaunches: {} })
  const graph = desktopSpatialGraph(useAppStore.getState(), [])
  let current = graph
  vi.spyOn(storeModule, 'currentCoreSpatialGraph').mockImplementation(() => current)
  const deliveries: string[][] = []
  const publishGoal = async (hostId: string, agentSessionId: string) => {
    const scopes: string[] = []
    vi.stubGlobal('__agentmuxRetainedListener', (action: string, kind: string, scope: { sessionIds: string[]; pane?: unknown }) => {
      if (action === 'notify' && kind === 'sessionPane') scopes.push(scope.pane ? 'pane' : scope.sessionIds.join(','))
    })
    current = { ...graph, resources: { [goalDiscussionBindingKey('other-occurrence')]: {
      schema: 'agentmux.goal-discussion-binding.v1', tabId: 'another-tab', regionId: 'another-region',
      recipient: { kind: 'agent', hostId, agentSessionId }
    } } }
    try { await act(async () => useAppStore.setState({ demands: {} })) }
    finally { Reflect.deleteProperty(globalThis, '__agentmuxRetainedListener') }
    deliveries.push([...new Set(scopes)])
  }
  await dom.render(<SessionPane sessionId={recipient.id} surfaceKind="agent" interactiveResize={false} visible linkOrigin={{ workspaceId: 'workspace' }} />)
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Original related speaker passage'))
  await vi.waitFor(async () => { await act(async () => {}); expect(dom.container.querySelector('[data-project-workspace-id][title^="Original related speaker"]')).not.toBeNull() })
  expect([...reading.mock.calls, ...watching.mock.calls].some(([reference]) => reference.hostId === recipient.hostId && reference.agentSessionId === recipient.id)).toBe(true)
  expect(dom.container.textContent).toContain('Original related speaker')
  await publishGoal(recipient.hostId, recipient.id)
  const editor = dom.container.querySelector('.ProseMirror')
  const body = dom.container.querySelector<HTMLElement>('[data-conversation-layout-key] .log-turn__text')
  expect(body).not.toBeNull()
  const selectedText = body!.querySelector('p')!.firstChild!, range = document.createRange()
  range.setStart(selectedText, 3); range.setEnd(selectedText, 11)
  const selectedBody = range.toString()
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range); body!.scrollTop = 9
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, [speaker.id]: 'Fresh related speaker' } })))
  expect(dom.container.textContent).toContain('Fresh related speaker')
  const authorAvatar = () => dom.container.querySelector<HTMLElement>('[data-project-workspace-id][title^="Fresh related speaker"]')
  expect(authorAvatar()).not.toBeNull()
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, workspaces: state.config!.workspaces.map(workspace => ({ ...workspace, name: 'Updated original project' })) } })))
  expect(authorAvatar()?.title).toContain('Updated original project')
  const authorRepo = native.root + '/author-repo'
  const firstTree = { ...composerConfig.workspaces[0]!, id: 'author-first-tree', name: 'Author project', path: authorRepo + '/first', repoPath: authorRepo, branch: 'first' }
  const secondTree = { ...firstTree, id: 'author-second-tree', path: authorRepo + '/second', branch: 'second' }
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces, firstTree, secondTree] },
    sessions: state.sessions.map(session => session.id === speaker.id ? { ...session, workspacePath: secondTree.path } : session) })))
  expect(authorAvatar()?.dataset.projectWorkspaceId).toBe(firstTree.id)
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, workspaces: state.config!.workspaces.filter(workspace => workspace.id !== firstTree.id) } })))
  expect(authorAvatar()?.dataset.projectWorkspaceId).toBe(secondTree.id)
  await act(async () => useAppStore.setState(state => ({
    config: { ...state.config!, workspaces: [...state.config!.workspaces, { ...state.config!.workspaces[0]!, id: 'speaker-other-host', hostId: 'other-host', path: state.sessions.find(session => session.id === speaker.id)!.workspacePath, name: 'Exact other Host project' }] },
    sessions: state.sessions.map(session => session.id === speaker.id && session.kind === 'agent' ? { ...session, hostId: 'other-host', control: { ...session.control, hostId: 'other-host' } } : session)
  })))
  expect(authorAvatar()?.dataset.projectWorkspaceId).toBe('speaker-other-host')
  expect(authorAvatar()?.title).toContain('Exact other Host project')
  await publishGoal('other-host', speaker.id)
  await publishGoal('other-host', 'unrelated')
  // The first two changes affect the original recipient. The third only removes the speaker's Goal.
  expect(deliveries).toEqual([['pane'], ['pane'], []])
  const pane = (visible: boolean) => <SessionPane sessionId={recipient.id} surfaceKind="agent" interactiveResize={false} visible={visible} linkOrigin={{ workspaceId: 'workspace' }} />
  await dom.render(pane(false))
  await act(async () => useAppStore.setState(state => ({ agentNames: { ...state.agentNames, [speaker.id]: 'Name changed while hidden' },
    sessions: state.sessions.map(session => session.id === recipient.id && session.kind === 'agent' ? { ...session, turnUsage: { context: { usedTokens: 250, capacityTokens: 1000 }, inputTokens: 240, outputTokens: 10, totalTokens: 250, observedAt: _tailFixtureEpoch(0, 0, 2) } } : session) })))
  await dom.render(pane(true))
  expect(dom.container.textContent).toContain('Name changed while hidden')
  expect(dom.container.querySelector('.composer__context')?.getAttribute('aria-label')).toContain('25%')
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(dom.container.querySelector('[data-conversation-layout-key] .log-turn__text')).toBe(body)
  expect(window.getSelection()!.toString()).toBe(selectedBody)
  expect([range.startContainer, range.startOffset, range.endContainer, range.endOffset]).toEqual([selectedText, 3, selectedText, 11])
  expect(body!.scrollTop).toBe(9)
  expect(dom.draft(recipient.id)).toBe('Keep exact input')
  window.getSelection()!.removeAllRanges()
})

it('a visible Composer observes a published in-place timeline revision without another changed fact', async () => {
  const own = { agentSessionId: 'timeline-own', revision: 1, items: [] as import('../src/shared/contracts').AgentTimelineSnapshot['items'] }
  useAppStore.setState({ sessions: [composerSession('timeline-own')], timelines: { 'timeline-own': own }, agentComposerDrafts: { 'timeline-own': 'Untouched draft' } })
  await dom.render(<AgentSessionComposer sessionId="timeline-own" visible />)
  own.items.push({ id: 'new-own-prompt', agentSessionId: 'timeline-own', kind: 'user_message', title: 'Prompt', source: 'user', status: 'complete', createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1), content: 'Fresh revision prompt' })
  own.revision++
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines } })))
  expect(dom.container.querySelector('.composer-agent-identity button')?.getAttribute('aria-label')).toContain('Fresh revision prompt')
  expect(dom.draft('timeline-own')).toBe('Untouched draft')
})

it('the shared notification owner subscribes once and releases its final mounted listener', async () => {
  const active = new Set<unknown>(), original = useAppStore.subscribe
  const spy = vi.spyOn(useAppStore, 'subscribe').mockImplementation(listener => {
    active.add(listener)
    const off = original(listener)
    return () => { active.delete(listener); off() }
  })
  const host = document.createElement('div'), root = createRoot(host)
  function Probe({ id }: { id: string }) {
    const scope = useMemo(() => ({ sessionIds: [id], navigation: false }), [id])
    const draft = useObservedAppStore('composer', false, scope, state => state.agentComposerDrafts[id])
    const name = useObservedAppStore('composer', false, scope, state => state.agentNames[id])
    return <output>{draft}{name}</output>
  }
  try {
    await act(async () => root.render(<>{Array.from({ length: 32 }, (_, n) => <Probe id={`probe-${n}`} key={n} />)}</>))
    expect(active.size).toBe(1)
    expect(spy).toHaveBeenCalledTimes(1)
    await act(async () => root.unmount())
    expect(active.size).toBe(0)
    const before = checks()
    useAppStore.setState({ agentNames: { 'probe-0': 'After disposal' } })
    expect(checks()).toEqual(before)
  } finally { spy.mockRestore(); host.remove() }
})

async function retainedConfigurationScene(count: number) {
  const sessions = Array.from({ length: count }, (_, index) => composerSession(`retained-config-${index}`))
  const topic = moteTopic(ordinaryTopicId, 'Original topic', false)
  const config = { ...composerConfig, workspaces: [...composerConfig.workspaces, scratchWorkspace],
    composerShortcuts: [{ id: 'prompt', keyword: 'brief', label: 'Brief', body: 'Write a brief' }] }
  useAppStore.setState({ config, sessions, activeWorkspaceId: 'workspace',
    viewModes: Object.fromEntries(sessions.map(({ id }) => [id, 'terminal' as const])),
    agentComposerDrafts: Object.fromEntries(sessions.map(({ id }) => [id, `Draft ${id}`])),
    scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: topics.scratchTopicsScope(scratchWorkspace),
      revision: 1, reading: false, error: null, topics: [topic] } } })
  const render = (visible: boolean) => dom.render(<>{sessions.map(({ id }) => <SessionPane key={id}
    sessionId={id} surfaceKind="agent" interactiveResize={false} visible={visible} linkOrigin={{ workspaceId: 'workspace' }} />)}</>)
  await render(true)
  await render(false)
  const editors = [...dom.container.querySelectorAll<HTMLElement>('.ProseMirror')]
  expect(editors).toHaveLength(count)
  expect(dom.container.querySelectorAll('[data-pty-paint]')).toHaveLength(count)
  const retained = () => {
    const state = useAppStore.getState()
    expect(state.sessions).toBe(sessions)
    expect([...dom.container.querySelectorAll('.ProseMirror')]).toEqual(editors)
    expect(editors.map(editor => editor.textContent)).toEqual(sessions.map(({ id }) => state.agentComposerDrafts[id]))
  }
  return { config, topic, render, retained, first: sessions[0]!, editor: editors[0]! }
}

function hiddenCommits() {
  const { sessionPane, composer } = rendererPerformance.snapshot().consumers
  return { pane: sessionPane.hidden.commits, composer: composer.hidden.commits }
}

it.each([1, 16])('unrelated Tab and layout edits skip %i retained Panes in the same display group', async count => {
  const sessions = Array.from({ length: count }, (_, i) => composerSession(`retained-tab-${i}`))
  const workspace = composerConfig.workspaces[0]!
  const spaceId = workspaceProjectId(workspace)
  const space = { spaceId, zoneId: spatialAddresses.workspaceZoneId(spaceId, workspace.id) }
  const tabs = Object.fromEntries(sessions.map(({ id }) => [id, createWorkbenchTab(id, {
    kind: 'agent', phase: 'attached', regionId: `region-${id}`, workspaceId: 'workspace', sessionId: id
  })]))
  for (const tab of Object.values(tabs)) tab.space = { ...space }
  const extra = createWorkbenchTab('extra', browser)
  extra.space = { ...space }
  const ids = Object.keys(tabs)
  const layout = createWorkspaceLayout('group', [...ids, extra.id])
  useAppStore.setState({ config: composerConfig, sessions, tabs: { ...tabs, [extra.id]: extra },
    layouts: { workspace: layout }, activeWorkspaceId: 'workspace', workbenchSpaceSelection: null,
    agentComposerDrafts: Object.fromEntries(ids.map(id => [id, `Draft ${id}`])),
    viewModes: Object.fromEntries(ids.map(id => [id, 'terminal' as const])) })
  const draw = (visible: boolean) => dom.render(<>{ids.map(id => <SessionPane key={id} sessionId={id} surfaceKind="agent"
    interactiveResize={false} visible={visible} linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'group',
      tabId: id, regionId: `region-${id}`, sessionId: id }} />)}</>)
  await draw(true)
  await draw(false)
  const editors = [...dom.container.querySelectorAll<HTMLElement>('.ProseMirror')]
  expect(editors).toHaveLength(count)
  const before = checks()
  await act(async () => useAppStore.setState({ tabs: { ...tabs, [extra.id]: { ...extra, name: 'Renamed' } } }))
  const renamed = checks()
  await act(async () => useAppStore.setState({ tabs, layouts: { workspace: createWorkspaceLayout('group', ids) } }))
  const removed = checks()
  await act(async () => useAppStore.setState({ tabs: { ...tabs, [extra.id]: extra }, layouts: { workspace: layout } }))
  const added = checks()
  console.log(JSON.stringify({ count, retainedTabChecks: renamed.pane - before.pane,
    retainedRemovalChecks: removed.pane - renamed.pane, retainedAdditionChecks: added.pane - removed.pane }))
  expect.soft(renamed).toEqual(before)
  expect.soft(removed).toEqual(before)
  expect.soft(added).toEqual(before)
  const id = ids[0]!
  await act(async () => useAppStore.setState({ tabs: { ...tabs, [extra.id]: extra, [id]: { ...tabs[id]!, name: 'Original renamed' } } }))
  expect(checks().pane).toBeGreaterThan(added.pane)
  await act(async () => useAppStore.getState().setAgentComposerDraft(id, 'Related edit'))
  expect(editors[0]!.textContent).toBe('Related edit')
  await draw(true)
  expect([...dom.container.querySelectorAll('.ProseMirror')]).toEqual(editors)
  expect(editors[0]!.getAttribute('contenteditable')).toBe('true')
})

it('keeps file links on the original resource across repeated displays, removal and conflicting Zone facts', async () => {
  const workspace = composerConfig.workspaces[0]!
  const other = { ...workspace, id: 'other', path: _hygiene_fixturePath('other-repo') }
  const session = composerSession('shared-display')
  const tab = createWorkbenchTab('shared', { kind: 'agent', phase: 'attached', regionId: 'agent',
    workspaceId: workspace.id, sessionId: session.id })
  const layouts = { [workspace.id]: createWorkspaceLayout('home', [tab.id]), [other.id]: createWorkspaceLayout('away', [tab.id]) }
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace, other] }, sessions: [session],
    layouts, tabs: { [tab.id]: tab }, scratchTopicSnapshots: {}, spaceZoneBindings: {} })
  function FileReader({ workspaceId, group }: { workspaceId: string; group: string }) {
    const scope = useMemo(() => ({ sessionIds: [session.id], navigation: false, pane: { tabId: tab.id, regionId: 'agent' } }), [])
    const selector = useMemo(() => createSessionProjectFileContextSelector(session.id, { workspaceId, tabGroupId: group,
      tabId: tab.id, regionId: 'agent', sessionId: session.id }, () => null), [workspaceId, group])
    const file = useObservedAppStore('sessionPane', false, scope, selector)
    return <output data-display={file.placement?.displayWorkspaceId} data-zone={file.placement?.space.zoneId}>{file.workspaceRoot}</output>
  }
  await dom.render(<><FileReader workspaceId={workspace.id} group="home" /><FileReader workspaceId={other.id} group="away" /></>)
  const displays = () => [...dom.container.querySelectorAll('output')].map(node => [node.dataset.display, node.textContent])
  const both = [[workspace.id, workspace.path], [other.id, workspace.path]]
  expect(displays()).toEqual(both)
  const zoneId = dom.container.querySelector('output')!.dataset.zone!
  expect(zoneId).toBeTruthy()
  await act(async () => useAppStore.setState({ layouts: { [other.id]: layouts[other.id]! } }))
  expect(displays()).toEqual([[undefined, ''], both[1]])
  const conflict = createWorkbenchTab('other-tab', { ...browser, workspaceId: other.id })
  conflict.space = { zoneId, spaceId: 'conflicting-space' }
  await act(async () => useAppStore.setState({ tabs: { [tab.id]: tab, [conflict.id]: conflict } }))
  expect(displays()).toEqual([[undefined, ''], [undefined, '']])
  await act(async () => useAppStore.setState({ tabs: { [tab.id]: tab } }))
  expect(displays()).toEqual([[undefined, ''], both[1]])
  await act(async () => useAppStore.setState({ layouts }))
  expect(displays()).toEqual(both)
})

it.each([1, 16])('retained configuration avoids unrelated settings commits across %i hidden workfaces', async count => {
  const { config, retained, editor, first, render } = await retainedConfigurationScene(count)
  const header = () => dom.container.querySelector('.agent-region-header')?.getAttribute('aria-label')
  expect(header()).toContain('Host This Mac')
  const before = hiddenCommits()
  const beforeChecks = checks()
  const receipt = structuredClone({ ...config, gitHistoryShowTime: false })
  await act(async () => useAppStore.getState().setConfig(receipt))
  expect(useAppStore.getState().config).toBe(receipt)
  const after = hiddenCommits()
  console.log(JSON.stringify({ count, publication: 'settings', pane: after.pane - before.pane, composer: after.composer - before.composer }))
  expect.soft(after).toEqual(before)
  expect.soft(checks()).toEqual(beforeChecks)
  // The next shared notification must not flush unrelated settings by reference.
  await act(async () => useAppStore.setState(state => ({ providerCatalogsByHost: { ...state.providerCatalogsByHost } })))
  expect.soft(hiddenCommits()).toEqual(before)
  retained()
  expect(editor.textContent).toBe(`Draft ${first.id}`)
  const relabeled = structuredClone(receipt)
  relabeled.hosts[0]!.label = 'Renamed workstation'
  await act(async () => useAppStore.getState().setConfig(relabeled))
  expect(header()).toContain('Host Renamed workstation')
  const renamed = structuredClone(relabeled)
  renamed.executors.codex!.label = 'Updated executor'
  await act(async () => useAppStore.getState().setConfig(renamed))
  expect(header()).toContain('Updated executor')
  await act(async () => useAppStore.getState().setAgentComposerDraft(first.id, 'Edited while hidden'))
  expect(editor.textContent).toBe('Edited while hidden')
  await render(true)
  retained()
})

it.each([1, 16])('retained configuration avoids unrelated Topic refresh commits across %i hidden workfaces', async count => {
  const { topic, retained } = await retainedConfigurationScene(count)
  let accept!: (value: typeof topic) => void
  const read = vi.spyOn(api.scratch, 'readTopic').mockImplementation(() => new Promise(resolve => { accept = resolve }))
  const before = hiddenCommits()
  let job!: Promise<void>
  await act(async () => { job = useAppStore.getState().refreshScratchTopics(scratchWorkspace.id, true, topic.id) })
  expect(read).toHaveBeenCalledWith(scratchWorkspace.id, topic.id)
  expect(useAppStore.getState().scratchTopicSnapshots[scratchWorkspace.id]?.reading).toBe(true)
  const updated = { ...topic, title: 'Edited elsewhere' }
  await act(async () => { accept(updated); await job })
  expect(useAppStore.getState().scratchTopicSnapshots[scratchWorkspace.id]).toMatchObject({ reading: false, topics: [updated] })
  const after = hiddenCommits()
  console.log(JSON.stringify({ count, publication: 'topic', pane: after.pane - before.pane, composer: after.composer - before.composer }))
  expect(after).toEqual(before)
  retained()
})

it('retained configuration keeps foreground speaker facts stable after a cloned receipt and the next notification', async () => {
  const { config, retained, render } = await retainedConfigurationScene(1)
  await render(true)
  const count = () => rendererPerformance.snapshot().consumers.sessionPane.visible.commits
  const before = count()
  await act(async () => useAppStore.getState().setConfig(structuredClone({ ...config, gitHistoryShowTime: false })))
  const published = count()
  await act(async () => useAppStore.setState(state => ({ providerCatalogsByHost: { ...state.providerCatalogsByHost } })))
  console.log(JSON.stringify({ foregroundReceipt: published - before, foregroundFollowing: count() - published }))
  expect(count()).toBe(before)
  const changed = structuredClone(config)
  changed.workspaces[0]!.name = 'Renamed original project'
  await act(async () => useAppStore.getState().setConfig(changed))
  expect(count()).toBeGreaterThan(before)
  retained()
})

it('retained configuration keeps Host path ambiguity and first logical match semantics confined to each publication', () => {
  const topic = moteTopic(ordinaryTopicId, 'Original', false)
  const logical = `${scratchWorkspace.path}/${scratchTopicDirectoryName(topic.id)}`
  const alias = _hygiene_fixturePath('alias')
  const original = { ...topic, confirmedDirectoryPaths: [alias, alias], identityDirectoryPath: alias, physicalDirectoryPath: alias }
  for (const [rows, path, expected] of [
    [[original], alias, topic.id],
    [[original, { ...original }], alias, null],
    [[original, { ...original, id: 'other' }], alias, null],
    [[topic, { ...topic, readError: 'Unknown' }], logical, topic.id],
    [[{ ...topic, readError: 'Unknown' }, topic], logical, null],
    [[{ ...topic, confirmedDirectoryPaths: [] }], logical, null],
    [[{ ...topic, confirmedDirectoryPaths: [logical] }, { ...topic, physicalDirectoryPath: logical }], logical, null]
  ] as const) {
    expect(scratchTopicIdFromWorkspacePath(scratchWorkspace.path, path, rows)).toBe(expected)
    expect(scratchTopicIdFromWorkspacePath(scratchWorkspace.path, path, indexScratchTopicPaths(rows))).toBe(expected)
  }
  const rows = [{ ...topic, physicalDirectoryPath: alias }]
  const read = () => scratchTopicIdFromWorkspacePath(scratchWorkspace.path, alias, rows)
  expect(read()).toBe(topic.id)
  rows[0]!.physicalDirectoryPath = logical
  expect(read()).toBeNull()
  rows.push({ ...topic, physicalDirectoryPath: alias })
  expect(read()).toBe(topic.id)
})

it('retained configuration follows Launcher Topics outside Scratch, including owner scope changes', async () => {
  const workspace = composerConfig.workspaces[0]!
  const snapshot = { scope: topics.scratchTopicsScope(workspace), revision: 1, reading: false, error: null,
    topics: [moteTopic(ordinaryTopicId, 'Original Mote', true)] }
  function Launcher() {
    return <output>{useLauncherMotePreferences(undefined, workspace.id, ordinaryTopicId).moteId}</output>
  }
  useAppStore.setState({ config: composerConfig, scratchTopicSnapshots: { [workspace.id]: { ...snapshot, topics: [] } } })
  await dom.render(<Launcher />)
  expect(dom.container.textContent).toBe('')
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [workspace.id]: snapshot } }))
  expect(dom.container.textContent).toBe(ordinaryTopicId)
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [workspace.id]: { ...snapshot, scope: topics.scratchTopicsScope(scratchWorkspace) } } }))
  expect(dom.container.textContent).toBe('')
})

it.each([1, 23])('unrelated typing avoids empty topic comparisons across %i visited Panes', async count => {
  const { render, retained } = await retainedConfigurationScene(count)
  const comparisons = { hidden: 0, withoutTopic: 0 }
  for (const visible of [false, true]) {
    if (visible) await render(true)
    // Count actual shallow-comparison work, including selectors outside the Pane's commit counters.
    const entries = vi.spyOn(Object, 'entries')
    try {
      for (const text of ['a', 'ab', 'abc']) {
        await act(async () => useAppStore.setState(state => ({
          agentComposerDrafts: editComposerDraft(state.agentComposerDrafts, 'other', text)
        })))
      }
      const empty = entries.mock.calls.filter(([value]) => {
        const fields = Object.values(value)
        return fields.length && fields.every(field => field === undefined)
      })
      comparisons[visible ? 'withoutTopic' : 'hidden'] = empty.length
    } finally { entries.mockRestore() }
    expect(dom.draft('other')).toBe('abc')
    retained()
  }
  expect(comparisons).toEqual({ hidden: 0, withoutTopic: 0 })
})

it('retained configuration keeps the visible Mote stable during a directory read and follows its new identity', async () => {
  seedMoteWorkface()
  const workspaceId = scratchWorkspace.id
  const snapshot = useAppStore.getState().scratchTopicSnapshots[workspaceId]!
  await dom.render(<SessionPane sessionId={defaultAgent.id} surfaceKind="agent" interactiveResize={false} visible
    linkOrigin={{ workspaceId, tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }} />)
  const commits = () => rendererPerformance.snapshot().consumers.sessionPane.visible.commits
  const before = commits()
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [workspaceId]: { ...snapshot, reading: true } } }))
  expect(commits()).toBe(before)
  const changed = moteTopics.map(topic => topic.id === defaultTab.topicId ? { ...topic, title: 'Renamed Mote' } : topic)
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [workspaceId]: { ...snapshot, topics: changed } } }))
  expect(commits()).toBeGreaterThan(before)
  expect(dom.draft(defaultAgent.id)).toBe('Default unsent')
})

it('the original Mote author and icon follow hidden topic edits without replacing the reading', async () => {
  seedMoteWorkface()
  const { id } = defaultAgent, workspaceId = scratchWorkspace.id
  const native = await nativeHistoryFixture('codex', '', { agentSessionId: id })
  speakerFixtureCleanup.push(async () => { await native.close() })
  const reply = { id: 'original-message', agentSessionId: id, kind: 'user_message' as const,
    source: 'user' as const, authorAgentSessionId: neighborAgent.id, status: 'complete' as const, title: 'Message', content: 'Keep this reading',
    createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1) }
  await native.store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: reply })
  await desktopConversationReadBridge(native, speakerFixtureCleanup)
  const state = useAppStore.getState(), snapshot = state.scratchTopicSnapshots[workspaceId]!
  const key = topicSpaceIconTarget(scratchWorkspace, moteTopics[0]!, state.spaceZoneBindings)!.key
  const session = { ...defaultAgent, providerId: native.session.providerId, control: { ...defaultAgent.control, run: native.session.run } }
  useAppStore.setState({ sessions: [session, neighborAgent], viewModes: { [id]: 'activity' }, spaceObjectIcons: { [key]: 'brain' },
    timelines: { [id]: { agentSessionId: id, revision: 1, items: [reply] } } })
  const show = (visible: boolean) => dom.render(<SessionPane sessionId={id} surfaceKind="agent" interactiveResize={false}
    visible={visible} linkOrigin={{ workspaceId, tabId: defaultTab.id, regionId: defaultTab.layout.activeRegionId }} />)
  await show(true)
  const author = () => dom.container.querySelector('[data-mote-author]')
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(author()?.querySelector('[data-space-icon="brain"]')).toBeTruthy()
  })
  const editor = dom.container.querySelector('.ProseMirror')
  const body = dom.container.querySelector('[data-conversation-layout-key] .log-turn__text')
  expect(body?.textContent).toContain(reply.content)
  const text = body!.querySelector('p')!.firstChild!, range = document.createRange()
  range.setStart(text, 5); range.setEnd(text, 9)
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range)
  body!.scrollTop = 9
  await show(false)
  const changed = moteTopics.map(topic => topic.id === defaultTab.topicId ? { ...topic, title: 'New owner name' } : topic)
  await act(async () => useAppStore.setState({ spaceObjectIcons: { [key]: 'rocket' },
    scratchTopicSnapshots: { [workspaceId]: { ...snapshot, topics: changed } } }))
  await show(true)
  expect(author()?.querySelector('[data-space-icon="rocket"]')).toBeTruthy()
  expect(author()?.getAttribute('title')).toBe('New owner name')
  expect(dom.container.querySelector('[data-conversation-layout-key] .log-turn__text')).toBe(body)
  expect(body!.scrollTop).toBe(9)
  expect(window.getSelection()!.toString()).toBe('this')
  window.getSelection()!.removeAllRanges()
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(dom.draft(id)).toBe('Default unsent')
  expect(native.controls.every(control => control.mock.calls.length === 0)).toBe(true)
})

it.each([1, 8])('active file changes skip %i visited hidden and unrelated visible Composers until reveal', async count => {
  const other = { ...composerConfig.workspaces[0]!, id: 'other', path: _hygiene_fixturePath('other') }
  const local = Array.from({ length: count }, (_, i) => composerSession(`local-${i}`))
  const unrelated = Array.from({ length: count }, (_, i) => ({ ...composerSession(`other-${i}`), workspacePath: other.path }))
  const sessions = [...local, ...unrelated]
  const files = ['first.ts', 'next.ts'].map(path => createWorkbenchTab(path, {
    kind: 'file', regionId: `file-${path}`, workspaceId: 'workspace', path }))
  useAppStore.setState({ config: { ...composerConfig, messageToolInitialLayout: 'two-line',
    workspaces: [...composerConfig.workspaces, other] }, sessions,
    tabs: Object.fromEntries(files.map(tab => [tab.id, tab])), layouts: { workspace: createWorkspaceLayout('group', files.map(tab => tab.id)) },
    activeWorkspaceId: 'workspace', mainSurface: 'workbench', workbenchSpaceSelection: null,
    agentComposerDrafts: { 'local-0': 'Original draft' }, lastActiveFileByWorkspace: { workspace: 'first.ts', other: 'unrelated.ts' } })
  const scene = (shown: number) => <>{sessions.map(({ id }, i) =>
    <section key={id} hidden={i >= shown && i < count}>
      <AgentSessionComposer sessionId={id} visible={i < shown || i >= count} />
    </section>)}</>
  const refs = (path: string) => dom.container.querySelectorAll(`button[aria-label="Reference ${path}"]`)
  const editors = () => [...dom.container.querySelectorAll('.ProseMirror')]
  await dom.render(scene(count))
  const original = editors()
  expect(original).toHaveLength(2 * count)
  expect(refs('first.ts')).toHaveLength(count)
  expect(refs('unrelated.ts')).toHaveLength(count)
  await dom.render(scene(0))
  const switchFile = async (path: string) => {
    const before = rendererPerformance.snapshot().consumers.composer
    let notified = 0, subscriptions = 0
    vi.stubGlobal('__agentmuxRetainedListener', (action: string, kind: string) => {
      if (kind === 'composer') action === 'notify' ? notified++ : subscriptions++
    })
    try { await act(async () => useAppStore.getState().activateTab('workspace', 'group', path, 'local')) }
    finally { Reflect.deleteProperty(globalThis, '__agentmuxRetainedListener') }
    expect(useAppStore.getState().lastActiveFileByWorkspace.workspace).toBe(path)
    const after = rendererPerformance.snapshot().consumers.composer
    const delta = (key: keyof typeof before) => ({
      checks: after[key].checks - before[key].checks, changes: after[key].changes - before[key].changes,
      commits: after[key].commits - before[key].commits
    })
    const current = editors()
    expect(current).toHaveLength(original.length)
    const remounts = current.filter((editor, index) => editor !== original[index]).length
    const cost = { notified, subscriptions, remounts, hidden: delta('hidden'), visible: delta('visible') }
    console.log('ACTIVE_FILE ' + JSON.stringify({ count, path, ...cost }))
    return cost
  }
  const quiet = { checks: 0, changes: 0, commits: 0 }
  expect(await switchFile('next.ts')).toEqual({ notified: 0, subscriptions: 0, remounts: 0, hidden: quiet, visible: quiet })
  await dom.render(scene(1))
  const visibleReference = () => dom.container.querySelector('section:not([hidden]) button[aria-label="Reference next.ts"]')
  expect(visibleReference()).not.toBeNull()
  const live = await switchFile('first.ts')
  expect(live).toMatchObject({ notified: 1, subscriptions: 0, remounts: 0, hidden: quiet, visible: { changes: 1, commits: 0 } })
  expect(live.visible.checks).toBeGreaterThan(0)
  expect(visibleReference()).toBeNull()
  expect(refs('first.ts')).toHaveLength(1)
  expect(refs('unrelated.ts')).toHaveLength(count)
  await act(async () => useAppStore.setState({ lastActiveFileByWorkspace: { other: 'unrelated.ts' } }))
  expect(refs('first.ts')).toHaveLength(0)
  await dom.render(scene(count))
  expect(refs('first.ts')).toHaveLength(0)
  expect(editors()[0]).toBe(original[0])
  expect(original[0]!.textContent).toBe('Original draft')
  expect(useAppStore.getState().sessions[0]).toBe(local[0])
})

it.each([1, 8])('shared Composer settings do not reread the active file of %i retained tool rows', async count => {
  const sessions = Array.from({ length: count }, (_, i) => composerSession(`tools-${i}`))
  let reads = 0
  const config = { ...composerConfig, messageToolInitialLayout: 'two-line' as const,
    workspaces: [composerConfig.workspaces[0]!, scratchWorkspace] }
  useAppStore.setState({ config, sessions, scratchTopicSnapshots: {}, lastActiveFileByWorkspace: {
    get workspace() { reads++; return 'original.ts' }
  } })
  const scene = (visible: boolean) => dom.render(<>{sessions.map(({ id }) =>
    <AgentSessionComposer key={id} sessionId={id} visible={visible} />)}</>)
  await scene(true)
  expect(dom.container.querySelectorAll('button[aria-label="Reference original.ts"]')).toHaveLength(count)
  expect(reads).toBeGreaterThan(0)
  await scene(false)
  const before = reads
  await act(async () => useAppStore.setState({ providerCatalogsByHost: { remote: [] } }))
  const provider = reads
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratchWorkspace.id]: {
    scope: topics.scratchTopicsScope(scratchWorkspace), revision: 1, reading: false, error: null,
    topics: [moteTopic('launcher:other', 'Other', false)]
  } } }))
  const scratch = reads
  await act(async () => useAppStore.setState({ config: { ...config, workspaces: [...config.workspaces,
    { ...config.workspaces[0]!, id: 'unrelated', path: _hygiene_fixturePath('unrelated') }] } }))
  expect({ provider: provider - before, scratch: scratch - provider, config: reads - scratch }).toEqual({ provider: 0, scratch: 0, config: 0 })
  await act(async () => useAppStore.setState({ lastActiveFileByWorkspace: { workspace: 'latest.ts' } }))
  await scene(true)
  expect(dom.container.querySelectorAll('button[aria-label="Reference latest.ts"]')).toHaveLength(count)
})

it('the active-file shortcut reads its expanded row, keeps attachments and inserts the revealed resource', async () => {
  const session = composerSession()
  useAppStore.setState({ sessions: [session], lastActiveFileByWorkspace: {},
    config: { ...composerConfig, messageToolInitialLayout: 'one-line' } })
  const render = (visible: boolean) => dom.render(<AgentSessionComposer sessionId={session.id} visible={visible} />)
  const choose = (workspace?: string) => act(async () => useAppStore.setState({ lastActiveFileByWorkspace: { workspace } }))
  const reference = (path: string) => `button[aria-label="Reference ${path}"]`
  await render(true)
  const editor = dom.container.querySelector('.ProseMirror')
  expect(editor).not.toBeNull()
  const before = rendererPerformance.snapshot().consumers.composer
  await choose('before.ts')
  expect(rendererPerformance.snapshot().consumers.composer).toEqual(before)
  await dom.click('button[aria-label="Show the message tool row"]')
  expect(dom.container.querySelector(reference('before.ts'))).not.toBeNull()
  await choose()
  expect(dom.container.querySelector(reference('before.ts'))).toBeNull()
  expect(dom.container.querySelector('button[aria-label="Reference files for the Agent to read"]')).not.toBeNull()
  await choose('assets/original.ts')
  await dom.click(reference('assets/original.ts'))
  const draft = dom.draft()!
  expect(expandSemanticReferences(draft)).toContain('@assets/original.ts')
  await render(false)
  await choose('src/latest.ts')
  await render(true)
  expect(dom.draft()).toBe(draft)
  expect(dom.container.querySelector(reference('assets/original.ts'))).toBeNull()
  await dom.click(reference('src/latest.ts'))
  const submitted = expandSemanticReferences(dom.draft()!)
  expect(submitted).toContain('Keep my draft')
  expect(submitted).toContain('@assets/original.ts')
  expect(submitted).toContain('@src/latest.ts')
  expect(submitted).not.toContain('before.ts')
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
})

it('retained configuration resolves tool and mounted Source file references on their original Hosts', async () => {
  const runtime = composerConfig.workspaces[0]!
  const resource = { ...runtime, id: 'resource', hostId: 'remote' }
  const session = { ...composerSession('bound'), workPlacement: { agentHostId: 'local', resourceHostId: resource.hostId },
    toolExecution: { bindingId: 'original', resourceHostId: resource.hostId, resourceRuntimeId: 'resource-runtime', workspacePath: resource.path } }
  useAppStore.setState({ config: { ...composerConfig, messageToolInitialLayout: 'two-line',
    hosts: [...composerConfig.hosts, { id: resource.hostId, kind: 'ssh', label: 'Remote host', hostname: 'resource-proof' }],
    workspaces: [runtime, resource] }, sessions: [session], lastActiveFileByWorkspace: { workspace: 'local.txt', resource: 'remote.txt' } })
  const reference = (name: string) => dom.container.querySelector(`button[aria-label="Reference ${name}.txt"]`)
  await dom.render(<AgentSessionComposer sessionId={session.id} visible />)
  expect(reference('remote')).not.toBeNull()
  expect(reference('local')).toBeNull()
  await act(async () => useAppStore.setState({ sessions: [{ ...session, workPlacement: { ...session.workPlacement, resourceHostId: null } }] }))
  expect(reference('remote')).toBeNull()
  expect(reference('local')).toBeNull()
  const target = { hostId: 'source', target: { reference: { runtimeId: 'source', spaceId: 'original-space' },
    regionId: 'original-region', runtimeId: 'source', agentSessionId: session.id, expectedRun: session.control.run } }
  await dom.render(<AgentSessionComposer sessionId={session.id} source={{ target, session }} resourceWorkspaceId={runtime.id} visible />)
  expect(reference('local')).not.toBeNull()
  expect(reference('remote')).toBeNull()
})

it.each([1, 16])('retained configuration shares the first Scratch lookup across %i Composers and skips reading and status changes', async count => {
  const sessions = Array.from({ length: count }, (_, index) => composerSession(`scratch-owner-${index}`))
  const config = { ...composerConfig, workspaces: [scratchWorkspace, ...composerConfig.workspaces] }
  let paths = 0
  const directory = Array.from({ length: 128 }, (_, index) => ({
    ...moteTopic(`launcher:probe-${index}`, 'Probe', false),
    get confirmedDirectoryPaths() { paths++; return [_hygiene_fixturePath(`other-${index}`)] }
  }))
  const snapshot = { scope: topics.scratchTopicsScope(scratchWorkspace), revision: 1, reading: false, error: null, topics: directory }
  useAppStore.setState({ config, sessions, scratchTopicSnapshots: {},
    viewModes: {},
    agentComposerDrafts: Object.fromEntries(sessions.map(({ id }) => [id, `Draft ${id}`])) })
  const lookups = vi.spyOn(topics, 'scratchTopicsForConfig')
  const present = (visible: boolean) => dom.render(<>{sessions.map(({ id }) => <AgentSessionComposer key={id} sessionId={id} visible={visible} />)}</>)
  await present(true)
  await present(false)
  const editors = [...dom.container.querySelectorAll('.ProseMirror')]
  expect(editors).toHaveLength(count)
  lookups.mockClear()
  const idle = checks().composer
  const initialRead = { ...snapshot, reading: true, topics: null }
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratchWorkspace.id]: initialRead } }))
  expect.soft(checks().composer).toBe(idle)
  await act(async () => useAppStore.setState(state => ({ providerCatalogsByHost: { ...state.providerCatalogsByHost } })))
  expect.soft(lookups.mock.calls.length).toBe(0)
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratchWorkspace.id]: snapshot } }))
  const first = paths
  paths = 0
  lookups.mockClear()
  await act(async () => useAppStore.getState().setConfig(structuredClone({ ...config, gitHistoryShowTime: false })))
  await act(async () => useAppStore.setState(state => ({ providerCatalogsByHost: { ...state.providerCatalogsByHost } })))
  expect.soft(lookups.mock.calls.length).toBe(0)
  lookups.mockClear()
  const before = checks()
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratchWorkspace.id]: { ...snapshot, reading: true } } }))
  const reading = paths, readingChecks = checks().composer - before.composer
  paths = 0
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: sessions[0]!.hostId, event: {
    type: 'agent-status', agentSessionId: sessions[0]!.id, state: 'working',
    evidence: { source: 'native-hook', observedAt: Date.now(), run: sessions[0]!.control.run }
  } }))
  expect(dom.container.querySelectorAll('[aria-label="Interrupt the current turn"]')).toHaveLength(1)
  const status = paths, rereads = lookups.mock.calls.length
  paths = 0
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratchWorkspace.id]: { ...snapshot, topics: [...directory] } } }))
  console.log(JSON.stringify({ count, first, reading, readingChecks, status, rereads, refreshed: paths }))
  expect({ first, reading, readingChecks, status, rereads, refreshed: paths }).toEqual({
    first: directory.length, reading: 0, readingChecks: 0, status: 0, rereads: 0, refreshed: directory.length
  })
  expect([...dom.container.querySelectorAll('.ProseMirror')]).toEqual(editors)
})

it('retained configuration refreshes the original prompt menu without replacing active input', async () => {
  const { config, retained, render } = await retainedConfigurationScene(1)
  const before = hiddenCommits()
  const receipt = structuredClone(config)
  receipt.composerShortcuts = []
  await act(async () => useAppStore.getState().setConfig(receipt))
  expect(hiddenCommits().composer).toBeGreaterThan(before.composer)
  await render(true)
  await dom.click('.composer-tool--mode')
  const commandMenu = () => dom.container.querySelector('[aria-label="Choose a command"]')
  expect(commandMenu()).toBeNull()
  await act(async () => useAppStore.getState().setConfig(structuredClone(config)))
  expect(commandMenu()).not.toBeNull()
  retained()
})

it('retained configuration updates a hidden Composer when a Topic confirms its original file owner', async () => {
  const topic = moteTopic(ordinaryTopicId, 'Editing topic', false)
  const session = { ...composerSession('original-topic'), workspacePath: _hygiene_fixturePath('topic-resource') }
  const path = _hygiene_fixturePath('topic-resource/related.ts')
  const config = { ...composerConfig, workspaces: [...composerConfig.workspaces, scratchWorkspace], messageToolInitialLayout: 'two-line' as const }
  useAppStore.setState({ config, sessions: [session], agentComposerDrafts: { [session.id]: 'Original input' },
    lastActiveFileByWorkspace: { [scratchWorkspace.id]: path },
    scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: topics.scratchTopicsScope(scratchWorkspace),
      revision: 1, reading: false, error: null, topics: [topic] } } })
  const scene = (visible: boolean) => dom.render(<SessionPane sessionId={session.id} surfaceKind="agent"
    interactiveResize={false} visible={visible} linkOrigin={{ workspaceId: scratchWorkspace.id }} />)
  const reference = () => dom.container.querySelector(`button[aria-label="Reference ${path}"]`)
  await scene(true)
  await scene(false)
  const editor = dom.container.querySelector('.ProseMirror')
  expect(editor?.textContent).toBe('Original input')
  expect(reference()).toBeNull()
  const read = vi.spyOn(api.scratch, 'readTopic').mockResolvedValueOnce({ ...topic, confirmedDirectoryPaths: [session.workspacePath] }).mockResolvedValueOnce(topic)
  const before = hiddenCommits()
  await act(async () => useAppStore.getState().refreshScratchTopics(scratchWorkspace.id, true, topic.id))
  expect(hiddenCommits().composer).toBeGreaterThan(before.composer)
  // A new tool scope builds its controls only on first presentation.
  await scene(true)
  expect(reference()).not.toBeNull()
  await scene(false)
  expect(reference()).not.toBeNull()
  await act(async () => useAppStore.getState().refreshScratchTopics(scratchWorkspace.id, true, topic.id))
  expect(read).toHaveBeenCalledTimes(2)
  expect(reference()).toBeNull()
  await scene(true)
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(editor?.textContent).toBe('Original input')
  expect(useAppStore.getState().sessions[0]).toBe(session)
})

it('a visited hidden Composer still refreshes its service and shared configuration facts without closing healthy input', async () => {
  const session = composerSession('shared-own')
  useAppStore.setState({ config: { ...composerConfig, messageToolInitialLayout: 'two-line' }, sessions: [session], error: null, lastError: null, errorNoticeContext: null,
    agentComposerDrafts: { [session.id]: 'Original editable draft' }, lastActiveFileByWorkspace: { workspace: _hygiene_fixturePath("repo/related.ts") } })
  const composer = (visible: boolean) => <AgentSessionComposer sessionId={session.id} resourceWorkspaceId="workspace" visible={visible} />
  await dom.render(composer(true))
  const editor = dom.container.querySelector('.ProseMirror')
  expect(editor).not.toBeNull()
  await dom.render(composer(false))
  const notices = () => dom.container.querySelector('button[aria-label^="Mailbox:"]')?.getAttribute('aria-label')
  expect(notices()).toContain('Notices 1 need attention')
  await act(async () => useAppStore.setState({ sessions: [{ ...session, timelineObservation: {
    run: session.control.run, code: 'HISTORY_READ_FAILED', message: 'Controlled history observation failed'
  } }] }))
  expect(notices()).toContain('Notices 2 need attention')
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(editor?.getAttribute('contenteditable')).toBe('true')
  expect(dom.draft(session.id)).toBe('Original editable draft')
  // A global configuration edit remains current even while the surface is retained.
  expect(dom.container.querySelector(("button[aria-label=\"Reference " + _hygiene_fixturePath("repo/related.ts") + "\"]"))).not.toBeNull()
  await act(async () => useAppStore.setState({ config: { ...composerConfig, workspaces: [] } }))
  expect(dom.container.querySelector(("button[aria-label=\"Reference " + _hygiene_fixturePath("repo/related.ts") + "\"]"))).toBeNull()
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(editor?.getAttribute('contenteditable')).toBe('true')
})

async function retainedNoticeScene(count: number) {
  const mounted = Array.from({ length: count }, (_, index) => composerSession(`notice-${index}`))
  const target = mounted[0]!, first = composerSession('first'), second = composerSession('second')
  target.timelineObservation = { run: target.control.run, code: 'HISTORY_READ_FAILED', message: 'Original observation failed' }
  const sessions = [...mounted, first, second]
  const origin = (id: string) => ({ workspaceId: 'workspace', tabGroupId: 'group', tabId: `tab-${id}`, regionId: `region-${id}` })
  const tabs = sessions.map(({ id }) => createWorkbenchTab(origin(id).tabId, { kind: 'agent', phase: 'attached',
    regionId: origin(id).regionId, workspaceId: 'workspace', sessionId: id }))
  useAppStore.setState({ sessions, tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])),
    layouts: { workspace: createWorkspaceLayout('group', tabs.map(tab => tab.id)) },
    mainSurface: 'agents', activeWorkspaceId: 'workspace', workbenchSpaceSelection: null,
    viewModes: Object.fromEntries(mounted.map(({ id }) => [id, 'terminal' as const])),
    agentComposerDrafts: { [target.id]: 'Original draft' }, noticeReadReceipts: {}, runtimeEndpointWarnings: [] })
  expect(useAppStore.getState().focusExecutionSession(first.id)).toBe(true)
  const show = (visible: boolean) => dom.render(<>{mounted.map(({ id }) => <SessionPane key={id} sessionId={id} surfaceKind="agent"
    interactiveResize={false} visible={visible} linkOrigin={origin(id)} />)}</>)
  await show(true)
  await show(false)
  const editors = [...dom.container.querySelectorAll('.ProseMirror')]
  expect(editors).toHaveLength(count)
  const checkOriginal = () => {
    expect([...dom.container.querySelectorAll('.ProseMirror')]).toEqual(editors)
    expect(editors[0]!.textContent).toBe('Original draft')
    expect(useAppStore.getState().sessions[0]!.control).toBe(target.control)
  }
  return { target, first, second, show, checkOriginal }
}

it.each([1, 500])('Region navigation skips scanning %i retained terminal views and associations', async count => {
  const { first, second, checkOriginal } = await retainedNoticeScene(1)
  const reads = vi.fn()
  function TerminalReader({ id }: { id: string }) {
    const scope = useMemo(() => ({ sessionIds: [], navigation: false, terminal: { hostId: 'local', regionId: id } }), [id])
    useObservedAppStore('terminal', false, scope, state => { reads(); return state.regionCaretFocus?.regionId === id })
    useLayoutEffect(() => observeTerminalAssociation(id, reads), [id])
    return null
  }
  function NavigationReader() {
    const scope = useMemo(() => ({ sessionIds: [first.id], navigation: true }), [])
    return useObservedAppStore('sessionPane', true, scope, state => state.workbenchSpaceSelection?.tabId)
  }
  const output = document.createElement('div'), root = createRoot(output)
  const visits: string[] = []
  let registry!: Map<unknown, unknown>
  vi.stubGlobal('__agentmuxRetainedListener', (action: string, kind: string, _scope: unknown, subscriptions: typeof registry) => {
    if (action === 'subscribe' && kind === 'terminal') registry = subscriptions
  })
  vi.stubGlobal('__agentmuxRetainedScopeVisit', (kind: string) => visits.push(kind))
  try {
    await act(async () => root.render(<><NavigationReader />{Array.from({ length: count }, (_, i) =>
      <TerminalReader key={i} id={`retained-${i}`} />)}</>))
    expect(reads.mock.calls.length).toBeGreaterThanOrEqual(2 * count)
    expect(registry.size).toBeGreaterThanOrEqual(2 * count)
    // Iterating before filtering can leave both the admitted group and callback count unchanged.
    const scans = [vi.spyOn(registry, Symbol.iterator), vi.spyOn(registry, 'entries'), vi.spyOn(registry, 'keys'),
      vi.spyOn(registry, 'values'), vi.spyOn(registry, 'forEach')]
    reads.mockClear()
    const prior = useAppStore.getState().workbenchSpaceSelection
    expect(output.textContent).toBe(`tab-${first.id}`)
    visits.length = 0
    await act(async () => useAppStore.getState().focusRegion('workspace', `tab-${second.id}`, `region-${second.id}`))
    expect(output.textContent).toBe(`tab-${second.id}`)
    expect(visits).toContain('sessionPane')
    expect.soft(visits.filter(kind => kind === 'terminal')).toHaveLength(0)
    visits.length = 0
    await act(async () => useAppStore.setState({ workbenchSpaceSelection: prior }))
    expect(output.textContent).toBe(`tab-${first.id}`)
    expect(visits).toHaveLength(1)
    for (const scan of scans) expect(scan).not.toHaveBeenCalled()
    expect(reads).not.toHaveBeenCalled()
    checkOriginal()
  } finally {
    Reflect.deleteProperty(globalThis, '__agentmuxRetainedListener')
    Reflect.deleteProperty(globalThis, '__agentmuxRetainedScopeVisit')
    await act(async () => root.unmount())
  }
})

it.each([1, 29])('retained receipt selectors ignore unrelated input, status and focus with %i mounted pairs', async count => {
  const reads = { local: 0, shared: 0 }
  vi.stubGlobal('__agentmuxReceiptSelection', (kind: keyof typeof reads) => { reads[kind]++ })
  try {
    const { target, first, second, checkOriginal, show } = await retainedNoticeScene(count)
    expect(reads.local).toBeGreaterThanOrEqual(count)
    expect(reads.shared).toBeGreaterThanOrEqual(count)
    const before = checks(), receipts = useAppStore.getState().noticeReadReceipts
    reads.local = reads.shared = 0
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: first.hostId, event: {
      type: 'agent-status', agentSessionId: first.id, state: 'working',
      evidence: { source: 'native-hook', observedAt: Date.now(), run: first.control.run }
    } }))
    expect(useAppStore.getState().sessions.at(-2)?.status.state).toBe('working')
    await act(async () => useAppStore.getState().setAgentComposerDraft(first.id, 'Other draft'))
    expect(dom.draft(first.id)).toBe('Other draft')
    await act(async () => { expect(useAppStore.getState().focusExecutionSession(second.id)).toBe(true) })
    expect(useAppStore.getState().workbenchSpaceSelection?.tabId).toBe(`tab-${second.id}`)
    expect(useAppStore.getState().noticeReadReceipts).toBe(receipts)
    console.log('RECEIPT_SELECTIONS ' + JSON.stringify({ count, ...reads, commits: checks().commits - before.commits }))
    expect(reads).toEqual({ local: 0, shared: 0 })
    expect(checks()).toEqual(before)
    const notice = sessionServiceNotices(target).find(item => item.id === 'timeline-observation')!
    expect(notice.readKey).toBeTruthy()
    const mailbox = () => dom.container.querySelector('button[aria-label^="Mailbox:"]')?.getAttribute('aria-label')
    const unread = mailbox()
    expect(unread).toContain('Notices 2 need attention')
    await act(async () => useAppStore.setState({ noticeReadReceipts: {
      'global:sessions': { [notice.readKey!]: serviceNoticeFingerprint(notice) }
    } }))
    expect(mailbox()).toContain('Notices 1 need attention')
    expect(reads.local).toBeGreaterThan(0)
    expect(reads.shared).toBeGreaterThan(0)
    await act(async () => useAppStore.setState({ noticeReadReceipts: {} }))
    expect(mailbox()).toBe(unread)
    await show(true)
    checkOriginal()
    await dom.render(null)
    reads.local = reads.shared = 0
    await act(async () => useAppStore.setState({ noticeReadReceipts: { [target.id]: { local: 'read' } } }))
    expect(reads).toEqual({ local: 0, shared: 0 })
  } finally { Reflect.deleteProperty(globalThis, '__agentmuxReceiptSelection') }
})

it.each([1, 29])('reading another Session in the global inbox bypasses %i different shared keys', async count => {
  const { first, target, show, checkOriginal } = await retainedNoticeScene(count)
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => ({ ...session,
    timelineObservation: { run: session.control.run, code: 'HISTORY_READ_FAILED', message: 'Original observation failed' }
  })) })))
  const center = document.createElement('div'), root = createRoot(center)
  const noticeKey = (session: typeof first) => JSON.stringify([session.hostId, session.id, 'timeline-observation'])
  const row = (session: typeof first) => currentNotificationRows(center).find(item => item.dataset.noticeId === noticeKey(session))
  const reads = { local: 0, shared: 0 }
  try {
    await act(async () => root.render(<GlobalSystemNotices />))
    await toggleNotificationCenter(center, 'open')
    await expandNotificationGroups(center)
    expect(row(first)?.dataset.unread).toBe('true')
    expect(row(target)?.dataset.unread).toBe('true')
    vi.stubGlobal('__agentmuxReceiptSelection', (kind: keyof typeof reads, scope: string) => {
      if (!scope.startsWith('global:')) reads[kind]++
    })
    const before = checks()
    await act(async () => row(first)!.querySelector<HTMLButtonElement>('.notification-item__read')!.click())
    expect(row(first)?.dataset.unread).toBe('false')
    expect(row(target)?.dataset.unread).toBe('true')
    expect(useAppStore.getState().noticeReadReceipts['global:sessions']?.[noticeKey(first)]).toBeTruthy()
    console.log('OTHER_SESSION_READ ' + JSON.stringify({ count, ...reads, commits: checks().commits - before.commits }))
    expect(reads).toEqual({ local: 0, shared: 0 })
    expect(checks()).toEqual(before)
    await act(async () => row(target)!.querySelector<HTMLButtonElement>('.notification-item__read')!.click())
    expect(row(target)?.dataset.unread).toBe('false')
    expect(reads.shared).toBeGreaterThan(0)
    expect(dom.container.querySelector('button[aria-label^="Mailbox:"]')?.getAttribute('aria-label')).toContain('Notices 1 need attention')
    await show(true)
    checkOriginal()
  } finally {
    Reflect.deleteProperty(globalThis, '__agentmuxReceiptSelection')
    await act(async () => root.unmount())
  }
})

it.each([1, 2048])('a single acknowledgement avoids a second traversal of %i unrelated inboxes and receipts', async count => {
  const owner = 'global:sessions'
  const prior = Object.fromEntries(Array.from({ length: count }, (_, i) => [`old-${i}`, 'read']))
  const receipts: Record<string, Record<string, string>> = { ...Object.fromEntries(Object.keys(prior).map(id => [id, { local: 'read' }])), [owner]: prior }
  const item: ServiceNoticeItem = { id: 'current', readKey: 'original', cause: 'original', notice: { kind: 'indeterminate',
    notice: { step: 'Observing', mode: 'Incomplete', restore: 'Refresh' } } }
  function Reader() {
    const inbox = useServiceNotices('local-owner', [item])
    return <button onClick={() => inbox.acknowledge(inbox.unread)}>{inbox.unread.length}</button>
  }
  useAppStore.setState({ noticeReadReceipts: receipts })
  await dom.render(<Reader />)
  expect(dom.container.textContent).toBe('1')
  const keys = Object.keys
  let visited = 0
  const spy = vi.spyOn(Object, 'keys').mockImplementation(object => {
    const result = keys(object)
    const next = useAppStore.getState().noticeReadReceipts
    if (object === receipts || object === prior || object === next || object === next[owner]) visited += result.length
    return result
  })
  try {
    await act(async () => dom.container.querySelector('button')!.click())
    expect(dom.container.textContent).toBe('0')
  } finally { spy.mockRestore() }
  const next = useAppStore.getState().noticeReadReceipts
  expect(next[owner]?.original).toBe(serviceNoticeFingerprint(item))
  expect(next[owner]?.[`old-${count - 1}`]).toBe('read')
  expect(next['old-0']).toBe(receipts['old-0'])
  console.log('RECEIPT_KEYS_VISITED ' + JSON.stringify({ count, visited }))
  expect(visited).toBe(0)
})

it.each([1, 23])('unrelated typing and heartbeats skip %i hidden recovery notices', async count => {
  const other = composerSession('foreground')
  useAppStore.setState({ sessions: [other], notificationEvents: [] })
  const owners = storeModule.projectNotifications(useAppStore.getState().notificationEvents).owners
  const lookup = vi.spyOn(owners, 'get')
  let keyReads = 0
  try {
    await dom.render(<>{Array.from({ length: count }, (_, index) => {
      const { control, id } = composerSession(`retained-${index}`)
      const owner = { subject: { ...control, get hostId() { keyReads++; return control.hostId } } }
      return index % 2 ? <AgentLifecycleFeedback key={id} owner={owner} visible={false} /> :
        <TerminalServiceNotices key={id} scope={id} visible={false} resumeFeedback={{ owner }}
          reveal={null} replayGeometry={null} viewportSync={null} continuation={null} />
    })}</>)
    expect(keyReads).toBeGreaterThanOrEqual(count)
    expect(lookup.mock.calls.length).toBeGreaterThanOrEqual(count)
    keyReads = 0
    lookup.mockClear()
    const start = Date.now()
    for (const [index, text] of ['a', 'ab', 'abc'].entries()) {
      await act(async () => {
        useAppStore.setState(state => ({ agentComposerDrafts: editComposerDraft(state.agentComposerDrafts, other.id, text) }))
        useAppStore.getState().applyEvent({ type: 'core', hostId: other.hostId, event: {
          type: 'agent-status', agentSessionId: other.id, state: 'working',
          evidence: { source: 'native-hook', observedAt: start + index, run: other.control.run }
        } })
      })
    }
    expect(dom.draft(other.id)).toBe('abc')
    expect(useAppStore.getState().sessions[0]?.status.observedAt).toBe(start + 2)
    expect({ keyReads, lookups: lookup.mock.calls.length }).toEqual({ keyReads: 0, lookups: 0 })
  } finally { lookup.mockRestore() }
})

it('rebinds the original recovery notice by Host and Run and clears only the confirmed receipt', async () => {
  const original = composerSession('same-session').control
  const remote = { ...original, hostId: 'remote' }
  const next = { ...original, run: { runId: 'next-run' } }
  const fail = (subject: typeof original, message: string) => useAppStore.getState().reportError(message, {
    kind: 'indeterminate', lifecycle: { step: 'resume', subject, lastProcessState: 'running', operationId: 'resume-request' }
  })
  const retry = vi.fn()
  const render = (subject: typeof original, visible = true) => dom.render(<TerminalServiceNotices
    scope={JSON.stringify([subject.hostId, subject.agentSessionId, subject.run.runId])} visible={visible}
    resumeFeedback={{ owner: { subject }, retry }} reveal={null} replayGeometry={null} viewportSync={null} continuation={null} />)
  useAppStore.setState({ notificationEvents: [], noticeReadReceipts: {} })
  fail(original, 'Original machine failure')
  const record = useAppStore.getState().notificationEvents[0]!
  await render(original)
  expect(dom.container.textContent).toContain('Original machine failure')
  await dom.click('.service-disclosure__heading .service-disclosure__close')
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[record.id]).toBe('read')
  await render(remote, false)
  expect(dom.container.querySelector('.service-disclosure')).toBeNull()
  await act(async () => fail(remote, 'Remote failure'))
  expect(dom.container.textContent).toContain('Remote failure')
  await render(next)
  expect(dom.container.querySelector('.service-disclosure')).toBeNull()
  await act(async () => fail(next, 'New Run failure'))
  expect(dom.container.textContent).toContain('New Run failure')
  await render(original, false)
  expect(dom.container.querySelector('.service-disclosure')?.getAttribute('data-unread')).toBe('false')
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: original.hostId, event: {
    type: 'agent-lifecycle-observed', agentSessionId: original.agentSessionId,
    lifecycle: { kind: 'resume', phase: 'prepared-run', operationId: 'resume-request', lifecycleOperationId: 'original-operation', expectedRun: original.run },
    evidence: { source: 'agentmux', run: next.run, observedAt: Date.now() }
  } }))
  expect(dom.container.querySelector('.service-disclosure')).toBeNull()
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[record.id]).toBeUndefined()
  await render(remote)
  expect(dom.container.textContent).toContain('Remote failure')
  await render(next)
  expect(dom.container.textContent).toContain('New Run failure')
  expect(retry).not.toHaveBeenCalled()
})

it('rebinds an existing notice reader from a Session to the original lifecycle event, then its local owner', async () => {
  const original = composerSession('original')
  original.timelineObservation = { run: original.control.run, code: 'HISTORY_READ_FAILED', message: 'Directory failed' }
  const notice = sessionServiceNotices(original).find(item => item.id === 'timeline-observation')!
  const event: ServiceNoticeItem = { ...notice, readKey: 'original-event', readScope: 'global:events' }
  const local: ServiceNoticeItem = { id: 'local', notice: notice.notice }
  function Reader({ item }: { item: ServiceNoticeItem }) {
    const inbox = useServiceNotices('local-owner', [item])
    return <output>{inbox.unread.length}</output>
  }
  const update = (scope: string, key: string, value: string) => act(async () => useAppStore.setState(state => ({
    noticeReadReceipts: { ...state.noticeReadReceipts, [scope]: { [key]: value } }
  })))
  useAppStore.setState({ noticeReadReceipts: {} })
  await dom.render(<Reader item={notice} />)
  await update('global:sessions', notice.readKey!, serviceNoticeFingerprint(notice))
  expect(dom.container.textContent).toBe('0')
  await dom.render(<Reader item={event} />)
  expect(dom.container.textContent).toBe('1')
  let notifications = 0
  vi.stubGlobal('__agentmuxRetainedListener', (action: string) => { if (action === 'notify') notifications++ })
  try {
    await update('global:sessions', notice.readKey!, 'new-cause')
    expect(notifications).toBe(0)
    await update('global:events', event.readKey!, 'read')
    expect(notifications).toBe(1)
    expect(dom.container.textContent).toBe('0')
    await dom.render(<Reader item={local} />)
    expect(dom.container.textContent).toBe('1')
    await update('global:events', event.readKey!, 'removed')
    expect(notifications).toBe(1)
    await update('local-owner', local.id, serviceNoticeFingerprint(local))
    expect(notifications).toBe(2)
    expect(dom.container.textContent).toBe('0')
  } finally { Reflect.deleteProperty(globalThis, '__agentmuxRetainedListener') }
})

function directoryObservation(hostId: string, warning: RuntimeEndpointWarning | null): RuntimeEvent {
  return { type: 'core', hostId, endpointObservation: { step: 'Reading Session directory', warning },
    event: { type: 'session-observation-state', observation: { state: warning ? 'unavailable' : 'ready', hasSnapshot: true },
      evidence: { source: 'agentmux', observedAt: Date.now() } } }
}

it.each([1, 29])('remote failure, reading and recovery bypass %i unrelated mounted pairs', async count => {
  const { second, show, checkOriginal } = await retainedNoticeScene(count)
  const hostId = 'another-host', step = 'Reading Session directory', key = JSON.stringify([hostId, step])
  const issue: RuntimeEndpointWarning = { hostId, step, scope: 'observation', availability: 'unverified',
    code: 'HOSTED_SESSION_OBSERVATION_UNCONFIRMED', message: 'Remote directory incomplete', recovery: 'Refresh' }
  const center = document.createElement('div'), root = createRoot(center)
  const row = () => currentNotificationRows(center).find(item => item.dataset.noticeId === key)
  const reads = { local: 0, shared: 0 }
  let visits = 0, receiptVisits = 0, notified = 0
  vi.stubGlobal('__agentmuxReceiptSelection', (kind: keyof typeof reads, scope: string) => {
    if (!scope.startsWith('global:')) reads[kind]++
  })
  vi.stubGlobal('__agentmuxRetainedListener', (action: string) => {
    if (action === 'notify') notified++
  })
  vi.stubGlobal('__agentmuxRetainedScopeVisit', (kind: string) => {
    visits++
    if (kind === 'noticeReceipts') receiptVisits++
  })
  const write = vi.spyOn(useAppStore.persist.getOptions().storage!, 'setItem')
  const sample = async (phase: string, action: () => PromiseLike<void>, expected: number) => {
    const before = checks()
    visits = notified = reads.local = reads.shared = 0
    write.mockClear()
    await action()
    const after = checks()
    const work = { visits, notified, ...reads, pane: after.pane - before.pane, composer: after.composer - before.composer,
      commits: after.commits - before.commits, writes: write.mock.calls.length }
    console.log('ENDPOINT_READERS ' + JSON.stringify({ count, phase, ...work }))
    expect.soft(work).toEqual({ visits: 0, notified: expected, local: 0, shared: 0, pane: 0, composer: 0, commits: 0, writes: expected })
  }
  const publish = (warning: RuntimeEndpointWarning | null) => act(async () => useAppStore.getState().applyEvent(directoryObservation(hostId, warning)))
  try {
    await act(async () => root.render(<GlobalSystemNotices />))
    visits = receiptVisits = notified = 0
    await act(async () => { expect(useAppStore.getState().focusExecutionSession(second.id)).toBe(true) })
    expect(useAppStore.getState().workbenchSpaceSelection?.tabId).toBe(`tab-${second.id}`)
    console.log('ENDPOINT_FOCUS ' + JSON.stringify({ count, visits, receiptVisits, notified }))
    expect.soft(receiptVisits).toBe(0)
    await sample('failure', () => publish(issue), 0)
    await toggleNotificationCenter(center, 'open')
    await expandNotificationGroups(center)
    expect(row()?.dataset.unread).toBe('true')
    await sample('read', () => act(async () => row()!.querySelector<HTMLButtonElement>('.notification-item__read')!.click()), 1)
    expect(row()?.dataset.unread).toBe('false')
    await sample('recovery', () => publish(null), 1)
    expect(row()).toBeUndefined()
    await sample('recurrence', () => publish(issue), 0)
    expect(row()?.dataset.unread).toBe('true')
    await show(true)
    checkOriginal()
  } finally {
    Reflect.deleteProperty(globalThis, '__agentmuxReceiptSelection')
    Reflect.deleteProperty(globalThis, '__agentmuxRetainedListener')
    Reflect.deleteProperty(globalThis, '__agentmuxRetainedScopeVisit')
    await act(async () => root.unmount())
  }
})

it.each([1, 29])('cleared endpoint observations leave %i mounted pairs and the save writer idle', async count => {
  const { target, first, show, checkOriginal } = await retainedNoticeScene(count)
  const ready = directoryObservation(target.hostId, null)
  const original = useAppStore.getState().runtimeEndpointWarnings
  expect(original).toEqual([])
  const write = vi.spyOn(useAppStore.persist.getOptions().storage!, 'setItem')
  const publish = (event: RuntimeEvent) => act(async () => useAppStore.getState().applyEvent(event))
  const checkIdle = async (event: RuntimeEvent) => {
    const prior = useAppStore.getState(), before = checks()
    await publish(event)
    const after = checks()
    const cost = { pane: after.pane - before.pane, composer: after.composer - before.composer,
      commits: after.commits - before.commits, writes: write.mock.calls.length }
    console.log('ENDPOINT_CLEAR ' + JSON.stringify({ count, ...cost }))
    expect(cost).toEqual({ pane: 0, composer: 0, commits: 0, writes: 0 })
    expect(useAppStore.getState()).toBe(prior)
  }
  await checkIdle(ready)
  const issue: RuntimeEndpointWarning = { hostId: target.hostId, scope: 'observation', step: ready.endpointObservation!.step,
    availability: 'unverified', code: 'HOSTED_SESSION_OBSERVATION_UNCONFIRMED', message: 'Directory incomplete', recovery: 'Refresh' }
  const failure = directoryObservation(target.hostId, issue)
  const beforeFailure = checks()
  await publish(failure)
  expect(useAppStore.getState().runtimeEndpointWarnings).toEqual([issue])
  expect(checks().commits).toBe(beforeFailure.commits)
  await checkIdle(directoryObservation('another-host', null))
  const restored: RuntimeEvent = { type: 'core', hostId: target.hostId, endpointObservation: { step: 'Core to ctxmux connection', warning: null },
    event: { type: 'connection-observation', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
      evidence: { source: 'agentmux', observedAt: Date.now() } } }
  await checkIdle(restored)
  await publish(ready)
  expect(useAppStore.getState().runtimeEndpointWarnings).toEqual([])
  await publish(failure)
  expect(useAppStore.getState().runtimeEndpointWarnings).toEqual([issue])
  expect(checks().commits).toBe(beforeFailure.commits)
  expect(write).not.toHaveBeenCalled()
  await act(async () => useAppStore.getState().setAgentComposerDraft(first.id, 'Save this unrelated draft'))
  expect(write).toHaveBeenCalled()
  await show(true)
  checkOriginal()
})

it('the unobserved local Region rechecks its original Native repair on exact endpoint changes', async () => {
  const session = composerSession('original'), tabId = 'tab-original', regionId = 'region-original'
  const target = { tabId, regionId, agentSessionId: session.id }
  const tab = createWorkbenchTab(tabId, { kind: 'agent', phase: 'attached', regionId, workspaceId: 'workspace', sessionId: session.id })
  useAppStore.setState({ sessions: [], tabs: { [tabId]: tab }, pendingAgentLaunches: {}, runtimeEndpointWarnings: [],
    recoveryCandidates: [{ ...session, agentSessionId: session.id, run: session.control.run }],
    agentComposerDrafts: { [session.id]: 'Keep this draft' } })
  vi.spyOn(api.sessions, 'onEvent').mockReturnValue(() => {})
  const read = vi.spyOn(api.ui, 'readNativeRuntimeRepair').mockResolvedValue(null)
    .mockResolvedValueOnce(null).mockResolvedValueOnce({ state: 'available', sourceSchema: 6 })
  const request = vi.spyOn(api.ui, 'requestNativeRuntimeRepair')
  await dom.render(<SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} visible
    linkOrigin={{ tabId, regionId, workspaceId: 'workspace' }} />)
  expect(read).toHaveBeenCalledExactlyOnceWith(target)
  const observe = (hostId: string, failed: boolean) => {
    const step = 'Core to ctxmux connection'
    const observationOrigin = { kind: 'runtime-connection' as const, boundary: 'core-ctxmux' as const }
    const diagnostic = { code: 'RUNTIME_UNAVAILABLE', message: 'Unconfirmed connection' }
    return act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId,
      event: { type: 'connection-observation', state: 'restored', observationOrigin, ...(failed ? { diagnostic } : {}),
        evidence: { source: 'agentmux', observedAt: Date.now() } },
      endpointObservation: { step, warning: failed ? { ...diagnostic, observationOrigin, hostId, step, scope: 'observation',
        availability: 'connected', recovery: 'Refresh' } : null } }))
  }
  await observe('other', true)
  expect(read).toHaveBeenCalledTimes(1)
  await observe('local', true)
  expect(read).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenLastCalledWith(target)
  expect(dom.container.querySelector('[data-native-runtime-repair]')).not.toBeNull()
  await observe('other', false)
  expect(read).toHaveBeenCalledTimes(2)
  await observe('local', false)
  expect(read).toHaveBeenCalledTimes(3)
  expect(read).toHaveBeenLastCalledWith(target)
  expect(dom.container.querySelector('[data-native-runtime-repair]')).toBeNull()
  expect(request).not.toHaveBeenCalled()
  expect(dom.draft(session.id)).toBe('Keep this draft')
})

it('distinguishes unknown endpoint warnings and clears the old observation source only with exact evidence', () => {
  const hostId = 'local', step = 'Core to ctxmux connection'
  const apply = useAppStore.getState().applyEvent
  const restored: RuntimeEvent = { type: 'core', hostId, event: { type: 'connection-observation', state: 'restored',
    observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' }, evidence: { source: 'agentmux', observedAt: Date.now() } } }
  useAppStore.setState({ runtimeEndpointWarnings: undefined })
  apply(restored)
  expect(useAppStore.getState().runtimeEndpointWarnings).toBeUndefined()
  apply({ ...restored, endpointObservation: { step, warning: null } })
  expect(useAppStore.getState().runtimeEndpointWarnings).toEqual([])
  const gap: RuntimeEndpointWarning = { hostId, step: CONNECTION_OBSERVATION_SOURCE_STEP, scope: 'observation',
    code: 'CONTROL_PROTOCOL_ERROR', message: 'Unconfirmed source', recovery: 'Refresh' }
  const other = { ...gap, hostId: 'other' }, endpoint = { hostId, step, code: gap.code, message: gap.message, recovery: gap.recovery }
  useAppStore.setState({ runtimeEndpointWarnings: [other, gap, endpoint, { ...gap, step }] })
  apply({ ...restored, endpointObservation: { step, warning: null } })
  expect(useAppStore.getState().runtimeEndpointWarnings).toEqual([other, gap, endpoint])
  apply({ ...restored, endpointObservation: { step, warning: null, resolvedSteps: [CONNECTION_OBSERVATION_SOURCE_STEP] } })
  expect(useAppStore.getState().runtimeEndpointWarnings).toEqual([other, endpoint])
})

it.each([1, 29])('retained Pane intents ignore unrelated publications with %i mounted pairs', async count => {
  const mounted = Array.from({ length: count }, (_, index) => composerSession(`intent-${index}`))
  const target = mounted[0]!, unrelated = composerSession('no-pane')
  const origin = (sessionId: string) => ({ workspaceId: 'workspace', tabGroupId: 'group', tabId: `tab-${sessionId}`, regionId: `region-${sessionId}` })
  const tabs = mounted.map(({ id }) => createWorkbenchTab(origin(id).tabId, { kind: 'agent', phase: 'attached',
    regionId: origin(id).regionId, workspaceId: 'workspace', sessionId: id }))
  useAppStore.setState({ sessions: [...mounted, unrelated], tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])),
    layouts: { workspace: createWorkspaceLayout('group', tabs.map(tab => tab.id)) },
    mainSurface: 'agents', activeWorkspaceId: 'workspace', workbenchSpaceSelection: null,
    viewModes: Object.fromEntries(mounted.map(({ id }) => [id, 'terminal' as const])),
    agentComposerDrafts: { [target.id]: 'Original draft' }, error: null })
  expect(useAppStore.getState().focusExecutionSession(target.id)).toBe(true)
  const scene = (visible: boolean | 'visit') => <>{mounted.map(({ id }) => <SessionPane key={id} sessionId={id} surfaceKind="agent"
    interactiveResize={false} visible={visible === 'visit' || visible && id === target.id} linkOrigin={origin(id)} />)}</>
  await dom.render(scene('visit'))
  await dom.render(scene(false))
  const editors = [...dom.container.querySelectorAll('.ProseMirror')]
  expect(editors).toHaveLength(count)
  const location = origin(target.id)
  let outcome: Promise<unknown> | undefined
  await act(async () => {
    outcome = useAppStore.getState().revealConversationItem({ hostId: target.hostId, agentSessionId: target.id,
      source: { kind: 'captured', recordId: 'original-record' } })
    useAppStore.getState().requestRegionDerivedAction({ ...location, sessionId: target.id, control: target.control, actionId: 'take-over' })
  })
  const reveal = useAppStore.getState().conversationRevealIntent!, request = useAppStore.getState().regionDerivedActionRequest!
  expect(reveal?.isCurrent()).toBe(true)
  expect(reveal?.claimed).toBe(false)
  expect(request?.regionId).toBe(location.regionId)
  try {
    // Count field reads on the live intents, including direct Zustand selectors outside the measured hook.
    let reveals = 0, derived = 0
    Object.defineProperty(reveal, 'presentationSessionId', { get() { reveals++; return target.id } })
    Object.defineProperty(request, 'regionId', { get() { derived++; return location.regionId } })
    const before = checks()
    await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: unrelated.hostId, event: {
      type: 'agent-status', agentSessionId: unrelated.id, state: 'working',
      evidence: { source: 'native-hook', observedAt: Date.now(), run: unrelated.control.run }
    } }))
    expect(useAppStore.getState().sessions.at(-1)?.status.state).toBe('working')
    console.log('PANE_INTENT_READS ' + JSON.stringify({ count, reveals, derived, commits: checks().commits - before.commits }))
    expect({ reveals, derived }).toEqual({ reveals: 0, derived: 0 })
    expect(checks()).toEqual(before)
    const recipients = new Set<string>()
    vi.stubGlobal('__agentmuxRetainedListener', (action: string, kind: string, scope: { sessionIds: string[] }) => {
      if (action === 'notify' && kind === 'sessionPane') for (const id of scope.sessionIds) recipients.add(id)
    })
    await act(async () => reveal.complete({ kind: 'cancelled' }))
    expect([...recipients]).toEqual([target.id])
    expect(checks().commits - before.commits).toBe(1)
    recipients.clear()
    expect(await outcome).toEqual({ kind: 'cancelled' })
    expect(reveals).toBeGreaterThan(0)
    const beforeMove = checks()
    const replacement = mounted[1] ?? unrelated
    await act(async () => useAppStore.getState().requestRegionDerivedAction({ ...origin(replacement.id), sessionId: target.id,
      control: target.control, actionId: 'take-over' }))
    expect(recipients).toEqual(new Set(mounted.slice(0, 2).map(row => row.id)))
    expect(derived).toBeGreaterThan(0)
    expect(checks().commits - beforeMove.commits).toBe(Math.min(count, 2))
    await act(async () => useAppStore.getState().clearRegionDerivedAction(request.nonce))
    expect(useAppStore.getState().regionDerivedActionRequest?.regionId).toBe(origin(replacement.id).regionId)
    await dom.render(scene(true))
    const report = vi.spyOn(useAppStore.getState(), 'reportError')
    for (const stale of [unrelated, { ...target, control: { ...target.control, run: { runId: 'earlier-run' } } }]) {
      await act(async () => useAppStore.getState().requestRegionDerivedAction({ ...location,
        sessionId: stale.id, control: stale.control, actionId: 'take-over' }))
      expect(useAppStore.getState().regionDerivedActionRequest).toBeNull()
      expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('original Agent or Run') }), { kind: 'indeterminate' })
      report.mockClear()
    }
    expect(useAppStore.getState().sessions[0]?.control).toBe(target.control)
    expect(dom.draft(target.id)).toBe('Original draft')
    expect([...dom.container.querySelectorAll('.ProseMirror')]).toEqual(editors)
  } finally {
    Reflect.deleteProperty(globalThis, '__agentmuxRetainedListener')
    await act(async () => reveal?.complete({ kind: 'cancelled' }))
  }
})

it('visible Pane autofocus follows current navigation while retained reveal reads current facts', async () => {
  const session = composerSession('focus-own')
  const tab = createWorkbenchTab('focus-tab', { kind: 'agent', phase: 'attached', regionId: 'focus-region', workspaceId: 'workspace', sessionId: session.id })
  useAppStore.setState({ sessions: [session], tabs: { [tab.id]: tab }, layouts: { workspace: createWorkspaceLayout('focus-group', [tab.id]) },
    mainSurface: 'workbench', activeWorkspaceId: 'workspace', retainedSpatialFocus: null, workbenchNavigationInputPolicy: null,
    workbenchSpaceSelection: null, viewModes: { [session.id]: 'terminal' } })
  const pane = (visible: boolean) => <SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} visible={visible}
    linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'focus-group', tabId: tab.id, regionId: 'focus-region', sessionId: session.id }} />
  await dom.render(pane(false))
  const focus = { workspaceId: 'workspace', spaceId: null, zoneId: null, topicId: null, groupId: 'focus-group', tabId: tab.id, regionId: 'focus-region' }
  const before = checks()
  await act(async () => useAppStore.setState({ workbenchSpaceSelection: focus }))
  expect(checks()).toEqual(before)
  await dom.render(pane(true))
  expect(dom.container.querySelector('[data-pty-paint]')?.getAttribute('data-pane-autofocus')).toBe('true')
  await act(async () => useAppStore.setState({ workbenchSpaceSelection: null }))
  expect(dom.container.querySelector('[data-pty-paint]')?.getAttribute('data-pane-autofocus')).toBe('false')
  expect(useAppStore.getState().sessions[0]?.control).toBe(session.control)
})

it('a retained Pane preserves the original first recovery observation and refreshes its own identity', async () => {
  const session = composerSession('retained-recovery')
  const first = { ...session, agentSessionId: session.id, run: session.control.run, label: 'Original recovery identity' }
  const overlapping = { ...first, label: 'Later recovery observation' }
  useAppStore.setState({ sessions: [], pendingAgentLaunches: {}, recoveryCandidates: [first, overlapping],
    timelines: {}, agentNames: {}, agentComposerDrafts: { [session.id]: 'Original retained input' } })
  const controls = [vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'resume'), vi.spyOn(api.sessions, 'write')]
  await dom.render(<SessionPane sessionId={session.id} surfaceKind="agent" interactiveResize={false} visible={false}
    linkOrigin={{ workspaceId: 'workspace' }} />)
  const surface = dom.container.querySelector('.agent-surface')
  expect(dom.container.textContent).toContain('Original recovery identity')
  const before = checks()
  const later = { ...overlapping, label: 'Changed later observation' }
  await act(async () => useAppStore.setState({ recoveryCandidates: [first, later] }))
  expect(checks()).toEqual(before)
  await act(async () => useAppStore.setState({ recoveryCandidates: [{ ...first, label: 'Fresh original recovery identity' }, later] }))
  expect(dom.container.textContent).toContain('Fresh original recovery identity')
  expect(dom.container.querySelector('.agent-surface')).toBe(surface)
  expect(dom.draft(session.id)).toBe('Original retained input')
  expect(controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0])
})

it.each([1, 6])('a projected Composer keeps %i parked editors quiet during foreground progress', async count => {
  const session = composerSession('projected-progress')
  const { id, hostId, providerId, executorId, workspacePath, createdAt, control } = session
  const regionId = 'original-region'
  const targets = Array.from({ length: count }, (_, index) => ({
    hostId: `secondary-${index}`, active: false, visible: true, surface: 'focus' as const,
    reference: { displayWorkspaceId: 'workspace', groupId: `group-${index}`, tabId: 'original-tab', regionId }
  }))
  const unrelated = Array.from({ length: count === 1 ? 0 : 256 }, (_, i) => composerSession(`unrelated-projection-${i}`))
  useAppStore.setState({ sessions: [session, ...unrelated], timelines: {}, viewModes: { [id]: 'activity' },
    agentComposerDrafts: { [id]: 'Keep original draft' } })
  const start = Date.now()
  const publish = (event: AgentMuxClientEvent) => act(async () => useAppStore.getState().applyEvent({
    type: 'core', hostId, event: structuredClone(projectDesktopRuntimeEvent(event))
  }))
  const full = (revision: number, facts: Partial<AgentMuxAgentSession> = {}) => publish({ type: 'agent-session', session: {
    kind: 'agent', agentSessionId: id, hostId, providerId, executorId, workspacePath,
    createdAt, updatedAt: start + revision, run: control.run, retiredRuns: [],
    nativeHandle: { kind: 'provider', providerId, sessionId: 'original' },
    nativeBinding: { source: 'native-hook', run: control.run, observedAt: start + revision },
    ...facts,
    semanticStatus: { state: 'working', source: 'native-hook', observedAt: start + revision, stateEnteredAt: start,
      currentActivityRevision: revision, evidenceRevision: revision, detail: `Observation ${revision}`,
      ...(facts.currentActivity?.nativeTurnId ? { nativeTurnId: facts.currentActivity.nativeTurnId } : {}) }
  } })
  await full(1)
  const select = vi.fn()
  function ProjectedSelection() {
    const { onSelectRegion } = useWorkbenchBrowserPresentation()
    return <button data-select-projection onClick={() => onSelectRegion?.(regionId)} />
  }
  const render = (onSelect: typeof select) => dom.render(<>
    {targets.map(target => <div key={target.hostId} id={workbenchSessionStageHostId(target, regionId)} />)}
    <SessionPane sessionId={id} surfaceKind="agent" interactiveResize={false} visible
      linkOrigin={{ workspaceId: 'workspace', tabGroupId: 'group', tabId: 'original-tab', regionId }}
      presentations={targets} onPresentationSelected={onSelect} renderPresentationFrame={content => <><ProjectedSelection />{content}</>} />
  </>)
  await render(select)
  const editors = Array.from(dom.container.querySelectorAll<HTMLElement>('.ProseMirror'))
  expect(editors).toHaveLength(count + 1)
  await act(async () => useAppStore.getState().setViewMode(id, 'terminal', { focus: false }))
  expect(dom.container.querySelectorAll('.agent-input-stack[hidden] [data-agent-composer]')).toHaveLength(count)
  const current = dom.container.querySelector<HTMLElement>('.agent-input-stack[data-input-surface="terminal"] .ProseMirror')!
  const range = document.createRange(), original = current.querySelector('p')!.firstChild!
  range.setStart(original, 1); range.setEnd(original, 4)
  const selection = window.getSelection()!
  selection.removeAllRanges(); selection.addRange(range)
  expect(selection.toString()).toBe('eep')
  let hits = 0
  vi.stubGlobal('__agentmuxRetainedListener', (action: string, kind: string, scope: { liveSessionDisplay: boolean }) => {
    if (kind === 'composer' && action === 'notify' && scope.liveSessionDisplay === false) hits++
  })
  const before = rendererPerformance.snapshot().consumers
  await publish({ type: 'agent-status', agentSessionId: id, state: 'working', detail: 'Observation 2',
    evidence: { source: 'native-hook', observedAt: start + 2, run: control.run } })
  await full(2)
  const after = rendererPerformance.snapshot().consumers
  expect(after.sessionPane.hidden.commits).toBe(before.sessionPane.hidden.commits)
  expect(after.sessionPane.visible.commits).toBeGreaterThan(before.sessionPane.visible.commits)
  expect(after.composer.hidden).toEqual(before.composer.hidden)
  expect(hits).toBe(0)
  expect(selection.toString()).toBe('eep')
  expect(selection.anchorNode).toBe(original)
  expect(dom.container.querySelector('[data-pty-paint]')?.getAttribute('data-pane-detail')).toBe('Observation 2')
  expect(dom.container.querySelector('[data-pty-paint]')?.getAttribute('data-pane-binding-at')).toBe(String(start + 2))
  const activityFacts = (revision: number) => {
    const activity = { state: 'active' as const, source: 'native-hook' as const, run: control.run,
      nativeSessionId: 'original', nativeTurnId: 'first', sourceId: 'original-source', sequence: revision,
      observedAt: start + revision, evidenceRevision: revision, hookReceiptId: `receipt-${revision}` }
    return { currentActivity: activity, mainSessionActivity: activity }
  }
  await full(3, activityFacts(3))
  expect(hits).toBeGreaterThan(0)
  hits = 0
  sessionNotificationChecks.length = 0
  const active = rendererPerformance.snapshot().consumers
  await full(4, activityFacts(4))
  await full(5, activityFacts(5))
  expect(sessionNotificationChecks).toEqual([id, id])
  expect(hits).toBe(0)
  const refreshed = rendererPerformance.snapshot().consumers
  expect(refreshed.composer.hidden).toEqual(active.composer.hidden)
  expect(refreshed.sessionPane.visible.commits).toBeGreaterThan(active.sessionPane.visible.commits)
  expect(useAppStore.getState().sessions[0]).toMatchObject(activityFacts(5))
  expect(dom.container.querySelector('[data-pty-paint]')?.getAttribute('data-pane-binding-at')).toBe(String(start + 5))
  expect(selection.anchorNode).toBe(original)
  expect(selection.toString()).toBe('eep')
  await full(6, { ...activityFacts(6), inputEpoch: 'new-admission' })
  expect(rendererPerformance.snapshot().consumers.composer.hidden.commits).toBeGreaterThan(refreshed.composer.hidden.commits)
  hits = 0
  await act(async () => useAppStore.getState().setAgentComposerDraft(id, 'Edited in the foreground'))
  expect(hits).toBeGreaterThan(0)
  expect(editors.every(node => node.isConnected && node.textContent === 'Edited in the foreground')).toBe(true)
  await act(async () => useAppStore.getState().setViewMode(id, 'activity', { focus: false }))
  expect(editors.every(node => node.isConnected && node.textContent === 'Edited in the foreground')).toBe(true)
  expect(useAppStore.getState().sessions[0]?.control).toBe(control)
  const latest = vi.fn()
  await render(latest)
  await dom.click('[data-select-projection]')
  expect(latest).toHaveBeenCalledExactlyOnceWith(targets[0])
  expect(select).not.toHaveBeenCalled()
})

it('retained event scope defers only the original active turn and reveals its latest receipt', async () => {
  const session = composerSession('retained-active-turn')
  const { id, providerId, control } = session
  const start = Date.now()
  const status = { state: 'working' as const, source: 'native-hook' as const, nativeTurnId: 'turn', observedAt: start }
  const original = { ...session, status, semanticStatus: status,
    nativeHandle: { kind: 'provider' as const, providerId, sessionId: 'original' } }
  type Activity = NonNullable<AgentMuxAgentSession['currentActivity']>
  const activity = (sequence: number) => ({ state: 'active' as const, source: 'native-hook' as const, nativeTurnId: 'turn',
    nativeSessionId: 'original', run: control.run, sourceId: 'first-source', sequence,
    hookReceiptId: `hook-${sequence}`, observedAt: start + sequence, evidenceRevision: sequence })
  const scene = (visible: boolean) => dom.render(<SessionPane sessionId={id} surfaceKind="agent"
    interactiveResize={false} visible={visible} linkOrigin={{ workspaceId: 'workspace' }} />)
  const publish = (currentActivity: Activity) => act(async () => useAppStore.setState({ sessions: [{ ...original, currentActivity }] }))
  useAppStore.setState({ timelines: {}, viewModes: { [id]: 'terminal' }, sessions: [{ ...original, currentActivity: activity(1) }] })
  await scene(true)
  const terminal = dom.container.querySelector<HTMLElement>('[data-pty-paint]')!
  await scene(false)
  const before = checks()
  await publish(activity(2))
  expect(checks()).toEqual(before)
  expect(terminal.dataset.paneActivity).toBe('hook-1')
  await scene(true)
  expect(dom.container.querySelector('[data-pty-paint]')).toBe(terminal)
  expect(terminal.dataset.paneActivity).toBe('hook-2')
  await scene(false)
  const changes: Partial<Pick<Activity, 'sourceId' | 'nativeTurnId' | 'nativeSessionId' | 'state' | 'mainState'>>[] = [
    { sourceId: 'another-source' }, { nativeTurnId: 'another-turn' }, { nativeSessionId: 'another-session' },
    { state: 'idle' }, { state: 'unknown' }, { mainState: 'unknown' }
  ]
  for (const [index, change] of changes.entries()) {
    const revision = 3 + index * 3
    await publish(activity(revision))
    await publish({ ...activity(revision + 1), ...change })
    expect(terminal.dataset.paneActivity).toBe(`hook-${revision + 1}`)
    // A second unknown main observation still has to reach the original reader.
    if (change.mainState === 'unknown') {
      await publish({ ...activity(revision + 2), mainState: 'unknown' })
      expect(terminal.dataset.paneActivity).toBe(`hook-${revision + 2}`)
    }
  }
})

it('a retained Composer skips hidden timeline metadata while its Pane keeps live input facts', async () => {
  const session = composerSession('snapshot-metadata-own')
  const item = { id: 'original-input', agentSessionId: session.id, kind: 'user_message' as const,
    source: 'user' as const, status: 'complete' as const, title: 'Original input', content: 'Original recorded prompt',
    createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1) }
  const timeline = { agentSessionId: session.id, revision: 1, items: [item] }
  const queue = [{ operationId: 'original-held-input', text: 'Original queued input', status: 'failed' as const, enqueuedAt: 1 }]
  useAppStore.setState({ sessions: [session], timelines: { [session.id]: timeline }, viewModes: { [session.id]: 'terminal' },
    agentComposerDrafts: { [session.id]: 'Original draft' }, agentSteerQueues: { [session.id]: queue },
    pendingAgentLaunches: {}, recoveryCandidates: [] })
  const pane = (visible: boolean) => <SessionPane sessionId={session.id} surfaceKind="agent"
    interactiveResize={false} visible={visible} linkOrigin={{ workspaceId: 'workspace' }} />
  await dom.render(pane(true))
  const editor = dom.container.querySelector<HTMLElement>('.ProseMirror')!, terminal = dom.container.querySelector('[data-pty-paint]')
  expect(editor).not.toBeNull(); expect(terminal).not.toBeNull()
  await dom.render(pane(false))
  const before = rendererPerformance.snapshot().consumers
  // A publication can replace its metadata envelope without changing any consumed item.
  // Keep the exact nonempty items and original Session/Run, not an empty mock selector.
  await act(async () => useAppStore.setState({ timelines: { [session.id]: { ...timeline, sourceHostId: 'local' } } }))
  const after = rendererPerformance.snapshot().consumers
  expect(useAppStore.getState().timelines[session.id]!.items).toBe(timeline.items)
  expect(useAppStore.getState().sessions[0]).toBe(session)
  expect(after.sessionPane.hidden.commits).toBe(before.sessionPane.hidden.commits)
  expect(after.composer.hidden.commits, JSON.stringify({ before: before.composer.hidden, after: after.composer.hidden }))
    .toBe(before.composer.hidden.commits)
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(dom.container.querySelector('[data-pty-paint]')).toBe(terminal)
  expect(useAppStore.getState().agentSteerQueues[session.id]).toBe(queue)
  await act(async () => useAppStore.getState().setAgentComposerDraft(session.id, 'Fresh hidden draft'))
  await act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId: session.control.hostId, event: {
    type: 'agent-status', agentSessionId: session.control.agentSessionId, state: 'working',
    evidence: { source: 'native-hook', observedAt: Date.now() + 1 }
  } }))
  expect(editor.textContent).toBe('Fresh hidden draft')
  expect(editor.getAttribute('contenteditable')).toBe('true')
  expect(dom.container.querySelector('button[aria-label="Interrupt the current turn"]')).not.toBeNull()
  await dom.render(pane(true))
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(dom.container.querySelector('[data-pty-paint]')).toBe(terminal)
  expect(useAppStore.getState().sessions[0]?.control).toBe(session.control)
})

it('retained event scope keeps a visible reader current and admits control changes with a usage withdrawal', async () => {
  const session = composerSession('shared-usage')
  const { id, hostId, workspacePath, providerId, executorId, createdAt, control } = session
  const original = { kind: 'agent' as const, agentSessionId: id, hostId, workspacePath, providerId, executorId,
    createdAt, updatedAt: 2, run: control.run, retiredRuns: [] }
  const turnUsage = { inputTokens: 20, outputTokens: 5, totalTokens: 25, observedAt: 2, context: { usedTokens: 25, capacityTokens: 100 } }
  const contextWindowUsage = { usedTokens: 61, capacityTokens: 100, observedAt: 2 }
  const publish = (facts: Partial<Pick<AgentMuxAgentSession,
    'contextWindowUsage' | 'turnUsage' | 'inputEpoch' | 'updatedAt'>>) => act(async () => {
    const event = projectDesktopRuntimeEvent({ type: 'agent-session', session: { ...original, ...facts } })
    useAppStore.getState().applyEvent({ type: 'core', hostId, event: structuredClone(event) })
  })
  useAppStore.setState({ sessions: [session], viewModes: { [id]: 'terminal' } })
  await publish({ turnUsage })
  const scene = (visible: boolean) => dom.render(<>
    <SessionPane sessionId={id} surfaceKind="agent" interactiveResize={false} visible={visible} linkOrigin={{ workspaceId: 'workspace' }} />
    <aside><AgentSessionComposer sessionId={id} visible /></aside>
  </>)
  await scene(false)
  const visibleUsage = () => dom.container.querySelector('aside .composer__context')?.textContent
  expect(visibleUsage()).toContain('25%')
  // A catalog publication re-reads both selectors. It must not expose deferred usage
  // or refresh the Pane when the Store returns to its original display facts.
  const before = checks()
  const refreshCatalog = () => act(async () => useAppStore.setState(state => ({
    providerCatalogsByHost: { ...state.providerCatalogsByHost }
  })))
  await publish({ turnUsage, contextWindowUsage })
  await refreshCatalog()
  expect(checks().commits).toBe(before.commits)
  await publish({ turnUsage })
  await refreshCatalog()
  const hidden = checks()
  expect(hidden.pane).toBeGreaterThan(before.pane)
  expect(hidden.composer).toBeGreaterThan(before.composer)
  expect(hidden.commits).toBe(before.commits)
  await publish({ turnUsage, contextWindowUsage, updatedAt: 3 })
  expect(visibleUsage()).toContain('61%')
  await publish({ turnUsage, contextWindowUsage: { ...contextWindowUsage, usedTokens: 72 }, updatedAt: 3 })
  expect(visibleUsage()).toContain('72%')
  expect(checks()).toEqual(hidden)

  // Swapping one optional display key for one input key keeps the row size unchanged.
  await publish({ turnUsage, inputEpoch: 'new-input', updatedAt: 3 })
  expect(visibleUsage()).toContain('25%')
  expect(checks().pane).toBeGreaterThan(hidden.pane)
  expect(checks().composer).toBeGreaterThan(hidden.composer)
  expect(checks().commits).toBeGreaterThan(hidden.commits)
  await publish({ inputEpoch: 'new-input', updatedAt: 3 })
  expect(visibleUsage()).toContain('—')
  await scene(true)
  expect(dom.container.querySelector('.composer__context')?.textContent).toContain('—')
  expect(useAppStore.getState().sessions[0]?.control).toBe(control)
})

it.each([[1, false], [29, false], [1, true], [29, true]] as const)(
  'retained event scope defers same-turn Hook details across %i visited Pane/Composer pairs (interleaved transcript %s)', async (count, interleaved) => {
  const session = composerSession(), { id, hostId, providerId, executorId, workspacePath, createdAt, control } = session
  const sessions = [session, ...Array.from({ length: count - 1 }, (_, i) => composerSession(`neighbor-${i}`))]
  useAppStore.setState({ sessions, timelines: {}, viewModes: Object.fromEntries(sessions.map(item => [item.id, 'terminal' as const])) })
  const scene = (visible: boolean) => dom.render(<>{sessions.map(item => <SessionPane key={item.id} sessionId={item.id}
    surfaceKind="agent" interactiveResize={false} visible={visible} linkOrigin={{ workspaceId: 'workspace' }} />)}</>)
  const start = Date.now()
  const publish = (event: AgentMuxClientEvent) => act(async () => useAppStore.getState().applyEvent({
    type: 'core', hostId, event: structuredClone(projectDesktopRuntimeEvent(event))
  }))
  const nativeSubagents = { providerId, nativeSessionId: 'original', run: control.run, unconfirmed: false,
    sessions: Array.from({ length: count === 1 ? 0 : 256 }, (_, index) => ({ nativeAgentId: `child-${index}`,
      hookReceiptId: `receipt-${index}`, phase: 'ended' as const, state: 'done' as const, observedAt: start })) }
  const full = (revision: number, detail: string | undefined, nativeTurnId = 'first', source: 'native-hook' | 'process-witness' = 'native-hook',
    activitySource: 'native-hook' | 'native-transcript' = 'native-hook') => {
    const bindingAt = start + (activitySource === 'native-transcript' ? revision - 1 : revision)
    return publish({ type: 'agent-session', session: { kind: 'agent', agentSessionId: id, hostId, providerId, executorId, workspacePath,
      createdAt, updatedAt: start + revision, run: control.run, retiredRuns: [],
      nativeHandle: { kind: 'provider', providerId, sessionId: 'original' },
      nativeBinding: { source, run: control.run, observedAt: bindingAt },
      hookReceipt: { id: `receipt-${bindingAt}`, providerId, agentSessionId: id, run: control.run, nativeTurnId,
        eventName: 'Tool', observedAt: bindingAt },
      ...(nativeSubagents.sessions.length ? { nativeSubagents } : {}),
      semanticStatus: { state: 'working', source: activitySource, observedAt: start + revision,
        stateEnteredAt: start, currentActivityRevision: revision, evidenceRevision: revision, nativeTurnId, ...(detail && { detail }) }
    } })
  }
  await full(1, 'Initial observation')
  const original = useAppStore.getState().sessions[0]
  const roster = original?.kind === 'agent' ? original.nativeSubagents : undefined
  let reads = 0, avatarNotifications = 0
  if (roster) {
    const children = roster.sessions
    Object.defineProperty(roster, 'sessions', { get() { reads++; return children } })
  }
  await scene(true)
  if (count > 1) expect(reads).toBeGreaterThan(0)
  const terminal = dom.container.querySelector<HTMLElement>('[data-pty-paint]')!
  const editor = dom.container.querySelector('.ProseMirror')
  await scene(false)
  expect(dom.container.querySelectorAll('.ProseMirror')).toHaveLength(count)
  vi.stubGlobal('__agentmuxRetainedListener', (action: string, kind: string) => {
    if (action === 'notify' && kind === 'avatar') avatarNotifications++
  })
  sessionNotificationChecks.length = 0
  const before = checks()
  for (let revision = 2; revision <= 5; revision++) {
    const detail = `Observation ${revision}`, observedAt = start + revision
    reads = 0
    // The transcript observer publishes the full Session first. The Hook publishes its short status first.
    if (interleaved && revision % 2 === 0) {
      await full(revision, undefined, 'first', 'native-hook', 'native-transcript')
      expect(reads).toBeLessThanOrEqual(1)
      reads = 0
      await publish({ type: 'agent-status', agentSessionId: id, state: 'working',
        evidence: { source: 'native-transcript', observedAt, run: control.run } })
      expect(reads).toBe(0)
      expect(useAppStore.getState().sessions[0]).toMatchObject({ control,
        status: { source: 'native-transcript', observedAt },
        semanticStatus: { source: 'native-transcript', nativeTurnId: 'first', evidenceRevision: revision } })
      continue
    }
    await publish({ type: 'agent-status', agentSessionId: id, state: 'working', detail,
      evidence: { source: 'native-hook', observedAt, run: control.run, hookReceiptId: `receipt-${revision}` } })
    expect(useAppStore.getState().sessions[0]?.status).toMatchObject({ detail, observedAt })
    expect(reads).toBe(0)
    await full(revision, detail)
    expect(reads, 'only the Store compares the incoming roster').toBeLessThanOrEqual(1)
    expect(useAppStore.getState().sessions[0]).toMatchObject({ semanticStatus: { source: 'native-hook', detail, nativeTurnId: 'first', evidenceRevision: revision },
      nativeBinding: { observedAt }, control })
  }
  expect(sessionNotificationChecks).toEqual(Array(8).fill(id))
  expect(avatarNotifications).toBe(0)
  expect(checks()).toEqual(before)
  // A different shared publication must not make hidden readers replay deferred changes.
  await act(async () => useAppStore.setState(state => ({ providerCatalogsByHost: { ...state.providerCatalogsByHost } })))
  expect(checks().composer).toBeGreaterThan(before.composer)
  expect(checks().commits).toBe(before.commits)
  expect(terminal.dataset.paneDetail).toBe('Initial observation')
  await scene(true)
  expect(dom.container.querySelector('[data-pty-paint]')).toBe(terminal)
  expect(terminal.dataset.paneDetail).toBe('Observation 5')
  expect(terminal.dataset.paneBindingAt).toBe(String(start + 5))
  await dom.hover('.composer-agent-identity button')
  expect(document.querySelector('.agent-state-face__facts')?.textContent).toContain('Observation 5')
  await scene(false)
  const hidden = checks()
  await full(6, 'Observation 5', 'second', 'native-hook', interleaved ? 'native-transcript' : 'native-hook')
  expect(avatarNotifications).toBeGreaterThan(0)
  expect(terminal.dataset.paneObservedAt).toBe(String(start + 6))
  const turn = checks()
  expect(turn.commits).toBeGreaterThan(hidden.commits)
  await full(7, 'Observation 5', 'second', 'process-witness')
  expect(terminal.dataset.paneBindingAt).toBe(String(start + 7))
  expect(checks().commits).toBeGreaterThan(turn.commits)
  await publish({ type: 'agent-status', agentSessionId: id, state: 'error',
    failure: { code: 'UNAVAILABLE', message: 'Original request failed', recovery: 'Review request', nativeTurnId: 'second' },
    evidence: { source: 'native-hook', observedAt: start + 8, run: control.run } })
  expect(terminal.dataset.paneObservedAt).toBe(String(start + 8))
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(dom.draft(id)).toBe('Keep my draft')
  expect(useAppStore.getState().sessions[0]?.control).toBe(control)
})

it('retained event scope refreshes unbound sources, input changes and waiting controls through source changes', async () => {
  const { id, hostId, providerId, executorId, workspacePath, createdAt, control } = composerSession()
  const start = Date.now()
  const publish = (revision: number, source: 'native-hook' | 'native-transcript' | 'acp', nativeTurnId?: string,
    inputEpoch?: string, state: 'working' | 'waiting' = 'working') =>
    act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId, event: projectDesktopRuntimeEvent({
      type: 'agent-session', session: { kind: 'agent', agentSessionId: id, hostId, providerId, executorId, workspacePath, createdAt,
        updatedAt: start + revision, run: control.run, retiredRuns: [], ...(inputEpoch && { inputEpoch }), semanticStatus: { state, source,
          observedAt: start + revision, stateEnteredAt: start, ...(nativeTurnId && { nativeTurnId }) } }
    }) }))
  await publish(1, 'native-hook')
  await dom.render(<SessionPane sessionId={id} surfaceKind="agent" interactiveResize={false} visible linkOrigin={{ workspaceId: 'workspace' }} />)
  await dom.render(<SessionPane sessionId={id} surfaceKind="agent" interactiveResize={false} visible={false} linkOrigin={{ workspaceId: 'workspace' }} />)
  const terminal = dom.container.querySelector<HTMLElement>('[data-pty-paint]')!
  await publish(2, 'native-transcript')
  expect(terminal.dataset.paneObservedAt).toBe(String(start + 2))
  await publish(3, 'native-hook', 'turn')
  expect(terminal.dataset.paneObservedAt).toBe(String(start + 3))
  const before = checks()
  await publish(4, 'native-transcript', 'turn', 'new-input')
  expect(checks().commits).toBeGreaterThan(before.commits)
  expect(terminal.dataset.paneObservedAt).toBe(String(start + 4))
  const interrupt = () => dom.container.querySelector('button[aria-label="Interrupt the current turn"]')
  expect(interrupt()).not.toBeNull()
  await publish(5, 'native-hook', 'turn', 'new-input', 'waiting')
  expect(interrupt()).toBeNull()
  await publish(6, 'native-transcript', 'turn', 'new-input')
  expect(interrupt()).not.toBeNull()
  await publish(7, 'acp', 'turn', 'new-input')
  expect(terminal.dataset.paneObservedAt).toBe(String(start + 7))
})

it.each(['unknown', 'idle'] as const)('retained event scope updates the hidden activity notice with %s main activity', async state => {
  const { id, hostId, providerId, executorId, workspacePath, createdAt, control } = composerSession()
  const start = Date.now()
  const publish = (revision: number) => act(async () => useAppStore.getState().applyEvent({
    type: 'core', hostId, event: structuredClone(projectDesktopRuntimeEvent({ type: 'agent-session', session: {
      kind: 'agent', agentSessionId: id, hostId, providerId, executorId, workspacePath, createdAt, updatedAt: start + revision,
      run: control.run, retiredRuns: [],
      nativeHandle: { kind: 'provider', providerId, sessionId: 'original' },
      ...(state === 'idle' ? { nativeSubagents: { providerId, run: control.run, nativeSessionId: 'original', unconfirmed: true, sessions: [] } } : {}),
      currentActivity: { state, source: 'native-hook', observedAt: start, evidenceRevision: 1, run: control.run,
        sourceId: 'original', sequence: 1, hookReceiptId: 'first', nativeSessionId: 'original', nativeTurnId: 'turn' },
      semanticStatus: { state: 'working', source: 'native-hook', observedAt: start + revision, stateEnteredAt: start,
        currentActivityRevision: revision, evidenceRevision: state === 'idle' ? 1 : revision, nativeTurnId: 'turn', detail: `Observation ${revision}` }
    } }))
  }))
  await publish(1)
  const scene = (visible: boolean) => dom.render(<SessionPane sessionId={id} surfaceKind="agent"
    interactiveResize={false} visible={visible} linkOrigin={{ workspaceId: 'workspace' }} />)
  await scene(true)
  await scene(false)
  const notices = () => dom.container.querySelector('button[aria-label^="Mailbox:"]')?.getAttribute('aria-label')
  const terminal = dom.container.querySelector<HTMLElement>('[data-pty-paint]')!
  expect(notices()).toContain('Notices 1 need attention')
  if (state === 'idle') {
    // Child activity advances the observation clock without superseding the idle main.
    // Reading the original notice must not hide the next last-known activity.
    const notice = sessionServiceNotices(useAppStore.getState().sessions[0]).find(item => item.id === 'activity-observation')!
    await act(async () => useAppStore.setState({ noticeReadReceipts: {
      'global:sessions': { [notice.readKey!]: serviceNoticeFingerprint(notice) }
    } }))
    expect(notices()).toContain('Notices 0 need attention')
  }
  await publish(2)
  expect(useAppStore.getState().sessions[0]?.status).toMatchObject({ currentActivityRevision: 2, evidenceRevision: state === 'idle' ? 1 : 2 })
  expect(notices()).toContain(state === 'idle' ? 'Notices 1 need attention' : 'Notices 0 need attention')
  expect(terminal.dataset.paneObservedAt).toBe(String(start + 2))
})

it.each([1, 29])('retained event scope with %i visited Pane/Composer pairs keeps the original delivery owner live', async count => {
  const originalSession = 'composer-retained-input-history'
  const native = await nativeHistoryFixture('codex', '', { agentSessionId: originalSession })
  speakerFixtureCleanup.push(async () => { expect(native.controls.every(control => control.mock.calls.length === 0)).toBe(true); await native.close() })
  const originalProjection = composerSession(originalSession)
  const session = { ...originalProjection, workspacePath: native.root,
    control: { ...originalProjection.control, run: native.session.run } }
  const makeInput = (id: string, content: string) => ({
    id, content, agentSessionId: session.id, kind: 'user_message' as const, source: 'user' as const,
    status: 'complete' as const, title: 'Prompt', createdAt: 1, updatedAt: 1
  })
  const original = makeInput('original-record', 'Already recorded input')
  const queued = { operationId: 'delivered-while-hidden', runId: session.control.run.runId,
    text: 'Arrived while hidden', status: 'queued' as const }
  const retained = { ...queued, operationId: 'still-pending', text: 'Unsent intent remains', awaitingExplicitSend: true as const }
  await native.store.applyTimelineMutation({ type: 'append', agentSessionId: session.id, item: original })
  const timeline = await native.client.sessionTimeline(session.id)
  expect(timeline.sourceHostId).toBe(session.hostId)
  const mounted = [session, ...Array.from({ length: count - 1 }, (_, index) => composerSession(`neighbour-${index}`))]
  const other = composerSession('offscreen')
  useAppStore.setState({ sessions: [...mounted, other], timelines: { [session.id]: timeline },
    viewModes: Object.fromEntries(mounted.map(({ id }) => [id, 'terminal' as const])),
    agentComposerDrafts: { [session.id]: 'Keep my original editor and draft' }, agentSteerQueues: { [session.id]: [queued, retained] } })
  const scene = (visible: boolean | 'visit') => <>{mounted.map(({ id }) => <SessionPane key={id} sessionId={id} surfaceKind="agent"
    interactiveResize={false} visible={visible === 'visit' || visible && id === session.id} linkOrigin={{ workspaceId: 'workspace' }} />)}</>
  const timestamp = Date.now()
  const originalSessionRecord = await native.client.readAgentSession(session.id)
  expect(originalSessionRecord?.run).toEqual(session.control.run)
  const snapshot = (observedAt: number, updatedAt = observedAt, stateEnteredAt = timestamp) => ({ type: 'agent-session' as const, session: {
    ...originalSessionRecord!, updatedAt, semanticStatus: { state: 'working' as const, source: 'native-hook' as const, observedAt,
      stateEnteredAt, currentActivityRevision: observedAt - timestamp + 1, evidenceRevision: observedAt - timestamp + 1 }
  } })
  const status = (target: ReturnType<typeof composerSession>, observedAt: number, state: 'working' | 'waiting' = 'working') => ({
    type: 'agent-status' as const, agentSessionId: target.id, state,
    evidence: { source: 'native-hook' as const, observedAt, run: target.control.run }
  })
  const publish = (event: AgentMuxClientEvent) =>
    act(async () => useAppStore.getState().applyEvent(structuredClone({ type: 'core' as const, hostId: session.hostId, event: projectDesktopRuntimeEvent(event) })))
  await publish(snapshot(timestamp))
  await dom.render(scene('visit'))
  const editor = dom.container.querySelector<HTMLElement>('.ProseMirror')!
  const panel = dom.container.querySelector<HTMLElement>('.composer-mailbox')!
  expect(editor.textContent).toBe('Keep my original editor and draft')
  expect(panel).not.toBeNull()
  await dom.render(scene(false))
  expect(dom.container.querySelectorAll('.ProseMirror')).toHaveLength(count)
  const measure = async (label: string, event: AgentMuxClientEvent) => {
    const before = rendererPerformance.snapshot().consumers
    let subscriptions = 0
    const listeners = { sessionPane: 0, composer: 0 }
    const owners = new Set<string>()
    vi.stubGlobal('__agentmuxRetainedListener', (action: string, kind: string, scope: { sessionIds: string[] }) => {
      if (kind !== 'sessionPane' && kind !== 'composer') return
      if (action === 'subscribe') subscriptions++
      else listeners[kind]++
      for (const id of scope.sessionIds) owners.add(id)
    })
    sessionNotificationChecks.length = 0
    try { await publish(event) } finally { Reflect.deleteProperty(globalThis, '__agentmuxRetainedListener') }
    const after = rendererPerformance.snapshot().consumers
    const difference = (kind: keyof typeof listeners) => ({
      notified: listeners[kind],
      checks: after[kind].hidden.checks - before[kind].hidden.checks,
      changes: after[kind].hidden.changes - before[kind].hidden.changes,
      commits: after[kind].hidden.commits - before[kind].hidden.commits
    })
    const cost = { pane: difference('sessionPane'), composer: difference('composer') }
    if (label !== 'assistant_message' || event.type === 'agent-timeline' && event.revision === 2) {
      console.log('RETAINED_EVENT ' + JSON.stringify({ count, label, rows: sessionNotificationChecks.length, owners: [...owners], subscriptions, ...cost }))
    }
    expect(sessionNotificationChecks).toEqual(label === 'offscreen' || event.type === 'agent-timeline' ? [] : [session.id])
    expect([...owners].filter(id => id !== session.id)).toEqual([])
    expect(subscriptions).toBe(0)
    return cost
  }
  const quiet = { notified: 0, checks: 0, changes: 0, commits: 0 }
  const silent = { pane: quiet, composer: quiet }
  const terminal = dom.container.querySelector<HTMLElement>('[data-pty-paint]')!
  expect(terminal.dataset.paneObservedAt).toBe(String(timestamp))
  expect(await measure('offscreen', status(other, timestamp))).toEqual(silent)
  expect(useAppStore.getState().sessions.at(-1)?.status.state).toBe('working')
  expect(await measure('freshness', snapshot(timestamp, timestamp + 1))).toEqual(silent)
  expect(await measure('semantic-clock', snapshot(timestamp + 2))).toEqual(silent)
  const sample = snapshot(timestamp + 2)
  const turnUsage = { inputTokens: 20, outputTokens: 5, totalTokens: 25, observedAt: timestamp,
    context: { usedTokens: 25, capacityTokens: 100 } }
  const contextWindowUsage = { usedTokens: 61, capacityTokens: 100, observedAt: timestamp }
  const turn = { ...sample, session: { ...sample.session, turnUsage } }
  const windowSample = { ...sample, session: { ...turn.session, contextWindowUsage } }
  expect(await measure('turn-usage', turn)).toEqual(silent)
  expect(await measure('window-usage', windowSample)).toEqual(silent)
  expect(useAppStore.getState().sessions[0]).toMatchObject({ turnUsage, contextWindowUsage })
  expect(await measure('window-withdrawn', turn)).toEqual(silent)
  expect(useAppStore.getState().sessions[0]).not.toHaveProperty('contextWindowUsage')
  expect(await measure('usage-withdrawn', sample)).toEqual(silent)
  expect(useAppStore.getState().sessions[0]).not.toHaveProperty('turnUsage')
  expect(await measure('usage-restored', windowSample)).toEqual(silent)
  expect(await measure('working-echo', status(session, timestamp + 2))).toEqual(silent)
  expect(useAppStore.getState().sessions[0]).toMatchObject({ status: { observedAt: timestamp + 2 },
    semanticStatus: { observedAt: timestamp + 2, currentActivityRevision: 3, evidenceRevision: 3, stateEnteredAt: timestamp } })
  expect(terminal.dataset.paneObservedAt).toBe(String(timestamp))
  await dom.render(scene(true))
  expect(dom.container.querySelector('[data-pty-paint]')).toBe(terminal)
  expect(terminal.dataset.paneObservedAt).toBe(String(timestamp + 2))
  expect(dom.container.querySelector('.composer__context')?.textContent).toContain('61%')
  await dom.render(scene(false))
  const epoch = await measure('new-epoch', snapshot(timestamp + 3, timestamp + 3, timestamp + 3))
  expect(epoch.pane.commits).toBe(1)
  expect(terminal.dataset.paneObservedAt).toBe(String(timestamp + 3))
  const waiting = await measure('waiting', status(session, timestamp + 4, 'waiting'))
  for (const consumer of [waiting.pane, waiting.composer]) {
    expect(consumer.notified).toBeGreaterThan(1)
    expect(consumer.checks).toBeGreaterThanOrEqual(consumer.notified)
    expect(consumer.commits).toBe(1)
  }
  const interrupt = 'button[aria-label="Interrupt the current turn"]'
  expect(dom.container.querySelector(interrupt)).toBeNull()
  await measure('working-again', status(session, timestamp + 5))
  expect(dom.container.querySelector(interrupt)).not.toBeNull()
  const before = rendererPerformance.snapshot().consumers.composer.hidden
  const append = async (item: import('../src/shared/contracts').AgentTimelineItem) => {
    const { agentSessionId, mutation, revision, stream, position } =
      await native.store.applyTimelineMutation({ type: 'append', agentSessionId: session.id, item })
    const cost = await measure(item.kind, {
      type: 'agent-timeline', agentSessionId, revision, mutation, stream, position, sourceHostId: session.hostId,
      evidence: { source: 'user', observedAt: revision, run: session.control.run }
    })
    expect(useAppStore.getState().timelines[session.id]?.revision).toBe(revision)
    if (item.kind === 'assistant_message') expect(cost).toEqual(silent)
    else expect(cost.composer.commits).toBe(1)
  }
  for (let revision = 2; revision <= 9; revision++) {
    await append({ ...original, id: `assistant-${revision}`, kind: 'assistant_message', content: 'Unrelated response content' })
  }
  expect(useAppStore.getState().timelines[session.id]?.items).toHaveLength(9)
  const after = rendererPerformance.snapshot().consumers.composer.hidden
  expect(after.commits - before.commits, JSON.stringify({ before, after })).toBe(0)
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  await append(makeInput(`prompt:${queued.operationId}`, queued.text))
  expect(useAppStore.getState().agentSteerQueues[session.id]).toEqual([retained])
  expect(submit).not.toHaveBeenCalled()
  await dom.render(scene(true))
  expect(dom.container.querySelector('.ProseMirror')).toBe(editor)
  expect(dom.container.querySelector('.composer-mailbox')).toBe(panel)
  expect(editor.getAttribute('contenteditable')).toBe('true')
  expect(dom.container.textContent).toContain(original.content)
  expect(useAppStore.getState().timelines[session.id]?.items.at(-1)?.content).toBe(queued.text)
  expect(dom.draft(session.id)).toBe('Keep my original editor and draft')
  expect(useAppStore.getState().sessions[0]?.control).toBe(session.control)
})

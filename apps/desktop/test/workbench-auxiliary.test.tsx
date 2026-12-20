// @vitest-environment happy-dom
import { act, createElement as h, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { createWorkbenchUserDocument, WORKBENCH_USER_STATE_KEY } from '../src/renderer/src/lib/workbench-user-storage'
import { auxiliaryUserValues } from './helpers/auxiliary-user-values'
import { providerCatalogReader, historySourcesReader } from './helpers/startup-observation-api-fixture'
import { fixturePath as _hygiene_fixturePath } from '../../../test/fixture-values.mjs'

const roots: string[] = [], disposers: (() => void | Promise<void>)[] = []
beforeEach(() => { vi.resetModules(); localStorage.clear(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })
afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose(); vi.restoreAllMocks();
  vi.unstubAllGlobals()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
function barrier() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
async function host() {
  const root = await mkdtemp(join(tmpdir(), 'amux-auxiliary-')); roots.push(root)
  const path = join(root, 'workbench-user-state.json'), user = new WorkbenchUserStateStore(path)
  return { root, path, user, saved: async () => JSON.parse((await user.read())!) }
}
async function fixture(importOld = false,
  heldRead?: { name: 'globalGoalPatrolOperation' | 'moteAvatarSaveDrafts' | 'agentBookmarks' | 'launcher' | 'moteFloating'; enter: () => void; release: Promise<void>; afterRelease?: () => void },
  values = auxiliaryUserValues(), storedState: Record<string, unknown> = {}) {
  const f = await host()
  const { api } = await import('../src/renderer/src/lib/api')
  const { useAppStore: store, prepareRendererUpdate } = await import('../src/renderer/src/store')
  const { desktopUserDocument: document, desktopUserFragments } = await import('../src/renderer/src/lib/desktop-user-state')
  if (heldRead) {
    const load = desktopUserFragments.load
    const gated: typeof load = async (name, validate) => {
      if (name === heldRead.name) { heldRead.enter(); await heldRead.release; heldRead.afterRelease?.() }
      return load(name, validate)
    }
    vi.spyOn(desktopUserFragments, 'load').mockImplementation(gated)
  }
  const launcher = await import('../src/renderer/src/lib/launcher-state')
  const bookmarks = await import('../src/renderer/src/lib/agent-bookmarks')
  const floating = await import('../src/renderer/src/lib/pmo-teams-topic-floating')
  const avatar = await import('../src/renderer/src/lib/mote-avatar-save-draft')
  const patrol = await import('../src/renderer/src/lib/global-goal-patrol-state')
  const config: any = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private' }], executors: {},
    workspaces: [{ id: 'original-workspace', name: 'Original', hostId: 'local', kind: 'folder', path: f.root }],
    appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  const session: any = { id: 'original-agent', kind: 'agent', providerId: 'codex', executorId: 'original-executor', hostId: 'local',
    workspacePath: f.root, label: 'Original', processState: 'running', createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1,
    promptSubmissionPredecessor: null, latestOutputBytes: 0, status: { state: 'working', source: 'native-hook', observedAt: 1 },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: 'original-agent', run: { runId: 'original-run' } } }
  await f.user.write(JSON.stringify({ state: { activeWorkspaceId: 'original-workspace', ...storedState }, version: 1,
    ...(importOld ? {} : { desktopFragments: values.fragments }) }))
  if (importOld) for (const [key, raw] of Object.entries(values.legacy)) localStorage.setItem(key, raw)
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => f.user.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(raw => f.user.importIfAbsent(raw))
  const writes = vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(raw => f.user.write(raw))
  vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(async () => { await f.user.read() })
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], recoveryCandidates: [] })
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  disposers.push(await store.getState().initialize())
  disposers.push(async () => { try { await document.persistent.flush() } catch { /* Stop this private failed batch before removing its test root. */ } })
  await prepareRendererUpdate('quit')
  const holdWrites = (fail = false) => {
    const entered = barrier(), release = barrier()
    disposers.push(release.resolve)
    writes.mockImplementation(async raw => { entered.resolve(); await release.promise; if (fail) throw new Error('Native disk ACK unavailable'); return f.user.write(raw) })
    return { entered: entered.promise, release: release.resolve }
  }
  return { ...f, values, api, store, document, launcher, bookmarks, floating, avatar, patrol, config, session, writes, holdWrites, prepareRendererUpdate }
}
async function render(node: React.ReactNode) {
  const { createRoot } = await import('react-dom/client'), { DesktopClientUiProvider } = await import('../src/renderer/src/components/DesktopClientUiProvider')
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container)
  await act(async () => root.render(h(DesktopClientUiProvider, null, node)))
  disposers.push(async () => { await act(async () => root.unmount()); container.remove() })
  return container
}

async function coldLauncher() {
  const f = await host(), values = auxiliaryUserValues(), entered = barrier(), release = barrier()
  disposers.push(release.resolve)
  const { api } = await import('../src/renderer/src/lib/api'), { useAppStore: store } = await import('../src/renderer/src/store')
  const launcher = await import('../src/renderer/src/lib/launcher-state')
  const target = { hostId: 'local', agentSessionId: 'original-agent', providerId: 'codex', workspacePath: f.root }
  const session: any = { id: target.agentSessionId, kind: 'agent', ...target, label: 'Original', processState: 'running', status: { state: 'working', source: 'native-hook', observedAt: 1 },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: target.agentSessionId, run: { runId: 'original-run' } } }
  const config: any = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private' }], executors: {},
    workspaces: [{ id: 'original-workspace', name: 'Original', hostId: 'local', kind: 'folder', path: f.root }],
    appearance: { terminalTheme: 'graphite' }, browser: { toolbar: {} } }
  store.setState({ config, sessions: [session], activeWorkspaceId: 'original-workspace' })
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(async () => { entered.resolve(); await release.promise; return f.user.read() })
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(raw => f.user.write(raw))
  vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(async () => { await f.user.read() })
  const seed = async (drafts: Record<string, unknown>) => {
    const raw = JSON.stringify({ state: { sections: {}, drafts, executors: {}, moteTopicId: null }, version: 0 })
    await f.user.write(JSON.stringify({ state: { original: 'Kept' }, version: 1, desktopFragments: { ...values.fragments, launcher: raw } }))
  }
  return { ...f, values, entered: entered.promise, release: release.resolve, api, store, launcher, target, session, seed }
}

it('actual root and all five consumers import exact original bytes into the same native document', async () => {
  const f = await fixture(true)
  const { GlobalGoalPatrolControl } = await import('../src/renderer/src/components/GlobalGoalPatrolControl')
  const { AgentInformationPreviewHost } = await import('../src/renderer/src/components/AgentInformationPreview')
  await render(h('div', null, h(GlobalGoalPatrolControl, { hasGoals: true }), h(AgentInformationPreviewHost)))
  await act(async () => {
    await vi.waitFor(() => expect(f.patrol.globalGoalPatrolSnapshot()?.operationId).toBe('original-patrol-operation'))
    await vi.waitFor(() => expect(f.bookmarks.agentBookmarks.get().bookmarks[0]?.excerpt).toBe('Original protected excerpt'))
    await vi.waitFor(() => expect(f.launcher.useLauncherState.persist.hasHydrated()).toBe(true))
    await vi.waitFor(() => expect(f.floating.moteFloatingPreferencesReady()).toBe(true))
  })
  expect(await f.avatar.readMoteAvatarSaveDraft(f.values.avatar.target)).toEqual(f.values.avatar)
  expect((await f.saved()).desktopFragments).toEqual(f.values.fragments)
  for (const key of Object.keys(f.values.legacy)) expect(localStorage.getItem(key)).toBeNull()
  expect(f.launcher.useLauncherState.getState().drafts['original-launcher']?.prompt).toBe('Original unsent prompt')
  expect(f.bookmarks.agentBookmarks.get().bookmarks[0]?.excerpt).toBe('Original protected excerpt')
  expect(f.floating.readPmoTeamsTopicFloatingState()?.size).toEqual({ width: 680, height: 460 })
  const native = new WorkbenchUserStateStore(f.path)
  expect(JSON.parse((await native.read())!).desktopFragments).toEqual(f.values.fragments)
})

it('opens the original workbench while the original patrol reader waits for demand', async () => {
  const entered = barrier(), release = barrier()
  const startup = fixture(false, { name: 'globalGoalPatrolOperation', enter: entered.resolve, release: release.promise })
  try {
    const phase = await Promise.race([startup.then(() => 'workbench'), entered.promise.then(() => 'patrol')])
    expect(phase, 'patrol must not block original workbench startup').toBe('workbench')
    const f = await startup
    expect(f.store.getState().loading).toBe(false)
    expect(f.store.getState().activeWorkspaceId).toBe(f.config.workspaces[0].id)
    expect(f.patrol.globalGoalPatrolSnapshot()?.operationId).toBeUndefined()
    const execute = vi.fn()
    f.store.setState({ executeControl: execute })
    const { GlobalGoalPatrolControl } = await import('../src/renderer/src/components/GlobalGoalPatrolControl')
    const control = await render(h(GlobalGoalPatrolControl, { hasGoals: true }))
    await entered.promise
    await act(async () => release.resolve())
    await vi.waitFor(() => expect(control.textContent).toContain('Check this review'))
    expect(f.patrol.globalGoalPatrolSnapshot()?.operationId).toBe(f.values.fragments.globalGoalPatrolOperation)
    expect(execute).not.toHaveBeenCalled()
  } finally {
    release.resolve()
    await startup
  }
})

it('reports original Timeline demand after startup, retaining captured input reconciliation after a reader closes', async () => {
  const { api } = await import('../src/renderer/src/lib/api')
  const generation = 9
  const report = vi.spyOn(api.sessions, 'timelineBodyDemand').mockResolvedValue(generation)
  const f = await fixture()
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith({ generation, sources: [] }))
  await vi.waitFor(() => expect(f.store.getState().sessions[0]?.control).toEqual(f.session.control))
  const source = { hostId: f.session.hostId, agentSessionId: f.session.control.agentSessionId }
  const release = f.store.getState().observeTimeline(f.session.id, source)
  try {
    await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith({ generation, sources: [source] }))
    f.store.setState({ agentSteerQueues: { [f.session.id]: [{ operationId: 'original-kept-input', text: 'Original captured input',
      status: 'deferred', awaitingExplicitSend: true, promptCondition: { expectedRun: f.session.control.run, afterSubmissionId: null } }] } })
    const callsBeforeRelease = report.mock.calls.length
    release()
    await Promise.resolve()
    expect(report).toHaveBeenCalledTimes(callsBeforeRelease)
    expect(report).toHaveBeenLastCalledWith({ generation, sources: [source] })
    f.store.setState({ agentSteerQueues: {} })
    await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith({ generation, sources: [] }))
    expect(f.store.getState().sessions[0]?.control).toEqual(f.session.control)
  } finally { release() }
})

it('opens the workbench while the original avatar request waits for its editor', async () => {
  const entered = barrier(), release = barrier(), values = auxiliaryUserValues()
  values.fragments.moteAvatarSaveDrafts['unrelated-corrupt-slot'] = 'Keep these opaque bytes'
  const startup = fixture(false, { name: 'moteAvatarSaveDrafts', enter: entered.resolve, release: release.promise }, values)
  try {
    const phase = await Promise.race([startup.then(() => 'workbench'), entered.promise.then(() => 'avatar')])
    expect(phase, 'avatar must not block original workbench startup').toBe('workbench')
    const f = await startup
    expect(f.store.getState().loading).toBe(false)
    expect(f.store.getState().activeWorkspaceId).toBe(values.avatar.target.workspaceId)
    const read = vi.spyOn(f.api.moteAvatars, 'read').mockRejectedValue(new Error('Original avatar observation unavailable'))
    const save = vi.spyOn(f.api.moteAvatars, 'save')
    const { SpaceIconPicker } = await import('../src/renderer/src/components/SpaceIconPicker')
    const original = { key: values.avatar.target.objectKey, name: 'Original Mote', kind: 'mote' as const, avatarTarget: values.avatar.target }
    const neighbor = { ...original, key: 'neighbor-object', name: 'Neighbor Mote', avatarTarget: { ...original.avatarTarget, topicId: 'neighbor-topic', objectKey: 'neighbor-object' } }
    let choose!: (target: typeof original) => void
    function Editor() {
      const [target, setTarget] = useState(original)
      choose = setTarget
      return h(SpaceIconPicker, { target, onClose() {} })
    }
    await render(h(Editor))
    await entered.promise
    expect(read).not.toHaveBeenCalled()
    await act(async () => choose(neighbor))
    await act(async () => release.resolve())
    await vi.waitFor(() => expect(read).toHaveBeenCalledExactlyOnceWith({ target: neighbor.avatarTarget }))
    await act(async () => choose(original))
    await vi.waitFor(() => expect(read).toHaveBeenLastCalledWith({ target: original.avatarTarget, operationId: values.avatar.operationId }))
    expect(read).toHaveBeenCalledTimes(2)
    expect(save).not.toHaveBeenCalled()
    expect((await f.saved()).desktopFragments.moteAvatarSaveDrafts).toEqual(values.fragments.moteAvatarSaveDrafts)
  } finally {
    release.resolve()
    await startup
  }
})

it('main projection writes preserve all private fragments and a late ACK keeps newer fragment input', async () => {
  const f = await fixture(), hold = f.holdWrites()
  f.launcher.useLauncherState.getState().setDraft('original-launcher', 'prompt', 'Earlier native input')
  const saving = f.launcher.checkpointLauncherState(); await hold.entered
  f.launcher.useLauncherState.getState().setDraft('original-launcher', 'prompt', 'Latest native input')
  f.store.getState().setAgentComposerDraft('original-region', 'New root draft')
  hold.release(); await saving; await f.prepareRendererUpdate('quit')
  const saved = await f.saved()
  expect(JSON.parse(saved.desktopFragments.launcher).state.drafts['original-launcher'].prompt).toBe('Latest native input')
  expect(saved.desktopFragments.moteAvatarSaveDrafts).toEqual(f.values.fragments.moteAvatarSaveDrafts)
  expect(saved.desktopFragments.agentBookmarks).toBe(f.values.fragments.agentBookmarks)
  expect(saved.state.agentComposerDrafts['original-region']).toBe('New root draft')
  expect(f.document.persistent.pending()).toBe(false)
})

it('unknown fragment read never becomes absence or overwrites original bytes after host read refusal', async () => {
  const f = await host(), held = JSON.stringify({ state: { original: 'Keep' }, version: 1, desktopFragments: auxiliaryUserValues().fragments })
  await f.user.write(held)
  const doc = createWorkbenchUserDocument({ readWorkbenchState: async () => { throw Error('Host read unavailable') },
    writeWorkbenchState: raw => f.user.write(raw), importWorkbenchState: raw => f.user.importIfAbsent(raw) }, () => localStorage)
  expect(doc.confirmedProjectionDigest()).toBeNull()
  expect(() => doc.read('globalGoalPatrolOperation')).toThrow('not yet readable')
  await expect(doc.load('launcher', () => {})).rejects.toThrow('Host read unavailable')
  expect(() => doc.write('launcher', '{}')).toThrow('not yet readable')
  expect(await f.saved()).toEqual(JSON.parse(held))
})

it('malformed original fragment stays untouched while unrelated original fragments remain usable', async () => {
  const f = await host(), values = auxiliaryUserValues()
  await f.user.write(JSON.stringify({ state: { original: true }, version: 1 }))
  localStorage.setItem('agentmux-launcher', '{original broken bytes')
  const doc = createWorkbenchUserDocument({ readWorkbenchState: () => f.user.read(), writeWorkbenchState: raw => f.user.write(raw),
    importWorkbenchState: raw => f.user.importIfAbsent(raw) }, () => localStorage)
  await expect(doc.load('launcher', raw => { if (raw) JSON.parse(raw) })).rejects.toThrow()
  await doc.load('globalGoalPatrolOperation', () => {})
  doc.write('globalGoalPatrolOperation', values.fragments.globalGoalPatrolOperation)
  await doc.checkpoint('globalGoalPatrolOperation')
  expect(localStorage.getItem('agentmux-launcher')).toBe('{original broken bytes')
  expect((await f.saved()).desktopFragments).not.toHaveProperty('launcher')
  expect((await f.saved()).state.original).toBe(true)
})

it.each(['missing', 'void', 'foreign-body', 'wrong-size', 'empty-owner', 'unknown-durability', 'invalid-time'])(
  'native %s acknowledgement cannot clear the submitted whole-document pending input', async variant => {
    const f = await host(), values = auxiliaryUserValues()
    await f.user.write(JSON.stringify({ state: { original: true }, version: 1, desktopFragments: values.fragments }))
    let invalid = true
    const doc = createWorkbenchUserDocument({ readWorkbenchState: () => f.user.read(), importWorkbenchState: raw => f.user.importIfAbsent(raw),
      writeWorkbenchState: async raw => {
        const receipt = await f.user.write(raw)
        if (!invalid) return receipt
        if (variant === 'missing') return null
        if (variant === 'void') return undefined
        return { ...receipt, ...(variant === 'foreign-body' ? { contentDigest: 'f'.repeat(64) } :
          variant === 'wrong-size' ? { sizeBytes: receipt.sizeBytes + 1 } : variant === 'empty-owner' ? { path: '' } :
          variant === 'unknown-durability' ? { diskDurability: 'unconfirmed' } : { confirmedAt: NaN }) }
      } }, () => localStorage)
    await doc.load('launcher', () => {})
    const raw = JSON.stringify({ state: { drafts: { original: { prompt: 'New protected input' } } }, version: 0 })
    doc.write('launcher', raw)
    await expect(doc.checkpoint('launcher')).rejects.toThrow('acknowledgement did not confirm')
    expect(doc.persistent.pending()).toBe(true); expect(doc.read('launcher')).toBe(raw)
    invalid = false
    await doc.checkpoint('launcher')
    await doc.persistent.flush()
    expect(doc.persistent.pending()).toBe(false); expect((await f.saved()).desktopFragments.launcher).toBe(raw)
  })

it('actual Launcher retains early edits across delayed original hydration without replacing saved sibling fields', async () => {
  const f = await host(), values = auxiliaryUserValues(), hold = barrier()
  await f.user.write(JSON.stringify({ state: {}, version: 1, desktopFragments: values.fragments }))
  const { api } = await import('../src/renderer/src/lib/api')
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(async () => { await hold.promise; return f.user.read() })
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(raw => f.user.write(raw))
  const launcher = await import('../src/renderer/src/lib/launcher-state')
  const loading = launcher.initializeLauncherState()
  launcher.useLauncherState.getState().setDraft('original-launcher', 'prompt', 'Early new prompt')
  hold.resolve(); await loading; await launcher.checkpointLauncherState()
  const draft = JSON.parse((await f.saved()).desktopFragments.launcher).state.drafts['original-launcher']
  expect(draft.prompt).toBe('Early new prompt'); expect(draft.note).toBe('Original unsaved Note')
  expect(draft.unknownUserField).toBe('Retain original opaque user bytes')
})

it('Launcher keeps conflicting original fields in Drafts after an early edit, late receipt and reopen', async () => {
  const f = await coldLauncher(), key = 'group:original', owner = f.launcher.useLauncherState
  const { useLauncherInputs } = await import('../src/renderer/src/lib/launcher-inputs')
  const { focusPrompts, hasFocusPrompts } = await import('../src/renderer/src/lib/focus-launch-input')
  const { inputHistoryFeed } = await import('../src/renderer/src/input-history/input-history-feed')
  const placement = { tabId: 'original-tab', regionId: 'original-region' }
  const prompt = '  Original unsent work\nSecond line  ', note = 'Original note', browser = 'https://original.invalid/'
  const names = { agentName: 'Old agent', tabName: 'Original tab' }
  const focusTask = { scope: { kind: 'project', hostId: 'local', projectSpaceId: 'original-project' }, selection: { kind: 'all' } }
  await f.seed({ [key]: { prompt, note, browser, names, focusTask, optionsByProvider: { original: { mode: 'old', speed: 'unchanged' } },
    focusProject: { placement, claimed: { prompt: true, names: true, optionsByProvider: true } } },
    sibling: { note: 'Another draft', browser: '', prompt: 'Untouched' } })
  const reading = f.launcher.initializeLauncherState()
  await f.entered
  let inputs!: ReturnType<typeof useLauncherInputs>
  function Group() { inputs = useLauncherInputs(undefined, key); return h('output', null, inputs.prompt) }
  const surface = await render(h(Group))
  await act(async () => {
    inputs.setPrompt('intermediate')
    inputs.setPrompt('New prompt')
    inputs.setName('agentName', 'New agent')
    inputs.selectOption('original', 'mode', 'new')
    owner.getState().setDraft(key, 'note', 'New note')
    owner.getState().setDraft(key, 'browser', '')
  })
  expect(surface.textContent).toBe('New prompt')
  await act(async () => { f.release(); await reading })
  expect(inputs.names).toEqual({ ...names, agentName: 'New agent' })
  expect(surface.textContent).toBe('New prompt')
  expect(owner.getState().drafts[key]?.focusTask).toBeUndefined()
  await act(async () => {
    inputs.setPrompt('Later revision')
    inputs.setPrompt('New prompt')
    owner.getState().clearAgentInputsIfUnchanged(key, { prompt: 'New prompt', names: inputs.names, optionsByProvider: inputs.optionsByProvider }, placement)
  })
  await f.launcher.checkpointLauncherState()
  const raw = await new WorkbenchUserStateStore(f.path).read()
  const drafts = JSON.parse(JSON.parse(raw!).desktopFragments.launcher).state.drafts
  expect(drafts[key]).toMatchObject({ prompt: 'New prompt', note: 'New note', browser: '', names: { ...names, agentName: 'New agent' },
    optionsByProvider: { original: { mode: 'new', speed: 'unchanged' } } })
  expect(drafts.sibling.prompt).toBe('Untouched')
  expect(hasFocusPrompts(drafts)).toBe(true)
  const history = inputHistoryFeed(focusPrompts(drafts), [], [])
  expect(history.map(input => input.originalText).sort()).toEqual([prompt, note, browser, names.agentName, 'old'].sort())
  const savedPrompt = history.find(input => input.originalText === prompt)!
  expect(drafts[savedPrompt.local!.key].focusTask).toEqual(focusTask)
  expect(history.every(input => input.status.filter === 'draft' && !input.route && !input.draftKey)).toBe(true)
  const { InputHistoryCard } = await import('../src/renderer/src/input-history/InputHistoryCard')
  const { inputHistoryContext, inputHistoryMotes } = await import('../src/renderer/src/input-history/input-history-context')
  const copy = vi.spyOn(f.api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const card = await render(h(InputHistoryCard, { record: savedPrompt, active: true, previouslyRead: false, onBlock: vi.fn(),
    context: inputHistoryContext(savedPrompt, f.store.getState(), inputHistoryMotes(null), 'local') }))
  const details = card.querySelector<HTMLDetailsElement>('.focus-input-history__disclosure')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  const button = [...card.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Copy original')!
  await act(async () => button.click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(prompt)
  expect(surface.textContent).toBe('New prompt')
})

it.each(['free', 'occupied', 'occupied without later typing'])('Launcher reconciles a Mote send held before readback (slot %s)', async slot => {
  const occupied = slot !== 'free'
  const f = await coldLauncher(), owner = f.launcher.useLauncherState, key = 'mote-main-start:reading'
  const { useMoteHeldEntryInput } = await import('../src/renderer/src/lib/mote-entry-hold')
  const { focusPrompts } = await import('../src/renderer/src/lib/focus-launch-input')
  const { inputHistoryFeed } = await import('../src/renderer/src/input-history/input-history-feed')
  const stale = { operationId: 'original-hold', holder: 'closed-view', prompt: 'Held by previous view' }
  const first = '  Message while reading\nKeep these spaces  '
  const next = slot === 'occupied without later typing' ? '' : 'Newer unsent edit'
  await f.seed({ [key]: { browser: '', note: '', prompt: '', ...(occupied && { heldPrompt: stale }) } })
  const loading = f.launcher.initializeLauncherState()
  await f.entered
  let entry!: ReturnType<typeof useMoteHeldEntryInput>
  function Reading() { entry = useMoteHeldEntryInput(key, true); return null }
  await render(h(Reading))
  await act(async () => { owner.getState().setDraft(key, 'prompt', first); entry.hold() })
  const sent = entry.held!
  expect(sent.prompt).toBe(first)
  if (next) await act(async () => { owner.getState().setDraft(key, 'prompt', next) })
  await act(async () => { f.release(); await loading })
  await f.launcher.checkpointLauncherState()
  const raw = await new WorkbenchUserStateStore(f.path).read()
  const drafts = JSON.parse(JSON.parse(raw!).desktopFragments.launcher).state.drafts
  const history = inputHistoryFeed(focusPrompts(drafts), [], [])
  if (occupied) {
    expect(entry.held).toBeNull()
    expect(drafts[key].heldPrompt).toBeUndefined()
    expect(drafts[key].prompt).toBe(next ? stale.prompt + '\n\n' + next : stale.prompt)
    const send = vi.fn(() => true)
    entry.submit(sent.operationId, send)
    entry.submit(stale.operationId, send)
    expect(send).not.toHaveBeenCalled()
    expect(history.map(item => item.originalText)).toEqual([first])
    expect(history[0]?.route).toBeUndefined()
    expect(history[0]?.draftKey).toBeUndefined()
    expect(drafts[history[0]!.local!.key]).toEqual({ browser: '', note: '', prompt: first })
  } else {
    expect(entry.held).toEqual(sent)
    expect(drafts[key]).toMatchObject({ heldPrompt: sent, prompt: next })
    expect(history).toEqual([])
  }
})

it.each([0, 128])('Launcher retains one original for repeated edits alongside %i untouched drafts', async siblings => {
  const f = await coldLauncher(), key = 'group:edited'
  const { focusPrompts } = await import('../src/renderer/src/lib/focus-launch-input')
  const others = Object.fromEntries(Array.from({ length: siblings }, (_, index) =>
    ['group:' + index, { browser: '', note: 'Unrelated note', prompt: 'Separate input ' + index }]))
  await f.seed({ ...others, [key]: { browser: '', note: '', prompt: 'One original' } })
  const loading = f.launcher.initializeLauncherState()
  await f.entered
  const owner = f.launcher.useLauncherState
  for (let index = 0; index < 32; index++) owner.getState().setDraft(key, 'prompt', 'Revision ' + index)
  expect(f.api.ui.writeWorkbenchState).not.toHaveBeenCalled()
  f.release(); await loading; await f.launcher.checkpointLauncherState()
  const drafts = JSON.parse((await f.saved()).desktopFragments.launcher).state.drafts
  expect(drafts[key].prompt).toBe('Revision 31')
  expect(Object.keys(drafts)).toHaveLength(siblings + 2)
  expect(focusPrompts(drafts).map(item => item.text)).toEqual(['One original'])
})

it('actual bookmark retry reopens the same failed native read and merges current pins without restarting', async () => {
  const f = await host(), values = auxiliaryUserValues()
  await f.user.write(JSON.stringify({ state: { original: true }, version: 1, desktopFragments: values.fragments }))
  const { api } = await import('../src/renderer/src/lib/api')
  const reading = vi.spyOn(api.ui, 'readWorkbenchState').mockRejectedValue(new Error('Original native read unavailable'))
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(raw => f.user.write(raw))
  const { agentBookmarks } = await import('../src/renderer/src/lib/agent-bookmarks')
  await agentBookmarks.retry()
  expect(agentBookmarks.get().persistenceIssue?.phase).toBe('read')
  agentBookmarks.pin({ hostId: 'local', agentSessionId: 'new-user-pin', presentationId: 'new-view', label: 'New visible reading',
    workspaceName: 'Original', bounds: { x: 10, y: 10, width: 400, height: 300 } })
  reading.mockImplementation(() => f.user.read())
  await agentBookmarks.retry()
  expect(agentBookmarks.get().bookmarks.map(item => item.agentSessionId)).toEqual(['original-retained-agent', 'new-user-pin'])
  expect(agentBookmarks.get().persistenceIssue).toBeNull()
  expect(JSON.parse((await f.saved()).desktopFragments.agentBookmarks).bookmarks).toHaveLength(2)
})

it('bookmark recovery is independent of opening the workbench and keeps exact early edits', async () => {
  const entered = barrier(), release = barrier(), values = auxiliaryUserValues()
  const [source] = JSON.parse(values.fragments.agentBookmarks).bookmarks
  const retained = (agentSessionId: string) => ({ ...source, agentSessionId, key: JSON.stringify(['local', agentSessionId]) })
  const original = retained('original-agent'), closed = retained('closed-agent')
  const moved = { ...retained('moved-agent'), sourceRuntimeId: 'original-bookmark-runtime' }
  values.fragments.agentBookmarks = JSON.stringify({ version: 1, bookmarks: [original, moved, closed, source] })
  const startup = fixture(false, { name: 'agentBookmarks', enter: entered.resolve, release: release.promise }, values)
  try {
    const phase = await Promise.race([startup.then(() => 'workbench'), entered.promise.then(() => 'bookmarks')])
    expect(phase, 'bookmarks must not block original workbench startup').toBe('workbench')
    const f = await startup
    expect(f.store.getState().loading).toBe(false)
    expect(f.store.getState().activeWorkspaceId).toBe(f.config.workspaces[0].id)
    const { AgentInformationPreviewHost } = await import('../src/renderer/src/components/AgentInformationPreview')
    const { agentInformationPreview } = await import('../src/renderer/src/lib/agent-information-preview')
    const { agentContextForSession } = await import('../src/renderer/src/lib/focus-context')
    const surface = await render(h('section', null, h('input', { 'aria-label': 'Original input' }), h(AgentInformationPreviewHost)))
    await entered.promise
    expect(surface.querySelector('.agent-bookmarks-issue')).toBeNull()
    const input = surface.querySelector('input')!, anchor = surface.ownerDocument.createElement('button')
    surface.append(anchor)
    const context = { ...agentContextForSession(f.session, undefined, 'Original Agent', undefined, null),
      recap: { text: 'Reading while recovery is pending', source: 'Last assistant message' as const, origin: 'timeline' as const } }
    await act(async () => agentInformationPreview.show({ token: {}, id: 'early-original-reading', anchor, context, enterReading: false,
      keepOpen() {}, openWorkface() {}, restoreFocus() {} }))
    const reader = document.querySelector<HTMLElement>('.agent-information-reader')!
    expect(reader.textContent).toContain('Reading while recovery is pending')
    const held = reader.querySelector<HTMLElement>('.agent-information-reader__reading')!
    await act(async () => {
      held.scrollTop = 37
      reader.querySelector<HTMLButtonElement>('button[aria-label="Pin Agent bookmark"]')!.click()
    })
    expect(held.textContent).toContain('Reading while recovery is pending')
    const bookmarks = f.bookmarks.agentBookmarks, changedBounds = { x: 115, y: 140, width: 390, height: 320 }
    const pendingBounds = { x: 10, y: 12, width: 470, height: 450 }
    const pin = (agentSessionId: string) => bookmarks.pin({ hostId: 'local', agentSessionId, presentationId: 'current-placement',
      label: 'New visible reading', workspaceName: 'Original', bounds: pendingBounds })
    await act(async () => {
      pin(moved.agentSessionId); bookmarks.setBounds(moved.key, changedBounds)
      bookmarks.updateSnapshot(moved.key, { label: 'Earlier provisional projection', workspaceName: 'Original', excerpt: 'Other source' })
      bookmarks.remove(closed.key); pin('new-agent')
      input.value = 'Original input in use'; input.focus()
    })
    expect((await f.saved()).desktopFragments.agentBookmarks).toBe(values.fragments.agentBookmarks)
    await act(async () => release.resolve())
    await vi.waitFor(() => {
      const saved = bookmarks.get().bookmarks
      expect(saved.find(item => item.key === original.key)?.bounds).toEqual(original.bounds)
      expect(saved.find(item => item.key === original.key)?.presentationId).toBe(original.presentationId)
      expect(saved.find(item => item.key === moved.key)).toEqual({ ...moved, bounds: changedBounds })
      expect(saved.find(item => item.key === closed.key)).toBeUndefined()
      expect(saved.find(item => item.agentSessionId === 'new-agent')?.bounds).toEqual(pendingBounds)
      expect(saved.find(item => item.key === source.key)).toEqual(source)
    })
    const reading = [...document.querySelectorAll<HTMLElement>('.agent-information-reader')].find(node => node.dataset.bookmarkKey === original.key)
    expect(reading).toBe(reader); expect(held.textContent).toContain('Reading while recovery is pending')
    expect(held.scrollTop).toBe(37)
    expect(document.activeElement).toBe(input); expect(input.value).toBe('Original input in use')
    await vi.waitFor(async () => {
      expect(JSON.parse((await f.saved()).desktopFragments.agentBookmarks).bookmarks).toEqual(bookmarks.get().bookmarks)
    })
    await f.prepareRendererUpdate('quit')
  } finally { release.resolve(); await startup.catch(() => undefined) }
})

it('a repaired original native fragment can be reread in place without replacing current root or neighboring data', async () => {
  const f = await host(), values = auxiliaryUserValues()
  await f.user.write(JSON.stringify({ state: { original: true }, version: 1, desktopFragments: { ...values.fragments, launcher: '{broken native fragment' } }))
  const { api } = await import('../src/renderer/src/lib/api')
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => f.user.read())
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(raw => f.user.write(raw))
  const launcher = await import('../src/renderer/src/lib/launcher-state')
  await expect(launcher.initializeLauncherState()).rejects.toThrow()
  launcher.useLauncherState.getState().setDraft('original-launcher', 'prompt', 'Current input after failed original read')
  await f.user.write(JSON.stringify({ state: { original: true }, version: 1, desktopFragments: values.fragments }))
  const before = await f.saved()
  await launcher.initializeLauncherState(); await launcher.checkpointLauncherState()
  const saved = await f.saved(), draft = JSON.parse(saved.desktopFragments.launcher).state.drafts['original-launcher']
  expect(draft.prompt).toBe('Current input after failed original read'); expect(draft.note).toBe('Original unsaved Note')
  const { focusPrompts } = await import('../src/renderer/src/lib/focus-launch-input')
  expect(focusPrompts(JSON.parse(saved.desktopFragments.launcher).state.drafts).map(input => input.text)).toEqual(['Original unsent prompt'])
  expect(saved.state).toEqual(before.state)
  expect(saved.desktopFragments.moteAvatarSaveDrafts).toEqual(values.fragments.moteAvatarSaveDrafts)
})

it('Launcher input does not hold the workbench and is confirmed by its own launch action', async () => {
  const entered = barrier(), release = barrier()
  const values = auxiliaryUserValues(), originalLauncher = JSON.parse(values.fragments.launcher)
  originalLauncher.state.sections['original-workspace'].terminal = 'hidden'
  values.fragments.launcher = JSON.stringify(originalLauncher)
  let failFirstRead = true
  const startup = fixture(false, { name: 'launcher', enter: entered.resolve, release: release.promise,
    afterRelease: () => { if (failFirstRead) { failFirstRead = false; throw new Error('Original Launcher read unavailable') } } }, values)
  try {
    const { useAppStore: store } = await import('../src/renderer/src/store')
    await entered.promise
    await vi.waitFor(() => expect(store.getState().loading, 'launcher must not block original workbench startup').toBe(false), { timeout: 3000 })
    const f = await startup
    expect(f.store.getState().activeWorkspaceId).toBe('original-workspace')
    expect(f.store.getState().sessions.find(item => item.id === 'original-agent')?.control.run.runId).toBe('original-run')
    const { NewTabSurface } = await import('../src/renderer/src/components/NewTabSurface')
    const { AgentTaskAction } = await import('../src/renderer/src/components/AgentTaskAction')
    const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs')
    const { composerConfig } = await import('./helpers/composer-dom-fixture')
    const group = 'original-launcher-group', tab = 'original-launcher-tab', region = 'original-launcher-region'
    const executor = Object.values(composerConfig.executors)[0]!, launch = vi.fn().mockResolvedValue(undefined), prewarm = vi.fn()
    const owner = f.launcher.useLauncherState
    const launchTab = createWorkbenchTab(tab, { regionId: region, kind: 'launcher', workspaceId: 'original-workspace' })
    f.store.setState({ config: { ...f.config, executors: { 'provisional-executor': { ...executor, label: 'Other Agent' }, 'original-executor': executor } },
      tabs: { ...f.store.getState().tabs, [tab]: launchTab },
      agentComposerDrafts: { ...f.store.getState().agentComposerDrafts, [region]: 'Original region input' },
      workbenchNavigationInputPolicy: null, workbenchSpaceSelection: null,
      detectExecutors: vi.fn().mockResolvedValue(undefined), prewarmTerminal: prewarm, launchAgent: launch })
    const surface = await render(h(NewTabSurface, { tabGroupId: group, tabId: tab, regionId: region }))
    const createTask = vi.fn(async () => 'Treat the actual saved Mote as the recipient')
    const help = await render(h(AgentTaskAction, { scopeKey: 'original-tool', preview: 'Original task', createTask }))
    const launchButton = () => surface.querySelector<HTMLButtonElement>('.launcher-launch-button')!
    const helpButton = () => help.querySelector<HTMLButtonElement>('.launcher-mote__create')!
    expect(launchButton().disabled, 'launch must wait for the original Launcher input').toBe(true)
    expect(helpButton().disabled, 'Mote handoff must wait for the original recipient').toBe(true)
    expect(prewarm, 'automatic terminal warming must wait for the original section preference').not.toHaveBeenCalled()
    await act(async () => f.store.setState(state => ({ tabs: { ...state.tabs, [tab]: createWorkbenchTab(tab,
      { regionId: region, kind: 'launcher', workspaceId: 'original-workspace', executorId: 'provisional-executor' }) } })))
    expect(launchButton().disabled, 'an explicitly selected Region executor stays available').toBe(false)
    await act(async () => launchButton().click())
    expect(launch).toHaveBeenCalledExactlyOnceWith('provisional-executor', 'Original region input', group, { tabId: tab, regionId: region },
      {}, { agentName: undefined, tabName: undefined }, undefined, undefined, undefined, undefined)
    launch.mockClear()
    await act(async () => f.store.setState(state => ({ tabs: { ...state.tabs, [tab]: launchTab } })))
    await act(async () => {
      launchButton().click(); helpButton().click()
      owner.getState().setDraft('original-launcher', 'prompt', 'New input while the original read is pending')
      release.resolve()
    })
    expect(launch).not.toHaveBeenCalled()
    expect(createTask).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(surface.textContent).toContain('Retry saved input'))
    const retry = [...surface.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Retry saved input')!
    await act(async () => {
      retry.click()
      await vi.waitFor(() => expect(owner.persist.hasHydrated()).toBe(true))
    })
    expect(owner.getState().drafts['original-launcher']).toMatchObject({ prompt: 'New input while the original read is pending', note: 'Original unsaved Note' })
    expect(owner.getState().persistenceIssue).toBeNull()
    expect(prewarm).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(launchButton().disabled).toBe(false))
    expect(helpButton().disabled).toBe(false)
    await act(async () => launchButton().click())
    expect(launch).toHaveBeenCalledExactlyOnceWith('original-executor', 'Original region input', group, { tabId: tab, regionId: region },
      {}, { agentName: undefined, tabName: undefined }, undefined, undefined, undefined, undefined)
    await f.launcher.checkpointLauncherState()
    expect(JSON.parse((await f.saved()).desktopFragments.launcher).state.drafts['original-launcher']).toMatchObject({
      prompt: 'New input while the original read is pending', note: 'Original unsaved Note' })
  } finally { release.resolve(); await startup.catch(() => undefined) }
})

it('Mote floating retains just the pinned member selection through native disk reopen and a later explicit close', async () => {
  const f = await fixture(), owner = f.floating
  await owner.initializeMoteFloatingPreferences()
  const reference = { displayWorkspaceId: 'original-workspace', groupId: 'original-group', tabId: 'member-tab', regionId: 'member-region' }
  const reopen = async () => {
    const saved = JSON.parse((await new WorkbenchUserStateStore(f.path).read())!)
    expect(saved.desktopFragments.launcher).toBe(f.values.fragments.launcher)
    expect(saved.desktopFragments.agentBookmarks).toBe(f.values.fragments.agentBookmarks)
    return JSON.parse(saved.desktopFragments.moteFloating)
  }
  owner.updateMoteFloatingPreference(() => ({ open: true, targetTabId: reference.tabId, reference,
    conversationIntent: 'member', conversationEntry: 1 }))
  await f.prepareRendererUpdate('quit')
  const pinned = await reopen()
  expect(pinned).toMatchObject({ open: true, reference, conversationIntent: 'member' })
  expect(pinned).not.toHaveProperty('conversationEntry')
  const edit = vi.spyOn(f.document, 'write')
  f.writes.mockClear()
  for (let i = 2; i <= 100; i++) owner.updateMoteFloatingPreference(() => ({ conversationEntry: i }))
  await f.document.persistent.flush()
  expect(edit).not.toHaveBeenCalled()
  expect(f.writes).not.toHaveBeenCalled()
  expect(await reopen()).toEqual(pinned)
  owner.requestPmoTeamsTopicFloatingClose({ restoreFocus: false })
  await f.prepareRendererUpdate('quit')
  const closed = await reopen()
  expect(closed).toMatchObject({ open: false, reference })
  expect(closed).not.toHaveProperty('conversationIntent')
  expect(closed).not.toHaveProperty('conversationEntry')
})

it('Mote floating preferences do not hold startup or replace a later exact presentation', async () => {
  const entered = barrier(), release = barrier(), values = auxiliaryUserValues()
  const original = { ...JSON.parse(values.fragments.moteFloating), open: true }
  values.fragments.moteFloating = JSON.stringify(original)
  const startup = fixture(false, { name: 'moteFloating', enter: entered.resolve, release: release.promise }, values)
  try {
    const { useAppStore: store } = await import('../src/renderer/src/store')
    await entered.promise
    await vi.waitFor(() => expect(store.getState().loading, 'Mote preferences must not block original workbench startup').toBe(false), { timeout: 3000 })
    const f = await startup, owner = f.floating
    expect(f.store.getState().activeWorkspaceId).toBe('original-workspace')
    expect(f.store.getState().sessions.find(item => item.id === 'original-agent')?.control.run.runId).toBe('original-run')
    const { PmoTeamsTopicEntry } = await import('../src/renderer/src/components/PmoTeamsTopicEntry')
    const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs')
    const { createWorkspaceLayout } = await import('@agentmux/layout')
    const target = { displayWorkspaceId: 'original-workspace', groupId: 'original-group', tabId: 'exact-tab', regionId: 'exact-region' }
    f.store.setState(state => ({ tabs: { ...state.tabs, [target.tabId]: createWorkbenchTab(target.tabId, {
      regionId: target.regionId, workspaceId: target.displayWorkspaceId, kind: 'agent', phase: 'attached', sessionId: 'original-agent'
    }) }, layouts: { ...state.layouts, [target.displayWorkspaceId]: createWorkspaceLayout(target.groupId, [target.tabId]) } }))
    const root = await render(h('section', null, h('input', { defaultValue: 'Original input in use' }), h(PmoTeamsTopicEntry)))
    const brand = root.querySelector<HTMLButtonElement>('[data-pmo-teams-topic-launcher] button')!, input = root.querySelector('input')!
    expect(owner.readPmoTeamsTopicFloatingState()).toMatchObject({ open: false, focusChatTopicId: null })
    expect(owner.readPmoTeamsTopicFloatingState()?.preferenceIssue).toBeUndefined()
    expect(brand.dataset.moteTargetTopic).toBeUndefined()
    await act(async () => brand.click())
    expect(owner.readPmoTeamsTopicFloatingState()?.open, 'opening the remembered Mote must await its original target').toBe(false)

    let entry = -1
    await act(async () => {
      entry = owner.requestAgentConversationFloatingOpen('original-agent', 'local', 'Initial message', target)
      owner.setAgentConversationFloatingMessage('original-agent', 'New message on the original view', entry)
    })
    expect(owner.readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, reference: target, conversationEntry: entry })
    await act(async () => {
      owner.requestPmoTeamsTopicFloatingClose({ restoreFocus: false })
      input.focus()
    })
    expect((await f.saved()).desktopFragments.moteFloating).toBe(values.fragments.moteFloating)
    await act(async () => { release.resolve(); await owner.initializeMoteFloatingPreferences(); await Promise.resolve() })
    expect(owner.readPmoTeamsTopicFloatingState(), 'late preferences must preserve the later exact close and its view').toMatchObject({
      open: false, reference: target, agentTarget: { hostId: 'local', agentSessionId: 'original-agent' }, conversationEntry: entry,
      entryMessage: 'New message on the original view', railMode: original.railMode, size: original.size, focusChatTopicId: original.focusChatTopicId
    })
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('Original input in use')
    await f.prepareRendererUpdate('quit')
    expect(JSON.parse((await f.saved()).desktopFragments.moteFloating)).toMatchObject({
      open: false, reference: target, railMode: original.railMode, size: original.size, focusChatTopicId: original.focusChatTopicId
    })
    expect(JSON.parse((await f.saved()).desktopFragments.launcher).state.drafts['original-launcher']?.prompt).toBe('Original unsent prompt')
  } finally { release.resolve(); await startup.catch(() => undefined) }
})

it('Mote floating preferences retry from the actual entry and open the exact remembered topic', async () => {
  const entered = barrier(), release = barrier()
  let reads = 0
  const startup = fixture(false, { name: 'moteFloating', enter: entered.resolve, release: release.promise,
    afterRelease: () => { if (++reads === 1) throw new Error('Original Mote preferences unavailable') } })
  try {
    await entered.promise
    const f = await startup, owner = f.floating
    const { PmoTeamsTopicEntry } = await import('../src/renderer/src/components/PmoTeamsTopicEntry')
    const root = await render(h('section', null, h(PmoTeamsTopicEntry), h('input', { defaultValue: 'Other active draft' }),
      h('div', { 'data-pmo-teams-topic-floating': '', tabIndex: -1 })))
    const brand = root.querySelector<HTMLButtonElement>('[data-pmo-teams-topic-launcher] button')!
    const editor = root.querySelector<HTMLInputElement>('input')!
    await act(async () => { brand.click(); release.resolve() })
    await vi.waitFor(() => expect(brand.getAttribute('aria-label')).toBe('Retry Mote preferences'))
    expect(owner.readPmoTeamsTopicFloatingState()?.open).toBe(false)
    expect((await f.saved()).desktopFragments.moteFloating).toBe(f.values.fragments.moteFloating)
    await act(async () => {
      brand.focus()
      brand.click()
      editor.focus()
      await owner.initializeMoteFloatingPreferences()
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    })
    expect(reads).toBe(2)
    expect(owner.readPmoTeamsTopicFloatingState()).toMatchObject({ open: true, targetTopicId: 'original-topic', size: { width: 680, height: 460 } })
    expect(owner.readPmoTeamsTopicFloatingState()?.preferenceIssue).toBeUndefined()
    expect(document.activeElement, 'the restored Mote must preserve the later keyboard focus').toBe(editor)
  } finally { release.resolve(); await startup.catch(() => undefined) }
})

it('avatar configuration handoff leaves startup usable and preserves newer configuration', async () => {
  const entered = barrier(), release = barrier()
  const { api } = await import('../src/renderer/src/lib/api')
  const { useAppStore: store } = await import('../src/renderer/src/store')
  const { spaceObjectIdentityKey } = await import('../src/renderer/src/lib/space-object-appearance')
  const iconKey = spaceObjectIdentityKey('local', _hygiene_fixturePath('work/avatar-target'))
  const oldIcons = { [iconKey]: 'code' }
  const writeback = vi.spyOn(api.config, 'save').mockImplementation(async config => {
    entered.resolve(); await release.promise; return config
  })
  const startup = fixture(false, undefined, auxiliaryUserValues(), { spaceObjectIcons: oldIcons })
  try {
    await entered.promise
    await vi.waitFor(() => expect(store.getState().loading, 'avatar configuration writeback must not block startup').toBe(false), { timeout: 3000 })
    const f = await startup
    expect(f.store.getState().activeWorkspaceId).toBe('original-workspace')
    expect(f.store.getState().sessions.find(item => item.id === 'original-agent')?.control.run.runId).toBe('original-run')
    expect(f.store.getState().spaceObjectIcons).toEqual(oldIcons)
    expect((await f.saved()).state.spaceObjectIcons).toEqual(oldIcons)
    expect(writeback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ appearance: expect.objectContaining({ spaceObjectIcons: oldIcons }) }), f.config)
    const unrelatedPublication = { ...f.config, appearance: { ...f.config.appearance, terminalFontSize: 16 } }
    f.store.getState().setConfig(unrelatedPublication)
    expect(f.store.getState().spaceObjectIcons).toEqual(oldIcons)
    const newer = { ...unrelatedPublication, appearance: { ...unrelatedPublication.appearance, spaceObjectIcons: { [iconKey]: 'folder' } } }
    f.store.getState().setConfig(newer)
    release.resolve()
    await writeback.mock.results[0]?.value
    await Promise.resolve()
    expect(f.store.getState().config, 'late avatar acknowledgement must keep newer configuration').toBe(newer)
    expect(f.store.getState().spaceObjectIcons).toEqual(newer.appearance.spaceObjectIcons)
  } finally { release.resolve(); await startup.catch(() => undefined) }
})

it('avatar configuration handoff keeps original bytes when the response lacks avatar ownership', async () => {
  const { api } = await import('../src/renderer/src/lib/api')
  const { spaceObjectIdentityKey } = await import('../src/renderer/src/lib/space-object-appearance')
  const iconKey = spaceObjectIdentityKey('local', _hygiene_fixturePath('work/other-avatar-target'))
  const oldIcons = { [iconKey]: 'book' }
  const writeback = vi.spyOn(api.config, 'save').mockImplementation(async (config, baseline) => baseline ?? config)
  const f = await fixture(false, undefined, auxiliaryUserValues(), { spaceObjectIcons: oldIcons })
  await vi.waitFor(() => expect(f.store.getState().error).toContain('Avatar preservation is unconfirmed'))
  expect(writeback).toHaveBeenCalledOnce()
  expect(f.store.getState().spaceObjectIcons).toEqual(oldIcons)
  await f.prepareRendererUpdate('quit')
  expect((await f.saved()).state.spaceObjectIcons).toEqual(oldIcons)
})

it('avatar configuration handoff releases original local custody after a confirmed receipt', async () => {
  const { api } = await import('../src/renderer/src/lib/api')
  const { spaceObjectIdentityKey } = await import('../src/renderer/src/lib/space-object-appearance')
  const iconKey = spaceObjectIdentityKey('local', _hygiene_fixturePath('work/confirmed-avatar-target'))
  const oldIcons = { [iconKey]: 'folder' }
  const writeback = vi.spyOn(api.config, 'save').mockImplementation(async submitted => submitted)
  const f = await fixture(false, undefined, auxiliaryUserValues(), { spaceObjectIcons: oldIcons })
  await vi.waitFor(() => expect(f.store.getState().config?.appearance.spaceObjectIcons).toEqual(oldIcons))
  expect(writeback).toHaveBeenCalledOnce()
  expect(f.store.getState().spaceObjectIcons).toEqual(oldIcons)
  await f.prepareRendererUpdate('quit')
  expect((await f.saved()).state).not.toHaveProperty('spaceObjectIcons')
})

it('quit cannot silently discard current auxiliary input while the original root hydration remains unknown', async () => {
  const f = await coldLauncher(); await f.seed({})
  f.launcher.useLauncherState.getState().setDraft('early-launcher', 'prompt', 'New early unsaved input')
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  await expect(prepareRendererUpdate('quit')).rejects.toThrow('Current Desktop input is not yet saved')
  expect(f.launcher.useLauncherState.getState().drafts['early-launcher']?.prompt).toBe('New early unsaved input')
})

it('actual global patrol waits for native ACK and preserves the original operation before dispatch', async () => {
  const f = await fixture(), hold = f.holdWrites()
  const effect = vi.fn(async input => ({ operation: input.operation, issues: [] }))
  f.store.setState({ executeControl: effect as any })
  const pending = f.patrol.requestGlobalGoalPatrol(); await Promise.race([hold.entered, pending])
  expect(effect).not.toHaveBeenCalled()
  expect(f.patrol.globalGoalPatrolSnapshot()?.operationId).toBe('original-patrol-operation')
  hold.release(); await pending
  expect(effect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId: 'original-patrol-operation' }))
  expect((await f.saved()).desktopFragments.globalGoalPatrolOperation).toBe('original-patrol-operation')
})

it('actual global patrol does not dispatch or invent a replacement when the original native read is unknown', async () => {
  const { api } = await import('../src/renderer/src/lib/api'), { useAppStore } = await import('../src/renderer/src/store')
  vi.spyOn(api.ui, 'readWorkbenchState').mockRejectedValue(new Error('Native read unconfirmed'))
  const effect = vi.fn(); useAppStore.setState({ executeControl: effect })
  const patrol = await import('../src/renderer/src/lib/global-goal-patrol-state')
  await patrol.requestGlobalGoalPatrol()
  expect(effect).not.toHaveBeenCalled(); expect(patrol.globalGoalPatrolSnapshot()?.operationId).toBeUndefined()
  expect(patrol.globalGoalPatrolSnapshot()?.issue).toContain('Native read unconfirmed')
})

it('actual avatar keep awaits native ACK, preserves exact target/body and refuses a neighbor request', async () => {
  const f = await fixture(), hold = f.holdWrites()
  vi.stubGlobal('navigator', { locks: { request: async (_key: string, work: () => unknown) => await work() } })
  let admitted = false
  const pending = f.avatar.keepMoteAvatarSaveDraft(f.values.avatar).then(() => { admitted = true })
  await Promise.race([hold.entered, pending]); expect(admitted).toBe(false)
  hold.release(); await pending; expect(admitted).toBe(true)
  await expect(f.avatar.keepMoteAvatarSaveDraft({ ...f.values.avatar, operationId: 'other-operation' })).rejects.toThrow('Another original')
  expect(await f.avatar.readMoteAvatarSaveDraft(f.values.avatar.target)).toEqual(f.values.avatar)
  await f.avatar.retireMoteAvatarSaveDraft(f.values.avatar)
  expect((await f.saved()).desktopFragments.moteAvatarSaveDrafts).toEqual({})
})

it('actual Note creation issues no file effect before native Launcher ACK and retains its original identity on refusal', async () => {
  const f = await fixture(), hold = f.holdWrites(true)
  const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs'), { createWorkspaceLayout } = await import('@agentmux/layout')
  const tab = createWorkbenchTab('note-launcher', { kind: 'launcher', regionId: 'note-region', workspaceId: 'original-workspace' })
  f.store.setState({ tabs: { [tab.id]: tab }, layouts: { 'original-workspace': createWorkspaceLayout('note-group', [tab.id]) } })
  const effect = vi.spyOn(f.api.files, 'write')
  const pending = f.store.getState().createNote('note-group', { tabId: tab.id, regionId: 'note-region' }, 'Original Note input').catch(error => error)
  await hold.entered; expect(effect).not.toHaveBeenCalled()
  hold.release(); expect(await pending).toMatchObject({ status: 'error', issue: expect.stringContaining('Native disk ACK unavailable') }); expect(effect).not.toHaveBeenCalled()
  const retained = Object.values(f.launcher.useLauncherState.getState().drafts).find(draft => draft.noteCreation)?.noteCreation
  expect(retained?.draft).toBe('Original Note input'); expect(retained?.intentId).toBeTruthy()
  const launcherId = Object.entries(f.launcher.useLauncherState.getState().drafts).find(([, draft]) => draft.noteCreation)?.[0]!
  f.writes.mockImplementation(raw => f.user.write(raw))
  effect.mockResolvedValue({ status: 'written', revision: 'original-note-revision' })
  f.store.setState({ openFile: vi.fn(async () => true) })
  const retried = await f.store.getState().retryCreatedNote(launcherId)
  expect(retried?.intentId).toBe(retained?.intentId); expect(retried?.noteId).toBe(retained?.noteId)
  expect(effect).toHaveBeenCalledTimes(1)
})

it('actual schedule controller waits for native Launcher ACK before its original API request', async () => {
  const f = await fixture(), hold = f.holdWrites()
  const { useScheduleOperation } = await import('../src/renderer/src/lib/schedule-controller')
  const effect = vi.spyOn(f.api.schedule, 'pause').mockRejectedValue(new Error('Controlled original owner reply'))
  const request: any = { action: 'pause', params: { operationId: 'original-schedule-operation', scheduleId: 'original-schedule', expectedRevision: 1 } }
  function Probe() { const operation = useScheduleOperation('original-schedule-draft', () => {}); return h('button', { onClick: () => void operation.perform(request) }, 'Original schedule action') }
  const container = await render(h(Probe)); await act(async () => container.querySelector('button')!.click())
  await hold.entered; expect(effect).not.toHaveBeenCalled()
  await act(async () => { hold.release() })
  await vi.waitFor(() => expect(effect).toHaveBeenCalledExactlyOnceWith(request.params))
})

it('actual progress control waits for native Launcher ACK before updating the retained request', async () => {
  const f = await fixture(), hold = f.holdWrites()
  const { ContinuousProgressControl } = await import('../src/renderer/src/components/ContinuousProgressControl')
  const loop: any = { hostId: 'local', agentSessionId: f.session.id, providerId: 'codex', workspacePath: f.root,
    loopId: 'original-loop', intervalMs: 60000, prompt: 'Original continuation', status: 'active', nextCheckAt: 60000, lastTickAt: null, lastDecision: null }
  vi.spyOn(f.api.continuousProgress, 'list').mockResolvedValue({ loops: [loop] })
  vi.spyOn(f.api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const effect = vi.spyOn(f.api.continuousProgress, 'update').mockRejectedValue(new Error('Controlled original update reply'))
  const target = { hostId: 'local', agentSessionId: f.session.id, providerId: 'codex', workspacePath: f.root }
  const key = 'progress-update:' + JSON.stringify(Object.values(target)), request = { target, loopId: loop.loopId, expectedLoop: loop,
    intervalMs: 120000, prompt: 'Original requested continuation', operationId: 'original-progress-operation' }
  f.launcher.useLauncherState.getState().setProgressUpdate(key, request)
  const container = await render(h(ContinuousProgressControl, { session: f.session }))
  await vi.waitFor(() => expect(container.querySelector('form[aria-label="Continuous progress setup"]')).not.toBeNull())
  await act(async () => container.querySelector('form[aria-label="Continuous progress setup"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await hold.entered; expect(effect).not.toHaveBeenCalled()
  await act(async () => { hold.release() })
  await vi.waitFor(() => expect(effect).toHaveBeenCalledExactlyOnceWith(request))
})

it('delayed Launcher read cannot replace or dispatch an original Note request from an early new action', async () => {
  const f = await coldLauncher()
  const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs'), { createWorkspaceLayout } = await import('@agentmux/layout')
  const { warmLauncherId } = await import('../src/renderer/src/lib/warm-terminal-preview')
  const tab = createWorkbenchTab('cold-note-tab', { kind: 'launcher', regionId: 'cold-note-region', workspaceId: 'original-workspace' })
  f.store.setState({ tabs: { [tab.id]: tab }, layouts: { 'original-workspace': createWorkspaceLayout('cold-note-group', [tab.id]) } })
  const id = warmLauncherId({ tabGroupId: 'cold-note-group', regionId: 'cold-note-region' })
  const original: any = { intentId: 'original-note-intent', createdAt: 1, noteId: 'original-note-id', blockIds: ['original-block'],
    draft: 'Original retained Note', path: 'original.recall.md', status: 'unknown', revealed: false,
    target: { workspaceId: 'original-workspace', hostId: 'local', workspacePath: f.root, directoryPath: f.root,
      relativeDirectory: '', zoneId: null, sourceSpaceId: null, displayWorkspaceId: 'original-workspace', groupId: 'cold-note-group' } }
  await f.seed({ [id]: { browser: '', note: 'Newer visible input', noteCreation: original } })
  const effect = vi.spyOn(f.api.files, 'write')
  const action = f.store.getState().createNote('cold-note-group', { tabId: tab.id, regionId: 'cold-note-region' }, 'New early input')
  await f.entered; expect(effect).not.toHaveBeenCalled()
  f.release(); expect(await action).toEqual(original)
  expect(effect).not.toHaveBeenCalled()
  expect(f.launcher.useLauncherState.getState().drafts[id]?.noteCreation).toEqual(original)
})

it.each(['interval', 'clear', 'save', 'calendar', 'equal'])('merges only authored schedule fields after a delayed Launcher read during %s', async gesture => {
  const instance = await coldLauncher()
  const key = 'schedule-create:' + JSON.stringify(instance.target)
  const original = { open: true, timing: 'everyMs', kind: 'daily', prompt: 'Unsubmitted body', displayTitle: 'Original title',
    delay: '30', delayUnit: 'minutes', target: instance.target, timezone: 'UTC', checkIn: false }
  const form = gesture === 'calendar' ? { ...original, kind: 'once', date: new Date(0).toISOString().slice(0, 10) } : original
  const operationId = 'unconfirmed-arrangement'
  const pending = gesture === 'equal' ? { action: 'create', params: { target: instance.target, operationId,
    prompt: original.prompt, everyMs: Number(original.delay) * 60_000 } } : undefined
  await instance.seed({ [key]: { browser: '', note: '', schedule: { form, ...(pending && { pending, formOperationId: operationId }) } } })
  const create = vi.spyOn(instance.api.schedule, 'create').mockRejectedValue(new Error('Unexpected submission'))
  const { ScheduleCreateForm } = await import('../src/renderer/src/components/ScheduleCreateForm')
  const reading = instance.launcher.initializeLauncherState()
  await instance.entered
  const container = await render(h(ScheduleCreateForm, { draftKey: key, target: instance.target, embedded: true,
    ...(gesture === 'calendar' && { defaultTiming: 'afterMs' as const, defaultKind: 'once' as const }),
    initialMessage: 'Unreviewed copy', reviewDestination: 'Original Agent', onReceipt: vi.fn() }))
  const field = container.querySelector<HTMLInputElement>(gesture === 'clear'
    ? '[aria-label="Arrangement title"]' : '[aria-label="Repeat interval in minutes"]')!
  const edit = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  if (gesture === 'calendar') await act(async () => container.querySelector<HTMLInputElement>('input[value="calendar"]')!.click())
  else await edit(gesture === 'clear' ? 'Temporary title' : gesture === 'equal' ? original.delay : '57')
  if (gesture === 'clear') await edit('')
  if (gesture === 'save') {
    const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    await act(async () => submit.click())
    await act(async () => submit.click())
  }
  await act(async () => { instance.release(); await reading })
  await instance.launcher.checkpointLauncherState()
  const expected = { ...form, ...(gesture === 'clear' ? { displayTitle: '' } : gesture === 'calendar' ? { timing: 'calendar' }
    : gesture === 'equal' ? {} : { delay: '57' }) }
  for (const schedule of [instance.launcher.useLauncherState.getState().drafts[key]?.schedule,
    JSON.parse((await instance.saved()).desktopFragments.launcher).state.drafts[key].schedule]) {
    expect(schedule.form).toEqual(expected)
    expect(schedule.pending).toEqual(pending)
    expect(schedule.formOperationId).toBeUndefined()
  }
  expect(create).not.toHaveBeenCalled()
})

it('delayed Launcher read cannot overwrite or dispatch the original schedule from an early competing action', async () => {
  const f = await coldLauncher(), key = 'cold-schedule'
  const original: any = { action: 'pause', params: { operationId: 'original-schedule-intent', scheduleId: 'original-schedule', expectedRevision: 1 } }
  await f.seed({ [key]: { browser: '', note: '', schedule: { pending: original } } })
  const { useScheduleOperation } = await import('../src/renderer/src/lib/schedule-controller')
  const effect = vi.spyOn(f.api.schedule, 'pause'), competing = { ...original, params: { ...original.params, operationId: 'competing-new-operation' } }
  let action: Promise<unknown> | undefined
  function Probe() { const operation = useScheduleOperation(key, () => {}); return h('button', { onClick: () => { action = operation.perform(competing) } }, 'New schedule action') }
  const container = await render(h(Probe)); await act(async () => container.querySelector('button')!.click())
  await f.entered; expect(effect).not.toHaveBeenCalled()
  await act(async () => { f.release(); await action })
  expect(effect).not.toHaveBeenCalled()
  expect(f.launcher.useLauncherState.getState().drafts[key]?.schedule?.pending).toEqual(original)
  expect(JSON.parse((await f.saved()).desktopFragments.launcher).state.drafts[key].schedule.pending).toEqual(original)
})

it.each(['minutes', 'clear prompt', 'source', 'early save'] as const)('merges only the early progress edit into the original Launcher document for %s', async field => {
  const instance = await coldLauncher()
  const key = 'progress-update:' + JSON.stringify(Object.values(instance.target))
  const expectedLoop = { ...instance.target, loopId: 'original-loop', intervalMs: 60_000, prompt: 'Saved settings',
    status: 'active', nextCheckAt: 60_000, revision: 2 }
  const source = { enabled: false, id: 'f-original', root: instance.root, readerPath: join(instance.root, 'reader') }
  const original = { expectedLoop, interval: '33', prompt: field === 'source' ? '' : 'Unsubmitted input', source }
  await instance.seed({ [key]: { browser: '', note: '', progressDraft: original } })
  vi.spyOn(instance.api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  vi.spyOn(instance.api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const create = vi.spyOn(instance.api.continuousProgress, 'create').mockRejectedValue(new Error('Missing receipt'))
  const epoch = vi.spyOn(instance.api.sessions, 'readInputEpoch').mockResolvedValue(null)
  const { ContinuousProgressControl } = await import('../src/renderer/src/components/ContinuousProgressControl')
  const reading = instance.launcher.initializeLauncherState()
  await instance.entered
  const container = await render(h(ContinuousProgressControl, { session: instance.session }))
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'New automation')!.click())
  await act(async () => container.querySelector<HTMLInputElement>('[aria-label="Automation type"] input[value="progress"]')!.click())
  const form = container.querySelector<HTMLFormElement>('form[aria-label="Continuous progress setup"]')!
  expect(form.closest('[hidden]')).toBeNull()
  const edit = (selector: string, value: string) => act(async () => {
    const input = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!
    const prototype = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const submit = () => act(async () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  if (field === 'early save') {
    await edit('textarea', 'Early edit')
    await submit()
  } else if (field === 'minutes') await edit('input[type="number"]', '57')
  else if (field === 'clear prompt') {
    await edit('textarea', 'Temporary')
    await edit('textarea', '')
  } else {
    await act(async () => form.querySelector('summary')!.click())
    await act(async () => form.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    await edit('[aria-label="Feature ID"]', 'f-new')
  }
  await act(async () => { instance.release(); await reading })
  const expected = { ...original, ...(field === 'early save' ? { prompt: 'Early edit' }
    : field === 'minutes' ? { interval: '57' } : field === 'clear prompt' ? { prompt: '' }
    : { source: { ...source, enabled: true, id: 'f-new' } }) }
  expect(form.querySelector('textarea')!.value).toBe(expected.prompt)
  expect(form.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe(expected.interval)
  expect(instance.launcher.useLauncherState.getState().drafts[key]?.progressDraft).toEqual(expected)
  await instance.launcher.checkpointLauncherState()
  expect(JSON.parse((await instance.saved()).desktopFragments.launcher).state.drafts[key].progressDraft).toEqual(expected)
  expect(epoch).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  if (field === 'early save') {
    expect(form.textContent).toContain('Review the restored settings')
    await submit()
    await vi.waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      target: instance.target, prompt: expected.prompt, intervalMs: Number(expected.interval) * 60_000
    })))
  }
})

it('delayed Launcher read restores progress identity before deciding an early save and requires explicit original retry', async () => {
  const f = await coldLauncher(), key = 'progress-update:' + JSON.stringify(Object.values(f.target))
  const loop: any = { ...f.target, loopId: 'original-loop', intervalMs: 60000, prompt: 'Original loop', status: 'active', nextCheckAt: 60000, lastTickAt: null, lastDecision: null }
  const original = { target: f.target, loopId: loop.loopId, expectedLoop: loop, intervalMs: 120000,
    prompt: 'Original unconfirmed update', operationId: 'original-progress-intent' }
  await f.seed({ [key]: { browser: '', note: '', progressUpdate: original } })
  vi.spyOn(f.api.continuousProgress, 'list').mockResolvedValue({ loops: [loop] })
  vi.spyOn(f.api.schedule, 'list').mockResolvedValue({ schedules: [], executionScope: 'connected-host' })
  const effect = vi.spyOn(f.api.continuousProgress, 'update').mockRejectedValue(new Error('Controlled original reply'))
  const { ContinuousProgressControl } = await import('../src/renderer/src/components/ContinuousProgressControl')
  const container = await render(h(ContinuousProgressControl, { session: f.session }))
  const submit = () => container.querySelector('form[aria-label="Continuous progress setup"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await act(async () => { submit() }); await f.entered; expect(effect).not.toHaveBeenCalled()
  await act(async () => { f.release() })
  await vi.waitFor(() => expect(container.textContent).toContain('An original save request was restored'))
  expect(effect).not.toHaveBeenCalled()
  expect(f.launcher.useLauncherState.getState().drafts[key]?.progressUpdate).toEqual(original)
  await act(async () => { submit() })
  await vi.waitFor(() => expect(effect).toHaveBeenCalledExactlyOnceWith(original))
})

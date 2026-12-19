// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import { AgentMuxError, type AgentMuxMemoryAgentSessionStore } from '@agentmux/core'
import * as memberSdk from '@agentmux/core/space-member-client'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { SpaceMemberWorkface } from '../src/renderer/src/components/MountedSpaceAgent'
import { DesktopClientUiProvider } from '../src/renderer/src/components/DesktopClientUiProvider'
import * as readingPublication from '../src/renderer/src/lib/reading-diagnostic-publication'
import { createSpaceSessionsFixture } from '../../../packages/core/test/helpers/space-session-fixture'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { spaceMountTransport } from './helpers/space-mount-fixture'
import { SPACE_MOUNT_MEMBER_EVENT, spaceMountKey, type SpaceMountMemberEvent } from '../src/shared/space-mount'
import { originalSourceInputOwnerKey, originalSourceWorkspaceId } from '../src/renderer/src/lib/original-space-navigation'
import { expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { readSpaceSnapshot } from '../../../packages/core/src/space-authority-stream'
import type { Editor } from '@tiptap/core'
import { promptCarrierTerminal, promptCarrierWaiting } from './helpers/prompt-carrier-receipt'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
// Only glyph/DOM measurement and Native leaves are controlled. Production TerminalView,
// shared synchronizer, Source owner, actual Unix RPC, trusted Main/Preload and rich composer run.
const paint = vi.hoisted(() => ({ terminals: [] as BrowserTerminal[], grid: { cols: 117, rows: 31 }, observe: [] as Array<() => void>, refresh: null as null | (() => Promise<void>) }))
vi.mock('../src/renderer/src/components/TerminalView', async () => {
  const actual = await vi.importActual<typeof import('../src/renderer/src/components/TerminalView')>('../src/renderer/src/components/TerminalView')
  return { ...actual, TerminalView: (props: import('react').ComponentProps<typeof actual.TerminalView>) =>
    <actual.TerminalView {...props} onObservationRefresh={refresh => { paint.refresh = refresh; props.onObservationRefresh?.(refresh) }} /> }
})
vi.mock('@xterm/xterm', async () => {
  const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  return { Terminal: class extends Terminal {
    element: HTMLElement | undefined = undefined
    constructor(options: ConstructorParameters<typeof Terminal>[0]) { super(options); paint.terminals.push(this) }
    open(root: HTMLElement) { this.element = document.createElement('div'); root.append(this.element) }
    focus() {} refresh() {} onRender = () => ({ dispose() {} })
    onSelectionChange = () => ({ dispose() {} }); getSelection() { return '' }; hasSelection() { return false }
    registerLinkProvider() { return { dispose() {} } }; attachCustomKeyEventHandler() {}
  } }
})
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {
  terminal?: BrowserTerminal; activate(terminal: BrowserTerminal) { this.terminal = terminal }; dispose() {}
  fit() { this.terminal?.resize(paint.grid.cols, paint.grid.rows) }; proposeDimensions() { return paint.grid }
} }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { activate() {} dispose() {} onDidChangeResults() { return { dispose() {} } } } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { activate() {} dispose() {} onContextLoss() { return { dispose() {} } } } }))
vi.mock('../src/renderer/src/components/TerminalContextMenu', () => ({ TerminalContextMenu: ({ children }: { children: ReactNode }) => children }))
vi.mock('react-resizable-panels', async () => {
  const { createRequire } = await import('node:module')
  return createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js')
})
const before = useAppStore.getState()
let root: Root, container: HTMLDivElement
const cleanup: Array<() => unknown | Promise<unknown>> = []
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  paint.terminals.length = 0; paint.observe.length = 0; paint.refresh = null; paint.grid = { cols: 117, rows: 31 }
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { paint.observe.push(cb) }; observe() {}; unobserve() {}; disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = paint.grid.cols * 8, height = paint.grid.rows * 16
    return { x: 0, y: 0, top: 0, left: 0, width, height, right: width, bottom: height, toJSON() {} }
  })
  useAppStore.setState({ config: structuredClone(DEFAULT_CONFIG), sessions: [], mountedSpaceInputs: { schemaVersion: 1, entries: [] } as never })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  for (const close of cleanup.splice(0).reverse()) await close()
  useAppStore.setState(before, true); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})
async function fixture(suffix = 'a', carrierId = 'source-carrier-' + suffix) {
  const f = await createSpaceSessionsFixture(cleanup), sid = 'original-member-' + suffix
  const original = await f.d.put(sid), admitted = await f.admit('D-in-B', f.d.owner.runtimeId, sid, 'original-creation-' + suffix)
  await f.b.spatial.settleAgentOpen('original-creation-' + suffix, original, { workspaceId: 'original-b-project', phase: 'attached', agentPresentation: { sessionId: sid, agentSessionId: sid, hostId: 'D-in-B', runtimeId: f.d.owner.runtimeId } })
  // The fixture controls Native connectivity; durable Session facts still come
  // from the actual original registry when its attachment reader opens.
  vi.spyOn(f.d.core.metadata, 'resolveRaw').mockImplementation(async id => {
    const session = await f.d.core.readAgentSession(id); if (!session) throw Error('Original fixture Session is absent'); return session
  })
  const subject = await f.d.core.runtimeSubject({ kind: 'agent-session', agentSessionId: sid }); if (subject.kind !== 'agent') throw Error('Expected original member')
  const data = 'Original private terminal ' + suffix + '\r\n', dataBytes = new TextEncoder().encode(data)
  const attach = vi.spyOn(f.d.core, 'refreshRunAttachment').mockResolvedValue({ run: subject.run, gap: null, resizeRevision: 0,
    terminal: { type: 'unknown', reason: 'origin_unknown' }, replay: [{ type: 'data', runId: original.run.runId, startByte: 0, endByte: dataBytes.length, data, dataBytes }] })
  const release = vi.spyOn(f.d.core, 'releaseRunAttachment').mockResolvedValue()
  const resize = vi.spyOn(f.d.core, 'resizeAgent').mockImplementation(async (_sid, _run, cols, rows) => ({ ...subject.run, cols, rows }))
  const writes = vi.spyOn(f.d.core, 'writeAgent').mockRejectedValue(Error('This observation must not send input'))
  const prompt = vi.spyOn(f.d.core, 'submitAgentPrompt').mockRejectedValue(Error('This observation must not send a prompt'))
  const main = spaceMountTransport(cleanup, [{ id: carrierId, carrier: { forwardRpc: f.b.rpc.call.bind(f.b.rpc), subscribeRpc: f.b.rpc.subscribe.bind(f.b.rpc) } }], structuredClone(DEFAULT_CONFIG))
  const observeMember = vi.fn<(event: SpaceMountMemberEvent) => void>()
  vi.spyOn(api.spaceMounts, 'member').mockImplementation((input, receive, signal) => main.api.member(input, event => {
    observeMember(event)
    receive(event)
  }, signal))
  const target = { hostId: carrierId, target: { reference: f.reference, regionId: admitted.address.regionId, runtimeId: f.d.owner.runtimeId, agentSessionId: sid, expectedRun: original.run } }
  const key = spaceMountKey(f.reference), tabId = admitted.address.tabId!; const zoneId = admitted.address.zoneId!
  useAppStore.getState().mountSpace({ hostId: target.hostId, reference: f.reference, zoneId, workspaceId: 'original-b-project' })
  useAppStore.getState().setAgentComposerDraft(originalSourceInputOwnerKey(target.target.runtimeId, sid), 'Private draft remains unsent ' + suffix)
  const view = (visible = true, interactiveResize = false) => <DesktopClientUiProvider><SpaceMemberWorkface target={target} visible={visible} active={visible} interactiveResize={interactiveResize} sourceTabId={tabId} /></DesktopClientUiProvider>
  return { ...f, sid, original, subject, attach, release, resize, writes, prompt, main, target, key, tabId, view, observeMember }
}
async function click(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') ?? b.textContent) === label)
  expect(button, label).toBeDefined(); await act(async () => button!.click())
}

it.each(['activity', 'terminal'] as const)('member review keeps the queued member delivery when its %s tab hides before or during the condition read', async mode => {
  cleanup.push(await useAppStore.getState().initialize())
  const suffix = 'hidden-queue-' + mode
  const instance = await fixture(suffix)
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(instance.main.api.call)
  const { target, sid, original, d, tabId, attach, observeMember } = instance
  const member = { ...target, target: { ...target.target, expectedAdmission: { kind: 'creation' as const, operationId: 'original-creation-' + suffix } } }
  const owner = originalSourceInputOwnerKey(member.target.runtimeId, sid)
  useAppStore.getState().setViewMode(owner, mode, { focus: false })
  const core = d.core as unknown as { registry: import('../../../packages/core/src/agent-session-registry').AgentMuxAgentSessionRegistry; publisher: { publish(event: unknown): void } }
  const status = async (state: 'working' | 'done', observedAt: number) => {
    await core.registry.put({ ...original, updatedAt: observedAt, semanticStatus: { state, source: 'native-hook', observedAt } }, original.run)
    await act(async () => core.publisher.publish({ type: 'agent-status', agentSessionId: sid, state, evidence: { source: 'native-hook', run: original.run, observedAt } }))
  }
  const render = (visible: boolean) => act(async () => root.render(<DesktopClientUiProvider>
    <SpaceMemberWorkface target={member} visible={visible} active={visible} sourceTabId={tabId} />
  </DesktopClientUiProvider>))
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
  const observedAt = Date.now()
  await status('working', observedAt)
  await render(true)
  await vi.waitFor(() => expect(observeMember).toHaveBeenCalledWith(expect.objectContaining({
    type: 'session', session: expect.objectContaining({ status: expect.objectContaining({ state: 'working' }) }) })))
  if (mode === 'terminal') await vi.waitFor(() => expect(instance.resize).toHaveBeenCalled())
  await act(async () => { container.querySelector('.agent-input-stack [role="textbox"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  const queued = useAppStore.getState().agentSteerQueues[owner]![0]!
  expect(queued.promptCondition).toBeNull()
  expect(submit).not.toHaveBeenCalled()
  const signals = () => vi.mocked(api.spaceMounts.member).mock.calls.map(call => call[2]).filter(signal => signal && !signal.aborted)
  if (mode === 'terminal') {
    const subject = vi.mocked(d.core.runtimeSubject), read = subject.getMockImplementation()!
    const pending = Promise.withResolvers<void>()
    let checking = false
    subject.mockImplementation(async target => {
      const snapshot = await read(target)
      if (useAppStore.getState().agentSteerInFlight[owner] === queued.operationId) {
        checking = true
        await pending.promise
      }
      return snapshot
    })
    try {
      await status('done', observedAt + 1)
      await vi.waitFor(() => expect(checking).toBe(true))
      await render(false)
      await vi.waitFor(() => expect(instance.release).toHaveBeenCalled())
      expect(signals()).toHaveLength(1)
      expect(submit).not.toHaveBeenCalled()
    } finally { pending.resolve() }
  } else {
    await render(false)
    expect(signals()).toHaveLength(1)
    await status('done', observedAt + 1)
    expect(attach).not.toHaveBeenCalled()
  }
  await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerInFlight[owner]).toBeUndefined())
  expect(submit.mock.calls[0]?.slice(0, 3)).toEqual([{ kind: 'space-member-target', target: member }, queued.text, queued.operationId])
  expect(calls.mock.calls.filter(([method]) => method === 'readMember')).toEqual([['readMember', member]])
  await vi.waitFor(() => expect(signals()).toHaveLength(0))
  expect(instance.main.renderer.listenerCount(SPACE_MOUNT_MEMBER_EVENT)).toBe(0)
  expect(useAppStore.getState().agentSteerQueues[owner] ?? []).toHaveLength(0)
})

it.each(['picker', 'completion', 'changed'] as const)('keeps mounted project references off both the local namesake and the executor in %s', async mode => {
  const instance = await fixture('project-' + mode)
  const { b, reference, target, sid, tabId, prompt, writes } = instance
  const snapshot = await readSpaceSnapshot(b.rpc, reference)
  const tab = snapshot.scope.tabs.find(item => item.tabId === tabId)!
  const zone = snapshot.scope.zones.find(item => item.zoneId === tab.zoneId)!
  const mount = { hostId: target.hostId, reference, zoneId: zone.zoneId, workspaceId: tab.workspaceId! }
  const owner = originalSourceInputOwnerKey(target.target.runtimeId, sid)
  useAppStore.getState().observeSpaceMount(mount, { snapshot, reading: false })
  useAppStore.getState().setViewMode(owner, 'activity', { focus: false })
  useAppStore.setState({ config: { ...DEFAULT_CONFIG, messageToolInitialLayout: 'two-line', workspaces: [
    { id: mount.workspaceId, name: 'Observer namesake', path: zone.directoryPath!, hostId: 'local', kind: 'folder' }
  ] }, lastActiveFileByWorkspace: { [mount.workspaceId]: 'observer.ts', [originalSourceWorkspaceId(mount)]: 'member.ts' } })
  const resource = { zoneId: zone.zoneId, zonePath: zone.directoryPath!, workspaceId: mount.workspaceId,
    workspacePath: zone.directoryPath!, hostId: zone.hostId!, path: '.' }
  const resolve = vi.spyOn(api.sourceFiles, 'resolve').mockResolvedValue({ status: 'located', locator: { mount, resource } })
  const list = vi.spyOn(api.sourceFiles, 'call').mockImplementation(async (_target, _method, request) => ({
    carrierCurrent: true, result: {
      resource: mode === 'changed' ? { ...resource, zoneId: 'other-zone' } : resource,
      result: 'mode' in request && request.mode === 'directory'
        ? { status: 'directory-listed', entries: [{ name: 'guide.md', path: 'guide.md', isDirectory: false, isSymlink: false }], complete: true, partialReason: null }
        : { status: 'listed', files: ['docs/guide.md'], complete: true, partialReason: null, omitted: 'none' }
    }
  }) as never)
  const choose = vi.spyOn(api.ui, 'chooseFiles').mockResolvedValue([])
  const localDirectory = vi.spyOn(api.files, 'readDirectory')
  const localNames = vi.spyOn(api.files, 'list')
  const pinned = { ...target, target: { ...target.target, expectedAdmission: {
    kind: 'creation' as const, operationId: 'original-creation-project-' + mode } } }
  await act(async () => root.render(<DesktopClientUiProvider><SpaceMemberWorkface target={pinned} sourceTabId={tabId}
    privateInput={mount} visible active /></DesktopClientUiProvider>))
  expect(resolve).not.toHaveBeenCalled()
  expect(container.querySelector('[aria-label="Reference observer.ts"]')).toBeNull()
  expect(container.querySelector('[aria-label="Reference member.ts"]')).not.toBeNull()
  if (mode === 'completion') {
    const editor = container.querySelector<HTMLElement & { editor: Editor }>('[role="textbox"]')!.editor
    await act(async () => { editor.commands.setContent('Read &guide'); editor.commands.setTextSelection(12) })
    await vi.waitFor(() => expect(document.querySelector('.composer__suggestions')?.textContent).toContain('docs/guide.md'))
    expect(list).toHaveBeenCalledTimes(2)
  } else {
    await click('Reference files for the Agent to read')
    const choice = () => document.querySelector<HTMLButtonElement>('[data-reference-path="guide.md"]')
    if (mode === 'changed') {
      await vi.waitFor(() => expect(document.body.textContent).toContain('directory is unconfirmed'))
      expect(choice()).toBeNull()
    } else {
      await vi.waitFor(() => expect(choice()).not.toBeNull())
      await act(async () => choice()!.click())
      expect(expandSemanticReferences(useAppStore.getState().agentComposerDrafts[owner]!)).toContain('@guide.md')
    }
    expect(list).toHaveBeenCalledOnce()
  }
  const carrier = { hostId: mount.hostId, reference }
  expect(resolve).toHaveBeenCalledWith(carrier, { kind: 'mount', mount }, expect.anything())
  expect(list).toHaveBeenCalledWith(carrier, 'file.list', expect.objectContaining({ zoneId: mount.zoneId,
    spaceId: reference.spaceId, expectedResource: { hostId: zone.hostId, workspaceId: mount.workspaceId, workspacePath: zone.directoryPath } }), expect.anything())
  expect(choose).not.toHaveBeenCalled()
  expect(localDirectory).not.toHaveBeenCalled()
  expect(localNames).not.toHaveBeenCalled()
  expect(prompt).not.toHaveBeenCalled()
  expect(writes).not.toHaveBeenCalled()
  if (mode !== 'picker') return
  const open = vi.spyOn(useAppStore.getState(), 'openFile')
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(instance.main.api.call)
  list.mockResolvedValue({ carrierCurrent: true, result: { resource: { ...resource, path: 'guide.md' },
    result: { status: 'observed', observation: { entry: { kind: 'file' } } } } } as never)
  const openReference = async () => {
    const button = container.querySelector<HTMLButtonElement>('button.composer-file__name')!
    if (button.getAttribute('aria-expanded') !== 'true') await act(async () => button.click())
    await click('Open file')
  }
  await openReference()
  const selectedFile = () => {
    const state = useAppStore.getState(), selected = state.workbenchSpaceSelection
    return selected?.tabId && selected.regionId ? state.tabs[selected.tabId]?.regions[selected.regionId] : undefined
  }
  await vi.waitFor(() => expect(selectedFile(), container.querySelector('.composer-feedback')?.textContent ?? '').toMatchObject({
    kind: 'file', path: 'guide.md', source: { reference, zoneId: mount.zoneId }
  }), { timeout: 5000 })
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    workspaceId: originalSourceWorkspaceId(mount), spaceId: reference.spaceId, zoneId: zone.zoneId
  })
  const selected = selectedFile()
  const navigate = vi.spyOn(useAppStore.getState(), 'openOriginalSpaceLocation')
  await openReference()
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce())
  expect(selectedFile()?.regionId).toBe(selected?.regionId)
  list.mockResolvedValueOnce({ carrierCurrent: true, result: { resource: { ...resource, workspaceId: 'other-project', path: 'guide.md' },
    result: { status: 'observed', observation: { entry: { kind: 'file' } } } } } as never)
  const beforeMismatch = calls.mock.calls.length
  await openReference()
  await vi.waitFor(() => expect(list.mock.calls.filter(([, method]) => method === 'file.stat')).toHaveLength(3))
  expect(calls).toHaveBeenCalledTimes(beforeMismatch)
  expect(navigate).toHaveBeenCalledOnce()
  expect(calls.mock.calls.filter(([method]) => method === 'apply')).toHaveLength(1)
  expect((await readSpaceSnapshot(b.rpc, reference)).scope.regions.filter(item => item.kind === 'file')).toHaveLength(1)
  expect(open).not.toHaveBeenCalled()
  expect(expandSemanticReferences(useAppStore.getState().agentComposerDrafts[owner]!)).toContain('@guide.md')
})

it('keeps a mounted Agent on its original controls and defaults to Activity only from the exact structured Run', async () => {
  const f = await fixture('structured-view')
  const sessions = useAppStore.getState().sessions
  const mode = () => container.querySelector('[data-agent-surface-mode]')?.getAttribute('data-agent-surface-mode')
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(f.resize).toHaveBeenCalled())
  expect(mode()).toBe('terminal')
  const listener = vi.mocked(api.spaceMounts.member).mock.calls[0]![1]
  const surface = await vi.mocked(api.spaceMounts.member).mock.results[0]!.value
  const session = await surface.call('read', {})
  if (session.kind !== 'agent') throw Error('The mounted workface must read the original Agent')
  const structured = { ...session, structuredPromptInput: true as const }
  const attaches = f.attach.mock.calls.length
  await act(async () => listener({ type: 'session', session: {
    ...structured, control: { ...session.control, run: { runId: 'different-run' } }
  } }))
  expect(mode()).toBe('terminal')
  await act(async () => listener({ type: 'session', session: structured }))
  expect(mode()).toBe('activity')
  expect(container.querySelector('[aria-label="Show Terminal"]')).not.toBeNull()
  expect(container.querySelector('[aria-label="Message Agent"]')?.textContent).toContain('Private draft remains unsent structured-view')
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(f.attach).toHaveBeenCalledTimes(attaches)
  const owner = originalSourceInputOwnerKey(f.target.target.runtimeId, f.sid)
  expect(useAppStore.getState().viewModes[owner]).toBeUndefined()
  await act(async () => useAppStore.getState().setViewMode(owner, 'terminal', { focus: false }))
  expect(mode()).toBe('terminal')
  expect(container.querySelector('[aria-label="Show Activity"]')).not.toBeNull()
  expect(f.attach).toHaveBeenCalledTimes(attaches)
  expect(f.prompt).not.toHaveBeenCalled()
  expect(f.writes).not.toHaveBeenCalled()
})

it.each(['appears', 'clears', 'older read fails', 'older read rejected', 'older read sees a newer record'])(
  'keeps the latest same-Run permission when a snapshot settles late (%s)', async scenario => {
    const f = await fixture('read-order')
    const open = vi.mocked(api.spaceMounts.member).getMockImplementation()!
    let fixedRead: Promise<unknown> | undefined
    vi.mocked(api.spaceMounts.member).mockImplementation(async (target, receive, signal) => {
      const surface = await open(target, receive, signal)
      return { ...surface, call(method, value, requestSignal) {
        const reply = surface.call(method, value, requestSignal)
        if (method === 'read') fixedRead = reply
        return reply
      } }
    })
    const pending = { ...f.subject, agentSession: { ...f.subject.agentSession,
      pendingInteraction: { request: { id: 'permission', kind: 'permission' as const, agentSessionId: f.sid, title: 'Review this command?',
        options: [], permissionHook: { receiptId: 'original-callback' }, evidence: { source: 'native-hook' as const, observedAt: 1 } } } } }
    const advanced = scenario === 'older read sees a newer record'
    const current = scenario === 'clears' || advanced ? f.subject : pending
    const earlier = advanced ? { ...pending, agentSession: { ...pending.agentSession, updatedAt: pending.agentSession.updatedAt + 1 } }
      : scenario === 'clears' ? pending : f.subject
    vi.mocked(f.d.core.runtimeSubject).mockResolvedValue(earlier)
    // Let the fixed read take its snapshot before connecting the independent event stream.
    let connect!: () => void, release!: () => void
    const captured = new Promise<void>(resolve => { connect = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    const original = memberSdk.connectSpaceMember
    vi.spyOn(memberSdk, 'connectSpaceMember').mockImplementation(async (...args) => {
      const client = await original(...args)
      if (!('runtimeSubject' in client)) return client
      const read = client.runtimeSubject.bind(client), start = client.connect.bind(client)
      vi.spyOn(client, 'connect').mockImplementation(async () => { await captured; return start() })
      vi.spyOn(client, 'runtimeSubject').mockImplementationOnce(async target => {
        const snapshot = await read(target)
        vi.mocked(f.d.core.runtimeSubject).mockResolvedValue(current)
        connect()
        await held
        if (scenario === 'older read fails') throw new AgentMuxError('Earlier read lost', 'CONTROL_UNAVAILABLE')
        if (scenario === 'older read rejected') throw new AgentMuxError('Original access denied', 'CONTROL_PERMISSION_DENIED')
        return snapshot
      })
      return client
    })
    f.attach.mockRejectedValue(new AgentMuxError('This terminal requires access', 'CONTROL_PERMISSION_DENIED'))
    await act(async () => root.render(f.view()))
    await act(async () => { await vi.waitFor(() => expect(f.observeMember).toHaveBeenCalledWith(expect.objectContaining({ type: 'session' }))) })
    await vi.waitFor(() => expect(container.textContent).toContain('This terminal requires access'))
    expect(container.textContent?.includes('Review this command?')).toBe(current === pending)
    expect(fixedRead).toBeDefined()
    await act(async () => { release(); await Promise.allSettled([fixedRead]) })
    const expected = scenario !== 'clears'
    expect(Boolean(container.querySelector('[aria-label="Send after the Agent request ends"]'))).toBe(expected)
    expect(container.textContent?.includes('Review this command?')).toBe(expected)
    expect(container.textContent).not.toContain('Earlier read lost')
    expect(container.textContent?.includes('Original access denied')).toBe(scenario === 'older read rejected')
    expect(container.textContent).toContain('This terminal requires access')
    expect(container.querySelector('[aria-label="Message Agent"]')?.textContent).toContain('Private draft remains unsent read-order')
    expect(f.attach).toHaveBeenCalledOnce()
    expect(f.writes).not.toHaveBeenCalled()
    expect(f.prompt).not.toHaveBeenCalled()
  })

it('retries a disconnected first terminal lease without replacing a healthy member stream or sending input', async () => {
  const f = await fixture('lease-retry')
  vi.mocked(f.d.core.runtimeSubject).mockResolvedValue({ ...f.subject, agentSession: { ...f.subject.agentSession,
    pendingInteraction: { request: { id: 'still-open', kind: 'permission', agentSessionId: f.sid, title: 'Allow command?',
      options: [], permissionHook: { receiptId: 'original-callback' }, evidence: { source: 'native-hook', observedAt: 1 } } } } })
  f.attach.mockRejectedValueOnce(new AgentMuxError('Lost the terminal connection', 'CONTROL_UNAVAILABLE'))
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(f.resize).toHaveBeenCalledWith(f.sid, f.original.run, 117, 31), { timeout: 5000 })
  expect(f.attach).toHaveBeenCalledTimes(2)
  expect(api.spaceMounts.member).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(f.observeMember.mock.calls.some(([event]) => event.type === 'session' &&
    event.session.kind === 'agent' && event.session.pendingInteraction?.id === 'still-open')).toBe(true))
  expect(paint.terminals).toHaveLength(1)
  expect(container.textContent).not.toContain('Lost the terminal connection')
  expect(f.writes).not.toHaveBeenCalled()
  expect(f.prompt).not.toHaveBeenCalled()
})

it('keeps a rejected attachment visible across a later Session read and reconnects only on request', async () => {
  const f = await fixture('lease-denied')
  f.attach.mockRejectedValueOnce(new AgentMuxError('This terminal requires access', 'CONTROL_PERMISSION_DENIED'))
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(f.observeMember.mock.calls.some(([event]) => event.type === 'session')).toBe(true))
  await vi.waitFor(() => expect(container.textContent).toContain('This terminal requires access'))
  expect(container.textContent).not.toContain('Agent observation unconfirmed')
  expect(f.attach).toHaveBeenCalledOnce()
  await click('Reconnect terminal')
  await vi.waitFor(() => expect(f.resize).toHaveBeenCalledWith(f.sid, f.original.run, 117, 31))
  expect(f.attach).toHaveBeenCalledTimes(2)
  expect(container.textContent).not.toContain('This terminal requires access')
  expect(f.writes).not.toHaveBeenCalled()
  expect(f.prompt).not.toHaveBeenCalled()
})

async function pendingMemberInput() {
  const f = await fixture('input-receipt'), target = { ...f.target, target: { ...f.target.target,
    expectedAdmission: { kind: 'creation' as const, operationId: 'original-creation-input-receipt' } } }
  const owner = originalSourceInputOwnerKey(target.target.runtimeId, f.sid), operationId = 'original-live-input'
  const waiting = promptCarrierWaiting(f.sid, f.original.run.runId, operationId)
  const entry = { operationId, text: 'Original pending input', status: 'deferred' as const, promptCondition: null,
    runId: f.original.run.runId, originalMember: target, inputReceipt: waiting,
    directInputControl: { kind: 'agent' as const, hostId: 'local', agentSessionId: f.sid, run: f.original.run },
    directInputBinding: { expectedRun: f.original.run, admissionIntent: { kind: 'manual-actor' as const } } }
  const otherOwner = originalSourceInputOwnerKey('unrelated-runtime', f.sid)
  useAppStore.setState({ agentSteerQueues: { [owner]: [entry], [otherOwner]: [{ ...entry,
    originalMember: { ...target, target: { ...target.target, runtimeId: 'unrelated-runtime' } } }] } })
  return { f, target, entry, waiting, owner, otherOwner }
}

it('inspects the original pending message once after stream admission and closes the gap without a resend', async () => {
  const { f, target, entry, waiting, owner, otherOwner } = await pendingMemberInput()
  const terminal = promptCarrierTerminal(f.sid, f.original.run.runId, entry.operationId, entry.text)
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockImplementation((control, key) => f.main.runtime.inspectInput(control, key))
  const original = vi.spyOn(f.d.core, 'inspectAgentInput').mockResolvedValue(terminal)
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting')
  await act(async () => root.render(<DesktopClientUiProvider><SpaceMemberWorkface target={target} visible active /></DesktopClientUiProvider>))
  const current = () => useAppStore.getState().agentSteerQueues[owner]![0]!
  await vi.waitFor(() => expect(current().archived).toBe(true), { timeout: 3000 })
  expect(current().inputReceipt).toEqual(terminal)
  expect(inspect).toHaveBeenCalledWith({ kind: 'space-member-target', target }, waiting.key)
  expect(original).toHaveBeenCalledOnce()
  expect(useAppStore.getState().agentSteerQueues[otherOwner]![0]!.inputReceipt).toEqual(waiting)
  expect(submit).not.toHaveBeenCalled()
  expect(rejoin).not.toHaveBeenCalled()
  expect(f.writes).not.toHaveBeenCalled()
  expect(f.prompt).not.toHaveBeenCalled()
})

it('the original member stream updates only its canonical input queue and frozen admission', async () => {
  const { f, target, entry, owner, otherOwner, waiting } = await pendingMemberInput()
  vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(waiting)
  let observed: Parameters<typeof api.spaceMounts.member>[1] | undefined
  const open = vi.mocked(api.spaceMounts.member).getMockImplementation()!
  vi.mocked(api.spaceMounts.member).mockImplementation((request, listener, signal) => {
    observed = listener; return open(request, listener, signal)
  })
  await act(async () => root.render(<DesktopClientUiProvider><SpaceMemberWorkface target={target} visible active /></DesktopClientUiProvider>))
  await vi.waitFor(() => expect(f.resize).toHaveBeenCalled())
  const ref = { key: waiting.key, waitGeneration: 2 }
  const stopped = { ...waiting, ref, status: 'stopped' as const, observation: 'closed' as const,
    control: { ref, state: 'stopped-before-dispatch' as const, at: 2 } }
  const publisher = (f.d.core as unknown as { publisher: { publish(event: unknown): void } }).publisher
  await act(async () => publisher.publish({ type: 'agent-input', receipt: stopped }))
  await vi.waitFor(() => expect(useAppStore.getState().agentSteerQueues[owner]![0]!.inputReceipt).toEqual(stopped))
  expect(useAppStore.getState().agentSteerQueues[otherOwner]![0]!.inputReceipt).toEqual(waiting)
  const replacement = { ...target, target: { ...target.target,
    expectedAdmission: { kind: 'creation' as const, operationId: 'another-original-creation' } } }
  useAppStore.setState({ agentSteerQueues: { [owner]: [{ ...entry, originalMember: replacement }] } })
  await act(async () => publisher.publish({ type: 'agent-input', receipt: stopped }))
  await new Promise(done => setTimeout(done, 40))
  expect(useAppStore.getState().agentSteerQueues[owner]![0]!.inputReceipt).toEqual(waiting)
  await act(async () => root.render(null))
  await act(async () => observed!({ type: 'runtime', event: { type: 'core', hostId: target.hostId,
    event: { type: 'agent-input', receipt: stopped } } }))
  expect(useAppStore.getState().agentSteerQueues[owner]![0]!.inputReceipt).toEqual(waiting)
  expect(f.writes).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled()
})

it('opens the exact original terminal lazily from a saved Activity receipt', async () => {
  const f = await fixture('terminal-receipt')
  const owner = originalSourceInputOwnerKey(f.target.target.runtimeId, f.sid)
  useAppStore.getState().setViewMode(owner, 'activity', { focus: false })
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(vi.mocked(api.spaceMounts.member).mock.results.length).toBeGreaterThan(0))
  const surface = await vi.mocked(api.spaceMounts.member).mock.results[0]!.value
  const session = await surface.call('read', {})
  if (session.kind !== 'agent') throw Error('The original member must be an Agent')
  expect(session.processState).toBe('running')
  const operationId = 'original-terminal-receipt', text = 'Original input from this member'
  const receipt = promptCarrierTerminal(f.sid, f.original.run.runId, operationId, text)
  await act(async () => useAppStore.setState({ agentSteerQueues: { [owner]: [{
    operationId, text, status: 'deferred', promptCondition: null, inputReceipt: receipt,
    directInputControl: session.control, directInputBinding: { expectedRun: f.original.run, admissionIntent: { kind: 'manual-actor' } }
  }] } }))
  expect(f.attach).not.toHaveBeenCalled()
  const panel = container.querySelector<HTMLElement>('.composer-mailbox')!
  const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: 'open' })
  await act(async () => panel.dispatchEvent(event))
  const clickSelector = (selector: string) => act(async () => container.querySelector<HTMLButtonElement>(selector)!.click())
  await clickSelector('[id$="-user-tab"]')
  await clickSelector('button[data-record-key="queue:original-terminal-receipt"]')
  const details = container.querySelector<HTMLDetailsElement>('.composer-mailbox__detail .message-delivery-disclosure')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  Object.defineProperty(panel, 'hidePopover', { value: vi.fn() })
  await vi.waitFor(() => expect(panel.textContent).toContain('Open original terminal'))
  await click('Open original terminal')
  await vi.waitFor(() => expect(f.attach).toHaveBeenCalledOnce())
  expect(container.querySelector('[data-agent-surface-mode="terminal"]')).not.toBeNull()
  expect(f.writes).not.toHaveBeenCalled()
  expect(f.prompt).not.toHaveBeenCalled()
})

it('settles the actual original member viewport, suspends only during drag and resumes same-Run resize after show', async () => {
  const f = await fixture(), sessions = useAppStore.getState().sessions
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(f.resize).toHaveBeenCalledWith(f.sid, f.original.run, 117, 31))
  expect(paint.terminals).toHaveLength(1)
  await vi.waitFor(() => expect(container.textContent).toContain('Agent observation unconfirmed'))
  await new Promise(done => setTimeout(done, 100))
  const count = f.resize.mock.calls.length
  await act(async () => root.render(f.view(true, true)))
  paint.grid = { cols: 93, rows: 27 }; await act(async () => paint.observe.forEach(fn => fn()))
  await new Promise(done => setTimeout(done, 80)); expect(f.resize).toHaveBeenCalledTimes(count)
  await act(async () => root.render(f.view(true, false)))
  await vi.waitFor(() => expect(f.resize).toHaveBeenLastCalledWith(f.sid, f.original.run, 93, 27))
  await act(async () => root.render(f.view(false)))
  await vi.waitFor(() => expect(f.release).toHaveBeenCalled())
  paint.grid = { cols: 124, rows: 34 }
  await act(async () => root.render(f.view(true)))
  await vi.waitFor(() => expect(f.resize).toHaveBeenLastCalledWith(f.sid, f.original.run, 124, 34))
  expect(f.attach.mock.calls.every(([run]) => run.runId === f.original.run.runId)).toBe(true)
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(f.writes).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled()
  expect(container.querySelector('[role="textbox"]')?.textContent).toContain('Private draft remains unsent')
})

it('the common ActivityView reads actual original conversation through Main/Preload/Source while same-SID local IO is untouched', async () => {
  const diagnostics = vi.spyOn(readingPublication, 'publishReadingDiagnostic').mockImplementation(() => {})
  const f = await fixture('conversation'), sessions = useAppStore.getState().sessions
  await f.b.put(f.sid)
  const store = (f.d.core as unknown as { store: AgentMuxMemoryAgentSessionStore }).store
  await store.applyTimelineMutation({ type: 'append', agentSessionId: f.sid, item: { id: 'original-message', agentSessionId: f.sid,
    kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Original result', content: 'Actual Source conversation, original D answer.', createdAt: Date.now(), updatedAt: Date.now() } })
  const localRead = vi.spyOn(api.conversation, 'readAgentConversation').mockRejectedValue(Error('Observer-local conversation must not be read'))
  const otherCoreRead = vi.spyOn(f.b.core, 'readAgentConversation').mockRejectedValue(Error('Source carrier same SID must not supply original content'))
  const originalRead = vi.spyOn(f.d.core, 'readAgentConversation')
  const changesRead = vi.spyOn(f.d.core, 'readConversationChanges')
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(f.resize).toHaveBeenCalled())
  const originalSurface = await vi.mocked(api.spaceMounts.member).mock.results[0]!.value
  const calls = vi.spyOn(originalSurface, 'call')
  await click('Show Activity')
  await vi.waitFor(async () => { await act(async () => {}); expect(container.textContent).toContain('Actual Source conversation, original D answer.') })
  await vi.waitFor(() => expect(calls.mock.calls.some(([method, input]) => method === 'conversationWatch' && Boolean((input as {view?:string}).view))).toBe(true))
  await calls.mock.results[calls.mock.calls.findIndex(([method, input]) => method === 'conversationWatch' && Boolean((input as {view?:string}).view))]!.value
  await act(async () => { await Promise.resolve() })
  expect(originalRead).toHaveBeenCalled(); expect(localRead).not.toHaveBeenCalled(); expect(otherCoreRead).not.toHaveBeenCalled()
  if (process.env.AGENTMUX_MEMBER_WORKFACE_VISUAL_INPUT) {
    const { writeFile } = await import('node:fs/promises')
    const sourceTarget = { hostId: f.target.hostId, reference: f.reference }
    const snapshot = await f.main.api.call('snapshot', sourceTarget)
    const metadataFrames: unknown[] = []
    const metadata = await f.main.api.sessions(sourceTarget, event => metadataFrames.push(event))
    await vi.waitFor(() => expect(metadataFrames.some((event: any) => event.type === 'observation' && event.observation.type === 'member' && event.observation.state.status === 'observed')).toBe(true))
    const surface = await vi.mocked(api.spaceMounts.member).mock.results[0]!.value
    const full = await surface.call('read', {})
    const page = await f.d.core.readAgentConversation({ hostId: 'local', agentSessionId: f.sid })
    await writeFile(process.env.AGENTMUX_MEMBER_WORKFACE_VISUAL_INPUT, JSON.stringify({ target: { ...sourceTarget, workspaceId: 'original-b-project', zoneId: snapshot.scope.zones[0]!.zoneId }, snapshot, metadata: metadata.initial, metadataFrames, full, page }, null, 2))
    metadata.dispose()
  }
  expect(container.querySelector('.activity-feed')).not.toBeNull()
  // Controlled hook-ingestion leaf, then actual Core publication/Source stream/Main/Reader consumer.
  const readsBeforeLive = originalRead.mock.calls.length + changesRead.mock.calls.length
  const ingestion = f.d.core as unknown as { persistAndPublishTimeline(mutation: unknown, evidence: unknown, hostId: string): Promise<void> }
  await ingestion.persistAndPublishTimeline({ type: 'append', agentSessionId: f.sid, item: { id: 'live-original-message', agentSessionId: f.sid, kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Live original result', content: 'Live original answer reaches the common Reader.', createdAt: Date.now(), updatedAt: Date.now() } }, { source: 'native-hook', run: f.original.run, observedAt: Date.now() }, 'local')
  // Adjacent captured replies share a disclosure. Exercise the actual path
  // to the new record instead of assuming every original starts expanded.
  const group = () => Array.from(container.querySelectorAll<HTMLButtonElement>('.activity-feed button'))
    .find(button => button.textContent?.includes('回复快照') && button.textContent.includes('2 条'))
  await vi.waitFor(() => {
    expect(originalRead.mock.calls.length + changesRead.mock.calls.length).toBeGreaterThan(readsBeforeLive)
    expect(diagnostics.mock.calls.some(([record]) => record.scope.agentSessionId === f.sid && record.events.some(event => event.phase === 'invalidation-received'))).toBe(true)
    expect(group()).toBeDefined()
  })
  await act(async () => group()!.click())
  const message = () => container.querySelector<HTMLButtonElement>('[data-captured-reply-observation="live-original-message"] button[aria-expanded]')
  await vi.waitFor(() => expect(message()).not.toBeNull())
  if (message()!.getAttribute('aria-expanded') === 'false') await act(async () => message()!.click())
  await vi.waitFor(() => expect(container.textContent).toContain('Live original answer reaches the common Reader.'))
  expect(container.querySelector('[role="textbox"]')?.textContent).toContain('Private draft remains unsent conversation')
  await click('Show Terminal')
  await vi.waitFor(() => expect(container.querySelector('[data-agent-surface-mode="terminal"]')).not.toBeNull())
  expect(container.querySelector('.activity-feed')?.closest('[hidden]')).not.toBeNull()
  expect(paint.terminals).toHaveLength(1)
  expect(useAppStore.getState().sessions).toBe(sessions); expect(f.prompt).not.toHaveBeenCalled(); expect(f.writes).not.toHaveBeenCalled()
})

it('a failed conversation read preserves the original Terminal, draft and input capability without falling back to local history', async () => {
  const f = await fixture('read-failed')
  vi.spyOn(f.d.core, 'readAgentConversation').mockRejectedValue(Error('Original conversation temporarily unavailable'))
  const local = vi.spyOn(api.conversation, 'readAgentConversation').mockRejectedValue(Error('No local fallback'))
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(f.resize).toHaveBeenCalled())
  await click('Show Activity')
  await vi.waitFor(() => expect(container.textContent).toContain('Original conversation temporarily unavailable'))
  await click('Show Terminal')
  expect(container.querySelector('.mounted-space-agent__terminal')?.hasAttribute('hidden')).toBe(false)
  expect(container.querySelector('.composer-send')).not.toBeNull()
  expect(container.querySelector('[role="textbox"]')?.textContent).toContain('Private draft remains unsent read-failed')
  expect(local).not.toHaveBeenCalled(); expect(f.writes).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled()
})

async function privateNativeFixture() {
  const { spawn } = await import('node:child_process')
  const { mkdir, writeFile } = await import('node:fs/promises'), { join, resolve } = await import('node:path')
  const f = await createSpaceSessionsFixture(cleanup)
  const runtime = join(f.d.root, 'runtime'); await mkdir(runtime, { recursive: true }); await mkdir(join(f.d.root, 'state', 'ctxmux'), { recursive: true, mode: 0o700 })
  const daemon = spawn(resolve('packages/core/vendor/ctxmux', process.platform + '-' + process.arch, 'bin/ctxmuxd'),
    ['--socket', join(runtime, 'ctxmux.sock'), '--state-dir', join(f.d.root, 'state', 'ctxmux'), '--readiness-fd', '3'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] })
  let errors = ''; daemon.stderr!.on('data', value => { errors += value })
  const sid = 'private-native-member'
  let runId: string | undefined
  cleanup.push(async () => {
    if (runId) await f.d.core.stopAgent(sid, { runId }).catch(() => {})
    await f.d.core.dispose()
    if (daemon.exitCode === null && daemon.signalCode === null) { const ended = once(daemon, 'exit'); daemon.kill('SIGTERM'); await ended }
  })
  await Promise.race([once(daemon.stdio[3]!, 'data'), once(daemon, 'exit').then(() => { throw Error('Private Native failed: ' + errors) })])
  vi.mocked(f.d.core.connectRuntime).mockRestore(); vi.mocked(f.d.core.runtimeSubject).mockRestore()
  await f.d.core.connect()
  const run = await f.d.core.createTerminal({ workspacePath: f.d.root, command: '/bin/cat', args: [], cols: 80, rows: 24 }); runId = run.runId
  // Session registration is the explicit fixture leaf; PTY/attachment/resize are real Native.
  // This is not native vendor readiness or initial-input acceptance proof.
  const original = { ...await f.d.put(sid, Date.now(), run.runId), workspacePath: f.d.root }
  await (f.d.core as unknown as { registry: import('../../../packages/core/src/agent-session-registry').AgentMuxAgentSessionRegistry }).registry.put(original, original.run)
  const admission = (await f.b.spatial.admitAgentOpen({ request: { schemaVersion: 5, requestId: 'private-native-creation', operation: 'agent.open', content: { kind: 'new-agent', executorId: 'test-executor', agentTarget: { hostId: 'D-in-B', runtimeId: f.d.owner.runtimeId } }, destination: { spaceId: f.reference.spaceId, newTab: true }, focus: false }, agentSessionId: sid,
    execution: { hostId: 'D-in-B', runtimeId: f.d.owner.runtimeId, executorRevision: 'original-executor-revision', workspacePath: f.d.root, workspaceId: null }, placement: { runtimeId: f.b.owner.runtimeId, hostId: 'local', workspacePath: '/b/project', workspaceId: 'original-b-project' }, regionResource: {} })).record
  let metadataUnavailable = false
  const forward: typeof f.b.rpc.call = (method, input, options) => {
    if (metadataUnavailable && method === 'space.member.call' && (input as { call?: { method?: string } }).call?.method === 'runtime.bootstrap')
      return Promise.reject(new Error('Original supplemental metadata unavailable'))
    return f.b.rpc.call(method, input, options)
  }
  const main = spaceMountTransport(cleanup, [{ id: 'private-source-carrier', carrier: { forwardRpc: forward, subscribeRpc: f.b.rpc.subscribe.bind(f.b.rpc) } }], structuredClone(DEFAULT_CONFIG))
  vi.spyOn(api.spaceMounts, 'member').mockImplementation(main.api.member)
  const key = spaceMountKey(f.reference), target = { hostId: 'private-source-carrier', target: { reference: f.reference, regionId: admission.address.regionId, runtimeId: f.d.owner.runtimeId, agentSessionId: sid, expectedRun: original.run } }
  useAppStore.getState().mountSpace({ hostId: target.hostId, reference: f.reference, zoneId: admission.address.zoneId!, workspaceId: 'original-b-project' })
  useAppStore.getState().setAgentComposerDraft(originalSourceInputOwnerKey(f.d.owner.runtimeId, sid), 'Private Native proof draft')
  const sessions = useAppStore.getState().sessions
  const view = (visible = true, interactiveResize = false) => <DesktopClientUiProvider><SpaceMemberWorkface target={target} visible={visible} active={visible} interactiveResize={interactiveResize} sourceTabId={admission.address.tabId!} /></DesktopClientUiProvider>
  return { ...f, original, run, target, sid, main, sessions, view, daemon, admission, metadataUnavailable: (value: boolean) => { metadataUnavailable = value } }
}

it('Source history returns original retained byte ranges after a real Native terminal checkpoint', async () => {
  const f = await privateNativeFixture(), target = { ...f.target, target: { ...f.target.target,
    expectedAdmission: { kind: 'creation' as const, operationId: f.admission.requestId } } }
  const surface = await f.main.api.member(target, () => {}, new AbortController().signal)
  try {
    const attached = await surface.call('attach', { afterByte: 0 }), data = 'Retained Source history λ\r'
    await surface.call('write', { data, source: 'user' })
    await vi.waitFor(async () => {
      const raw = await f.d.core.readRunReplay(f.original.run, 0, 'raw')
      expect(raw.run.acceptedInputBytes).toBe(Buffer.byteLength(data))
      expect(raw.replay.map(chunk => chunk.data).join('')).toContain('Retained Source history λ')
    })
    const checkpoint = await f.d.core.readRunReplay(f.original.run, 0, 'terminal')
    expect(checkpoint.terminal.type).toBe('basic-vt')
    if (checkpoint.terminal.type !== 'basic-vt') throw Error('Expected the original Native terminal checkpoint')
    expect(checkpoint.terminal.checkpoint.throughByte).toBeGreaterThan(0)
    const replay = await surface.call('replay', { attachmentId: attached.attachmentId, afterByte: 0 })
    expect(replay.gap).toBeNull()
    expect(Buffer.concat(replay.replay.map(chunk => chunk.dataBytes)).toString('utf8')).toContain('Retained Source history λ')
    let cursor = 0
    for (const chunk of replay.replay) {
      expect(chunk).not.toHaveProperty('data')
      expect(chunk.runId).toBe(f.run.runId)
      expect(chunk.startByte).toBe(cursor)
      expect(chunk.endByte - chunk.startByte).toBe(chunk.dataBytes.length)
      cursor = chunk.endByte
    }
    expect(cursor).toBeGreaterThanOrEqual(checkpoint.terminal.checkpoint.throughByte)
    const current = await f.d.core.readRunReplay(f.original.run, cursor, 'raw')
    expect({ runId: current.run.runId, pid: current.run.pid, state: current.run.state,
      acceptedInputBytes: current.run.acceptedInputBytes }).toEqual({ runId: f.run.runId, pid: f.run.pid,
      state: 'running', acceptedInputBytes: Buffer.byteLength(data) })
  } finally {
    await surface.dispose()
    await f.d.core.signalAgent(f.sid, f.original.run, 'SIGINT')
  }
})

it('actual private Native retains the original Run/PID and receives settled and post-drag dimensions through Source Main and Preload', async () => {
  const f = await privateNativeFixture(), { run, sessions, view, original, sid, daemon } = f
  const { writeFile } = await import('node:fs/promises')
  const facts: unknown[] = []
  async function sameGrid(cols: number, rows: number) {
    await vi.waitFor(async () => {
      const replay = await f.d.core.readRunReplay({ runId: run.runId }, 0, 'raw')
      expect({ runId: replay.run.runId, pid: replay.run.pid, state: replay.run.state, cols: replay.run.cols, rows: replay.run.rows, acceptedInputBytes: replay.run.acceptedInputBytes }, JSON.stringify({ original: run, current: replay.run, workface: container.textContent })).toEqual({ runId: run.runId, pid: run.pid, state: 'running', cols, rows, acceptedInputBytes: 0 })
    })
    const confirmed = await f.d.core.readRunReplay({ runId: run.runId }, 0, 'raw'); facts.push(confirmed.run)
  }
  await act(async () => root.render(view())); await sameGrid(117, 31)
  await act(async () => root.render(view(true, true)))
  paint.grid = { cols: 99, rows: 28 }; await act(async () => paint.observe.forEach(fn => fn()))
  await new Promise(done => setTimeout(done, 80)); await sameGrid(117, 31)
  await act(async () => root.render(view(true, false))); await sameGrid(99, 28)
  await act(async () => root.render(view(false)))
  paint.grid = { cols: 128, rows: 39 }
  await act(async () => root.render(view())); await sameGrid(128, 39)
  expect(useAppStore.getState().sessions).toBe(sessions)
  expect(container.querySelector('[role="textbox"]')?.textContent).toContain('Private Native proof draft')
  const evidence = process.env.AGENTMUX_MEMBER_WORKFACE_NATIVE_EVIDENCE
  if (evidence) await writeFile(evidence, JSON.stringify({ passed: true, original: { sid, cid: 'private-native-creation', runId: run.runId, pid: run.pid }, facts,
    nativeDaemonPid: daemon.pid, privateRoots: [f.b.root, f.d.root], scope: 'Actual pinned Native/Core/Source UnixRPC/Main/Preload/Renderer TerminalView synchronizer. DOM measurement and original Agent registry metadata are controlled leaves; /bin/cat is not a vendor Agent. No production or Native-vendor semantic recovery claim.' }, null, 2))
})

it('a typed original status event refreshes the private snapshot using the same reader and leaves the local Session store alone', async () => {
  const f = await fixture('status'), sessions = useAppStore.getState().sessions
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(f.resize).toHaveBeenCalled())
  const core = f.d.core as unknown as { registry: import('../../../packages/core/src/agent-session-registry').AgentMuxAgentSessionRegistry; publisher: { publish(event: unknown): void } }
  const observedAt = Date.now()
  // Controlled original Hook persistence + protocol event, consumed over actual Source/RPC/Main.
  await core.registry.put({ ...f.original, updatedAt: observedAt, semanticStatus: { state: 'working', source: 'native-hook', observedAt } }, f.original.run)
  await act(async () => core.publisher.publish({ type: 'agent-status', agentSessionId: f.sid, state: 'working', evidence: { source: 'native-hook', run: f.original.run, observedAt } }))
  await vi.waitFor(() => {
    expect(f.observeMember).toHaveBeenCalledWith(expect.objectContaining({ type: 'session',
      session: expect.objectContaining({ semanticStatus: expect.objectContaining({ state: 'working', observedAt }) }) }))
    expect(container.textContent).not.toContain('Agent observation unconfirmed')
  })
  expect(api.spaceMounts.member).toHaveBeenCalledOnce()
  expect(paint.terminals).toHaveLength(1); expect(useAppStore.getState().sessions).toBe(sessions)
  expect(f.writes).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled()
})

it('late prior-Run session events cannot replace the new original target or erase its unsent draft', async () => {
  const f = await fixture('scope'), open = vi.mocked(api.spaceMounts.member).getMockImplementation()!
  let priorListener: Parameters<typeof api.spaceMounts.member>[1] | undefined
  vi.mocked(api.spaceMounts.member).mockImplementation((target, listener, signal) => { priorListener ??= listener; return open(target, listener, signal) })
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(f.resize).toHaveBeenCalled())
  const priorSurface = await vi.mocked(api.spaceMounts.member).mock.results[0]!.value
  const priorSnapshot = await priorSurface.call('read', {})
  const next = await f.d.put(f.sid, Date.now(), 'new-current-original-run')
  const data = 'Current Run terminal', dataBytes = new TextEncoder().encode(data)
  f.attach.mockResolvedValue({ run: { ...f.subject.run, runId: next.run.runId }, gap: null, resizeRevision: 0, terminal: { type: 'unknown', reason: 'origin_unknown' },
    replay: [{ type: 'data', runId: next.run.runId, startByte: 0, endByte: dataBytes.length, data, dataBytes }] })
  const target = { ...f.target, target: { ...f.target.target, expectedRun: next.run } }
  await act(async () => root.render(<DesktopClientUiProvider><SpaceMemberWorkface target={target} visible active sourceTabId={f.tabId} /></DesktopClientUiProvider>))
  await vi.waitFor(() => expect(f.resize).toHaveBeenCalledWith(f.sid, next.run, 117, 31))
  await act(async () => priorListener!({ type: 'session', session: { ...priorSnapshot, label: 'Late old Run must not appear' } }))
  expect(container.textContent).not.toContain('Late old Run must not appear')
  expect(container.querySelector('[role="textbox"]')?.textContent).toContain('Private draft remains unsent scope')
  expect(useAppStore.getState().sessions).toEqual([]); expect(f.writes).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled()
})

it('updates received during an in-flight original snapshot read are coalesced into one final authoritative read', async () => {
  const f = await fixture('coalesced')
  await act(async () => root.render(f.view())); await vi.waitFor(() => expect(f.resize).toHaveBeenCalled())
  const core = f.d.core as unknown as { registry: import('../../../packages/core/src/agent-session-registry').AgentMuxAgentSessionRegistry; publisher: { publish(event: unknown): void } }
  const subject = vi.mocked(f.d.core.runtimeSubject), originalRead = subject.getMockImplementation()!
  let release: (() => void) | undefined, captured = false
  subject.mockImplementation(async target => {
    const snapshot = await originalRead(target)
    if (!captured) { captured = true; await new Promise<void>(resolve => { release = resolve }) }
    return snapshot
  })
  const at = Date.now()
  const status = async (state: 'working' | 'done', observedAt: number) => {
    await core.registry.put({ ...f.original, updatedAt: observedAt, semanticStatus: { state, source: 'native-hook', observedAt } }, f.original.run)
    await act(async () => core.publisher.publish({ type: 'agent-status', agentSessionId: f.sid, state, evidence: { source: 'native-hook', run: f.original.run, observedAt } }))
  }
  await status('working', at); await vi.waitFor(() => expect(release).toBeDefined())
  await status('done', at + 1)
  await act(async () => release!())
  await vi.waitFor(() => {
    expect(f.observeMember).toHaveBeenCalledWith(expect.objectContaining({ type: 'session',
      session: expect.objectContaining({ semanticStatus: expect.objectContaining({ state: 'done', observedAt: at + 1 }) }) }))
    expect(container.textContent).not.toContain('Agent observation unconfirmed')
  })
  expect(f.writes).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled(); expect(paint.terminals).toHaveLength(1)
})

it('public view changes the actual ordinary foreign workface without borrowing a same-SID local mode', async () => {
  vi.spyOn(readingPublication, 'publishReadingDiagnostic').mockImplementation(() => {})
  const f = await fixture('ordinary-public-view', 'local')
  const { hydratePersistedTab } = await import('../src/renderer/src/lib/workbench-persistence')
  const { desktopWorkbenchFromSpatial } = await import('../src/renderer/src/lib/desktop-spatial-state')
  const { ordinarySpaceMember } = await import('../src/renderer/src/lib/ordinary-space-member')
  const { executeWorkfaceAgentView } = await import('../src/renderer/src/lib/workface-agent-view')
  const { composerSession } = await import('./helpers/composer-dom-fixture')
  const document = (await f.b.spatial.readForLayout())!, workbench = desktopWorkbenchFromSpatial(document.graph)
  const local = { ...composerSession(), id: f.sid, control: { kind: 'agent' as const, hostId: 'local', agentSessionId: f.sid, run: { runId: 'different-local-run' } } }
  const tabs = Object.fromEntries(Object.entries(workbench.tabs).map(([id, tab]) => [id, hydratePersistedTab(tab)]))
  useAppStore.setState({ tabs, layouts: workbench.layouts, sessions: [local], viewModes: { [f.sid]: 'terminal' },
    config: { ...structuredClone(DEFAULT_CONFIG), hosts: [{ id: 'local', kind: 'local', label: 'Original Core carrier' }] } })
  const reference = { tabId: f.tabId, regionId: f.target.target.regionId, sessionId: f.sid }
  const occurrence = ordinarySpaceMember(document.graph, reference, f.target.hostId, local)
  expect(occurrence.kind).toBe('foreign')
  if (occurrence.kind !== 'foreign') throw Error('Expected actual ordinary foreign admission')
  expect(useAppStore.getState().tabs[f.tabId]?.source).toBeUndefined()
  expect(useAppStore.getState().tabs[f.tabId]?.regions[reference.regionId]).toMatchObject({ sessionId: f.sid })
  const owner = originalSourceInputOwnerKey(f.target.target.runtimeId, f.sid)
  useAppStore.getState().setAgentComposerDraft(f.sid, 'Keep local same-SID draft')
  const protectedState = useAppStore.getState()
  const sourceStore = (f.d.core as unknown as { store: AgentMuxMemoryAgentSessionStore }).store
  await sourceStore.applyTimelineMutation({ type: 'append', agentSessionId: f.sid, item: { id: 'ordinary-original-message', agentSessionId: f.sid,
    kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Original result', content: 'Ordinary foreign original conversation.', createdAt: 1, updatedAt: 1 } })
  vi.spyOn(api.spaceMounts, 'reading').mockImplementation(f.main.api.reading)
  const localRead = vi.spyOn(api.conversation, 'readAgentConversation').mockRejectedValue(Error('Local same-SID reading is not this target'))
  const carrierRead = vi.spyOn(f.b.core, 'readAgentConversation').mockRejectedValue(Error('Carrier same-SID reading is not this target'))
  const originalRead = vi.spyOn(f.d.core, 'readAgentConversation')
  const lifecycle = [f.b, f.d].flatMap(source => (['createAgent', 'resumeAgent', 'restartAgent', 'reopenAgent'] as const).map(method => vi.spyOn(source.core, method)))
  await act(async () => root.render(<DesktopClientUiProvider><SpaceMemberWorkface target={occurrence.member} sourceTabId={f.tabId} visible active /></DesktopClientUiProvider>))
  const workface = () => container.querySelector<HTMLElement>('[aria-label="Original member workface"]')!
  await vi.waitFor(() => expect(workface()?.dataset.agentSurfaceMode).toBe('terminal'))
  const save = vi.fn(async () => ({ layoutApplied: false, clientStateWritten: false, storageFlushRequested: false,
    diskDurability: 'unconfirmed' as const, reason: 'Private test has no confirmed Desktop save owner.' }))
  const change = async (runtimeId: string | undefined, mode?: 'activity' | 'terminal') => {
    let result!: Awaited<ReturnType<typeof executeWorkfaceAgentView>>
    await act(async () => { result = await executeWorkfaceAgentView({ get: () => ({ ...useAppStore.getState(), originalSpatialGraph: document.graph }),
      setViewMode: (id, next, options) => useAppStore.getState().setViewMode(id, next, options), save },
    { schemaVersion: 5, requestId: 'ordinary-view-' + (mode ?? 'read') + '-' + (runtimeId ?? 'bare'), operation: 'agent.view', agentSessionId: f.sid, ...(runtimeId ? { runtimeId } : {}), ...(mode ? { mode } : {}) }) })
    return result
  }
  expect(await change(f.d.owner.runtimeId)).toMatchObject({ storedOverride: null, effectiveMode: null, sessionFacts: 'unconfirmed', outcome: 'read', save: null })
  expect(save).not.toHaveBeenCalled()
  const first = await change(f.d.owner.runtimeId, 'activity')
  expect(first).toMatchObject({ runtimeId: f.d.owner.runtimeId,
    outcome: 'partial', changed: true, effectiveMode: 'activity', sessionFacts: 'unconfirmed', issues: [{ code: 'SPACE_SAVE_UNCONFIRMED' }] })
  expect(first.regions).toEqual([expect.objectContaining({ tabId: f.tabId, regionId: reference.regionId, agentSessionId: f.sid,
    runId: f.original.run.runId, execution: expect.objectContaining({ runtimeId: f.d.owner.runtimeId, hostId: 'D-in-B' }) })])
  await vi.waitFor(() => {
    expect(workface().dataset.agentSurfaceMode).toBe('activity')
    expect(workface().querySelector('.activity-feed')?.textContent).toContain('Ordinary foreign original conversation.')
  })
  expect(useAppStore.getState().viewModes).toEqual({ [f.sid]: 'terminal', [owner]: 'activity' })
  const applied = useAppStore.getState().viewModes
  for (const runtime of ['unrelated-execution-runtime', undefined]) {
    expect(await change(runtime, 'terminal')).toMatchObject({ outcome: 'unknown', changed: false, sessionFacts: 'unconfirmed', storedOverride: null, save: null })
    expect(workface().dataset.agentSurfaceMode).toBe('activity')
    expect(useAppStore.getState().viewModes).toBe(applied)
  }
  expect(save).toHaveBeenCalledTimes(1)
  expect(await change(f.d.owner.runtimeId, 'terminal')).toMatchObject({ changed: true, effectiveMode: 'terminal', outcome: 'partial' })
  await vi.waitFor(() => expect(workface().dataset.agentSurfaceMode).toBe('terminal'))
  expect(useAppStore.getState().agentComposerDrafts).toEqual(protectedState.agentComposerDrafts)
  expect(useAppStore.getState().sessions).toBe(protectedState.sessions)
  expect(useAppStore.getState().agentFocus).toBe(protectedState.agentFocus)
  expect(originalRead).toHaveBeenCalled(); expect(localRead).not.toHaveBeenCalled(); expect(carrierRead).not.toHaveBeenCalled()
  expect(f.writes).not.toHaveBeenCalled(); expect(f.prompt).not.toHaveBeenCalled()
  for (const effect of lifecycle) expect(effect).not.toHaveBeenCalled()
})

it('keeps the original attached nonempty terminal when supplemental metadata and status fail after the Native receipt', async () => {
  const f = await privateNativeFixture()
  // Real private PTY bytes and Core attachment projection; only the later optional
  // metadata/status failure is injected, not a fabricated attachment or Session.
  await f.d.core.writeAgent({ agentSessionId: f.sid, expectedRun: f.run, data: 'Original attachment survives\n', source: 'user' })
  const attach = f.d.core.refreshRunAttachment.bind(f.d.core)
  let attached = false
  const status = f.d.core.runtimeSubject.bind(f.d.core)
  const received = vi.spyOn(f.d.core, 'refreshRunAttachment').mockImplementation(async (...args) => {
    const result = await attach(...args)
    expect(result).not.toHaveProperty('agent') // Existing original Core wire shape, no new declaration field.
    f.metadataUnavailable(true); attached = true
    return result
  })
  vi.spyOn(f.d.core, 'runtimeSubject').mockImplementation((...args) => attached ? Promise.reject(new Error('Independent original status unavailable')) : status(...args))
  const results: unknown[] = []
  let initialAttachment: import('../src/shared/contracts').TerminalAttachResult | undefined
  const open = vi.mocked(api.spaceMounts.member).getMockImplementation()!
  vi.mocked(api.spaceMounts.member).mockImplementation(async (...args) => {
    const surface = await open(...args)
    return { ...surface, call: async (method, input, signal) => {
      try { const result = await surface.call(method, input, signal); if (method === 'attach') initialAttachment = result as import('../src/shared/contracts').TerminalAttachResult; results.push({method, ok:true}); return result }
      catch (error) { results.push({method, error:String(error)}); throw error }
    } }
  })
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(paint.terminals.some(terminal => {
    const buffer = terminal.buffer.active
    return Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index)?.translateToString()).join('\n').includes('Original attachment survives')
  }), JSON.stringify({ text: container.textContent, results, attached: received.mock.calls.length, terminals: paint.terminals.map(t => ({ length: t.buffer.active.length, text: Array.from({length:t.buffer.active.length},(_,i)=>t.buffer.active.getLine(i)?.translateToString()).join('\n') })) })).toBe(true), { timeout: 8000 })
  expect(received).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => expect(container.textContent).toContain('Agent observation unconfirmed'))
  const details = container.querySelector('details')
  if (details) await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  expect(container.textContent).toContain('unavailable')
  expect(container.querySelector('[role="textbox"]')?.textContent).toContain('Private Native proof draft')
  expect(useAppStore.getState().sessions).toBe(f.sessions)
  expect(Array.from(container.querySelectorAll('button')).some(button => button.textContent === 'Refresh member observation')).toBe(true)
  await click('Refresh member observation')
  expect(container.textContent).toContain('Agent observation unconfirmed')
  expect(paint.terminals).toHaveLength(1)
  // The same shared TerminalView still sends to this original healthy PTY.
  await act(async () => paint.terminals[0]!.input('Still available after observation gap\r'))
  await vi.waitFor(async () => {
    const replay = await f.d.core.readRunReplay(f.run, 0, 'raw')
    expect(replay.replay.map(event => event.data).join('')).toContain('Still available after observation gap')
    expect(replay.run.runId).toBe(f.run.runId); expect(replay.run.pid).toBe(f.run.pid)
    expect(replay).not.toHaveProperty('agent')
  })
  const surface = await vi.mocked(api.spaceMounts.member).mock.results[0]!.value
  const refreshed = await surface.call('refreshAttachment', { attachmentId: initialAttachment!.attachmentId, afterByte: 0 })
  expect(refreshed.attachmentId).toBe(initialAttachment!.attachmentId)
  expect(refreshed.session.control.run).toEqual(f.original.run)
  expect(refreshed.session.latestOutputBytes).toBeGreaterThan(0)
})


it('keeps raw original replay and attachment available when the Provider declaration is removed', async () => {
  const f = await privateNativeFixture()
  await f.d.core.writeAgent({ agentSessionId: f.sid, expectedRun: f.run, data: 'Retained original bytes\n', source: 'user' })
  await vi.waitFor(async () => expect((await f.d.core.readRunReplay(f.run, 0, 'raw')).replay.map(event => event.data).join('')).toContain('Retained original bytes'))
  f.d.core.providers.unregister('codex')
  const replay = await f.d.core.readRunReplay(f.run, 0, 'raw')
  expect(replay.replay.map(event => event.data).join('')).toContain('Retained original bytes')
  expect(replay).not.toHaveProperty('agent')
  const attachment = await f.d.core.refreshRunAttachment(f.run, 0, 'raw')
  expect(attachment.run).toMatchObject({ runId: f.run.runId, pid: f.run.pid, state: 'running' })
  expect(attachment).not.toHaveProperty('agent')
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(paint.terminals.some(terminal => Array.from({ length: terminal.buffer.active.length }, (_, i) => terminal.buffer.active.getLine(i)?.translateToString()).join('\n').includes('Retained original bytes')), container.textContent ?? '').toBe(true))
  await vi.waitFor(() => expect(container.textContent).toContain('Agent observation unconfirmed'))
})

it('rejects a mismatched attachment and wrong admission without stopping the original Run', async () => {
  const f = await privateNativeFixture(), stop = vi.spyOn(f.d.core, 'stopTerminal')
  const attach = f.d.core.refreshRunAttachment.bind(f.d.core)
  const receipt = vi.spyOn(f.d.core, 'refreshRunAttachment').mockImplementation(async (...args) => {
    const result = await attach(...args)
    return { ...result, run: { ...result.run, runId: 'unrelated-original-run' } }
  })
  const malformed = await f.main.api.member(f.target, () => {})
  await expect(malformed.call('attach', { afterByte: 0 })).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
  await malformed.dispose()
  expect((await f.d.core.readRunReplay(f.run, 0, 'raw')).run).toMatchObject({ runId: f.run.runId, pid: f.run.pid, state: 'running' })
  receipt.mockImplementation(attach); receipt.mockClear()
  for (const target of [
    { ...f.target, target: { ...f.target.target, expectedRun: { runId: 'not-the-original-run' } } },
    { ...f.target, target: { ...f.target.target, expectedAdmission: { kind: 'creation' as const, operationId: 'not-the-original-creation' } } }
  ]) {
    const surface = await f.main.api.member(target, () => {})
    await expect(surface.call('attach', { afterByte: 0 })).rejects.toMatchObject({ code: expect.stringMatching(/STALE_AGENT_SESSION_BINDING|SPACE_MEMBER_ADMISSION_UNCONFIRMED/) })
    await surface.dispose()
  }
  expect(receipt).not.toHaveBeenCalled(); expect(stop).not.toHaveBeenCalled()
})

it('does not attach Native when only the persistent Activity mode is opened', async () => {
  const f = await fixture('activity-only')
  useAppStore.getState().setViewMode(originalSourceInputOwnerKey(f.target.target.runtimeId, f.sid), 'activity', { focus: false })
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(container.querySelector('[data-agent-surface-mode="activity"]')).not.toBeNull())
  // Wait for the original fixed read, not a timer or an empty early assertion.
  const surface = await vi.mocked(api.spaceMounts.member).mock.results[0]!.value
  await surface.call('read', {})
  expect(f.attach).not.toHaveBeenCalled(); expect(paint.terminals).toHaveLength(0)
})


it('refreshes the original terminal from its visible action while supplemental Session details remain unavailable', async () => {
  const f = await privateNativeFixture()
  await f.d.core.writeAgent({ agentSessionId: f.sid, expectedRun: f.run, data: 'Original refresh body\n', source: 'user' })
  const attach = f.d.core.refreshRunAttachment.bind(f.d.core)
  // The continuation representation is the controlled leaf here; the retained
  // bytes, original Session/Run, attachment and physical PTY are actual owners.
  const refresh = vi.spyOn(f.d.core, 'refreshRunAttachment').mockImplementation(async (...args) => {
    const result = await attach(...args), raw = await f.d.core.readRunReplay(f.run, 0, 'raw')
    return { ...result, replay: raw.replay, terminal: { type: 'unknown' as const, reason: 'origin_unknown' as const } }
  })
  await act(async () => root.render(f.view()))
  await vi.waitFor(() => expect(container.querySelector('.terminal-service-window')).not.toBeNull())
  await vi.waitFor(() => expect(paint.terminals[0]?.buffer.active.getLine(0)?.translateToString()).toContain('Original refresh body'))
  // Join the real shared component's pending acquisition before the visible
  // action. This callback is an existing product port, not a readiness mock.
  await vi.waitFor(() => expect(paint.refresh).not.toBeNull())
  await act(async () => { await paint.refresh!() })
  const before = refresh.mock.calls.length, terminal = paint.terminals[0]
  f.metadataUnavailable(true)
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('.terminal-service-window button')).find(button => button.textContent === 'Refresh observation')
  expect(button).toBeDefined(); await act(async () => button!.click())
  await vi.waitFor(() => expect(refresh, container.textContent ?? '').toHaveBeenCalledTimes(before + 1), { timeout: 8000 })
  await vi.waitFor(() => expect(container.textContent).toContain('Refreshing Session details'))
  expect(container.textContent).toContain('Original supplemental metadata unavailable')
  expect(paint.terminals[0]).toBe(terminal)
  expect(terminal?.buffer.active.getLine(0)?.translateToString()).toContain('Original refresh body')
  expect(container.querySelector('[role="textbox"]')?.textContent).toContain('Private Native proof draft')
  await act(async () => terminal!.input('Input after manual refresh\r'))
  await vi.waitFor(async () => expect((await f.d.core.readRunReplay(f.run, 0, 'raw')).replay.map(event => event.data).join('')).toContain('Input after manual refresh'))
})


it('requires the original receiver grant before exposing the original attachment to a current viewer', async () => {
  const source = await createSpaceSessionsFixture(cleanup)
  source.b.owner.runtimeId = 'runtime-B'
  const { createHostRouteInventoryFixture } = await import('../../../packages/core/test/helpers/host-route-inventory-fixture')
  const h = await createHostRouteInventoryFixture(cleanup as Array<() => Promise<void>>, { spatialState: source.b.spatial,
    hostedRuntime: () => source.b.hosted, coreClients: () => [{ hostId: 'local', client: source.b.core }] })
  h.native.mockResolvedValue()
  const session = await h.original.client.readAgentSession('recipient'); if (!session) throw Error('Original recipient absent')
  const subject = await h.original.client.runtimeSubject({ kind: 'agent-session', agentSessionId: session.agentSessionId })
  const bytes = new TextEncoder().encode('Original granted output')
  const native = vi.spyOn(h.original.client, 'refreshRunAttachment').mockResolvedValue({ run: subject.run,
    gap: null, resizeRevision: 0, terminal: { type: 'unknown', reason: 'origin_unknown' }, replay: [{ type: 'data',
      runId: session.run.runId, startByte: 0, endByte: bytes.length, data: new TextDecoder().decode(bytes), dataBytes: bytes }] })
  vi.spyOn(h.original.client, 'releaseRunAttachment').mockResolvedValue()
  const admission = await source.admit('collision', h.d.identity.runtimeId, session.agentSessionId, 'routed-attachment-C', h.route, h.original.root)
  const target = { hostId: 'current-viewer-source', target: { reference: { ...source.reference, runtimeId: h.b.identity.runtimeId },
    regionId: admission.address.regionId, runtimeId: h.d.identity.runtimeId, agentSessionId: session.agentSessionId,
    expectedRun: session.run, expectedAdmission: { kind: 'creation' as const, operationId: admission.requestId } } }
  const scopes = ['runtime.owner.identity', 'runtime.attachment-watch', 'runtime.release-consumer']
  await h.configure(h.b, [{ id: 'collision', route: h.route }], [h.grant('current-viewer-member', h.a.identity, h.b.identity, ['space.member.call', 'space.member.watch'])])
  await h.configure(h.c, [], [h.grant('source-terminal', h.b.identity, h.d.identity, scopes)])
  await h.configure(h.d, [], [])
  const subscribe = vi.spyOn(h.rpc, 'subscribe')
  const events: SpaceMountMemberEvent[] = []
  const main = spaceMountTransport(cleanup, [{ id: target.hostId, carrier: { forwardRpc: h.rpc.call.bind(h.rpc), subscribeRpc: h.rpc.subscribe.bind(h.rpc) } }], structuredClone(DEFAULT_CONFIG))
  const surface = await main.api.member(target, event => events.push(event)); cleanup.push(() => surface.dispose())
  await expect(surface.call('attach', { afterByte: 0 })).rejects.toMatchObject({ code: 'HOST_ROUTE_NOT_DELEGATED' })
  expect(native).not.toHaveBeenCalled()
  await h.configure(h.d, [], [h.grant('receiver-terminal', h.c.identity, h.d.identity, scopes)])
  const attached = await surface.call('attach', { afterByte: 0 })
  expect(attached.session.control).toMatchObject({ agentSessionId: session.agentSessionId, run: session.run })
  expect(Buffer.concat(attached.replay.map(event => event.dataBytes))).toEqual(Buffer.from(bytes))
  expect(attached.replay).toHaveLength(1)
  expect(attached.replay[0]).not.toHaveProperty('data')
  expect(native).toHaveBeenCalledTimes(1)
  const stream = subscribe.mock.calls.at(-1)!
  expect(stream[1]).toMatchObject({ call: { method: 'runtime.attachment-watch' } })
  stream[2].onEnd?.(new Error('Lost original member attachment stream'))
  await vi.waitFor(() => {
    const restored = events.flatMap(item => item.type === 'runtime' && item.event.event.type === 'terminal-snapshot' ? [item.event.event] : [])
    expect(restored).toHaveLength(1)
    expect(restored[0]!.run.runId).toBe(session.run.runId)
    expect(restored[0]!.replay).toEqual(attached.replay)
  })
  await surface.call('detach', { attachmentId: attached.attachmentId })
  await surface.dispose()
})

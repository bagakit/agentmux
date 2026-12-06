import { importTaskRecording } from './helpers/import-task-recording.js'
const { fixturePath: _hygiene_fixturePath, fixtureFileUrl: _hygiene_fixtureFileUrl } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBrowserPageDispatch } from '@agentmux/browser/page'
import { DEFAULT_BROWSER_AGENT_CONTROL, type BrowserAgentControlPreferences } from '../src/shared/browser-agent-control.js'
import { buildBrowserControlFeedbackScript } from '../src/main/browser-control-feedback.js'
import { buildBrowserOperationFeedbackRevisionScript } from '../src/main/browser-operation-feedback.js'
import { nativeInputDouble } from './browser-native-input-double.js'
import type { BrowserAgentAuthority } from '../src/main/browser-agent-authority.js'

// Presentation and completion add outer calls. Inspect the immediate function's JSON argument
// without executing the script or treating call delimiters inside CSS and labels as syntax.
function feedbackInvocation(code: string) {
  const script = ts.createSourceFile('feedback.js', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  function inspect(node: ts.Node): { family: 'control' | 'action'; payload: any } | undefined {
    if (!ts.isCallExpression(node) || !ts.isParenthesizedExpression(node.expression) ||
        !ts.isFunctionExpression(node.expression.expression)) return ts.forEachChild(node, inspect)
    const [argument] = node.arguments
    if (node.arguments.length !== 1 || !argument || !ts.isObjectLiteralExpression(argument)) return
    const body = node.expression.getText(script)
    const payload = JSON.parse(argument.getText(script))
    if (typeof payload.active === 'boolean' && body.includes('__agentMuxBrowserControlFeedback')) return { family: 'control', payload }
    if (typeof payload.phase === 'string' && body.includes('__agentMuxBrowserOperationFeedback')) return { family: 'action', payload }
  }
  return inspect(script)
}

const native = vi.hoisted(() => ({ views: [] as any[], mode: 'click', key: undefined as string | undefined, priorRef: undefined as string | undefined, onFeedback: undefined as undefined | (() => void), onWaiting: undefined as undefined | (() => Promise<void>), onAfterAction: undefined as undefined | (() => Promise<void>), failResolves: 0, displayFails: false, displayThrows: false, displayAllThrows: false, controlDisplayFails: false, observe: undefined as undefined | (() => Promise<unknown>), takeover: undefined as undefined | (() => void), deferredCloseId: undefined as number | undefined,
  nextLoadURL: undefined as undefined | ((contents: any, url: string) => Promise<void>) }))
vi.mock('../../../packages/browser/src/browser-page-dispatch.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('@agentmux/browser/page')>()
  return { ...actual, createBrowserPageDispatch: (...args: Parameters<typeof actual.createBrowserPageDispatch>) => {
    const dispatch = actual.createBrowserPageDispatch(...args)
    return (name: string, args: unknown[], scope?: Parameters<typeof dispatch>[2]) => {
      // Main opens the step receipt before entering waiting. Observe the real dispatched wait.
      if (name === 'wait' && native.mode === 'held-wait') {
        return Promise.all([dispatch(name, args, scope), native.onWaiting!()]).then(([result]) => result)
      }
      return dispatch(name, args, native.mode === 'concurrent-observe' && scope?.feedback ? { ...scope, feedback: async (node, send) => {
        await scope.feedback!(node, send) // Actual Main callback completes its own post-display guard.
        await native.observe!() // The real operation now receives a concurrent readonly page call.
        queueMicrotask(() => native.takeover!()) // Real input lands before the actual dispatcher's last send guard.
      } } : scope)
    }
  } }
})
vi.mock('../../../packages/browser/src/browser-script-runner.ts', () => ({ runBrowserScript: async ({ onPageCall }: any) => {
  try {
    if (native.mode === 'prior-ref') {
      await onPageCall('click', [native.priorRef])
      await native.onAfterAction?.()
      return { completed: true, value: true, logs: [] }
    }
    const page = await onPageCall('snapshot', [])
    native.priorRef = page.nodes[0].ref
    native.observe = () => onPageCall('snapshot', [])
    if (native.mode === 'held-wait') {
      await onPageCall('wait', [0])
      return { completed: true, value: true, logs: [] }
    }
    if (native.mode === 'concurrent-observe') native.observe = () => onPageCall('snapshot', [])
    if (native.mode === 'concurrent') await Promise.all([onPageCall('click', [page.nodes[0].ref]), onPageCall('hover', [page.nodes[0].ref])])
    else {
      const method = ['navigation', 'concurrent-observe', 'wait'].includes(native.mode) ? 'click' : native.mode
      // click's second argument is a validated options object, never a text value.
      await onPageCall(method, method === 'click' ? [page.nodes[0].ref] : [page.nodes[0].ref, native.key ?? 'private-invocation-value'])
    }
    if (native.mode === 'wait') await onPageCall('wait', [0])
    if (native.mode === 'navigation') {
      await onPageCall('gotoUrl', ['https://generic.invalid/next'])
      const next = await onPageCall('snapshot', [])
      await onPageCall('click', [next.nodes[0].ref])
    }
    await native.onAfterAction?.()
    return { completed: true, value: true, logs: [] }
  } catch (error) { return { completed: false, failure: { kind: 'script-error', message: String(error) }, logs: [] } }
} }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  let nextId = 90
  class Contents extends EventEmitter {
    readonly input = nativeInputDouble(() => 11)
    id = ++nextId; url = ''; attached = false; destroyed = false; focused = false; focusCalls = 0; actions = 0; displayAttempts = 0; feedbackCalls = 0; feedbackPayloads: any[] = []; scripts: string[] = []; commands: string[] = []; documentPayloads: any[] = []
    displays: Array<{ family: 'action' | 'control' | 'revision' | 'selection' | 'annotation' | 'unknown'; payload?: any; code: string }> = []
    readonly session = Object.assign(new EventEmitter(), { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDevicePermissionHandler() {} })
    readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false }
    readonly mainFrame = { framesInSubtree: [] }
    readonly debugger = Object.assign(new EventEmitter(), {
      attach: () => { this.attached = true }, detach: () => { this.attached = false }, isAttached: () => this.attached,
      sendCommand: async (method: string, params: any = {}) => {
        this.commands.push(method)
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'loaded' } } }
        // The native click inspects its target in its own world (context 9); feedback draws in context 8.
        if (method === 'Page.createIsolatedWorld') return { executionContextId: params.worldName === 'agentmux-native-input' ? 9 : 8 }
        if (method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: '1', backendDOMNodeId: 11, role: { value: 'button' }, name: { value: 'Continue' }, childIds: [] }] }
        if (method === 'DOM.resolveNode') {
          if (!params.executionContextId && native.failResolves > 0) { native.failResolves--; throw new Error('Controlled original locator became stale') }
          return { object: { objectId: params.executionContextId === 9 ? 'native-input-object' : params.executionContextId ? 'feedback-object' : 'action-object' } }
        }
        // Count one move per click or hover. The shared double also witnesses the move before a press.
        if (method === 'Input.insertText' || method === 'Input.dispatchMouseEvent' && params.type === 'mouseMoved') this.actions++
        if (method !== 'Runtime.callFunctionOn' || params.objectId === 'native-input-object' || params.objectId === 'pointer-witness') {
          const answer = this.input.answer(method, params)
          if (answer !== undefined) return answer
        }
        if (method === 'Runtime.evaluate') {
          const invocation = feedbackInvocation(params.expression ?? '')
          if (invocation?.family === 'action') this.documentPayloads.push(invocation.payload)
          return { result: { value: true } }
        }
        if (method === 'Runtime.callFunctionOn') {
          if (params.objectId === 'feedback-object') { this.feedbackCalls++; this.feedbackPayloads.push(params.arguments[0].value); native.onFeedback?.(); return { result: { value: true } } }
          if (params.functionDeclaration.includes('this.value') || params.functionDeclaration.includes('pointerover')) this.actions++
          return { result: { value: null } }
        }
        return {}
      }
    })
    isDestroyed() { return this.destroyed }; isLoading() { return false }; getURL() { return this.url }; getTitle() { return 'Page' }
    isLoadingMainFrame() { return false }
    isFocused() { return this.focused }
    focus() { for (const view of native.views) view.webContents.focused = false; this.focused = true; this.focusCalls++; this.emit('focus') }
    getZoomFactor() { return 1 }; setZoomFactor() {}; setBackgroundThrottling() {}; getBackgroundThrottling() { return true }
    disableDeviceEmulation() {}; enableDeviceEmulation() {}; setWindowOpenHandler() {}
    executeJavaScriptInIsolatedWorld(_world: number, scripts: Array<{ code: string }>) {
      this.displayAttempts++
      const calls = scripts.map(({ code }) => {
        this.scripts.push(code)
        const { family: feedback, payload } = feedbackInvocation(code) ?? {}
        const family = feedback ?? (code === buildBrowserOperationFeedbackRevisionScript() ? 'revision'
          : _world === 1208 && code.includes('__agentMuxBrowserSelection') ? 'selection'
          : _world === 1208 && code.includes('__agentMuxBrowserAnnotations') ? 'annotation' : 'unknown')
        const call = { family, payload, code } as typeof this.displays[number]
        this.displays.push(call)
        return call
      })
      if (calls.some(call => call.family === 'unknown')) throw new Error('Unclassified isolated-world script')
      if (native.controlDisplayFails && calls.some(call => call.family === 'control')) throw new Error('Native control decoration display failure')
      if (native.displayAllThrows && calls.some(call => call.family === 'action' || call.family === 'control')) throw new Error('Persistent native feedback display failure')
      const running = calls.some(call => call.family === 'action' && call.payload.phase === 'running')
      if (native.displayThrows && running) throw new Error('Synchronous native display failure')
      return Promise.resolve(!(native.displayFails && running))
    }
    executeJavaScript = vi.fn(async (_code: string) => true)
    async loadURL(url: string) {
      const load = native.nextLoadURL; native.nextLoadURL = undefined
      if (load) await load(this, url)
      this.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url }); this.url = url; this.emit('did-navigate', {}, url); this.emit('dom-ready'); this.emit('did-finish-load'); this.emit('did-stop-loading')
    }
    close() { if (this.id !== native.deferredCloseId) this.finishClose() }
    finishClose() { if (this.destroyed) return; this.destroyed = true; this.focused = false; this.emit('destroyed') }
  }
  class View extends EventEmitter {
    readonly webContents = new Contents()
    private visible = true
    private bounds = { x: 0, y: 0, width: 0, height: 0 }
    backgroundColor = ''
    constructor() { super(); native.views.push(this) }
    setVisible(value: boolean) { this.visible = value }
    getVisible() { return this.visible }
    setBorderRadius(_radius: number) {}
    setBackgroundColor(value: string) { this.backgroundColor = value }
    setBounds(value: typeof this.bounds) { const changed = Object.keys(value).some(key => value[key as keyof typeof value] !== this.bounds[key as keyof typeof value]); this.bounds = { ...value }; if (changed) this.emit('bounds-changed') }
    getBounds() { return { ...this.bounds } }
  }
  return { WebContentsView: View }
})
import { BrowserViewManager } from '../src/main/browser-view-manager.js'
import { BrowserRefLedgerStore } from '@agentmux/browser/operations'
import { BrowserOperationJournal, BrowserOperationFileStore } from '@agentmux/browser/operations'
import { BrowserStepEvidenceStore } from '@agentmux/browser/operations'
import { BrowserTaskAssets, BrowserTaskAssetFileStore } from '../src/main/browser-task-assets.js'
import { NativeOverlaySurfaces } from '../src/main/native-overlay-surfaces.js'
const roots: string[] = [], managers: BrowserViewManager[] = []
afterEach(async () => {
  for (const manager of managers.splice(0)) manager.dispose()
  // Every attempted script remains visible, including failures and newly introduced families.
  for (const view of native.views) {
    expect(view.webContents.displays).toHaveLength(view.webContents.scripts.length)
    expect(view.webContents.displays.filter((call: any) => call.family === 'unknown')).toEqual([])
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  vi.restoreAllMocks()
  native.views.length = 0; native.mode = 'click'; native.key = undefined; native.priorRef = undefined; native.onFeedback = undefined; native.onWaiting = undefined; native.onAfterAction = undefined; native.failResolves = 0; native.displayFails = false; native.displayThrows = false; native.displayAllThrows = false; native.controlDisplayFails = false; native.observe = undefined; native.takeover = undefined; native.deferredCloseId = undefined; native.nextLoadURL = undefined
})
const actionPayloads = (contents: any, start = 0): any[] => contents.displays.slice(start).filter((call: any) => call.family === 'action').map((call: any) => call.payload)
const controlPayloads = (contents: any): any[] => contents.displays.filter((call: any) => call.family === 'control').map((call: any) => call.payload)
async function managerFixture(preferences?: () => BrowserAgentControlPreferences, options: { nativeVisible?: boolean; journal?: boolean; evidence?: boolean; assets?: boolean; agentUnavailable?: boolean } = {}) {
  const root = await mkdtemp(_hygiene_fixturePath("tmp/amx-action-feedback-source-")); roots.push(root)
  const children: any[] = [], events: any[] = []
  const rendererUrl = _hygiene_fixtureFileUrl('app/renderer/index.html')
  const frame = { url: rendererUrl, parent: null, processId: 1, frameToken: 'original-renderer-frame', isDestroyed: () => false }
  const window = Object.assign(new EventEmitter(), { isVisible: () => true, isMinimized: () => false, getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 700 }), isFocused: () => true,
    contentView: { get children() { return [...children] }, addChildView: (view: any, index?: number) => {
      const previous = children.indexOf(view)
      if (previous >= 0) children.splice(previous, 1)
      children.splice(index ?? children.length, 0, view)
    }, removeChildView: (view: any) => { const index = children.indexOf(view); if (index >= 0) children.splice(index, 1) } },
    isDestroyed: () => false, webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => rendererUrl, mainFrame: frame,
      session: Object.assign(new EventEmitter(), { setDisplayMediaRequestHandler: vi.fn() }),
      getZoomFactor: () => 1, beginFrameSubscription: vi.fn(), endFrameSubscription: vi.fn(),
      capturePage: vi.fn(async () => ({ isEmpty: () => false, toPNG: () => Buffer.from('original Renderer chrome') })),
      send: (_name: string, e: any) => events.push(structuredClone(e)) }) })
  const journal = options.journal ? new BrowserOperationJournal(new BrowserOperationFileStore(join(root, 'operations.json'))) : undefined
  const evidence = options.evidence ? new BrowserStepEvidenceStore(join(root, 'evidence')) : undefined
  const assets = options.assets ? new BrowserTaskAssets(new BrowserTaskAssetFileStore(join(root, 'assets.json'))) : undefined
  const agent = { hostId: 'original-host', agentSessionId: 'original-agent' }
  const agents: BrowserAgentAuthority = {
    resolve: id => id === agent.agentSessionId ? agent : undefined,
    inspect: async () => ({ kind: 'agent', ...agent, run: { runId: 'original-run' } } as Awaited<ReturnType<BrowserAgentAuthority['inspect']>>)
  }
  const manager = new BrowserViewManager(window as never, { defaultProfileId: () => 'default', resolvePartition: () => 'persist:feedback' },
    new BrowserRefLedgerStore(join(root, 'refs.json')), { rememberedSchemes: async () => ({}), rememberScheme: async () => {}, openExternal() {} },
    journal, evidence, undefined, undefined, assets, undefined, undefined, preferences, undefined, undefined,
    options.agentUnavailable ? undefined : agents)
  managers.push(manager)
  // These control-decoration scenes already have an exact Agent; receiver-free Return is invalid.
  await manager.create('browser-one', 'https://generic.invalid/one', 'workspace', undefined, undefined, 'responsive', { agent })
  const source = children.find(view => view.webContents.getURL() === 'https://generic.invalid/one')
  await manager.create('sibling', 'https://generic.invalid/two', 'workspace')
  const sibling = children.find(view => view.webContents.getURL() === 'https://generic.invalid/two')
  if (options.nativeVisible !== false) manager.setBounds('browser-one', { x: 0, y: 0, width: 500, height: 400 })
  const siblingBefore = { scripts: [...sibling.webContents.scripts], commands: [...sibling.webContents.commands] }
  const register = (id: string, visible = true) => manager.registerPresentation(window.webContents as never, frame as never, {
    browserId: 'browser-one', occurrence: { presentationId: id,
      location: { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId: 'region' } },
    geometry: visible ? { visible: true, bounds: { x: 20, y: 30, width: 500, height: 400 } } : { visible: false }
  }, { processId: frame.processId, frameToken: frame.frameToken })
  return { root, window, manager, journal, evidence, assets, contents: source.webContents, source, frame, register, sibling: sibling.webContents, siblingBefore, children, events }
}

describe('Browser control decoration through actual Main ownership and presentation callbacks', () => {
  it('reads nested display arguments and rejects an unrelated call with a feedback marker in its label', () => {
    const input = { active: true, ownerId: 'Owner )({})()', revision: 1, browserId: 'browser', navigationId: 'page', deadline: 1 }
    const script = buildBrowserControlFeedbackScript(input, DEFAULT_BROWSER_AGENT_CONTROL)
    expect(feedbackInvocation(script)).toMatchObject({ family: 'control', payload: { ...input, css: expect.any(String) } })
    expect(feedbackInvocation('(function(){})({"active":true,"label":"__agentMuxBrowserControlFeedback"})')).toBeUndefined()
  })
  it('decorates the first visible Return before any operation and reads saved preferences without starting work', async () => {
    let preferences = { ...DEFAULT_BROWSER_AGENT_CONTROL }
    const f = await managerFixture(() => preferences)
    const original = f.manager.target('browser-one')!, commands = [...f.contents.commands]
    expect(original.control).toMatchObject({ owner: 'human', activeOperationId: null })
    expect(controlPayloads(f.contents).filter(payload => payload.active)).toEqual([])

    const returned = await f.manager.returnControl('browser-one')
    expect(returned.control).toMatchObject({ owner: 'agent', activeOperationId: null })
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)).toMatchObject({
      browserId: 'browser-one', ownerId: expect.any(String), navigationId: original.navigationId, active: true
    }))
    const first = controlPayloads(f.contents).at(-1)
    expect(first.ownerId.length).toBeGreaterThan(0); expect(first.operationId).toBeUndefined()
    expect(returned.activity?.operation).toBeNull()
    expect(actionPayloads(f.contents)).toEqual([]); expect(f.contents.actions).toBe(0)
    expect(f.contents.commands).toEqual(commands)

    const count = controlPayloads(f.contents).length
    await f.manager.returnControl('browser-one')
    expect(controlPayloads(f.contents)).toHaveLength(count)
    preferences = { ...preferences, glowBlend: 'multiply', glowColor: '#cc3366', glowOpacity: 0.35 }
    f.manager.refreshAgentFeedback()
    await vi.waitFor(() => expect(controlPayloads(f.contents)).toHaveLength(count + 1))
    expect(controlPayloads(f.contents).at(-1)).toMatchObject({ browserId: 'browser-one', ownerId: first.ownerId,
      active: true, blend: 'multiply', css: expect.stringContaining('--amux-agent-color:#cc3366') })
    expect(f.manager.target('browser-one')).toMatchObject({ id: original.id, navigationId: original.navigationId,
      control: { owner: 'agent', activeOperationId: null } })
    expect(actionPayloads(f.contents)).toEqual([]); expect(f.contents.commands).toEqual(commands)
    expect(f.contents.isDestroyed()).toBe(false)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
    expect(f.sibling.focusCalls).toBe(0)
  })

  it('uses the first visible passive lease while native is hidden and reconciles mirror removal, remount and explicit handoff', async () => {
    const f = await managerFixture(undefined, { nativeVisible: false })
    const original = f.manager.target('browser-one')!, commands = [...f.contents.commands]
    await f.manager.returnControl('browser-one')
    const hidden = f.register('initial-hidden', false)
    expect(controlPayloads(f.contents).filter(payload => payload.active)).toEqual([])
    expect(f.source.getVisible()).toBe(false); expect(f.manager.nativeOwner('browser-one')).toBeUndefined()

    f.manager.updatePresentation(f.window.webContents as never, f.frame as never, hidden.leaseId,
      { visible: true, bounds: { x: 20, y: 30, width: 500, height: 400 } })
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)?.active).toBe(true))
    const ownerId = controlPayloads(f.contents).at(-1).ownerId
    expect(ownerId).toEqual(expect.any(String))
    expect(await f.manager.activatePresentation(f.window.webContents as never, f.frame as never, hidden.leaseId,
      { kind: 'select', focus: 'preserve' })).toMatchObject({ outcome: 'input-unconfirmed', reason: 'agent-control-active' })
    expect(f.manager.nativeOwner('browser-one')).toBeUndefined(); expect(f.source.getVisible()).toBe(false)

    const other = f.register('other-visible')
    const activeStart = controlPayloads(f.contents).length
    f.manager.updatePresentation(f.window.webContents as never, f.frame as never, hidden.leaseId, { visible: false })
    f.manager.setBounds('browser-one', null)
    expect(controlPayloads(f.contents).slice(activeStart).some(payload => !payload.active)).toBe(false)
    expect(controlPayloads(f.contents).at(-1)).toMatchObject({ ownerId, active: true })

    f.manager.removePresentation(f.window.webContents as never, f.frame as never, other.leaseId)
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)).toMatchObject({ ownerId, active: false }))
    expect(f.manager.target('browser-one')?.control).toMatchObject({ owner: 'agent', activeOperationId: null })
    f.manager.removePresentation(f.window.webContents as never, f.frame as never, hidden.leaseId)
    const remounted = f.register('remounted-visible')
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)).toMatchObject({ ownerId, active: true }))
    f.manager.takeControl('browser-one')
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)).toMatchObject({ ownerId, active: false }))
    expect(f.manager.target('browser-one')?.control).toMatchObject({ owner: 'human', activeOperationId: null })
    await f.manager.returnControl('browser-one')
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)).toMatchObject({ ownerId, active: true }))
    expect(f.manager.target('browser-one')).toMatchObject({ id: original.id, navigationId: original.navigationId,
      control: { owner: 'agent', activeOperationId: null } })
    expect(actionPayloads(f.contents)).toEqual([]); expect(f.contents.actions).toBe(0)
    expect(f.contents.commands).toEqual(commands); expect(f.contents.isDestroyed()).toBe(false)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
    expect(f.sibling.focusCalls).toBe(0)
    f.manager.removePresentation(f.window.webContents as never, f.frame as never, remounted.leaseId)
  })

  it.each(['failed', 'cancelled'] as const)('retains the original view decoration after a %s Profile candidate and a fresh Return', async outcome => {
    const f = await managerFixture()
    await f.manager.returnControl('browser-one')
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)?.active).toBe(true))
    const ownerId = controlPayloads(f.contents).at(-1).ownerId
    f.manager.takeControl('browser-one')
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)?.active).toBe(false))

    let candidate: any, finish!: () => void, fail!: (error: Error) => void
    native.nextLoadURL = async contents => {
      candidate = contents
      await new Promise<void>((resolve, reject) => { finish = resolve; fail = reject })
    }
    const switching = f.manager.switchProfile('browser-one', 'replacement-profile').catch(error => error as Error)
    await vi.waitFor(() => expect(candidate).toBeDefined())
    expect(f.manager.nativeOwner('browser-one')?.view).toBe(f.source)
    expect(controlPayloads(candidate).filter(payload => payload.active)).toEqual([])
    if (outcome === 'failed') fail(new Error('Candidate document load failed'))
    else await f.manager.navigate('browser-one', 'https://generic.invalid/after-cancel')
    const rejected = await switching
    expect(rejected).toBeInstanceOf(Error)
    expect((rejected as Error).message).toContain(outcome === 'failed' ? 'Candidate document load failed' : 'superseded by navigation')
    expect(candidate.isDestroyed()).toBe(true); expect(f.contents.isDestroyed()).toBe(false)
    expect(f.manager.nativeOwner('browser-one')?.view).toBe(f.source)

    const returned = await f.manager.returnControl('browser-one')
    expect(returned).toMatchObject({ profileId: 'default', control: { owner: 'agent', activeOperationId: null } })
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)).toMatchObject({
      browserId: 'browser-one', ownerId, navigationId: returned.navigationId, active: true
    }))
    const active = controlPayloads(f.contents).at(-1), count = controlPayloads(f.contents).length
    if (outcome === 'cancelled') { finish(); await Promise.resolve(); await Promise.resolve() }
    candidate.emit('dom-ready'); candidate.emit('did-stop-loading')
    expect(controlPayloads(f.contents)).toHaveLength(count)
    expect(controlPayloads(f.contents).at(-1)).toBe(active)
    expect(controlPayloads(candidate).filter(payload => payload.active)).toEqual([])
    expect(actionPayloads(f.contents)).toEqual([]); expect(f.contents.actions).toBe(0)
    expect(f.manager.target('browser-one')?.control?.owner).toBe('agent')
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })

  it('publishes the replacement view only after Profile commit and fences late original-view callbacks', async () => {
    const f = await managerFixture()
    await f.manager.returnControl('browser-one')
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)?.active).toBe(true))
    const originalOwnerId = controlPayloads(f.contents).at(-1).ownerId
    f.manager.takeControl('browser-one')
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)?.active).toBe(false))

    let candidate: any, finish!: () => void
    native.nextLoadURL = async contents => {
      candidate = contents
      await new Promise<void>(resolve => { finish = resolve })
    }
    native.deferredCloseId = f.contents.id
    const switching = f.manager.switchProfile('browser-one', 'replacement-profile')
    await vi.waitFor(() => expect(candidate).toBeDefined())
    expect(f.manager.nativeOwner('browser-one')?.view).toBe(f.source)
    expect(controlPayloads(candidate).filter(payload => payload.active)).toEqual([])
    finish()
    const switched = await switching
    expect(switched.profileId).toBe('replacement-profile')
    expect(f.manager.nativeOwner('browser-one')?.view.webContents).toBe(candidate)
    expect(f.contents.isDestroyed()).toBe(false) // The original cleanup callback is deliberately still outstanding.
    expect(controlPayloads(candidate).filter(payload => payload.active)).toEqual([])

    await f.manager.returnControl('browser-one')
    await vi.waitFor(() => expect(controlPayloads(candidate).at(-1)).toMatchObject({
      browserId: 'browser-one', navigationId: switched.navigationId, active: true
    }))
    const active = controlPayloads(candidate).at(-1), count = controlPayloads(candidate).length
    expect(active.ownerId).toEqual(expect.any(String)); expect(active.ownerId).not.toBe(originalOwnerId)
    f.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'https://generic.invalid/late-old-document' })
    f.contents.emit('dom-ready'); f.contents.emit('did-stop-loading'); f.contents.finishClose()
    await Promise.resolve(); await Promise.resolve()
    expect(controlPayloads(candidate)).toHaveLength(count)
    expect(controlPayloads(candidate).at(-1)).toBe(active)
    expect(controlPayloads(f.contents).at(-1)).toMatchObject({ ownerId: originalOwnerId, active: false })
    expect(await f.manager.returnControl('browser-one')).toMatchObject({ profileId: 'replacement-profile', navigationId: switched.navigationId,
      control: { owner: 'agent', activeOperationId: null } })
    expect(candidate.isDestroyed()).toBe(false); expect(actionPayloads(candidate)).toEqual([]); expect(candidate.actions).toBe(0)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })
})

describe('control decoration availability through actual Main callbacks', () => {
  const notice = 'Browser control feedback could not be displayed.'

  it('preserves both the uncertain Agent association and action display warning on the original operation', async () => {
    const f = await managerFixture(undefined, { agentUnavailable: true })
    native.displayThrows = true
    const report = await f.manager.runScript('browser-one', 'healthy action while Core and display are unavailable')
    expect(report.outcome.kind).toBe('completed')
    expect(f.contents.input.presses).toHaveLength(1)
    for (const warning of [report.runOperation?.warning, currentBrowser(f).activity.warning]) {
      expect(warning).toContain('retirement could not be confirmed')
      expect(warning).toContain('Browser action feedback could not be displayed')
    }
  })

  it('restores a Return-only failure notice after real operation activity replacements without blocking the action or flooding updates', async () => {
    const f = await managerFixture()
    const updates = () => f.events.filter(event => event.type === 'updated' && event.browser.id === 'browser-one')
    const current = () => updates().at(-1).browser
    native.controlDisplayFails = true
    await f.manager.returnControl('browser-one')
    await vi.waitFor(() => expect(current().activity.warning).toContain(notice))
    expect(current().activity.operation).toBeNull()

    const start = updates().length
    const report = await f.manager.runScript('browser-one', 'healthy action while control decoration is unavailable')
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(1); expect(f.contents.feedbackCalls).toBe(1)
    await vi.waitFor(() => {
      expect(current().activity.operation.phase).toBe('completed')
      expect(current().activity.warning).toContain(notice)
    })
    expect(updates().slice(start).some(event => event.browser.activity.operation?.phase === 'running' && event.browser.activity.warning?.includes(notice))).toBe(true)
    expect(current().activity.warning.split(notice)).toHaveLength(2)
    expect(report.runOperation?.warning ?? '').not.toContain(notice)
    expect(f.manager.target('browser-one')).toMatchObject({ status: 'ready', control: { owner: 'agent', activeOperationId: null, inputIsolation: 'isolated' } })
    expect(f.contents.isDestroyed()).toBe(false); expect(f.contents.attached).toBe(false)

    await new Promise<void>(resolve => setImmediate(resolve))
    const beforeUpdates = updates().length, beforeDisplays = controlPayloads(f.contents).length
    for (let attempt = 0; attempt < 3; attempt++) {
      f.manager.refreshAgentFeedback()
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    expect(controlPayloads(f.contents).length - beforeDisplays).toBe(3)
    expect(updates()).toHaveLength(beforeUpdates)
    expect(current().activity.warning.split(notice)).toHaveLength(2)

    native.controlDisplayFails = false
    f.manager.refreshAgentFeedback()
    await vi.waitFor(() => expect(current().activity.warning ?? '').not.toContain(notice))
    expect(f.manager.target('browser-one')?.control?.owner).toBe('agent')
    expect(f.contents.actions).toBe(1)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })

  it('merges control failure with the actual action service warning and clears only its recovered contribution', async () => {
    const f = await managerFixture()
    const current = () => f.events.filter(event => event.type === 'updated' && event.browser.id === 'browser-one').at(-1).browser
    native.controlDisplayFails = true; native.displayThrows = true
    const report = await f.manager.runScript('browser-one', 'healthy action with independent display failures')
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(1)
    const historyWarning = report.runOperation?.warning
    expect(historyWarning).toContain('Browser action feedback could not be displayed')
    await vi.waitFor(() => {
      expect(current().activity.warning).toContain(historyWarning)
      expect(current().activity.warning).toContain(notice)
    })
    expect(current().activity.warning.split(notice)).toHaveLength(2)
    native.controlDisplayFails = false; native.displayThrows = false
    f.manager.refreshAgentFeedback()
    await vi.waitFor(() => expect(current().activity.warning).toBe(historyWarning))
    expect(report.runOperation?.warning).toBe(historyWarning)
    expect(current().activity.operation.warning).toBe(historyWarning)
    expect(f.manager.target('browser-one')).toMatchObject({ status: 'ready', control: { owner: 'agent', activeOperationId: null } })
    expect(f.contents.actions).toBe(1); expect(f.contents.isDestroyed()).toBe(false)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })

  it.each([true, false])('ignores a late old-view availability=%s result after Profile commit', async staleAvailable => {
    const f = await managerFixture()
    await f.manager.returnControl('browser-one')
    await vi.waitFor(() => expect(controlPayloads(f.contents).at(-1)?.active).toBe(true))
    const pending: Array<() => void> = []
    const execute = f.contents.executeJavaScriptInIsolatedWorld.bind(f.contents)
    f.contents.executeJavaScriptInIsolatedWorld = (world: number, scripts: Array<{ code: string }>) => {
      const result = execute(world, scripts)
      if (!scripts.some(script => script.code.includes('__agentMuxBrowserControlFeedback')) || controlPayloads(f.contents).at(-1)?.active !== false) return result
      return new Promise((resolve, reject) => pending.push(() => staleAvailable ? resolve(true) : reject(new Error('Late old-view clear failure'))))
    }
    native.deferredCloseId = f.contents.id
    f.manager.takeControl('browser-one')
    const switched = await f.manager.switchProfile('browser-one', 'replacement-profile')
    const replacement = f.manager.nativeOwner('browser-one')!.view.webContents as any
    expect(replacement).not.toBe(f.contents); expect(pending.length).toBeGreaterThan(0)
    native.controlDisplayFails = staleAvailable
    await f.manager.returnControl('browser-one')
    const updates = () => f.events.filter(event => event.type === 'updated' && event.browser.id === 'browser-one')
    const current = () => updates().at(-1).browser
    await vi.waitFor(() => {
      expect(controlPayloads(replacement).at(-1)?.active).toBe(true)
      if (staleAvailable) expect(current().activity.warning).toContain(notice)
      else expect(current().activity.warning ?? '').not.toContain(notice)
    })
    await new Promise<void>(resolve => setImmediate(resolve))
    const warning = current().activity.warning, count = updates().length
    pending.forEach(finish => finish())
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(updates()).toHaveLength(count); expect(current().activity.warning).toBe(warning)
    expect(current()).toMatchObject({ navigationId: switched.navigationId, profileId: 'replacement-profile',
      control: { owner: 'agent', activeOperationId: null } })
    expect(f.manager.nativeOwner('browser-one')?.view.webContents).toBe(replacement)
    expect(replacement.isDestroyed()).toBe(false)
    f.contents.finishClose()
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })
})

describe('actual dispatcher action feedback consumer', () => {
  it('passes the resolved node/sender after the original scroll and rechecks control after asynchronous display', async () => {
    const order: string[] = [], recorded: unknown[] = [], notes: string[] = []; let human = false
    const main = async (name: string) => {
      if (name === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'loaded' }, childFrames: [{ frame: { id: 'child', parentId: 'main', loaderId: 'child-loaded' } }] } }
      if (name === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: '1', backendDOMNodeId: 10, frameId: 'main', role: { value: 'button' }, name: { value: 'Main' }, childIds: [] }] }
      return {}
    }
    const child = async (name: string, params?: any) => {
      if (name === 'Page.getFrameTree') return { frameTree: { frame: { id: 'child', parentId: 'main', loaderId: 'child-loaded' } } }
      if (name === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: '2', backendDOMNodeId: 22, frameId: 'child', role: { value: 'button' }, name: { value: 'Child' }, childIds: [] }] }
      if (name === 'DOM.resolveNode') { expect(params.backendNodeId).toBe(22); order.push('resolve-child'); return { object: { objectId: 'actual-child' } } }
      if (name === 'Runtime.callFunctionOn') { order.push(params.functionDeclaration.includes('scrollIntoView') ? 'scroll' : 'action'); return { result: { value: null } } }
      return {}
    }
    const dispatch = createBrowserPageDispatch({ session: { sendCommand: main, frames: new Map([['child-session', child]]), frameDiscoveryFailure: null } as never,
      pageInfo: () => ({ url: 'https://generic.invalid', title: 'Page', navigationId: 'nav' }), gotoUrl: async () => {}, captureScreenshot: async () => null,
      readLedger: async () => ({ url: 'https://generic.invalid', entries: [{ ref: '@e7', role: 'button', name: 'Child', nth: 1 }] }), writeLedger: async () => {}, note: text => notes.push(text), recordTarget: value => recorded.push(value), beforeAction: () => { order.push('guard'); if (human) throw new Error('Human control') },
      actionFeedback: async (node, send) => { order.push('feedback'); expect(node).toMatchObject({ backendNodeId: 22, frameId: 'child', sessionId: 'child-session' }); expect(send).toBe(child); expect(node.ref).not.toBe('@e7'); human = true } })
    const snapshot = await dispatch('snapshot', []) as any
    expect(snapshot.nodes.length).toBeGreaterThan(0)
    const node = snapshot.nodes.find((n: any) => n.backendNodeId === 22); expect(node).toBeDefined()
    await expect(dispatch('click', ['@e7'])).rejects.toThrow('Human control')
    expect(notes).toHaveLength(1); expect(recorded).toEqual([{ role: 'button', name: 'Child', ordinal: 1, count: 1 }])
    expect(order).toEqual(['resolve-child', 'guard', 'scroll', 'guard', 'feedback', 'guard'])
  })
})
describe('actual resolved document and sender after display', () => {
  it.each(['navigation', 'sender'])('%s change during feedback rejects only the undispatched current action', async (changed) => {
    let navigationId = 'document-one', actions = 0, feedbackCalls = 0
    const child = async (method: string, params?: any) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'child', parentId: 'main', loaderId: 'child-document' } } }
      if (method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: 'child-button', backendDOMNodeId: 22, frameId: 'child', role: { value: 'button' }, name: { value: 'Child' }, childIds: [] }] }
      if (method === 'DOM.resolveNode') return { object: { objectId: 'actual-child' } }
      return { result: { value: null } }
    }
    // A native press goes to the top-level session; it is the click reaching the page.
    const main = async (method: string, params?: any) => method === 'Input.dispatchMouseEvent' ? (params.type === 'mousePressed' && actions++, {}) : method === 'Page.getFrameTree'
      ? { frameTree: { frame: { id: 'main', loaderId: 'document-one' }, childFrames: [{ frame: { id: 'child', parentId: 'main', loaderId: 'child-document' } }] } }
      : method === 'Accessibility.getFullAXTree' ? { nodes: [{ nodeId: 'main', backendDOMNodeId: 10, frameId: 'main', role: { value: 'button' }, name: { value: 'Continue' }, childIds: [] }] } : {}
    const frames = new Map([['child-session', child]])
    const dispatch = createBrowserPageDispatch({ session: { sendCommand: main, frames, frameDiscoveryFailure: null } as never,
      pageInfo: () => ({ url: 'https://generic.invalid', title: 'Page', navigationId }), gotoUrl: async () => {}, captureScreenshot: async () => null,
      readLedger: async () => null, writeLedger: async () => {}, note() {}, beforeAction() {}, actionFeedback: async (node, send) => {
        feedbackCalls++; expect(node.backendNodeId).toBe(22); expect(send).toBe(child)
        await Promise.resolve()
        if (changed === 'navigation') navigationId = 'document-two'
        else frames.delete('child-session')
      } })
    const snapshot = await dispatch('snapshot', []) as any
    expect(snapshot.nodes.length).toBeGreaterThan(0)
    const node = snapshot.nodes.find((node: any) => node.backendNodeId === 22); expect(node).toBeDefined()
    await expect(dispatch('click', [node.ref])).rejects.toMatchObject({ name: 'BrowserLocalRecoveryFailure', fact: { kind: 'locator-changed', effects: 'not-dispatched' } })
    expect(feedbackCalls).toBe(1); expect(actions).toBe(0)
    // The existing observation entry remains usable; no Browser or Agent lifecycle is closed.
    const next = await dispatch('snapshot', []) as any
    expect(next.nodes.length).toBeGreaterThan(0); expect(next.navigationId).toBe(navigationId)
  })
})
const currentBrowser = (f: { events: any[] }) => f.events.filter(event => event.type === 'updated' && event.browser.id === 'browser-one').at(-1)!.browser
async function noticeTask(f: Awaited<ReturnType<typeof managerFixture>>) {
  const url = 'https://generic.invalid/one'
  const imported = await importTaskRecording(f.assets!, { id: 'notice-recording', browserId: 'browser-one', navigationId: 'recorded-document', url,
    status: 'stopped', revision: 1, startedAt: 1, updatedAt: 2, steps: [] })
  const edited = await f.assets!.edit(imported.id, imported.revision, { ...imported.draft, steps: [
    { id: 'current-click', kind: 'click', url, reviewed: true, target: { role: 'button', name: 'Continue', ordinal: 1, count: 1 } },
    { id: 'later-checkpoint', kind: 'checkpoint', url, reviewed: true }
  ], completion: { criteria: [{ kind: 'human-checkpoint', checkpointId: 'later-checkpoint' }] } })
  const asset = await f.assets!.saveVersion(edited.id, edited.revision)
  return () => f.manager.runTaskAsset({ browserId: 'browser-one', assetId: asset.id, version: 1, parameters: {} })
}

describe('actual BrowserViewManager consumer', () => {
  it('publishes actual ref-healing notes while the operation is still running', async () => {
    const f = await managerFixture()
    await f.manager.runScript('browser-one', 'record the prior ref')
    native.mode = 'prior-ref'
    let observed = false
    native.onAfterAction = async () => {
      const current = currentBrowser(f)
      expect(current.activity.operation.phase).toBe('running')
      expect(current.activity.warning).toBe(current.activity.operation.warning)
      expect(current.activity.warning.length).toBeGreaterThan(0)
      observed = true
    }
    expect((await f.manager.runScript('browser-one', 'use the original prior ref')).outcome.kind).toBe('indeterminate')
    expect(observed).toBe(true); expect(f.contents.actions).toBe(2)
  })

  it('publishes one evidence-storage notice during the live program despite repeated capture failures', async () => {
    const f = await managerFixture(undefined, { evidence: true })
    vi.spyOn(f.evidence!, 'write').mockRejectedValue(new Error('Controlled optional evidence storage failure'))
    native.onAfterAction = async () => {
      await native.observe!()
      const current = currentBrowser(f)
      expect(current.activity.operation.phase).toBe('running')
      expect(current.activity.warning).toContain('Step evidence could not be saved')
      expect(current.activity.warning.match(/Step evidence could not be saved/gu)).toHaveLength(1)
    }
    const report = await f.manager.runScript('browser-one', 'observe and act with unavailable evidence')
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(1)
    expect(currentBrowser(f).activity.warning).toContain('Step evidence could not be saved')
    expect(f.evidence!.write).toHaveBeenCalledTimes(2)
  })

  it('publishes local recovery and repeated completion-recording failure notices on the current original operation', async () => {
    const f = await managerFixture(undefined, { journal: true, evidence: true, assets: true })
    const run = await noticeTask(f); native.failResolves = 1
    const report = await run()
    const runningWarnings = f.events.filter(event => event.type === 'updated' && event.browser.id === 'browser-one' && event.browser.activity.operation?.phase === 'running')
      .map(event => event.browser.activity.warning).filter(Boolean)
    expect(runningWarnings, JSON.stringify(runningWarnings)).toContain('The recovery snapshot is incomplete. Inspect the page and its unavailable frames before retrying.')
    expect(report.status).toBe('failed'); expect(f.contents.actions).toBe(0)
    const operationId = report.operationIds[0]!
    vi.spyOn(Reflect.get(f.journal!, 'saveStore'), 'save').mockRejectedValue(new Error('Controlled completion recording failure'))
    const first = await f.manager.verifyOutcome('browser-one', operationId)
    expect(first.warning).toContain('The result was checked but could not be saved')
    await f.manager.verifyOutcome('browser-one', operationId)
    expect(currentBrowser(f).activity.warning).toContain(first.warning)
    expect(currentBrowser(f).activity.warning.match(/The result was checked but could not be saved/gu)).toHaveLength(1)
    expect((await f.manager.getOperation(operationId))?.outcome?.evaluation?.warning).toBe(first.warning)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands)
  })

  it('keeps completion registration storage failure visible before task script dispatch', async () => {
    const f = await managerFixture(undefined, { journal: true, evidence: true, assets: true })
    const run = await noticeTask(f), register = f.journal!.registerOutcome.bind(f.journal!)
    vi.spyOn(f.journal!, 'registerOutcome').mockImplementation(async (...args) => {
      const save = vi.spyOn(Reflect.get(f.journal!, 'saveStore'), 'save').mockRejectedValueOnce(new Error('Controlled declaration storage failure'))
      try { return await register(...args) } finally { save.mockRestore() }
    })
    let observed = false
    native.onAfterAction = async () => {
      expect(currentBrowser(f).activity.operation.phase).toBe('running')
      expect(currentBrowser(f).activity.warning).toContain('Completion recording is unavailable')
      observed = true
    }
    await run()
    expect(observed).toBe(true); expect(f.contents.actions).toBe(1)
  })

  it('keeps failed preparation current through a fresh program preparing, then clears only the recovered notice and retains history', async () => {
    const f = await managerFixture(undefined, { journal: true })
    native.nextLoadURL = async () => { throw new Error('Controlled native shield preparation failure') }
    const original = await f.manager.runScript('browser-one', 'first preparation fails', undefined, undefined, 'isolation-prepare-original')
    expect(original.outcome.kind).toBe('completed')
    expect(currentBrowser(f)).toMatchObject({ control: { owner: 'agent', inputIsolation: 'unconfirmed' },
      activity: { warning: expect.stringContaining('Native Browser input isolation is unconfirmed') } })
    const history = await f.manager.getOperation(original.runOperation.id)
    expect(history?.warning).toContain('Native input isolation was unconfirmed during this operation.')
    expect(currentBrowser(f).activity.warning).toContain('submit a fresh Agent program')

    let finish!: () => void, entered = false
    native.nextLoadURL = async () => { entered = true; await new Promise<void>(resolve => { finish = resolve }) }
    native.mode = 'held-wait'
    native.onWaiting = async () => {
      const current = currentBrowser(f)!
      expect(current.control).toMatchObject({ owner: 'agent', inputIsolation: 'isolated' })
      expect(current.activity.warning ?? '').not.toContain('Native Browser input isolation is unconfirmed')
    }
    const next = f.manager.runScript('browser-one', 'fresh program retries without a human handoff', undefined, undefined, 'isolation-prepare-fresh')
    await vi.waitFor(() => expect(entered).toBe(true))
    expect(currentBrowser(f)).toMatchObject({ control: { owner: 'agent', inputIsolation: 'preparing' },
      activity: { warning: expect.stringContaining('Native Browser input isolation is unconfirmed') } })
    finish()
    expect((await next).outcome.kind).toBe('completed')
    expect(currentBrowser(f)?.activity.warning ?? '').not.toContain('Native Browser input isolation is unconfirmed')
    expect((await f.journal!.get(original.runOperation.id))?.warning).toBe(history?.warning)
    expect(original.runOperation.warning).toBe(history?.warning)
    expect(f.contents.isDestroyed()).toBe(false); expect(f.contents.actions).toBe(1)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })

  it('persists the original isolation incident before a failed program replaces its outcome warning', async () => {
    const f = await managerFixture(undefined, { journal: true })
    native.nextLoadURL = async () => { throw new Error('Controlled native shield preparation failure') }
    native.mode = 'unsupported-page-method'
    const report = await f.manager.runScript('browser-one', 'worker reports a separate script failure', undefined, undefined, 'isolation-before-failed-finish')
    expect(report.outcome.kind).toBe('script-failed')
    expect(currentBrowser(f).control.inputIsolation).toBe('unconfirmed')
    expect(currentBrowser(f).activity.warning).toContain('Native Browser input isolation is unconfirmed')
    const stored = await f.journal!.get(report.runOperation.id)
    expect(stored?.phase).toBe('failed')
    expect(stored?.warning).toContain('Native input isolation was unconfirmed during this operation.')
    expect(stored?.warning).toContain('unsupported-page-method')
    expect(stored?.warning).not.toContain('is unconfirmed')
    expect(f.contents.isDestroyed()).toBe(false)
  })

  it('clears a failed native surface after explicit handoff without reviving its warning at the same operation completion', async () => {
    const f = await managerFixture(undefined, { journal: true })
    native.mode = 'held-wait'
    native.onWaiting = async () => {
      const shield = f.manager.nativeOwner('browser-one')!.inputShield!
      shield.webContents.emit('render-process-gone')
      const failed = currentBrowser(f)!
      expect(failed.control).toMatchObject({ owner: 'agent', inputIsolation: 'unconfirmed' })
      expect(failed.activity.warning).toContain('Native Browser input isolation is unconfirmed')
      const entry = Reflect.get(f.manager, 'entries').get('browser-one')
      entry.activity.warning += '\nOther current storage notice.'
      f.manager.takeControl('browser-one')
      expect(currentBrowser(f)).toMatchObject({ control: { owner: 'human', inputIsolation: 'inactive' } })
      expect(currentBrowser(f)?.activity.warning ?? '').not.toContain('Native Browser input isolation is unconfirmed')
      await f.manager.returnControl('browser-one')
      await vi.waitFor(() => expect(currentBrowser(f)?.control?.inputIsolation).toBe('isolated'))
      expect(currentBrowser(f)?.activity.warning ?? '').not.toContain('Native Browser input isolation is unconfirmed')
    }
    const report = await f.manager.runScript('browser-one', 'native surface fails while worker waits', undefined, undefined, 'isolation-native-failure')
    expect(report.outcome.kind).toBe('stopped')
    expect(report.runOperation.warning).toContain('Native input isolation was unconfirmed during this operation.')
    expect((await f.manager.getOperation(report.runOperation.id))?.warning).toContain('Native input isolation was unconfirmed during this operation.')
    expect((await f.journal!.get(report.runOperation.id))?.warning).toContain('Native input isolation was unconfirmed during this operation.')
    expect(currentBrowser(f)?.control).toMatchObject({ owner: 'agent', inputIsolation: 'isolated' })
    expect(currentBrowser(f)?.activity.warning ?? '').not.toContain('Native Browser input isolation is unconfirmed')
    expect(currentBrowser(f)?.activity.warning ?? '').not.toContain('Native input isolation was unconfirmed during this operation.')
    expect(currentBrowser(f)?.activity.warning).toContain('Other current storage notice.')
    expect(f.contents.isDestroyed()).toBe(false); expect(f.sibling.commands).toEqual(f.siblingBefore.commands)
  })

  it('retains unknown cleanup until the exact late release confirms human input inactive, preserving other notices', async () => {
    const f = await managerFixture(); native.mode = 'held-wait'
    let shield: any
    native.onWaiting = async () => {
      shield = f.manager.nativeOwner('browser-one')!.inputShield!
      native.deferredCloseId = shield.webContents.id
      shield.webContents.emit('render-process-gone')
    }
    const report = await f.manager.runScript('browser-one', 'late original native release', undefined, undefined, 'isolation-late-release')
    const entry = Reflect.get(f.manager, 'entries').get('browser-one')
    entry.activity.warning += '\nOther current storage notice.'
    f.manager.takeControl('browser-one')
    expect(currentBrowser(f)?.control).toMatchObject({ owner: 'human', inputIsolation: 'unconfirmed' })
    expect(currentBrowser(f)?.activity.warning).toContain('Native Browser input isolation is unconfirmed')
    expect(currentBrowser(f)?.activity.warning).toContain('Other current storage notice.')
    shield.webContents.finishClose()
    await vi.waitFor(() => expect(currentBrowser(f)?.control?.inputIsolation).toBe('inactive'))
    expect(currentBrowser(f)?.activity.warning ?? '').not.toContain('Native Browser input isolation is unconfirmed')
    expect(currentBrowser(f)?.activity.warning).toContain('Other current storage notice.')
    expect(report.runOperation.warning).toContain('Native input isolation was unconfirmed during this operation.')
    expect(currentBrowser(f)?.activity.warning ?? '').not.toContain('could not be fully released')
    expect(report.runOperation.warning ?? '').not.toContain('could not be fully released')
    expect(f.contents.isDestroyed()).toBe(false)
  })

  it('does not let a timed-out old preparation clear the newer exact surface failure', async () => {
    const f = await managerFixture(undefined, { journal: true })
    let finishOld!: () => void, oldContents: any
    native.nextLoadURL = async contents => {
      oldContents = contents
      await new Promise<void>(resolve => { finishOld = resolve })
    }
    const original = await f.manager.runScript('browser-one', 'held native preparation exceeds its existing budget', undefined, undefined, 'isolation-timeout-original')
    expect(original.outcome.kind).toBe('completed')
    expect(currentBrowser(f).control.inputIsolation).toBe('unconfirmed')
    expect(oldContents.isDestroyed()).toBe(true)
    native.mode = 'held-wait'
    native.onWaiting = async () => {
      const currentShield = f.manager.nativeOwner('browser-one')!.inputShield!
      expect(currentShield.webContents).not.toBe(oldContents)
      currentShield.webContents.emit('render-process-gone')
      expect(currentBrowser(f).activity.warning).toContain('Native Browser input isolation is unconfirmed')
      const before = structuredClone(currentBrowser(f))
      finishOld(); await Promise.resolve(); await Promise.resolve()
      expect(currentBrowser(f).control).toEqual(before.control)
      expect(currentBrowser(f).activity.warning).toBe(before.activity.warning)
      expect(currentBrowser(f).activity.operation.id).toBe('isolation-timeout-new')
    }
    const next = await f.manager.runScript('browser-one', 'new exact surface independently fails', undefined, undefined, 'isolation-timeout-new')
    expect(next.outcome.kind).toBe('completed')
    expect(currentBrowser(f).control.inputIsolation).toBe('unconfirmed')
    expect(currentBrowser(f).activity.warning).toContain('Native Browser input isolation is unconfirmed')
    expect((await f.journal!.get(original.runOperation.id))?.warning).toBe(original.runOperation.warning)
    expect(f.contents.isDestroyed()).toBe(false); expect(f.sibling.commands).toEqual(f.siblingBefore.commands)
  })

  it.each(['completed', 'takeover'])('clears only its confirmed cleanup notice after delayed native destruction following %s', async ending => {
    const f = await managerFixture(); native.mode = 'held-wait'
    const operationId = 'delayed-close-' + ending
    let shield: any
    native.onWaiting = async () => {
      shield = f.manager.nativeOwner('browser-one')!.inputShield
      native.deferredCloseId = shield.webContents.id
      if (ending === 'takeover') f.manager.takeControl('browser-one')
    }
    const report = await f.manager.runScript('browser-one', 'actual worker with delayed native close', undefined, undefined, operationId)
    expect(report.outcome.kind).toBe(ending === 'completed' ? 'completed' : 'stopped')
    if (ending === 'completed') f.manager.takeControl('browser-one')
    expect(f.manager.target('browser-one')?.control?.inputIsolation).toBe('unconfirmed')
    expect(f.manager.target('browser-one')?.status).toBe('ready'); expect(f.contents.isDestroyed()).toBe(false)
    expect(report.runOperation?.warning?.match(/could not be fully released/gu)).toHaveLength(1)
    expect(f.manager.nativeOwner('browser-one')?.inputShield).toBeUndefined()
    expect(Reflect.get(f.manager, 'entries').get('browser-one').inputShield.view).toBe(shield)
    expect(f.children).not.toContain(shield)
    shield.webContents.finishClose()
    await Promise.resolve(); await Promise.resolve()
    expect(f.manager.nativeOwner('browser-one')?.inputShield).toBeUndefined()
    expect(f.manager.target('browser-one')?.control?.inputIsolation).toBe('inactive')
    expect(f.events.at(-1).browser.activity.warning ?? '').not.toContain('could not be fully released')
    expect(report.runOperation?.warning ?? '').not.toContain('could not be fully released')
    if (ending === 'takeover') expect(report.runOperation?.warning).toContain('stopped explicitly')
    else expect(report.runOperation?.warning).toBeUndefined()
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands)
  })
  it('keeps a newer operation notice when an older exact native surface finishes cleanup', async () => {
    const f = await managerFixture(); native.mode = 'held-wait'
    let shield: any
    native.onWaiting = async () => { shield = f.manager.nativeOwner('browser-one')!.inputShield; native.deferredCloseId = shield.webContents.id }
    const original = await f.manager.runScript('browser-one', 'original delayed native close', undefined, undefined, 'original-close')
    f.manager.takeControl('browser-one'); await f.manager.returnControl('browser-one')
    expect(original.runOperation?.warning).toContain('could not be fully released')
    native.onWaiting = async () => {
      const before = f.events.at(-1).browser.activity.operation
      expect(before.id).toBe('new-operation')
      expect(before.warning).toContain('Native input isolation was unconfirmed during this operation.')
      shield.webContents.finishClose(); await Promise.resolve(); await Promise.resolve()
      const after = f.events.at(-1).browser.activity.operation
      expect(after.id).toBe('new-operation'); expect(after.warning).toContain('Native input isolation was unconfirmed during this operation.')
    }
    const next = await f.manager.runScript('browser-one', 'new healthy program with retained input observation', undefined, undefined, 'new-operation')
    expect(next.outcome.kind).toBe('completed'); expect(next.runOperation?.warning).toContain('Native input isolation was unconfirmed during this operation.')
    expect(original.runOperation?.warning).toContain('Native input isolation was unconfirmed during this operation.')
  })
  it('consumes the saved pointer preferences and dispatch acknowledgement through the original target callback', async () => {
    const preferences = { ...DEFAULT_BROWSER_AGENT_CONTROL, pointerDurationMs: 530, clickRadius: 33, glowColor: '#3366cc' }
    const f = await managerFixture(() => preferences)
    const report = await f.manager.runScript('browser-one', 'actual worker double', { id: 'agent', name: 'Actual Agent' })
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(1)
    const target = f.contents.feedbackPayloads[0]
    expect(target.moveMs).toBe(530); expect(target.preferences).toEqual(preferences)
    expect(target.css).toContain('--amux-agent-color:#3366cc')
    const click = f.contents.documentPayloads.find((payload: any) => payload.phase === 'click')
    expect(click).toMatchObject({ operationId: report.runOperation?.id, token: target.token, navigationId: target.navigationId, method: 'click', preferences })
    native.mode = 'hover'
    await f.manager.runScript('browser-one', 'actual worker double')
    expect(f.contents.documentPayloads.filter((payload: any) => payload.phase === 'click')).toHaveLength(1)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands)
  })
  it('updates the original target until program end, then refreshes and clears through the page without the released debugger', async () => {
    let preferences = { ...DEFAULT_BROWSER_AGENT_CONTROL }
    const f = await managerFixture(() => preferences)
    native.onAfterAction = async () => {
      preferences = { ...preferences, showCursor: false }
      f.manager.refreshAgentFeedback()
    }
    const report = await f.manager.runScript('browser-one', 'refresh a completed action before and after program end', undefined, undefined, 'display-refresh')
    expect(report.outcome.kind).toBe('completed')
    const target = f.contents.feedbackPayloads[0]
    const identity = { operationId: 'display-refresh', token: target.token, navigationId: target.navigationId }
    expect(f.contents.documentPayloads).toMatchObject([
      { ...identity, phase: 'click' }, { ...identity, phase: 'completed' },
      { ...identity, phase: 'preferences', preferences }
    ])
    expect(f.contents.attached).toBe(false)
    const commands = [...f.contents.commands], start = f.contents.displays.length
    preferences = { ...preferences, showCursor: true }
    f.manager.refreshAgentFeedback()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(actionPayloads(f.contents, start)).toMatchObject([{ ...identity, phase: 'preferences', preferences }])
    f.manager.setBounds('browser-one', null)
    await vi.waitFor(() => expect(actionPayloads(f.contents, start)).toMatchObject([
      { ...identity, phase: 'preferences' }, { ...identity, phase: 'clear', clearReason: 'invalidate' }
    ]))
    expect(currentBrowser(f).activity.warning ?? '').not.toContain('feedback could not be displayed')
    expect(f.contents.commands).toEqual(commands)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands)
  })
  it('connects visible run to feedback, clears busy at normal end and leaves the unrelated Browser untouched', async () => {
    const f = await managerFixture()
    const report = await f.manager.runScript('browser-one', 'actual worker double', { id: 'agent', name: 'Actual Agent' })
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(1); expect(f.contents.feedbackCalls).toBe(1)
    expect(f.contents.attached).toBe(false); expect(f.contents.destroyed).toBe(false)
    expect(f.contents.scripts.length).toBeGreaterThan(0)
    expect(actionPayloads(f.contents).at(-1).phase).toBe('completed')
    expect(controlPayloads(f.contents).at(-1).active).toBe(true)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts); expect(f.sibling.destroyed).toBe(false)
    const count = f.contents.displays.length; f.manager.setBounds('browser-one', null)
    await vi.waitFor(() => expect(actionPayloads(f.contents, count)).toMatchObject([{ phase: 'clear' }]))
    expect(f.manager.target('browser-one')?.control?.owner).toBe('agent')
  })
  it('the same operation binds each action to its actual new navigation and a fresh decoration token', async () => {
    const f = await managerFixture(); native.mode = 'navigation'
    const report = await f.manager.runScript('browser-one', 'actual worker double')
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(2)
    expect(f.contents.feedbackPayloads).toHaveLength(2)
    const [first, second] = f.contents.feedbackPayloads
    expect(first.operationId).toBe(report.runOperation?.id); expect(second.operationId).toBe(first.operationId)
    expect(second.navigationId).not.toBe(first.navigationId); expect(second.token).not.toBe(first.token)
    expect(f.contents.getURL()).toBe('https://generic.invalid/next'); expect(f.contents.attached).toBe(false)
    const count = f.contents.displays.length
    f.contents.emit('input-event', {}, { type: 'mouseDown' })
    expect(actionPayloads(f.contents, count)).toEqual([])
    expect(f.manager.target('browser-one')?.control?.owner).toBe('agent')
    expect(f.contents.attached).toBe(false); expect(report.runOperation?.phase).toBe('completed')
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })
  it('actual concurrent page calls keep both healthy actions while stale feedback cannot borrow the newer action label', async () => {
    const f = await managerFixture(); native.mode = 'concurrent'
    const report = await f.manager.runScript('browser-one', 'actual concurrent worker double')
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(2)
    expect(f.contents.feedbackPayloads).toHaveLength(1)
    expect(f.contents.feedbackPayloads[0].label).toBe('Agent · Hover')
    expect(actionPayloads(f.contents).at(-1).label).toBe('Agent · Hover complete')
    expect(f.contents.attached).toBe(false); expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })
  it('a concurrent readonly call cannot replace the action guard before explicit takeover', async () => {
    const f = await managerFixture(); native.mode = 'concurrent-observe'
    native.takeover = () => { f.manager.takeControl('browser-one') }
    const report = await f.manager.runScript('browser-one', 'actual concurrent worker double', undefined, undefined, 'concurrent-observe')
    expect(report.outcome.kind).toBe('stopped'); expect(f.contents.feedbackCalls).toBe(1)
    expect(f.contents.commands.filter((name: string) => name === 'Accessibility.getFullAXTree')).toHaveLength(2)
    expect(f.contents.actions).toBe(0); expect(f.contents.attached).toBe(false)
    expect(f.events.at(-1).browser.activity.control).toBe('human')
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })
  it('explicit takeover during feedback stops the original late action while preserving both healthy pages', async () => {
    const f = await managerFixture()
    native.onFeedback = () => { f.manager.takeControl('browser-one') }
    const report = await f.manager.runScript('browser-one', 'actual worker double', undefined, undefined, 'feedback-takeover')
    expect(f.contents.feedbackCalls).toBe(1); expect(f.contents.actions).toBe(0)
    expect(report.outcome.kind).toBe('stopped'); expect(report.runOperation?.phase).toBe('stopped')
    expect(f.events.at(-1).browser.activity.control).toBe('human')
    expect(actionPayloads(f.contents).at(-1).phase).toBe('clear')
    expect(controlPayloads(f.contents).at(-1).active).toBe(false)
    expect(f.contents.destroyed).toBe(false); expect(f.sibling.destroyed).toBe(false)
    expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts); expect(f.sibling.commands).toEqual(f.siblingBefore.commands)
  })
  it.each(['false', 'synchronous throw', 'persistent clear/display throw'])('%s display result leaves the actual action completed with a persistent local service warning', async (kind) => {
    const f = await managerFixture(); native.displayFails = kind === 'false'; native.displayThrows = kind === 'synchronous throw'; native.displayAllThrows = kind === 'persistent clear/display throw'
    const report = await f.manager.runScript('browser-one', 'actual worker double')
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(1)
    expect(f.contents.feedbackCalls).toBe(0); expect(actionPayloads(f.contents).length).toBeLessThanOrEqual(4); expect(f.contents.destroyed).toBe(false); expect(f.contents.attached).toBe(false)
    expect(report.runOperation?.warning).toContain('feedback could not be displayed')
    expect(f.events.at(-1).browser.activity.warning).toContain('remain usable')
    native.displayFails = false; native.displayThrows = false; native.displayAllThrows = false; native.observe = undefined; native.takeover = undefined
    const next = await f.manager.runScript('browser-one', 'second healthy run')
    expect(next.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(2)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })
  it('fill feedback is connected without disclosing its value and opaque calls create no target pointer', async () => {
    const f = await managerFixture(); native.mode = 'fillInput'
    const report = await f.manager.runScript('browser-one', 'actual worker double')
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(1); expect(f.contents.feedbackCalls).toBe(1)
    expect(f.contents.scripts.join('')).not.toContain('private-invocation-value')
    native.mode = 'js'; const before = f.contents.feedbackCalls
    await f.manager.runScript('browser-one', 'actual worker double')
    expect(f.contents.feedbackCalls).toBe(before)
  })
  it.each(['completed', 'takeover'])('keeps the waiting owner active until %s and never wakes the sibling', async end => {
    const f = await managerFixture(); native.mode = 'held-wait'
    f.contents.focus()
    const operationId = 'waiting-control-' + end
    let shield: any, observed = false
    native.onWaiting = async () => {
      await Promise.resolve()
      expect(f.events.at(-1).browser.activity.operation.phase).toBe('waiting')
      expect(f.manager.target('browser-one')?.control).toMatchObject({ owner: 'agent', activeOperationId: operationId, inputIsolation: 'isolated' })
      expect(controlPayloads(f.contents).length).toBeGreaterThan(0)
      expect(controlPayloads(f.contents).every(payload => payload.active)).toBe(true)
      const owner = f.manager.nativeOwner('browser-one')!
      shield = owner.inputShield
      expect(shield).toBeDefined()
      expect(f.children.indexOf(shield)).toBe(f.children.indexOf(owner.view) + 1)
      expect(shield.getBounds()).toEqual(owner.view.getBounds())
      expect(shield.getVisible()).toBe(true)
      expect(shield.backgroundColor).toBe('#00000000')
      expect(shield.webContents.isFocused()).toBe(true); expect(f.contents.isFocused()).toBe(false)
      // A queued page input may invalidate the transient cue; it cannot grant takeover.
      f.contents.emit('input-event', {}, { type: 'mouseDown' })
      f.manager.refreshAgentFeedback()
      await Promise.resolve()
      expect(actionPayloads(f.contents).at(-1).phase).toBe('clear')
      expect(controlPayloads(f.contents).at(-1).active).toBe(true)
      expect(f.manager.target('browser-one')?.control?.owner).toBe('agent')
      expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts); expect(f.sibling.focusCalls).toBe(0)
      observed = true
      if (end === 'takeover') f.manager.takeControl('browser-one')
    }
    const report = await f.manager.runScript('browser-one', 'actual waiting worker', { id: 'original-agent', name: 'Original Agent' }, undefined, operationId)
    expect(observed, JSON.stringify(report)).toBe(true)
    expect(report.outcome.kind).toBe(end === 'takeover' ? 'stopped' : 'completed')
    expect(controlPayloads(f.contents).at(-1)).toMatchObject({ browserId: 'browser-one', ownerId: expect.any(String), active: end !== 'takeover' })
    expect(controlPayloads(f.contents).at(-1).operationId).toBeUndefined()
    expect(f.manager.target('browser-one')?.control).toMatchObject({ owner: end === 'takeover' ? 'human' : 'agent', activeOperationId: null, inputIsolation: end === 'takeover' ? 'inactive' : 'isolated' })
    expect(shield.webContents.isDestroyed()).toBe(end === 'takeover')
    expect(f.children.includes(shield)).toBe(end !== 'takeover')
    expect(f.contents.isFocused()).toBe(end === 'takeover')
    expect(f.contents.attached).toBe(false); expect(f.contents.destroyed).toBe(false)
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts); expect(f.sibling.focusCalls).toBe(0)
  })
})

describe('T024 actual Main display semantics', () => {
  it('new operations replace cues while readonly snapshots preserve them and wait/human input invalidates history', async () => {
    const f = await managerFixture()
    const first = await f.manager.runScript('browser-one', 'actual first tool call')
    expect(first.outcome.kind).toBe('completed')
    const before = f.contents.displays.length
    const second = await f.manager.runScript('browser-one', 'actual next tool call')
    expect(second.outcome.kind).toBe('completed'); expect(f.contents.actions).toBe(2)
    const payloads = actionPayloads(f.contents, before)
    expect(payloads.length).toBeGreaterThan(0)
    const clears = payloads.filter((p: any) => p.phase === 'clear')
    expect(clears).toHaveLength(2) // Previous operation and next actual action begin; initial readonly needs no cue work.
    expect(clears.map((p: any) => p.clearReason)).toEqual(['replace', 'replace'])
    native.mode = 'wait'
    const start = f.contents.displays.length
    const waited = await f.manager.runScript('browser-one', 'actual wait call')
    expect(waited.outcome.kind).toBe('completed')
    const waiting = actionPayloads(f.contents, start)
    expect(waiting.length).toBeGreaterThan(0)
    expect(waiting.filter((p: any) => p.phase === 'clear').at(-1).clearReason).toBe('invalidate')
    f.contents.emit('input-event', {}, { type: 'mouseDown' })
    expect(actionPayloads(f.contents).at(-1).clearReason).toBe('invalidate')
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })
  it.each(['Enter', 'Meta+Enter', 'private-invocation-value'])('pressKey %s consumes actual single-key semantics without fabricating chords or text', async key => {
    const f = await managerFixture(); native.mode = 'pressKey'; native.key = key
    const report = await f.manager.runScript('browser-one', 'actual named-key worker')
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.feedbackPayloads).toHaveLength(1)
    const payload = f.contents.feedbackPayloads[0]
    expect(payload.method).toBe('pressKey'); expect(payload.keyLabel).toBe(key === 'Enter' ? 'Enter' : '⌨')
    expect(payload.label).toBe(key === 'Enter' ? 'Agent · Key Enter' : 'Agent · Key ⌨')
    expect(f.contents.scripts.join('')).not.toContain('Meta+Enter'); expect(f.contents.scripts.join('')).not.toContain('private-invocation-value')
    expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })
  it.each(['js', 'cdp'])('only actual %s opaque work enables the executor method, with no code or params in display payload', async method => {
    const f = await managerFixture(); native.mode = method
    const report = await f.manager.runScript('browser-one', 'actual opaque worker')
    expect(report.outcome.kind).toBe('completed'); expect(f.contents.feedbackPayloads).toHaveLength(0)
    const payloads = actionPayloads(f.contents)
    const running = payloads.filter((p: any) => p.phase === 'running')
    expect(running).toHaveLength(1); expect(running[0].method).toBe(method); expect(running[0].kind).toBe('page')
    expect(f.contents.scripts.join('')).not.toContain('private-invocation-value')
    expect(f.contents.attached).toBe(false); expect(f.sibling.commands).toEqual(f.siblingBefore.commands); expect(f.sibling.scripts).toEqual(f.siblingBefore.scripts)
  })
})


describe('native shield presentation ownership through the real manager', () => {
  const floatingStage = {
    id: 'chrome-1', bounds: { x: 0, y: 0, width: 600, height: 450 }, radius: 8,
    browserStages: [{ browserId: 'browser-one', bounds: { x: 0, y: 0, width: 500, height: 400 } }]
  }

  it('never reattaches a disposed cleanup shield above the restored same-id page', async () => {
    const f = await managerFixture(); native.mode = 'held-wait'
    let retired: any
    native.onWaiting = async () => {
      retired = f.manager.nativeOwner('browser-one')!.inputShield
      retired.webContents.mainFrame.framesInSubtree = [{ osProcessId: 902, detached: false }]
      native.deferredCloseId = retired.webContents.id
    }
    const operation = await f.manager.runScript('browser-one', 'original delayed-close operation', undefined, undefined, 'cleanup-before-restore')
    expect(operation.outcome.kind).toBe('completed')
    f.manager.takeControl('browser-one')
    expect(retired.webContents.isDestroyed()).toBe(false)
    expect(retired.getVisible()).toBe(false) // Cleanup uncertainty must not leave a false control edge on screen.
    expect(f.children).not.toContain(retired)
    const original = f.manager.nativeOwner('browser-one')!.view
    original.webContents.close()
    expect(original.webContents.isDestroyed()).toBe(true)
    const restored = await f.manager.restore('browser-one', { workspaceId: 'workspace' })
    f.manager.setBounds('browser-one', { x: 0, y: 0, width: 500, height: 400 })
    const current = f.manager.nativeOwner('browser-one')!
    expect(restored).toMatchObject({ id: 'browser-one', url: 'https://generic.invalid/one', profileId: 'default' })
    expect(current.view).not.toBe(original)
    const cleanup = Reflect.get(f.manager, 'entries').get('browser-one').inputShield
    expect(cleanup.view).toBe(retired)
    expect(f.manager.resourceProcessIds()).toContain(902)
    const warning = vi.fn(), chrome = new NativeOverlaySurfaces(f.window as never, f.manager, warning, vi.fn())
    try {
      expect(await chrome.update([floatingStage])).toMatchObject({ projected: 1 })
      // The actual consumer must not reinstall a live-but-retired native surface.
      expect(f.children).not.toContain(retired)
      expect(f.manager.nativeOwner('browser-one')?.inputShield).toBeUndefined()
      expect(f.manager.nativeOwner('browser-one')?.view).toBe(current.view)
      expect(current.view.webContents.isDestroyed()).toBe(false)
      expect(cleanup.contents.isDestroyed()).toBe(false)
      expect(Reflect.get(f.manager, 'entries').get('browser-one').inputShield).toBe(cleanup)
      expect(f.manager.target('browser-one')?.control?.inputIsolation).toBe('unconfirmed')
      expect(f.manager.resourceProcessIds()).toContain(902)
      expect(f.manager.resourceTargets(new Map([[902, 1]])).find(target => target.id === 'browser-one')?.resource?.retention).toMatchObject({ status: 'unknown', reasons: expect.arrayContaining(['close-unconfirmed']) })
      expect(warning).not.toHaveBeenCalled()
      retired.webContents.finishClose()
      await Promise.resolve(); await Promise.resolve()
      expect(f.manager.resourceProcessIds()).not.toContain(902)
      expect(Reflect.get(f.manager, 'entries').get('browser-one').inputShield).toBeUndefined()
      expect(f.manager.nativeOwner('browser-one')?.view).toBe(current.view)
    } finally { chrome.dispose(); retired.webContents.finishClose() }
  })

  it('keeps a live exact shield in the floating pair while its adjacency needs arranging', async () => {
    const f = await managerFixture(); native.mode = 'held-wait'
    const warning = vi.fn(), chrome = new NativeOverlaySurfaces(f.window as never, f.manager, warning, vi.fn())
    let checked = false, checkError: unknown
    native.onWaiting = async () => {
      try {
        const owner = f.manager.nativeOwner('browser-one')!, shield = owner.inputShield!
        const originalCleanup = Reflect.get(f.manager, 'entries').get('browser-one').inputShield
        expect(originalCleanup.isolated).toBe(true)
        expect(originalCleanup.isCurrentFor(owner.view)).toBe(true)
        expect(originalCleanup.isCurrentFor(f.children.find(view => view.webContents === f.sibling))).toBe(false)
        // Native ordering can temporarily separate the pair. Current ownership is
        // the input fact used to repair that order, not a consequence of adjacency.
        const sibling = f.children.find(view => view.webContents === f.sibling)
        f.window.contentView.removeChildView(sibling)
        f.window.contentView.addChildView(sibling, f.children.indexOf(owner.view) + 1)
        expect(originalCleanup.isolated).toBe(false)
        expect(f.manager.nativeOwner('browser-one')?.inputShield).toBe(shield)
        expect(await chrome.update([floatingStage])).toMatchObject({ projected: 1 })
        expect(f.children.indexOf(shield)).toBe(f.children.indexOf(owner.view) + 1)
        expect(originalCleanup.isolated).toBe(true)
        expect(f.manager.nativeOwner('browser-one')?.inputShield).toBe(shield)
        expect(owner.view.webContents.isDestroyed()).toBe(false)
        expect(shield.webContents.isDestroyed()).toBe(false)
        expect(warning).not.toHaveBeenCalled()
        checked = true
      } catch (error) {
        checkError = error
        throw error
      }
    }
    try {
      const report = await f.manager.runScript('browser-one', 'original live operation', undefined, undefined, 'live-shield-pair')
      if (checkError) throw checkError
      expect(report).toMatchObject({ outcome: { kind: 'completed' } })
      expect(checked).toBe(true)
    } finally { chrome.dispose() }
  })
})


describe('modal presentation and Agent input demands on the original native surface', () => {
  it('shares a native barrier across nested presentations without installing page input cancellation', async () => {
    const f = await managerFixture(), original = f.manager.nativeOwner('browser-one')!
    const first = f.manager.acquireNativeInputBarrier(original, vi.fn())
    await first.ready
    const shield = f.manager.nativeOwner('browser-one')!.inputShield!
    const second = f.manager.acquireNativeInputBarrier(original, vi.fn())
    await second.ready
    expect(f.manager.nativeOwner('browser-one')!.inputShield).toBe(shield)
    expect(original.view.webContents.listenerCount('before-mouse-event')).toBe(0)
    expect(f.manager.target('browser-one')!.control).toMatchObject({ owner: 'human', inputIsolation: 'inactive' })
    first.release()
    expect(f.manager.nativeOwner('browser-one')!.inputShield).toBe(shield)
    expect(shield.webContents.isDestroyed()).toBe(false)
    second.release()
    expect(f.manager.nativeOwner('browser-one')!.inputShield).toBeUndefined()
    expect(shield.webContents.isDestroyed()).toBe(true)
    first.release(); second.release()
    expect(original.view.webContents.isDestroyed()).toBe(false)
  })

  it.each(['modal', 'agent'])('releasing only the %s demand preserves the other owner and exact physical barrier', async released => {
    const f = await managerFixture()
    await f.manager.returnControl('browser-one')
    await vi.waitFor(() => expect(f.manager.target('browser-one')!.control!.inputIsolation).toBe('isolated'))
    const original = f.manager.nativeOwner('browser-one')!, shield = original.inputShield!
    const presentation = f.manager.acquireNativeInputBarrier(original, vi.fn())
    await presentation.ready
    if (released === 'modal') presentation.release()
    else f.manager.takeControl('browser-one')
    if (released === 'agent') expect((shield.webContents as any).executeJavaScript.mock.calls.at(-1)[0]).toContain('\"opacity\":0')
    expect(f.manager.nativeOwner('browser-one')!.inputShield).toBe(shield)
    expect(shield.webContents.isDestroyed()).toBe(false)
    expect(f.manager.target('browser-one')!.control).toMatchObject({ owner: released === 'modal' ? 'agent' : 'human', inputIsolation: released === 'modal' ? 'isolated' : 'inactive' })
    expect(original.view.webContents.listenerCount('before-mouse-event')).toBe(0)
    if (released === 'modal') f.manager.takeControl('browser-one')
    else presentation.release()
    expect(shield.webContents.isDestroyed()).toBe(true)
    expect(original.view.webContents.isDestroyed()).toBe(false)
  })

  it('keeps the same original barrier through bounds and visibility changes', async () => {
    const f = await managerFixture(), original = f.manager.nativeOwner('browser-one')!
    const presentation = f.manager.acquireNativeInputBarrier(original, vi.fn())
    await presentation.ready
    const shield = f.manager.nativeOwner('browser-one')!.inputShield!
    const bounds = { x: 40, y: 55, width: 450, height: 320 }
    f.manager.setBounds('browser-one', bounds)
    expect(shield.getBounds()).toEqual(bounds)
    f.manager.setBounds('browser-one', null)
    expect(shield.getVisible()).toBe(false)
    f.manager.setBounds('browser-one', bounds)
    expect(f.manager.nativeOwner('browser-one')!.inputShield).toBe(shield)
    expect(shield.getVisible()).toBe(true)
    presentation.release()
  })

  it('releases a cancelled preparation without resurrecting the old native owner', async () => {
    const f = await managerFixture(), original = f.manager.nativeOwner('browser-one')!
    let finish!: () => void
    native.nextLoadURL = async () => await new Promise<void>(resolve => { finish = resolve })
    const presentation = f.manager.acquireNativeInputBarrier(original, vi.fn())
    const shield = f.manager.nativeOwner('browser-one')!.inputShield!
    presentation.release()
    expect(shield.webContents.isDestroyed()).toBe(true)
    finish(); await presentation.ready
    expect(f.manager.nativeOwner('browser-one')!.inputShield).toBeUndefined()
    expect(f.children).not.toContain(shield)
    expect(original.view.webContents.isDestroyed()).toBe(false)
  })

  it('retires the exact presentation barrier when a prepared Profile replaces its page before old close completes', async () => {
    const f = await managerFixture(), original = f.manager.nativeOwner('browser-one')!
    let finish!: () => void, candidate: any
    native.nextLoadURL = async contents => {
      candidate = contents
      await new Promise<void>(resolve => { finish = resolve })
    }
    native.deferredCloseId = f.contents.id
    const switching = f.manager.switchProfile('browser-one', 'replacement-profile')
    await vi.waitFor(() => expect(candidate).toBeDefined())
    const failed = vi.fn(), presentation = f.manager.acquireNativeInputBarrier(original, failed)
    await presentation.ready
    const shield = f.manager.nativeOwner('browser-one')!.inputShield!
    expect(f.children).toContain(shield)
    finish()
    const switched = await switching
    expect(switched.profileId).toBe('replacement-profile')
    expect(f.manager.nativeOwner('browser-one')!.view.webContents).toBe(candidate)
    expect(failed).toHaveBeenCalledTimes(1)
    expect(shield.getVisible()).toBe(false)
    expect(f.children).not.toContain(shield)
    expect(f.contents.isDestroyed()).toBe(false)
    expect(candidate.isDestroyed()).toBe(false)
    expect(f.manager.nativeOwner('browser-one')!.inputShield).toBeUndefined()
    await presentation.release()
    f.contents.finishClose(); await Promise.resolve()
    expect(failed).toHaveBeenCalledTimes(1)
    expect(candidate.isDestroyed()).toBe(false)
    expect(f.sibling.isDestroyed()).toBe(false)
  })

  it('retains delayed cleanup as a resource fact without blocking a new presentation on the healthy page', async () => {
    const f = await managerFixture(), original = f.manager.nativeOwner('browser-one')!
    const first = f.manager.acquireNativeInputBarrier(original, vi.fn())
    await first.ready
    const retired = f.manager.nativeOwner('browser-one')!.inputShield! as any
    retired.webContents.mainFrame.framesInSubtree = [{ osProcessId: 903, detached: false }]
    native.deferredCloseId = retired.webContents.id
    let released = false
    const pending = first.release().then(() => { released = true })
    expect(retired.getVisible()).toBe(false)
    expect(f.children).not.toContain(retired)
    expect(released).toBe(false)
    expect(f.manager.resourceProcessIds()).toContain(903)
    expect(f.manager.resourceTargets(new Map([[903, 1]])).find(target => target.id === 'browser-one')!.resource!.retention).toMatchObject({ status: 'unknown', reasons: expect.arrayContaining(['close-unconfirmed']) })
    const next = f.manager.acquireNativeInputBarrier(original, vi.fn())
    await next.ready
    expect(f.manager.nativeOwner('browser-one')!.inputShield).not.toBe(retired)
    expect(original.view.webContents.isDestroyed()).toBe(false)
    retired.webContents.finishClose()
    await pending
    expect(released).toBe(true)
    expect(f.manager.resourceProcessIds()).not.toContain(903)
    await next.release()
  })

  it.each(['close', 'dispose'])('keeps a presentation-only cleanup target reachable through explicit %s after its page closes', async action => {
    const f = await managerFixture(), original = f.manager.nativeOwner('browser-one')!
    const presentation = f.manager.acquireNativeInputBarrier(original, vi.fn())
    await presentation.ready
    const shield = f.manager.nativeOwner('browser-one')!.inputShield! as any
    shield.webContents.mainFrame.framesInSubtree = [{ osProcessId: 904, detached: false }]
    native.deferredCloseId = shield.webContents.id
    const pending = presentation.release()
    f.manager.close('browser-one')
    const target = f.manager.resourceTargets(new Map([[904, 1]])).find(target => target.id === 'browser-one')!
    expect(target).toMatchObject({ status: 'unavailable', resource: { state: 'unknown', retention: { reasons: expect.arrayContaining(['close-unconfirmed']) } } })
    expect(target.resource!.processes).toContainEqual({ pid: 904, creationTime: 1 })
    const cleanup = Reflect.get(f.manager, 'inputSurfaceCleanup').get('browser-one') as Set<any>
    const dispose = vi.spyOn([...cleanup][0].shield, 'dispose')
    if (action === 'close') f.manager.close('browser-one')
    else f.manager.dispose()
    expect(dispose).toHaveBeenCalled()
    shield.webContents.finishClose(); await pending; await Promise.resolve()
    expect(f.manager.resourceProcessIds()).not.toContain(904)
    expect(f.manager.resourceTargets(new Map([[904, 1]])).some(target => target.id === 'browser-one')).toBe(false)
    if (action === 'close') expect(f.sibling.isDestroyed()).toBe(false)
  })

  it('releases original-page lifecycle listeners after each completed presentation', async () => {
    const f = await managerFixture(), original = f.manager.nativeOwner('browser-one')!
    const listeners = f.contents.listenerCount('destroyed')
    for (let index = 0; index < 12; index++) {
      const presentation = f.manager.acquireNativeInputBarrier(original, vi.fn())
      await presentation.ready
      await presentation.release()
      expect(f.contents.listenerCount('destroyed')).toBe(listeners)
    }
    expect(original.view.webContents.isDestroyed()).toBe(false)
  })

  it('refuses an inexact native page before allocating a presentation barrier', async () => {
    const f = await managerFixture(), original = f.manager.nativeOwner('browser-one')!
    const sibling = f.children.find(view => view.webContents === f.sibling)
    const count = native.views.length
    expect(() => f.manager.acquireNativeInputBarrier({ ...original, view: sibling }, vi.fn())).toThrow('original native Browser')
    expect(native.views).toHaveLength(count)
    expect(f.manager.nativeOwner('browser-one')!.inputShield).toBeUndefined()
    expect(original.view.webContents.isDestroyed()).toBe(false)
  })

  it('reports original page destruction to its presentation and retires only that native barrier', async () => {
    const f = await managerFixture(), original = f.manager.nativeOwner('browser-one')!, failed = vi.fn()
    const presentation = f.manager.acquireNativeInputBarrier(original, failed)
    await presentation.ready
    const shield = f.manager.nativeOwner('browser-one')!.inputShield!
    original.view.webContents.close()
    expect(failed).toHaveBeenCalledTimes(1)
    expect(shield.webContents.isDestroyed()).toBe(true)
    expect(f.sibling.isDestroyed()).toBe(false)
    presentation.release()
    expect(() => f.manager.acquireNativeInputBarrier(original, vi.fn())).toThrow('original native Browser')
  })
})

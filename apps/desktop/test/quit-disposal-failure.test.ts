import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { runOwnerDisposals } from '../src/main/owner-disposal.js'
import { EventEmitter } from 'node:events'
import type { App, BrowserWindow } from 'electron'
import type { WindowGeometryStore } from '../src/main/window-geometry-store.js'
import type { WorkbenchWindows } from '../src/main/workbench-windows.js'
import { registerWorkbenchQuit } from '../src/main/workbench-quit.js'
import { crashRecordFrom, type CrashRecord } from '../src/main/crash-capture.js'

function source(path: string) {
  return ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}
function declaration(file: ts.SourceFile, name: string): ts.Node {
  const matches: ts.Node[] = []
  function scan(node: ts.Node) {
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name?.getText(file) === name) matches.push(node)
    ts.forEachChild(node, scan)
  }
  scan(file)
  expect(matches, `production declaration ${name} must exist exactly once`).toHaveLength(1)
  return matches[0]!
}
function execute(code: string, dependencies: Record<string, unknown>) {
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  return new Function('dependencies', js)(dependencies)
}
const main = source('../src/main/index.ts')

it('actual Main owner disposal attempts updates, windows, IPC and Runtime exactly once after earlier failures', async () => {
  const order: string[] = []
  const original = new Error('window owner cleanup failed')
  const dependencies = {
    runOwnerDisposals,
    workbenchWindows: { dispose: () => { order.push('windows'); throw original } },
    storageRecoveryExports: { dispose: () => order.push('exports') },
    applicationAccess: { dispose: () => order.push('access') },
    rendererUpdates: { dispose: () => { order.push('updates'); throw new Error('watcher close failed') } },
    disposeIpc: async () => { order.push('ipc') },
    runtime: { dispose: async () => { order.push('runtime') }, stop: vi.fn() }
  }
  const dispose = execute(`const { runOwnerDisposals, workbenchWindows, storageRecoveryExports, applicationAccess, rendererUpdates, runtime } = dependencies;
    let disposeIpc = dependencies.disposeIpc; let ownerDisposal = null;
    ${declaration(main, 'disposeOwners').getText(main)}; return disposeOwners;`, dependencies) as () => Promise<void>
  const first = dispose(), second = dispose()
  expect(second).toBe(first)
  await expect(first).rejects.toMatchObject({ errors: [
    { message: 'Owner renderer-updates disposal failed', cause: expect.objectContaining({ message: 'watcher close failed' }) },
    { message: 'Owner workbench-windows disposal failed', cause: original }
  ] })
  expect(order).toEqual(['updates', 'windows', 'ipc', 'exports', 'access', 'runtime'])
  expect(dependencies.runtime.stop).not.toHaveBeenCalled()
})

function quitHarness(disposeOwners: () => Promise<void>, overrides: {
  present?: boolean
  windows?: Pick<WorkbenchWindows, 'prepareQuit' | 'cancelQuit'>
  execute?: (script: string) => Promise<string | null>
  closeWith?: () => Promise<void>
  failDiagnostics?: boolean
} = {}) {
  const records: CrashRecord[] = [], stderr: string[] = []
  const executeJavaScript = vi.fn(overrides.execute ?? (async () => null))
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, isCrashed: () => false, executeJavaScript })
  const window = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow
  let current = overrides.present === false ? null : window
  const closeWith = vi.fn(overrides.closeWith ?? (async () => {}))
  const app = Object.assign(new EventEmitter(), { quit: vi.fn(), getVersion: () => 'quit-test-version' })
  const closing = registerWorkbenchQuit({
    app: app as unknown as App, window: () => current, windows: () => overrides.windows ?? null,
    geometry: { closeWith } as unknown as WindowGeometryStore, disposeOwners,
    persistDiagnostic: record => { if (overrides.failDiagnostics) throw new Error('disk full'); records.push(record) },
    stderr: { write: line => { if (overrides.failDiagnostics) throw new Error('closed stderr'); stderr.push(line) } }, pid: 4242
  })
  const prevented = (name: 'before-quit' | 'will-quit') => {
    const preventDefault = vi.fn()
    app.emit(name, { preventDefault })
    return preventDefault.mock.calls.length > 0
  }
  const before = () => prevented('before-quit')
  const will = () => { current = null; return prevented('will-quit') }
  const close = async () => {
    expect(before()).toBe(true)
    await vi.waitFor(() => expect(app.quit).toHaveBeenCalledTimes(1))
    expect(before()).toBe(false)
    expect(will()).toBe(true)
    await vi.waitFor(() => expect(app.quit).toHaveBeenCalledTimes(2))
    expect(before()).toBe(false)
    expect(will()).toBe(false)
  }
  return { app, before, will, close, closing, closeWith, executeJavaScript, records, stderr }
}

it('keeps IPC during unload, awaits asynchronous disposal and geometry, and coalesces repeated Quit requests', async () => {
  const order: string[] = []
  let releaseSave!: () => void, releaseCleanup!: () => void, releaseGeometry!: () => void
  const cleanup = vi.fn(() => new Promise<void>(resolve => {
    order.push('dispose')
    releaseCleanup = resolve
  }))
  const f = quitHarness(cleanup, {
    execute: () => new Promise(resolve => { releaseSave = () => resolve(null) }),
    closeWith: () => new Promise(resolve => { order.push('geometry'); releaseGeometry = resolve })
  })
  expect(f.before()).toBe(true)
  expect(f.before()).toBe(true)
  expect(f.closing()).toBe(false)
  expect(f.executeJavaScript).toHaveBeenCalledTimes(1)
  releaseSave()
  await vi.waitFor(() => expect(f.app.quit).toHaveBeenCalledTimes(1))
  expect(f.before()).toBe(false)
  expect(f.closing()).toBe(true)
  expect(cleanup).not.toHaveBeenCalled()
  order.push('unload')
  expect(f.will()).toBe(true)
  expect(f.before()).toBe(true)
  expect(f.will()).toBe(true)
  expect(cleanup).toHaveBeenCalledTimes(1)
  expect(f.closeWith).not.toHaveBeenCalled()
  releaseCleanup()
  await vi.waitFor(() => expect(order).toEqual(['unload', 'dispose', 'geometry']))
  expect(f.app.quit).toHaveBeenCalledTimes(1)
  releaseGeometry()
  await vi.waitFor(() => expect(f.app.quit).toHaveBeenCalledTimes(2))
  expect(f.before()).toBe(false)
  expect(f.will()).toBe(false)
  expect(cleanup).toHaveBeenCalledTimes(1)
})

it.each([true, false])('saves the original Renderer after the native arrangement attempt (success=%s)', async success => {
  const order: string[] = []
  const cleanup = vi.fn(async () => {})
  const f = quitHarness(cleanup, {
    windows: { cancelQuit: vi.fn(), prepareQuit: async saveRenderer => {
      order.push('windows')
      if (!success) throw new Error('window receipt missing')
      await saveRenderer?.()
    } },
    execute: async () => { order.push('renderer'); return null }
  })
  if (success) {
    await f.close()
    expect(order).toEqual(['windows', 'renderer'])
  } else {
    expect(f.before()).toBe(true)
    await vi.waitFor(() => expect(f.records).toMatchObject([{ kind: 'quit-save-failure', phase: 'window-save' }]))
    expect(order).toEqual(['windows', 'renderer', 'renderer']) // final save and failure notice
    expect(f.app.quit).not.toHaveBeenCalled()
    expect(f.closing()).toBe(false)
    expect(cleanup).not.toHaveBeenCalled()
  }
})

it('actual Main quit catch records disposal stage and continues the requested quit without second cleanup', async () => {
  const original = new Error('browser profile flush EIO')
  const cleanup = vi.fn(async () => runOwnerDisposals([
    { owner: 'browser-profiles', dispose: () => { throw original } }
  ], 'Desktop owner disposal failed'))
  const f = quitHarness(cleanup)
  await f.close()
  expect(cleanup).toHaveBeenCalledTimes(1)
  expect(f.records).toHaveLength(1)
  expect(f.records[0]).toMatchObject({ kind: 'quit-disposal-failure', phase: 'dispose-owners', pid: 4242, appVersion: 'quit-test-version' })
  expect(f.records[0]!.detail).toContain('browser-profiles')
  expect(f.records[0]!.detail).toContain(original.message)
  expect(f.stderr.join('')).toContain(original.message)
})

it('actual Main quit remains available if both the local log and stderr fail', async () => {
  const f = quitHarness(async () => { throw new Error('owner cleanup failed') }, { failDiagnostics: true })
  await f.close()
})

it('actual Main quit retains the workbench and allows retry if its existing save path fails before disposal', async () => {
  const cleanup = vi.fn(async () => {})
  const f = quitHarness(cleanup)
  f.executeJavaScript.mockResolvedValueOnce('workbench save unconfirmed')
  expect(f.before()).toBe(true)
  await vi.waitFor(() => expect(f.records).toEqual([expect.objectContaining({ kind: 'quit-save-failure', phase: 'renderer-save',
    summary: 'quit renderer-save: workbench save unconfirmed', pid: 4242 })]))
  expect(f.executeJavaScript).toHaveBeenLastCalledWith(expect.stringContaining('agentmux-workbench-save-error'))
  expect(f.closeWith).not.toHaveBeenCalled()
  expect(cleanup).not.toHaveBeenCalled()
  expect(f.app.quit).not.toHaveBeenCalled()
  expect(f.closing()).toBe(false)
  await f.close()
})

it('actual Main quit still settles geometry writes when no window remains', async () => {
  const f = quitHarness(async () => {}, { present: false })
  await f.close()
  expect(f.closeWith).toHaveBeenCalledWith(null)
  expect(f.executeJavaScript).not.toHaveBeenCalled()
})

it('actual IPC disposal isolates synchronous sibling failures and still removes every channel', async () => {
  const ipc = source('../src/main/ipc.ts')
  const register = declaration(ipc, 'registerIpc') as ts.FunctionDeclaration
  const statement = register.body!.statements.at(-1)!
  expect(ts.isReturnStatement(statement)).toBe(true)
  const returned = (statement as ts.ReturnStatement).expression!
  expect(ts.isArrowFunction(returned)).toBe(true)
  const calls: string[] = []
  const action = (name: string, fails = false) => () => { calls.push(name); if (fails) throw new Error(`${name} failed`) }
  const passive = { dispose: vi.fn() }
  const deps = { runOwnerDisposals,
    profileTrashTimer: undefined, detachZoomCommands: vi.fn(), appRecordings: passive, screenshotShortcut: passive,
    app: { off: vi.fn() }, observeProfileContents: vi.fn(), answerProfileProxy: vi.fn(), disposeProfileProxyAuthSync: vi.fn(),
    captureSurface: passive, screenshotEditor: passive, screenshotPins: passive, screenshotSources: passive, screenshotCountdown: passive,
    runtimeIncidents: passive, appBrandIcon: passive, disposeTerminalBrightness: vi.fn(), disposeGoalChanges: vi.fn(),
    notebookObservation: { requests: passive }, releaseToolkitRuntime: vi.fn(), releaseToolkitConfiguration: vi.fn(),
    contents: { off: (event: string) => { if (event === 'destroyed') calls.push('metrics-listener') } },
    disposeThemeBootstrap: vi.fn(), WORKBENCH_WINDOW_RESPONSE: 'windows', acceptWorkbenchWindow: vi.fn(),
    releaseClosePorts: vi.fn(), storageRecoveryExports: passive, executionBindingTransport: passive, contextReads: passive,
    channelMetadata: passive, hostRuntimeReads: passive, nodePublishingReads: passive, meshReads: passive, hostRouteReads: passive,
    spaceMountReads: passive, sourceFileReads: passive, searchReads: passive, historyReads: passive, conversationReads: passive,
    disposeBrowserTraffic: vi.fn(), browserHistoryRetry: undefined, releaseNativeWindowOwner: vi.fn(),
    disposeBrowserFeedbackPreferences: vi.fn(), releaseRetiredBrowserAgents: vi.fn(), disposeCapsuleAppearance: vi.fn(),
    nativeTheme: { removeListener: vi.fn() }, updateCapsuleThemes: vi.fn(), disposeCapsuleDocument: vi.fn(),
    remoteCapsules: passive, htmlPreviews: passive, mediaStreams: passive, bookRealms: passive, fileSources: passive,
    builds: passive, diagramPreviews: passive, releaseRendererResources: vi.fn(), releaseNavigatedHtmlPreviews: vi.fn(),
    previewResources: passive, disposeSpatial: action('spatial', true), disposeNotebook: action('notebook', true),
    disposeToolkitIpc: action('toolkit-ipc'), toolkit: { dispose: action('toolkit') }, args: {
      spatialLinks: { unavailable: action('links') }
    }, closeMetrics: () => {}, metrics: { dispose: action('metrics') }, CONTROL_RESPONSE_CHANNEL: 'response', acceptControl: () => {},
    ipcMain: { removeListener: (channel: string) => calls.push(channel + '-listener'), removeHandler: (channel: string) => calls.push(channel) },
    controlBridge: { dispose: action('bridge') },
    control: { stop: action('control') }, detach: action('detach'), historyObservations: { dispose: action('history', true) },
    releaseResourceObservation: action('resources'), notifier: { dispose: action('notifier') }, browsers: { dispose: action('browsers'), flushProfileActivity: action('profile-flush') },
    nativeChrome: { dispose: action('chrome') }, externalBrowsers: { dispose: action('external') }, browserInputHistory: { flush: action('input-history') },
    browserProfiles: { dispose: action('profiles') }, fileObservations: { dispose: action('file-observations') }, files: { dispose: action('files') },
    channels: ['channel-a', 'channel-b'] }
  const dispose = execute(`const { ${Object.keys(deps).join(', ')} } = dependencies; let acceptingControl = true;
    return ${returned.getText(ipc)};`, deps) as () => Promise<void>
  await expect(dispose()).rejects.toMatchObject({ errors: [
    expect.objectContaining({ message: 'Owner spatial disposal failed' }), expect.objectContaining({ message: 'Owner notebook disposal failed' }),
    expect.objectContaining({ message: 'Owner history-observations disposal failed' })
  ] })
  expect(calls).toEqual(['spatial', 'notebook', 'toolkit-ipc', 'toolkit', 'links', 'metrics-listener', 'metrics', 'windows-listener',
    'response-listener', 'bridge', 'control', 'detach', 'history', 'resources', 'notifier', 'chrome', 'external', 'browsers', 'profile-flush',
    'input-history', 'profiles', 'file-observations', 'files', 'channel-a', 'channel-b'])
})

describe('bounded nested local diagnostics', () => {
  it('preserves nested AggregateError and cause, including non-Error failures', () => {
    const error = new AggregateError([new Error('named IPC owner', { cause: new AggregateError([new Error('actual close failed'), 'raw failure'], 'IPC cleanup failed') })], 'Desktop cleanup failed')
    const record = crashRecordFrom({ kind: 'quit-disposal-failure', error, appVersion: 'test', pid: 1 }, 0)
    expect(record.detail).toContain('named IPC owner')
    expect(record.detail).toContain('IPC cleanup failed')
    expect(record.detail).toContain('actual close failed')
    expect(record.detail).toContain('raw failure')
    expect(JSON.parse(JSON.stringify(record)).phase).toBe('dispose-owners')
  })
  it('bounds circular, deep and wide error graphs without losing first original owner failure', () => {
    const original = new Error('first owner failure')
    const cycle = new Error('cycle'); cycle.cause = cycle
    let deep: Error = original
    for (let i = 0; i < 100; i++) deep = new Error('nested', { cause: deep })
    const wide = new AggregateError([original, cycle, deep, ...Array.from({ length: 1000 }, () => new Error('huge' + '中'.repeat(20_000)))], 'Desktop cleanup failed')
    const record = crashRecordFrom({ kind: 'quit-disposal-failure', error: wide, appVersion: 'test', pid: 1 }, 0)
    expect(record.detail).toContain(original.message)
    expect(record.detail).toContain('[circular or repeated error]')
    expect(record.detail).toContain('[error depth truncated]')
    expect(record.detail).toContain('[error nodes truncated]')
    expect(Buffer.byteLength(record.detail!, 'utf8')).toBeLessThanOrEqual(128 * 1024)
    expect(record.detail).not.toContain('�')
  })
})

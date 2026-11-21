import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ WebContentsView: class {}, app: { getPath: () => '' } }))
vi.mock('../src/main/browser-operation-feedback', () => ({ showBrowserOperationFeedback: () => ({
  end: vi.fn(async () => {}), hide: vi.fn(async () => {}), clear: vi.fn()
}) }))
vi.mock('../../../packages/browser/src/browser-script-runner.ts', async original => ({ ...await original<any>(), runBrowserScript: vi.fn(async () => ({ completed: true, value: 'original script result', logs: [] })) }))
import { BrowserViewManager } from '../src/main/browser-view-manager'
import { runBrowserScript } from '@agentmux/browser/operations'
afterEach(() => vi.restoreAllMocks())
it('actual page dispatcher refuses a call whose preparation used the remaining deadline', async () => {
  let clock = 1000; vi.spyOn(performance, 'now').mockImplementation(() => clock)
  const operation = { id: 'original-op', browserId: 'original-browser', phase: 'running', steps: [] }
  const entry = { id: 'original-browser', view: { webContents: { isDestroyed: () => false, getURL: () => 'https://fixture.invalid/current' } }, navigationId: 'original-nav', activeRun: { operationId: operation.id }, activity: { control: 'agent' }, feedback: {
    begin: vi.fn(async () => { clock = 1006; return 1 }), clear: vi.fn(), completeAction: vi.fn()
  } }
  const manager = Object.create(BrowserViewManager.prototype)
  Object.assign(manager, { entries: new Map([[entry.id, entry]]), refLedgers: { read: vi.fn(async () => null), write: vi.fn() }, taskAssets: { isExecutionCurrent: () => true } })
  vi.spyOn(manager as any, 'emit').mockImplementation(() => {})
  const native = vi.spyOn(manager as any, 'startNavigation').mockResolvedValue(undefined)
  const sender = { sendCommand: vi.fn(), frames: new Map() }
  const cursor = { browserId: entry.id, runId: 'original-run', assetId: 'original-asset', version: 1, stepId: 'step', deadlineMillis: 1005 }
  const dispatch = (manager as any).pageCallHandler(entry, entry.view, sender, [], operation, false, new AbortController().signal, { cursor })
  const result = await dispatch('gotoUrl', ['https://fixture.invalid/next']).catch(error => error)
  expect(entry.feedback.begin).toHaveBeenCalledOnce(); expect(native).not.toHaveBeenCalled(); expect(sender.sendCommand).not.toHaveBeenCalled()
  expect(result).toMatchObject({ message: 'Task execution budget reached before page dispatch.' })
})
it('actual BVM passes only remaining time after asynchronous preparation to the original script owner', async () => {
  let clock = 1000; vi.spyOn(performance, 'now').mockImplementation(() => clock)
  let debuggerAttached = false
  const debuggerOwner = Object.assign(new EventEmitter(), {
    attach: () => { debuggerAttached = true },
    isAttached: () => debuggerAttached,
    detach: () => { debuggerAttached = false },
    sendCommand: vi.fn(async () => ({}))
  })
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, debugger: debuggerOwner })
  const entry = { id: 'original-browser', view: { webContents: contents }, navigationId: 'original-nav', requestedUrl: 'https://fixture.invalid/',
    activity: { control: 'agent' }, feedbackRevision: 0, controlRevision: 0, resourceRisk: new Set() }
  const manager = Object.create(BrowserViewManager.prototype)
  Object.assign(manager, { entries: new Map([[entry.id, entry]]), refLedgers: { read: vi.fn(async () => null), write: vi.fn() } })
  vi.spyOn(manager as any, 'releaseDemonstrationCapture').mockImplementation(() => {})
  vi.spyOn(manager as any, 'emit').mockImplementation(() => {})
  const cursor = { browserId: entry.id, runId: 'original-run', assetId: 'original-asset', version: 1, stepId: 'step', deadlineMillis: 1025 }
  const report = await manager.runScript(entry.id, 'return 1', undefined, undefined, undefined, async () => { clock = 1020 }, false, { cursor })
  expect(report.outcome.kind).toBe('completed')
  expect(vi.mocked(runBrowserScript).mock.calls).toHaveLength(1)
  expect(vi.mocked(runBrowserScript).mock.calls[0]![0]).toMatchObject({ timeoutMs: 5 })
  expect(debuggerOwner.sendCommand).toHaveBeenCalledWith('Page.enable', {})
  vi.mocked(runBrowserScript).mockClear(); clock = 1025
  await expect(manager.runScript(entry.id, 'return 1', undefined, undefined, undefined, undefined, false, { cursor })).rejects.toThrow('budget reached before script dispatch')
  expect(runBrowserScript).not.toHaveBeenCalled()
  expect((entry as any).runInFlight).toBe(false)
  expect(debuggerOwner.isAttached()).toBe(false)
})

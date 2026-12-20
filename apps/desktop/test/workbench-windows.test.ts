import { fixtureFileUrl as _historyFixtureFileUrl } from "../../../test/fixture-values.mjs"
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { AppWindowOperation, AppWindowTarget } from '@agentmux/core/control'
vi.mock('electron', () => ({ Menu: {}, webContents: {} }))
import { WorkbenchWindows } from '../src/main/workbench-windows'
import { WorkbenchWindowStore } from '../src/main/workbench-window-store'
import { WORKBENCH_WINDOW_REQUEST, WORKBENCH_WINDOW_CHANGED, type WorkbenchWindowSnapshot } from '../src/shared/workbench-windows'

let nextId = 1
class Contents extends EventEmitter {
  url = _historyFixtureFileUrl("app/index.html")
  mainFrame = { url: this.url }
  isDestroyed = () => false
  getURL = () => this.url
  setBackgroundThrottling = () => {}
  setWindowOpenHandler = vi.fn()
  send = vi.fn()
}
class Window extends EventEmitter {
  id = nextId++
  webContents = new Contents()
  visible = true; focused = false; destroyed = false
  bounds = { x: 10, y: 20, width: 1000, height: 700 }
  isDestroyed = () => this.destroyed
  isVisible = () => this.visible
  isFocused = () => this.focused
  isMinimized = () => false
  isMaximized = () => false
  getBounds = () => ({ ...this.bounds })
  getNormalBounds = () => this.getBounds()
  getBackgroundColor = () => '#101216'
  focus = () => { this.focused = true }
  show = () => { this.visible = true }
  showInactive = () => { this.visible = true }
  hide = () => { this.visible = false }
  restore = () => {}
  maximize = () => {}
  destroy = () => { this.destroyed = true; this.emit('closed') }
  close = () => { let prevented = false; this.emit('close', { preventDefault: () => { prevented = true } }); if (!prevented) this.destroy() }
}
class Store extends WorkbenchWindowStore {
  journalFailure: 'none' | 'pending' | 'finished' = 'none'
  arrangementFailure = false
  override async saveOperation(operation: AppWindowOperation) {
    if (this.journalFailure === 'pending' || this.journalFailure === 'finished' && operation.state !== 'pending') throw new Error('receipt write unavailable')
    await super.saveOperation(operation)
  }
  override async save(state: Parameters<WorkbenchWindowStore['save']>[0]) { if (this.arrangementFailure) throw new Error('arrangement write unavailable'); await super.save(state) }
}
const target: AppWindowTarget = { kind: 'tab', displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab' }
const context = { actor: { kind: 'user' as const, id: 'desktop' } }
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn() })
async function fixture(store?: Store) {
  const directory = await mkdtemp(join(tmpdir(), 'workbench-window-'))
  const persisted = store ?? new Store(join(directory, 'windows.json'))
  const main = new Window(), children: Window[] = [], tickets: Array<{ url: string; frameName: string }> = []
  const admissions: Array<{ first: ReturnType<WorkbenchWindows['windowOpen']>; repeated: ReturnType<WorkbenchWindows['windowOpen']> }> = []
  const owner = new WorkbenchWindows(main as unknown as BrowserWindow, persisted, () => [{ x: 0, y: 0, width: 1800, height: 1100 }])
  owner.setNativeOwner({ beforeClosing: async () => {} })
  const outcomes: Array<'applied' | 'rejected' | 'unconfirmed'> = []
  let returnContext: unknown
  const setReturnContext = (value: unknown) => { returnContext = value }
  const nativeReturns = vi.fn(async () => {})
  owner.setNativeOwner({ beforeClosing: nativeReturns })
  const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame } as never
  main.webContents.send.mockImplementation((channel: string, request: any) => {
    if (channel !== WORKBENCH_WINDOW_REQUEST) return
    queueMicrotask(() => {
      if (request.action === 'open') {
        const ticket = { url: request.url, frameName: request.frameName }; tickets.push(ticket)
        admissions.push({ first: owner.windowOpen(ticket as never, () => {}), repeated: owner.windowOpen(ticket as never, () => {}) })
        const child = new Window(); children.push(child); owner.createdWindow(child as unknown as BrowserWindow, ticket)
      }
      owner.accept(event, { requestId: request.requestId, windowId: request.windowId, documentGeneration: request.documentGeneration, outcome: request.action === 'return' ? outcomes.shift() ?? 'applied' : 'applied', message: null,
        ...(request.action === 'prepare' ? { returnContext: returnContext === undefined ? { surface: 'space', view: 'tab', reference: {
          displayWorkspaceId: request.target.displayWorkspaceId, groupId: request.target.groupId, tabId: request.target.tabId,
          regionId: request.target.kind === 'region' ? request.target.regionId : 'region' } } : returnContext } : {}) })
    })
  })
  await owner.rendererReady(event)
  cleanup.push(async () => { owner.dispose(); await persisted.flush().catch(() => {}); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }) })
  return { owner, store: persisted, main, children, tickets, admissions, directory, outcomes, nativeReturns, setReturnContext }
}
async function opened(f: Awaited<ReturnType<typeof fixture>>, operationId = 'open') {
  const page = await f.owner.call('app.window.open', { operationId, target }, context)
  expect(page.recordedOperation?.state).toBe('confirmed')
  expect(page.recordedOperation?.windowId).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/)
  expect(page.recordedOperation?.documentGeneration).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/)
  const ticket = f.tickets.at(-1)!
  expect(new URL(ticket.url).searchParams.get('ticket')).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
  expect(ticket.frameName).toMatch(/^workbench-window-[1-9A-HJ-NP-Za-km-z]{32,44}$/)
  return { windowId: page.recordedOperation!.windowId!, documentGeneration: page.recordedOperation!.documentGeneration! }
}

it('Quit cannot spend the old main document save after a replacement during the window flush', async () => {
  const f = await fixture()
  await opened(f)
  const contents = f.main.webContents
  const listeners = contents.listenerCount('did-navigate')
  const flush = f.store.flush.bind(f.store)
  vi.spyOn(f.store, 'flush').mockImplementationOnce(async () => {
    await flush()
    contents.emit('did-navigate', {}, contents.url)
  })
  await expect(f.owner.prepareQuit()).rejects.toThrow('document changed')
  expect(contents.listenerCount('did-navigate')).toBe(listeners)
  f.main.close()
  expect(f.main.destroyed).toBe(false)
  expect(f.children[0]!.destroyed).toBe(false)
  await expect(f.owner.prepareQuit()).resolves.toBeUndefined()
  expect(contents.listenerCount('did-navigate')).toBe(listeners)
  f.main.close()
  expect(f.main.destroyed).toBe(true)
})

it('Quit checks the saved document even when an unread arrangement has no new windows to save', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workbench-window-unread-'))
  const store = new Store(join(directory, 'windows.json'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  store.retainRecoveryGaps(['document'])
  const save = vi.spyOn(store, 'save')
  const f = await fixture(store)
  const pending = f.owner.prepareQuit()
  f.main.webContents.emit('did-navigate', {}, f.main.webContents.url)
  await expect(pending).rejects.toThrow('document changed')
  await expect(f.owner.prepareQuit()).resolves.toBeUndefined()
  expect(save).not.toHaveBeenCalled()
})

it('Quit preserves current windows when their final arrangement is unconfirmed', async () => {
  const f = await fixture(); await opened(f)
  f.store.arrangementFailure = true
  await expect(f.owner.prepareQuit()).rejects.toThrow('window arrangement is not yet durable')
  expect(f.children[0]!.destroyed).toBe(false)
  f.store.arrangementFailure = false
  await expect(f.owner.prepareQuit()).resolves.toBeUndefined()
})
function snapshot(f: Awaited<ReturnType<typeof fixture>>): WorkbenchWindowSnapshot {
  const call = f.main.webContents.send.mock.calls.filter(([channel]) => channel === WORKBENCH_WINDOW_CHANGED).at(-1)
  expect(call).toBeDefined()
  return call![1] as WorkbenchWindowSnapshot
}

describe('original workface native presentation owner', () => {
  it('reuses each whole surface, restores both by identity, and closes only the requested surface', async () => {
    const first = await fixture()
    const open = (surface: 'survey' | 'recall', operationId: string) =>
      first.owner.call('app.window.open', { operationId, target: { kind: 'surface', surface } }, context)
    const survey = (await open('survey', 'survey-original')).recordedOperation!
    const recall = (await open('recall', 'recall-original')).recordedOperation!
    expect(survey.state).toBe('confirmed'); expect(recall.state).toBe('confirmed')
    expect((await open('survey', 'survey-again')).recordedOperation?.windowId).toBe(survey.windowId)
    expect(first.children).toHaveLength(2)
    expect(snapshot(first).issue).toBeNull()
    const occurrence = { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'selected-tab', regionId: 'selected-page' }
    const document = { windowId: survey.windowId!, documentGeneration: survey.documentGeneration! }
    expect(first.owner.presentationWindow(document, occurrence, 'survey')).toBe(first.children[0])
    expect(() => first.owner.presentationWindow(document, occurrence, 'recall')).toThrow()
    expect(() => first.owner.presentationWindow(undefined, occurrence, 'survey')).toThrow()
    expect(first.owner.presentationWindow(undefined, occurrence)).toBe(first.main)
    await opened(first, 'separate-tab')
    await first.owner.prepareQuit()
    const restored = await fixture(first.store)
    await vi.waitFor(() => expect(snapshot(restored).windows.filter(window => window.presentation === 'visible')).toHaveLength(4))
    const restoredSurvey = snapshot(restored).windows.find(window => window.windowId === survey.windowId)!
    expect(restoredSurvey.documentGeneration).not.toBe(survey.documentGeneration)
    expect(restoredSurvey.target).toEqual({ kind: 'surface', surface: 'survey' })
    const restoredChild = restored.owner.windowForDocument({ windowId: survey.windowId!, documentGeneration: restoredSurvey.documentGeneration! })
    restoredChild.close()
    await vi.waitFor(() => expect(snapshot(restored).windows.some(window => window.windowId === survey.windowId)).toBe(false))
    const returns = () => restored.main.webContents.send.mock.calls.filter(([channel, request]) => channel === WORKBENCH_WINDOW_REQUEST && request.action === 'return').map(([,request]) => request)
    expect(returns()).toContainEqual(expect.objectContaining({ windowId: survey.windowId, navigate: false }))
    const restoredRecall = snapshot(restored).windows.find(window => window.windowId === recall.windowId)!
    const returned = await restored.owner.call('app.window.return', { operationId: 'return-recall', windowId: recall.windowId!, documentGeneration: restoredRecall.documentGeneration! }, context)
    expect(returned.recordedOperation?.state).toBe('confirmed')
    expect(returns()).toContainEqual(expect.objectContaining({ windowId: recall.windowId, navigate: true }))
    expect((await restored.store.load()).state.windows.map(window => window.target)).toEqual([target])
  })
  it.each(['applied', 'rejected'] as const)('[window-return-receipt] retains one timed-out handoff and consumes its exact late result: %s', async outcome => {
    const f = await fixture(), identity = await opened(f), accept = f.owner.accept.bind(f.owner)
    let delayed: Parameters<WorkbenchWindows['accept']> | undefined
    vi.spyOn(f.owner, 'accept').mockImplementation((event, response) => {
      const request = f.main.webContents.send.mock.calls.find(([channel, value]) => channel === WORKBENCH_WINDOW_REQUEST && value.requestId === response.requestId)?.[1]
      if (request?.action === 'return' && !delayed) {
        delayed = [event, { ...response, outcome, message: outcome === 'rejected' ? 'Original placement refused' : null }]
        accept(event, { ...response, outcome: 'pending', stage: 'placement' })
      } else accept(event, response)
    })
    const input = { operationId: 'exact-slow-return', ...identity }
    vi.useFakeTimers()
    try {
      const returning = f.owner.call('app.window.return', input, context)
      await vi.waitFor(() => expect(delayed).toBeDefined())
      expect((await f.owner.call('app.window.return', { ...input, operationId: 'while-returning' }, context)).recordedOperation?.state).toBe('rejected')
      await vi.advanceTimersByTimeAsync(15_000)
      const unknown = (await returning).recordedOperation!
      expect(unknown.state).toBe('unknown')
      expect(unknown.message).toContain('original content placement to commit')
    } finally { vi.useRealTimers() }
    expect(f.children[0]!.destroyed).toBe(false)
    const before = f.main.webContents.send.mock.calls.filter(([channel, request]) => channel === WORKBENCH_WINDOW_REQUEST && request.action === 'return').length
    expect((await f.owner.call('app.window.return', input, context)).recordedOperation?.state).toBe('unknown')
    expect((await f.owner.call('app.window.return', { ...input, operationId: 'different-return' }, context)).recordedOperation?.state).toBe('rejected')
    expect(f.main.webContents.send.mock.calls.filter(([channel, request]) => channel === WORKBENCH_WINDOW_REQUEST && request.action === 'return')).toHaveLength(before)
    accept(...delayed!)
    await vi.waitFor(async () => expect((await f.owner.call('app.window.ls', { operationId: input.operationId }, context)).recordedOperation?.state).toBe(outcome === 'applied' ? 'confirmed' : 'rejected'))
    expect(f.children[0]!.destroyed).toBe(outcome === 'applied')
    await vi.waitFor(() => expect(snapshot(f).recordedOperation).toMatchObject({ input, state: outcome === 'applied' ? 'confirmed' : 'rejected' }))
    expect(f.nativeReturns).toHaveBeenCalledTimes(outcome === 'applied' ? 1 : 0)
    expect((await f.store.load()).state.windows).toHaveLength(outcome === 'applied' ? 0 : 1)
  })
  it.each([
    { focused: true, laterClick: false }, { focused: false, laterClick: false }, { focused: false, laterClick: true }, { focused: true, laterClick: true }
  ])('reconciles the original delayed Show window receipt with native focus $focused and later click $laterClick', async ({ focused, laterClick }) => {
    const f = await fixture(), identity = await opened(f)
    const native = f.children[0]!
    const focus = vi.spyOn(native, 'focus').mockImplementation(() => { native.focused = focused })
    const accept = f.owner.accept.bind(f.owner)
    let delayed: Parameters<WorkbenchWindows['accept']> | undefined
    vi.spyOn(f.owner, 'accept').mockImplementationOnce((event, response) => { delayed = [event, response] })
    const input = { ...identity, operationId: 'delayed-show' }
    vi.useFakeTimers()
    try {
      const showing = f.owner.call('app.window.focus', input, context)
      await vi.waitFor(() => expect(delayed).toBeDefined())
      await vi.advanceTimersByTimeAsync(15_000)
      expect((await showing).recordedOperation).toMatchObject({ input, state: 'unknown' })
    } finally { vi.useRealTimers() }
    const [event, response] = delayed!
    accept(event, { ...response, documentGeneration: 'other-generation' })
    accept(event, { ...response, windowId: 'other-window' })
    expect((await f.owner.call('app.window.focus', input, context)).recordedOperation?.state).toBe('unknown')
    if (laterClick) {
      focus.mockImplementation(() => { native.focused = true })
      expect((await f.owner.call('app.window.focus', { ...input, operationId: 'later-click' }, context)).recordedOperation?.state).toBe('confirmed')
    }
    accept(event, response)
    const confirmed = focused && !laterClick
    const expected = { input, ...identity, state: confirmed ? 'confirmed' : 'unknown',
      message: confirmed ? null : expect.stringContaining('Native focus') }
    await vi.waitFor(async () => {
      expect((await f.owner.call('app.window.ls', { operationId: input.operationId }, context)).recordedOperation).toMatchObject(expected)
      expect(snapshot(f).recordedOperation).toMatchObject(expected)
    })
    expect(focus).toHaveBeenCalledTimes(laterClick ? 2 : 1)
  })
  it.each(['original', 'blur', 'other window', 'later request', 'retired document'] as const)(
    'reconciles main window focus during original receipt persistence: %s', async cause => {
      const f = await fixture(), child = await opened(f)
      const [main] = (await f.owner.call('app.window.ls', {}, context)).windows
      const input = { operationId: 'original-main-focus', windowId: main!.windowId, documentGeneration: main!.documentGeneration! }
      f.main.focused = false
      vi.spyOn(f.main, 'focus').mockImplementation(() => {})
      const save = f.store.saveOperation.bind(f.store)
      vi.spyOn(f.store, 'saveOperation').mockImplementation(async operation => {
        await save(operation)
        if (operation.input.operationId !== input.operationId || operation.state !== 'unknown') return
        if (cause === 'later request') await f.owner.call('app.window.focus', { ...child, operationId: 'focus-another' }, context)
        if (cause === 'other window') f.children[0]!.emit('focus')
        if (cause === 'retired document') f.main.webContents.emit('render-process-gone')
        if (cause === 'blur') {
          f.main.focused = true; f.main.emit('focus')
          f.main.focused = false; f.main.emit('blur')
        }
        f.main.focused = true; f.main.emit('focus')
      })
      const result = await f.owner.call('app.window.focus', input, context)
      const expected = { input, state: cause === 'original' ? 'confirmed' : 'unknown' }
      expect(result.windows[0]?.focused).toBe(true)
      expect(result.recordedOperation).toMatchObject(expected)
      expect((await f.owner.call('app.window.ls', { operationId: input.operationId }, context)).recordedOperation).toMatchObject(expected)
      expect(await f.store.operation(input.operationId)).toMatchObject(expected)
    })
  it('confirms Show window when exact native focus follows the Renderer ACK during receipt persistence', async () => {
    const f = await fixture(), identity = await opened(f), native = f.children[0]!
    native.focused = false
    const focus = vi.spyOn(native, 'focus').mockImplementation(() => {})
    const input = { ...identity, operationId: 'native-focus-after-ack' }
    const save = f.store.saveOperation.bind(f.store)
    const writes: AppWindowOperation['state'][] = []
    vi.spyOn(f.store, 'saveOperation').mockImplementation(async operation => {
      const state = operation.state
      if (operation.input.operationId === input.operationId) writes.push(state)
      await save(operation)
      if (operation.input.operationId === input.operationId && state === 'unknown') {
        native.focused = true
        native.emit('focus')
      }
    })
    const shown = await f.owner.call('app.window.focus', input, context)
    expect(shown.windows.find(window => window.windowId === identity.windowId)).toMatchObject({ ...identity, focused: true })
    const receipt = { input, ...identity, state: 'confirmed', message: null }
    expect(shown.recordedOperation).toMatchObject(receipt)
    expect((await f.owner.call('app.window.ls', { operationId: input.operationId }, context)).recordedOperation).toMatchObject(receipt)
    expect(await f.store.operation(input.operationId)).toMatchObject(receipt)
    expect(snapshot(f).recordedOperation).toMatchObject(receipt)
    expect(writes).toEqual(['pending', 'unknown', 'confirmed'])
    expect(focus).toHaveBeenCalledTimes(1)
  })
  it('keeps exact native focus observed before the wait ends for the original late Renderer ACK', async () => {
    const f = await fixture(), identity = await opened(f), native = f.children[0]!
    native.focused = false
    vi.spyOn(native, 'focus').mockImplementation(() => {})
    const accept = f.owner.accept.bind(f.owner)
    let delayed: Parameters<WorkbenchWindows['accept']> | undefined
    vi.spyOn(f.owner, 'accept').mockImplementationOnce((event, response) => { delayed = [event, response] })
    const input = { ...identity, operationId: 'native-focus-before-late-ack' }
    vi.useFakeTimers()
    try {
      const showing = f.owner.call('app.window.focus', input, context)
      await vi.waitFor(() => expect(delayed).toBeDefined())
      native.focused = true
      native.emit('focus')
      await vi.advanceTimersByTimeAsync(15_000)
      expect((await showing).recordedOperation).toMatchObject({ input, state: 'unknown' })
    } finally { vi.useRealTimers() }
    accept(...delayed!)
    await vi.waitFor(async () => expect(await f.store.operation(input.operationId)).toMatchObject({ input, ...identity, state: 'confirmed' }))
  })
  it.each(['another window', 'later Show window', 'native blur', 'retired document'] as const)('keeps an original focus receipt unknown when superseded by %s before its ACK', async change => {
    const f = await fixture(), identity = await opened(f), native = f.children[0]!
    native.focused = false
    const focus = vi.spyOn(native, 'focus').mockImplementation(() => {})
    const accept = f.owner.accept.bind(f.owner)
    let delayed: Parameters<WorkbenchWindows['accept']> | undefined
    vi.spyOn(f.owner, 'accept').mockImplementationOnce((event, response) => { delayed = [event, response] })
    const input = { ...identity, operationId: 'superseded-show' }
    const showing = f.owner.call('app.window.focus', input, context)
    await vi.waitFor(() => expect(delayed).toBeDefined())
    if (change === 'another window') {
      f.main.focused = true
      f.main.emit('focus')
    } else if (change === 'later Show window') {
      focus.mockImplementation(() => { native.focused = true; native.emit('focus') })
      expect((await f.owner.call('app.window.focus', { ...identity, operationId: 'new-show' }, context)).recordedOperation?.state).toBe('confirmed')
    } else if (change === 'native blur') {
      native.focused = true
      native.emit('focus')
      native.focused = false
      native.emit('blur')
    } else {
      native.webContents.emit('render-process-gone')
    }
    native.focused = true
    native.emit('focus')
    accept(...delayed!)
    expect((await showing).recordedOperation).toMatchObject({ input, state: 'unknown' })
    expect(await f.store.operation(input.operationId)).toMatchObject({ input, state: 'unknown' })
  })
  it('does not attribute a later native click after publication to an unknown Show window', async () => {
    const f = await fixture(), identity = await opened(f), native = f.children[0]!
    native.focused = false
    vi.spyOn(native, 'focus').mockImplementation(() => {})
    const input = { ...identity, operationId: 'not-focused' }
    expect((await f.owner.call('app.window.focus', input, context)).recordedOperation?.state).toBe('unknown')
    native.focused = true
    native.emit('focus')
    const observed = await f.owner.call('app.window.ls', { operationId: input.operationId }, context)
    expect(observed.windows.find(window => window.windowId === identity.windowId)?.focused).toBe(true)
    expect(observed.recordedOperation).toMatchObject({ input, state: 'unknown' })
  })
  it('shows new and existing background shells without changing native input focus; explicit focus remains available', async () => {
    const f = await fixture(); f.main.focused = true
    const input = { operationId: 'background-shell', target, focus: false }
    const page = await f.owner.call('app.window.open', input, context)
    const child = f.children[0]!
    const calls = f.main.webContents.send.mock.calls
    const prepare = calls.findIndex(([channel, value]) => channel === WORKBENCH_WINDOW_REQUEST && value.action === 'prepare')
    expect(prepare).toBeGreaterThanOrEqual(0)
    expect(calls.slice(0, prepare)).toContainEqual([WORKBENCH_WINDOW_CHANGED, expect.objectContaining({
      windows: expect.arrayContaining([expect.objectContaining({ target, presentation: 'pending' })])
    })])
    expect(page.recordedOperation).toMatchObject({ state: 'confirmed', input })
    expect(child.visible).toBe(true); expect(child.focused).toBe(false); expect(f.main.focused).toBe(true)
    await f.owner.call('app.window.open', { ...input, operationId: 'same-background-shell' }, context)
    expect(f.children).toHaveLength(1); expect(child.focused).toBe(false)
    await expect(f.owner.call('app.window.open', { ...input, focus: true }, context)).rejects.toThrow('another original window intent')
    await f.owner.call('app.window.focus', { operationId: 'focus-background-shell', windowId: page.recordedOperation!.windowId!,
      documentGeneration: page.recordedOperation!.documentGeneration! }, context)
    expect(child.focused).toBe(true)
    const foreground = await f.owner.call('app.window.open', { operationId: 'explicit-open', target: { ...target, tabId: 'other-tab' } }, context)
    expect(foreground.recordedOperation?.state).toBe('confirmed'); expect(f.children[1]!.focused).toBe(true)
  })
  it('restores durable shells without acquiring focus from the current window', async () => {
    const previous = await fixture(); await opened(previous)
    const restored = await fixture(previous.store)
    await vi.waitFor(() => expect(restored.children).toHaveLength(1))
    await vi.waitFor(async () => expect((await restored.owner.call('app.window.ls', {}, context)).windows.find(window => window.target)?.presentation).toBe('visible'))
    expect(restored.children[0]!.visible).toBe(true); expect(restored.children[0]!.focused).toBe(false)
  })
  it('a late placement confirmation shows the original background shell without taking focus', async () => {
    const f = await fixture(), accept = f.owner.accept.bind(f.owner)
    let delayed: Parameters<WorkbenchWindows['accept']> | undefined
    vi.spyOn(f.owner, 'accept').mockImplementation((event, response) => {
      const request = f.main.webContents.send.mock.calls.find(([channel, value]) => channel === WORKBENCH_WINDOW_REQUEST && value.requestId === response.requestId)?.[1]
      if (request?.action === 'open') delayed = [event, response]
      else accept(event, response)
    })
    vi.useFakeTimers()
    try {
      const opening = f.owner.call('app.window.open', { operationId: 'late-background', target, focus: false }, context)
      await vi.waitFor(() => expect(delayed).toBeDefined())
      await vi.advanceTimersByTimeAsync(15_000)
      expect((await opening).recordedOperation?.state).toBe('unknown')
    }
    finally { vi.useRealTimers() }
    f.main.focused = true
    accept(...delayed!)
    await vi.waitFor(async () => expect((await f.owner.call('app.window.ls', { operationId: 'late-background' }, context)).recordedOperation?.state).toBe('confirmed'))
    expect(f.children).toHaveLength(1); expect(f.children[0]!.visible).toBe(true)
    expect(f.children[0]!.focused).toBe(false); expect(f.main.focused).toBe(true)
  })
  it('claims the original operation before disk I/O and refuses changed concurrent intent', async () => {
    const f = await fixture()
    const first = f.owner.call('app.window.open', { operationId: 'same', target }, context)
    await expect(f.owner.call('app.window.open', { operationId: 'same', target: { ...target, tabId: 'other' } }, context)).rejects.toThrow('claimed')
    expect((await first).recordedOperation?.state).toBe('confirmed')
    expect(f.children).toHaveLength(1)
    expect((await f.owner.call('app.window.open', { operationId: 'same', target }, context)).recordedOperation?.input).toEqual({ operationId: 'same', target })
    expect(f.children).toHaveLength(1)
  })
  it('does not start a native effect without its durable original operation intent', async () => {
    const f = await fixture(); f.store.journalFailure = 'pending'
    const page = await f.owner.call('app.window.open', { operationId: 'journal-unavailable', target }, context)
    expect(page.recordedOperation?.state).toBe('rejected'); expect(f.children).toHaveLength(0)
    expect((await f.owner.call('app.window.ls', { operationId: 'journal-unavailable' }, context)).recordedOperation).toEqual(page.recordedOperation)
  })
  it.each([
    { label: 'the same Region', first: { ...target, kind: 'region', regionId: 'region' }, second: { ...target, kind: 'region', regionId: 'region' } },
    { label: 'a Tab followed by its Region', first: target, second: { ...target, kind: 'region', regionId: 'region' } },
    { label: 'a Region followed by its Tab', first: { ...target, kind: 'region', regionId: 'region' }, second: target }
  ] as const)('keeps one native owner when distinct operations concurrently open $label', async ({ first, second }) => {
    const f = await fixture(), sizes: Array<(value: { width: number; height: number }) => void> = []
    f.owner.setNativeOwner({ beforeClosing: f.nativeReturns, windowSize: () => new Promise(resolve => sizes.push(resolve)) })
    const firstOpen = f.owner.call('app.window.open', { operationId: 'first-concurrent-open', target: first }, context)
    const secondOpen = f.owner.call('app.window.open', { operationId: 'second-concurrent-open', target: second }, context)
    await vi.waitFor(() => expect(sizes).toHaveLength(2), { timeout: 10000 })
    for (const finish of sizes) finish({ width: 840, height: 620 })
    const [one, two] = await Promise.all([firstOpen, secondOpen])
    // Disk intent persistence can admit either call first. Both must address
    // the same owner; overlap never grants a second native reservation.
    expect([one, two].some(page => page.recordedOperation?.state === 'confirmed')).toBe(true)
    expect(two.recordedOperation?.windowId).toBe(one.recordedOperation?.windowId)
    expect(f.children).toHaveLength(1)
    expect(f.tickets).toHaveLength(1)
    expect((await f.owner.call('app.window.ls', {}, context)).windows.filter(window => window.target)).toHaveLength(1)
    expect((await f.store.load()).state.windows).toHaveLength(1)
  })
  it('retains known native facts when the finished receipt cannot be persisted', async () => {
    const f = await fixture(); f.store.journalFailure = 'finished'
    const identity = await opened(f, 'receipt-unconfirmed')
    const read = await f.owner.call('app.window.ls', { operationId: 'receipt-unconfirmed' }, context)
    expect(read.recordedOperation).toMatchObject({ state: 'confirmed', ...identity })
    expect(await f.store.operation('receipt-unconfirmed')).toMatchObject({ state: 'pending' })
    await f.owner.call('app.window.open', { operationId: 'receipt-unconfirmed', target }, context)
    expect(f.children).toHaveLength(1)
  })
  it('persists the closed arrangement before destroying a returned shell', async () => {
    const f = await fixture(), identity = await opened(f)
    f.store.arrangementFailure = true
    const failed = await f.owner.call('app.window.return', { operationId: 'return-unconfirmed', ...identity }, context)
    expect(failed.recordedOperation?.state).toBe('unknown'); expect(f.children[0]!.destroyed).toBe(false)
    expect((await f.store.load()).state.windows).toHaveLength(1)
    f.store.arrangementFailure = false
    const returned = await f.owner.call('app.window.return', { operationId: 'return-confirmed', ...identity }, context)
    expect(returned.recordedOperation?.state).toBe('confirmed'); expect(f.children[0]!.destroyed).toBe(true)
    expect((await f.store.load()).state.windows).toEqual([])
  })
  it('returns a whole Tab without letting one contained native child own its Close', async () => {
    const f = await fixture(); await opened(f)
    const requestClose = vi.fn(() => true)
    f.owner.setNativeOwner({ beforeClosing: f.nativeReturns, requestClose })
    f.children[0]!.close()
    await vi.waitFor(() => expect(f.children[0]!.destroyed).toBe(true))
    expect(requestClose).not.toHaveBeenCalled()
    expect(f.nativeReturns).toHaveBeenCalledOnce()
  })
  it('lets the original native child own Close of its exact Region shell', async () => {
    const f = await fixture()
    const requestClose = vi.fn(() => true)
    f.owner.setNativeOwner({ beforeClosing: f.nativeReturns, requestClose })
    const page = await f.owner.call('app.window.open', { operationId: 'native-child-region',
      target: { ...target, kind: 'region', regionId: 'native-child' } }, context)
    expect(page.recordedOperation?.state).toBe('confirmed')
    f.children[0]!.close()
    expect(requestClose).toHaveBeenCalledExactlyOnceWith(f.children[0])
    expect(f.children[0]!.destroyed).toBe(false)
    expect(f.nativeReturns).not.toHaveBeenCalled()
  })
  it('guards one-use shells, original overlap and exact native Browser scope', async () => {
    const f = await fixture(), identity = await opened(f)
    expect(f.admissions).toMatchObject([{ first: { action: 'allow' }, repeated: { action: 'deny' } }])
    expect(f.owner.windowOpen(f.tickets[0] as never, () => {})).toEqual({ action: 'deny' })
    const overlap = await f.owner.call('app.window.open', { operationId: 'region', target: { ...target, kind: 'region', regionId: 'region' } }, context)
    expect(overlap.recordedOperation).toMatchObject({ state: 'rejected', ...identity }); expect(f.children).toHaveLength(1)
    const occurrence = { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId: 'region' }
    expect(() => f.owner.presentationWindow(undefined, occurrence)).toThrow('stale')
    expect(f.owner.presentationWindow(identity, occurrence)).toBe(f.children[0])
    expect(() => f.owner.windowForDocument({ ...identity, documentGeneration: 'older' })).toThrow('current')
  })
  it.each(['document action', 'native event'])('clears only the exact recovered native focus issue through its %s', async recovery => {
    const f = await fixture(), identity = await opened(f), native = f.children[0]!
    native.focused = false; native.focus = () => {}
    expect(f.owner.focusDocument(identity)).toBe(false)
    const issue = snapshot(f).issue
    expect(issue).not.toBeNull()
    f.main.focused = true; f.main.emit('focus')
    expect(snapshot(f).issue).toBe(issue)
    native.emit('focus')
    expect(snapshot(f).issue).toBe(issue)
    native.focus = () => { native.focused = true }
    if (recovery === 'document action') expect(f.owner.focusDocument(identity)).toBe(true)
    else { native.focused = true; native.emit('focus') }
    expect(snapshot(f).windows.find(window => window.windowId === identity.windowId)?.focused).toBe(true)
    expect(snapshot(f).issue).toBeNull()
  })
  it('retains an unrelated receipt warning when the original document focus recovers', async () => {
    const f = await fixture(), identity = await opened(f), native = f.children[0]!
    native.focused = false; native.focus = () => {}
    expect(f.owner.focusDocument(identity)).toBe(false)
    f.store.journalFailure = 'pending'
    await f.owner.call('app.window.open', { operationId: 'unpersisted-other-window', target: { ...target, tabId: 'other-tab' } }, context)
    const issue = snapshot(f).issue
    expect(issue).toContain('persistence is unconfirmed')
    native.focused = true; native.emit('focus')
    expect(f.owner.focusDocument(identity)).toBe(true)
    expect(snapshot(f).issue).toBe(issue)
    f.store.journalFailure = 'none'
    expect((await f.owner.call('app.window.return', { operationId: 'return-with-original-receipt-warning', ...identity }, context)).recordedOperation?.state).toBe('confirmed')
    expect(snapshot(f).issue).toBe(issue)
  })
  it('retires only the exact focus cause after its original window has returned', async () => {
    const f = await fixture(), identity = await opened(f), native = f.children[0]!
    native.focused = false; native.focus = () => {}
    expect(f.owner.focusDocument(identity)).toBe(false)
    expect(snapshot(f).issue).not.toBeNull()
    const returned = await f.owner.call('app.window.return', { operationId: 'return-original-focus-cause', ...identity }, context)
    expect(returned.recordedOperation?.state).toBe('confirmed')
    expect(native.destroyed).toBe(true)
    expect(snapshot(f).windows.some(window => window.windowId === identity.windowId)).toBe(false)
    expect(snapshot(f).issue).toBeNull()
  })
  it('retains another original window focus cause when an unrelated window returns', async () => {
    const f = await fixture(), first = await opened(f)
    const other = await f.owner.call('app.window.open', { operationId: 'another-original-window', target: { ...target, tabId: 'other-tab' } }, context)
    const identity = { windowId: other.recordedOperation!.windowId!, documentGeneration: other.recordedOperation!.documentGeneration! }, native = f.children[1]!
    native.focused = false; native.focus = () => {}
    expect(f.owner.focusDocument(identity)).toBe(false)
    const issue = snapshot(f).issue
    expect(issue).not.toBeNull()
    expect((await f.owner.call('app.window.return', { operationId: 'return-unrelated-original-window', ...first }, context)).recordedOperation?.state).toBe('confirmed')
    expect(snapshot(f).issue).toBe(issue)
  })
  it.each(['main', 'child'])('retires the exact %s document focus cause when its original Renderer document retires', async kind => {
    const f = await fixture()
    const descriptor = (await f.owner.call('app.window.ls', {}, context)).windows[0]!
    const original = kind === 'child' ? await opened(f) : { windowId: descriptor.windowId, documentGeneration: descriptor.documentGeneration! }
    const native = kind === 'child' ? f.children[0]! : f.main
    native.focused = false; native.focus = () => {}
    expect(f.owner.focusDocument(original)).toBe(false)
    expect(snapshot(f).issue).not.toBeNull()
    f.main.webContents.emit('did-start-navigation', {}, _historyFixtureFileUrl("app/index.html"), false, true)
    const current = await f.owner.rendererReady({ sender: f.main.webContents, senderFrame: f.main.webContents.mainFrame } as never)
    if (kind === 'child') await vi.waitFor(() => expect(f.children).toHaveLength(2))
    else { expect(current.windowId).toBe(original.windowId); expect(current.documentGeneration).not.toBe(original.documentGeneration) }
    expect(() => f.owner.focusDocument(original)).toThrow('current')
    expect(snapshot(f).issue).toBeNull()
  })
  it('retains an unrelated receipt warning when the original Main document retires', async () => {
    const f = await fixture(), descriptor = (await f.owner.call('app.window.ls', {}, context)).windows[0]!
    f.main.focused = false; f.main.focus = () => {}
    expect(f.owner.focusDocument({ windowId: descriptor.windowId, documentGeneration: descriptor.documentGeneration! })).toBe(false)
    f.store.journalFailure = 'pending'
    await f.owner.call('app.window.open', { operationId: 'unpersisted-window-before-main-reload', target }, context)
    const issue = snapshot(f).issue
    expect(issue).toContain('persistence is unconfirmed')
    f.main.webContents.emit('did-start-navigation', {}, _historyFixtureFileUrl("app/index.html"), false, true)
    await f.owner.rendererReady({ sender: f.main.webContents, senderFrame: f.main.webContents.mainFrame } as never)
    expect(snapshot(f).issue).toBe(issue)
  })
  it('ignores a retired native focus event and stale document when the current focus is unknown', async () => {
    const f = await fixture(), original = await opened(f), retired = f.children[0]!
    retired.webContents.emit('render-process-gone')
    await vi.waitFor(() => expect(retired.destroyed).toBe(true))
    const reopened = await f.owner.call('app.window.open', { operationId: 'reopen-for-current-focus', target }, context)
    const current = { windowId: reopened.recordedOperation!.windowId!, documentGeneration: reopened.recordedOperation!.documentGeneration! }
    expect(current.windowId).toBe(original.windowId); expect(current.documentGeneration).not.toBe(original.documentGeneration)
    const native = f.children[1]!
    native.focused = false; native.focus = () => {}
    expect(f.owner.focusDocument(current)).toBe(false)
    const issue = snapshot(f).issue
    retired.focused = true; retired.emit('focus')
    expect(() => f.owner.focusDocument(original)).toThrow('current')
    expect(snapshot(f).issue).toBe(issue)
    expect(snapshot(f).windows.find(window => window.windowId === current.windowId)?.focused).toBe(false)
  })
  it.each([
    { name: 'whole Tab in another Group', owned: target, requested: { ...target, groupId: 'other-group' } },
    { name: 'same Region in another Group', owned: { ...target, kind: 'region' as const, regionId: 'original-region' }, requested: { ...target, kind: 'region' as const, regionId: 'original-region', groupId: 'other-group' } },
    { name: 'parent Tab in another display Workspace', owned: { ...target, kind: 'region' as const, regionId: 'original-region' }, requested: { ...target, displayWorkspaceId: 'other-display' } }
  ])('locates the already borrowed original entity across occurrences: $name', async ({ owned, requested }) => {
    const f = await fixture()
    const first = await f.owner.call('app.window.open', { operationId: 'first-original-occurrence', target: owned }, context)
    expect(first.recordedOperation?.state).toBe('confirmed')
    const requests = f.main.webContents.send.mock.calls.filter(([channel]) => channel === WORKBENCH_WINDOW_REQUEST).length
    const second = await f.owner.call('app.window.open', { operationId: 'same-entity-other-occurrence', target: requested }, context)
    expect(second.recordedOperation).toMatchObject({ state: 'rejected', input: { operationId: 'same-entity-other-occurrence', target: requested }, windowId: first.recordedOperation!.windowId, documentGeneration: first.recordedOperation!.documentGeneration })
    expect(f.children).toHaveLength(1)
    expect(f.main.webContents.send.mock.calls.filter(([channel]) => channel === WORKBENCH_WINDOW_REQUEST)).toHaveLength(requests)
  })
  it('keeps distinct original Regions independently movable across display occurrences', async () => {
    const f = await fixture()
    for (const [regionId, groupId] of [['first-region', 'group'], ['second-region', 'other-group']]) {
      const page = await f.owner.call('app.window.open', { operationId: regionId!, target: { ...target, kind: 'region', regionId: regionId!, groupId: groupId! } }, context)
      expect(page.recordedOperation?.state).toBe('confirmed')
    }
    expect(f.children).toHaveLength(2)
  })
  it.each(['navigation', 'crash'])('revokes a departed child document before any projection can reuse it: %s', async kind => {
    const f = await fixture(), identity = await opened(f)
    if (kind === 'navigation') { f.children[0]!.webContents.emit('did-finish-load'); f.children[0]!.webContents.emit('did-start-navigation', {}, new URL("?replacement", _historyFixtureFileUrl("app/workbench-window.html")).href, false, true) }
    else f.children[0]!.webContents.emit('render-process-gone')
    expect(() => f.owner.windowForDocument(identity)).toThrow('current')
    await vi.waitFor(() => expect(f.children[0]!.destroyed).toBe(true))
    const reopened = await f.owner.call('app.window.open', { operationId: 'reopen-original-shell', target }, context)
    expect(reopened.recordedOperation?.state).toBe('confirmed'); expect(reopened.recordedOperation?.windowId).toBe(identity.windowId)
    expect(reopened.recordedOperation?.documentGeneration).not.toBe(identity.documentGeneration)
    expect(f.children).toHaveLength(2)
  })
  it.each(['rejected', 'unconfirmed'] as const)('retains a departed original shell until its exact host return is confirmed: %s', async outcome => {
    const f = await fixture(), identity = await opened(f)
    f.outcomes.push(outcome)
    f.children[0]!.webContents.emit('render-process-gone')
    expect(() => f.owner.windowForDocument(identity)).toThrow('current')
    await vi.waitFor(() => expect(f.main.webContents.send.mock.calls.some(call => call[1]?.issue?.includes('old shell and original workface remain'))).toBe(true))
    expect(f.children[0]!.destroyed).toBe(false)
    expect(f.nativeReturns).not.toHaveBeenCalled()
    expect(() => f.owner.presentationWindow(undefined, { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId: 'region' })).toThrow('stale')
    f.outcomes.push(outcome)
    const stillUnknown = await f.owner.call('app.window.open', { operationId: 'unconfirmed-original-return', target }, context)
    expect(stillUnknown.recordedOperation?.state).toBe('unknown')
    expect(f.children).toHaveLength(1); expect(f.children[0]!.destroyed).toBe(false)
    expect(f.nativeReturns).not.toHaveBeenCalled()
    f.outcomes.push(outcome)
    const retryUnknown = await f.owner.call('app.window.open', { operationId: 'unconfirmed-original-return', target }, context)
    expect(retryUnknown.recordedOperation?.state).toBe('unknown')
    expect(f.children).toHaveLength(1); expect(f.children[0]!.destroyed).toBe(false)
    expect(f.nativeReturns).not.toHaveBeenCalled()
    f.main.close(); expect(f.main.destroyed).toBe(false); expect(f.main.visible).toBe(false)
    const recovered = await f.owner.call('app.window.open', { operationId: 'recover-original-return', target }, context)
    expect(recovered.recordedOperation?.state).toBe('confirmed')
    expect(recovered.recordedOperation?.windowId).toBe(identity.windowId)
    expect(recovered.recordedOperation?.documentGeneration).not.toBe(identity.documentGeneration)
    expect(f.nativeReturns).toHaveBeenCalledExactlyOnceWith(f.children[0])
    expect(f.children[0]!.destroyed).toBe(true); expect(f.children).toHaveLength(2)
  })
  it('reveals the original Main when the last visible child returns after document departure', async () => {
    const f = await fixture(); await opened(f)
    f.main.close(); expect(f.main.visible).toBe(false); expect(f.main.destroyed).toBe(false)
    f.children[0]!.webContents.emit('render-process-gone')
    await vi.waitFor(() => expect(f.children[0]!.destroyed).toBe(true))
    expect(f.main.visible).toBe(true); expect(f.main.destroyed).toBe(false)
  })
  it('keeps geometry observations local while preserving queried bounds, durable placement and visibility', async () => {
    const f = await fixture(), child = await opened(f), moved = f.children[0]!
    for (let index = 0; index < 8; index++) {
      await f.owner.call('app.window.open', { operationId: 'background-' + index,
        target: { ...target, tabId: 'unrelated-' + index }, focus: false }, context)
      f.children.at(-1)!.hide()
    }
    const hiddenReads = f.children.slice(1).map(window => vi.spyOn(window, 'getBounds'))
    const changes = () => f.main.webContents.send.mock.calls.filter(([channel]) => channel === WORKBENCH_WINDOW_CHANGED)
    const before = changes().length
    for (const window of [f.main, moved]) for (let index = 0; index < 10; index++) {
      window.bounds.x++; window.bounds.width++
      window.emit('move'); window.emit('resize')
    }
    expect(hiddenReads.map(read => read.mock.calls.length)).toEqual(Array(8).fill(0))
    expect(changes()).toHaveLength(before)
    const { windows } = await f.owner.call('app.window.ls', {}, context)
    expect(windows[0]?.bounds).toEqual(f.main.bounds)
    expect(windows.find(window => window.windowId === child.windowId)?.bounds).toEqual(moved.bounds)
    await vi.waitFor(async () => {
      const saved = (await f.store.load()).state.windows.find(window => window.windowId === child.windowId)
      expect(saved?.geometry).toMatchObject(moved.bounds)
    })
    moved.hide(); moved.emit('hide')
    expect(snapshot(f).windows.find(window => window.windowId === child.windowId)?.presentation).toBe('hidden')
  })
  it('restores original window and target identities with a new native document', async () => {
    const f = await fixture(), identity = await opened(f)
    f.children[0]!.bounds = { x: 120, y: 70, width: 800, height: 600 }
    await f.owner.prepareQuit(); f.owner.dispose()
    const next = await fixture(f.store)
    await vi.waitFor(() => expect(next.children).toHaveLength(1))
    const page = await next.owner.call('app.window.ls', {}, context)
    const restored = page.windows.find(window => window.windowId === identity.windowId)!
    expect(restored.target).toEqual(target); expect(restored.documentGeneration).not.toBe(identity.documentGeneration)
    expect(JSON.parse(await readFile(join(f.directory, 'windows.json'), 'utf8')).windows[0].geometry).toMatchObject({ width: 800, height: 600 })
  })
})


it('[window-return] captures trusted original context before launch, persists it and distinguishes explicit return', async () => {
  const f = await fixture()
  const reference = { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId: 'exact-page' }
  const original = { surface: 'survey', reference, selection: { kind: 'page', regionId: 'exact-page', browserId: 'original-browser' } }
  f.setReturnContext(original)
  const identity = await opened(f, 'context-open')
  const saved = JSON.parse(await readFile(join(f.directory, 'windows.json'), 'utf8'))
  expect(saved.windows[0].returnContext).toEqual(original)
  const open = f.main.webContents.send.mock.calls.find(([channel, request]) => channel === WORKBENCH_WINDOW_REQUEST && request.action === 'open')![1]
  expect(open.returnContext).toEqual(original)
  f.setReturnContext({ ...original, surface: 'space', view: 'tab' })
  const returned = await f.owner.call('app.window.return', { operationId: 'context-return', ...identity }, context)
  expect(returned.recordedOperation?.state).toBe('confirmed')
  const returning = f.main.webContents.send.mock.calls.findLast(([channel, request]) => channel === WORKBENCH_WINDOW_REQUEST && request.action === 'return')![1]
  expect(returning).toMatchObject({ navigate: true, returnContext: original })
  expect(f.children[0]!.destroyed).toBe(true)
})
it('[window-return] unknown origin leaves the healthy window open and does not guess Space', async () => {
  const f = await fixture()
  f.setReturnContext({ surface: 'survey', reference: { displayWorkspaceId: 'different', groupId: 'group', tabId: 'tab', regionId: 'region' } })
  await opened(f, 'unknown-origin')
  expect(f.children[0]!.destroyed).toBe(false)
  const open = f.main.webContents.send.mock.calls.find(([channel, request]) => channel === WORKBENCH_WINDOW_REQUEST && request.action === 'open')![1]
  expect(open.returnContext).toBeNull()
  expect(snapshot(f).issue).toContain('return context remains unconfirmed')
  const second = await f.owner.call('app.window.open', { operationId: 'another-unknown-origin', target: { ...target, tabId: 'another-tab' } }, context)
  const first = await f.owner.call('app.window.ls', { operationId: 'unknown-origin' }, context)
  await f.owner.call('app.window.return', { operationId: 'return-first-unknown-origin', windowId: first.recordedOperation!.windowId!, documentGeneration: first.recordedOperation!.documentGeneration! }, context)
  expect(snapshot(f).issue).toContain(second.recordedOperation!.windowId!)
  expect(snapshot(f).issue).not.toContain(first.recordedOperation!.windowId!)
  await f.owner.call('app.window.return', { operationId: 'return-second-unknown-origin', windowId: second.recordedOperation!.windowId!, documentGeneration: second.recordedOperation!.documentGeneration! }, context)
  expect(snapshot(f).issue).toBeNull()
})
it('[window-return] recovery keeps original stored context without automatic navigation', async () => {
  const first = await fixture()
  const original = { surface: 'focus', reference: { displayWorkspaceId: 'workspace', groupId: 'group', tabId: 'tab', regionId: 'region' }, view: 'region' }
  first.setReturnContext(original); await opened(first, 'restart-context')
  const restored = await fixture(first.store)
  await vi.waitFor(() => expect(restored.children).toHaveLength(1))
  const open = restored.main.webContents.send.mock.calls.find(([channel, request]) => channel === WORKBENCH_WINDOW_REQUEST && request.action === 'open')![1]
  expect(open.returnContext).toEqual(original)
  expect(open.navigate).toBeUndefined()
  restored.children[0]!.webContents.emit('render-process-gone')
  await vi.waitFor(() => expect(restored.main.webContents.send.mock.calls.some(([channel, request]) => channel === WORKBENCH_WINDOW_REQUEST && request.action === 'return')).toBe(true))
  const returning = restored.main.webContents.send.mock.calls.findLast(([channel, request]) => channel === WORKBENCH_WINDOW_REQUEST && request.action === 'return')![1]
  expect(returning.returnContext).toEqual(original); expect(returning.navigate).not.toBe(true)
})

it.each([null, { surface: 'unread-original', original: ['keep', 'these', 'bytes'] }])('[window-return] restored unread origin keeps its raw source and a nonblocking service notice: %j', async raw => {
  const first = await fixture(); await opened(first, 'unread-restart-context')
  const { state: saved } = await first.store.load()
  expect(saved.windows).toHaveLength(1)
  await first.store.save({ ...saved, windows: saved.windows.map(record => ({ ...record, returnContext: raw })) })
  const restored = await fixture(first.store)
  await vi.waitFor(() => expect(restored.children).toHaveLength(1))
  const open = restored.main.webContents.send.mock.calls.find(([channel, request]) => channel === WORKBENCH_WINDOW_REQUEST && request.action === 'open')![1]
  expect(open.returnContext).toBeNull(); expect(restored.children[0]!.destroyed).toBe(false)
  expect(snapshot(restored).issue).toContain('return context remains unconfirmed')
  await restored.owner.prepareQuit()
  expect((await first.store.load()).state.windows[0]!.returnContext).toEqual(raw)
})

it('[window-return-receipt] an old return ACK cannot close a reopened native document', async () => {
  const f = await fixture(), original = await opened(f), accept = f.owner.accept.bind(f.owner)
  const oldOperation = 'return-before-document-retirement'
  let delayed: Parameters<WorkbenchWindows['accept']> | undefined
  vi.spyOn(f.owner, 'accept').mockImplementation((event, response) => {
    const request = f.main.webContents.send.mock.calls.find(([channel, value]) => channel === WORKBENCH_WINDOW_REQUEST && value.requestId === response.requestId)?.[1]
    if (request?.action === 'return' && request.operationId === oldOperation) delayed = [event, response]
    else accept(event, response)
  })
  vi.useFakeTimers()
  try {
    const returning = f.owner.call('app.window.return', { operationId: oldOperation, ...original }, context)
    await vi.waitFor(() => expect(delayed).toBeDefined())
    await vi.advanceTimersByTimeAsync(15_000)
    expect((await returning).recordedOperation?.state).toBe('unknown')
  } finally { vi.useRealTimers() }
  f.children[0]!.webContents.emit('render-process-gone')
  await vi.waitFor(() => expect(f.children[0]!.destroyed).toBe(true))
  const reopened = await f.owner.call('app.window.open', { operationId: 'reopen-after-old-return', target }, context)
  expect(reopened.recordedOperation?.state).toBe('confirmed')
  expect(reopened.recordedOperation?.windowId).toBe(original.windowId)
  expect(reopened.recordedOperation?.documentGeneration).not.toBe(original.documentGeneration)
  const current = f.children[1]!, nativeReturns = f.nativeReturns.mock.calls.length
  accept(...delayed!)
  await f.store.flush()
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(f.nativeReturns).toHaveBeenCalledTimes(nativeReturns)
  expect(current.destroyed).toBe(false)
  const page = await f.owner.call('app.window.ls', { operationId: oldOperation }, context)
  expect(page.recordedOperation?.state).toBe('unknown')
  expect(page.windows.find(window => window.windowId === original.windowId)).toMatchObject({
    documentGeneration: reopened.recordedOperation!.documentGeneration, presentation: 'visible'
  })
  expect((await f.store.load()).state.windows).toHaveLength(1)
})

it('[window-return-receipt] a document retired during native handoff cannot remove its replacement', async () => {
  const f = await fixture(), original = await opened(f)
  let release!: () => void
  f.nativeReturns.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  const returning = f.owner.call('app.window.return', { operationId: 'native-handoff-before-retirement', ...original }, context)
  await vi.waitFor(() => expect(release).toBeDefined())
  const duplicate = await f.owner.call('app.window.return', { operationId: 'duplicate-while-native-handoff', ...original }, context)
  expect(duplicate.recordedOperation?.state).toBe('rejected')
  expect(f.nativeReturns).toHaveBeenCalledTimes(1)
  f.children[0]!.webContents.emit('render-process-gone')
  await vi.waitFor(() => expect(f.children[0]!.destroyed).toBe(true))
  const reopened = await f.owner.call('app.window.open', { operationId: 'reopen-during-native-handoff', target }, context)
  expect(reopened.recordedOperation?.state).toBe('confirmed')
  expect(reopened.recordedOperation?.windowId).toBe(original.windowId)
  expect(reopened.recordedOperation?.documentGeneration).not.toBe(original.documentGeneration)
  release()
  expect((await returning).recordedOperation?.state).toBe('unknown')
  expect(f.children[1]!.destroyed).toBe(false)
  const page = await f.owner.call('app.window.ls', {}, context)
  expect(page.windows.find(window => window.windowId === original.windowId)).toMatchObject({
    documentGeneration: reopened.recordedOperation!.documentGeneration, presentation: 'visible'
  })
  expect((await f.store.load()).state.windows).toHaveLength(1)
})

it('covers edits during the arrangement flush and keeps native close protection on a failed final Renderer save', async () => {
  const f = await fixture()
  await opened(f)
  const order: string[] = []
  const flush = f.store.flush.bind(f.store)
  vi.spyOn(f.store, 'flush').mockImplementation(async () => {
    await flush()
    order.push('arrangement saved')
  })
  await expect(f.owner.prepareQuit(async () => {
    order.push('renderer save')
    if (order.includes('arrangement saved')) throw new Error('new edit not saved')
  })).rejects.toThrow('new edit not saved')
  expect(order).toEqual(['renderer save', 'arrangement saved', 'renderer save'])
  f.main.close()
  expect(f.main.destroyed).toBe(false)
  expect(f.children[0]!.destroyed).toBe(false)
  await f.owner.prepareQuit(async () => { order.push('renderer retry') })
  expect(order.slice(-2)).toEqual(['arrangement saved', 'renderer retry'])
  f.main.close()
  expect(f.main.destroyed).toBe(true)
})

it('saves the latest child bounds when a move overtakes the original native Quit receipt', async () => {
  const f = await fixture()
  const openedChild = await opened(f)
  const child = f.children[0]!
  let captures = 0, notify!: () => void
  const flushed = new Promise<void>(resolve => { notify = resolve })
  const flush = f.store.flush.bind(f.store)
  vi.spyOn(f.store, 'flush').mockImplementation(async () => { await flush(); notify() })
  await f.owner.prepareQuit(async () => {
    if (++captures === 1) {
      await flushed
      await new Promise<void>(resolve => setImmediate(resolve))
      child.bounds.x = 407
      child.emit('move')
    }
  })
  child.close()
  expect(child.destroyed).toBe(true)
  const restored = await new WorkbenchWindowStore(f.store.path).load()
  expect(restored.state.windows).toMatchObject([{ windowId: openedChild.windowId, geometry: { x: 407 } }])
  expect(captures).toBe(2)
})

it('rechecks the last child move even when the user returns to the first position during Quit', async () => {
  const f = await fixture()
  await opened(f)
  const child = f.children[0]!, initial = child.bounds.x
  const flush = f.store.flush.bind(f.store)
  let notify!: () => void
  const flushed = new Promise<void>(resolve => { notify = resolve })
  vi.spyOn(f.store, 'flush').mockImplementation(async () => { await flush(); notify() })
  let captures = 0
  await f.owner.prepareQuit(async () => {
    if (++captures !== 1) return
    await flushed
    await new Promise<void>(resolve => setImmediate(resolve))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      child.bounds.x = initial + 120
      child.emit('move')
      await vi.advanceTimersByTimeAsync(150)
      await flush()
      const interim = await new WorkbenchWindowStore(f.store.path).load()
      expect(interim.state.windows[0]!.geometry.x).toBe(initial + 120)
      child.bounds.x = initial
      child.emit('move')
    } finally { vi.useRealTimers() }
  })
  child.close()
  const restored = await new WorkbenchWindowStore(f.store.path).load()
  expect(restored.state.windows[0]!.geometry.x).toBe(initial)
  expect(captures).toBe(2)
})

it('bounds a stalled native Quit flush, still saves the Renderer, and never grants late close permission', async () => {
  const f = await fixture()
  await opened(f)
  const save = vi.fn(async () => {})
  let release!: () => void, started!: () => void
  const held = new Promise<void>(resolve => { release = resolve }), entered = new Promise<void>(resolve => { started = resolve })
  vi.spyOn(f.store, 'flush').mockImplementationOnce(async () => { started(); await held })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const saving = f.owner.prepareQuit(save).then(() => null, error => error)
    await entered
    expect(save).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await saving).toMatchObject({ message: expect.stringContaining('five seconds') })
    release()
    await new Promise<void>(resolve => setImmediate(resolve))
    f.main.close()
    expect(f.main.destroyed).toBe(false)
    expect(f.children[0]!.destroyed).toBe(false)
    await f.owner.prepareQuit(save)
    f.main.close()
    expect(f.main.destroyed).toBe(true)
  } finally { release(); vi.useRealTimers() }
})

it('restores native close protection after a cancelled Quit and rejects repeatedly moving child bounds', async () => {
  const f = await fixture()
  await opened(f)
  const child = f.children[0]!
  await f.owner.prepareQuit()
  f.owner.cancelQuit()
  f.main.close()
  expect(f.main.destroyed).toBe(false)
  expect(child.destroyed).toBe(false)
  const move = vi.fn(async () => {
    await new Promise<void>(resolve => setImmediate(resolve))
    child.bounds.y += 10
    child.emit('move')
  })
  await expect(f.owner.prepareQuit(move)).rejects.toThrow('positions changed again')
  expect(move).toHaveBeenCalledTimes(2)
  f.main.close()
  expect(f.main.destroyed).toBe(false)
  await f.owner.prepareQuit()
  child.close()
  f.main.close()
  expect(f.main.destroyed).toBe(true)
  expect((await new WorkbenchWindowStore(f.store.path).load()).state.windows[0]?.geometry.y).toBe(child.bounds.y)
})

import { randomUUID } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { parseAppCaptureTarget, type AppCaptureTarget } from '@agentmux/core/control'
import { DeviceAuthority } from '../../../packages/core/src/device-authority.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.js'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service.js'
import { createAgentNotifier } from '../src/main/agent-notifier.js'
import { AppCaptureSource } from '../src/main/app-capture.js'
import { createAppCapturePort } from '../src/main/app-capture-owner.js'
import { AppRecordingOwner } from '../src/main/app-recording.js'
import { publishCapturePage, publishCaptureSettings } from '../src/renderer/src/lib/capture-presentation.js'

const native = vi.hoisted(() => ({
  notices: [] as (EventEmitter & { options: unknown })[],
  deliver: (notice: EventEmitter) => { notice.emit('show') },
  append: vi.fn(), finish: vi.fn(async () => Buffer.from('1a45dfa3', 'hex'))
}))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    Notification: class extends EventEmitter {
      static isSupported() { return true }
      constructor(readonly options: unknown) { super(); native.notices.push(this) }
      show() { native.deliver(this) }
      close() { this.emit('close') }
    },
    nativeImage: { createFromBitmap: () => ({
      getSize: () => ({ width: 1, height: 1 }),
      toPNG: () => Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    }) }
  }
})
vi.mock('../src/main/app-recording-encoder.js', () => ({
  AppRecordingEncoder: { start: async () => ({ width: 1, height: 1, append: native.append,
    finish: native.finish, dispose: () => {} }) }
}))

const target = { windowId: 'window', documentGeneration: 'generation' }
const human = { ...target, surface: 'human-context' } as const
const region = { kind: 'region', displayWorkspaceId: 'display', groupId: 'group', tabId: 'tab', regionId: 'region' } as const
const local = { principal: { kind: 'user', id: `local-user:${process.getuid?.() ?? 'current'}` }, transport: 'unix' } as const
const device = { principal: { kind: 'device', id: 'device' }, transport: 'unix' } as const
const denied = { code: 'CONTROL_PERMISSION_DENIED' }
const cleanups: (() => Promise<void>)[] = []

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'agentmux-capture-'))
  const root = Object.assign(new EventTarget(), { dataset: {} }) as HTMLElement
  const present = (surface: string, ready = true, settings = false) => publishCapturePage(root, { surface, ready, settings })
  present('space')
  const occurrence = { dataset: { workbenchRegionReference: 'primary:["display","group","tab","region"]' },
    checkVisibility: () => true, closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1 }) }
  const document = { documentElement: root, querySelectorAll: () => [occurrence] }
  const worldContext = { document, Event, innerWidth: 1, innerHeight: 1 }
  const pixel = { resize: () => ({ toBitmap: () => Buffer.alloc(4) }) }
  const capture = vi.fn(async () => pixel)
  const webContents = { id: 1, isDestroyed: () => false, capturePage: capture, getZoomFactor: () => 1,
    executeJavaScriptInIsolatedWorld: async (world: number, scripts: { code: string }[]) => {
      expect(world).toBe(998)
      return structuredClone(await runInNewContext(scripts[0]!.code, worldContext))
    } }
  const window = { webContents, contentView: { children: [] }, isDestroyed: () => false, getContentSize: () => [1, 1],
    isVisible: () => true, isMinimized: () => false, focus: vi.fn(), restore: vi.fn(), show: vi.fn() }
  const resolve = vi.fn(() => window as never)
  const activate = vi.fn()
  const notifier = createAgentNotifier({ window: window as never, onActivate: activate })
  const source = new AppCaptureSource({ windowForDocument: resolve }, { captureWorkbenchViews: () => [] }, notifier.announce)
  const recordings = new AppRecordingOwner({ directory, prepare: source.prepare.bind(source) })
  const captures = createAppCapturePort(source, recordings)
  const rpc = new AgentMuxRpcService({ captures })
  cleanups.push(async () => { notifier.dispose(); await rpc.dispose(); await recordings.dispose(); await rm(directory, { recursive: true, force: true }) })
  return { directory, root, present, capture, pixel, window, resolve, activate, rpc, captures, recordings, worldContext,
    shot: (target: AppCaptureTarget, context: Parameters<typeof rpc.call>[2] = local) => rpc.call('app.capture', { target }, context) }
}

afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  native.deliver = notice => { notice.emit('show') }
  native.notices.length = 0
  native.append.mockReset(); native.finish.mockReset()
})

it('uses the committed surface and a confirmed silent banner, without focusing a window or activating a Session', async () => {
  const { present, capture, window, shot, activate } = await fixture()
  present('human-context')
  native.deliver = () => {}
  const pending = shot(human)
  await vi.waitFor(() => expect(native.notices).toHaveLength(1))
  expect(capture).not.toHaveBeenCalled()
  const notice = native.notices[0]!
  expect(notice.options).toMatchObject({ silent: true, title: expect.stringContaining('截图') })
  notice.emit('show')
  expect((await pending).target).toEqual(human)
  notice.emit('click')
  expect(notice.eventNames()).toEqual([])
  expect(capture).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 0, width: 1, height: 1 }, { stayHidden: true, stayAwake: true })
  for (const action of [window.restore, window.focus, window.show, activate]) expect(action).not.toHaveBeenCalled()
})

it('keeps ordinary authenticated observations and exact Region crops while rejecting scripts and ambiguous targets', async () => {
  const { shot, captures } = await fixture()
  for (const surface of ['space', 'focus', 'goals', 'survey', 'recall', 'human-context']) {
    expect(parseAppCaptureTarget({ ...target, surface })).toEqual({ ...target, surface })
  }
  for (const extra of [{ surface: 'settings' }, { surface: 'space', region }, { originalLocalUser: true }, { script: 'focus()' }]) {
    expect(() => parseAppCaptureTarget({ ...target, ...extra })).toThrow()
  }
  expect((await shot({ ...target, region }, device)).target.region).toEqual(region)
  expect((await captures.call('app.capture', { target }, { actor: { kind: 'agent', id: 'agent' } })).target).toEqual(target)
  expect(native.notices).toHaveLength(2)
})

it('rejects covered Regions before a banner or after sampling while keeping an independent window observable', async () => {
  const { root, present, shot, resolve, capture, pixel, window } = await fixture()
  root.addEventListener('agentmux-capture-observe', () => { present('space', false) }, { once: true })
  await expect(shot({ ...target, region }, device)).rejects.toMatchObject({ code: 'APP_CAPTURE_UNAVAILABLE' })
  expect(native.notices).toHaveLength(0)
  expect(capture).not.toHaveBeenCalled()
  present('space')
  capture.mockImplementationOnce(async () => { present('space', false); return pixel })
  await expect(shot({ ...target, region }, device)).rejects.toMatchObject({ code: 'APP_CAPTURE_UNAVAILABLE' })
  delete root.dataset.capturePage
  resolve.mockImplementation((...args: unknown[]) => (args.length ? window : {}) as never)
  expect((await shot({ ...target, region }, device)).target.region).toEqual(region)
})

it('refuses unverified users before Unix forwarding, including legacy windows and recording IDs', async () => {
  const forwardControl = vi.fn(async () => { throw new Error('Must not forward') })
  const rpc = new AgentMuxRpcService({ forwardControl })
  cleanups.push(() => rpc.dispose())
  const http = { ...local, transport: 'http' } as const
  await expect(rpc.call('app.capture', { target }, http)).rejects.toMatchObject(denied)
  await expect(rpc.call('app.capture', { target: human }, device)).rejects.toMatchObject(denied)
  await expect(rpc.call('app.record.start', { operationId: 'id', target, fps: 1, durationMs: 100 }, http)).rejects.toMatchObject(denied)
  for (const method of ['app.record.read', 'app.record.inspect', 'app.record.stop'] as const) {
    await expect(rpc.call(method, { operationId: 'id' }, http)).rejects.toMatchObject(denied)
  }
  expect(forwardControl).not.toHaveBeenCalled()
})

it('protects whole windows, Regions and the active private Settings module, including dynamic connectors', async () => {
  const { root, present, shot, capture, captures } = await fixture()
  present('human-context')
  await expect(shot(target, device)).rejects.toMatchObject(denied)
  await expect(captures.call('app.capture', { target: { ...target, region } }, { actor: { kind: 'agent', id: 'agent' } })).rejects.toMatchObject(denied)
  present('space', false, true)
  for (const [section, active] of [[{ group: 'human-context' }, 'context-sources'], [{ connectorIdentity: 'human' }, 'new-adapter'], [{ group: 'mote' }, 'context-subscriptions']] as const) {
    publishCaptureSettings(root, section, active)
    await expect(shot(target, device)).rejects.toMatchObject(denied)
  }
  expect(capture).not.toHaveBeenCalled()
  expect(native.notices).toHaveLength(0)
  publishCaptureSettings(root, { group: 'display' }, 'theme')
  expect((await shot(target, device)).target).toEqual(target)
})

it('rejects absent, partial, covered or mismatched presentation receipts before any notification', async () => {
  const { root, present, shot, capture } = await fixture()
  for (const field of ['capturePagePending', 'captureSettingsPending']) {
    root.dataset[field] = ''
    await expect(shot(target, device)).rejects.toMatchObject({ code: 'APP_CAPTURE_FRAME_CHANGED' })
    delete root.dataset[field]
  }
  await expect(shot(human)).rejects.toThrow()
  present('human-context', false)
  await expect(shot(human)).rejects.toThrow()
  for (const value of [null, {}, { surface: 'unknown', settings: false, ready: true, epoch: 1 }, { surface: 'space', settings: false, ready: true }]) {
    root.dataset.capturePage = JSON.stringify(value)
    await expect(shot(target, device)).rejects.toThrow()
  }
  present('space', false, true)
  root.dataset.captureSettings = '{"epoch":1}'
  await expect(shot(target, device)).rejects.toThrow()
  publishCaptureSettings(root, { group: 'display' }, 'theme')
  present('space', true, true)
  await expect(shot(target, device)).rejects.toThrow()
  present('space', true, false)
  await expect(shot(target, device)).rejects.toThrow()
  expect(native.notices).toHaveLength(0)
  expect(capture).not.toHaveBeenCalled()
})

it.each(['failed', 'throw', 'timeout'] as const)('retains no pixels on %s notification and releases late listeners', async mode => {
  const { shot, capture } = await fixture()
  vi.useFakeTimers()
  native.deliver = notice => {
    if (mode === 'throw') throw new Error('no access')
    if (mode === 'failed') notice.emit('failed', {}, 'no access')
  }
  const failed = expect(shot(target)).rejects.toMatchObject({ code: 'APP_CAPTURE_NOTIFICATION_UNCONFIRMED' })
  await vi.advanceTimersByTimeAsync(5001)
  await failed
  native.notices[0]!.emit('show')
  expect(native.notices[0]!.eventNames()).toEqual([])
  expect(capture).not.toHaveBeenCalled()
})

it('rechecks the original generation, the page epoch and authorization after notification and after pixel read', async () => {
  const { capture, pixel, present, shot, resolve } = await fixture()
  const awayAndBack = () => { present('human-context'); present('space') }
  native.deliver = notice => { awayAndBack(); notice.emit('show') }
  await expect(shot(target, device)).rejects.toThrow()
  native.deliver = notice => { resolve.mockImplementationOnce(() => { throw new Error('stale window') }); notice.emit('show') }
  await expect(shot(target)).rejects.toThrow('stale window')
  let authorized = true
  const context = { ...local, assertCurrent: () => { if (!authorized) throw new Error('revoked') } }
  native.deliver = notice => { authorized = false; notice.emit('show') }
  await expect(shot(target, context)).rejects.toThrow('revoked')
  expect(capture).not.toHaveBeenCalled()
  native.deliver = notice => { notice.emit('show') }
  capture.mockImplementationOnce(async () => { awayAndBack(); return pixel })
  await expect(shot(target, device)).rejects.toMatchObject({ code: 'APP_CAPTURE_FRAME_CHANGED' })
  authorized = true
  capture.mockImplementationOnce(async () => { authorized = false; return pixel })
  await expect(shot(target, context)).rejects.toThrow('revoked')
})

it('announces each new recording once, retaining failed original receipts across retries without a video', async () => {
  const { rpc, capture, directory } = await fixture()
  const input = { target, operationId: 'denied', durationMs: 3000, fps: 5 }
  native.deliver = notice => { notice.emit('failed', {}, 'blocked') }
  await expect(rpc.call('app.record.start', input, local)).rejects.toMatchObject({ code: 'APP_CAPTURE_NOTIFICATION_UNCONFIRMED' })
  expect((await rpc.call('app.record.start', input, local)).recording).toMatchObject({ state: 'failed', bytes: 0, frameCount: 0 })
  await expect(rpc.call('app.record.start', { ...input, fps: 7 }, local)).rejects.toMatchObject({ code: 'APP_RECORDING_OPERATION_CONFLICT' })
  await expect(rpc.call('app.record.start', { ...input, operationId: 'new' }, local)).rejects.toThrow()
  expect(native.notices).toHaveLength(2)
  expect((await readdir(directory)).every(file => file.endsWith('.json'))).toBe(true)
  expect(capture).not.toHaveBeenCalled()
})

it('deduplicates simultaneous starts and stops a device recording before sampling a new private page', async () => {
  const { rpc, capture, present } = await fixture()
  const reader = new AbortController()
  const original = { ...device, signal: reader.signal }
  const input = { target, operationId: 'video', durationMs: 2500, fps: 5 }
  const key = { operationId: input.operationId }
  const pages = await Promise.all([rpc.call('app.record.start', input, original), rpc.call('app.record.start', input, original)])
  reader.abort()
  expect(pages[0].recording?.requestedAt).toBe(pages[1].recording?.requestedAt)
  await vi.waitFor(async () => expect((await rpc.call('app.record.inspect', key, device)).recording?.frameCount).toBeGreaterThan(1))
  await expect(rpc.call('app.record.read', key, local)).rejects.toMatchObject(denied)
  const sampled = capture.mock.calls.length
  present('human-context')
  await vi.waitFor(async () => expect((await rpc.call('app.record.inspect', key, device)).recording).toMatchObject({ state: 'failed', bytes: 4 }))
  expect(capture).toHaveBeenCalledTimes(sampled)
  expect((await rpc.call('app.record.read', key, device)).frames).toHaveLength(sampled)
  expect(native.notices).toHaveLength(1)
  expect(native.notices[0]!.options).toMatchObject({ title: expect.stringContaining('录制') })
})

it.each(['timeout', 'stop'] as const)('keeps an unresponsive Renderer inspectable until %s, discarding a late admission', async mode => {
  const { rpc, window, capture } = await fixture()
  const input = { target, operationId: mode, durationMs: 2500, fps: 5 }
  const key = { operationId: mode }
  const renderer = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const readPage = window.webContents.executeJavaScriptInIsolatedWorld
  vi.spyOn(window.webContents, 'executeJavaScriptInIsolatedWorld').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await renderer.promise
    return readPage(...args)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const start = expect(rpc.call('app.record.start', input, local)).rejects.toThrow()
  await entered.promise
  expect((await rpc.call('app.record.inspect', key, local)).recording).toMatchObject({ state: 'starting', frameCount: 0 })
  await expect(rpc.call('app.record.stop', key, device)).rejects.toMatchObject(denied)
  if (mode === 'stop') {
    expect((await rpc.call('app.record.stop', key, local)).recording?.state).toBe('interrupted')
  } else {
    await vi.advanceTimersByTimeAsync(15_001)
  }
  await start
  const result = await rpc.call('app.record.start', input, local)
  expect(result.recording).toMatchObject({ state: mode === 'stop' ? 'interrupted' : 'failed', frameCount: 0 })
  renderer.resolve()
  await vi.advanceTimersByTimeAsync(100)
  expect(native.notices).toHaveLength(0)
  expect(capture).not.toHaveBeenCalled()
})

it.each(['direct', 'forwarded'] as const)('continues after a %s device reader ends, stops before the next frame on revocation', async route => {
  const { captures, capture, directory } = await fixture()
  const authority = await DeviceAuthority.open(join(directory, 'devices.json'))
  cleanups.push(() => authority.flush())
  const publicKey = Buffer.alloc(32, 22).toString('base64'), original = await authority.authorizeKey(publicKey)
  const principal = { kind: 'device' as const, id: authority.hostId + ':' + original.deviceId }
  // Private publication names are bounded by the basename. A one-byte name can collide with the other listener.
  const hostPath = join(directory, 'host.sock'), desktopPath = join(directory, 'desktop.sock')
  const desktop = new AgentMuxControlServer({ socketPath: desktopPath, forwardingPeer: { authoritySocketPath: hostPath }, captures })
  const host = new AgentMuxControlServer({ socketPath: hostPath,
    http: { host: '127.0.0.1', port: 0, authorize: () => ({ principal, assertCurrent: () => authority.assertCurrentKey(original, publicKey) }) },
    ...(route === 'direct' ? { captures } : {}),
    forwardControl: async (method, params, context) => {
      const connection = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: desktopPath }, forwarding: context.forwarding! })
      try { return await connection.call(method, params) } finally { await connection.dispose() }
    } })
  await desktop.start(); cleanups.push(() => desktop.stop())
  await host.start(); cleanups.push(() => host.stop())
  const endpoint = { transport: 'http' as const, url: `http://127.0.0.1:${host.httpAddress!.port}/`, token: 'test-device' }
  const reader = await connectAgentMuxRpc({ endpoint })
  try {
    await reader.call('app.record.start', { target, operationId: route, durationMs: 5000, fps: 6 })
  } finally { await reader.dispose() }
  const atClose = capture.mock.calls.length
  await vi.waitFor(() => expect(capture.mock.calls.length).toBeGreaterThan(atClose), { timeout: 2000 })
  await authority.revoke(original.deviceId)
  const sampled = capture.mock.calls.length
  const receipt = (await readdir(directory)).find(file => /^[a-f0-9]{64}\.json$/u.test(file))!
  await vi.waitFor(async () => {
    const body = JSON.parse(await readFile(join(directory, receipt), 'utf8'))
    expect(body.recording).toMatchObject({ state: 'failed', actor: principal })
  }, { timeout: 2000 })
  expect(capture).toHaveBeenCalledTimes(sampled)
  const later = await connectAgentMuxRpc({ endpoint })
  try { await expect(later.call('app.record.read', { operationId: route })).rejects.toThrow() }
  finally { await later.dispose() }
})

it.each(['stop', 'dispose'] as const)('releases the device check on %s without letting late authority begin a new pixel read', async action => {
  const { captures, capture, recordings } = await fixture()
  const entered = Promise.withResolvers<void>(), continued = Promise.withResolvers<void>()
  let admitted = false
  const release = vi.fn()
  const assertCurrent = Object.assign(async () => {
    if (admitted) { entered.resolve(); await continued.promise }
  }, { retainForRecording: () => { admitted = true; return release } })
  const context = { actor: device.principal, assertCurrent }
  const key = { operationId: action }
  await captures.call('app.record.start', { ...key, target, durationMs: 5000, fps: 5 }, context)
  await entered.promise
  if (action === 'stop') {
    const result = await captures.call('app.record.stop', key, { actor: device.principal })
    expect(result.recording?.state).toBe('stopping')
  } else await recordings.dispose()
  continued.resolve()
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce())
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(capture).not.toHaveBeenCalled()
}, 6000)

it('drops a late device check after a source timeout while the partial encoder is still finishing', async () => {
  const { captures, capture } = await fixture()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const bytes = Buffer.from('1a45dfa3', 'hex')
  const delayed = Promise.withResolvers<void>(), finish = Promise.withResolvers<typeof bytes>()
  native.finish.mockImplementationOnce(() => finish.promise)
  const waiting = vi.fn(() => delayed.promise)
  let blocked = false
  const reader = { actor: device.principal }
  const key = { operationId: 'late-source' }
  try {
    await captures.call('app.record.start', { ...key, target, durationMs: 60_000, fps: 5 },
      { ...reader, assertCurrent: () => blocked ? waiting() : undefined })
    await vi.waitFor(async () => expect((await captures.call('app.record.inspect', key, reader)).recording?.state).toBe('recording'))
    blocked = true
    await vi.waitFor(() => expect(waiting).toHaveBeenCalledOnce())
    const before = capture.mock.calls.length
    expect(before).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(15_001)
    expect(native.finish).toHaveBeenCalledOnce()
    delayed.resolve()
    await vi.advanceTimersByTimeAsync(1)
    expect(capture).toHaveBeenCalledTimes(before)
  } finally {
    delayed.resolve()
    finish.resolve(bytes)
  }
}, 6000)

async function grantedFixture(defaults: import('@agentmux/core/control').HumanContextPageDefaults = { capture: false, focus: false, scroll: false }) {
  const desktop = await fixture()
  desktop.present('human-context')
  const view = { rect: { left: 0, top: 0, right: 1, bottom: 1 }, modal: false, visible: true, ratio: 1 }
  const content = () => ({
    closest: (selector: string) => selector === '[data-desktop-surface]' ? { dataset: { desktopSurface: 'human-context' } } : null,
    checkVisibility: () => true, getBoundingClientRect: () => ({ ...view.rect })
  })
  const nodes = [content()]
  Object.assign(desktop.worldContext.document, {
    querySelector: () => view.modal ? {} : null,
    querySelectorAll: (selector: string) => {
      expect(selector).toBe('[data-app-page-content]')
      return nodes
    }
  })
  Object.assign(desktop.worldContext, { crypto: { randomUUID }, visualViewport: { scale: 1 }, setTimeout, clearTimeout,
    IntersectionObserver: class {
      constructor(readonly report: (entries: unknown[]) => void, options: { trackVisibility: boolean }) {
        expect(options.trackVisibility).toBe(true)
      }
      disconnect() {}
      observe(node: ReturnType<typeof content>) {
        this.report([{ isVisible: view.visible, intersectionRatio: view.ratio, boundingClientRect: node.getBoundingClientRect() }])
      }
    }
  })
  const state = { runtimeId: 'runtime', runId: 'run', documentGeneration: target.documentGeneration, running: true, valid: true }
  const session = () => ({ agentSessionId: 'managed', hostId: 'local', run: { runId: state.runId } })
  const agent = { ...local, caller: { agentSessionId: 'managed', capability: 'fixture-only' } }
  const client = {
    runtimeOwnerIdentity: () => ({ runtimeId: state.runtimeId, availability: 'connected' }),
    readAgentSession: async () => session(),
    authorizeRetainedAgentCaller: async (capability: string) => {
      if (capability !== agent.caller.capability || !state.valid) throw new Error('capability ended')
      return session()
    },
    statusAgent: async () => ({ session: session(), run: { kind: 'agent', agentSessionId: 'managed', runId: state.runId, state: state.running ? 'running' : 'exited' } })
  }
  let change!: (value: import('@agentmux/core/control').HumanContextPageDefaults) => void
  const service = new AgentMuxRpcService({
    observeHumanContextPageDefaults(update) { change = update; update(defaults); return () => {} },
    approvePageGrant: async () => true, coreClients: () => [{ hostId: 'local', client: client as never }],
    windows: { call: async () => ({ recordedOperation: null, windows: [{ ...target, documentGeneration: state.documentGeneration,
      target: null, bounds: null, focused: false, presentation: 'visible' }] }) },
    captures: desktop.captures, execute: async () => { throw new Error('unexpected navigation') } })
  cleanups.push(() => service.dispose())
  const approve = async (operationId = 'grant', allow: ('focus' | 'capture' | 'scroll')[] = ['capture'], ttlMs = 60_000) =>
    (await service.call('app.permission.grant', { ...human, operationId, allow, ttlMs, agentSessionId: 'managed', runId: 'run' }, local)).grant
  const revoke = (grantId: string) => service.call('app.permission.revoke', { grantId }, local)
  const capturePage = (requested: AppCaptureTarget = human) => service.call('app.capture', { target: requested }, agent)
  return { ...desktop, service, state, agent, approve, revoke, capturePage, view, content, nodes, change }
}

it('allows exact local page shots by default without creating grants and drops stale frames after opt-out', async () => {
  const { capturePage, change, capture, service, agent, approve, state } = await grantedFixture({})
  expect((await capturePage()).target).toEqual(human)
  expect(await service.call('app.permission.ls', {}, local)).toEqual({ grants: [] })
  await expect(capturePage(target)).rejects.toMatchObject(denied)
  await expect(capturePage({ ...human, documentGeneration: 'old' })).rejects.toMatchObject(denied)
  await expect(service.call('app.capture', { target: human }, { ...agent, transport: 'http' })).rejects.toMatchObject(denied)
  expect(native.notices).toHaveLength(1)
  native.deliver = () => {}
  const delayed = capturePage()
  await vi.waitFor(() => expect(native.notices).toHaveLength(2))
  change({ capture: false })
  change({})
  native.notices.at(-1)!.emit('show')
  await expect(delayed).rejects.toMatchObject(denied)
  expect(capture).toHaveBeenCalledTimes(1)
  native.deliver = notice => { notice.emit('show') }
  const retained: import('../../../packages/core/src/context/amux.js').ContextReplyCheck[] = []
  await service.call('app.capture', { target: human }, { ...agent, beforeReply: check => { retained.push(check) } })
  change({ focus: false })
  await retained[0]!.authorize()
  state.runtimeId = 'different'
  await expect(retained[0]!.authorize()).rejects.toMatchObject(denied)
  state.runtimeId = 'runtime'
  change({ capture: false })
  await expect(capturePage()).rejects.toMatchObject({ ...denied, message: expect.stringContaining('disabled') })
  expect(native.notices).toHaveLength(3)
  await approve()
  expect((await capturePage()).target).toEqual(human)
  change({})
  change({ capture: false })
  expect(await service.call('app.permission.ls', {}, local)).toEqual({ grants: [] })
  await expect(approve()).rejects.toMatchObject(denied)
  await expect(capturePage()).rejects.toMatchObject(denied)
  change({})
  await expect(retained[0]!.authorize()).rejects.toMatchObject(denied)
  expect(retained[0]!.check).toThrow()
  expect((await capturePage()).target).toEqual(human)
})

it('limits each delegated shot to its named surface, document, identity and shown notification', async () => {
  const { approve, service, capturePage, agent, capture, window, present, root } = await grantedFixture()
  await expect(capturePage()).rejects.toMatchObject(denied)
  await approve('focus-only', ['focus'])
  await expect(capturePage()).rejects.toMatchObject(denied)
  await approve()
  await expect(capturePage(target)).rejects.toMatchObject(denied)
  await expect(capturePage({ ...target, region })).rejects.toMatchObject(denied)
  await expect(capturePage({ ...human, windowId: 'other' })).rejects.toMatchObject(denied)
  await expect(capturePage({ ...human, documentGeneration: 'other' })).rejects.toMatchObject(denied)
  await expect(service.call('app.capture', { target: human }, { ...agent, transport: 'http' })).rejects.toMatchObject(denied)
  await expect(service.call('app.capture', { target: human }, device)).rejects.toMatchObject(denied)
  await expect(service.call('app.record.start', { operationId: 'record', target: human, durationMs: 100, fps: 1 }, agent)).rejects.toMatchObject(denied)
  await expect(service.call('app.permission.grant', { ...human, operationId: 'self', allow: ['capture'], agentSessionId: 'managed', runId: 'run' }, agent)).rejects.toMatchObject(denied)
  expect(native.notices).toHaveLength(0)
  expect(capture).not.toHaveBeenCalled()
  for (let count = 1; count <= 2; count++) {
    expect((await capturePage()).target).toEqual(human)
    expect(native.notices).toHaveLength(count)
    expect(native.notices.at(-1)!.options).toMatchObject({ body: expect.stringContaining(agent.caller.agentSessionId) })
    expect(capture).toHaveBeenCalledTimes(count)
  }
  expect(window.focus).not.toHaveBeenCalled()
  native.deliver = notice => { notice.emit('failed') }
  await expect(capturePage()).rejects.toMatchObject({ code: 'APP_CAPTURE_NOTIFICATION_UNCONFIRMED' })
  expect(capture).toHaveBeenCalledTimes(2)
  present('human-context', false, true)
  publishCaptureSettings(root, { group: 'human-context' }, 'context-sources')
  await expect(capturePage()).rejects.toThrow()
  expect(native.notices).toHaveLength(3)
})

it('samples only the delegated page in DIPs, rounding each zoomed edge inward', async () => {
  const { approve, capturePage, capture, window, view } = await grantedFixture()
  await approve()
  window.getContentSize = () => [20, 30]
  window.webContents.getZoomFactor = () => 1.5
  view.rect = { left: 2.2, top: 4.2, right: 3.8, bottom: 5.8 }
  const crop = { x: 4, y: 7, width: 1, height: 1 }
  const frame = await capturePage()
  expect(capture).toHaveBeenCalledExactlyOnceWith(crop, { stayHidden: true, stayAwake: true })
  expect(frame.bounds).toEqual(crop)
  expect(frame.layers).toEqual([{ kind: 'renderer', webContentsId: 1, browserId: null, bounds: crop }])
})

it('refuses ambiguous, clipped or covered delegated content before announcing and preserves ordinary user capture', async () => {
  const { approve, capturePage, capture, nodes, content, view, shot, root } = await grantedFixture()
  await approve()
  const blocked = async () => {
    await expect(capturePage()).rejects.toMatchObject({ code: 'APP_CAPTURE_UNAVAILABLE' })
    expect(native.notices).toHaveLength(0)
    expect(capture).not.toHaveBeenCalled()
  }
  root.dataset.captureSettings = 'null'
  await blocked()
  delete root.dataset.captureSettings
  nodes.pop()
  await blocked()
  nodes.push(content(), content())
  await blocked()
  nodes.pop()
  view.rect.right = 0.9
  await blocked()
  view.rect.right = 1
  view.ratio = 0.9
  await blocked()
  view.ratio = 1
  view.modal = true
  await blocked()
  view.modal = false
  view.visible = false
  await blocked()
  expect((await shot(human)).target).toEqual(human)
  view.visible = true
  expect((await capturePage()).target).toEqual(human)
  expect(capture).toHaveBeenCalledTimes(2)
})

it('discards delegated overlays or geometry changes across notice and readback without disturbing later shots', async () => {
  const { approve, capturePage, capture, pixel, nodes, content, view, window } = await grantedFixture()
  await approve()
  const changed = { code: 'APP_CAPTURE_FRAME_CHANGED' }
  native.deliver = notice => { view.visible = false; notice.emit('show') }
  await expect(capturePage()).rejects.toMatchObject(changed)
  expect(capture).not.toHaveBeenCalled()
  view.visible = true
  native.deliver = notice => { notice.emit('show') }
  for (const change of [
    () => { view.visible = false },
    () => { view.rect.right = 0.9 },
    () => { window.webContents.getZoomFactor = () => 1.25 },
    () => { nodes[0] = content() }
  ]) {
    capture.mockImplementationOnce(async () => { change(); return pixel })
    await expect(capturePage()).rejects.toMatchObject(changed)
    view.visible = true
    view.rect.right = 1
    window.webContents.getZoomFactor = () => 1
  }
  expect((await capturePage()).target).toEqual(human)
})

it('rechecks grants at revoke, replacement, expiry and changes of Runtime, Run, document or page', async () => {
  const { approve, service, state, capturePage, capture, revoke, present } = await grantedFixture()
  const grant = await approve()
  expect(await approve()).toEqual(grant)
  await expect(approve('grant', ['focus'])).rejects.toMatchObject(denied)
  for (const change of [{ runtimeId: 'other' }, { runId: 'other' }, { running: false }, { documentGeneration: 'other' }]) {
    const original = { ...state }
    Object.assign(state, change)
    await expect(capturePage()).rejects.toMatchObject(denied)
    Object.assign(state, original)
  }
  present('space')
  await expect(capturePage()).rejects.toMatchObject({ code: 'APP_CAPTURE_UNAVAILABLE' })
  present('human-context')
  expect(await revoke(grant.grantId)).toEqual({ grantId: grant.grantId, revoked: true })
  await expect(approve()).rejects.toMatchObject(denied)
  await expect(capturePage()).rejects.toMatchObject(denied)
  vi.useFakeTimers()
  await approve('temporary', ['capture'], 100)
  await vi.advanceTimersByTimeAsync(100)
  expect(await service.call('app.permission.ls', {}, local)).toEqual({ grants: [] })
  await expect(approve('temporary', ['capture'], 100)).rejects.toMatchObject(denied)
  await expect(capturePage()).rejects.toMatchObject(denied)
  expect(native.notices).toHaveLength(0)
  expect(capture).not.toHaveBeenCalled()
  vi.useRealTimers()
  present('space')
  expect((await capturePage({ ...target, surface: 'space' })).target.surface).toBe('space')
})

it('discards a revoked observation even if a fresh grant replaces it while the banner is pending', async () => {
  const { approve, capturePage, revoke, capture } = await grantedFixture()
  const grant = await approve()
  native.deliver = () => {}
  const pending = capturePage()
  await vi.waitFor(() => expect(native.notices).toHaveLength(1))
  await revoke(grant.grantId)
  await approve('replacement')
  native.notices.at(-1)!.emit('show')
  await expect(pending).rejects.toMatchObject(denied)
  expect(capture).not.toHaveBeenCalled()
  native.deliver = notice => { notice.emit('show') }
  expect((await capturePage()).target).toEqual(human)
})

it('discards a frame when its caller or permission changes during sampling or while a batch awaits delivery', async () => {
  const { approve, capturePage, revoke, capture, pixel, service, agent, state } = await grantedFixture()
  const grant = await approve()
  capture.mockImplementationOnce(async () => { state.valid = false; return pixel })
  await expect(capturePage()).rejects.toThrow('capability ended')
  state.valid = true
  capture.mockImplementationOnce(async () => { await revoke(grant.grantId); return pixel })
  await expect(capturePage()).rejects.toMatchObject(denied)
  const replacement = await approve('replacement')
  const retained: import('../../../packages/core/src/context/amux.js').ContextReplyCheck[] = []
  await service.call('app.capture', { target: human }, { ...agent, beforeReply: check => { retained.push(check) } })
  expect(retained).toHaveLength(1)
  await revoke(replacement.grantId)
  await expect(retained[0]!.authorize()).rejects.toMatchObject(denied)
  expect(retained[0]!.check).toThrow()
})

async function scrollFixture() {
  const f = await grantedFixture()
  const area = (name: string, left: number) => ({
    dataset: { appPageViewport: name }, isConnected: true, visible: true, closest: () => null,
    clientHeight: 100, scrollHeight: 260, scrollTop: 0,
    getBoundingClientRect: () => ({ top: 0, left, width: 100, height: 100, bottom: 100, right: left + 100 }),
    checkVisibility() { return this.visible },
    contains(node: unknown) { return node === this },
    scrollTo({ top, behavior }: { top: number; behavior: string }) { expect(behavior).toBe('instant'); this.scrollTop = top }
  })
  const main = area('main', 0), thread = area('thread', 100)
  const areas = [main, thread]
  const overlay = { present: false }
  Object.assign(f.worldContext, { innerWidth: 200, innerHeight: 100, getComputedStyle: () => ({ overflowY: 'auto' }) })
  const mount = () => Object.assign(f.content(), {
    querySelectorAll: (selector: string) => {
      expect(selector).toBe('[data-app-page-viewport]')
      return areas
    }
  })
  f.nodes[0] = mount()
  Object.assign(f.worldContext.document, {
    elementFromPoint: (x: number) => overlay.present ? {} : x < 100 ? main : thread
  })
  const request = { ...human, viewport: 'main', direction: 'down' } as const
  return { ...f, request, main, thread, areas, overlay, mount }
}

it('scrolls one page in the registered main or thread area under independent authority without navigating, reading pixels or returning text', async () => {
  const { service, approve, request, agent, capturePage, main, thread, capture, window } = await scrollFixture()
  await approve('no-scroll', ['focus', 'capture'])
  await expect(service.call('app.scroll', request, agent)).rejects.toMatchObject(denied)
  await expect(service.call('app.scroll', request, device)).rejects.toMatchObject(denied)
  await expect(service.call('app.scroll', request, { ...local, transport: 'http' })).rejects.toMatchObject(denied)
  expect(main.scrollTop).toBe(0)
  await approve('scroll-only', ['scroll'])
  await expect(capturePage()).rejects.toMatchObject(denied)
  await expect(service.call('app.scroll', { ...request, documentGeneration: 'other' }, agent)).rejects.toMatchObject(denied)
  expect(await service.call('app.scroll', request, agent)).toEqual({ ...request, outcome: 'moved' })
  expect(main.scrollTop).toBe(100)
  expect(thread.scrollTop).toBe(0)
  const side = { ...request, viewport: 'thread' } as const
  expect(await service.call('app.scroll', side, agent)).toEqual({ ...side, outcome: 'moved' })
  expect(thread.scrollTop).toBe(100)
  expect((await service.call('app.scroll', side, local)).outcome).toBe('moved')
  expect(thread.scrollTop).toBe(160)
  expect((await service.call('app.scroll', side, agent)).outcome).toBe('boundary')
  expect((await service.call('app.scroll', { ...request, direction: 'up' }, local)).outcome).toBe('moved')
  expect(main.scrollTop).toBe(0)
  expect(thread.scrollTop).toBe(160)
  expect(capture).not.toHaveBeenCalled()
  expect(window.focus).not.toHaveBeenCalled()
  expect(native.notices).toHaveLength(0)
})

it('leaves hidden, covered, ambiguous and re-painted reading areas unchanged for either authorized actor', async () => {
  const { service, approve, request, agent, main, areas, overlay, root, present, view } = await scrollFixture()
  await approve('scroll', ['scroll'])
  for (const authority of [agent, local]) {
    const scroll = () => service.call('app.scroll', request, authority)
    main.visible = false
    await expect(scroll()).rejects.toMatchObject({ code: 'APP_SCROLL_UNAVAILABLE' })
    main.visible = true
    overlay.present = true
    await expect(scroll()).rejects.toMatchObject({ code: 'APP_SCROLL_UNAVAILABLE' })
    overlay.present = false
    view.modal = true
    await expect(scroll()).rejects.toMatchObject({ code: 'APP_SCROLL_UNAVAILABLE' })
    view.modal = false
    areas.push(main)
    await expect(scroll()).rejects.toMatchObject({ code: 'APP_SCROLL_UNAVAILABLE' })
    areas.pop()
    root.addEventListener('agentmux-capture-observe', () => {
      root.addEventListener('agentmux-capture-observe', () => { present('space'); present('human-context') }, { once: true })
    }, { once: true })
    await expect(scroll()).rejects.toMatchObject({ code: 'APP_SCROLL_UNAVAILABLE' })
    expect(main.scrollTop).toBe(0)
  }
})

it('does not scroll a replacement document with the same surface and paint epoch while dispatch is pending', async () => {
  const { service, approve, request, agent, main, nodes, mount, window, worldContext, root } = await scrollFixture()
  await approve('scroll', ['scroll'])
  const execute = window.webContents.executeJavaScriptInIsolatedWorld
  vi.spyOn(window.webContents, 'executeJavaScriptInIsolatedWorld').mockImplementationOnce(async (...args) => {
    const receipt = await execute(...args)
    worldContext.document.documentElement = Object.assign(new EventTarget(), { dataset: { ...root.dataset } }) as HTMLElement
    nodes[0] = mount()
    return receipt
  })
  await expect(service.call('app.scroll', request, agent)).rejects.toMatchObject({ code: 'APP_SCROLL_UNAVAILABLE' })
  expect(main.scrollTop).toBe(0)
  expect((await service.call('app.scroll', request, agent)).outcome).toBe('moved')
  expect(main.scrollTop).toBe(100)
})

it('refuses to scroll when a grant is withdrawn while checking the currently presented page', async () => {
  const { service, approve, revoke, request, agent, main, root } = await scrollFixture()
  const grant = await approve('scroll', ['scroll'])
  root.addEventListener('agentmux-capture-observe', () => { void revoke(grant.grantId) }, { once: true })
  await expect(service.call('app.scroll', request, agent)).rejects.toMatchObject(denied)
  expect(main.scrollTop).toBe(0)
})

it('leaves the exact native input barrier attached and requires pixels from every other visible layer', async () => {
  const { window, resolve, pixel } = await fixture()
  const view = (id: number) => ({
    webContents: { id, isDestroyed: () => false, capturePage: vi.fn(async () => pixel) },
    getVisible: () => true, getBounds: () => ({ x: 0, y: 0, width: 1, height: 1 })
  })
  const page = view(2), shield = view(3), overlay = view(4)
  const children = [page, shield, overlay]
  window.contentView.children = children as never
  const source = new AppCaptureSource({ windowForDocument: resolve }, {
    captureWorkbenchViews: () => [{ view: page as never, browserId: 'page', navigationId: 'nav', inputShield: shield as never }]
  }, async () => ({ status: 'shown', presentation: 'as-requested' }))
  const actor = { kind: 'user', id: local.principal.id } as const
  shield.webContents.capturePage.mockRejectedValue(new Error('No composited input layer'))
  const frame = await source.capture(target, { actor, originalLocalUser: true })
  expect(frame.layers.map(layer => layer.webContentsId)).toEqual([1, 2, 4])
  expect(shield.webContents.capturePage).not.toHaveBeenCalled()
  expect(window.contentView.children).toEqual([page, shield, overlay])
  overlay.webContents.capturePage.mockRejectedValue(new Error('Unconfirmed overlay'))
  await expect(source.capture(target, { actor, originalLocalUser: true })).rejects.toThrow('Unconfirmed overlay')
})

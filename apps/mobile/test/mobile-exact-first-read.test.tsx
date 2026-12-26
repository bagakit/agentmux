import { Window } from 'happy-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { createRequire } from 'node:module'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { actualRelayOwner, held } from '../../../packages/core/test/helpers/relay-carrier-owner'
import { connectRelayHostedClient } from '../../../packages/core/src/relay-hosted'
import { getDeviceWorkface, emptyDeviceWorkface } from '../src/recovery/device-workface'
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { generateKeyPair } from '@agentmux/relay/e2ee'
import { fileUploadRevision } from '@agentmux/core/files'
import type { ConnectionOffer } from '@agentmux/relay/offer'

const ports = vi.hoisted(() => ({ pair: null as { publicKey: Uint8Array; secretKey: Uint8Array } | null,
  roots: [] as Root[], clients: [] as AgentMuxHostedClient[] }))
// Record the original SDK returned to the product; every call still executes
// the actual Relay adapter, encrypted handshake and Hosted constructor.
vi.mock('@agentmux/core/relay-hosted', async original => {
  const module = await original<typeof import('@agentmux/core/relay-hosted')>()
  return { ...module, connectRelayHostedClient: async (...args: Parameters<typeof module.connectRelayHostedClient>) => {
    const client = await module.connectRelayHostedClient(...args); ports.clients.push(client); return client
  }, openRelayHostedWorkface: async (...args: Parameters<typeof module.openRelayHostedWorkface>) => {
    const opened = await module.openRelayHostedWorkface(...args); ports.clients.push(opened.client); return opened
  } }
})
// Only device-key storage is a controlled leaf. Root, SDK, encrypted Relay,
// authenticated Host, durable Core and the conversation reader stay original.
vi.mock('../src/connection/relay-identity', () => ({ deviceRelayIdentity: async () => {
  if (!ports.pair) throw Error('Original private device key is missing')
  return ports.pair
}, existingDeviceRelayIdentity: async () => ports.pair }))
vi.mock('react-dom/client', async original => {
  const module = await original<typeof import('react-dom/client')>()
  return { ...module, createRoot: (...args: Parameters<typeof module.createRoot>) => {
    const root = module.createRoot(...args); ports.roots.push(root); return root
  } }
})

const browser = new Window({ url: 'http://127.0.0.1/' })
browser.document.head.innerHTML = '<meta name="agentmux-mobile-build" content="exact-first-read-product">'
// The existing Node socket implementation keeps its event classes separate
// from this DOM realm while retaining actual TCP, WS and encrypted frames.
const NodeWebSocket = createRequire(new URL('../../../packages/core/package.json', import.meta.url))('ws').WebSocket
const names = ['window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage', 'HTMLElement', 'Element', 'Node', 'Text',
  'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'HTMLDivElement', 'HTMLImageElement', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent',
  'FocusEvent', 'PointerEvent', 'MutationObserver', 'ResizeObserver', 'DOMRect', 'Range', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']
function installDom() {
  for (const name of names) vi.stubGlobal(name, name === 'window' ? browser : Reflect.get(browser, name))
  vi.stubGlobal('WebSocket', NodeWebSocket)
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
}
installDom()
afterAll(() => { browser.close(); vi.unstubAllGlobals() })
beforeEach(async () => {
  installDom(); localStorage.clear(); sessionStorage.clear(); history.replaceState(null, '', '/')
  document.body.innerHTML = '<div id="root"></div><div id="mobile-overlays"></div>'
  await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
})
afterEach(async () => {
  installDom()
  await act(async () => { for (const root of ports.roots.splice(0)) root.unmount() })
  browser.document.body.replaceChildren(); ports.pair = null; ports.clients.length = 0
})

async function wait(check: () => void) {
  await vi.waitFor(async () => { await act(async () => {}); check() }, { timeout: 10000, interval: 20 })
}

async function mountConnection(offer?: ConnectionOffer, onDeviceClient?: (client: AgentMuxHostedClient | null) => void) {
  const { MobileConnectionRoot } = await import('../src/connection/MobileConnectionRoot')
  const { createBrowserPlatform } = await import('../src/platform/browser')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.getElementById('root')!)
  await act(async () => root.render(<MobileConnectionRoot native={false} platform={createBrowserPlatform()}
    {...(offer ? { offer } : {})} {...(onDeviceClient ? { onDeviceClient } : {})} />))
  return async () => {
    await act(async () => root.unmount())
    ports.roots.splice(ports.roots.indexOf(root), 1)
  }
}

it('a paired mobile cold open uses the saved backup after the primary loses its listening route', async () => {
  const f = await actualRelayOwner()
  const { keyPair, offer: original } = f.options
  ports.pair = keyPair
  const alternate = { ...original.relay, endpoint: original.relay.endpoint.replace('127.0.0.1:', '127.0.0.2:') }
  const offer = { ...original, alternateRelays: [alternate] }
  const owner = getDeviceWorkface(), draft = [JSON.stringify(['draft', 'caller']), 'Original cold-open draft'] as [string, string]
  await owner.replaceBackup({ ...emptyDeviceWorkface(), selectedSessionId: 'caller',
    conversation: { version: 1, drafts: [draft], attempts: [], responses: [] } })
  const recordId = owner.recordIdentity()
  f.cleanup(async () => { await act(async () => { for (const root of ports.roots.splice(0)) root.unmount() }) })
  const paired = await mountConnection(offer)
  const { owner: { runtimeId } } = await f.local.call('runtime.owner.identity', {})
  await wait(() => expect(owner.snapshotIdentity().host).toEqual({ origin: location.origin, hostId: offer.serverId,
    runtimeId, deviceKeyFingerprint: fileUploadRevision(keyPair.publicKey) }))
  expect(f.requests.filter(row => row.frame.method === 'device.hello')).toHaveLength(1)
  await paired()

  const failed = new Set<string>(), Socket = WebSocket
  vi.stubGlobal('WebSocket', class extends Socket {
    constructor(address: string) {
      const url = new URL(address), carrier = url.host
      failed.add(carrier)
      if (carrier === original.relay.endpoint) url.pathname = '/private-primary-unavailable'
      url.host = original.relay.endpoint
      super(url)
    }
  })
  const before = f.requests.length
  await mountConnection()
  await wait(() => expect(failed, 'The mobile root must try the original saved standby').toContain(alternate.endpoint))
  await wait(() => expect(ports.clients[1]?.sessionObservation().state).toBe('ready'))
  const resumed = ports.clients[1]!
  expect([...failed]).toEqual([original.relay.endpoint, alternate.endpoint])
  expect(resumed.runtimeOwnerIdentity()?.runtimeId).toBe(runtimeId)
  expect((await resumed.readAgentSession('caller'))?.run.runId).toBe('run-caller')
  await wait(() => expect(document.querySelector('[contenteditable="true"]')?.textContent).toBe(draft[1]))
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="当前对话操作"]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="手机设置、提醒与诊断"]')!.click())
  await wait(() => expect(document.querySelector('.mobile-drawer-connection__address')?.textContent).toBe(alternate.endpoint))
  expect(owner.recordIdentity()).toBe(recordId)
  expect(owner.snapshot().record.conversation.drafts).toContainEqual(draft)
  expect(localStorage.getItem('agentmux.connection-offer.v2')).toBe(JSON.stringify(offer))
  expect(f.requests.slice(before).map(row => row.frame.method)).toContain('runtime.events')
  expect(f.requests.slice(before).some(row => row.frame.method === 'device.hello')).toBe(false)
  expect(f.rawInput).not.toHaveBeenCalled()
})

it('the mobile cold entry keeps the original device when its stored credential differs', async () => {
  const f = await actualRelayOwner()
  const original = f.options.offer
  const record = getDeviceWorkface()
  const { owner: { runtimeId } } = await f.local.call('runtime.owner.identity', {})
  await record.replaceBackup({ ...emptyDeviceWorkface(), host: { origin: location.origin, hostId: original.serverId,
    runtimeId, deviceKeyFingerprint: fileUploadRevision(f.options.keyPair.publicKey) } })
  localStorage.setItem('agentmux.connection-offer.v2', JSON.stringify(original))
  ports.pair = generateKeyPair()
  const before = f.handshakes()
  const unmount = await mountConnection()
  try {
    await wait(() => expect(document.body.textContent).toContain('原连接密钥无法确认'))
    expect(f.handshakes()).toBe(before)
    expect(ports.clients).toHaveLength(0)
  } finally { await unmount() }
})

it.each(['while opening', 'after admission'] as const)('the mobile cold entry does not expose the previous Host after a workface replacement %s', async stage => {
  const f = await actualRelayOwner(), { keyPair, offer } = f.options
  ports.pair = keyPair
  const workface = getDeviceWorkface()
  const pair = await mountConnection(offer)
  await wait(() => expect(workface.snapshotIdentity().host?.deviceKeyFingerprint).toBe(fileUploadRevision(keyPair.publicKey)))
  await pair()
  const original = workface.recordIdentity(), arrived = held(), proceed = held()
  const publications: Array<AgentMuxHostedClient | null> = []
  if (stage === 'while opening') {
    let holding = true
    f.reply(async (frame, connection, send) => {
      if (holding && f.requests.some(request => request.connection === connection && request.frame.id === frame.id &&
        request.frame.method === 'runtime.owner.identity')) {
        holding = false; arrived.resolve(); await proceed.promise
      }
      await send(frame)
    })
  }
  const unmount = await mountConnection(undefined, client => publications.push(client))
  try {
    if (stage === 'while opening') await arrived.promise
    else await wait(() => expect(publications.filter(Boolean)).toHaveLength(1))
    await act(async () => workface.replaceBackup({ ...emptyDeviceWorkface(), host: { origin: location.origin, hostId: 'replacement-host' },
      selectedSessionId: 'replacement-session' }))
    proceed.resolve()
    await wait(() => expect(document.querySelector('.mobile-app')?.getAttribute('data-connection')).toBe('unavailable'))
    expect(publications.filter(Boolean), 'The previous Host must not be exposed to the replacement local workface')
      .toHaveLength(stage === 'while opening' ? 0 : 1)
    if (stage === 'after admission') expect(publications.at(-1)).toBeNull()
    expect(workface.snapshotIdentity()).toMatchObject({ host: { hostId: 'replacement-host' } })
    expect(workface.recordIdentity()).not.toBe(original)
    expect(f.rawInput).not.toHaveBeenCalled()
  } finally { proceed.resolve(); await unmount() }
})

it('the mobile cold entry keeps the authenticated client when saving the original binding fails', async () => {
  const f = await actualRelayOwner()
  ports.pair = f.options.keyPair
  const workface = getDeviceWorkface()
  vi.spyOn(workface, 'confirmHost').mockRejectedValueOnce(new Error('Private device storage write unavailable'))
  const unmount = await mountConnection(f.options.offer)
  try {
    await wait(() => expect(document.querySelector('.mobile-app')?.getAttribute('data-connection')).toBe('connected'))
    expect((await ports.clients[0]!.readAgentSession('caller'))?.run.runId).toBe('run-caller')
    expect(workface.snapshotIdentity().host).toBeNull()
  } finally { await unmount() }
})

function relayRoutes(primary: ConnectionOffer['relay'], denied: Set<string>) {
  const attempts: string[] = [], sockets = new Map<string, WebSocket>(), Socket = WebSocket
  const opened = new Set<WebSocket>()
  vi.stubGlobal('WebSocket', class extends Socket {
    constructor(address: string) {
      const url = new URL(address)
      const carrier = url.host
      attempts.push(carrier)
      if (denied.has(url.host)) url.pathname = '/private-missing-route'
      url.host = primary.endpoint
      super(url)
      sockets.set(carrier, this)
      opened.add(this)
    }
  })
  return { attempts, sockets, interrupt() { for (const socket of opened) socket.close() } }
}

function serveTerminalCut(f: Awaited<ReturnType<typeof actualRelayOwner>>) {
  const snapshot = (runId: string) => ({ run: f.run(runId), replay: [], gap: null, terminal: { type: 'not-requested' as const }, resizeRevision: 7 })
  vi.mocked(f.inner.kernel.attach as (runId: string) => Promise<ReturnType<typeof snapshot>>)
    .mockImplementation(async runId => snapshot(runId))
  vi.spyOn(Reflect.get(f.host.client, 'kernel'), 'replay').mockImplementation(async (runId: unknown) => snapshot(String(runId)))
}

it.each(['immediate', 'delayed'] as const)('the paired mobile foreground resumes its original consumer and byte cursor with %s old-reader release', async releaseMode => {
  const f = await actualRelayOwner(), { keyPair, offer } = f.options
  ports.pair = keyPair
  const refusing = { ...offer.relay, endpoint: offer.relay.endpoint.replace('127.0.0.1:', '127.0.0.2:') }
  const alternate = { ...offer.relay, endpoint: offer.relay.endpoint.replace('127.0.0.1:', '127.0.0.3:') }
  const { attempts } = relayRoutes(offer.relay, new Set([refusing.endpoint]))
  const draft: [string, string] = [JSON.stringify(['draft', 'caller']), 'Original foreground draft']
  const workface = getDeviceWorkface()
  await workface.replaceBackup({ ...emptyDeviceWorkface(), selectedSessionId: 'caller',
    conversation: { version: 1, drafts: [draft], attempts: [], responses: [] } })
  const originalRecord = workface.recordIdentity()
  serveTerminalCut(f)
  const unmount = await mountConnection({ ...offer, alternateRelays: [refusing, alternate] })
  try {
    await wait(() => expect(ports.clients[0]?.sessionObservation().state).toBe('ready'))
    await wait(() => expect(document.querySelector('[contenteditable="true"]')?.textContent).toBe(draft[1]))
    const client = ports.clients[0]!
    const original = f.requests.find(request => request.frame.method === 'runtime.events')!
    const opening = await client.reattachAgent('caller', 0, 'raw')
    expect(opening.attachment.run.latestOutputBytes).toBe(3)
    const originalAttachment = f.requests.find(request => request.frame.method === 'runtime.attachment-watch')!.connection
    const nativeEvents: unknown[] = [], restoredCursors: number[] = []
    const unlisten = client.onEvent(event => {
      if (event.type === 'terminal-output') nativeEvents.push(event.evidence.outputByteRange)
      if (event.type === 'terminal-snapshot') restoredCursors.push(event.afterByte)
    })
    const lostWrite = held()
    f.reply(async (frame, connection, send) => {
      const request = f.requests.find(request => request.connection === connection && frame.id === request.frame.id)
      // Drop an admitted input's acknowledgement and leave the original event
      // socket open while suppressing its downlink.
      if (Reflect.get(request?.frame.params?.invocation ?? {}, 'method') === 'writeAgent') { lostWrite.resolve(); return }
      if (connection !== original.connection && connection !== originalAttachment) await send(frame)
    })
    const pending = client.writeAgent({ agentSessionId: 'caller', expectedRun: { runId: 'run-caller' }, data: 'private-x', source: 'user' })
      .then(() => 'confirmed', () => 'unknown')
    await lostWrite.promise
    const editor = document.querySelector('[contenteditable="true"]')
    const closing = new Map<WebSocket, () => void>()
    const delayedCloses = releaseMode === 'delayed' ? f.activeSockets().map(socket => {
      const close = socket.close.bind(socket)
      return vi.spyOn(socket, 'close').mockImplementation((...args) => { closing.set(socket, () => close(...args)) })
    }) : []
    try {
      await act(async () => { window.dispatchEvent(new Event('online')) })
      await wait(() => expect(f.requests.filter(request => request.frame.method === 'runtime.events').length,
        'The original mobile consumer must open a new event reader on the standby').toBeGreaterThan(1))
      if (releaseMode === 'delayed') {
        await wait(() => expect(f.replies.some(({ frame }) =>
          (frame.error as { data?: { code?: string } } | undefined)?.data?.code === 'CONTROL_OWNER_BUSY')).toBe(true))
        expect(closing.size).toBeGreaterThan(0)
        expect(restoredCursors).toHaveLength(0)
      }
    } finally {
      for (const spy of delayedCloses) spy.mockRestore()
      for (const close of closing.values()) close()
    }
    await wait(() => expect(client.sessionObservation().state).toBe('ready'))
    await wait(() => expect(restoredCursors, 'The original terminal must continue from its byte cursor after event admission').toEqual([3]))
    expect(f.requests.filter(request => request.frame.method === 'runtime.attachment-watch').at(-1)?.frame.params?.afterByte).toBe(3)
    Reflect.get(f.host.client, 'acceptKernelEvent').call(f.host.client,
      { type: 'data', runId: 'run-caller', startByte: 3, endByte: 4, data: 'z', dataBytes: Uint8Array.of(122) })
    await wait(() => expect(nativeEvents).toEqual([{ startByte: 3, endByte: 4 }]))
    expect(attempts.filter(address => address !== offer.relay.endpoint)[0]).toBe(refusing.endpoint)
    expect(attempts).toContain(alternate.endpoint)
    expect(new Set(f.requests.filter(request => request.frame.method === 'runtime.events').map(request => request.frame.params?.consumerId)))
      .toEqual(new Set([original.frame.params?.consumerId]))
    expect(ports.clients).toEqual([client])
    expect((await client.readAgentSession('caller'))?.run.runId).toBe('run-caller')
    expect(workface.recordIdentity()).toBe(originalRecord)
    expect(document.querySelector('[contenteditable="true"]')).toBe(editor)
    expect(editor?.textContent).toBe(draft[1])
    expect(f.rawInput.mock.calls.map(call => call[1])).toEqual(['private-x'])
    unlisten()
    await act(async () => { await client.dispose() })
    expect(await pending).toBe('unknown')
  } finally { await unmount() }
})

it.each(['keep', 'release'] as const)('the paired mobile renews active output readers across a second directory interruption (%s first reader)', async disposition => {
  const sessionIds = ['caller', 'peer']
  const remaining = disposition === 'release' ? ['peer'] : sessionIds
  const f = await actualRelayOwner({ sessionIds }), { offer, keyPair } = f.options
  ports.pair = keyPair
  const alternate = { ...offer.relay, endpoint: offer.relay.endpoint.replace('127.0.0.1:', '127.0.0.3:') }
  relayRoutes(offer.relay, new Set())
  serveTerminalCut(f)
  const unmount = await mountConnection({ ...offer, alternateRelays: [alternate] })
  const release = held()
  try {
    await wait(() => expect(ports.clients[0]?.sessionObservation().state).toBe('ready'))
    const client = ports.clients[0]!
    for (const id of sessionIds) expect((await client.reattachAgent(id, 0, 'raw')).attachment.run.latestOutputBytes).toBe(3)
    const old = new Set(f.requests.filter(({ frame }) =>
      frame.method === 'runtime.events' || frame.method === 'runtime.attachment-watch').map(row => row.connection))
    const snapshots: unknown[] = [], outputs: unknown[] = []
    let released: Promise<void> | undefined
    client.onEvent(event => {
      if (disposition === 'release' && event.type === 'connection-state' && event.state === 'restored') {
        queueMicrotask(() => { released = client.releaseRunAttachment({ runId: 'run-caller' }) })
      }
      if (event.type === 'terminal-snapshot') snapshots.push([event.run.runId, event.afterByte])
      if (event.type === 'terminal-output') outputs.push([event.run.runId, event.evidence.outputByteRange])
    })
    let firstAttachmentPending = false, cutDirectory: (() => Promise<void>) | undefined
    f.reply(async (frame, connection, send) => {
      if (old.has(connection)) return
      const request = f.requests.find(row => row.connection === connection && row.frame.id === frame.id)
      if (!firstAttachmentPending && request?.frame.method === 'runtime.attachment-watch') {
        firstAttachmentPending = true
        await release.promise
      }
      if (frame.method === 'system.subscription.event' && frame.params?.method === 'runtime.events') {
        const params = frame.params
        cutDirectory = async () => { await send({ ...frame, params: { ...params, sequence: Number(params.sequence) + 1,
          event: { type: 'error', error: { code: 'CONTROL_UNAVAILABLE', message: 'Directory interrupted' } } } }) }
      }
      await send(frame)
    })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await wait(() => expect(firstAttachmentPending).toBe(true))
    expect(client.sessionObservation().state).toBe('ready')
    expect(cutDirectory).toBeTypeOf('function')
    const eventReads = () => f.requests.filter(({ frame }) => frame.method === 'runtime.events').length
    const before = eventReads()
    await cutDirectory!()
    await wait(() => {
      expect(eventReads()).toBeGreaterThan(before)
      expect(client.sessionObservation().state).toBe('ready')
    })
    release.resolve()
    if (disposition === 'release') {
      expect(released).toBeDefined()
      await released
    }
    await wait(() => expect(snapshots, 'Only current Run cursors may resume after directory readmission')
      .toEqual(expect.arrayContaining(remaining.map(id => ['run-' + id, 3]))))
    expect(snapshots, 'A released Run cannot publish a continuation snapshot').toHaveLength(remaining.length)
    for (const id of sessionIds) {
      Reflect.get(f.host.client, 'acceptKernelEvent').call(f.host.client, { type: 'data', runId: 'run-' + id,
        startByte: 3, endByte: 4, data: 'z', dataBytes: Uint8Array.of(122) })
    }
    await wait(() => expect(outputs).toEqual(expect.arrayContaining(remaining.map(id => ['run-' + id, { startByte: 3, endByte: 4 }]))))
    expect(outputs).toHaveLength(remaining.length)
  } finally { release.resolve(); await unmount() }
})

it.each([1, 32])('the paired mobile healthy check stays on one original reader with %i Sessions', async count => {
  const sessionIds = ['caller', ...Array.from({ length: count - 1 }, (_, index) => `unrelated-${index}`)]
  const f = await actualRelayOwner({ sessionIds }), { keyPair, offer } = f.options
  ports.pair = keyPair
  const alternate = { ...offer.relay, endpoint: offer.relay.endpoint.replace('127.0.0.1:', '127.0.0.2:') }
  const { attempts } = relayRoutes(offer.relay, new Set())
  const unmount = await mountConnection({ ...offer, alternateRelays: [alternate] })
  try {
    await wait(() => expect(ports.clients[0]?.sessionObservation().state).toBe('ready'))
    const client = ports.clients[0]!, recheck = vi.spyOn(client, 'recheckRelayReader')
    const original = f.requests.find(request => request.frame.method === 'runtime.events')!
    const before = f.requests.length
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(Promise.all(recheck.mock.results.map(({ value }) => value))).resolves.toEqual(['retained'])
    expect(f.requests.slice(before).filter(request => request.connection === original.connection).map(request => request.frame.method))
      .toEqual(['runtime.owner.identity'])
    expect(f.requests.slice(before).some(request => request.frame.method === 'runtime.bootstrap' || request.frame.method === 'runtime.events')).toBe(false)
    expect(attempts).not.toContain(alternate.endpoint)
  } finally { await unmount() }
})

it('the paired mobile healthy reader gets a fresh same-stream check after one lost proof', async () => {
  const f = await actualRelayOwner(), { keyPair, offer } = f.options
  ports.pair = keyPair
  const alternate = { ...offer.relay, endpoint: offer.relay.endpoint.replace('127.0.0.1:', '127.0.0.2:') }
  const { attempts } = relayRoutes(offer.relay, new Set([alternate.endpoint]))
  const unmount = await mountConnection({ ...offer, alternateRelays: [alternate] })
  try {
    await wait(() => expect(ports.clients[0]?.sessionObservation().state).toBe('ready'))
    const client = ports.clients[0]!, recheck = vi.spyOn(client, 'recheckRelayReader')
    const original = f.requests.find(request => request.frame.method === 'runtime.events')!.connection
    let late: (() => Promise<void>) | undefined, dropping = true, refusedOtherOwner = false
    f.reply(async (frame, connection, send) => {
      const request = f.requests.find(request => request.connection === connection && request.frame.id === frame.id)
      if (dropping && connection === original) {
        if (!late && request?.frame.method === 'runtime.owner.identity') late = async () => { await send(frame) }
        return
      }
      if (dropping && request?.frame.method === 'runtime.bootstrap') {
        // The address responds, but a different owner instance cannot replace this reader.
        const result = frame.result as { owner: { ownerInstanceId: string } }
        refusedOtherOwner = true
        await send({ ...frame, result: { ...result, owner: { ...result.owner, ownerInstanceId: 'other-owner' } } })
        return
      }
      await send(frame)
    })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await expect(recheck.mock.results[0]!.value).resolves.toBe('unconfirmed')
    await wait(() => expect(document.querySelector('.mobile-app')?.getAttribute('data-connection')).toBe('unconfirmed'))
    const firstStandby = attempts.filter(address => address === alternate.endpoint).length
    expect(firstStandby).toBeGreaterThan(0)
    expect(refusedOtherOwner).toBe(true)
    dropping = false
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await expect(recheck.mock.results[1]!.value).resolves.toBe('retained')
    await wait(() => expect(document.querySelector('.mobile-app')?.getAttribute('data-connection')).toBe('connected'))
    expect(attempts.filter(address => address === alternate.endpoint)).toHaveLength(firstStandby)
    await late!()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await expect(recheck.mock.results[2]!.value).resolves.toBe('retained')
    expect(f.requests.filter(request => request.frame.method === 'runtime.events')).toHaveLength(1)
    const proofs = f.requests.filter(request => request.connection === original && request.frame.method === 'runtime.owner.identity')
    expect(new Set(proofs.map(request => request.frame.id)).size).toBe(3)
    expect(client.sessionObservation().state).toBe('ready')
    expect(ports.clients).toEqual([client])
  } finally { await unmount() }
})

it('the paired mobile retries a half-open reader on its original address after all standbys fail without another foreground event', async () => {
  const f = await actualRelayOwner(), { keyPair, offer } = f.options
  ports.pair = keyPair
  const alternate = { ...offer.relay, endpoint: offer.relay.endpoint.replace('127.0.0.1:', '127.0.0.2:') }
  const { attempts } = relayRoutes(offer.relay, new Set([alternate.endpoint]))
  const unmount = await mountConnection({ ...offer, alternateRelays: [alternate] })
  const indicator = () => document.querySelector('.mobile-app')?.getAttribute('data-connection')
  try {
    await wait(() => expect(ports.clients[0]?.sessionObservation().state).toBe('ready'))
    const client = ports.clients[0]!, workface = getDeviceWorkface().recordIdentity()
    const readers = () => f.requests.filter(request => request.frame.method === 'runtime.events')
    const original = readers()[0]!
    const checks = () => f.requests.filter(request => request.frame.method === 'runtime.bootstrap')
    const before = checks().length
    let unavailable = true
    f.reply(async (frame, connection, send) => {
      // The event socket stays open but silent, even when new reads can reach the Host again.
      if (connection === original.connection || unavailable && checks().some(request =>
        request.connection === connection && request.frame.id === frame.id)) return
      await send(frame)
    })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await wait(() => expect(indicator()).toBe('unconfirmed'))
    expect(attempts).toContain(alternate.endpoint)
    expect(checks().slice(before)).toHaveLength(1)
    expect(readers()).toHaveLength(1)
    unavailable = false
    await wait(() => expect(indicator()).toBe('connected'))
    const resumed = readers().at(-1)!
    expect(resumed.connection).not.toBe(original.connection)
    expect(resumed.frame.params?.consumerId).toBe(original.frame.params?.consumerId)
    expect(resumed.frame.params?.fence).toEqual(original.frame.params?.fence)
    expect(checks().slice(before).map(request => request.frame.params?.agentSessionIds)).toEqual([[], []])
    expect(client.sessionObservation().state).toBe('ready')
    expect(ports.clients).toEqual([client])
    expect(getDeviceWorkface().recordIdentity()).toBe(workface)
    expect((await client.readAgentSession('caller'))?.run.runId).toBe('run-caller')
    expect(f.rawInput).not.toHaveBeenCalled()
  } finally { await unmount() }
})

it('marks interrupted updates until the same mobile reader recovers over a new socket', async () => {
  const f = await actualRelayOwner(), { keyPair, offer } = f.options
  ports.pair = keyPair
  const denied = new Set<string>(), routes = relayRoutes(offer.relay, denied)
  const unmount = await mountConnection(offer)
  const indicator = () => document.querySelector('.mobile-app')?.getAttribute('data-connection')
  try {
    await wait(() => expect(ports.clients[0]?.sessionObservation().state).toBe('ready'))
    await wait(() => expect(indicator()).toBe('connected'))
    const client = ports.clients[0]!, owner = getDeviceWorkface().recordIdentity()
    denied.add(offer.relay.endpoint)
    await act(async () => { routes.interrupt() })
    await wait(() => expect(indicator()).toBe('unconfirmed'))
    expect(client.sessionObservation().state).toBe('unavailable')
    denied.clear()
    await wait(() => expect(indicator()).toBe('connected'))
    expect(client.sessionObservation().state).toBe('ready')
    expect(ports.clients).toEqual([client])
    expect(getDeviceWorkface().recordIdentity()).toBe(owner)
    expect((await client.readAgentSession('caller'))?.run.runId).toBe('run-caller')
  } finally { await unmount() }
})

it('a single-address paired mobile foreground uses a fresh reader on its original address', async () => {
  const f = await actualRelayOwner(), { keyPair, offer } = f.options
  ports.pair = keyPair
  const unmount = await mountConnection({ ...offer, alternateRelays: [] })
  try {
    await wait(() => expect(ports.clients[0]?.sessionObservation().state).toBe('ready'))
    const original = f.requests.find(request => request.frame.method === 'runtime.events')!
    f.reply(async (frame, connection, send) => { if (connection !== original.connection) await send(frame) })
    const client = ports.clients[0]!, recheck = vi.spyOn(client, 'recheckRelayReader')
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await expect(recheck.mock.results[0]!.value).resolves.toBe('moved')
    const readers = f.requests.filter(request => request.frame.method === 'runtime.events')
    expect(readers).toHaveLength(2)
    expect(readers[1]!.connection).not.toBe(original.connection)
    expect(readers[1]!.frame.params?.consumerId).toBe(original.frame.params?.consumerId)
    expect(client.sessionObservation().state).toBe('ready')
  } finally { await unmount() }
})

it('the paired mobile healthy original reader cancels the standby when its response arrives', async () => {
  const f = await actualRelayOwner(), { keyPair, offer } = f.options
  ports.pair = keyPair
  const alternate = { ...offer.relay, endpoint: offer.relay.endpoint.replace('127.0.0.1:', '127.0.0.2:') }
  const { attempts, sockets } = relayRoutes(offer.relay, new Set())
  const unmount = await mountConnection({ ...offer, alternateRelays: [alternate] })
  const originalReply = held(), standbyEntered = held(), standbyReply = held()
  try {
    await wait(() => expect(ports.clients[0]?.sessionObservation().state).toBe('ready'))
    const client = ports.clients[0]!, recheck = vi.spyOn(client, 'recheckRelayReader')
    const original = f.requests.find(request => request.frame.method === 'runtime.events')!.connection
    f.reply(async (frame, connection, send) => {
      const request = f.requests.find(request => request.connection === connection && request.frame.id === frame.id)
      if (connection === original) {
        if (request?.frame.method !== 'runtime.owner.identity') return
        await originalReply.promise
      } else if (request?.frame.method === 'runtime.bootstrap') {
        standbyEntered.resolve()
        await standbyReply.promise
      }
      await send(frame)
    })
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await standbyEntered.promise
    expect(attempts).toContain(alternate.endpoint)
    const standbySocket = sockets.get(alternate.endpoint)!
    originalReply.resolve()
    await expect(recheck.mock.results[0]!.value, 'Current reader proof must cancel the standby').resolves.toBe('retained')
    await wait(() => expect(standbySocket.readyState).toBe(WebSocket.CLOSED))
    expect(f.requests.filter(request => request.frame.method === 'runtime.events')).toHaveLength(1)
    expect(client.sessionObservation().state).toBe('ready')
  } finally { originalReply.resolve(); standbyReply.resolve(); await unmount() }
})

it.each(['directory', 'same-Run refresh', 'status reply'])('a paired phone spends its owner connection on the saved answer despite a held %s', async heldRead => {
  const f = await actualRelayOwner(), { keyPair, offer } = f.options
  // The public gateway serves the standalone entry without a LAN build receipt.
  vi.stubEnv('MODE', 'standalone')
  const releasePage = held(), releaseDirectory = held()
  const size = { width: browser.innerWidth, height: browser.innerHeight }
  f.cleanup(() => browser.happyDOM.setWindowSize(size))
  browser.happyDOM.setWindowSize({ width: 390, height: 844 })
  ports.pair = keyPair
  const owner = getDeviceWorkface(), draft: [string, string] = [JSON.stringify(['draft', 'caller']), 'Draft during slow first read']
  await owner.replaceBackup({ ...emptyDeviceWorkface(), selectedSessionId: 'caller',
    conversation: { version: 1, drafts: [draft], attempts: [], responses: [] } })
  const first = await mountConnection({ ...offer, alternateRelays: [] })
  await wait(() => expect(owner.snapshotIdentity().host?.runtimeId).toBeTruthy())
  await wait(() => expect(document.querySelector('[contenteditable="true"]')?.textContent).toBe(draft[1]))
  await first()
  await wait(() => expect(f.activeSockets()).toHaveLength(0))
  const binding = owner.snapshotIdentity()
  const confirm = owner.confirmHost.bind(owner), releaseBinding = held()
  const bindingWrite = vi.spyOn(owner, 'confirmHost').mockImplementation(async (...args) => {
    await releaseBinding.promise
    return confirm(...args)
  })
  const calls = f.requests.length, before = f.handshakes()
  const requests = () => f.requests.slice(calls)
  const method = (row: ReturnType<typeof requests>[number]) =>
    (row.frame.params?.invocation as { method?: string } | undefined)?.method ?? row.frame.method
  const list = f.host.client.readAgentSessions.bind(f.host.client)
  vi.spyOn(f.host.client, 'readAgentSessions').mockImplementation(async () => { await releaseDirectory.promise; return list() })
  const failRefresh = held(), releaseStatus = held()
  let handshakes = 0
  f.reply(async (frame, connection, send) => {
    const row = requests().find(item => item.connection === connection && item.frame.id === frame.id)
    if (row && method(row) === 'readAgentConversation') {
      handshakes = f.handshakes() - before
      await releasePage.promise
    }
    // No independent process-state event may rescue the first status check.
    if (row && method(row) === 'listRuns') await releasePage.promise
    if (row && method(row) === 'statusAgent') await releaseStatus.promise
    await send(frame)
  })
  const close = await mountConnection()
  try {
    await wait(() => expect(bindingWrite).toHaveBeenCalled())
    await act(async () => releaseBinding.resolve())
    await wait(() => expect(handshakes).toBeGreaterThan(0))
    const identity = requests().find(row => method(row) === 'runtime.owner.identity')!
    const answer = requests().find(row => method(row) === 'readAgentConversation')!
    expect(answer.connection, 'first answer reuses the authenticated owner connection').toBe(identity.connection)
    expect(handshakes, 'no extra first-read handshake besides the independent event stream').toBeLessThanOrEqual(2)
    await wait(() => expect(requests().map(method)).toEqual(expect.arrayContaining([
      'readAgentSession', 'runtime.events', 'settings.appearance.watch', 'space.ls'
    ])))
    const reads = () => requests().filter(row => method(row) === 'readAgentSession').length
    const statusRequests = () => requests().filter(row => method(row) === 'statusAgent').length
    const checkStarted = () => vi.waitFor(() => expect(statusRequests()).toBe(1), { timeout: 3000 })
    if (heldRead === 'status reply') await checkStarted()
    if (heldRead !== 'directory') {
      vi.spyOn(f.host.client, 'readAgentSession').mockImplementationOnce(async () => {
        await failRefresh.promise
        throw Error('The second point read is unavailable')
      })
      await act(async () => releaseDirectory.resolve())
      await wait(() => expect(reads()).toBe(2))
    }
    if (heldRead !== 'status reply') await checkStarted()
    if (heldRead !== 'directory') {
      await act(async () => failRefresh.resolve())
      await wait(() => expect(document.querySelector('[aria-description="对话信息待确认"]')).not.toBeNull())
      await act(async () => releaseStatus.resolve())
      await vi.waitFor(() => expect(reads(), 'status must still verify the Run').toBe(3), { timeout: 2500 })
      expect(statusRequests()).toBe(heldRead === 'status reply' ? 2 : 1)
    }
    expect(requests().map(method)).not.toContain('device.hello')
    expect(owner.snapshotIdentity()).toEqual(binding)
    expect(owner.snapshot().record.conversation.drafts).toContainEqual(draft)
    expect(f.rawInput).not.toHaveBeenCalled()
  } finally {
    releaseBinding.resolve(); releasePage.resolve(); releaseDirectory.resolve(); failRefresh.resolve(); releaseStatus.resolve()
    await close()
  }
})

it('actual main reads its original conversation and editable draft before the complete Host directory', async () => {
  const f = await actualRelayOwner(), entered = held(), release = held()
  f.cleanup(async () => { await act(async () => { for (const root of ports.roots.splice(0)) root.unmount() }) })
  f.cleanup(() => release.resolve())
  ports.pair = f.options.keyPair
  const original = f.host.client.readAgentSessions.bind(f.host.client)
  let recovered = false
  vi.spyOn(f.host.client, 'readAgentSessions').mockImplementation(async () => {
    if (recovered) return await original()
    entered.resolve(); await release.promise
    throw Error('Private complete directory temporarily unavailable')
  })
  const record = { id: 'exact-original-answer', agentSessionId: 'caller', kind: 'assistant_message' as const,
    source: 'native-hook' as const, status: 'complete' as const, title: 'Original answer',
    content: 'The original answer is readable before unrelated directory preparation.', createdAt: 1, updatedAt: 1 }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: 'caller', item: record })
  const owner = getDeviceWorkface(), key = JSON.stringify(['draft', 'caller'])
  await owner.replaceBackup({ ...emptyDeviceWorkface(), host: { origin: location.origin, hostId: f.options.offer.serverId }, selectedSessionId: 'caller',
    conversation: { version: 1, drafts: [[key, 'Original unsent draft']], attempts: [], responses: [] } })
  const drafts = createLocalDrafts()
  drafts.attempts.set(key, { operationId: 'original-unknown-input', runId: 'run-caller', draft: 'Original unknown input', phase: 'unknown',
    message: 'Original unconfirmed outcome', inputRequested: true })
  await drafts.save()
  const recordId = owner.recordIdentity()
  localStorage.setItem('agentmux.connection-offer.v2', JSON.stringify(f.options.offer))
  try {
    await act(async () => { await import('../src/main') })
    await entered.promise
    await wait(() => expect(document.querySelector('[contenteditable="true"]')?.textContent,
      'The actual original editor must be available while the whole directory is still held').toBe('Original unsent draft'))
    await wait(() => expect(f.requests.some(request => request.frame.method === 'runtime.invoke' &&
      Reflect.get(request.frame.params?.invocation ?? {}, 'method') === 'readAgentSession')).toBe(true))
    await wait(() => expect(document.querySelector('[data-captured-reply-observation="exact-original-answer"]')).not.toBeNull())
    const captured = document.querySelector<HTMLButtonElement>('[data-captured-reply-observation="exact-original-answer"] .conversation-reply-observation__toggle')
    if (captured?.getAttribute('aria-expanded') === 'false') await act(async () => captured.click())
    await wait(() => expect(document.querySelector('[data-captured-reply-observation="exact-original-answer"] .conversation-reply-observation__body')?.textContent).toContain(record.content))
    const editor = document.querySelector('[contenteditable="true"]'), client = ports.clients[0]!
    expect(client.sessionObservation()).toEqual({ state: 'unconfirmed', hasSnapshot: false })
    const keyPair = ports.pair
    // A pending local attempt must retain its original unknown outcome through
    // a directory failure. It is never replayed merely to improve observation.
    const before = owner.snapshot()
    expect(document.querySelector('.mobile-app')?.getAttribute('data-connection')).toBe('connected')
    release.resolve()
    await wait(() => expect(client.sessionObservation().state).toBe('unavailable'))
    await wait(() => expect(document.querySelector('.mobile-app')?.getAttribute('data-connection')).toBe('unconfirmed'))
    expect(document.querySelector('[contenteditable="true"]')).toBe(editor)
    expect(editor?.textContent).toBe('Original unsent draft')
    expect(document.querySelector('.mobile-session-actions')?.getAttribute('data-conversation-status')).toBe('issue')
    expect(document.querySelector('[data-captured-reply-observation="exact-original-answer"] .conversation-reply-observation__body')?.textContent).toContain(record.content)
    expect(owner.recordIdentity()).toBe(recordId); expect(ports.pair).toBe(keyPair)
    expect(owner.snapshot().record.conversation).toEqual(before.record.conversation)
    expect((await client.readAgentSession('caller'))?.run.runId).toBe('run-caller')
    recovered = true
    await act(async () => { await client.connect() })
    await wait(() => expect(client.sessionObservation().state).toBe('ready'))
    expect(document.querySelector('.mobile-app')?.getAttribute('data-connection')).toBe('connected')
    expect(document.querySelector('[contenteditable="true"]')).toBe(editor)
    expect(editor?.textContent).toBe('Original unsent draft')
    expect(owner.recordIdentity()).toBe(recordId)
    expect(owner.snapshot().record.conversation.drafts).toContainEqual([key, 'Original unsent draft'])
    expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.rawInput).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  } finally { release.resolve() }
})

it('the original Focus and Composer distinguish a pending directory from a confirmed empty Host without a Session event', async () => {
  const f = await actualRelayOwner({ sessionIds: [] }), entered = held(), release = held()
  await new AgentMuxSpatialStateStore().registerFolder({ id: 'private-empty-project', hostId: 'local', name: 'Empty project', path: f.root })
  f.cleanup(() => release.resolve())
  const original = f.host.client.readAgentSessions.bind(f.host.client)
  vi.spyOn(f.host.client, 'readAgentSessions').mockImplementationOnce(async () => {
    entered.resolve(); await release.promise; return await original()
  })
  // An omitted optional presentation projection exercises the real metadata
  // consumer; the complete Core inventory is genuinely empty, not cropped.
  let omitPresentation = true
  f.reply(async (frame, connection, send) => {
    const request = f.requests.find(value => value.connection === connection && value.frame.id === frame.id)
    if (omitPresentation && request?.frame.method === 'space.ls' && frame.result) {
      const result = structuredClone(frame.result) as { catalog: { agentPresentation?: unknown } }
      delete result.catalog.agentPresentation
      await send({ ...frame, result })
    } else await send(frame)
  })
  const signal = new AbortController()
  const client = await connectRelayHostedClient({ ...f.options, name: 'empty directory consumer', signal: signal.signal,
    sessions: 'summary', waitForReady: false })
  f.cleanup(async () => { await client.dispose(); signal.abort() })
  await entered.promise
  const seen: string[] = []; client.onEvent(event => { seen.push(event.type) })
  const { MobileSpatialNavigation } = await import('../src/navigation/MobileSpatialNavigation')
  const { MobileConversationHeaderFixture } = await import('./conversation-header-fixture')
  const { MobileNoticeProvider } = await import('../src/notices/MobileNotice')
  const { createBrowserPlatform } = await import('../src/platform/browser')
  const { createRoot } = await import('react-dom/client')
  const { paste } = await import('./conversation-fixture')
  const element = document.getElementById('root')!, root = createRoot(element)
  let presentations = 0
  f.cleanup(async () => { await act(async () => { for (const owned of ports.roots.splice(0)) owned.unmount() }) })
  await act(async () => root.render(<MobileNoticeProvider>
    <MobileSpatialNavigation home="focus" client={client} connected onPresentation={() => { presentations++ }} openSession={() => { throw Error('No Session was selected') }} />
    <MobileConversationHeaderFixture client={client} agentSessionId="retained-original" connection={{ state: 'connected', message: 'Original private Host' }}
      platform={createBrowserPlatform()} onShowTerminal={() => { throw Error('No terminal was requested') }} />
  </MobileNoticeProvider>))
  try {
    // Finish the independent Space projection and its subscription effects
    // before releasing metadata. Its later render must not mask a missed ready.
    await wait(() => expect(presentations).toBe(1))
    await wait(() => expect(element.querySelector('.mobile-focus-facet')?.textContent).toContain('正在读取已有会话'))
    await wait(() => expect(element.querySelector('[contenteditable="true"]')).not.toBeNull())
    await paste(element, '@')
    await wait(() => expect(document.querySelector('.composer__suggestion-feedback')?.textContent).toContain('引用目录'))
    const editor = element.querySelector('[contenteditable="true"]')
    release.resolve()
    await wait(() => expect(client.sessionObservation()).toEqual({ state: 'ready', hasSnapshot: true }))
    await wait(() => expect(document.querySelector('.composer__suggestion-feedback')).toBeNull())
    expect(seen).toContain('session-observation-state'); expect(seen).not.toContain('agent-session')
    expect(client.sessionObservationScope()).toBeNull(); expect(client.agentSessions()).toEqual([])
    expect(element.querySelector('.mobile-focus-facet')?.textContent).not.toContain('正在读取已有会话')
    omitPresentation = false
    const refresh = element.querySelector<HTMLButtonElement>('.mobile-focus-facet button[aria-label="重新读取 Focus"]')!
    await act(async () => refresh.click())
    await wait(() => expect(element.querySelector('.mobile-focus-facet')?.textContent).toContain('暂无会话'))
    expect(element.querySelector('[contenteditable="true"]')).toBe(editor)
    expect(editor?.textContent).toBe('@')
    expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.rawInput).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  } finally { release.resolve() }
})

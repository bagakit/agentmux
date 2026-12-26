import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fileUploadRevision } from '@agentmux/core/files'
import { connectionLinkUrl, CONNECTION_METADATA_PATH, type ConnectionOffer } from '@agentmux/relay/offer'
import { fixture, history as originalHistory, deferred } from './conversation-fixture'
import { readingPages } from './device-locks'
import { DEVICE_WORKFACE_KEY } from '../src/recovery/device-storage-lock'

const ports = vi.hoisted(() => ({ connect: vi.fn(), pair: { publicKey: new Uint8Array(32).fill(7), secretKey: new Uint8Array(32).fill(9) }, roots: [] as Root[], beforeRender: null as null | (() => void) }))
vi.mock('@agentmux/core/relay-hosted', async original => ({ ...await original<object>(), connectRelayHostedClient: ports.connect }))
vi.mock('../src/connection/relay-identity', () => ({ deviceRelayIdentity: async () => ports.pair, existingDeviceRelayIdentity: async () => ports.pair }))
vi.mock('@capacitor/core', async original => ({ ...await original<object>(), Capacitor: { isNativePlatform: () => false } }))
vi.mock('react-dom/client', async original => {
  const module = await original<typeof import('react-dom/client')>()
  return { ...module, createRoot: (...args: Parameters<typeof module.createRoot>) => {
    const root = module.createRoot(...args), render = root.render.bind(root)
    root.render = element => { ports.beforeRender?.(); ports.beforeRender = null; render(element) }
    ports.roots.push(root); return root
  } }
})
const OFFER = 'agentmux.connection-offer.v2'
const offer = (): ConnectionOffer => ({ v: 2, serverId: 'host-original', daemonPublicKeyB64: Buffer.alloc(32, 7).toString('base64'), relay: { endpoint: location.host, useTls: location.protocol === 'https:' } })
let moduleGate: ReturnType<typeof deferred<void>>
let clientGate: ReturnType<typeof deferred<void>>
let controls: ReturnType<typeof deferred<void>>
let editorGate: ReturnType<typeof deferred<void>>
let moduleFailure: Error | null
const moduleStarted = vi.fn()
beforeEach(async () => {
  vi.resetModules(); localStorage.clear(); sessionStorage.clear(); history.replaceState(null, '', '/')
  controls = deferred<void>(); editorGate = deferred<void>(); moduleGate = deferred<void>(); clientGate = deferred<void>(); moduleFailure = null; moduleStarted.mockClear(); ports.connect.mockReset()
  ports.beforeRender = null
  vi.doUnmock('../src/recovery/device-storage-lock')
  vi.doMock('../src/MobileApp', async original => { moduleStarted(); await moduleGate.promise; if (moduleFailure) throw moduleFailure; return original() })
})
afterEach(async () => {
  await act(async () => { controls.resolve(); clientGate.resolve(); moduleGate.resolve(); editorGate.resolve(); await vi.dynamicImportSettled(); for (const root of ports.roots.splice(0)) root.unmount() })
  vi.doUnmock('../src/conversation/mobile-composer-editor')
  vi.doUnmock('../src/conversation/conversation-workspace')
  document.body.replaceChildren(); vi.doUnmock('../src/mobile-client'); vi.doUnmock('../src/MobileApp'); vi.doUnmock('../src/conversation/conversation-content'); vi.restoreAllMocks(); vi.unstubAllGlobals()
})
async function entry(url: string, mode: 'main' | 'standalone' = 'main') {
  document.body.innerHTML = '<div id="root"></div><div id="mobile-overlays"></div>'
  history.replaceState(null, '', url)
  await act(async () => { if (mode === 'standalone') await import('../src/standalone'); else await import('../src/main') })
}
function holdStandaloneClient() {
  const client = vi.fn(), content = vi.fn()
  vi.doMock('../src/mobile-client', async original => { client(); await clientGate.promise; return original() })
  vi.doMock('../src/conversation/conversation-content', async original => { content(); await moduleGate.promise; return original() })
  return { client, content }
}
function holdEditor() {
  const started = vi.fn()
  vi.doMock('../src/conversation/mobile-composer-editor', async original => {
    started()
    await editorGate.promise
    return original()
  })
  return started
}
async function wait(check: () => void) { await vi.waitFor(async () => { await act(async () => {}); check() }, { timeout: 5000, interval: 10 }) }
async function action(name: string) {
  const button = [...document.querySelectorAll('button')].find(node => node.textContent === name && !node.closest('[hidden]'))
  expect(button, name).toBeDefined(); await act(async () => button!.click())
}
function metadata(value: ConnectionOffer) { const response = new Response(JSON.stringify(value)); Object.defineProperty(response, 'url', { value: location.origin + CONNECTION_METADATA_PATH }); return response }
function connected() {
  const f = fixture()
  f.client.forwardRpc = vi.fn(async method => method === 'space.ls' ? { catalog: { spaces: [], zones: [], tabs: [], regions: [], locations: [], bindings: [], agentPresentation: [] } } : { agents: [], projects: [], unavailable: [] }) as typeof f.client.forwardRpc
  f.client.dispose = vi.fn(async () => {}); ports.connect.mockResolvedValue(f.client)
  return f
}

it('actual main starts its saved connection while the real product module is held, then retains that App through transport observations', async () => {
  const f = connected(), read = vi.fn(); vi.stubGlobal('fetch', read); localStorage.setItem(OFFER, JSON.stringify(offer()))
  await entry(location.origin + '/')
  await wait(() => expect(ports.connect).toHaveBeenCalledOnce())
  expect(moduleStarted).toHaveBeenCalledOnce(); expect(document.querySelector('.mobile-app')).toBeNull()
  expect(document.body.textContent).toContain('正在准备工作面'); expect(read).not.toHaveBeenCalled()
  await act(async () => { moduleGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.querySelector('.mobile-app')).not.toBeNull())
  const app = document.querySelector('.mobile-app')
  await act(async () => f.emit({ type: 'connection-state', state: 'lost', observationOrigin: { boundary: 'consumer-core', kind: 'runtime-connection' } } as never))
  expect(document.querySelector('.mobile-app')).toBe(app); expect(f.client.dispose).not.toHaveBeenCalled()
  expect(ports.connect).toHaveBeenCalledOnce(); expect(f.submit).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled()
})

it('opens an unpaired device without loading the conversation editor or starting a connection', async () => {
  const loaded = vi.fn()
  vi.doMock('../src/conversation/conversation-content', async original => { loaded(); return original() })
  await entry(location.origin + '/')
  await act(async () => { moduleGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.querySelector('.mobile-connect-page')?.getAttribute('data-connect-state')).toBe('unpaired'))
  expect(loaded).not.toHaveBeenCalled()
  expect(ports.connect).not.toHaveBeenCalled()
})

it('starts the saved conversation in parallel with the shell and mounts one reader and the original draft', async () => {
  const owner = (await import('../src/recovery/device-workface')).getDeviceWorkface()
  const f = connected(), read = vi.spyOn(f.client, 'readAgentConversation'), loaded = vi.fn()
  f.setPage({ ...originalHistory(), changesCursor: 'original-native-cut' })
  await owner.updateNavigation({ selectedSessionId: 'session-original', panel: 'conversation', hostUrl: '' })
  await owner.updateConversation({ version: 1, drafts: [[JSON.stringify(['draft', 'session-original']), 'Saved on this device']], attempts: [], responses: [] })
  const original = offer()
  localStorage.setItem(OFFER, JSON.stringify(original))
  vi.doMock('../src/conversation/conversation-content', async original => { loaded(); return original() })
  await entry(location.origin + '/')
  await wait(() => expect(ports.connect).toHaveBeenCalledOnce())
  expect(moduleStarted).toHaveBeenCalledOnce()
  expect(loaded, 'recovery must not wait for the shell to download').toHaveBeenCalledOnce()
  expect(document.querySelector('.mobile-app')).toBeNull()
  expect(read).not.toHaveBeenCalled()
  await act(async () => { moduleGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.body.textContent).toContain('原生回答'))
  const reader = document.querySelector('.mobile-conversation')
  expect(reader).not.toBeNull()
  await wait(() => expect(document.querySelector('[contenteditable=true]')?.textContent).toContain('Saved on this device'))
  expect(document.querySelector('.mobile-conversation')).toBe(reader)
  expect(read).toHaveBeenCalledOnce()
  expect(read.mock.calls[0]![0].agentSessionId).toBe('session-original')
  expect(loaded).toHaveBeenCalledOnce()
  expect(ports.connect).toHaveBeenCalledOnce()
  expect(f.submit).not.toHaveBeenCalled()
})

it.each(['paged', 'inline'] as const)('standalone starts %s conversation assets before client execution and only reads after admission', async format => {
  const { getDeviceWorkface } = await import('../src/recovery/device-workface')
  const owner = getDeviceWorkface(), f = connected(), read = vi.spyOn(f.client, 'readAgentConversation')
  f.setPage({ ...originalHistory(), changesCursor: 'original-native-cut' })
  const navigation = { selectedSessionId: 'session-original', panel: 'conversation', hostUrl: '' } as const
  if (format === 'paged') {
    await owner.confirmHost({ origin: location.origin, hostId: offer().serverId, runtimeId: 'original-runtime',
      deviceKeyFingerprint: fileUploadRevision(ports.pair.publicKey) })
    await owner.updatePresentation(navigation, { primary: 'focus', showSession: true, showGoalWork: false, identity: null, profile: null })
  } else await owner.updateNavigation(navigation)
  const key = JSON.stringify(['draft', 'session-original'])
  await owner.updateConversation({ version: 1, drafts: [[key, 'Original draft']], attempts: [], responses: [] })
  await owner.editConversation([{ bucket: 'drafts', key, expected: 'Original draft', next: 'Latest draft' }], owner.recordIdentity(), true)
  if (format === 'inline') localStorage.setItem(DEVICE_WORKFACE_KEY, JSON.stringify(owner.snapshot().record))
  localStorage.setItem(OFFER, JSON.stringify(offer()))
  const head = localStorage.getItem(DEVICE_WORKFACE_KEY)!, index = JSON.parse(head)
  const base = format === 'paged' ? localStorage.getItem(DEVICE_WORKFACE_KEY + '/' + index.base)! : head
  expect(base).toContain('session-original')
  vi.resetModules() // New document owner over the original saved device.
  const { client, content } = holdStandaloneClient()
  vi.doMock('../src/conversation/conversation-workspace', async original => {
    await controls.promise
    return original()
  })
  const editor = holdEditor()
  const loader = await import('../src/connection/load-mobile-editor')
  const interrupted = format === 'inline' ? vi.spyOn(loader, 'loadMobileEditor')
    .mockRejectedValue(new Error('Editor download interrupted')) : undefined
  const parse = vi.spyOn(JSON, 'parse')
  await entry(location.origin + '/', 'standalone')
  await wait(() => { expect(client).toHaveBeenCalledOnce(); expect(moduleStarted).toHaveBeenCalledOnce(); expect(content).toHaveBeenCalledOnce() })
  expect(editor).not.toHaveBeenCalled()
  expect(ports.connect).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  expect(localStorage.getItem(DEVICE_WORKFACE_KEY)).toBe(head)
  await act(async () => clientGate.resolve())
  await wait(() => expect(ports.connect).toHaveBeenCalledOnce())
  expect(read).not.toHaveBeenCalled()
  expect(parse.mock.calls.filter(([raw]) => raw === base), 'decode the original device base once').toHaveLength(1)
  parse.mockRestore()
  expect(editor).not.toHaveBeenCalled()
  await act(async () => moduleGate.resolve())
  const opening = '.mobile-conversation-opening blockquote'
  await wait(() => expect(document.querySelector(opening)?.textContent).toBe('原生回答'))
  expect(document.querySelector('[contenteditable=true]')).toBeNull()
  expect(read).toHaveBeenCalledOnce()
  const reader = document.querySelector('.mobile-conversation')
  expect(reader).not.toBeNull()
  if (format === 'paged') await wait(() => expect(editor, 'fetch the visible editor alongside rich controls').toHaveBeenCalledOnce())
  await act(async () => controls.resolve())
  await wait(() => expect(document.querySelector(opening)).toBeNull())
  expect(document.body.textContent).toContain('原生回答')
  if (format === 'inline') {
    await wait(() => expect(document.body.textContent).toContain('输入框未加载'))
    expect(document.body.textContent).not.toContain('保全并重开')
    interrupted?.mockRestore()
    await action('重试')
  }
  await wait(() => expect(editor).toHaveBeenCalledOnce())
  expect(document.body.textContent).toContain('正在加载输入框')
  await act(async () => { editorGate.resolve(); await vi.dynamicImportSettled() })
  expect(document.querySelector('.mobile-conversation')).toBe(reader)
  await wait(() => expect(document.querySelector('[contenteditable=true]')?.textContent).toContain('Latest draft'))
  if (format === 'paged') expect(localStorage.getItem(DEVICE_WORKFACE_KEY), 'reopening the same paired conversation must retain its draft pages').toBe(head)
  expect(content).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
  expect(read.mock.calls[0]![0].agentSessionId).toBe('session-original')
  expect(f.submit).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled()
})

it.each([
  ['client', '工作面暂未加载', 'online'],
  ['shell', '工作面暂时无法打开', 'online'],
  ['conversation', '对话暂时无法打开', 'online'],
  ['workspace', '对话控件未加载', 'visibilitychange'],
  ['editor', '输入框未加载', 'online']
] as const)('recovers the interrupted %s import in place without replacing the connection or replaying input', async (part, message, event) => {
  const owner = (await import('../src/recovery/device-workface')).getDeviceWorkface()
  const draft = JSON.stringify(['draft', 'session-original'])
  await owner.updateNavigation({ selectedSessionId: 'session-original', panel: 'conversation', hostUrl: '' })
  await owner.updateConversation({ version: 1, drafts: [[draft, 'Saved before interruption']], attempts: [], responses: [] })
  const record = owner.recordIdentity()
  localStorage.setItem(OFFER, JSON.stringify(offer()))
  const f = connected(), read = vi.spyOn(f.client, 'readAgentConversation')
  f.setPage({ ...originalHistory(), changesCursor: 'original-native-cut' })
  const interrupted = new Error('Module unavailable while offline')
  // Reject the actual import, below the shared promises and any preloading.
  if (part === 'client') vi.doMock('../src/mobile-client', () => { throw interrupted })
  if (part === 'shell') moduleFailure = interrupted
  if (part === 'conversation') vi.doMock('../src/conversation/conversation-content', () => { throw interrupted })
  if (part === 'workspace') vi.doMock('../src/conversation/conversation-workspace', () => { throw interrupted })
  if (part === 'editor') vi.doMock('../src/conversation/mobile-composer-editor', () => { throw interrupted })
  await entry(location.origin + '/', part === 'client' ? 'standalone' : 'main')
  await act(async () => { moduleGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.body.textContent).toContain(message))
  if (part === 'client') expect(ports.connect).not.toHaveBeenCalled()
  else await wait(() => expect(ports.connect).toHaveBeenCalledOnce())
  const app = document.querySelector('.mobile-app'), reader = document.querySelector('.mobile-conversation')
  if (part !== 'shell' && part !== 'client') expect(app).not.toBeNull()
  if (part === 'workspace' || part === 'editor') expect(reader).not.toBeNull()
  if (part === 'client') vi.doUnmock('../src/mobile-client')
  if (part === 'shell') vi.doUnmock('../src/MobileApp')
  if (part === 'conversation') vi.doUnmock('../src/conversation/conversation-content')
  if (part === 'workspace') vi.doUnmock('../src/conversation/conversation-workspace')
  if (part === 'editor') vi.doUnmock('../src/conversation/mobile-composer-editor')
  const target = event === 'online' ? window : document
  await act(async () => { target.dispatchEvent(new Event(event)); target.dispatchEvent(new Event(event)); await vi.dynamicImportSettled() })
  await wait(() => expect(document.querySelector('[contenteditable=true]')?.textContent).toBe('Saved before interruption'))
  if (app) expect(document.querySelector('.mobile-app')).toBe(app)
  if (reader) expect(document.querySelector('.mobile-conversation')).toBe(reader)
  expect(document.body.textContent).not.toContain(message)
  expect(owner.recordIdentity()).toBe(record)
  expect(read).toHaveBeenCalledOnce()
  expect(ports.connect).toHaveBeenCalledOnce()
  expect(f.client.dispose).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled()
})

it('opens the original conversation offline, isolates other workfaces and replaces the excerpt without submitting the draft', async () => {
  const owner = (await import('../src/recovery/device-workface')).getDeviceWorkface()
  const draft = '请接着核对下一项'
  const navigate = (selectedSessionId: string) => owner.updateNavigation({ selectedSessionId, panel: 'conversation', hostUrl: '' })
  await navigate('session-original')
  await owner.updateConversation({ version: 1, drafts: [[JSON.stringify(['draft', 'session-original']), draft]], attempts: [], responses: [] })
  localStorage.setItem(OFFER, JSON.stringify(offer()))
  const f = connected()
  f.setPage({ ...originalHistory(), changesCursor: 'accepted', items: [
    { id: 'question', kind: 'user-message', contentParts: [{ kind: 'text', text: 'private answer' }],
      questionAnswers: [{ questionId: 'opaque', answer: 'private answer' }] },
    { id: 'diagnostic', kind: 'assistant-message', questionDiagnostic: { code: 'invalid', message: 'unsupported' },
      contentParts: [{ kind: 'text', text: 'private payload' }] },
    { id: 'answer', kind: 'assistant-message', contentParts: [
      { kind: 'text', text: '原生回答private envelope', readingRange: { start: 0, end: 4 } },
      { kind: 'text', text: 'private reasoning', contentEligibility: 'private' }
    ] }
  ] })
  moduleGate.resolve()
  await entry(location.origin + '/')
  await wait(() => expect(JSON.stringify(readingPages.get('conversation'))).toContain('原生回答'))
  expect(JSON.stringify(readingPages.get('conversation'))).not.toContain(draft)
  expect(JSON.stringify(readingPages.get('conversation'))).not.toContain('private')
  const original = owner.recordIdentity()
  expect(original).toBeNull()
  async function reopen() {
    await act(async () => { for (const root of ports.roots.splice(0)) root.unmount() })
    const { createRoot } = await import('react-dom/client')
    const { mobileClient } = await import('../src/mobile-client')
    await act(async () => createRoot(document.getElementById('root')!).render(mobileClient()))
    await wait(() => expect(document.querySelector('.mobile-conversation__reading')).not.toBeNull())
  }
  const { offlineReadingScope } = await import('../src/recovery/offline-reading')
  const scope = offlineReadingScope(original, owner.snapshotIdentity().host)
  expect(scope).not.toBeNull()
  readingPages.set('focus', { address: JSON.stringify([scope, 'directory']), value: [['session-original', '核对上线清单']] })
  const offline = deferred<typeof f.client>()
  ports.connect.mockReturnValue(offline.promise)
  await navigate('other')
  await reopen()
  expect(document.body.textContent).not.toContain('原生回答')
  await navigate('session-original')
  await reopen()
  await wait(() => expect(document.querySelector('.mobile-local-reading')?.textContent).toContain('原生回答'))
  expect(document.querySelector('.mobile-session-title')?.textContent).toBe('核对上线清单')
  expect(document.querySelector<HTMLButtonElement>('.composer-send')?.disabled).toBe(true)
  expect(document.querySelector('.mobile-local-reading button')).toBeNull()
  expect(document.querySelector('.mobile-local-reading')?.textContent).not.toContain('private')
  expect(document.querySelector('[contenteditable=true]')?.textContent).toBe(draft)
  const updated = connected()
  updated.setPage({ ...originalHistory(), changesCursor: 'after-recovery' })
  await act(async () => offline.resolve(updated.client))
  await wait(() => {
    expect(document.querySelector('.mobile-local-reading')).toBeNull()
    expect(document.querySelector('.mobile-conversation')?.textContent).toContain('原生回答')
  })
  expect(owner.recordIdentity()).toBe(original)
  expect(f.submit).not.toHaveBeenCalled()
  expect(updated.submit).not.toHaveBeenCalled()

  const refused = deferred<typeof f.client>()
  ports.connect.mockClear().mockReturnValue(refused.promise)
  await reopen()
  await wait(() => expect(document.querySelector('.mobile-local-reading')?.textContent).toContain('原生回答'))
  await act(async () => refused.reject(Object.assign(new Error('device access refused'), { code: 'CONTROL_PERMISSION_DENIED' })))
  await wait(() => expect(document.querySelector('.mobile-local-reading')).toBeNull())
  await act(async () => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')) })
  expect(ports.connect).toHaveBeenCalledOnce()
  expect(owner.recordIdentity()).toBe(original)
  expect(document.querySelector('[contenteditable=true]')?.textContent).toBe(draft)
  await owner.replaceBackup(owner.snapshot().record)
  expect(owner.recordIdentity()).not.toBe(original)
  ports.connect.mockReturnValue(new Promise(() => {}))
  await reopen()
  expect(document.body.textContent).not.toContain('原生回答')
})

it('keeps the accepted answer through a failed controls download and retries without another read', async () => {
  const owner = (await import('../src/recovery/device-workface')).getDeviceWorkface()
  await owner.updateNavigation({ selectedSessionId: 'session-original', panel: 'conversation', hostUrl: '' })
  localStorage.setItem(OFFER, JSON.stringify(offer()))
  const f = connected(), read = vi.spyOn(f.client, 'readAgentConversation')
  f.setPage({ ...originalHistory(), changesCursor: 'original-native-cut' })
  const loader = await import('../src/connection/load-mobile-modules')
  const failure = vi.spyOn(loader, 'loadMobileWorkspace').mockRejectedValue(new Error('Interrupted controls'))
  await entry(location.origin + '/', 'standalone')
  await act(async () => { moduleGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.querySelector('.mobile-conversation-opening blockquote')?.textContent).toBe('原生回答'))
  const original = document.querySelector('.mobile-conversation')
  failure.mockRestore()
  await action('重试加载')
  await wait(() => expect(document.querySelector('[contenteditable=true]')).not.toBeNull())
  expect(document.querySelector('.mobile-conversation')).toBe(original)
  expect(original?.textContent).toContain('原生回答')
  expect(read).toHaveBeenCalledOnce()
  expect(ports.connect).toHaveBeenCalledOnce()
  expect(f.submit).not.toHaveBeenCalled()
})

it('keeps the original conversation under Topics without downloading its hidden editor', async () => {
  const owner = (await import('../src/recovery/device-workface')).getDeviceWorkface()
  await owner.updatePresentation({ selectedSessionId: 'session-original', hostUrl: '', panel: 'conversation' },
    { primary: 'topics', showSession: false, showGoalWork: false, identity: null, profile: null,
      topics: { context: { categoryId: 'original-category', topicId: null, mode: 'discussion' }, sources: [] } })
  const f = connected(), editor = vi.fn()
  vi.doMock('../src/conversation/mobile-composer-editor', async original => { editor(); return original() })
  localStorage.setItem(OFFER, JSON.stringify(offer()))
  await entry(location.origin + '/')
  await wait(() => expect(ports.connect).toHaveBeenCalledOnce())
  await act(async () => { moduleGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.querySelector('.mobile-conversation-panel[hidden] .mobile-conversation')).not.toBeNull())
  expect(owner.snapshotNavigation().workface.selectedSessionId).toBe('session-original')
  expect(editor).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled()
})

it('standalone never trusts the opening selection when storage changes during download', async () => {
  const { emptyDeviceWorkface, getDeviceWorkface } = await import('../src/recovery/device-workface')
  const otherPage = getDeviceWorkface()
  const original = { ...emptyDeviceWorkface(), selectedSessionId: 'prior-session' }
  await otherPage.replaceBackup(original)
  localStorage.setItem(OFFER, JSON.stringify(offer()))
  vi.resetModules()
  const f = connected(), read = vi.spyOn(f.client, 'readAgentConversation')
  f.setPage({ ...originalHistory(), changesCursor: 'original-native-cut' })
  const { content } = holdStandaloneClient()
  await entry(location.origin + '/', 'standalone')
  await wait(() => expect(content).toHaveBeenCalledOnce())
  await otherPage.replaceBackup({ ...original, selectedSessionId: 'session-original' })
  await act(async () => clientGate.resolve())
  await wait(() => expect(ports.connect).toHaveBeenCalledOnce())
  const page = (await import('../src/recovery/device-workface')).getDeviceWorkface()
  expect(page.snapshotNavigation().workface.selectedSessionId).toBe('session-original')
  expect(page.recordIdentity()).toBe(otherPage.recordIdentity())
  await act(async () => { moduleGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.body.textContent).toContain('原生回答'))
  expect(read.mock.calls.map(([input]) => input.agentSessionId)).toEqual(['session-original'])
  expect(f.submit).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled()
})

it.each(['empty', 'damaged'] as const)('standalone skips speculative content on an %s device and retains the saved record', async kind => {
  // An empty saved workface still loads the client. A fresh install instead
  // stops at the lightweight pairing page and never requests this import.
  const { getDeviceWorkface, emptyDeviceWorkface } = await import('../src/recovery/device-workface')
  await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
  if (kind === 'damaged') localStorage.setItem(DEVICE_WORKFACE_KEY, 'unreadable')
  const saved = localStorage.getItem(DEVICE_WORKFACE_KEY)
  const { client, content } = holdStandaloneClient()
  await entry(location.origin + '/', 'standalone')
  await wait(() => expect(client).toHaveBeenCalledOnce())
  await act(async () => { clientGate.resolve(); moduleGate.resolve(); editorGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.querySelector('.mobile-app')).not.toBeNull())
  expect(content).not.toHaveBeenCalled()
  expect(ports.connect).not.toHaveBeenCalled()
  expect(localStorage.getItem(DEVICE_WORKFACE_KEY)).toBe(saved)
})

it.each(['main', 'standalone', 'recovered editor'] as const)('actual %s waits for the real product module before its first App read inside the original update transaction', async mode => {
  const { getDeviceWorkface, emptyDeviceWorkface } = await import('../src/recovery/device-workface')
  const { prepareReloadIdentity, reloadOfferIdentity } = await import('../src/connection/reload-identity')
  const owner = getDeviceWorkface(), original = offer(), draftKey = JSON.stringify(['draft', 'session-original'])
  await owner.replaceBackup({ ...emptyDeviceWorkface(), host: { origin: location.origin, hostId: original.serverId }, selectedSessionId: 'session-original',
    conversation: { version: 1, drafts: [[draftKey, 'Original saved body']], attempts: [], responses: [] } })
  await owner.retainGoalRequest({ runtimeId: 'original-runtime', ownerInstanceId: 'original-owner', deviceHostId: original.serverId, origin: location.origin,
    method: 'goal.delete', request: { goalId: 'original-goal', operationId: 'original-unknown', confirmation: 'delete' } }, owner.recordIdentity())
  const record = owner.snapshot().record
  prepareReloadIdentity(ports.pair, reloadOfferIdentity(original), owner.recordIdentity()); localStorage.setItem(OFFER, JSON.stringify(original))
  let active = 0
  vi.doMock('../src/recovery/device-storage-lock', async original => {
    const real = await original<typeof import('../src/recovery/device-storage-lock')>()
    return { ...real, withDeviceStorageLock: <T,>(action: () => T, signal?: AbortSignal) => real.withDeviceStorageLock(() => {
      active++; try { return action() } finally { active-- }
    }, signal) }
  })
  const originalRead = owner.snapshotNavigation.bind(owner), firstReads: number[] = []
  vi.spyOn(owner, 'snapshotNavigation').mockImplementation(() => { firstReads.push(active); return originalRead() })
  ports.connect.mockReturnValue(new Promise(() => {}))
  const editor = holdEditor()
  const failedEditor = mode === 'recovered editor'
    ? vi.spyOn(await import('../src/connection/load-mobile-editor'), 'loadMobileEditor').mockRejectedValue(new Error('Editor transfer interrupted'))
    : undefined
  const held = mode === 'standalone' ? holdStandaloneClient() : null
  const head = localStorage.getItem(DEVICE_WORKFACE_KEY)!, parse = vi.spyOn(JSON, 'parse')
  await entry(location.origin + '/#amux-update', mode === 'standalone' ? 'standalone' : 'main')
  if (held) {
    await wait(() => { expect(held.client).toHaveBeenCalledOnce(); expect(moduleStarted).toHaveBeenCalledOnce() })
    expect(parse.mock.calls.filter(([raw]) => raw === head), 'do not decode the device before an update handoff').toHaveLength(0)
    expect(held.content).not.toHaveBeenCalled()
    await act(async () => clientGate.resolve())
  }
  parse.mockRestore()
  await wait(() => expect(moduleStarted).toHaveBeenCalledOnce())
  expect(firstReads).toEqual([]); expect(document.querySelector('.mobile-app')).toBeNull(); expect(ports.connect).not.toHaveBeenCalled()
  await act(async () => moduleGate.resolve())
  if (failedEditor) {
    await wait(() => expect(document.body.textContent).toContain('工作面暂时无法打开'))
    expect(firstReads).toEqual([])
    expect(ports.connect).not.toHaveBeenCalled()
    failedEditor.mockRestore()
    await action('重试加载')
  }
  await wait(() => expect(editor).toHaveBeenCalledOnce())
  expect(firstReads).toEqual([])
  await act(async () => { editorGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.querySelector('.mobile-app')).not.toBeNull())
  expect(firstReads.length).toBeGreaterThan(0); expect(firstReads[0], 'Actual MobileApp loadWorkface reads inside the original real IDB transaction').toBeGreaterThan(0)
  expect(owner.recordIdentity()).toBe(record.recordId)
  expect(owner.snapshot().record.conversation).toEqual(record.conversation)
  expect(owner.snapshot().record.goalOperationRecords).toEqual(record.goalOperationRecords)
  expect(document.querySelector('[contenteditable=true]')?.textContent).toContain('Original saved body')
})

it.each(['success', 'failure'] as const)('actual main cancels only pending metadata and rereads its original pin while old %s stays late', async late => {
  const first = deferred<Response>(), second = deferred<Response>(), requests: AbortSignal[] = [], f = connected(), original = offer()
  const read = vi.fn((_url: unknown, input: RequestInit) => { requests.push(input.signal!); return requests.length === 1 ? first.promise : second.promise })
  vi.stubGlobal('fetch', read)
  await entry(connectionLinkUrl(location.origin + '/', original))
  await wait(() => expect(read).toHaveBeenCalledOnce())
  expect(ports.connect).not.toHaveBeenCalled(); await action('取消本次读取')
  expect(requests[0]!.aborted).toBe(true)
  expect(document.body.textContent).toContain('工作面与连接记录保留')
  await act(async () => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')) })
  expect(read).toHaveBeenCalledOnce(); expect(ports.connect).not.toHaveBeenCalled()
  await action('重新检查连接'); await wait(() => expect(read).toHaveBeenCalledTimes(2))
  expect(requests[1]!.aborted).toBe(false)
  moduleFailure = new Error('Product preparation failed while the original metadata remains pending')
  await act(async () => { moduleGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.body.textContent).toContain('工作面暂时无法打开'))
  await act(async () => { if (late === 'success') first.resolve(metadata(original)); else first.reject(new Error('Old metadata read failed after cancellation')) })
  expect(requests[1]!.aborted).toBe(false); expect(ports.connect).not.toHaveBeenCalled(); expect(localStorage.getItem(OFFER)).toBeNull()
  expect(document.body.textContent).toContain('正在读取连接')
  expect([...document.querySelectorAll('button')].some(node => node.textContent === '取消本次读取'), 'Old finally may not remove the newer observation recovery control').toBe(true)
  await act(async () => second.resolve(metadata(original)))
  await wait(() => expect(ports.connect).toHaveBeenCalledOnce())
  expect(ports.connect.mock.calls[0]![0].offer).toEqual(original)
  await wait(() => expect(localStorage.getItem(OFFER)).toBe(JSON.stringify(original)))
  expect(read).toHaveBeenCalledTimes(2); expect(f.client.dispose).not.toHaveBeenCalled()
  expect(f.submit).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled()
})

it('a rejected product module retains its healthy original connection and exposes the original preservation recovery action', async () => {
  const f = connected(), original = offer(); localStorage.setItem(OFFER, JSON.stringify(original))
  await entry(location.origin + '/'); await wait(() => expect(ports.connect).toHaveBeenCalledOnce())
  moduleFailure = new Error('Controlled original product module unavailable')
  await act(async () => { moduleGate.resolve(); await vi.dynamicImportSettled() })
  await wait(() => expect(document.body.textContent).toContain('工作面暂时无法打开'))
  const details = document.querySelector('details')!
  expect(details.querySelector('summary')?.textContent).toBe('加载详情')
  expect(details.querySelector('p')?.textContent?.length, 'The real import rejection remains discoverable in the original failure view').toBeGreaterThan(0)
  expect([...document.querySelectorAll('button')].some(node => node.textContent === '保全并重新打开网页')).toBe(true)
  await action('返回')
  expect(f.client.dispose).not.toHaveBeenCalled(); expect(localStorage.getItem(OFFER)).toBe(JSON.stringify(original))
  expect(f.submit).not.toHaveBeenCalled(); expect(f.signalAgent).not.toHaveBeenCalled()
})

it('actual main clears an old update metadata observation when explicit retry setup fails before another read', async () => {
  const { getDeviceWorkface } = await import('../src/recovery/device-workface')
  const owner = getDeviceWorkface(), original = offer(), pending = deferred<Response>()
  await owner.updateNavigation({ selectedSessionId: 'session-original', panel: 'conversation', hostUrl: '' })
  await owner.retainGoalRequest({ runtimeId: 'original-runtime', ownerInstanceId: 'original-owner', deviceHostId: original.serverId, origin: location.origin,
    method: 'goal.delete', request: { goalId: 'original-goal', operationId: 'original-unknown-retry', confirmation: 'delete' } }, owner.recordIdentity())
  const record = owner.snapshot().record, saved = JSON.stringify(original)
  localStorage.setItem(OFFER, saved)
  let signal: AbortSignal | undefined
  const read = vi.fn((_url: unknown, input: RequestInit) => { signal = input.signal!; return pending.promise })
  vi.stubGlobal('fetch', read)
  // Main decodes the real pin, then the public update fragment is installed
  // before React's first render. The original connection props/owner are real.
  ports.beforeRender = () => history.replaceState(null, '', '/#amux-update')
  await entry(connectionLinkUrl(location.origin + '/', original))
  await wait(() => expect(document.querySelector('.mobile-update-recovery')).not.toBeNull())
  await wait(() => expect(read).toHaveBeenCalledOnce())
  expect(document.body.textContent).toContain('正在读取连接')
  expect([...document.querySelectorAll('button')].some(node => node.textContent === '取消本次读取')).toBe(true)
  localStorage.setItem(OFFER, 'damaged original offer')
  await action('重新检查连接')
  await wait(() => expect(document.body.textContent).toContain('Mac 连接记录无法完整读取'))
  expect(signal!.aborted).toBe(true)
  expect(document.body.textContent).not.toContain('正在读取连接')
  expect([...document.querySelectorAll('button')].some(node => node.textContent === '取消本次读取')).toBe(false)
  expect(read).toHaveBeenCalledOnce(); expect(ports.connect).not.toHaveBeenCalled()
  await act(async () => pending.resolve(metadata(original)))
  expect(document.body.textContent).toContain('Mac 连接记录无法完整读取')
  expect(localStorage.getItem(OFFER)).toBe('damaged original offer')
  expect(owner.snapshot().record).toEqual(record)
  expect(document.querySelector('.mobile-app')).toBeNull()
})

it.each(['take', 'focus', 'storage', 'different gateway', 'download failure'] as const)(
  'standalone bounds the original handshake while the SDK is held (%s)', async scenario => {
    const prepare = vi.fn(() => ({ dispose: vi.fn() }))
    vi.doMock('@agentmux/core/public-rpc-relay', async original => ({ ...await original<object>(), prepareAgentMuxRpcRelay: prepare }))
    const here = new URL('https://mobile.example.test/')
    vi.stubGlobal('location', here)
    try {
      const { getDeviceWorkface } = await import('../src/recovery/device-workface')
      const owner = getDeviceWorkface()
      await owner.confirmHost({ origin: here.origin, hostId: offer().serverId, runtimeId: 'original-runtime',
        deviceKeyFingerprint: fileUploadRevision(ports.pair.publicKey) })
      if (scenario !== 'focus') await owner.updateNavigation({ selectedSessionId: 'session-original', panel: 'conversation', hostUrl: '' })
      const route = offer()
      if (scenario === 'different gateway') route.relay.endpoint = 'other.example.test'
      localStorage.setItem(OFFER, JSON.stringify(route))
      vi.resetModules()
      connected()
      vi.doMock('../src/mobile-client', async original => {
        await clientGate.promise
        if (scenario === 'download failure') throw Error('interrupted download')
        return original()
      })
      document.body.innerHTML = '<div id="root"></div><div id="mobile-overlays"></div>'
      await act(async () => { await import('../src/standalone') })
      if (scenario !== 'different gateway') await wait(() => expect(prepare).toHaveBeenCalledOnce())
      expect(ports.connect).not.toHaveBeenCalled()
      const opening = prepare.mock.results[0]?.value
      if (scenario === 'storage') {
        window.dispatchEvent(new StorageEvent('storage', { key: DEVICE_WORKFACE_KEY }))
        expect(opening.dispose).toHaveBeenCalled()
      }
      await act(async () => clientGate.resolve())
      if (scenario === 'download failure') {
        await wait(() => expect(opening.dispose).toHaveBeenCalled())
        expect(ports.connect).not.toHaveBeenCalled()
        return
      }
      await wait(() => expect(ports.connect).toHaveBeenCalledOnce())
      if (scenario === 'different gateway') expect(prepare).not.toHaveBeenCalled()
      expect(ports.connect.mock.calls[0]![0].relayOpening).toBe(scenario === 'take' || scenario === 'focus' ? opening : undefined)
    } finally {
      vi.doUnmock('@agentmux/core/public-rpc-relay')
    }
  })

it('stops before using a superseded single gateway when the offer changes during the device key read', async () => {
  const { getDeviceWorkface } = await import('../src/recovery/device-workface')
  const store = getDeviceWorkface()
  await store.confirmHost({ origin: location.origin, hostId: offer().serverId, runtimeId: 'original-runtime',
    deviceKeyFingerprint: fileUploadRevision(ports.pair.publicKey) })
  localStorage.setItem(OFFER, JSON.stringify(offer()))
  const keys = await import('../src/connection/relay-identity')
  vi.spyOn(keys, 'existingDeviceRelayIdentity').mockImplementationOnce(async () => {
    localStorage.removeItem(OFFER)
    return ports.pair
  })
  await entry(location.origin + '/')
  await wait(() => expect(document.body.textContent).toContain('原工作面或连接记录已变化'))
  expect(ports.connect).not.toHaveBeenCalled()
  expect(localStorage.getItem(OFFER)).toBeNull()
})

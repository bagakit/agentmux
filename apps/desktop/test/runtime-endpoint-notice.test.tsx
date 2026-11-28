import { currentNotificationRows, notificationTrigger, toggleNotificationCenter, toggleNotificationDetails, expandNotificationGroups, markShownNotificationsRead } from './helpers/notification-center'
import { fixtureEpoch as _reshape_fixtureEpoch } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createJSONStorage } from 'zustand/middleware'
import { GlobalSystemNotices } from '../src/renderer/src/components/GlobalSystemNotices'
import { SettingsNavigation } from '../src/renderer/src/components/SettingsNavigation'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { runtimeEndpointNotice } from '../src/renderer/src/lib/runtime-endpoint-notice'
import { CONNECTION_OBSERVATION_SOURCE_STEP, type RuntimeEndpointWarning } from '../src/shared/contracts'

const dom = composerDOM(), openHost = vi.fn()
beforeEach(() => {
  openHost.mockClear()
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts,
    { id: 'remote-id', kind: 'ssh', label: 'Build server', hostname: 'literal.invalid' }] },
    runtimeEndpointWarnings: [{ hostId: 'remote-id', step: 'Connecting to Runtime', code: 'REMOTE_CORE_UPGRADE_REQUIRED',
      message: 'Original technical receipt problem', recovery: 'Original recovery facts', availability: 'unverified' }],
    runtimeOwnershipWarnings: [], environmentWarning: undefined, loading: false, displacedAgentSessionIds: [],
    sessions: [], workbenchSaveWarning: null, nameSaveUnconfirmed: null, nameEditFailure: null,
    error: null, lastError: null, errorNoticeContext: null, noticeReadReceipts: {}, desktopNavigationNotice: null })
})
const mount = () => dom.render(<SettingsNavigation.Provider value={{ open: vi.fn(), openToolkit: vi.fn(), openHost }}><GlobalSystemNotices /></SettingsNavigation.Provider>)

function currentNotice(...identity: string[]) {
  const id = JSON.stringify(identity)
  const matches = currentNotificationRows(dom.container).filter(row => row.dataset.noticeId === id)
  expect(matches, `Current notice ${id}`).toHaveLength(1)
  return matches[0]!
}

async function originalDetails(row: HTMLElement) {
  await toggleNotificationDetails(row)
  return row.querySelector('.notification-item__original')!.textContent
}

it('explains the exact Host on the first surface and uses real settings navigation without changing healthy inputs', async () => {
  const drafts = useAppStore.getState().agentComposerDrafts, tabs = useAppStore.getState().tabs
  await mount()
  await toggleNotificationCenter(dom.container, 'open')
  const row = currentNotice('remote-id', 'Connecting to Runtime')
  expect(row.dataset.kind).toBe('indeterminate')
  expect(row.querySelector('.notification-item__title')!.textContent).toBe('Remote service needs an update')
  expect(row.closest('.notification-group')!.querySelector('.notification-group__heading')!.textContent).toContain('Build server')
  const details = await originalDetails(row)
  expect(details).toContain('REMOTE_CORE_UPGRADE_REQUIRED: Original technical receipt problem')
  expect(details).toContain('Original recovery facts')
  await act(async () => row.querySelector<HTMLButtonElement>('.notification-item__action')!.click())
  expect(openHost).toHaveBeenCalledExactlyOnceWith('remote-id')
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
  expect(useAppStore.getState().tabs).toBe(tabs)
})
it('keeps an unknown handshake distinct from a version update and retains its original reason', async () => {
  useAppStore.setState({ runtimeEndpointWarnings: [{ hostId: 'remote-id', step: 'Connecting to Runtime',
    code: 'CONTROL_PROTOCOL_ERROR', message: 'Arbitrary malformed result', recovery: 'Retry observation' }] })
  await mount()
  await toggleNotificationCenter(dom.container, 'open')
  const row = currentNotice('remote-id', 'Connecting to Runtime')
  expect(row.dataset.kind).toBe('indeterminate')
  expect(row.querySelector('.notification-item__title')!.textContent).toBe('Connection could not be verified')
  expect(row.closest('.notification-group')!.querySelector('.notification-group__heading')!.textContent).toContain('Build server')
  const details = await originalDetails(row)
  expect(details).toContain('CONTROL_PROTOCOL_ERROR: Arbitrary malformed result')
  expect(details).toContain('Retry observation')
  expect(details).not.toContain('older')
})

it('consumes typed Native and semantic connection observations in the real global inbox without classifying old running markers as alive', async () => {
  const native = { hostId: 'local', scope: 'observation' as const, step: 'Core to ctxmux connection', code: 'RUNTIME_UNAVAILABLE',
    message: 'Original Native connection is lost', recovery: 'Refresh original observation', availability: 'unverified' as const,
    observationOrigin: { kind: 'runtime-connection' as const, boundary: 'core-ctxmux' as const }, evidence: { source: 'run-process' as const, observedAt: _reshape_fixtureEpoch(0, 0, 123) } }
  const original = { ...composerSession(), status: { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now() } }
  useAppStore.setState({ runtimeEndpointWarnings: [native, { ...native, step: 'Core control connection', message: 'Original control connection is lost',
    observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'agentmux', observedAt: _reshape_fixtureEpoch(0, 0, 124) } }],
    sessions: [{ ...original, hostId: 'local', control: { ...original.control, hostId: 'local' },
      terminalCapability: { state: 'unknown', reason: 'handshake-timeout', run: original.control.run, observedAt: _reshape_fixtureEpoch(0, 0, 1), mode: 'degraded' } }] })
  await mount()
  await toggleNotificationCenter(dom.container, 'open')
  await expandNotificationGroups(dom.container)
  expect(currentNotificationRows(dom.container)).toHaveLength(3)
  const nativeDetails = await originalDetails(currentNotice('local', 'Core to ctxmux connection'))
  expect(nativeDetails).toContain('RUNTIME_UNAVAILABLE: Original Native connection is lost')
  expect(nativeDetails).toContain('by run-process')
  const controlDetails = await originalDetails(currentNotice('local', 'Core control connection'))
  expect(controlDetails).toContain('Core control connection')
  expect(controlDetails).toContain('RUNTIME_UNAVAILABLE: Original control connection is lost')
  expect(controlDetails).toContain('by agentmux')
  const connection = currentNotice('local', original.id, 'connection')
  expect(connection.dataset.kind).toBe('indeterminate')
  const details = await originalDetails(connection)
  expect(details).toContain('Current Agent availability is unconfirmed')
  expect(details).not.toContain('Agent is still usable')
})

it('keeps compatibility and unknown connection issues in one collapsed entry with exact Host settings actions', async () => {
  const before = useAppStore.getState()
  await mount()
  expect(dom.container.querySelector('.remote-core-upgrade-notices')).toBeNull()
  expect(notificationTrigger(dom.container).getAttribute('aria-expanded')).toBe('false')
  expect(currentNotificationRows(dom.container)).toHaveLength(0)
  await toggleNotificationCenter(dom.container, 'open')
  expect(currentNotificationRows(dom.container)).toHaveLength(1)
  expect(currentNotificationRows(dom.container)[0]!.querySelector<HTMLDetailsElement>('.notification-item__details')!.open).toBe(false)
  await dom.click('.notification-item__action')
  expect(openHost).toHaveBeenCalledExactlyOnceWith('remote-id')
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: [{ hostId: 'remote-id', step: 'Connecting', code: 'CONTROL_PROTOCOL_ERROR',
    message: 'Arbitrary malformed result', recovery: 'Retry observation' }] }))
  await toggleNotificationDetails(currentNotificationRows(dom.container)[0]!)
  expect(dom.container.textContent).not.toContain('needs an update')
  expect(dom.container.textContent).toContain('Arbitrary malformed result')
})

it('retains exact Host receipts through remount, unknown projection and changed diagnostic prose', async () => {
  const first = useAppStore.getState().runtimeEndpointWarnings![0]!
  await mount(); await toggleNotificationCenter(dom.container, 'open'); await markShownNotificationsRead(dom.container); await toggleNotificationCenter(dom.container, 'closed')
  const receipts = useAppStore.getState().noticeReadReceipts
  await dom.render(null); await mount()
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: undefined }))
  expect(useAppStore.getState().noticeReadReceipts).toEqual(receipts)
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: [{ ...first, message: 'Later original diagnostic', recovery: 'Later recovery observation' }] }))
  expect(notificationTrigger(dom.container).getAttribute('aria-label')).toBe('System notifications: 0 unread, 1 current, 0 recent events')
  expect(useAppStore.getState().noticeReadReceipts).toEqual(receipts)
  await toggleNotificationCenter(dom.container, 'open')
  await toggleNotificationDetails(currentNotificationRows(dom.container)[0]!)
  expect(dom.container.textContent).toContain('Later original diagnostic')
  await dom.click('.notification-item__action')
  expect(openHost).toHaveBeenCalledExactlyOnceWith('remote-id')
})

function connectionRestored(hostId: string) {
  useAppStore.getState().applyEvent({ type: 'core', hostId, endpointWarning: null,
    event: { type: 'connection-observation', state: 'restored',
      observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' },
      evidence: { source: 'agentmux', observedAt: Date.now() } } })
}

const directoryStep = 'Reading Session directory'
function directory(hostId: string, issue: Partial<RuntimeEndpointWarning> | null) {
  const warning: RuntimeEndpointWarning | null = issue && { hostId, step: directoryStep, scope: 'observation',
    availability: 'unverified', code: 'HOSTED_SESSION_OBSERVATION_UNCONFIRMED', message: 'Directory unavailable',
    recovery: 'Refresh the directory', ...issue }
  useAppStore.getState().applyEvent({ type: 'core', hostId, endpointObservation: { step: directoryStep, warning },
    event: { type: 'session-observation-state', observation: { state: issue ? 'unavailable' : 'ready', hasSnapshot: true },
      evidence: { source: 'agentmux', observedAt: Date.now() } } })
}

async function readShown() {
  await toggleNotificationCenter(dom.container, 'open')
  await markShownNotificationsRead(dom.container)
  await toggleNotificationCenter(dom.container, 'closed')
}

const endpointReads = () => useAppStore.getState().noticeReadReceipts['global:runtime-endpoints']
const unreadCount = () => notificationTrigger(dom.container).getAttribute('aria-label')

it('keeps the remote endpoint read through an unknown cut, local success, remount and workbench hydration', async () => {
  const first = useAppStore.getState().runtimeEndpointWarnings![0]!
  const storage = useAppStore.persist.getOptions().storage
  let durable = ''
  useAppStore.persist.setOptions({ storage: createJSONStorage(() => ({
    getItem: () => durable || null, setItem: (_key, value) => { durable = value }, removeItem: () => { durable = '' }
  })) })
  try {
    await mount()
    await readShown()
    const receipts = endpointReads()
    expect(receipts?.[JSON.stringify([first.hostId, first.step])]).toBeTruthy()
    await act(async () => useAppStore.setState({ runtimeEndpointWarnings: undefined }))
    await act(async () => directory('local', null))
    expect(endpointReads()).toBe(receipts)
    const saved = durable
    expect(JSON.parse(saved).state.noticeReadReceipts['global:runtime-endpoints']).toEqual(receipts)
    await dom.render(null)
    useAppStore.setState({ noticeReadReceipts: {}, runtimeEndpointWarnings: undefined })
    durable = saved
    await useAppStore.persist.rehydrate()
    await mount()
    await act(async () => directory('local', null))
    await act(async () => useAppStore.setState({ runtimeEndpointWarnings: [{ ...first, message: 'Still unresolved' }] }))
    expect(endpointReads()).toEqual(receipts)
    expect(unreadCount()).toContain('0 unread')
    expect(openHost).not.toHaveBeenCalled()
    await toggleNotificationCenter(dom.container, 'open')
    const row = currentNotice(first.hostId, first.step)
    await act(async () => row.querySelector<HTMLButtonElement>('.notification-item__action')!.click())
    expect(openHost).toHaveBeenCalledExactlyOnceWith(first.hostId)
    expect(useAppStore.getState().runtimeEndpointWarnings).toHaveLength(1)
  } finally { useAppStore.persist.setOptions({ storage }) }
})

it('settles a saved connection on the original Host even before its first visible warning', async () => {
  const first = useAppStore.getState().runtimeEndpointWarnings![0]!
  await mount()
  await readShown()
  const prior = endpointReads()
  expect(prior?.[JSON.stringify([first.hostId, first.step])]).toBeTruthy()
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: undefined }))
  await act(async () => connectionRestored('other-host'))
  expect(endpointReads()).toBe(prior)
  await act(async () => connectionRestored(first.hostId))
  expect(endpointReads()).toBeUndefined()
  expect(openHost).not.toHaveBeenCalled()
})

it('keeps the source gap and its read when a failed observation claims to resolve it', async () => {
  const hostId = 'local', step = 'Core to ctxmux connection'
  const source: RuntimeEndpointWarning = { hostId, step: CONNECTION_OBSERVATION_SOURCE_STEP, scope: 'observation',
    code: 'CONTROL_PROTOCOL_ERROR', message: 'Unconfirmed source', recovery: 'Read the original source' }
  useAppStore.setState({ runtimeEndpointWarnings: [source] })
  await mount()
  await readShown()
  const prior = endpointReads()
  expect(prior?.[JSON.stringify([hostId, source.step])]).toBeTruthy()
  const observe = (failed: boolean) => act(async () => useAppStore.getState().applyEvent({ type: 'core', hostId,
    event: { type: 'connection-observation', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
      ...(failed ? { diagnostic: { code: source.code, message: source.message } } : {}), evidence: { source: 'agentmux', observedAt: Date.now() } },
    endpointObservation: { step, warning: failed ? { ...source, step } : null, resolvedSteps: [CONNECTION_OBSERVATION_SOURCE_STEP] } }))
  await observe(true)
  expect(endpointReads()).toBe(prior)
  expect(useAppStore.getState().runtimeEndpointWarnings?.map(item => item.step)).toEqual([source.step, step])
  await toggleNotificationCenter(dom.container, 'open')
  await expandNotificationGroups(dom.container)
  expect(currentNotice(hostId, source.step).dataset.unread).toBe('false')
  expect(currentNotice(hostId, step).dataset.unread).toBe('true')
  await observe(false)
  expect(currentNotificationRows(dom.container)).toHaveLength(0)
  expect(endpointReads()).toBeUndefined()
})

it.each([true, false])('retires the exact endpoint read before same-batch recurrence with the inbox mounted=%s', async mounted => {
  const host = 'remote-id', key = JSON.stringify([host, directoryStep])
  directory(host, {})
  directory('local', {})
  await mount()
  await readShown()
  expect(unreadCount()).toContain('0 unread')
  const original = endpointReads()!
  expect(Object.keys(original)).toHaveLength(3)
  if (!mounted) await dom.render(null)
  await act(async () => {
    directory(host, null)
    expect(endpointReads()?.[key]).toBeUndefined()
    directory(host, {})
  })
  if (!mounted) await mount()
  expect(unreadCount()).toContain('1 unread')
  await toggleNotificationCenter(dom.container, 'open')
  await expandNotificationGroups(dom.container)
  expect(currentNotice(host, directoryStep).dataset.unread).toBe('true')
  expect(currentNotice('local', directoryStep).dataset.unread).toBe('false')
  expect(currentNotice(host, 'Connecting to Runtime').dataset.unread).toBe('false')
  expect(openHost).not.toHaveBeenCalled()
  await originalDetails(currentNotice(host, directoryStep))
  expect(unreadCount()).toContain('0 unread')
  expect(endpointReads()).toEqual(original)
  expect(openHost).not.toHaveBeenCalled()
})

it('preserves an ongoing endpoint read until a new Run or a changed typed cause is observed', async () => {
  useAppStore.setState({ runtimeEndpointWarnings: [] })
  const issue = (runId: string, observedAt: number) => ({ evidence: { run: { runId }, observedAt, source: 'agentmux' as const } })
  directory('local', issue('original', 1))
  await mount()
  await readShown()
  const original = endpointReads()
  await act(async () => directory('local', { ...issue('original', 2), message: 'Different diagnostic prose' }))
  expect(endpointReads()).toBe(original)
  expect(unreadCount()).toContain('0 unread')
  await act(async () => directory('local', issue('another', 3)))
  expect(unreadCount()).toContain('1 unread')
  await readShown()
  await act(async () => directory('local', { ...issue('another', 4), code: 'RUNTIME_UNAVAILABLE' }))
  expect(unreadCount()).toContain('1 unread')
})

it('acknowledges two exact Hosts together and admits only confirmed recurrence or a new typed cause', async () => {
  const first = useAppStore.getState().runtimeEndpointWarnings![0]!
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: [first, { ...first, hostId: 'other-remote' }] }))
  await mount()
  expect(currentNotificationRows(dom.container)).toHaveLength(0)
  expect(useAppStore.getState().runtimeEndpointWarnings).toHaveLength(2)
  await toggleNotificationCenter(dom.container, 'open'); await markShownNotificationsRead(dom.container); await toggleNotificationCenter(dom.container, 'closed')
  expect(Object.keys(useAppStore.getState().noticeReadReceipts['global:runtime-endpoints']!)).toEqual([
    JSON.stringify(['remote-id', first.step]), JSON.stringify(['other-remote', first.step])
  ])
  await act(async () => connectionRestored('other-remote'))
  expect(notificationTrigger(dom.container).getAttribute('aria-label')).toBe('System notifications: 0 unread, 1 current, 0 recent events')
  await act(async () => connectionRestored(first.hostId))
  expect(useAppStore.getState().noticeReadReceipts['global:runtime-endpoints']).toBeUndefined()
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: [first] }))
  expect(notificationTrigger(dom.container).getAttribute('aria-label')).toBe('System notifications: 1 unread, 1 current, 0 recent events')
  await toggleNotificationCenter(dom.container, 'open'); await markShownNotificationsRead(dom.container); await toggleNotificationCenter(dom.container, 'closed')
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: [{ ...first, step: 'Reading a new connection receipt' }, { ...first, hostId: 'unconfigured-host' }] }))
  expect(notificationTrigger(dom.container).getAttribute('aria-label')).toBe('System notifications: 2 unread, 2 current, 0 recent events')
  await toggleNotificationCenter(dom.container, 'open')
  const unconfiguredGroup = [...dom.container.querySelectorAll('.notification-group')].find(group => group.querySelector('.notification-group__heading')?.textContent?.includes('unconfigured-host'))
  expect(unconfiguredGroup).toBeDefined()
  const unconfigured = currentNotificationRows(unconfiguredGroup!)[0]!
  await act(async () => unconfigured.querySelector<HTMLButtonElement>('.notification-item__action')!.click())
  expect(openHost).toHaveBeenCalledExactlyOnceWith('unconfigured-host')
})

it('acknowledges distinct current Session lanes without resolving their original owners', async () => {
  const a = composerSession('prompt-a'), b = composerSession('delivery-b')
  const request = { ...a, status: { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now() }, creation: { createOperationId: 'create-a', initialPrompt: 'unconfirmed' as const } }
  const disconnected = { ...b, semanticStatus: { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now() }, status: { state: 'disconnected' as const, source: b.status.source, observedAt: _reshape_fixtureEpoch(0, 0, 1) } }
  await act(async () => useAppStore.setState({ sessions: [request, disconnected] }))
  await mount()
  expect(notificationTrigger(dom.container).getAttribute('aria-label')).toBe('System notifications: 4 unread, 4 current, 0 recent events')
  await toggleNotificationCenter(dom.container, 'open'); await markShownNotificationsRead(dom.container); await toggleNotificationCenter(dom.container, 'closed')
  expect(notificationTrigger(dom.container).getAttribute('aria-label')).toBe('System notifications: 0 unread, 4 current, 0 recent events')
  expect(useAppStore.getState().sessions).toEqual([request, disconnected])
  expect(currentNotificationRows(dom.container)).toHaveLength(0)
  await toggleNotificationCenter(dom.container, 'open')
  expect(dom.container.textContent).toContain('Build server')
})

it('keeps two observation steps on one Host distinct without declaring its Runtime unavailable or connected', async () => {
  const warnings = ['Reading Provider catalog', 'Reading retained History sources'].map(step => ({
    hostId: 'remote-id', step, code: 'CONTROL_UNAVAILABLE', message: `Original ${step} failure`,
    recovery: `Retry ${step} on the original Host`, scope: 'observation' as const, availability: 'connected' as const
  }))
  const notices = warnings.map(warning => runtimeEndpointNotice(warning, 'Build server', openHost))
  expect(new Set(notices.map(notice => notice.id)).size).toBe(2)
  for (const [index, notice] of notices.entries()) {
    expect(notice.summary!.step).toBe(warnings[index]!.step)
    expect(notice.summary!.mode).not.toMatch(/Runtime is connected|settings step|running state is unconfirmed/)
    expect(notice.summary!.restore).toBe(warnings[index]!.recovery)
  }
  const drafts = useAppStore.getState().agentComposerDrafts, tabs = useAppStore.getState().tabs
  await act(async () => useAppStore.setState({ runtimeEndpointWarnings: warnings }))
  await mount()
  await toggleNotificationCenter(dom.container, 'open')
  await expandNotificationGroups(dom.container)
  expect(dom.container.querySelectorAll('.notification-item[data-notice-id]')).toHaveLength(2)
  expect(dom.container.querySelector('.notification-group__heading')!.textContent).toContain('Build server')
  expect(dom.container.textContent).toContain('Reading Provider catalog')
  expect(dom.container.textContent).toContain('Reading retained History sources')
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
  expect(useAppStore.getState().tabs).toBe(tabs)
})

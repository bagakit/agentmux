import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxClientEvent } from '@agentmux/core'
import type { MobileWebReportParams, MobileWebReportReceipt } from '@agentmux/core/mobile-web'
import { parseMobileWebReportParams } from '@agentmux/core/mobile-web-codec'
import { MobileConnectionRoot } from '../src/connection/MobileConnectionRoot'
import type { MobileApp } from '../src/MobileApp'
import { MobileSpatialNavigation } from '../src/navigation/MobileSpatialNavigation'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { fixture, mount, mounted } from './conversation-fixture'

const relay = vi.hoisted(() => ({ connect: vi.fn() }))
vi.mock('@agentmux/core/relay-hosted', async original => ({ ...await original<object>(), connectRelayHostedClient: relay.connect }))
vi.mock('../src/connection/relay-identity', () => ({ deviceRelayIdentity: async () => ({ publicKey: new Uint8Array(32), secretKey: new Uint8Array(32) }) }))
// Exercise the production connection, directory and diagnostic provider together.
type MobileAppProps = Parameters<typeof MobileApp>[0]
let current: MobileAppProps['webObservation']
vi.mock('../src/MobileApp', () => ({ MobileApp: ({ webObservation, client, connection }: MobileAppProps) => {
  current = webObservation
  return <><textarea defaultValue="private draft" /><MobileSpatialNavigation home="focus" client={client}
    connected={connection.state === 'connected'} sessions={[]} openSession={() => {}} /></>
} }))

const offer = { v: 2 as const, serverId: 'original-host', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', relay: { endpoint: 'relay.example.test', useTls: true } }
const dom = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM
const original = location.href
beforeEach(async () => {
  vi.stubEnv('MODE', 'standalone')
  dom.setURL('https://mobile.example.test/')
  localStorage.clear()
  await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
})
afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  dom.setURL(original)
  vi.unstubAllEnvs()
  relay.connect.mockReset()
})

async function open(catalogFailure?: unknown, failFirstReport = false) {
  const f = fixture()
  const reports: MobileWebReportParams[] = []
  const rpc = vi.fn(async (method: string, input: any): Promise<any> => {
    if (method === 'space.ls') {
      if (catalogFailure) throw catalogFailure
      return { catalog: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [], agentPresentation: [] } }
    }
    if (method !== 'app.mobile.report') throw Error('Unexpected RPC ' + method)
    reports.push(parseMobileWebReportParams(input))
    if (failFirstReport && reports.length === 1) throw Error('private archive failure')
    return { hostId: 'local', producer: { documentId: input.documentId, devicePrincipalId: 'original-device' },
      accepted: true, logId: null, recordRef: null, persistence: 'unconfirmed' } satisfies MobileWebReportReceipt
  })
  f.client.forwardRpc = rpc
  Object.assign(f.client, { dispose: vi.fn(async () => {}), connect: vi.fn(async () => {}) })
  relay.connect.mockResolvedValue(f.client)
  const view = await mount(<MobileConnectionRoot platform={createBrowserPlatform()} native={false} offer={offer} />)
  expect(relay.connect.mock.calls[0]?.[0].offer).toEqual(offer)
  const emit = async (state: 'lost' | 'restored', boundary: 'consumer-core' | 'core-ctxmux', code?: string) => {
    const event: AgentMuxClientEvent = { type: 'connection-state', state, observationOrigin: { kind: 'runtime-connection', boundary },
      ...(code ? { diagnostic: { code, message: 'private connection text CONTROL_PERMISSION_DENIED' } } : {}), evidence: { source: 'agentmux', observedAt: 123 } }
    await act(async () => { f.emit(event) })
  }
  return { ...f, emit, reports, rpc, element: view.element }
}

it('reports standalone connection changes, preserving the document and original boundary without managing Mac releases', async () => {
  const timers = vi.spyOn(globalThis, 'setInterval')
  const f = await open(), editor = f.element.querySelector('textarea')!
  await f.emit('lost', 'core-ctxmux', 'CTXMUX_DISCONNECTED')
  expect(f.reports).toHaveLength(1)
  expect(current?.connected).toBe(true)
  await f.emit('lost', 'consumer-core', 'CONTROL_TIMEOUT')
  expect(current?.connected).toBe(false)
  expect(f.reports).toHaveLength(1)
  await f.emit('restored', 'consumer-core')
  await f.emit('restored', 'core-ctxmux', 'private-code')
  expect(f.reports.map(({ observation }) => observation)).toEqual([
    { kind: 'connection-state', source: 'connection-state', code: 'CTXMUX_DISCONNECTED', state: 'lost', boundary: 'core-ctxmux' },
    { kind: 'connection-state', source: 'connection-state', code: 'CONTROL_TIMEOUT', state: 'lost', boundary: 'consumer-core' },
    { kind: 'connection-state', source: 'connection-state', code: null, state: 'restored', boundary: 'consumer-core' },
    { kind: 'connection-state', source: 'connection-state', code: null, state: 'restored', boundary: 'core-ctxmux' }
  ])
  expect(current).toMatchObject({ assetsManaged: false, connected: true, page: { buildId: 'reviewed-page-build', namespaceDigest: null } })
  for (const report of f.reports) expect(report).toMatchObject({ ...current!.page, observedAt: 123 })
  expect(JSON.stringify(f.reports)).not.toContain('private')
  await act(async () => { await current!.refresh(); document.dispatchEvent(new Event('visibilitychange')) })
  expect(current?.inspection).toEqual({ pending: false, result: null, issue: null })
  expect(timers.mock.calls.map(([, interval]) => interval)).not.toContain(60_000)
  expect(f.rpc.mock.calls.map(([method]) => method).filter(method => method.startsWith('app.mobile.assets.'))).toEqual([])
  expect(f.element.querySelector('textarea')).toBe(editor)
  expect(editor.value).toBe('private draft')
  expect(f.submit).not.toHaveBeenCalled()
})

it('retries only the failed standalone directory report with its original occurrence and finite code', async () => {
  const failure = Object.assign(Error('private directory text'), { code: 'CONTROL_UNAVAILABLE' })
  const f = await open(failure, true)
  expect(f.reports.map(entry => entry.observation)).toEqual([{ kind: 'catalog-failed', source: 'space.ls', code: 'CONTROL_UNAVAILABLE' }])
  expect(current?.reporter.queuedCount).toBe(1)
  await act(async () => { current!.retryReports() })
  expect(f.rpc.mock.calls.map(([method]) => method)).toEqual(['space.ls', 'app.mobile.report', 'app.mobile.report'])
  expect(f.reports[1]).toEqual(f.reports[0])
  expect(current?.reporter).toMatchObject({ queuedCount: 0, receipt: { accepted: true, persistence: 'unconfirmed' } })
  expect(JSON.stringify(f.reports)).not.toContain('private')
  expect(f.client.dispose).not.toHaveBeenCalled()
})

it('does not infer a failure code from directory text or execute an accessor', async () => {
  const read = vi.fn(() => 'CONTROL_UNAVAILABLE')
  const f = await open(Object.defineProperty(Error('CONTROL_TIMEOUT'), 'code', { get: read }))
  expect(f.reports.map(entry => entry.observation)).toEqual([{ kind: 'catalog-failed', source: 'space.ls', code: null }])
  expect(read).not.toHaveBeenCalled()
})

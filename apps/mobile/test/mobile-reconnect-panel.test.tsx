import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConnectionOffer } from '@agentmux/relay/offer'
import { MobileConnectionRoot } from '../src/connection/MobileConnectionRoot'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, deferred, evidence, fixture, mount, mounted, openAppMenu } from './conversation-fixture'

const ports = vi.hoisted(() => ({ connect: vi.fn(), pair: { publicKey: new Uint8Array(32).fill(7), secretKey: new Uint8Array(32).fill(9) } }))
vi.mock('@agentmux/core/relay-hosted', async original => ({ ...await original<object>(), connectRelayHostedClient: ports.connect }))
vi.mock('../src/connection/relay-identity', () => ({ deviceRelayIdentity: async () => ports.pair, existingDeviceRelayIdentity: async () => ports.pair }))

beforeEach(() => {
  localStorage.clear()
  history.replaceState(null, '', '/')
  ports.connect.mockReset()
})
afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
})
async function wait(check: () => void) {
  await vi.waitFor(async () => { await act(async () => {}); check() }, { timeout: 20000 })
}

it('real connection details show one current explanation and recheck the same saved device after automatic reconnect pauses', async () => {
  const f = fixture(), originalOffer: ConnectionOffer = {
    v: 2, serverId: 'host-original', daemonPublicKeyB64: Buffer.alloc(32, 7).toString('base64'),
    relay: { endpoint: '127.0.0.1:1', useTls: false }
  }
  f.client.forwardRpc = vi.fn(async method => method === 'space.ls' ? { catalog: { spaces: [], zones: [], tabs: [], regions: [], locations: [], bindings: [], agentPresentation: [] } }
    : { agents: [], projects: [], unavailable: [] }) as NonNullable<typeof f.client.forwardRpc>
  f.client.dispose = vi.fn(async () => {})
  ports.connect.mockResolvedValue(f.client)
  const owner = getDeviceWorkface(), draft = ['session-original', 'Keep the original unsent draft'] as [string, string]
  await owner.replaceBackup({ ...emptyDeviceWorkface(), host: { origin: location.origin, hostId: originalOffer.serverId },
    conversation: { version: 1, drafts: [draft], attempts: [], responses: [] } })
  localStorage.setItem('agentmux.connection-offer.v2', JSON.stringify(originalOffer))
  const copying = deferred<void>(), writeText = vi.fn().mockReturnValueOnce(copying.promise).mockResolvedValue(undefined)
  await mount(<MobileConnectionRoot platform={createBrowserPlatform({ clipboard: { writeText } })} native={false} />)
  await wait(() => expect(document.querySelector('.mobile-app[data-connection="connected"]')).not.toBeNull())
  await openAppMenu(document.querySelector<HTMLElement>('.mobile-app')!)
  await click(document.querySelector('.mobile-drawer-connection')!)
  const connection = () => document.querySelector<HTMLElement>('.mobile-sheet')!
  const description = () => connection().querySelector<HTMLElement>('[role="status"]')?.textContent
  const retry = () => [...connection().querySelectorAll('button')].filter(action => action.textContent === '重新检查连接')
  const observationOrigin = { boundary: 'consumer-core', kind: 'runtime-connection' } as const
  const diagnostic = { code: 'CONTROL_TIMEOUT', message: 'Relay reply missing.\nRequest: requested-observation' }
  await act(async () => f.emit({ type: 'connection-state', state: 'lost', observationOrigin, evidence, diagnostic }))
  expect(description()).toBe('连接中断，正在自动重连。')
  expect(connection().textContent).not.toContain('连接会自动恢复')
  expect(retry()).toHaveLength(0)
  const copy = () => button(connection(), '复制连接诊断')
  expect(connection().querySelector('details')?.open).toBe(false)
  await click(copy())
  expect(writeText).toHaveBeenCalledExactlyOnceWith('CONTROL_TIMEOUT: Relay reply missing.\nRequest: requested-observation')
  expect(ports.connect).toHaveBeenCalledOnce()
  await act(async () => f.emit({ type: 'connection-state', state: 'restored', observationOrigin, evidence,
    diagnostic: { code: 'RESTORE_UNCONFIRMED', message: 'Original state still pending' } }))
  expect(description()).toBe('已连接 Mac')
  expect(connection().textContent).toContain('部分状态仍待确认')
  expect(connection().textContent).toContain('RESTORE_UNCONFIRMED')
  expect(connection().textContent).not.toContain('CONTROL_TIMEOUT')
  await act(async () => copying.reject(new Error('late clipboard error')))
  expect(copy().textContent).toBe('复制诊断')
  expect(retry()).toHaveLength(0)
  await act(async () => f.emit({ type: 'connection-state', state: 'restored', observationOrigin, evidence }))
  expect(connection().textContent).not.toContain('RESTORE_UNCONFIRMED')
  expect(connection().querySelector('[aria-label="复制连接诊断"]')).toBeNull()
  await act(async () => f.emit({ type: 'connection-state', state: 'unrecoverable', observationOrigin, evidence,
    diagnostic: { code: 'CONTROL_PERMISSION_DENIED', message: 'Original device approval needs attention.' } }))
  expect(description()).toBe('连接需要处理，自动重连已暂停。')
  expect(connection().textContent).not.toMatch(/正在自动重连|连接会自动恢复/u)
  expect(retry()).toHaveLength(1)
  await click(copy())
  expect(writeText).toHaveBeenLastCalledWith('CONTROL_PERMISSION_DENIED: Original device approval needs attention.')
  expect(copy().textContent).toBe('已复制')
  const retained = owner.snapshot().record
  expect(retained.conversation.drafts).toContainEqual(draft)
  expect(ports.connect).toHaveBeenCalledOnce()
  await click(button(connection(), '重新检查连接'))
  await wait(() => expect(ports.connect).toHaveBeenCalledTimes(2))
  expect(ports.connect.mock.calls[1]?.[0]).toMatchObject({ offer: originalOffer, keyPair: ports.pair, expectedRuntimeId: 'original-runtime' })
  await wait(() => expect(description()).toBe('已连接 Mac'))
  expect(owner.recordIdentity()).toBe(retained.recordId)
  expect(owner.snapshot().record.conversation.drafts).toContainEqual(draft)
  expect(f.submit).not.toHaveBeenCalled()
})

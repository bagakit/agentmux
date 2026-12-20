import { fixtureEpoch as _reshape_fixtureEpoch } from "../../../test/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentMuxRpcResult } from '@agentmux/core'
import { parseAgentMuxRpcDeviceResult } from '../../../packages/core/src/public-rpc-device'
import { DeviceManagementSettings } from '../src/renderer/src/components/settings/DeviceManagementSettings'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM(), fingerprint = `sha256:${'a1'.repeat(32)}`
const otherFingerprint = `sha256:${'b2'.repeat(32)}`
const list = (): AgentMuxRpcResult<'device.ls'> => ({ hostId: 'original-host', mobileAccess: { state: 'connected', message: 'Ready' }, devices: [
  { deviceId: 'connected-id', name: 'My phone', createdAt: _reshape_fixtureEpoch(0, 0, 1_000), online: true, keyFingerprint: fingerprint,
    connection: { connectedAt: _reshape_fixtureEpoch(0, 0, 2_000), observedAt: _reshape_fixtureEpoch(0, 0, 3_000), address: '2001:db8:85a3::8a2e:370:7334', userAgent: 'Mobile browser; client-reported platform' },
    operations: [{ id: 'original-operation', method: 'submitAgentPrompt', target: 'Original Session', at: _reshape_fixtureEpoch(0, 0, 2_500), result: 'confirmed' }] },
  { deviceId: 'disconnected-id', name: 'My phone', createdAt: _reshape_fixtureEpoch(0, 0, 1_000), online: false,
    connection: { connectedAt: _reshape_fixtureEpoch(0, 0, 2_000), disconnectedAt: _reshape_fixtureEpoch(0, 0, 4_000), address: '192.0.2.24' } },
  { deviceId: 'unknown-id', name: 'Earlier device', createdAt: _reshape_fixtureEpoch(0, 0, 1_000) },
  { deviceId: 'revoked-id', name: 'Revoked device', createdAt: _reshape_fixtureEpoch(0, 0, 1_000), revokedAt: _reshape_fixtureEpoch(0, 0, 5_000), online: false }
] })
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} }) })
async function mount() {
  const value = list(), read = vi.spyOn(api.deviceManagement, 'ls').mockImplementation(async () => parseAgentMuxRpcDeviceResult('device.ls', structuredClone(value), {}))
  const clipboard = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const revoke = vi.spyOn(api.deviceManagement, 'revoke').mockResolvedValue({ hostId: value.hostId, device: { ...value.devices[0]!, revokedAt: _reshape_fixtureEpoch(0, 0, 6_000) } })
  await dom.render(<DeviceManagementSettings active />)
  return { value, read, clipboard, revoke }
}
const record = (id = 'connected-id') => dom.container.querySelector<HTMLDetailsElement>(`[data-device-record="${id}"]`)!
const records = () => dom.container.querySelector<HTMLDetailsElement>('[data-device-records]')!
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const confirmButton = () => dialog().querySelector<HTMLButtonElement>('[data-confirm-label="Revoke access"]')!
async function review(id = 'connected-id') {
  records().open = true
  record(id).open = true
  await dom.click(`[data-device-record="${id}"] .danger-button`)
  expect(dialog()).not.toBeNull()
}
async function confirm() { await act(async () => confirmButton().click()) }
async function click(label: string) {
  const node = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!
  expect(node).toBeDefined(); await act(async () => node.click())
}
it('starts with folded device records and folded identities, separating true, false and unknown without business logs', async () => {
  const f = await mount()
  expect(records().open).toBe(false)
  expect(Array.from(dom.container.querySelectorAll<HTMLDetailsElement>('[data-device-record]')).map(n => n.open)).toEqual([false, false, false])
  expect(record().querySelector('summary')?.textContent).toContain('Connected')
  expect(record('disconnected-id').querySelector('summary')?.textContent).toContain('Disconnected')
  expect(record('unknown-id').querySelector('summary')?.textContent).toContain('Connection unconfirmed')
  expect(dom.container.textContent).not.toContain('Offline')
  expect(dom.container.textContent).not.toContain('Original Session')
  expect(dom.container.textContent).not.toContain('Send message')
  expect(dom.container.querySelector('[data-device-record="revoked-id"]')).toBeNull()
  expect(f.value.devices[0]!.operations).toHaveLength(1)
})
it('groups shared names and shows distinct keys and the most recent observed activity, even while folded', async () => {
  const f = await mount()
  const activity = (id: string) => record(id).querySelector('summary time')?.getAttribute('datetime')
  expect(activity('connected-id')).toBe(new Date(_reshape_fixtureEpoch(0, 3)).toISOString())
  expect(activity('disconnected-id')).toBe(new Date(_reshape_fixtureEpoch(0, 2)).toISOString())
  expect(activity('unknown-id')).toBeUndefined()
  expect(record('unknown-id').querySelector('summary')?.textContent).toContain('No activity recorded')
  expect(record('disconnected-id').querySelector('summary')?.textContent).toContain('Key unconfirmed · ID disconnected-id')
  const [connected, disconnected, unknown, revoked] = f.value.devices
  f.value.devices = [unknown!, connected!, { ...revoked!, name: 'My phone' },
    { ...disconnected!, name: 'my PHONE', lastSeenAt: _reshape_fixtureEpoch(0, 3), keyFingerprint: otherFingerprint }]
  await click('Refresh')
  expect(records().querySelector('summary')?.textContent).toContain('2 with shared names')
  expect(Array.from(records().querySelectorAll<HTMLElement>('[data-device-record]'), row => row.dataset.deviceRecord))
    .toEqual(['connected-id', 'disconnected-id', 'unknown-id'])
  expect(record().querySelector('summary code')?.textContent).toBe('a1a1a1a1…a1a1a1a1')
  expect(record('disconnected-id').querySelector('summary code')?.textContent).toBe('b2b2b2b2…b2b2b2b2')
  expect(activity('disconnected-id')).toBe(new Date(_reshape_fixtureEpoch(0, 3)).toISOString())
  expect(records().open).toBe(false)
  expect(f.revoke).not.toHaveBeenCalled()
})
it('shows complete key, IPv6, source time and reported browser with original identity and only last connection times', async () => {
  await mount(); records().open = true; record().open = true
  const text = record().textContent!
  expect(text).toContain(fingerprint); expect(text).toContain('2001:db8:85a3::8a2e:370:7334')
  expect(text).toContain('Mobile browser; client-reported platform'); expect(text).toContain('Browser (reported)')
  expect(text).toContain('connected-id'); expect(text).toContain(new Date(_reshape_fixtureEpoch(0, 0, 3_000)).toLocaleString())
  expect(record('disconnected-id').querySelectorAll('.device-management__connection-record time')).toHaveLength(2)
  expect(record('unknown-id').textContent).toContain('Not yet confirmed')
  expect(record('unknown-id').textContent).toContain('No connection times recorded yet')
})
it('copies the full verified fingerprint without creating or refreshing a connection', async () => {
  const f = await mount(); records().open = true; record().open = true
  await click('Copy key fingerprint for My phone')
  expect(f.clipboard).toHaveBeenCalledExactlyOnceWith(fingerprint)
  expect(f.read).toHaveBeenCalledTimes(1)
  expect(record().textContent).toContain('Key fingerprint copied')
})
it('keeps clipboard failure local to the original device with a full selectable value', async () => {
  const f = await mount(); f.clipboard.mockRejectedValue(new Error('Clipboard unavailable'))
  await click('Copy key fingerprint for My phone')
  expect(record().textContent).toContain('Select the full value above')
  expect(record().textContent).toContain(fingerprint)
  expect(dom.container.textContent).not.toContain('Device status is unavailable')
})
it('refresh preserves the same expanded device identity and retains its facts when the read is unavailable', async () => {
  const f = await mount(); records().open = true; record().open = true
  await click('Refresh'); expect(records().open).toBe(true); expect(record().open).toBe(true)
  f.read.mockRejectedValueOnce(new Error('Temporary observation gap'))
  await click('Refresh')
  expect(records().open).toBe(true); expect(record().open).toBe(true)
  expect(record().textContent).toContain(fingerprint)
  expect(dom.container.textContent).toContain('Previous records are kept')
})
it('shows the selected identity and scope before revoking and allows cancellation without a write', async () => {
  const f = await mount()
  await review()
  expect(dialog().textContent).toContain('My phone')
  expect(dialog().textContent).toContain('original-host')
  expect(dialog().textContent).toContain('connected-id')
  expect(dialog().textContent).toContain(fingerprint)
  expect(dialog().textContent).toContain('across all networks')
  expect(dialog().textContent).toContain('active connections will close')
  expect(dialog().textContent).toContain('Agent sessions are preserved')
  await act(async () => dialog().querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!.click())
  expect(dialog()).toBeNull()
  expect(record().open).toBe(true)
  expect(f.revoke).not.toHaveBeenCalled()
})
it('revokes only the confirmed original device even if another device now comes first', async () => {
  const f = await mount()
  await review()
  f.read.mockResolvedValueOnce({ ...f.value, devices: [...f.value.devices].reverse() }).mockRejectedValueOnce(new Error('Read after revoke failed'))
  await confirm()
  expect(f.revoke).toHaveBeenCalledExactlyOnceWith({ deviceId: 'connected-id',
    expected: { hostId: 'original-host', createdAt: _reshape_fixtureEpoch(0, 1), keyFingerprint: fingerprint } })
  expect(dom.container.textContent).toContain('Agent sessions are preserved')
  expect(records().open).toBe(true)
  expect(record()).toBeNull()
  expect(record('disconnected-id')).not.toBeNull()
  expect(records().textContent).toContain('2 authorized')
  expect(dom.container.textContent).toContain('Read after revoke failed')
})
it.each(['Host', 'key', 'creation', 'removed', 'revoked'])('rechecks the exact reviewed device and rejects changed facts before sending (%s)', async change => {
  const f = await mount()
  await review()
  const [original, ...others] = f.value.devices
  if (change === 'Host') f.value.hostId = 'different-host'
  if (change === 'key') f.value.devices = [{ ...original!, keyFingerprint: fingerprint.slice(0, 20) + 'b2' + fingerprint.slice(22) }, ...others]
  if (change === 'creation') f.value.devices = [{ ...original!, createdAt: _reshape_fixtureEpoch(0, 0, 1_001) }, ...others]
  if (change === 'removed') f.value.devices = others
  if (change === 'revoked') f.value.devices = [{ ...original!, revokedAt: _reshape_fixtureEpoch(0, 5) }, ...others]
  await confirm()
  expect(f.revoke).not.toHaveBeenCalled()
  expect(dialog().textContent).toContain('record changed')
  expect(confirmButton().disabled).toBe(true)
  expect(record()?.open).not.toBe(true)
  expect(record('disconnected-id')).not.toBeNull()
})
it('invalidates the review on refresh even if the original Host returns before confirmation', async () => {
  const f = await mount()
  await review()
  f.read.mockResolvedValueOnce({ ...f.value, hostId: 'different-host' })
  await click('Refresh')
  await click('Refresh')
  expect(confirmButton().disabled).toBe(true)
  await confirm()
  expect(f.revoke).not.toHaveBeenCalled()
})
it('retains the same legacy record on read failure and requires an explicit retry', async () => {
  const f = await mount()
  await review('disconnected-id')
  expect(dialog().textContent).toContain('Key fingerprint Not yet confirmed')
  f.read.mockRejectedValueOnce(new Error('No device response'))
  await confirm()
  expect(f.revoke).not.toHaveBeenCalled()
  expect(dialog().textContent).toContain('Could not verify')
  expect(record('disconnected-id').open).toBe(true)
  await click('Refresh')
  expect(f.revoke).not.toHaveBeenCalled()
  const device = { ...f.value.devices[1]!, revokedAt: _reshape_fixtureEpoch(0, 6) }
  f.revoke.mockResolvedValueOnce({ hostId: f.value.hostId, device })
  f.read.mockResolvedValueOnce(f.value).mockResolvedValueOnce({ ...f.value, devices: [f.value.devices[0]!, device] })
  await confirm()
  expect(f.revoke).toHaveBeenCalledExactlyOnceWith({ deviceId: 'disconnected-id',
    expected: { hostId: 'original-host', createdAt: _reshape_fixtureEpoch(0, 1), keyFingerprint: null } })
  expect(record('disconnected-id')).toBeNull()
  expect(record()).not.toBeNull()
})
it('allows a slow device observation to finish before the next poll', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'clearInterval', 'clearTimeout'] })
  try {
    const read = vi.spyOn(api.deviceManagement, 'ls').mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 6100))
      return list()
    })
    await dom.render(<DeviceManagementSettings active />)
    await act(async () => { await vi.advanceTimersByTimeAsync(22000) })
    expect(dom.container.textContent).toContain('Last checked')
    expect(read).toHaveBeenCalledTimes(3)
    await dom.render(<DeviceManagementSettings active={false} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(22000) })
    expect(read).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})
it('keeps an unconfirmed revocation by original device across a failed refresh and another pairing attempt', async () => {
  const f = await mount()
  f.revoke.mockRejectedValueOnce(new Error('Revocation response lost'))
  f.read.mockResolvedValueOnce(f.value).mockRejectedValueOnce(new Error('Observation failed'))
  vi.spyOn(api.deviceManagement, 'link').mockRejectedValueOnce(new Error('Link unavailable'))
  await review('disconnected-id')
  await confirm()
  await click('Copy connection link')
  const feedback = dom.container.querySelector('.device-management__devices .device-management__feedback')
  expect(feedback?.textContent).toContain('disconnected-id')
  expect(feedback?.textContent).toContain('Revocation response lost')
  expect(dom.container.textContent).toContain('Observation failed')
})
it('does not offer empty records when the first read failed', async () => {
  vi.spyOn(api.deviceManagement, 'ls').mockRejectedValueOnce(new Error('Offline')).mockResolvedValue({ ...list(), devices: [] })
  await dom.render(<DeviceManagementSettings active />)
  expect(records()).toBeNull()
  await click('Refresh')
  expect(records().textContent).toContain('No devices paired')
})

it('coalesces repeated pane activations during a slow read and checks again on return', async () => {
  let complete!: (value: ReturnType<typeof list>) => void
  const read = vi.spyOn(api.deviceManagement, 'ls')
    .mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    .mockResolvedValue({ ...list(), devices: [] })
  await dom.render(<DeviceManagementSettings active />)
  for (let index = 0; index < 3; index++) {
    await dom.render(<DeviceManagementSettings active={false} />)
    await dom.render(<DeviceManagementSettings active />)
  }
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => complete(list()))
  expect(read).toHaveBeenCalledTimes(2)
  expect(records().textContent).toContain('No devices paired')
})

it('never sends a revocation when the device pane has closed during verification', async () => {
  const f = await mount()
  let complete!: (value: ReturnType<typeof list>) => void
  f.read.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  await review()
  await confirm()
  await dom.render(<DeviceManagementSettings active={false} />)
  await act(async () => complete(list()))
  await dom.render(<DeviceManagementSettings active />)
  expect(dialog()).toBeNull()
  expect(record()).not.toBeNull()
  expect(f.revoke).not.toHaveBeenCalled()
})

it('never removes a newly observed identity when a receipt arrives for the old key', async () => {
  const f = await mount()
  let receipt!: (value: AgentMuxRpcResult<'device.revoke'>) => void
  f.revoke.mockImplementationOnce(() => new Promise(resolve => { receipt = resolve }))
  await review()
  await confirm()
  const original = f.value.devices[0]!
  f.value.devices = [{ ...original, keyFingerprint: otherFingerprint }]
  await click('Refresh')
  f.read.mockRejectedValueOnce(new Error('Latest inventory unavailable'))
  await act(async () => receipt({ hostId: f.value.hostId, device: { ...original, revokedAt: _reshape_fixtureEpoch(0, 6) } }))
  expect(record().textContent).toContain(otherFingerprint)
  expect(records().textContent).toContain('1 authorized')
})

it('does not restore a revoked device from an earlier in-flight observation', async () => {
  const f = await mount()
  let receipt!: (value: AgentMuxRpcResult<'device.revoke'>) => void
  f.revoke.mockImplementationOnce(() => new Promise(resolve => { receipt = resolve }))
  await review()
  await confirm()
  let complete!: (value: ReturnType<typeof list>) => void
  f.read.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    .mockRejectedValueOnce(new Error('Latest inventory unavailable'))
  await click('Refresh')
  await act(async () => receipt({ hostId: f.value.hostId, device: { ...f.value.devices[0]!, revokedAt: _reshape_fixtureEpoch(0, 6) } }))
  expect(record()).toBeNull()
  expect(f.read).toHaveBeenCalledTimes(3)
  await act(async () => complete(list()))
  expect(f.read).toHaveBeenCalledTimes(4)
  expect(record()).toBeNull()
  expect(record('disconnected-id')).not.toBeNull()
  expect(dom.container.textContent).toContain('Latest inventory unavailable')
})

it.each(['Host', 'key'])('does not remove a device on a reply from another %s', async change => {
  const f = await mount()
  f.revoke.mockResolvedValueOnce({ hostId: change === 'Host' ? 'other-host' : f.value.hostId,
    device: { ...f.value.devices[0]!, keyFingerprint: change === 'key' ? otherFingerprint : fingerprint, revokedAt: _reshape_fixtureEpoch(0, 6) } })
  f.read.mockResolvedValueOnce(f.value).mockRejectedValueOnce(new Error('Inventory unavailable'))
  await review()
  await confirm()
  expect(record()).not.toBeNull()
  expect(dom.container.textContent).toContain('Revocation is unconfirmed')
})

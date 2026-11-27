// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import type { LocalRuntimeRecoveryStatus } from '../src/shared/contracts'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const nodeNav = '.settings-sidebar [data-settings-target="network-node"]'
const card = '[data-local-node-recovery]'
const dot = '.settings-node-recovery-dot'
const identity = { runtimeId: 'fixture-original', ownerInstanceId: 'fixture-owner', alias: 'desk' }
const saved = { node: identity, policy: { alias: 'desk', shareResources: false, allowedPaths: [], deniedPaths: [], defaultPath: null }, operation: null, policyRevision: 'first' }
const backup = { state: 'needs-backup', code: 'IDENTITY_SOURCE_MISSING' } as const
beforeEach(() => {
  useAppStore.setState({ config: structuredClone(composerConfig), nodePublicationDrafts: {}, meshGatewayRuntimeId: null })
  vi.spyOn(api.nodePublishing, 'owner').mockResolvedValue(saved as never)
})
async function nodeButton() {
  await vi.waitFor(() => expect(dom.container.querySelector(nodeNav)).not.toBeNull())
}
async function click(value: string) {
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>(card + ' button')].find(item => item.textContent === value)
  expect(button).toBeDefined()
  await act(async () => button!.click())
}
it.each([null, { state: 'deferred' }, { state: 'unchanged' }] as const)('keeps Settings quiet for initial %j and performs no repair', async state => {
  const read = vi.spyOn(api.ui, 'readLocalRuntimeRecovery').mockResolvedValue(state)
  const retry = vi.spyOn(api.ui, 'retryLocalRuntimeRecovery'), choose = vi.spyOn(api.ui, 'restoreLocalRuntimeIdentity')
  await dom.render(<SettingsPanel initialSection="overview" onClose={() => {}} />)
  await nodeButton()
  await vi.waitFor(() => expect(read).toHaveBeenCalled())
  await dom.click(nodeNav)
  expect(dom.container.querySelector(dot)).toBeNull()
  expect(dom.container.querySelector(card)).toBeNull()
  expect(choose).not.toHaveBeenCalled()
  expect(retry).not.toHaveBeenCalled()
})

it('takes the real Node marker to the picker, retains cancellation and verified-but-connecting, and refreshes the same Node on response', async () => {
  let status: LocalRuntimeRecoveryStatus = backup
  const read = vi.spyOn(api.ui, 'readLocalRuntimeRecovery').mockImplementation(async () => status)
  const choose = vi.spyOn(api.ui, 'restoreLocalRuntimeIdentity').mockResolvedValueOnce(backup)
    .mockResolvedValueOnce({ state: 'needs-backup', code: 'IDENTITY_BACKUP_UNVERIFIED' })
    .mockImplementation(async () => { status = { state: 'connecting' }; return status })
  const retry = vi.spyOn(api.ui, 'retryLocalRuntimeRecovery')
  const owner = vi.spyOn(api.nodePublishing, 'call').mockImplementation(async () => {
    if (status?.state !== 'restored') throw Error('Local service unavailable')
    return { node: identity, policyRevision: 'first', resourcesShared: false, roots: [], landing: null } as never
  })
  await dom.render(<SettingsPanel initialSection="overview" onClose={() => {}} />)
  await vi.waitFor(() => expect(dom.container.querySelector(nodeNav + ' ' + dot)).not.toBeNull())
  expect(dom.container.querySelector('.settings-section-picker ' + dot)).not.toBeNull()
  const group = '[data-settings-group-toggle="cluster"]'
  await dom.click(group)
  expect(dom.container.querySelector(group + ' ' + dot)?.getAttribute('aria-label')).toContain('Node')
  expect(dom.container.querySelector(nodeNav + ' ' + dot)).toBeNull()
  await dom.click(group)
  await act(async () => dom.container.querySelector('.settings-section-picker')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })))
  await vi.waitFor(() => expect(document.querySelector('.settings-section-menu [data-settings-target="network-node"] ' + dot)).not.toBeNull())
  await act(async () => document.querySelector<HTMLElement>('.settings-section-menu [data-settings-target="network-node"]')!.click())
  await vi.waitFor(() => expect(dom.container.querySelector(card)).not.toBeNull(), { timeout: 8000 })
  expect(dom.container.querySelector(card)?.textContent).toContain('Reconnect this Mac’s Node')
  expect(dom.container.querySelector('.cluster-node-toolbar .cluster-local-diagnostics button')?.textContent).toBe('Copy local diagnostics')
  expect(dom.container.querySelector(card + ' .cluster-local-diagnostics')).toBeNull()
  expect(read).toHaveBeenCalled()
  expect(retry).not.toHaveBeenCalled()
  await click('Import original backup…')
  expect(choose).toHaveBeenCalledOnce()
  expect(dom.container.querySelector(card)?.getAttribute('data-local-node-recovery')).toBe('needs-backup')
  await click('Import original backup…')
  expect(dom.container.querySelector(card)?.textContent).toContain('Choose another backup.')
  await click('Import original backup…')
  expect(dom.container.querySelector(card)?.getAttribute('data-local-node-recovery')).toBe('connecting')
  expect(dom.container.querySelector(nodeNav + ' ' + dot)).not.toBeNull()
  expect(dom.container.querySelector('input[name=alias]')).toBeNull()
  const before = owner.mock.calls.length
  status = { state: 'restored' }
  await vi.waitFor(() => expect(dom.container.querySelector('input[name=alias]')).toHaveProperty('value', 'desk'), { timeout: 4000 })
  expect(owner.mock.calls.length).toBeGreaterThan(before)
  expect(dom.container.querySelector(dot)).toBeNull()
  expect(dom.container.querySelector(card)).toBeNull()
  expect(dom.container.querySelector(nodeNav)?.getAttribute('aria-current')).toBe('page')
})

it('retains the blocked card on an unavailable check and keeps the independent Gateway available', async () => {
  const blocked = { state: 'blocked', code: 'IDENTITY_TARGET_UNCONFIRMED' } as const
  useAppStore.setState({ meshGatewayRuntimeId: 'existing-mesh' })
  vi.spyOn(api.ui, 'readLocalRuntimeRecovery').mockResolvedValue(blocked)
  const retry = vi.spyOn(api.ui, 'retryLocalRuntimeRecovery').mockRejectedValueOnce(Error('Reader failed')).mockResolvedValue({ state: 'restored' })
  const choose = vi.spyOn(api.ui, 'restoreLocalRuntimeIdentity')
  const mesh = vi.spyOn(api.mesh, 'call').mockRejectedValue(Error('Fixture network observation unavailable'))
  await dom.render(<SettingsPanel navigationRequest={{ section: 'network-node', field: 'mesh-separate-gateway:existing-mesh' }} onClose={() => {}} />)
  await vi.waitFor(() => expect(dom.container.querySelector(card)).not.toBeNull(), { timeout: 8000 })
  expect(dom.container.querySelectorAll(card)).toHaveLength(1)
  await vi.waitFor(() => expect(dom.container.querySelector('.mesh-network-heading')?.textContent).toContain('Separate Mesh identity'), { timeout: 8000 })
  expect(mesh.mock.calls.some(([method, , context]) => method === 'settings.mesh.inspect' && context?.separateRuntimeId === 'existing-mesh')).toBe(true)
  await click('Check again')
  expect(dom.container.querySelector(card + ' [role=alert]')?.textContent).toContain('Try again')
  await click('Check again')
  expect(retry).toHaveBeenCalledTimes(2)
  expect(choose).not.toHaveBeenCalled()
  expect(dom.container.querySelector(card)).toBeNull()
})

it('offers a single Reconnect action for an intact identity while its Host is stopped', async () => {
  vi.spyOn(api.ui, 'readLocalRuntimeRecovery').mockResolvedValue({ state: 'connecting' })
  const retry = vi.spyOn(api.ui, 'retryLocalRuntimeRecovery').mockResolvedValue({ state: 'restored' })
  const choose = vi.spyOn(api.ui, 'restoreLocalRuntimeIdentity')
  await dom.render(<SettingsPanel initialSection="network-node" onClose={() => {}} />)
  await vi.waitFor(() => expect(dom.container.querySelector(card)).not.toBeNull())
  await click('Reconnect')
  expect(retry).toHaveBeenCalledOnce()
  expect(choose).not.toHaveBeenCalled()
  expect(dom.container.querySelector(card)).toBeNull()
})

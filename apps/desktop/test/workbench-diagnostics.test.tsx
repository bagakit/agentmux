import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import type { WorkbenchRecoveryDiagnostic, WorkbenchRecoveryResult } from '../src/shared/workbench-recovery'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import type { MeshNetworkInspection, MeshNetworkSettings } from '@agentmux/core/mesh-network'

const { adopt } = vi.hoisted(() => ({ adopt: vi.fn(async () => {}) }))
vi.mock('../src/renderer/src/store', async importOriginal => ({
  ...await importOriginal<typeof import('../src/renderer/src/store')>(),
  retryOriginalWorkbenchStorage: adopt,
}))

const dom = composerDOM()
const owner = { runtimeId: 'original-mac', ownerInstanceId: 'original-instance' }
const candidate = { generationId: 'original-generation', manifestHash: 'a'.repeat(64), createdAt: 86_400_000,
  sourceId: 'desktop.workbench', memberId: 'desktop.user-state/document', kind: 'file', verification: 'manifest-only' } as const
const original: WorkbenchRecoveryDiagnostic = {
  document: { availability: 'missing', state: 'unconfirmed', issue: 'DESKTOP_RECOVERY_SOURCE_UNCONFIRMED', checkedAt: 86_400_000, canRestore: true },
  inventory: { state: 'available', owner, candidates: [candidate], complete: true },
}
const uncovered = {
  document: { ...original.document, canRebuild: true }, inventory: { state: 'available', owner, candidates: [], complete: true },
} as const satisfies WorkbenchRecoveryDiagnostic

const observed = (state: WorkbenchRecoveryResult['state'], item: NonNullable<WorkbenchRecoveryResult['item']>['state']): WorkbenchRecoveryResult => ({
  generationId: candidate.generationId, manifestHash: candidate.manifestHash, operationId: 'placeholder', state,
  item: { state: item, sourceId: candidate.sourceId, memberId: candidate.memberId },
  readback: state === 'complete' ? { state: 'confirmed', checkedAt: original.document.checkedAt } : { state: 'pending' }, issue: null,
})

async function button(label: string) {
  const find = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => !node.closest('[hidden]') && node.textContent?.trim() === label)
  await vi.waitFor(() => expect(find(), label).toBeDefined(), { timeout: 5000 })
  await act(async () => find()!.click())
}

beforeEach(() => {
  useAppStore.setState({ config: structuredClone(composerConfig), meshSettingsDrafts: {}, meshGatewayRuntimeId: null })
  adopt.mockClear()
  vi.spyOn(api.workbenchRecovery, 'inspect').mockImplementation(async () => adopt.mock.calls.length > 0 ? {
    ...original, document: { ...original.document, availability: 'present', state: 'admitted', canRestore: false, issue: null },
  } : original)
  vi.spyOn(api.workbenchRecovery, 'prepare').mockImplementation(async request => ({ ...observed('prepared', 'missing'), operationId: request.operationId }))
  vi.spyOn(api.workbenchRecovery, 'apply').mockImplementation(async request => ({ ...observed('complete', 'restored'), operationId: request.operationId }))
  vi.spyOn(api.workbenchRecovery, 'check').mockImplementation(async request => ({ ...observed('complete', 'restored'), operationId: request.operationId }))
  vi.spyOn(api.workbenchRecovery, 'rebuild').mockResolvedValue({ state: 'created', checkedAt: original.document.checkedAt })
})

it('previews only on demand, confirms the same operation and adopts the read-back document', async () => {
  const close = vi.fn()
  await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={close} />)
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Original workbench could not be restored'))
  expect(api.workbenchRecovery.prepare).not.toHaveBeenCalled()
  await button('Check recovery point')
  const request = vi.mocked(api.workbenchRecovery.prepare).mock.calls[0]![0]
  expect(request).toEqual({ owner, generationId: candidate.generationId, manifestHash: candidate.manifestHash, operationId: expect.any(String) })
  expect(api.workbenchRecovery.apply).not.toHaveBeenCalled()
  await button('Restore original workbench')
  expect(api.workbenchRecovery.apply).toHaveBeenCalledWith(request)
  expect(adopt).toHaveBeenCalledTimes(1)
  await button('Return to your work')
  expect(close).toHaveBeenCalledOnce()
})

it('shows a later missing document even after the original recovery was adopted', async () => {
  await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={vi.fn()} />)
  await button('Check recovery point')
  await button('Restore original workbench')
  expect(dom.container.textContent).toContain('Original workbench is ready')
  vi.mocked(api.workbenchRecovery.inspect).mockResolvedValueOnce({
    ...original, document: { ...original.document, state: 'admitted', canRestore: false },
  })
  await button('Check again')
  expect(dom.container.textContent).toContain('Original workbench could not be restored')
  expect(dom.container.textContent).not.toContain('Original workbench is ready')
})

it('keeps the original operation when the apply reply is lost', async () => {
  vi.mocked(api.workbenchRecovery.apply).mockRejectedValueOnce(new Error('Original reply lost'))
  await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={vi.fn()} />)
  await button('Check recovery point')
  await button('Restore original workbench')
  expect(dom.container.textContent).toContain('Original reply lost')
  expect(adopt).not.toHaveBeenCalled()
  await button('Check original result')
  expect(api.workbenchRecovery.check).toHaveBeenCalledWith(vi.mocked(api.workbenchRecovery.apply).mock.calls[0]![0])
  expect(api.workbenchRecovery.apply).toHaveBeenCalledOnce()
  expect(adopt).toHaveBeenCalledOnce()
})

it('keeps a retained current target separate from an actionable missing document', async () => {
  vi.mocked(api.workbenchRecovery.prepare).mockResolvedValueOnce(observed('prepared', 'retained-current'))
  await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={vi.fn()} />)
  await button('Check recovery point')
  expect(document.body.textContent).not.toContain('Restore the original workbench?')
  expect(api.workbenchRecovery.apply).not.toHaveBeenCalled()
})

it('reads a fresh owner before checking a point after the original owner restarts', async () => {
  vi.mocked(api.workbenchRecovery.check).mockResolvedValueOnce({ ...observed('prepared', 'missing'), issue: 'RUNTIME_OWNER_CHANGED' })
  const restarted = { ...owner, ownerInstanceId: 'restarted-instance' }
  await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={vi.fn()} />)
  await button('Check recovery point')
  await button('Cancel')
  await button('Check original result')
  expect(dom.container.textContent).toContain('The local backup service restarted.')
  expect(dom.container.textContent).not.toContain('Review restore')
  vi.mocked(api.workbenchRecovery.inspect).mockResolvedValueOnce({ ...original, inventory: { state: 'available', owner: restarted, candidates: [candidate], complete: true } })
  await button('Choose another point')
  await button('Check recovery point')
  expect(vi.mocked(api.workbenchRecovery.prepare).mock.calls.at(-1)?.[0].owner).toEqual(restarted)
  expect(api.workbenchRecovery.apply).not.toHaveBeenCalled()
})

it('leaves backup inventory work off the normal General page', async () => {
  await dom.render(<SettingsPanel initialSection="general" onClose={vi.fn()} />)
  expect(api.workbenchRecovery.inspect).not.toHaveBeenCalled()
  await button('Open Diagnostics & recovery')
  await vi.waitFor(() => expect(api.workbenchRecovery.inspect).toHaveBeenCalledOnce())
  expect(api.workbenchRecovery.prepare).not.toHaveBeenCalled()
})

it('requires confirmation and returns a newly available point to the original recovery path', async () => {
  vi.mocked(api.workbenchRecovery.inspect).mockResolvedValueOnce(uncovered)
  await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={vi.fn()} />)
  await button('Rebuild this Mac’s workbench')
  expect(document.body.textContent).toContain('Saved workbench preferences, Launcher input and Agent bookmarks start fresh.')
  expect(api.workbenchRecovery.rebuild).not.toHaveBeenCalled()
  await button('Cancel')
  expect(api.workbenchRecovery.rebuild).not.toHaveBeenCalled()
  await button('Rebuild this Mac’s workbench')
  vi.mocked(api.workbenchRecovery.rebuild).mockResolvedValueOnce({ state: 'unavailable', issue: 'DESKTOP_REBUILD_RECOVERY_POINT_AVAILABLE' })
  await button('Create new workbench')
  expect(api.workbenchRecovery.rebuild).toHaveBeenCalledExactlyOnceWith(owner)
  expect(dom.container.textContent).toContain('A recovery point became available')
  expect(dom.container.textContent).not.toContain('Rebuild this Mac’s workbench')
  expect(adopt).not.toHaveBeenCalled()
  await button('Check recovery point')
  expect(api.workbenchRecovery.prepare).toHaveBeenCalledOnce()
})

it('keeps creation unavailable when some recovery points could not be read', async () => {
  vi.mocked(api.workbenchRecovery.inspect).mockResolvedValueOnce({ ...uncovered, inventory: { ...uncovered.inventory, complete: false } })
  await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={vi.fn()} />)
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Some recovery points could not be checked.'))
  expect(dom.container.textContent).not.toContain('Rebuild this Mac’s workbench')
  expect(api.workbenchRecovery.rebuild).not.toHaveBeenCalled()
})

it.each(['restore', 'rebuild'] as const)('opens diagnostics from a fenced Mesh save and returns to the retained gateway edit after %s', async action => {
  if (action === 'rebuild') vi.mocked(api.workbenchRecovery.inspect).mockResolvedValueOnce(uncovered)
  const saved: MeshNetworkSettings = { owner, identity: null, revision: 'original-mesh-revision', operation: null,
    configuration: { role: 'participant', networkId: 'bagakit-farm', members: [], peers: [], publishers: [], advertisedIngress: [], endpointAccess: { allowedClientKeys: [] } } }
  const snapshot: MeshNetworkInspection = { owner, identity: null, source: 'managed', activeRevision: saved.revision, desiredRevision: saved.revision,
    apply: { state: 'active' }, gateway: { state: 'disabled' }, endpoint: { state: 'not-provided' },
    coverage: { configuredOrigins: 0, observedOrigins: 0, complete: true }, network: null, observedAt: original.document.checkedAt }
  const mesh = vi.spyOn(api.mesh, 'call').mockImplementation(async method => structuredClone(method === 'mesh.inspect' ? snapshot : saved) as never)
  await dom.render(<SettingsPanel navigationRequest={{ section: 'network-node', field: 'publishing' }} onClose={vi.fn()} />)
  const gateway = '.cluster-node-tabs [role="tab"][aria-controls$="-mesh-configuration"]'
  await vi.waitFor(() => expect(dom.container.querySelector(gateway)).not.toBeNull(), { timeout: 5000 })
  await dom.click(gateway)
  await button('Leave network')
  await button('Save Mesh settings')
  expect(mesh.mock.calls.some(([method]) => method === 'settings.mesh.configure')).toBe(false)
  await button('Open Diagnostics & recovery')
  expect(dom.container.querySelector('[data-settings-page="diagnostics-recovery"]')).not.toBeNull()
  await button(action === 'rebuild' ? 'Rebuild this Mac’s workbench' : 'Check recovery point')
  await button(action === 'rebuild' ? 'Create new workbench' : 'Restore original workbench')
  if (action === 'rebuild') expect(dom.container.textContent).toContain('New workbench is ready')
  await button('Return to your work')
  expect(dom.container.querySelector('[data-settings-page="network-node"]')).not.toBeNull()
  expect(dom.container.querySelector('[data-cluster-node-panel="mesh-configuration"]')).toHaveProperty('hidden', false)
  expect(useAppStore.getState().meshSettingsDrafts).toHaveProperty([owner.runtimeId, 'form', 'role'], 'disabled')
  expect(mesh.mock.calls.some(([method]) => method === 'settings.mesh.configure')).toBe(false)
})

it('retries an unconfirmed preflight on the original generation without repeating apply', async () => {
  const second = { ...candidate, generationId: 'second-generation', manifestHash: 'b'.repeat(64) }
  vi.mocked(api.workbenchRecovery.inspect).mockResolvedValueOnce({ ...original, inventory: { state: 'available', candidates: [second, candidate], complete: true, owner } })
  vi.mocked(api.workbenchRecovery.prepare).mockRejectedValueOnce(new Error('Preflight unavailable'))
    .mockImplementationOnce(async request => ({ ...observed('prepared', 'missing'), ...request }))
  vi.mocked(api.workbenchRecovery.apply).mockRejectedValueOnce(new Error('Apply not confirmed'))
  await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={vi.fn()} />)
  await button('Check recovery point')
  const request = vi.mocked(api.workbenchRecovery.prepare).mock.calls[0]![0]
  expect(request.generationId).toBe(second.generationId)
  expect(dom.container.querySelector('.workbench-recovery-operation')?.textContent).toContain(second.generationId)
  await button('Check again')
  await button('Retry original check')
  expect(vi.mocked(api.workbenchRecovery.prepare).mock.calls[1]?.[0]).toEqual(request)
  expect(document.querySelector('.confirmation-dialog__subject')?.textContent).toContain(second.generationId)
  expect(api.workbenchRecovery.apply).not.toHaveBeenCalled()
  await button('Restore original workbench')
  expect(api.workbenchRecovery.apply).toHaveBeenCalledExactlyOnceWith(request)
  expect(dom.container.textContent).not.toContain('Retry original check')
})

it('keeps failed inspection and last known diagnostics distinct when copied', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
  await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={vi.fn()} />)
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Check recovery point'))
  vi.mocked(api.workbenchRecovery.inspect).mockRejectedValueOnce(new Error('Inspection offline'))
  await button('Check again')
  await dom.click('.workbench-recovery-details summary')
  await button('Copy diagnostics')
  expect(dom.container.textContent).toContain('Inspection offline')
  expect(JSON.parse(copy.mock.calls[0]![0])).toMatchObject({ inspection: { state: 'unconfirmed', issue: 'Inspection offline', lastCheckedAt: original.document.checkedAt } })
  await button('Check again')
  expect(dom.container.textContent).not.toContain('Inspection offline')
})

it('does not label the original restore with the timestamp of a different manifest', async () => {
  await dom.render(<SettingsPanel initialSection="diagnostics-recovery" onClose={vi.fn()} />)
  await button('Check recovery point')
  const subject = () => document.querySelector('.confirmation-dialog__subject')?.textContent
  expect(subject()).toContain(' · ' + candidate.generationId)
  await button('Cancel')
  vi.mocked(api.workbenchRecovery.inspect).mockResolvedValueOnce({
    ...original, inventory: { state: 'available', owner, complete: true,
      candidates: [{ ...candidate, manifestHash: 'b'.repeat(64), createdAt: 172_800_000 }] }
  })
  await button('Check again')
  await button('Review restore')
  expect(subject()).toBe(candidate.generationId)
  expect(api.workbenchRecovery.apply).not.toHaveBeenCalled()
})

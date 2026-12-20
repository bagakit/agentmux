// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { composerDOM } from './helpers/composer-dom-fixture'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { unwrapIpcResultMethods } from '../src/shared/ipc-result'
import { AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION } from '../../../packages/core/src/runtime-owner-protocol'
import type { RecoveryRetentionPlan, RecoveryRetentionPolicy } from '@agentmux/core'

const dom = composerDOM()
const fence = { runtimeId: 'original-runtime', ownerInstanceId: 'original-instance' }
const basis: RecoveryRetentionPolicy = { ordinaryGenerations: 5, defaultOrdinaryGenerations: 2, configuration: 'existing' }
const oldPoint = { generationId: 'remove-original-point', createdAt: 365 * 86_400_000 }
const protectedPoint: RecoveryRetentionPlan['extraRetainedGenerations'][number] = {
  generationId: 'keep-protected-point', createdAt: oldPoint.createdAt + 1, reasons: ['restore-operation', 'source-coverage', 'member-coverage'],
  sources: [{ sourceId: 'core.sessions', latestComplete: true, memberCount: 0 }, { sourceId: 'provider.native', latestComplete: false, memberCount: 3 }]
}
const planHash = 'a'.repeat(64)
const field = () => dom.container.querySelector<HTMLElement>('[data-settings-field="recovery-point-retention"]')!
const input = () => field().querySelector<HTMLInputElement>('input')!
const dialog = () => document.querySelector<HTMLElement>('.confirmation-dialog')
const close = () => document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!
const confirm = () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Save and remove points"]')!
const action = (title: string) => [...field().querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === title)!
async function edit(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function click(element: HTMLElement) { expect(element).toBeTruthy(); await act(async () => element.click()) }

afterEach(() => vi.unstubAllEnvs())

async function host() {
  const fixture = await owningBridge()
  await Promise.all([...bridge.notesInitializations])
  let policy = basis
  const applyFault = vi.fn<() => void | Promise<void>>()
  const forward = vi.fn(async (method: string, params: unknown, _context: unknown, expected: unknown) => {
    if (method === 'runtime.owner.identity') return { owner: { ...fence, protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION, processId: 1, ctxmux: null, availability: 'connected' } }
    expect(expected).toEqual(fence)
    if (method === 'storage.retention.inspect') return { policy }
    const { ordinaryGenerations, planHash: approval } = params as { ordinaryGenerations: number; planHash?: string }
    const lower = ordinaryGenerations < 3
    if (method === 'storage.retention.preview') {
      const plan: RecoveryRetentionPlan = { ordinaryGenerations, planHash, policy, removeGenerations: lower ? [oldPoint] : [],
        extraRetainedGenerations: lower || ordinaryGenerations === policy.ordinaryGenerations ? [protectedPoint] : [],
        reclaimableBytes: lower ? 16 * 1024 * 1024 : 0, reclaimableObjectCount: Number(lower) }
      return { plan }
    }
    expect(method).toBe('storage.retention.apply')
    expect(approval).toBe(planHash)
    await applyFault()
    policy = { ...policy, ordinaryGenerations, configuration: 'confirmed' }
    return { receipt: { policy, removedGenerationIds: lower ? [oldPoint.generationId] : [], reclaimedObjectCount: Number(lower), reclaimedBytes: lower ? 16 * 1024 * 1024 : 0 } }
  })
  Object.assign(fixture.client, { forwardRpc: forward })
  const adapter = unwrapIpcResultMethods<typeof api.storageRetention, keyof typeof api.storageRetention>(bridge.api!.storageRetention, ['inspect', 'preview', 'apply'])
  vi.spyOn(api.storageRetention, 'inspect').mockImplementation(adapter.inspect)
  vi.spyOn(api.storageRetention, 'preview').mockImplementation(adapter.preview)
  vi.spyOn(api.storageRetention, 'apply').mockImplementation(adapter.apply)
  return { ...fixture, forward, applyFault, publish: (value: RecoveryRetentionPolicy) => { policy = value }, methods: () => forward.mock.calls.map(([method]) => method) }
}

it('opens the real settings result and confirms only the exact reviewed recovery points', async () => {
  const f = await host()
  try {
    await dom.render(<SettingsPanel onClose={() => {}} initialSection="appearance" />)
    expect(f.methods()).not.toContain('storage.retention.inspect')
    await edit(dom.container.querySelector('[aria-label="Search settings"]')!, 'Recovery point retention')
    await dom.click('[data-settings-search-result="diagnostics-recovery:recovery-point-retention"]')
    expect(field().textContent).toContain('Current limit 5 · Default 2')
    expect(input().value).toBe('5')
    await edit(input(), '1.5')
    expect(action('Review change').disabled).toBe(true)
    await edit(input(), '2')
    expect(field().closest('[data-settings-pane="diagnostics-recovery"]')).not.toBeNull()
    expect(field().closest('details')?.open).toBe(true)
    expect(field().querySelector('[data-settings-save-bar]')).toBeNull()
    await click(action('Review change'))
    expect(f.methods().filter(method => method.startsWith('storage.retention'))).toEqual(['storage.retention.inspect', 'storage.retention.preview'])
    expect(dialog()?.textContent).toContain('16 MB')
    expect(dialog()?.textContent).toContain(oldPoint.generationId)
    expect(dialog()?.textContent).toContain(protectedPoint.generationId)
    expect(dialog()?.textContent).toContain('listed under “Recovery points to remove”')
    expect(dialog()?.textContent).toContain('Used by a restore operation')
    expect(dialog()?.textContent).toContain(new Date(oldPoint.createdAt).toLocaleString())
    await click(close())
    expect(dialog()).toBeNull()
    expect(input().value).toBe('2')
    expect(f.methods()).not.toContain('storage.retention.apply')
    await click(action('Review change'))
    await click(confirm())
    expect(f.forward.mock.calls.find(([method]) => method === 'storage.retention.apply')?.slice(1)).toEqual([
      { ordinaryGenerations: 2, planHash }, { transport: 'unix' }, fence
    ])
    expect(field().textContent).toContain('Saved limit 2 · Default 2')
    expect(field().textContent).toContain('Removed 1 recovery point. Reclaimed 16 MB')
    expect(f.client.ensureAgentContinuity).not.toHaveBeenCalled()
    expect(f.client.submitAgentPrompt).not.toHaveBeenCalled()
  } finally { await f.dispose() }
})

it('shows the default limit without promising a backup when the workbench has no recovery points', async () => {
  const f = await host()
  try {
    f.publish({ ordinaryGenerations: 1, defaultOrdinaryGenerations: 1, configuration: 'default' })
    vi.spyOn(api.workbenchRecovery, 'inspect').mockResolvedValue({
      document: { availability: 'present', state: 'admitted', canRestore: false, issue: null, checkedAt: protectedPoint.createdAt + 1 },
      inventory: { state: 'available', owner: fence, candidates: [], complete: true }
    })
    await dom.render(<SettingsPanel onClose={() => {}} navigationRequest={{ section: 'diagnostics-recovery', field: 'recovery-point-retention' }} />)
    expect(dom.container.textContent).toContain('No retained recovery point covers this workbench.')
    expect(input().value).toBe('1')
    expect(field().textContent).toContain('Default limit 1')
    expect(field().textContent).toContain('Changing this limit doesn’t create a backup.')
    expect(field().textContent).toContain('amux storage backup create')
    await edit(input(), '3')
    expect(field().textContent).toContain('Default limit 1')
    await click(action('Save retention'))
    expect(field().textContent).toContain('Saved limit 3 · Default 1')
    expect(f.methods().filter(method => method.startsWith('storage.'))).toEqual(['storage.retention.inspect', 'storage.retention.preview', 'storage.retention.apply'])
  } finally { await f.dispose() }
})

it('saves an impact-free increase through the owner without a removal prompt', async () => {
  const f = await host()
  try {
    await dom.render(<SettingsPanel onClose={() => {}} navigationRequest={{ section: 'diagnostics-recovery', field: 'recovery-point-retention' }} />)
    await edit(input(), '8')
    await click(action('Save retention'))
    expect(dialog()).toBeNull()
    expect(f.methods().filter(method => method.startsWith('storage.retention'))).toEqual(['storage.retention.inspect', 'storage.retention.preview', 'storage.retention.apply'])
    expect(field().textContent).toContain('Saved limit 8 · Default 2')
  } finally { await f.dispose() }
})

it('reads the reasons for extra points in the unchanged window only on request', async () => {
  const f = await host()
  try {
    await dom.render(<SettingsPanel onClose={() => {}} navigationRequest={{ section: 'diagnostics-recovery', field: 'recovery-point-retention' }} />)
    expect(f.methods()).not.toContain('storage.retention.preview')
    expect(input().value).toBe('5')
    await click(action('Show extra points'))
    expect(f.forward.mock.calls.find(([method]) => method === 'storage.retention.preview')?.[1]).toEqual({ ordinaryGenerations: 5 })
    expect(field().textContent).toContain('Extra points this window would keep 1')
    expect(field().textContent).toContain('Used by a restore operation')
    expect(field().textContent).toContain('Agent sessions · Latest complete backup')
    expect(field().textContent).toContain('Native conversation history · Latest available backup of 3 files')
    expect(f.methods()).not.toContain('storage.retention.apply')
    expect(dialog()).toBeNull()
    await click(action('Hide extra points'))
    expect(field().textContent).not.toContain(protectedPoint.generationId)
  } finally { await f.dispose() }
})

it('lets the user leave a pending confirmation while the original application continues', async () => {
  const f = await host()
  try {
    let finish!: () => void
    f.applyFault.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    await dom.render(<SettingsPanel onClose={() => {}} navigationRequest={{ section: 'diagnostics-recovery', field: 'recovery-point-retention' }} />)
    await edit(input(), '2')
    await click(action('Review change'))
    await click(confirm())
    expect(close().textContent).toBe('Close')
    expect(confirm().disabled).toBe(true)
    await click(close())
    expect(dialog()).toBeNull()
    expect(action('Saving…').disabled).toBe(true)
    await act(async () => finish())
    expect(field().textContent).toContain('Saved limit 2 · Default 2')
    expect(f.methods().filter(method => method === 'storage.retention.apply')).toHaveLength(1)
  } finally { await f.dispose() }
})

it('requires a new review when the original plan is stale and keeps an unknown receipt visible after checking', async () => {
  const f = await host()
  try {
    f.applyFault.mockImplementationOnce(() => { throw Object.assign(new Error('Changed catalog'), { code: 'RECOVERY_RETENTION_PLAN_STALE' }) })
      .mockImplementationOnce(() => { f.publish({ ...basis, ordinaryGenerations: 2, configuration: 'confirmed' }); throw Object.assign(new Error('Lost cleanup receipt'), { code: 'RECOVERY_RETENTION_UNCONFIRMED' }) })
    await dom.render(<SettingsPanel onClose={() => {}} navigationRequest={{ section: 'diagnostics-recovery', field: 'recovery-point-retention' }} />)
    await edit(input(), '2')
    await click(action('Review change'))
    await click(confirm())
    expect(dialog()).toBeNull()
    expect(field().textContent).toContain('The recovery points changed')
    expect(input().value).toBe('2')
    await click(action('Review change'))
    await click(confirm())
    expect(field().textContent).toContain('Retention change unconfirmed. Lost cleanup receipt')
    expect(action('Review change').disabled).toBe(true)
    await click(action('Check original retention'))
    expect(field().textContent).toContain('The earlier removal result is still unconfirmed')
    expect(f.methods().filter(method => method.startsWith('storage.retention'))).toEqual([
      'storage.retention.inspect', 'storage.retention.preview', 'storage.retention.apply', 'storage.retention.preview', 'storage.retention.apply', 'storage.retention.inspect'
    ])
    expect(f.forward.mock.calls.at(-1)?.at(-1)).toEqual(fence)
    expect(field().textContent).not.toContain('Retention saved.')
    await click(action('Review remaining cleanup'))
    expect(dialog()?.textContent).toContain(oldPoint.generationId)
    await click(confirm())
    expect(field().textContent).toContain('Removed 1 recovery point.')
  } finally { await f.dispose() }
})

// @vitest-environment happy-dom
import { createHash } from 'node:crypto'
import { act } from 'react'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { MeshNetworkInspection, MeshNetworkParams, MeshNetworkSettings } from '@agentmux/core/mesh-network'
import { meshAccessReviewField, meshDomainSettingsField } from '../src/renderer/src/components/SettingsNavigation'
import { MeshNetworkSettings as Editor } from '../src/renderer/src/components/settings/MeshNetworkSettings'
import { api } from '../src/renderer/src/lib/api'
import { meshDraftForRuntime } from '../src/renderer/src/lib/mesh-settings-draft'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const owner = { runtimeId: 'original-work', ownerInstanceId: 'original-owner' }
const identity = { peerId: '0'.repeat(64), publicKey: 'receiver-peer-key', epoch: 1 }
const networkId = 'studio-mesh'
const authorityPublicKey = 'studio-authority'
const candidate = { networkId, authorityPublicKey, peerId: '1'.repeat(64), epoch: 1, revision: 4, runtimeId: 'first-original-runtime',
  displayName: 'Studio', clientPublicKey: 'first-device-key', keyFingerprint: 'a'.repeat(64) }
const sameName = { ...candidate, peerId: '2'.repeat(64), runtimeId: 'second-original-runtime', clientPublicKey: 'second-device-key', keyFingerprint: 'b'.repeat(64) }
const saved: MeshNetworkSettings = { owner, revision: 'r1', identity, operation: null,
  configuration: { role: 'participant', networkId, group: { authorityPublicKey }, members: [], peers: [], advertisedIngress: [], publishers: [],
    endpointAccess: { allowedClientKeys: ['already-approved-key'] } } }
type Configure = MeshNetworkParams['settings.mesh.configure']

function observation({ candidates = false, revision = 'r1', activeRevision = revision, observedAt = 1 }: {
  candidates?: boolean; revision?: string; activeRevision?: string; observedAt?: number
} = {}): MeshNetworkInspection {
  return { owner, identity, observedAt, source: 'managed', desiredRevision: revision, activeRevision,
    apply: { state: revision === activeRevision ? 'active' : 'starting' }, gateway: { state: 'disabled' } as never,
    endpoint: { state: 'available', offer: { serverId: 'receiver-work' } as never }, coverage: { configuredOrigins: 0, observedOrigins: 0, complete: true },
    network: { protocol: 1, state: 'active', networkId, identity, records: [], peers: [], routes: [], circuits: [],
      membership: { revision: 5, validUntil: 20, members: [identity.peerId, candidate.peerId, sameName.peerId] },
      ...(candidates ? { deviceAccessCandidates: [candidate, sameName] } : {}) } }
}

let dispose: (() => void) | undefined
beforeAll(async () => { dispose = await useAppStore.getState().initialize() })
afterAll(() => dispose?.())
beforeEach(() => { useAppStore.setState({ meshSettingsDrafts: {}, meshGatewayRuntimeId: null }) })

async function click(label: string, scope: ParentNode = dom.container) {
  const button = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent === label)
  expect(button?.disabled, label).toBe(false)
  await act(async () => button!.click())
}

async function editField(label: string, value: string) {
  const input = dom.container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!
  expect(input, label).toBeTruthy()
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function openDeviceSection() {
  const section = dom.container.querySelector<HTMLDetailsElement>('[data-settings-field="mesh-device-approval"]')!
  await act(async () => {
    section.open = true
    section.dispatchEvent(new Event('toggle'))
  })
}

function candidateRow(peerId: string): HTMLElement {
  const row = [...dom.container.querySelectorAll<HTMLElement>('.mesh-device-approval-list li')].find(item => item.textContent!.includes(peerId))
  expect(row, dom.container.textContent ?? '').toBeDefined()
  return row!
}

function draft(domain?: string) { return meshDraftForRuntime(useAppStore.getState().meshSettingsDrafts, owner.runtimeId, domain) }

it('loads candidates only on demand and approves one same-name device with a current, single-key save', async () => {
  let state = { ...saved, domain: networkId }
  let current = observation()
  const latest = { ...state, revision: 'r2', configuration: { ...saved.configuration,
    advertisedIngress: [{ endpoint: 'new.example:8444', useTls: true }] } }
  const call = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method === 'mesh.networks') return { owner, originalDomain: 'other-mesh', networks: [] } as never
    if (method === 'mesh.inspect') return ('deviceAccess' in params && params.deviceAccess ? observation({ candidates: true }) : current) as never
    if (method === 'settings.mesh.configure') {
      const command = params as Configure
      expect(draft(networkId)?.pending).toMatchObject({ phase: 'in-flight', operationId: command.operationId, submitted: command.configuration,
        deviceApproval: { peerId: sameName.peerId, runtimeId: sameName.runtimeId, keyFingerprint: sameName.keyFingerprint } })
      state = { ...latest, configuration: command.configuration, revision: 'r3' }
      current = observation({ revision: 'r3', activeRevision: 'r2', observedAt: 2 })
      return { settings: state, diskDurability: 'confirmed' } as never
    }
    return state as never
  })
  await dom.render(<Editor active operatorRequest={{ section: 'network-node', field: meshDomainSettingsField(networkId) }} />)
  const networkCalls = () => call.mock.calls.filter(entry => entry[0] === 'mesh.inspect')
  expect(networkCalls().length).toBeGreaterThan(0)
  expect(networkCalls().every(entry => !('deviceAccess' in entry[1]))).toBe(true)
  await openDeviceSection()
  expect(networkCalls().filter(entry => 'deviceAccess' in entry[1])).toEqual([
    ['mesh.inspect', { domain: networkId, deviceAccess: true }, expect.objectContaining({ expectedOwner: owner })]
  ])
  const row = candidateRow(candidate.peerId)
  expect(row.querySelector('.mesh-device-approval-key')?.textContent).toContain('aaaaaaaaaaaa…aaaaaaaa')
  const technical = row.querySelector('details')!
  expect(technical.open).toBe(false)
  await act(async () => { technical.open = true })
  expect(technical.textContent).toContain(candidate.keyFingerprint)
  expect(technical.textContent).toContain(candidate.clientPublicKey)
  expect(technical.textContent).toContain(candidate.runtimeId)
  await click('Review access for Studio', candidateRow(sameName.peerId))
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.textContent).toContain('Studio → This device')
  expect(dialog.textContent).toContain(owner.runtimeId)
  expect(dialog.textContent).toContain(sameName.keyFingerprint)
  expect(dialog.textContent).not.toContain(candidate.keyFingerprint)
  expect(call.mock.calls.some(entry => entry[0] === 'settings.mesh.configure')).toBe(false)
  state = latest
  await click('Allow access', dialog)
  expect(call.mock.calls.filter(entry => entry[0] === 'settings.mesh.inspect').at(-1))
    .toEqual(['settings.mesh.inspect', { domain: networkId, observationOnly: true }, expect.objectContaining({ expectedOwner: owner })])
  const key = sameName.clientPublicKey
  expect(call.mock.calls.filter(entry => entry[0] === 'settings.mesh.configure')).toEqual([
    ['settings.mesh.configure', { domain: networkId, expectedRevision: latest.revision, operationId: expect.any(String),
      configuration: { ...latest.configuration, endpointAccess: { allowedClientKeys: ['already-approved-key', key] } },
      deviceApproval: { authorityPublicKey, peerId: sameName.peerId, epoch: sameName.epoch, revision: sameName.revision,
        runtimeId: sameName.runtimeId, keyFingerprint: sameName.keyFingerprint } }, expect.objectContaining({ expectedOwner: owner })]
  ])
  expect(draft(networkId)?.pending).toBeUndefined()
  expect(candidateRow(candidate.peerId).textContent).toContain('Approval required')
  expect(candidateRow(sameName.peerId).textContent).toContain('Allowed · applying')
  current = observation({ revision: 'r3', observedAt: 3 })
  await dom.click('.mesh-network-heading button')
  expect(candidateRow(sameName.peerId).textContent).toContain('Allowed · active')
})

it('retains the authored draft and inspects the same operation after a lost save reply', async () => {
  let confirmed: MeshNetworkSettings | undefined
  let pending: Configure | undefined
  const call = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method === 'mesh.inspect') return observation({ candidates: 'deviceAccess' in params && params.deviceAccess === true }) as never
    if (method === 'settings.mesh.configure') {
      pending = params as Configure
      throw new Error('Original device approval reply was lost')
    }
    if (method === 'settings.mesh.inspect' && 'operationId' in params && params.operationId) return (confirmed ?? saved) as never
    return saved as never
  })
  await dom.render(<Editor active />)
  await editField('Mesh device public keys', 'keep-my-manual-draft')
  await openDeviceSection()
  await click('Review access for Studio', candidateRow(candidate.peerId))
  await click('Allow access', document.querySelector<HTMLElement>('[role="dialog"]')!)
  expect(draft()?.pending).toMatchObject({ operationId: pending!.operationId, phase: 'unknown', deviceApproval: { keyFingerprint: candidate.keyFingerprint } })
  expect(draft()?.form.clientKeys).toBe('keep-my-manual-draft')
  expect(pending?.configuration.endpointAccess.allowedClientKeys).toEqual(['already-approved-key', candidate.clientPublicKey])
  confirmed = { ...saved, revision: 'r2', configuration: pending!.configuration,
    operation: { operationId: pending!.operationId, expectedRevision: 'r1', revision: 'r2', status: 'confirmed', updatedAt: 2 } }
  await click('Inspect original save')
  expect(call.mock.calls.filter(entry => entry[0] === 'settings.mesh.configure')).toHaveLength(1)
  expect(call.mock.calls.filter(entry => entry[0] === 'settings.mesh.inspect' && 'operationId' in entry[1]).map(entry => entry[1]))
    .toEqual([{ operationId: pending!.operationId }, { operationId: pending!.operationId }])
  expect(draft()?.form.clientKeys).toBe('keep-my-manual-draft')
  expect(draft()?.pending).toBeUndefined()
  expect(dom.container.textContent).toContain('Original device approval saved')
})

it('offers a fresh verification after an unavailable read without making an approval request', async () => {
  let available = false
  const call = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method !== 'mesh.inspect') return saved as never
    const targeted = 'deviceAccess' in params && params.deviceAccess === true
    if (targeted && !available) throw new Error('The original observation is unavailable')
    return { ...observation({ candidates: targeted }), endpoint: { state: 'unavailable' } } as never
  })
  await dom.render(<Editor active />)
  await openDeviceSection()
  expect(dom.container.textContent).toContain('Couldn’t verify devices in this observation')
  expect(dom.container.querySelector('.mesh-device-approval-list')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Mesh device public keys"]')).toBeInstanceOf(HTMLTextAreaElement)
  available = true
  await click('Read devices again')
  expect(candidateRow(candidate.peerId).textContent).toContain('Approval required')
  expect(dom.container.textContent).toContain('This Core’s work endpoint is not confirmed.')
  await click('Review access for Studio', candidateRow(candidate.peerId))
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === 'Allow access')
  expect(confirm?.disabled).toBe(false)
  expect(call.mock.calls.some(entry => entry[0] === 'settings.mesh.configure')).toBe(false)
})

it('requires a fresh verified candidate after the Core refuses a stale approval', async () => {
  const call = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method === 'mesh.inspect') return observation({ candidates: 'deviceAccess' in params && params.deviceAccess === true }) as never
    if (method === 'settings.mesh.configure') throw Object.assign(new Error('The selected device changed its key.'), {
      controlFailure: { disposition: 'not_applied' }
    })
    return saved as never
  })
  await dom.render(<Editor active />)
  await openDeviceSection()
  await click('Review access for Studio', candidateRow(candidate.peerId))
  await click('Allow access', document.querySelector<HTMLElement>('[role="dialog"]')!)
  expect(draft()?.pending).toBeUndefined()
  expect(dom.container.querySelector('.mesh-device-approval-list')).toBeNull()
  expect(dom.container.textContent).toContain('Verify the current device before approving.')
  expect(call.mock.calls.filter(entry => entry[0] === 'settings.mesh.configure')).toHaveLength(1)
  await click('Read devices again')
  expect(candidateRow(candidate.peerId).textContent).toContain('Review access for Studio')
})

it('revokes only the confirmed inbound key for one of two identically named devices', async () => {
  const otherKeys = [candidate.clientPublicKey, 'independent-device-key']
  let state: MeshNetworkSettings = { ...saved, domain: networkId, configuration: { ...saved.configuration, endpointAccess: { allowedClientKeys: [...otherKeys, sameName.clientPublicKey] } } }
  let current = observation()
  const call = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method === 'mesh.networks') return { owner, originalDomain: 'other-mesh', networks: [] } as never
    if (method === 'mesh.inspect') return ('deviceAccess' in params && params.deviceAccess ? observation({ candidates: true }) : current) as never
    if (method === 'settings.mesh.configure') {
      const command = params as Configure
      state = { ...state, configuration: command.configuration, revision: 'r3' }
      current = observation({ revision: 'r3', activeRevision: 'r2', observedAt: 2 })
      return { settings: state, diskDurability: 'confirmed' } as never
    }
    return state as never
  })
  await dom.render(<Editor active operatorRequest={{ section: 'network-node', field: meshDomainSettingsField(networkId) }} />)
  await openDeviceSection()
  await click('Revoke access for Studio', candidateRow(sameName.peerId))
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.querySelector('h2')?.textContent).toBe('Revoke access to this Core for Studio?')
  expect(dialog.textContent).toContain('Studio → This device')
  expect(dialog.textContent).toContain('Studio will lose access to this Core’s work.')
  expect(dialog.textContent).toContain(owner.runtimeId)
  expect(dialog.textContent).toContain(sameName.keyFingerprint)
  expect(dialog.textContent).not.toContain(candidate.keyFingerprint)
  expect(dialog.textContent).toContain('Any access this Core has to that device remains in effect.')
  expect(call.mock.calls.some(entry => entry[0] === 'settings.mesh.configure')).toBe(false)
  // Another grant was written after the row was verified and before confirmation.
  state = { ...state, revision: 'r2', configuration: { ...state.configuration, endpointAccess: { allowedClientKeys: [...otherKeys, sameName.clientPublicKey, 'later-key'] } } }
  const latest = state
  await click('Revoke access', dialog)
  expect(call.mock.calls.filter(entry => entry[0] === 'settings.mesh.configure')).toEqual([
    ['settings.mesh.configure', { domain: networkId, expectedRevision: latest.revision, operationId: expect.any(String),
      configuration: { ...latest.configuration, endpointAccess: { allowedClientKeys: [...otherKeys, 'later-key'] } } }, expect.objectContaining({ expectedOwner: owner })]
  ])
  expect(candidateRow(sameName.peerId).textContent).toContain('Revocation saved · applying')
  expect(candidateRow(candidate.peerId).textContent).toContain('Allowed')
  current = observation({ revision: 'r3', observedAt: 3 })
  await dom.click('.mesh-network-heading button')
  expect(candidateRow(sameName.peerId).textContent).toContain('Access revoked')
  expect(candidateRow(candidate.peerId).textContent).toContain('Allowed · active')
})

it('checks the original revocation after losing its reply and keeps the manual edit without restoring the revoked key', async () => {
  const savedWithDevice = { ...saved, configuration: { ...saved.configuration,
    endpointAccess: { allowedClientKeys: ['already-approved-key', candidate.clientPublicKey] } } }
  let settings: MeshNetworkSettings = savedWithDevice
  let pending: Configure | undefined
  const call = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method === 'mesh.inspect') return observation({ candidates: 'deviceAccess' in params && params.deviceAccess === true }) as never
    if (method === 'settings.mesh.configure') {
      const command = params as Configure
      if (!pending) { pending = command; throw new Error('Original revocation reply was lost') }
      return { settings: { ...settings, revision: 'r3', configuration: command.configuration }, diskDurability: 'confirmed' } as never
    }
    return settings as never
  })
  await dom.render(<Editor active />)
  await editField('Mesh device public keys', ['already-approved-key', candidate.clientPublicKey, 'manual-draft-key'].join('\n'))
  await openDeviceSection()
  await click('Revoke access for Studio', candidateRow(candidate.peerId))
  await click('Revoke access', document.querySelector<HTMLElement>('[role="dialog"]')!)
  expect(draft()?.pending).toMatchObject({ operationId: pending!.operationId, phase: 'unknown', deviceRevocationKey: candidate.clientPublicKey })
  expect(candidateRow(candidate.peerId).textContent).toContain('Checking revocation…')
  settings = { ...settings, revision: 'r2', configuration: pending!.configuration,
    operation: { operationId: 'another-operation', expectedRevision: 'r1', revision: 'r2', status: 'confirmed', updatedAt: 2 } }
  await click('Inspect original save')
  expect(draft()?.pending?.operationId).toBe(pending!.operationId)
  expect(candidateRow(candidate.peerId).textContent).toContain('Checking revocation…')
  settings = { ...settings, operation: { ...settings.operation!, operationId: pending!.operationId } }
  await click('Inspect original save')
  expect(call.mock.calls.filter(([method]) => method === 'settings.mesh.configure')).toHaveLength(1)
  expect(call.mock.calls.filter(([, params]) => 'operationId' in params).at(-1)?.[1]).toEqual({ operationId: pending!.operationId })
  expect(draft()?.pending).toBeUndefined()
  expect(draft()?.form.clientKeys).toBe(['already-approved-key', 'manual-draft-key'].join('\n'))
  await click('Keep my draft')
  await click('Save Mesh settings')
  expect(call.mock.calls.filter(([method]) => method === 'settings.mesh.configure').at(-1)?.[1]).toMatchObject({
    expectedRevision: 'r2', configuration: { endpointAccess: { allowedClientKeys: ['already-approved-key', 'manual-draft-key'] } }
  })
})

it.each([false, true])('keeps concurrent access changes when retaining the advanced draft (manual keys: %s)', async manual => {
  const keys = [candidate.clientPublicKey, sameName.clientPublicKey, 'kept-key']
  const initial = { ...saved, configuration: { ...saved.configuration, role: 'gateway' as const, listen: { host: 'original', port: 4545 },
    endpointAccess: { allowedClientKeys: keys } } }
  let settings: MeshNetworkSettings = initial
  const writes: Configure[] = []
  vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method === 'mesh.inspect') return observation({ candidates: 'deviceAccess' in params && params.deviceAccess === true }) as never
    if (method === 'settings.mesh.configure') {
      const command = params as Configure
      writes.push(command)
      settings = { ...settings, configuration: command.configuration, revision: 'saved-' + writes.length }
      return { settings, diskDurability: 'confirmed' } as never
    }
    return settings as never
  })
  await dom.render(<Editor active />)
  await editField('Mesh listen address', 'edited')
  if (manual) await editField('Mesh device public keys', [candidate.clientPublicKey, sameName.clientPublicKey, 'manual-key'].join('\n'))
  await openDeviceSection()
  settings = { ...initial, revision: 'changed', configuration: { ...initial.configuration,
    endpointAccess: { allowedClientKeys: [candidate.clientPublicKey, 'kept-key', 'new-device'] } } }
  await click('Revoke access for Studio', candidateRow(candidate.peerId))
  await click('Revoke access', document.querySelector<HTMLElement>('[role="dialog"]')!)
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ expectedRevision: 'changed', configuration: {
    listen: { host: 'original' }, endpointAccess: { allowedClientKeys: ['kept-key', 'new-device'] } } })
  await click('Keep my draft')
  await click('Save Mesh settings')
  expect(writes).toHaveLength(2)
  expect(writes[1]).toMatchObject({ expectedRevision: 'saved-1', configuration: {
    listen: { host: 'edited' }, endpointAccess: { allowedClientKeys: manual ? ['new-device', 'manual-key'] : ['kept-key', 'new-device'] } } })
})

const phoneKey = btoa('x'.repeat(32))
const oldKey = btoa('x'.repeat(16) + 'y' + 'x'.repeat(15))
const unknownKey = btoa('z'.repeat(32))
const fingerprint = (key: string) => 'sha256:' + createHash('sha256').update(key).digest('hex')

function manualGrants() {
  const { group: _group, ...configuration } = saved.configuration
  let state: MeshNetworkSettings = { ...saved, domain: networkId, configuration: { ...configuration, endpointAccess: { allowedClientKeys: [phoneKey, oldKey, unknownKey] } } }
  const records = vi.spyOn(api.deviceManagement, 'ls').mockResolvedValue({ hostId: 'receiver-work',
    mobileAccess: { state: 'connected', message: '' }, devices: [
      { deviceId: 'old', createdAt: 1, name: 'iPhone', keyFingerprint: fingerprint(oldKey), revokedAt: 8000 },
      { deviceId: 'current', createdAt: 1, name: 'iPhone', keyFingerprint: fingerprint(phoneKey), online: true }
    ] })
  const calls = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method === 'mesh.networks') return { owner, networks: [] } as never
    if (method === 'mesh.inspect') return observation({ revision: state.revision, activeRevision: 'r1' }) as never
    if (method === 'settings.mesh.configure') {
      state = { ...state, revision: 'r3', configuration: (params as Configure).configuration }
      return { settings: state, diskDurability: 'confirmed' } as never
    }
    return state as never
  })
  return { records, writes: () => calls.mock.calls.filter(entry => entry[0] === 'settings.mesh.configure'),
    replace: () => { state = { ...state, revision: 'r2' } } }
}
const openManual = () => dom.render(<Editor active operatorRequest={{ section: 'network-node', field: meshDomainSettingsField(networkId) }} />)
const savedRows = () => [...dom.container.querySelectorAll<HTMLElement>('.mesh-saved-keys li')]

it('matches full fingerprints on demand and confirms only one saved key on the original manual network', async () => {
  const { records, writes } = manualGrants()
  const revoke = vi.spyOn(api.deviceManagement, 'revoke')
  await openManual()
  expect(records).not.toHaveBeenCalled()
  await openDeviceSection()
  expect(records).toHaveBeenCalledTimes(1)
  const [phone, old, unknown] = savedRows()
  expect(phone?.textContent).toContain('Connected to this Mac')
  expect(old?.textContent).toContain('Revoked on this Mac')
  expect(unknown?.textContent).toContain('No matching device record')
  expect(writes()).toHaveLength(0)
  await editField('Find a saved access key', oldKey)
  expect(savedRows()).toHaveLength(1)
  await click('Remove key…', savedRows()[0]!)
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.textContent).toContain(fingerprint(oldKey))
  expect(dialog.textContent).toContain(oldKey)
  expect(dialog.textContent).not.toContain(phoneKey)
  expect(writes()).toHaveLength(0)
  await click('Remove key', dialog)
  expect(writes()).toEqual([['settings.mesh.configure', { domain: networkId, expectedRevision: 'r1', operationId: expect.any(String),
    configuration: expect.objectContaining({ endpointAccess: { allowedClientKeys: [phoneKey, unknownKey] } }) }, expect.objectContaining({ expectedOwner: owner })]])
  expect(revoke).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('Removal saved. Activation unconfirmed.')
  expect(draft(networkId)?.pending).toBeUndefined()
})

it('never borrows records from another Host or removes a key from a later revision', async () => {
  const { records, writes, replace } = manualGrants()
  records.mockResolvedValue({ hostId: 'other', mobileAccess: { state: 'connected', message: '' },
    devices: [{ deviceId: 'other', createdAt: 1, keyFingerprint: fingerprint(phoneKey), name: 'Unrelated phone' }] })
  await openManual(); await openDeviceSection()
  expect(dom.container.textContent).toContain('Device activity unavailable')
  expect(dom.container.textContent).not.toContain('Unrelated phone')
  expect(dom.container.textContent).not.toContain('No matching device record')
  await click('Remove key…', savedRows()[0]!)
  replace()
  await click('Remove key', document.querySelector<HTMLElement>('[role="dialog"]')!)
  expect(writes()).toHaveLength(0)
  expect(savedRows()).toHaveLength(3)
})

it('does not write through an unconfirmed save even from the signed-device list', async () => {
  const settings = { ...saved, configuration: { ...saved.configuration, endpointAccess: { allowedClientKeys: [candidate.clientPublicKey] } } }
  const calls = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method === 'mesh.inspect') return observation({ candidates: true }) as never
    if (method === 'settings.mesh.inspect' && 'observationOnly' in params && params.observationOnly)
      return { ...settings, operation: { status: 'unknown', operationId: 'other', expectedRevision: 'r0', revision: 'r1', updatedAt: 3 } } as never
    return settings as never
  })
  await dom.render(<Editor active />); await openDeviceSection()
  await click('Revoke access for Studio', candidateRow(candidate.peerId))
  await click('Revoke access', document.querySelector<HTMLElement>('[role="dialog"]')!)
  expect(calls.mock.calls.some(([method]) => method === 'settings.mesh.configure')).toBe(false)
  expect(dom.container.textContent).toContain('unconfirmed')
})

it('opens only the original receiving Host, domain and exact fingerprint without approving on arrival', async () => {
  const original = useAppStore.getState().config!
  const host = { kind: 'ssh' as const, id: 'lab-east', hostname: 'example.invalid', label: 'Lab', runtimeId: owner.runtimeId }
  const fingerprint = 'sha256:' + sameName.keyFingerprint
  const request = { section: 'network-node' as const, hostId: host.id, field: meshAccessReviewField(networkId, {
    hostId: host.id, runtimeId: host.runtimeId, fingerprint }) }
  const call = vi.spyOn(api.mesh, 'call').mockImplementation(async (method, params) => {
    if (method === 'mesh.networks') return { owner, networks: [{domain: networkId, mode: 'signed'}] } as never
    if (method === 'settings.mesh.inspect') return { ...saved, domain: networkId } as never
    if (method === 'mesh.inspect') {
      const data = observation()
      if ('deviceAccess' in params && params.deviceAccess)
        data.network!.deviceAccessCandidates = [candidate, { ...sameName, keyFingerprint: fingerprint }]
      return data as never
    }
    throw new Error('Unexpected access change')
  })
  try {
    useAppStore.setState({ config: { ...original, hosts: [...original.hosts, host] } })
    await dom.render(<Editor active operatorRequest={request} />)
    const approvals = dom.container.querySelector<HTMLElement>('[aria-label="Review device access"]')!
    expect(dom.container.textContent).not.toContain('Leave network')
    expect(dom.container.textContent).not.toContain('Manual access keys')
    expect(call.mock.calls.every(([,p]) => 'target' in p && p.target?.expectedRuntimeId === owner.runtimeId && p.target.hostId === host.id)).toBe(true)
    expect(call.mock.calls.filter(([method]) => method === 'settings.mesh.inspect')[0]?.[1]).toMatchObject({ domain: networkId, observationOnly: true })
    expect(approvals.querySelectorAll('.mesh-device-approval-list > li')).toHaveLength(1)
    expect(approvals.textContent).toContain(fingerprint)
    expect(approvals.textContent).not.toContain(candidate.keyFingerprint)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await click('Review access for Studio', approvals)
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(fingerprint)
    await click('Cancel', document.querySelector<HTMLElement>('[role="dialog"]')!)
    expect(call.mock.calls.some(([method]) => method === 'settings.mesh.configure')).toBe(false)
    const count = call.mock.calls.length
    expect(approvals.querySelector('input')).toBeNull()
    expect(approvals.textContent).not.toContain('Show all')
    await dom.render(<Editor active operatorRequest={{ ...request, hostId: undefined }} />)
    expect(dom.container.textContent).toContain('original receiving Host')
    await act(async () => { useAppStore.setState({ config: { ...original, hosts: [...original.hosts, { ...host, runtimeId: 'different' }] } }) })
    await dom.render(<Editor active operatorRequest={request} />)
    expect(dom.container.textContent).toContain('receiving device changed')
    expect(call.mock.calls.length).toBe(count)
  } finally { await act(async () => { useAppStore.setState({ config: original }) }) }
})

it('accepts a complete pasted access fingerprint only and filters without extra reads', async () => {
  const call = vi.spyOn(api.mesh, 'call').mockImplementation(async method => {
    if (method === 'mesh.inspect') return observation({ candidates: true }) as never
    return saved as never
  })
  await dom.render(<Editor active />)
  await openDeviceSection()
  const count = call.mock.calls.length
  const list = () => dom.container.querySelectorAll('.mesh-device-approval-list > li')
  expect(list()).toHaveLength(2)
  await editField('Find by access fingerprint', sameName.keyFingerprint.slice(0, 18))
  expect(dom.container.textContent).toContain('No match')
  expect(list()).toHaveLength(0)
  await editField('Find by access fingerprint', '  ' + sameName.keyFingerprint.toUpperCase() + '  ')
  expect(list()).toHaveLength(1)
  expect(list()[0]?.textContent).toContain(sameName.peerId)
  await click('Show all')
  expect(list()).toHaveLength(2)
  expect(call.mock.calls.length).toBe(count)
})

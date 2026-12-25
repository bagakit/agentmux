import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { MeshNetworkIdentity } from './mesh-network-identity.js'
import type { MeshPeerLease } from './mesh-peer-owner.js'
import { durableWriteFile } from './durable-write.js'
import { AgentMuxError } from './errors.js'
import { mintObjectId } from './object-id.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import { defaultMeshNetworkConfiguration, parseMeshNetworkConfiguration, meshConfigurationNotApplied, type MeshDeviceApproval, type MeshNetworkConfiguration, type MeshNetworkParams,
  type MeshNetworkSettings, type MeshOwner, type MeshSaveOperation } from './mesh-network.js'

type State = { schema: 'agentmux.mesh-network.v1'; runtimeId: string; revision: string; configuration: MeshNetworkConfiguration; operationId: string | null }
type Operation = { runtimeId: string; requiredPeerId?: string; input: MeshNetworkParams['settings.mesh.configure']; result: MeshSaveOperation }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const failure = (message: string, code: string): never => { throw new AgentMuxError(message, code) }

/** Durable settings/key owner only. The existing CoreRelayGateway owns the live network. */
export class MeshNetworkState {
  private readonly file: string
  private tail: Promise<unknown> = Promise.resolve()
  private stateObserved = false
  private readonly mutations = new Set<Promise<void>>()
  readonly identity: MeshNetworkIdentity
  constructor(readonly options: { directory: string; owner: MeshOwner; signal?: AbortSignal; write?: typeof durableWriteFile;
    domain?: string; identity?: MeshNetworkIdentity;
    prepare?: () => Promise<void>
    claimPeer?: () => Promise<MeshPeerLease>
    validate(configuration: MeshNetworkConfiguration): void | Promise<void>
    validateDeviceApproval?(approval: MeshDeviceApproval, saved: MeshNetworkConfiguration, proposed: MeshNetworkConfiguration): void
    adopt(state: { revision: string; configuration: MeshNetworkConfiguration }): void
  }) {
    this.file = join(options.directory, 'mesh-network.json')
    this.identity = options.identity ?? new MeshNetworkIdentity(options)
  }
  private write(path: string, value: unknown): Promise<void> {
    this.options.signal?.throwIfAborted()
    const work = (this.options.write ?? durableWriteFile)(path, JSON.stringify(value) + '\n', { requireDirectorySync: true, ...(this.options.signal ? { signal: this.options.signal } : {}) })
    this.mutations.add(work)
    void work.then(() => this.mutations.delete(work), () => this.mutations.delete(work))
    return work
  }
  /** Keep the semantic writer lease until dispatched rename/fsync work settles.
   * Lazy reads and unacquired Host resources are not mutations and are not joined. */
  async drainMutations(): Promise<void> { await Promise.allSettled([...this.mutations, ...(this.options.identity ? [] : [this.identity.drainMutations()])]) }
  async desired(): Promise<{ revision: string; configuration: MeshNetworkConfiguration; confirmed: boolean } | null> { const state = await this.state(); if (state.operationId === null) return null; const operation = await this.operation(state.operationId); return { revision: state.revision, configuration: state.configuration, confirmed: operation?.result.status === 'confirmed' } }
  private async state(): Promise<State> {
    try {
      const p = rpcRecord(JSON.parse(await readFile(this.file, 'utf8')), ['schema', 'runtimeId', 'revision', 'configuration', 'operationId'])
      if (p.schema !== 'agentmux.mesh-network.v1' || p.runtimeId !== this.options.owner.runtimeId) throw new Error('Wrong Mesh settings owner')
      const configuration = parseMeshNetworkConfiguration(p.configuration)
      if (this.options.domain !== undefined && this.options.domain !== configuration.networkId) throw new Error('Wrong Mesh settings domain')
      this.stateObserved = true
      return { schema: p.schema, runtimeId: p.runtimeId, revision: rpcString(p.revision, 'Original Mesh revision'), configuration, operationId: p.operationId === null ? null : rpcString(p.operationId, 'Original Mesh save') }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !this.stateObserved && !(await readdir(join(this.options.directory, 'mesh-network-operations')).catch(error => { if (error.code === 'ENOENT') return []; throw error })).length) return { schema: 'agentmux.mesh-network.v1', runtimeId: this.options.owner.runtimeId, revision: digest(['mesh-network', this.options.owner.runtimeId, ...(this.options.domain === undefined ? [] : [this.options.domain])]), configuration: defaultMeshNetworkConfiguration(this.options.domain), operationId: null }
      return failure('The original Mesh settings are unavailable. Preserve their file and original operations; healthy Core services remain available.', 'MESH_SETTINGS_UNAVAILABLE')
    }
  }
  private operationPath(id: string) { return join(this.options.directory, 'mesh-network-operations', digest(id) + '.json') }
  private async operation(id: string): Promise<Operation | null> {
    try {
      const value = JSON.parse(await readFile(this.operationPath(id), 'utf8')) as Operation
      if (value.runtimeId !== this.options.owner.runtimeId || value.input.operationId !== id || value.result.operationId !== id || value.result.status !== 'unknown' && value.result.status !== 'confirmed') throw new Error('Wrong Mesh operation')
      return value
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; return failure('This original Mesh save record is unavailable. Preserve its operation ID; it was not replayed.', 'MESH_OPERATION_UNAVAILABLE') }
  }
  private settings(state: State, operation: MeshSaveOperation | null): MeshNetworkSettings { return { owner: this.options.owner, ...(this.options.domain === undefined && state.operationId === null ? {} : { domain: state.configuration.networkId }), identity: this.identity.publicIdentity(), revision: state.revision, configuration: structuredClone(state.configuration), operation } }
  private async inspectOriginal(operationId?: string, current: () => Promise<void> = async () => {}, observationOnly = false): Promise<MeshNetworkSettings> {
    const state = await this.state(), id = operationId ?? state.operationId, original = id ? await this.operation(id) : null
    if (id && state.operationId === id && !original) failure('The saved Mesh configuration names an unavailable original operation. Restore that record; do not replay the save.', 'MESH_OPERATION_UNAVAILABLE')
    if (!observationOnly && original?.result.status === 'unknown' && state.operationId === id && state.revision === original.result.revision && isDeepStrictEqual(state.configuration, original.input.configuration)) {
      try {
        // A crash after configuration replacement can precede the binding.
        // Neither inspection nor an idempotent retry may claim that peer.
        if (original.requiredPeerId !== undefined && !await this.identity.confirmsBinding(original.requiredPeerId, original.runtimeId))
          return this.settings(state, original.result)
        // Reconfirm only the exact already replaced bytes, never reapply an old configuration.
        await current(); await this.write(this.file, state)
        const result = { ...original.result, status: 'confirmed' as const, updatedAt: Date.now() }; delete result.cause
        await this.write(this.operationPath(id!), { ...original, result }); original.result = result
        this.options.adopt({ revision: state.revision, configuration: state.configuration })
      } catch { /* Original unknown durability remains visible; no new save or network action. */ }
    }
    return this.settings(state, original?.result ?? null)
  }
  inspect(operationId?: string, current: () => Promise<void> = async () => {}, observationOnly = false): Promise<MeshNetworkSettings> {
    // Reconfirmation writes belong to the same serial owner as every CAS save.
    const work = this.tail.then(async () => { await current(); return await this.inspectOriginal(operationId, current, observationOnly) })
    this.tail = work.then(() => {}, () => {})
    return work
  }
  configure({ expectedRevision, operationId, configuration: supplied, deviceApproval }: MeshNetworkParams['settings.mesh.configure'], current: () => Promise<void>): Promise<{ settings: MeshNetworkSettings; diskDurability: 'confirmed' | 'unknown' }> {
    const input = { expectedRevision, operationId, configuration: supplied, ...(deviceApproval ? { deviceApproval } : {}) }
    let configurationDispatched = false
    let peer: MeshPeerLease | undefined
    const work = this.tail.then(async () => {
      await current()
      const state = await this.state(), previous = await this.operation(input.operationId)
      if (previous) {
        if (!isDeepStrictEqual(previous.input, input)) failure('This Mesh operation ID belongs to another original configuration.', 'MESH_OPERATION_MISMATCH')
        const settings = await this.inspectOriginal(input.operationId, current)
        return { settings, diskDurability: settings.operation!.status }
      }
      if (state.revision !== input.expectedRevision) failure('Mesh settings changed. Preserve your edits and read this original Core again.', 'MESH_REVISION_CHANGED')
      const configuration = parseMeshNetworkConfiguration(input.configuration)
      const verifyApproval = deviceApproval ? () => {
        const validate = this.options.validateDeviceApproval
        if (!validate) failure('The original device access candidate cannot be verified on this Core.', 'MESH_DEVICE_ACCESS_CANDIDATE_CHANGED')
        validate!(deviceApproval, state.configuration, configuration)
      } : undefined
      verifyApproval?.()
      await this.options.validate(configuration); await current()
      if (configuration.role !== 'disabled') peer = await this.options.claimPeer?.()
      await this.options.prepare?.()
      const revision = mintObjectId(), operation: Operation = { runtimeId: this.options.owner.runtimeId,
        ...(peer && !deviceApproval ? { requiredPeerId: peer.peerId } : {}), input: structuredClone(input),
        result: { operationId: input.operationId, expectedRevision: input.expectedRevision, revision, status: 'unknown', updatedAt: Date.now() } }
      const next: State = { ...state, revision, configuration, operationId: input.operationId }
      await mkdir(join(this.options.directory, 'mesh-network-operations'), { recursive: true, mode: 0o700 })
      await current()
      verifyApproval?.()
      configurationDispatched = true
      await this.write(this.operationPath(input.operationId), operation)
      try {
        await this.write(this.file, next)
        // A confirmed explicit save can bind an older peer. Startup and
        // inspecting an earlier operation never grant new durable ownership.
        if (!deviceApproval) await peer?.bind()
        operation.result = { ...operation.result, status: 'confirmed', updatedAt: Date.now() }
        await this.write(this.operationPath(input.operationId), operation)
      } catch {
        const unconfirmed: MeshSaveOperation = { ...operation.result, status: 'unknown', cause: { code: 'MESH_SAVE_UNCONFIRMED', message: 'This original save has an unknown durability acknowledgement. Inspect its operation ID; do not replay it.' } }
        return { settings: this.settings(await this.state(), unconfirmed), diskDurability: 'unknown' as const }
      }
      this.stateObserved = true
      this.options.adopt({ revision, configuration })
      return { settings: this.settings(next, operation.result), diskDurability: 'confirmed' as const }
    }).finally(() => peer?.close()).catch(error => { if (!configurationDispatched) throw meshConfigurationNotApplied(error); throw error })
    this.tail = work.then(() => {}, () => {})
    return work
  }
}

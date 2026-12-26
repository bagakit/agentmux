import { AgentMuxError } from '@agentmux/core'
import { addAbortListener } from 'node:events'
import { connectionApiRequestDigest, parseConnectionApiIdentity, parseConnectionApiOperation, parseConnectionApiParams,
  type ConnectionApiCallContext, type ConnectionApiIdentity, type ConnectionApiIdentities, type ConnectionApiImageInput, type ConnectionApiImageResult, type ConnectionApiJson, type ConnectionApiOperation, type ConnectionApiPort, type ConnectionApiRequestInput, type ConnectionApiSelector,
  type ConnectionRecord, type RoomBinding, type RoomBindingListInput, sameConnectionApplication } from '@agentmux/core/connections'
import type { ConnectionHost } from './connection-host.js'
import { ConnectionApiRedaction } from './connection-api-redaction.js'

type IdentityBindings = {
  main?: Pick<import('./mote-chat.js').MoteChatHost, 'mainCandidates' | 'withMainBot'> | undefined
  sources: ((input: RoomBindingListInput & { agentSessionId: string }) => string[])[]
  /** Original group/Mote owner resolves current policy; displayed pause is never an authority detector. */
  current(bindingId: string): RoomBinding | null
}
type Stored = { actor: string; digest: string; operation: ConnectionApiOperation }
const fail = (code: string, message: string): never => { throw new AgentMuxError(message, code) }
const denied = (error: unknown) => (error as { code?: unknown } | null)?.code === 'CONTROL_PERMISSION_DENIED'
/** One original native business effect. Its unknown durable claim is inspect-only, never a retry queue. */
export class ConnectionApiHost implements ConnectionApiPort {
  constructor(private readonly connections: ConnectionHost, private readonly bindings: IdentityBindings) {
    this.storage(() => connections.database.exec('CREATE TABLE IF NOT EXISTS connection_api_operation (operation_id TEXT PRIMARY KEY, actor_json TEXT NOT NULL, request_digest TEXT NOT NULL, result_json TEXT NOT NULL)'))
  }
  private storage<T>(read: () => T): T {
    try { return read() }
    catch (error) { if (error instanceof AgentMuxError) throw error; return fail('CONNECTION_API_STORAGE_UNAVAILABLE', 'The original native API receipt store is unavailable. Keep original operation IDs; existing Agents remain available.') }
  }
  private actor(context: ConnectionApiCallContext): string {
    if (!context?.actor || !['agent', 'user', 'device'].includes(context.actor.kind) || !context.actor.id || context.actor.kind === 'agent' && (!context.session || context.session.agentSessionId !== context.actor.id)) fail('CONTROL_PERMISSION_DENIED', 'Native API access requires its original authenticated actor.')
    return JSON.stringify([context.actor.kind, context.actor.id, context.session?.hostId ?? null])
  }
  private owned(binding: RoomBinding, context: ConnectionApiCallContext): boolean {
    return context.actor.kind !== 'agent' || context.session?.agentSessionId === binding.agentSessionId && context.session.hostId === binding.executionHostId
  }
  private identity(bindingId: string, context: ConnectionApiCallContext, configuration = (id: string) => this.connections.readConfiguration(id)): ConnectionApiIdentity | null {
    const binding = this.bindings.current(bindingId)
    if (!binding || binding.state === 'detached' || !this.owned(binding, context)) return null
    const connection = configuration(binding.connectionId)
    if (!connection?.config.enabled || !sameConnectionApplication(binding.application, connection.config.application)) return null
    const adapter = this.connections.apiAdapter(connection.config.adapterId)
    if (!adapter) return null
    return parseConnectionApiIdentity({ bindingId, bindingRevision: binding.revision, connectionId: binding.connectionId, connectionRevision: connection.revision,
      adapterId: connection.config.adapterId, application: connection.config.application, label: connection.config.label,
      executionHostId: binding.executionHostId, agentSessionId: binding.agentSessionId, ...(binding.executionRuntimeId ? { executionRuntimeId: binding.executionRuntimeId } : {}), externalConversationId: binding.externalConversationId, api: adapter.description })
  }
  async identities(value: { agentSessionId: string }, context: ConnectionApiCallContext): Promise<ConnectionApiIdentities> {
    const input = parseConnectionApiParams('connection.api.identities', value)
    this.actor(context)
    await context.assertCurrent?.()
    context.signal?.throwIfAborted()
    if (context.actor.kind === 'agent' && context.actor.id !== input.agentSessionId) fail('CONTROL_PERMISSION_DENIED', 'An Agent can discover only its own original bound identities.')
    const query = { ...input, ...(context.session ? { executionHostId: context.session.hostId } : {}) }
    const result: ConnectionApiIdentities = { identities: [] }
    const unavailable = (error: unknown, source: 'bindingsUnconfirmed' | 'mainUnconfirmed') => {
      context.signal?.throwIfAborted()
      if (denied(error)) throw error
      result[source] = true
    }
    const candidates = new Set<string>()
    for (const source of this.bindings.sources) {
      try { for (const id of source(query)) candidates.add(id) }
      catch (error) { unavailable(error, 'bindingsUnconfirmed') }
    }
    // Only this synchronous discovery pass shares a configuration observation.
    // Binding policy, each locked Main read and every new operation resolve independently.
    const configurations = new Map<string, ConnectionRecord | null>()
    const configuration = (id: string) => {
      const seen = configurations.get(id)
      if (seen !== undefined) return seen
      let record = null
      try { record = this.connections.readConfiguration(id) }
      catch (error) { unavailable(error, 'bindingsUnconfirmed') }
      configurations.set(id, record)
      return record
    }
    for (const id of candidates) {
      context.signal?.throwIfAborted()
      try {
        const identity = this.identity(id, context, configuration)
        if (identity && identity.agentSessionId === input.agentSessionId) result.identities.push(identity)
      } catch (error) { unavailable(error, 'bindingsUnconfirmed') }
    }
    context.signal?.throwIfAborted()
    const session = context.session ?? { hostId: 'local', agentSessionId: input.agentSessionId }
    try {
      const main = this.bindings.main
      if (main) {
        const selection = main.mainCandidates(session)
        if (selection.incomplete) result.mainUnconfirmed = true
        if (selection.spaceIds.length) await this.readMainBots(main, new Set(selection.spaceIds), { ...context, session }, result)
      }
    } catch (error) { unavailable(error, 'mainUnconfirmed') }
    await context.assertCurrent?.()
    context.signal?.throwIfAborted()
    return result
  }
  private async readMainBots(main: NonNullable<IdentityBindings['main']>, spaces: Set<string>, context: ConnectionApiCallContext, result: ConnectionApiIdentities) {
    // Independent targets own separate role locks. A slow lock should leave a reader
    // for other targets without queuing a file read for every role at once.
    const pending = spaces.values(), observed = new Map<string, ConnectionApiIdentity>()
    const stop = new AbortController()
    const signal = context.signal ? AbortSignal.any([context.signal, stop.signal]) : stop.signal
    const worker = async () => {
      for (const spaceId of pending) {
        signal.throwIfAborted()
        try {
          const identity = await main.withMainBot(spaceId, { ...context, signal }, read => {
            signal.throwIfAborted()
            return read()
          })
          signal.throwIfAborted()
          if (identity) observed.set(spaceId, parseConnectionApiIdentity(identity))
        } catch (error) {
          if (denied(error)) stop.abort(error)
          signal.throwIfAborted()
          result.mainUnconfirmed = true
        }
      }
    }
    // An outstanding role lock may still be waiting for its predecessor on cancellation.
    let listener: Disposable | undefined
    const cancelled = new Promise<never>((_, reject) => { listener = addAbortListener(signal, () => reject(signal.reason)) })
    try { await Promise.race([Promise.all(Array.from({ length: Math.min(2, spaces.size) }, worker)), cancelled]) }
    finally { listener?.[Symbol.dispose]() }
    for (const space of spaces) {
      const identity = observed.get(space)
      if (identity) result.identities.push(identity)
    }
  }
  private read(operationId: string): Stored | null {
    const row = this.storage(() => this.connections.database.prepare('SELECT actor_json,request_digest,result_json FROM connection_api_operation WHERE operation_id=?').get(operationId))
    return row ? { actor: String(row.actor_json), digest: String(row.request_digest), operation: parseConnectionApiOperation(JSON.parse(String(row.result_json))) } : null
  }
  private original(stored: Stored, actor: string, digest?: string): ConnectionApiOperation {
    if (stored.actor !== actor) fail('CONTROL_PERMISSION_DENIED', 'Only the original actor can inspect this native API operation.')
    if (digest !== undefined && stored.digest !== digest) fail('CONNECTION_API_OPERATION_CONFLICT', 'This operation ID already records another original request. Inspect it without resending.')
    return stored.operation
  }
  async inspect(value: { operationId: string }, context: ConnectionApiCallContext): Promise<{ operation: ConnectionApiOperation | null }> {
    const input = parseConnectionApiParams('connection.api.inspect', value), actor = this.actor(context)
    await context.assertCurrent?.()
    const saved = this.read(input.operationId)
    return { operation: saved ? this.original(saved, actor) : null }
  }
  private withIdentity<T>(expected: ConnectionApiSelector, context: ConnectionApiCallContext, work: (read: () => ConnectionApiIdentity) => T): Promise<T> {
    if (expected.moteSpaceId === undefined) return Promise.resolve(work(() => this.exact(expected, context)))
    const main = this.bindings.main
    if (!main) return fail('CONNECTION_API_IDENTITY_UNAVAILABLE', 'The original Main identity owner is unavailable.')
    return main.withMainBot(expected.moteSpaceId, context, read => work(() => this.exact(expected, context, read)))
  }
  private exact(expected: ConnectionApiSelector, context: ConnectionApiCallContext, main?: () => ConnectionApiIdentity | null): ConnectionApiIdentity {
    const identity = main ? main() : this.identity(expected.bindingId, context)
    if (!identity) return fail('CONNECTION_API_IDENTITY_UNAVAILABLE', 'This exact bound identity does not currently authorize a new native API operation.')
    if (identity.bindingId !== expected.bindingId || identity.moteSpaceId !== expected.moteSpaceId || identity.bindingRevision !== expected.bindingRevision || identity.connectionId !== expected.connectionId || identity.connectionRevision !== expected.connectionRevision) fail('CONNECTION_API_IDENTITY_CHANGED', 'This bound identity changed. Discover the original current identity before starting a new operation.')
    return identity
  }
  async image(value: ConnectionApiImageInput, context: ConnectionApiCallContext): Promise<ConnectionApiImageResult> {
    const input = parseConnectionApiParams('connection.api.image', value)
    this.actor(context)
    await context.assertCurrent?.()
    const identity = this.exact(input.identity, context)
    const adapter = this.connections.apiAdapter(identity.adapterId)!
    if (!identity.externalConversationId || !adapter.readMessageImage) return fail('CONNECTION_API_IMAGE_UNAVAILABLE', 'This bound adapter does not support reading original message images.')
    const config = this.connections.readConfiguration(identity.connectionId)!.config
    const credential = await this.connections.resolveCredential(identity.connectionId).catch(() => null)
    const assertCurrent = async () => {
      context.signal?.throwIfAborted()
      await context.assertCurrent?.()
      this.exact(input.identity, context)
    }
    await assertCurrent()
    if (!credential) return fail('CONNECTION_API_CREDENTIAL_UNAVAILABLE', 'The original Host credential is unavailable. No original image read was started.')
    const image = await adapter.readMessageImage(config, credential, identity.externalConversationId, input,
      { assertCurrent, ...(context.signal ? { signal: context.signal } : {}) })
    await assertCurrent()
    const { maxBytes: _maxBytes, ...source } = input
    return { ...source, image }
  }
  async request(value: ConnectionApiRequestInput, context: ConnectionApiCallContext): Promise<ConnectionApiOperation> {
    const input = parseConnectionApiParams('connection.api.request', value), actor = this.actor(context), digest = connectionApiRequestDigest(input)
    await context.assertCurrent?.()
    const saved = this.read(input.operationId)
    if (saved) return this.original(saved, actor, digest)
    const identity = await this.withIdentity(input.identity, context, read => read()), adapter = this.connections.apiAdapter(identity.adapterId)!
    adapter.validate(input.request)
    const originalConfig = this.connections.readConfiguration(identity.connectionId)!.config
    let credential: string | null
    try { credential = await this.connections.resolveCredential(identity.connectionId) }
    catch { return fail('CONNECTION_API_CREDENTIAL_UNAVAILABLE', 'The original Host credential is unavailable. No native business request was admitted.') }
    if (!credential) return fail('CONNECTION_API_CREDENTIAL_UNAVAILABLE', 'The original Host credential is unavailable. No native business request was admitted.')
    await adapter.authenticate?.(originalConfig, credential)
    await context.assertCurrent?.()
    const redaction = new ConnectionApiRedaction(); redaction.protect(credential)
    const admission = await this.withIdentity(input.identity, context, read => this.storage(() => {
      this.connections.database.exec('BEGIN IMMEDIATE')
      try {
        const existing = this.read(input.operationId)
        if (existing) { const duplicate = this.original(existing, actor, digest); this.connections.database.exec('COMMIT'); return { duplicate } }
        // The final exact owner read and durable claim share one linearization point, including other DB writers.
        const current = read(), config = this.connections.readConfiguration(current.connectionId)!.config
        // Only safe target metadata and the full intent digest are durable. Private bodies/resources stay with the caller.
        const metadata = redaction.sanitize({ identity: current, request: { method: input.request.method, path: input.request.path, digest } } as unknown as ConnectionApiJson).value as unknown as Pick<ConnectionApiOperation, 'identity' | 'request'>
        const original = parseConnectionApiOperation({ operationId: input.operationId, ...metadata, state: 'unknown' })
        // Admission occurs once, after exact authority/credential checks, before the native SDK business call.
        this.connections.database.prepare('INSERT INTO connection_api_operation(operation_id,actor_json,request_digest,result_json) VALUES(?,?,?,?)').run(input.operationId, actor, digest, JSON.stringify(original))
        this.connections.database.exec('COMMIT')
        return { original, config }
      } catch (error) { this.connections.database.exec('ROLLBACK'); throw error }
    }))
    if ('duplicate' in admission) return admission.duplicate!
    const { original, config } = admission
    let outcome: ConnectionApiOperation
    try {
      const result = await adapter.request(config, credential, input.request, { protect: value => redaction.protect(value) })
      // Adapter response is bounded JSON/empty; validate before walking, never serialize a raw SDK error/body fallback.
      const checked = parseConnectionApiOperation({ ...original, state: 'responded', response: { ...result, redacted: false } })
      if (checked.state !== 'responded') throw new Error('Unexpected original response state')
      const safe = redaction.sanitize(checked.response.body as unknown as ConnectionApiJson)
      outcome = parseConnectionApiOperation({ ...original, state: 'responded', response: { status: checked.response.status, body: safe.value, redacted: safe.redacted } })
    } catch {
      outcome = { ...original, state: 'unknown', code: 'CONNECTION_API_OUTCOME_UNKNOWN' }
    }
    try { this.connections.database.prepare('UPDATE connection_api_operation SET result_json=? WHERE operation_id=? AND actor_json=? AND request_digest=?').run(JSON.stringify(outcome), input.operationId, actor, digest) }
    catch { fail('CONNECTION_API_RECEIPT_UNAVAILABLE', 'The original request was admitted, but its final receipt could not be saved. Inspect this same operation ID; do not resend.') }
    return outcome
  }
}

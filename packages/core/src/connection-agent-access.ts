import { sameConnectionApplication } from './connections-contract.js'
import { AgentMuxError } from './errors.js'
import type { ConnectionPort, ConnectionMethod, ConnectionParamsMap } from './connections-contract.js'
import type { ConnectionDelivery, ConnectionDeliveryParamsMap, ConnectionDeliveryResultMap } from './connection-delivery-contract.js'
import type { RoomBinding, RoomBindingInspection } from './room-binding-contract.js'
import type { ConnectionIngressInspectInput, ConnectionIngressRecord } from './ingress-contract.js'

/** One original intake scope, shared by reads and exactly scoped custody continuation. */
export function agentConnectionIngressAuthorization(owner: ConnectionPort,
  session: { hostId: string; agentSessionId: string }, assertCurrent: () => Promise<void>) {
  const deny = (): never => { throw new AgentMuxError('Ingress inspection requires this authenticated Host and Session on its original target or current bound audience.', 'CONTROL_PERMISSION_DENIED') }
  if (!owner.ingress || !owner.bindings) throw new AgentMuxError('Original ingress or binding inspection is unavailable. Existing Agent capabilities remain available.', 'CONTROL_UNAVAILABLE')
  const audience = (binding: RoomBinding, record: ConnectionIngressRecord) => sameConnectionApplication(binding.application, record.application) && binding.externalConversationId === record.externalConversationId
  const self = (target: { hostId: string; agentSessionId: string }) => target.hostId === session.hostId && target.agentSessionId === session.agentSessionId
  const authorize = async (record: ConnectionIngressRecord | null) => {
    if (!record) return
    const frozen = [record.input ? { hostId: record.input.hostId, agentSessionId: record.input.agentSessionId,
      bindingId: record.input.author.bindingId, bindingRevision: record.input.author.bindingRevision, connectionId: record.input.author.connectionId } : null,
      record.kind !== 'action' ? record.group?.target : null].filter(target => target != null)
    if (frozen.length) {
      for (const target of frozen) {
        if (!self(target)) deny()
        const binding = (await owner.bindings!.inspect({ bindingId: target.bindingId, revision: target.bindingRevision })).binding
        if (!binding || binding.bindingId !== target.bindingId || binding.revision !== target.bindingRevision || binding.connectionId !== target.connectionId ||
          !self({ hostId: binding.executionHostId, agentSessionId: binding.agentSessionId }) || !audience(binding, record)) deny()
      }
      return
    }
    // Unassigned actions retain only an audience association; this never creates an input target.
    if (record.kind !== 'action' || !record.externalConversationId) deny()
    const current = await owner.bindings!.list({ executionHostId: session.hostId, agentSessionId: session.agentSessionId })
    if (!current.bindings.some(binding => binding.state !== 'detached' &&
      self({ hostId: binding.executionHostId, agentSessionId: binding.agentSessionId }) && audience(binding, record))) deny()
  }
  return async (record: ConnectionIngressRecord | null) => { await authorize(record); await assertCurrent() }
}

/** Original intake scope is separate from bot administration and input authority. */
export async function readAgentConnectionIngress(owner: ConnectionPort, input: ConnectionIngressInspectInput,
  session: { hostId: string; agentSessionId: string }, assertCurrent: () => Promise<void>) {
  const authorize = agentConnectionIngressAuthorization(owner, session, assertCurrent)
  const result = await owner.ingress!.inspect(input, { authorize })
  await authorize(result.ingress)
  return result
}

type DeliveryReadMethod = 'connection.delivery.ls' | 'connection.delivery.inspect'
/** Read the original receipt under its immutable audience, independently of bot administration. */
export async function readAgentConnectionDelivery<M extends DeliveryReadMethod>(owner: ConnectionPort, method: M,
  input: ConnectionDeliveryParamsMap[M], session: { hostId: string; agentSessionId: string }): Promise<ConnectionDeliveryResultMap[M]> {
  const deny = (): never => { throw new AgentMuxError('Delivery reads require this authenticated Host and Session on the exact original binding and audience.', 'CONTROL_PERMISSION_DENIED') }
  if (!owner.delivery || !owner.bindings) throw new AgentMuxError('Original delivery or binding inspection is unavailable. Existing Agent capabilities remain available.', 'CONTROL_UNAVAILABLE')
  const binding = async (bindingId: string, revision: number, connectionId: string): Promise<RoomBinding> => {
    const original = (await owner.bindings!.inspect({ bindingId, revision })).binding
    if (!original || original.bindingId !== bindingId || original.revision !== revision || original.connectionId !== connectionId ||
      original.executionHostId !== session.hostId || original.agentSessionId !== session.agentSessionId) deny()
    return original!
  }
  const receipt = (delivery: ConnectionDelivery, original: RoomBinding) => {
    // Native/captured source namespaces can differ from the authenticated execution route.
    // An absent historical source witness does not revoke an original receipt's read authority.
    const sourceHostId = delivery.reference.source.kind === 'native' || delivery.reference.source.kind === 'captured'
      ? original.sourceFrontier?.sourceHostId : original.executionHostId
    if (sourceHostId !== undefined && delivery.reference.hostId !== sourceHostId || delivery.reference.agentSessionId !== session.agentSessionId ||
      delivery.bindingId !== original.bindingId || delivery.bindingRevision !== original.revision ||
      delivery.target.connectionId !== original.connectionId || !sameConnectionApplication(delivery.target.application, original.application) || delivery.target.externalConversationId !== original.externalConversationId) deny()
  }
  if (method === 'connection.delivery.inspect') {
    const result = await owner.delivery.inspect(input as ConnectionDeliveryParamsMap['connection.delivery.inspect'])
    if (result.delivery) receipt(result.delivery, await binding(result.delivery.bindingId, result.delivery.bindingRevision, result.delivery.target.connectionId))
    return result as ConnectionDeliveryResultMap[M]
  }
  const request = input as ConnectionDeliveryParamsMap['connection.delivery.ls']
  const original = await binding(request.bindingId, request.bindingRevision, request.connectionId)
  const result = await owner.delivery.list(request)
  for (const delivery of result.deliveries) receipt(delivery, original)
  const checkpoint = result.sourceReadEvidence?.checkpoint
  if (checkpoint && (checkpoint.hostId !== session.hostId || checkpoint.agentSessionId !== session.agentSessionId ||
    original.sourceFrontier && checkpoint.sourceHostId !== original.sourceFrontier.sourceHostId)) deny()
  return result as ConnectionDeliveryResultMap[M]
}

const denied = (): never => { throw new AgentMuxError('Managed Agents can create and continue their own bot setup, then operate only that enrolled Connection and their own Session binding. Use the original human or device for existing bot operations and global administration.', 'CONTROL_PERMISSION_DENIED') }
/** Authorization reads only original business owners. No cached grant, actor substitution or display inference. */
export async function assertAgentConnectionAccess(owner: ConnectionPort, method: ConnectionMethod,
  input: ConnectionParamsMap[ConnectionMethod], agentSessionId: string, hostId: string): Promise<void | RoomBindingInspection> {
  const p = input as unknown as Record<string, unknown>
  const connection = async (id: unknown) => {
    if (typeof id !== 'string' || !await owner.ownsEnrollmentConnection?.(id, agentSessionId, hostId)) denied()
  }
  const self = (value: { agentSessionId: string; executionHostId: string; authorizedBy?: { kind: string; id: string } }) => {
    if (value.agentSessionId !== agentSessionId || value.executionHostId !== hostId || value.authorizedBy &&
      (value.authorizedBy.kind !== 'agent' || value.authorizedBy.id !== agentSessionId)) denied()
  }
  if (method.startsWith('connection.enrollment.')) return // Original enrollment owner checks exact actor, including private inspection.
  if (method === 'connection.setup.inspect' || method === 'connection.setup.advance') return // Original setup owner checks exact actor.
  if (method === 'connection.ls') return // Service filters original discovery records by ownership.
  if (method === 'connection.inspect') {
    const original = await owner.inspect(input as ConnectionParamsMap['connection.inspect'])
    if (original.connection) await connection(original.connection.config.connectionId)
    if (original.operation) await connection(original.operation.connection.config.connectionId)
    return
  }
  // An enrolled bot does not grant its Agent a cross-session sender history.
  if (method === 'connection.metadata.ls' && p.includeActivity) denied()
  if (['connection.setup.begin', 'connection.setup.ls', 'connection.test', 'connection.profile.get', 'connection.profile.ls',
    'connection.metadata.get', 'connection.metadata.ls', 'connection.metadata.refresh', 'connection.metadata.clear',
    'connection.room.ls', 'connection.room.search', 'connection.room.get', 'connection.room.members', 'connection.room.link.create'].includes(method)) {
    await connection(p.connectionId); return
  }
  if (method === 'connection.profile.inspect') {
    const original = await owner.profile?.inspect({ operationId: p.operationId as string }, { actor: { kind: 'agent', id: agentSessionId } })
    if (original?.operation) await connection(original.operation.connectionId)
    return
  }
  if (method === 'connection.room.create' || method === 'connection.bind' || method === 'connection.binding.relink') {
    self(p as unknown as { agentSessionId: string; executionHostId: string }); await connection(p.connectionId)
    if (method !== 'connection.room.create') {
      const existing = await owner.bindings?.inspect({ bindingId: p.bindingId as string }, 'binding')
      if (existing?.current) self(existing.current)
    }
    return
  }
  if (method === 'connection.room.inspect') {
    const original = await owner.rooms?.inspect?.({ operationId: p.operationId as string })
    if (original?.operation) { self({ ...original.operation.input, authorizedBy: original.operation.authorizedBy }); await connection(original.operation.input.connectionId) }
    return
  }
  if (method === 'connection.room.link.inspect') {
    const original = await owner.rooms?.inspectLink?.({ operationId: p.operationId as string })
    if (original?.operation) {
      if (original.operation.authorizedBy.kind !== 'agent' || original.operation.authorizedBy.id !== agentSessionId) denied()
      await connection(original.operation.input.connectionId)
    }
    return
  }
  if (method === 'connection.binding.ls') {
    if (p.agentSessionId !== agentSessionId || p.executionHostId !== undefined && p.executionHostId !== hostId) denied()
    if (p.connectionId !== undefined) await connection(p.connectionId)
    return
  }
  if (method === 'connection.binding.inspect' || method === 'connection.binding.pause' || method === 'connection.binding.resume' || method === 'connection.binding.detach') {
    const original = await owner.bindings?.inspect(method !== 'connection.binding.inspect'
      ? { bindingId: p.bindingId as string } : input as ConnectionParamsMap['connection.binding.inspect'], 'binding')
    const binding = original?.binding ?? original?.current
    if (binding) { self(binding); await connection(binding.connectionId) }
    // Project exactly the snapshot whose subject we just authorized. Refusals expose no live conflict details.
    if (original && method === 'connection.binding.inspect') {
      const { current, operation, grants, inputOnly, observationUnconfirmed } = original
      return { binding: original.binding, current, operation, grants, ...(inputOnly ? { inputOnly } : {}), ...(observationUnconfirmed ? { observationUnconfirmed } : {}) }
    }
    return
  }
  denied()
}

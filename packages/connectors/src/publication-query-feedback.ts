import { isCompleteConversationRecord } from '@agentmux/core/conversation'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ConnectionIngressMessage, ConnectionQueryReactions } from '@agentmux/core/connections'
import { conversationInputAdoptionEdges, mergeConversationInputAdoptionContexts, conversationInputIdentity, conversationInputWitnessTurn, type ConversationInputWitness, type ConversationUnit } from '@agentmux/core/conversation'
import type { PublicationBoundary, PublicationOperation, PublicationStore, QueryFeedbackPayload } from './publication-store.js'

const queryStages: readonly (readonly QueryFeedbackPayload['stage'][])[] = [
  ['received'], ['queued'], ['dispatched'], ['started'], ['completed', 'failed', 'interrupted']
]

export function queryFeedbackOperationId(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, ingressId: string, stage: QueryFeedbackPayload['stage']): string {
  return 'publication-query-feedback-' + createHash('sha256').update(JSON.stringify([boundary.bindingId, boundary.revision, ingressId, stage])).digest('base64url')
}

/** Retained phases stay readable; new feedback only advances from waiting to delivery. */
export function reconcileQueryFeedback(store: PublicationStore, original: PublicationOperation): void {
  if (!original.queryFeedback) return
  const boundary = { bindingId: original.bindingId, revision: original.bindingRevision }
  const stages = queryStages.flatMap((group, rank) => group.map(stage => ({ rank, operation: store.inspect(queryFeedbackOperationId(boundary, original.queryFeedback!.ingressId, stage)) })))
  const latest = stages.reduce((last, { operation, rank }) => operation ? Math.max(last, rank) : last, -1)
  const confirmed = stages.reduce((last, { operation, rank }) => operation?.state === 'confirmed' && operation.mapping?.reactionId ? Math.max(last, rank) : last, -1)
  const received = stages[0]?.operation
  const clearAll = !!received?.queryReactionClosedBy
  const deliveredWithoutMarker = received?.queryReactionPolicy?.delivered === null &&
    stages.some(({ operation }) => operation?.queryFeedback?.stage === 'dispatched')
  const withdrawals: Array<NonNullable<PublicationOperation['mapping']>> = []
  for (const { operation } of stages) {
    const withdrawal = operation && store.inspect(queryWithdrawalId(operation))
    if (operation?.mapping && withdrawal && withdrawal.state !== 'superseded') withdrawals.push(operation.mapping)
  }
  for (const { rank, operation } of stages) {
    if (!operation) continue
    // A newer fact supersedes an unsent display only; original in-flight effects keep their identity.
    if ((rank < latest || clearAll) && operation.state === 'pending' && (operation.attempt === undefined || operation.receipt?.state === 'not-applied')) {
      const next: PublicationOperation = { ...operation, state: 'superseded' }
      store.database.prepare('UPDATE connector_publication_operation SET operation_json=?,state=? WHERE operation_id=?')
        .run(JSON.stringify(next), next.state, next.operationId)
    }
    if ((!clearAll && !deliveredWithoutMarker && rank >= confirmed) || operation.state !== 'confirmed' || !operation.mapping?.reactionId) continue
    const operationId = queryWithdrawalId(operation), digest = operationId.slice('publication-query-feedback-'.length)
    const withdrawal = store.inspect(operationId)
    // A retained received Get and a new delivered Get can be the same native effect.
    if (!clearAll && !deliveredWithoutMarker && stages.some(value => value.rank === confirmed && value.operation?.state === 'confirmed' &&
        isDeepStrictEqual(value.operation.mapping, operation.mapping))) {
      // An unsent or definitively unapplied old cleanup no longer describes an
      // obsolete marker. Keep its frozen request and receipts; never replay an unknown effect.
      if (withdrawal?.state === 'pending' && (withdrawal.attempt === undefined || withdrawal.receipt?.state === 'not-applied'))
        store.database.prepare('UPDATE connector_publication_operation SET operation_json=?,state=? WHERE operation_id=?')
          .run(JSON.stringify({ ...withdrawal, state: 'superseded' }), 'superseded', withdrawal.operationId)
      continue
    }
    if (withdrawals.some(mapping => isDeepStrictEqual(mapping, operation.mapping))) continue
    if (withdrawal) {
      if (withdrawal.state === 'superseded' && (clearAll || deliveredWithoutMarker)) {
        store.database.prepare("UPDATE connector_publication_operation SET operation_json=?,state='pending' WHERE operation_id=?")
          .run(JSON.stringify({ ...withdrawal, state: 'pending' }), operationId)
        withdrawals.push(operation.mapping)
      }
      continue
    }
    withdrawals.push(operation.mapping)
    const cleanup: PublicationOperation = {
      operationId, projectionId: operation.projectionId, sourceRevision: digest,
      bindingId: operation.bindingId, bindingRevision: operation.bindingRevision,
      reference: operation.reference, target: operation.target, ...(operation.publicationScope ? { publicationScope: operation.publicationScope } : {}),
      payload: operation.payload, queryFeedback: operation.queryFeedback!,
      ...(operation.inputOnlyFeedback ? { inputOnlyFeedback: true as const } : {}),
      effect: 'withdraw', predecessorOperationId: operation.operationId, fragment: { ordinal: 0, count: 1 }, state: 'pending'
    }
    store.database.prepare('INSERT INTO connector_publication_operation (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state) VALUES (?,?,?,?,?,?,?,?)')
      .run(operationId, cleanup.projectionId, digest, 0, cleanup.bindingId, cleanup.bindingRevision, JSON.stringify(cleanup), 'pending')
  }
}

function queryWithdrawalId(operation: PublicationOperation): string {
  return 'publication-query-feedback-' + createHash('sha256').update(JSON.stringify([operation.operationId, 'withdraw'])).digest('base64url')
}

/** These effects use the existing Outbox. No separate input state, retry queue or Runtime. */
export function queueQueryFeedback(store: PublicationStore, boundary: PublicationBoundary, query: ConnectionIngressMessage, stage: 'received' | 'dispatched', directBinding?: import('@agentmux/core/connections').RoomBinding): void {
  // Later direct milestones can only borrow this exact query's original received target.
  const anchor = stage === 'dispatched' ? store.queryReceived(boundary, query.ingressId) : null
  if (anchor?.queryReactionClosedBy) return
  const direct = query.conversationKind === 'direct' ? stage === 'received' ? directBinding : anchor ? {
    bindingId: anchor.bindingId, revision: anchor.bindingRevision, connectionId: anchor.target.connectionId,
    executionHostId: anchor.reference.hostId, agentSessionId: anchor.reference.agentSessionId,
    application: anchor.target.application, externalConversationId: anchor.target.externalConversationId
  } : undefined : undefined
  const target = query.conversationKind === 'group' ? query.group?.target : direct ? {
    bindingId: direct.bindingId, bindingRevision: direct.revision, connectionId: direct.connectionId,
    hostId: direct.executionHostId, agentSessionId: direct.agentSessionId
  } : undefined
  if (query.state === 'refused' || !target || direct && (!isDeepStrictEqual(direct.application, query.application) || direct.externalConversationId !== query.externalConversationId) ||
    !store.publicationMember(boundary, target.bindingId, target.bindingRevision) || target.connectionId !== boundary.connectionId ||
    target.hostId !== boundary.executionHostId || target.agentSessionId !== boundary.agentSessionId ||
    query.connectionId !== boundary.connectionId || query.externalConversationId !== boundary.externalConversationId || !isDeepStrictEqual(query.application, boundary.application)) return
  const operationId = queryFeedbackOperationId(boundary, query.ingressId, stage)
  const projectionId = operationId.slice('publication-'.length)
  if (store.inspect(operationId)) return
  const policy: ConnectionQueryReactions | undefined = stage === 'received'
    ? { clearAfterReply: true, ...store.queryReactionPolicy?.(query.connectionId) } : anchor?.queryReactionPolicy
  const emoji = stage === 'received' ? policy?.waiting : policy?.delivered
  const payload: QueryFeedbackPayload = { kind: 'query-feedback', stage, messageId: query.externalMessageId, ...(typeof emoji === 'string' ? { emoji } : {}) }
  const operation: PublicationOperation = {
    operationId, projectionId, sourceRevision: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
    bindingId: boundary.bindingId, bindingRevision: boundary.revision, reference: { hostId: target.hostId, agentSessionId: target.agentSessionId, source: { kind: 'ingress', ingressId: query.ingressId } },
    target: { connectionId: boundary.connectionId, application: boundary.application, externalConversationId: boundary.externalConversationId },
    publicationScope: boundary.scope.publication, payload, queryFeedback: { stage, ingressId: query.ingressId, messageId: query.externalMessageId },
    ...(stage === 'received' ? { queryReactionPolicy: policy!, ...(policy?.waiting === null && policy.delivered === null ? {} : { queryPending: true as const }) } : {}),
    ...(boundary.inputOnly ? { inputOnlyFeedback: true as const } : {}),
    effect: 'upsert', fragment: { ordinal: 0, count: 1 }, state: emoji === null ? 'superseded' : 'pending'
  }
  store.database.prepare('INSERT INTO connector_publication_operation (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state) VALUES (?,?,?,?,?,?,?,?)')
    .run(operationId, projectionId, operation.sourceRevision, 0, boundary.bindingId, boundary.revision, JSON.stringify(operation), operation.state)
  if (stage === 'dispatched' && emoji === null) reconcileQueryFeedback(store, operation)
}

/** Consumes the original Core window and qualified adoption relation, never rendered reply text. */
export function projectQueryFeedback(store: PublicationStore, boundary: PublicationBoundary, units: readonly ConversationUnit[], authorized?: (query: ConnectionIngressMessage) => boolean): void {
  const records = units.flatMap(unit => unit.records).filter(isCompleteConversationRecord)
  const context = mergeConversationInputAdoptionContexts(units.map(unit => ({ records: unit.records.filter(isCompleteConversationRecord), context: unit.event.inputAdoption })))
  const edges = conversationInputAdoptionEdges(records, context)
  const byInput = store.database.prepare(`SELECT record_json FROM connection_ingress_message
    WHERE json_extract(record_json,'$.input.hostId')=? AND json_extract(record_json,'$.input.agentSessionId')=?
      AND json_extract(record_json,'$.input.expectedRun.runId')=? AND json_extract(record_json,'$.input.messageId')=?`)
  const queryFor = (witness: ConversationInputWitness): ConnectionIngressMessage | undefined => {
    const key = witness.key
    if (key?.kind !== 'message' || witness.record.hostId !== boundary.executionHostId || key.agentSessionId !== boundary.agentSessionId) return
    const row = byInput.get(boundary.executionHostId, key.agentSessionId, key.expectedRun.runId, key.messageId)
    if (!row) return
    const query = JSON.parse(String(row.record_json)) as ConnectionIngressMessage
    return query.state === 'claimed' && (!authorized || authorized(query)) && query.input && conversationInputIdentity(query.input.hostId,
      { kind: 'message', agentSessionId: query.input.agentSessionId, expectedRun: query.input.expectedRun, messageId: query.input.messageId }) === conversationInputIdentity(witness.record.hostId, key) ? query : undefined
  }
  // Captured input may precede native adoption. Recovery can still create the original received effect.
  for (const record of records) {
    if (record.original.kind !== 'captured' || record.original.item.inputRef?.kind !== 'message') continue
    const key = record.original.item.inputRef
    const row = byInput.get(boundary.executionHostId, key.agentSessionId, key.expectedRun.runId, key.messageId)
    if (row) { const query = JSON.parse(String(row.record_json)) as ConnectionIngressMessage; if (query.state === 'claimed' && (!authorized || authorized(query))) queueQueryFeedback(store, boundary, query, 'received') }
  }
  if (!edges.unconfirmed) for (const [key, witnesses] of edges.byKey) {
    if (edges.unconfirmedKeys.has(key) || edges.ambiguous.has(key) || witnesses.length !== 1) continue
    const witness = witnesses[0]!, query = queryFor(witness)
    if (!query) continue
    queueQueryFeedback(store, boundary, query, 'received')
  }
}

/** Same native turn and one qualified original input. Adjacent messages do not supply a relation. */
export function queryForFinalReply(store: PublicationStore, boundary: PublicationBoundary, unit: ConversationUnit): string | undefined {
  if (!unit.event.reference || unit.event.author.kind !== 'agent' || unit.event.inputAdoption?.unconfirmed) return
  const records = unit.records.filter(isCompleteConversationRecord)
  const reply = records.find(record => record.id === unit.event.anchorId)
  if (!reply || reply.original.kind !== 'native' || reply.original.item.kind !== 'assistant-message' ||
      reply.original.item.messagePhase !== 'final' || !reply.original.item.turnId || reply.reference?.source.kind !== 'native') return
  const turn = conversationInputWitnessTurn(reply.reference, reply.original.item.turnId)
  const edges = conversationInputAdoptionEdges(records, unit.event.inputAdoption)
  const related = edges.witnesses.filter(witness => witness.turnId && conversationInputWitnessTurn(witness.record, witness.turnId) === turn)
  if (related.length !== 1) return
  const witness = related[0]!, key = witness.key
  if (key?.kind !== 'message') return
  const identity = conversationInputIdentity(witness.record.hostId, key)
  if (edges.ambiguous.has(identity) || edges.unconfirmedKeys.has(identity) || edges.byKey.get(identity)?.length !== 1) return
  const row = store.database.prepare(`SELECT record_json FROM connection_ingress_message
    WHERE json_extract(record_json,'$.input.hostId')=? AND json_extract(record_json,'$.input.agentSessionId')=?
      AND json_extract(record_json,'$.input.expectedRun.runId')=? AND json_extract(record_json,'$.input.messageId')=?`)
    .get(boundary.executionHostId, boundary.agentSessionId, key.expectedRun.runId, key.messageId)
  if (!row) return
  const query = JSON.parse(String(row.record_json)) as ConnectionIngressMessage
  const anchor = store.queryReceived(boundary, query.ingressId)
  if (query.state === 'claimed' && anchor?.queryReactionPolicy?.clearAfterReply && anchor.queryFeedback?.messageId === query.externalMessageId) return query.ingressId
}

/** Close only after every actual fragment of this exact published response confirms. */
export function closeQueryFeedbackForReply(store: PublicationStore, reply: PublicationOperation): void {
  const source = reply.reference.source
  const ingressId = source.kind === 'mote-chat-reply' ? source.ingressId : reply.replyQueryIngressId
  if (!ingressId) return
  const boundary = { bindingId: reply.bindingId, revision: reply.bindingRevision }
  const anchor = store.inspect(queryFeedbackOperationId(boundary, ingressId, 'received'))
  if (!anchor?.queryReactionPolicy?.clearAfterReply || anchor.queryReactionClosedBy || !isDeepStrictEqual(anchor.target, reply.target) ||
      anchor.reference.hostId !== reply.reference.hostId || anchor.reference.agentSessionId !== reply.reference.agentSessionId) return
  const fragments = store.database.prepare(`SELECT operation_json,state FROM connector_publication_operation WHERE ordinal IN
    (SELECT MAX(ordinal) FROM connector_publication_operation WHERE projection_id=? GROUP BY fragment_ordinal) ORDER BY fragment_ordinal`)
    .all(reply.projectionId)
  if (fragments.length !== reply.fragment.count || !fragments.every((row, ordinal) => {
    const fragment = JSON.parse(String(row.operation_json)) as PublicationOperation
    const reference = fragment.reference.source
    return row.state === 'confirmed' && fragment.effect === 'upsert' && fragment.fragment.ordinal === ordinal &&
      fragment.fragment.count === reply.fragment.count && (reference.kind === 'mote-chat-reply' ? reference.ingressId === ingressId : fragment.replyQueryIngressId === ingressId)
  })) return
  const { queryPending: _pending, ...original } = anchor
  const closed = { ...original, queryReactionClosedBy: reply.operationId }
  store.database.prepare('UPDATE connector_publication_operation SET operation_json=? WHERE operation_id=?').run(JSON.stringify(closed), anchor.operationId)
  reconcileQueryFeedback(store, closed)
}

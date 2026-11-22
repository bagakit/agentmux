import { sameConnectionApplication, type ConnectionIngressMessage } from '@agentmux/core/connections'
import { isCompleteConversationRecord, conversationInputAdoptionEdges, conversationInputIdentity, conversationInputWitnessTurn, type ConversationUnit } from '@agentmux/core/conversation'
import type { PublicationBoundary, PublicationStore } from './publication-store.js'

/** Same native turn and one qualified original input. Adjacent messages do not supply a relation. */
export function originalFinalReply(store: PublicationStore, boundary: PublicationBoundary, unit: ConversationUnit): ConnectionIngressMessage | undefined {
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
  if (key?.kind !== 'message' || witness.record.hostId !== boundary.executionHostId || key.agentSessionId !== boundary.agentSessionId) return
  const identity = conversationInputIdentity(witness.record.hostId, key)
  if (edges.ambiguous.has(identity) || edges.unconfirmedKeys.has(identity) || edges.byKey.get(identity)?.length !== 1) return
  const rows = store.database.prepare(`SELECT record_json FROM connection_ingress_message
    WHERE json_extract(record_json,'$.input.hostId')=? AND json_extract(record_json,'$.input.agentSessionId')=?
      AND json_extract(record_json,'$.input.expectedRun.runId')=? AND json_extract(record_json,'$.input.messageId')=?`)
    .all(boundary.executionHostId, boundary.agentSessionId, key.expectedRun.runId, key.messageId)
  if (rows.length !== 1) return
  const query = JSON.parse(String(rows[0]!.record_json)) as ConnectionIngressMessage
  const input = query.input, author = input?.author
  if (query.state === 'claimed' && input && author &&
      author.connectionId === boundary.connectionId && author.externalConversationId === boundary.externalConversationId &&
      author.externalMessageId === query.externalMessageId && query.externalConversationId === boundary.externalConversationId &&
      sameConnectionApplication(query.application, boundary.application) && store.publicationMember(boundary, author.bindingId, author.bindingRevision)) return query
}

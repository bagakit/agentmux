import { connectionApplicationScope } from '@agentmux/core/connections'
import { AgentMuxError, type AgentMuxAgentCreateInput } from '@agentmux/core'
import { moteChatGroupsEnabled, parseMoteChatConfiguration, parseMoteChatGeneration, parseMoteChatPerson, parseMoteChatResult, type MoteChatConfiguration, type MoteChatGeneration, type MoteChatOperation, type MoteChatPerson, type MoteChatReviewMark } from '@agentmux/core/mote-chat'
import { parseConnectionGrant, parseRoomBinding, type ConnectionActor, type ConnectionApplication, type ConnectionEnrollmentCallContext, type ConnectionGrant, type RoomBinding, type ConnectionIngressMessage, type RoomBindingListInput } from '@agentmux/core/connections'
import type { MoteDialogueIdentity } from '@agentmux/core/mote-dialogue'
import type { MoteDefaultConversation } from '@agentmux/core/mote-preferences'
import type { DatabaseSync } from 'node:sqlite'
import type { MoteChatRepliesInput, MoteGroupPolicy } from '@agentmux/core/mote-chat'

// The generation index, original records and lookup filters must use the same persisted identifiers.
export const chatIdPrefix = {
  mainInput: 'mote-main-input:', mainGrant: 'mote-main-grant:',
  binding: 'mote-chat-binding:', grant: 'mote-chat-grant:'
} as const

/** Prior frozen full launches retain their exact operation. New Host launches use its saved Executor. */
export type MoteChatPreparedLaunch =
  | { executionHostId: string; input: AgentMuxAgentCreateInput; executorRevision?: never }
  | { executionHostId: string; executorRevision: string; input: Pick<AgentMuxAgentCreateInput,
      'providerId' | 'executorId' | 'workspacePath' | 'agentMuxNote' | 'optionalContext'> & {
      agentSessionId: string; createOperationId: string; prompt?: never; injectAgentMuxGuide?: never
    } }
export type MoteChatGenerationRow = {
  sequence: number
  laneKey: string
  connectionId: string
  configurationRevision: number
  authorizedBy: ConnectionEnrollmentCallContext['actor']
  generation: MoteChatGeneration
  prepared: MoteChatPreparedLaunch | null
  dispatched: boolean
  binding: RoomBinding | null
  grant: ConnectionGrant | null
}
export type MoteChatReplySource = Pick<ConnectionIngressMessage, 'ingressId' | 'application' | 'actor' | 'externalConversationId' | 'externalMessageId'> & { input: NonNullable<ConnectionIngressMessage['input']> }
export type MoteChatReplyRecord = { source: MoteChatReplySource; proof: Pick<import('@agentmux/core').AgentInputSubmissionReceipt, 'key' | 'status'>; address?: import('./publication-store.js').PublicationAddress; payloads: Array<Extract<import('./publication-store.js').PublicationPayload, { kind: 'speech' }>> }
export type MoteChatPersonRow = { key: string; spaceId: string; person: MoteChatPerson }
type MoteChatAdmissionSource = { ingressId: string; application: ConnectionApplication; externalMessageId: string; actor: ConnectionActor; externalConversationId: string }
export type MoteChatMainAdmission = MoteChatAdmissionSource & { kind: 'main'; target: MoteChatConfiguration['target']; identity: MoteDialogueIdentity; roleRevision: string; reference: MoteDefaultConversation; binding: RoomBinding; grant: ConnectionGrant }
export type MoteChatAdmission = (MoteChatAdmissionSource & { kind?: never; generationId: string }) | MoteChatMainAdmission
const json = JSON.stringify
// Keep the indexed equality prefix and the keyset query identical. The implicit rowid is the append order.
const replyKeys = ['target.spaceId', 'target.zoneId', 'target.expectedResource.hostId', 'target.expectedResource.workspaceId',
  'target.expectedResource.workspacePath', 'binding.executionHostId', 'binding.agentSessionId'].map(path => `json_extract(result_json,'$.${path}')`)
const replyFilter = "json_extract(result_json,'$.action')='reply'"
function assertPrepared(value: MoteChatPreparedLaunch | null): void {
  if (value === null) return
  const fail = (): never => { throw new AgentMuxError('The original prepared Mote creation is unconfirmed. Retain its record and inspect the same creation.', 'MOTE_CHAT_STORAGE_UNCONFIRMED') }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some(key => !['executionHostId', 'input', 'executorRevision'].includes(key)) || typeof value.executionHostId !== 'string' || !value.executionHostId.trim() ||
    !value.input || typeof value.input !== 'object' || Array.isArray(value.input)) return fail()
  if (value.executorRevision === undefined) {
    if (typeof value.input.injectAgentMuxGuide !== 'boolean') return fail()
  } else if (typeof value.executorRevision !== 'string' || !value.executorRevision.trim() ||
    Object.keys(value.input).some(key => !['agentSessionId', 'createOperationId', 'providerId', 'executorId', 'workspacePath', 'agentMuxNote', 'optionalContext'].includes(key)) ||
    !['agentSessionId', 'createOperationId', 'providerId', 'executorId', 'workspacePath'].every(key => typeof value.input[key as keyof typeof value.input] === 'string' && String(value.input[key as keyof typeof value.input]).trim())) return fail()
}
function generationRow(row: { sequence: unknown; snapshot_json: unknown }): MoteChatGenerationRow {
  const value = JSON.parse(String(row.snapshot_json)) as MoteChatGenerationRow
  assertPrepared(value.prepared)
  return { ...value, sequence: Number(row.sequence), generation: parseMoteChatGeneration(value.generation),
    binding: value.binding === null ? null : parseRoomBinding(value.binding), grant: value.grant === null ? null : parseConnectionGrant(value.grant) }
}

/** The original connector transaction owns all route, count and reservation facts. No input queue. */
export class MoteChatStore {
  constructor(readonly database: DatabaseSync) {
    this.safe(() => database.exec(`
      CREATE TABLE IF NOT EXISTS mote_chat_configuration (space_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, domain TEXT, app_id TEXT, snapshot_json TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS mote_chat_enabled_application ON mote_chat_configuration(domain,app_id) WHERE enabled=1;
      CREATE TABLE IF NOT EXISTS mote_chat_operation (operation_id TEXT PRIMARY KEY, intent_json TEXT NOT NULL, result_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS mote_chat_configuration_authority ON mote_chat_operation(json_extract(result_json,'$.configuration.target.spaceId'),json_extract(result_json,'$.configuration.revision')) WHERE json_extract(result_json,'$.action')='configure';
      CREATE TABLE IF NOT EXISTS mote_chat_person (person_key TEXT PRIMARY KEY, space_id TEXT NOT NULL, snapshot_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS mote_chat_person_space ON mote_chat_person(space_id,person_key);
      CREATE TABLE IF NOT EXISTS mote_chat_generation (sequence INTEGER PRIMARY KEY AUTOINCREMENT, generation_id TEXT NOT NULL UNIQUE, lane_key TEXT NOT NULL, space_id TEXT NOT NULL, session_id TEXT NOT NULL UNIQUE, binding_id TEXT NOT NULL UNIQUE, grant_id TEXT NOT NULL UNIQUE, snapshot_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS mote_chat_generation_lane ON mote_chat_generation(lane_key,sequence DESC);
      CREATE INDEX IF NOT EXISTS mote_chat_generation_space ON mote_chat_generation(space_id,sequence DESC);
      CREATE INDEX IF NOT EXISTS mote_chat_generation_scoped_audience ON mote_chat_generation(space_id,json_extract(snapshot_json,'$.generation.application.domain'),json_extract(snapshot_json,'$.generation.application.appId'),json_extract(snapshot_json,'$.generation.application.issuer'),json_extract(snapshot_json,'$.generation.externalConversationId'),sequence DESC);
      CREATE INDEX IF NOT EXISTS mote_chat_generation_scoped_native_audience ON mote_chat_generation(json_extract(snapshot_json,'$.generation.application.domain'),json_extract(snapshot_json,'$.generation.application.appId'),json_extract(snapshot_json,'$.generation.application.issuer'),json_extract(snapshot_json,'$.generation.externalConversationId'));
      DROP INDEX IF EXISTS mote_chat_generation_audience;
      DROP INDEX IF EXISTS mote_chat_generation_native_audience;
      CREATE INDEX IF NOT EXISTS mote_chat_generation_connection ON mote_chat_generation(json_extract(snapshot_json,'$.connectionId'),sequence);
      CREATE TABLE IF NOT EXISTS mote_chat_admission (domain TEXT NOT NULL, app_id TEXT NOT NULL, message_id TEXT NOT NULL, ingress_id TEXT NOT NULL UNIQUE, snapshot_json TEXT NOT NULL, PRIMARY KEY(domain,app_id,message_id));
      CREATE UNIQUE INDEX IF NOT EXISTS mote_chat_main_binding ON mote_chat_admission(json_extract(snapshot_json,'$.binding.bindingId')) WHERE json_extract(snapshot_json,'$.kind')='main';
      CREATE UNIQUE INDEX IF NOT EXISTS mote_chat_main_grant ON mote_chat_admission(json_extract(snapshot_json,'$.grant.grantId')) WHERE json_extract(snapshot_json,'$.kind')='main';
      CREATE TABLE IF NOT EXISTS mote_chat_reply (operation_id TEXT PRIMARY KEY, snapshot_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS mote_chat_reply_ingress ON mote_chat_reply(json_extract(snapshot_json,'$.source.ingressId'));
      CREATE TABLE IF NOT EXISTS mote_chat_review (space_id TEXT PRIMARY KEY, snapshot_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mote_chat_group_policy (lane_key TEXT NOT NULL, revision INTEGER NOT NULL, operation_id TEXT NOT NULL UNIQUE, intent_json TEXT NOT NULL, snapshot_json TEXT NOT NULL, PRIMARY KEY(lane_key,revision));
    `))
    // Optional history lookup must not disable intake, sending or diagnosis. Its reader requires the index.
    try { database.exec(`CREATE INDEX IF NOT EXISTS mote_chat_reply_session ON mote_chat_operation(${replyKeys.join(',')}) WHERE ${replyFilter}`) }
    catch { /* A missing index fails only the bounded history query. The next owner open retries installation. */ }
  }
  groupPolicy(key: string): MoteGroupPolicy | null {
    return this.safe(() => {
      const row = this.database.prepare('SELECT snapshot_json FROM mote_chat_group_policy WHERE lane_key=? ORDER BY revision DESC LIMIT 1').get(key)
      return row ? parseMoteChatResult('space.mote.chat.group-policy', JSON.parse(String(row.snapshot_json))) : null
    })
  }
  groupPolicyOperation(id: string): { intent: string; policy: MoteGroupPolicy } | null {
    return this.safe(() => {
      const row = this.database.prepare('SELECT intent_json,snapshot_json FROM mote_chat_group_policy WHERE operation_id=?').get(id)
      return row ? { intent: String(row.intent_json), policy: parseMoteChatResult('space.mote.chat.group-policy', JSON.parse(String(row.snapshot_json))) } : null
    })
  }
  saveGroupPolicy(key: string, intent: string, policy: MoteGroupPolicy): void {
    this.database.prepare('INSERT INTO mote_chat_group_policy(lane_key,revision,operation_id,intent_json,snapshot_json) VALUES(?,?,?,?,?)')
      .run(key, policy.revision, policy.operationId, intent, json(policy))
  }
  reviewMark(spaceId: string): MoteChatReviewMark | null {
    return this.safe(() => {
      const row = this.database.prepare('SELECT snapshot_json FROM mote_chat_review WHERE space_id=?').get(spaceId)
      return row ? parseMoteChatResult('space.mote.chat.review', { reviewed: JSON.parse(String(row.snapshot_json)) }).reviewed : null
    })
  }
  saveReviewMark(spaceId: string, mark: MoteChatReviewMark): void {
    this.database.prepare('INSERT INTO mote_chat_review(space_id,snapshot_json) VALUES(?,?) ON CONFLICT(space_id) DO UPDATE SET snapshot_json=excluded.snapshot_json').run(spaceId, json(mark))
  }
  safe<T>(read: () => T): T {
    try { return read() } catch (error) {
      if (error instanceof AgentMuxError) throw error
      throw new AgentMuxError('Mote chat storage is unconfirmed. Keep the original message and operation; inspect them on the same Host. Existing Agents remain available.', 'MOTE_CHAT_STORAGE_UNCONFIRMED')
    }
  }
  transaction<T>(run: () => T): T {
    return this.safe(() => {
      this.database.exec('BEGIN IMMEDIATE')
      try { const value = run(); this.database.exec('COMMIT'); return value }
      catch (error) { try { this.database.exec('ROLLBACK') } catch { /* Unknown commit retains original operation and intake IDs. */ }; throw error }
    })
  }
  configuration(spaceId: string): MoteChatConfiguration | null {
    return this.safe(() => { const row = this.database.prepare('SELECT snapshot_json FROM mote_chat_configuration WHERE space_id=?').get(spaceId); return row ? parseMoteChatConfiguration(JSON.parse(String(row.snapshot_json))) : null })
  }
  route(application: ConnectionApplication, kind: 'direct' | 'group' | 'either' = 'direct'): MoteChatConfiguration | null {
    return this.safe(() => {
      const row = this.database.prepare('SELECT snapshot_json FROM mote_chat_configuration WHERE enabled=1 AND domain=? AND app_id=?').get(connectionApplicationScope(application), application.appId)
      if (!row) return null
      const configuration = parseMoteChatConfiguration(JSON.parse(String(row.snapshot_json)))
      return kind === 'either' || (kind === 'group' ? moteChatGroupsEnabled(configuration.values) : configuration.values.enabled) ? configuration : null
    })
  }
  saveConfiguration(c: MoteChatConfiguration): void {
    const app = c.values.connection?.application
    this.database.prepare('INSERT INTO mote_chat_configuration(space_id,enabled,domain,app_id,snapshot_json) VALUES(?,?,?,?,?) ON CONFLICT(space_id) DO UPDATE SET enabled=excluded.enabled,domain=excluded.domain,app_id=excluded.app_id,snapshot_json=excluded.snapshot_json').run(c.target.spaceId, Number(c.values.enabled || moteChatGroupsEnabled(c.values)), app ? connectionApplicationScope(app) : null, app?.appId ?? null, json(c))
  }
  operation(operationId: string): { intent: string; operation: MoteChatOperation } | null {
    return this.safe(() => { const row = this.database.prepare('SELECT intent_json,result_json FROM mote_chat_operation WHERE operation_id=?').get(operationId); return row ? { intent: String(row.intent_json), operation: parseMoteChatResult('space.mote.chat.inspect', { configuration: null, operation: JSON.parse(String(row.result_json)) }).operation! } : null })
  }
  reply(operationId: string): MoteChatReplyRecord | null {
    return this.safe(() => { const row = this.database.prepare('SELECT snapshot_json FROM mote_chat_reply WHERE operation_id=?').get(operationId); return row ? JSON.parse(String(row.snapshot_json)) : null })
  }
  replies({ target, executionHostId, agentSessionId, limit = 20 }: MoteChatRepliesInput, before: number) {
    return this.safe(() => {
      const resource = target.expectedResource
      const rows = this.database.prepare(`SELECT rowid, operation_id FROM mote_chat_operation INDEXED BY mote_chat_reply_session
        WHERE ${replyFilter} AND ${replyKeys.join('=? AND ')}=? AND rowid<? ORDER BY rowid DESC LIMIT ?`)
        .all(target.spaceId, target.zoneId, resource.hostId, resource.workspaceId, resource.workspacePath, executionHostId, agentSessionId, before, limit + 1)
      return { operations: rows.slice(0, limit).map(row => String(row.operation_id)), next: rows.length > limit ? Number(rows[limit - 1]!.rowid) : null }
    })
  }
  latestReplyOperation(ingressId: string): Extract<MoteChatOperation, { action: 'reply' }> | null {
    return this.safe(() => {
      const row = this.database.prepare(`SELECT reply.operation_id, operation.result_json FROM mote_chat_reply AS reply
        LEFT JOIN mote_chat_operation AS operation ON operation.operation_id=reply.operation_id
        WHERE json_extract(reply.snapshot_json,'$.source.ingressId')=? ORDER BY reply.rowid DESC LIMIT 1`).get(ingressId)
      if (!row) return null
      const { operation } = parseMoteChatResult('space.mote.chat.inspect', {
        configuration: null, operation: JSON.parse(String(row.result_json))
      }, { operationId: String(row.operation_id) })
      if (operation?.action !== 'reply' || operation.ingressId !== ingressId) throw Error('The original reply operation is unconfirmed.')
      return operation
    })
  }
  saveReply(operationId: string, record: MoteChatReplyRecord): void {
    this.database.prepare('INSERT INTO mote_chat_reply(operation_id,snapshot_json) VALUES(?,?)').run(operationId, json(record))
  }
  saveOperation(intent: string, operation: MoteChatOperation): void {
    this.database.prepare('INSERT INTO mote_chat_operation(operation_id,intent_json,result_json) VALUES(?,?,?)').run(operation.operationId, intent, json(operation))
  }
  configurationAuthority(configuration: MoteChatConfiguration): ConnectionEnrollmentCallContext['actor'] | null {
    return this.safe(() => {
      const row = this.database.prepare("SELECT intent_json FROM mote_chat_operation WHERE json_extract(result_json,'$.action')='configure' AND json_extract(result_json,'$.configuration.target.spaceId')=? AND json_extract(result_json,'$.configuration.revision')=? LIMIT 1").get(configuration.target.spaceId, configuration.revision)
      return row ? JSON.parse(String(row.intent_json)).actor : null
    })
  }
  person(key: string): MoteChatPersonRow | null {
    return this.safe(() => { const row = this.database.prepare('SELECT space_id,snapshot_json FROM mote_chat_person WHERE person_key=?').get(key); return row ? { key, spaceId: String(row.space_id), person: parseMoteChatPerson(JSON.parse(String(row.snapshot_json))) } : null })
  }
  savePerson(row: MoteChatPersonRow): void {
    this.database.prepare('INSERT INTO mote_chat_person(person_key,space_id,snapshot_json) VALUES(?,?,?) ON CONFLICT(person_key) DO UPDATE SET snapshot_json=excluded.snapshot_json').run(row.key, row.spaceId, json(row.person))
  }
  people(spaceId: string, after: string, limit: number): MoteChatPersonRow[] {
    return this.safe(() => this.database.prepare('SELECT person_key,snapshot_json FROM mote_chat_person WHERE space_id=? AND person_key>? ORDER BY person_key LIMIT ?').all(spaceId, after, limit).map(row => ({ key: String(row.person_key), spaceId, person: parseMoteChatPerson(JSON.parse(String(row.snapshot_json))) })))
  }
  generation(generationId: string): MoteChatGenerationRow | null { return this.findGeneration('generation_id', generationId) }
  generationBySession(id: string): MoteChatGenerationRow | null { return this.findGeneration('session_id', id) }
  generationByBinding(id: string): MoteChatGenerationRow | null { return this.findGeneration('binding_id', id) }
  generationByGrant(id: string): MoteChatGenerationRow | null { return this.findGeneration('grant_id', id) }
  private findGeneration(column: 'generation_id' | 'session_id' | 'binding_id' | 'grant_id', id: string): MoteChatGenerationRow | null {
    return this.safe(() => { const row = this.database.prepare(`SELECT sequence,snapshot_json FROM mote_chat_generation WHERE ${column}=?`).get(id); return row ? generationRow(row as { sequence: unknown; snapshot_json: unknown }) : null })
  }
  latest(laneKey: string): MoteChatGenerationRow | null {
    return this.safe(() => { const row = this.database.prepare('SELECT sequence,snapshot_json FROM mote_chat_generation WHERE lane_key=? ORDER BY sequence DESC LIMIT 1').get(laneKey); return row ? generationRow(row as { sequence: unknown; snapshot_json: unknown }) : null })
  }
  latestAudience(spaceId: string, application: ConnectionApplication, externalConversationId: string): MoteChatGenerationRow | null {
    return this.safe(() => {
      const row = this.database.prepare("SELECT sequence,snapshot_json FROM mote_chat_generation WHERE space_id=? AND json_extract(snapshot_json,'$.generation.application.domain')=? AND json_extract(snapshot_json,'$.generation.application.appId')=? AND json_extract(snapshot_json,'$.generation.application.issuer') IS ? AND json_extract(snapshot_json,'$.generation.externalConversationId')=? ORDER BY sequence DESC LIMIT 1").get(spaceId, application.domain, application.appId, application.issuer ?? null, externalConversationId)
      return row ? generationRow(row as { sequence: unknown; snapshot_json: unknown }) : null
    })
  }
  knowsAudience(application: ConnectionApplication, externalConversationId: string): boolean {
    return this.safe(() => !!this.database.prepare("SELECT 1 FROM mote_chat_generation WHERE json_extract(snapshot_json,'$.generation.application.domain')=? AND json_extract(snapshot_json,'$.generation.application.appId')=? AND json_extract(snapshot_json,'$.generation.application.issuer') IS ? AND json_extract(snapshot_json,'$.generation.externalConversationId')=? AND json_extract(snapshot_json,'$.generation.conversationKind') IS NULL LIMIT 1").get(application.domain, application.appId, application.issuer ?? null, externalConversationId))
  }
  generations(spaceId: string, before: number, limit: number, laneKey?: string, actor?: ConnectionActor, conversationKind?: 'group'): MoteChatGenerationRow[] {
    const kind = "json_extract(g.snapshot_json,'$.generation.conversationKind')"
    const source = conversationKind === 'group'
      ? ` AND ${kind}='group'` + (laneKey === undefined ? ' AND NOT EXISTS (SELECT 1 FROM mote_chat_generation newer WHERE newer.lane_key=g.lane_key AND newer.sequence>g.sequence)' : '')
      : ` AND ${kind} IS NULL`
    return this.safe(() => this.database.prepare('SELECT sequence,snapshot_json FROM mote_chat_generation g WHERE space_id=? AND sequence<?' + source + (laneKey === undefined ? '' : ' AND lane_key=?') + (actor === undefined ? '' : " AND json_extract(snapshot_json,'$.generation.actor')=?") + ' ORDER BY sequence DESC LIMIT ?')
      .all(spaceId, before, ...(laneKey === undefined ? [] : [laneKey]), ...(actor === undefined ? [] : [json(actor)]), limit).map(row => generationRow(row as { sequence: unknown; snapshot_json: unknown })))
  }
  bindingIds(agentSessionId?: string): string[] {
    // A generation reserves its ID before creation. Only ready rows can have bindings.
    // Keep malformed rows visible to the per-item reader so it can report partial discovery.
    return this.safe(() => this.database.prepare('SELECT binding_id FROM mote_chat_generation WHERE binding_id IS NOT NULL' +
      (agentSessionId ? ' AND session_id=?' : '') +
      " AND CASE WHEN json_valid(snapshot_json) THEN json_extract(snapshot_json,'$.generation.phase')='ready' ELSE 1 END ORDER BY sequence").all(...(agentSessionId ? [agentSessionId] : [])).map(row => String(row.binding_id)))
  }
  allBindings(input: RoomBindingListInput = {}): MoteChatGenerationRow[] {
    const entries = Object.entries(input).filter(([, value]) => value !== undefined), columns = { connectionId: "json_extract(snapshot_json,'$.connectionId')", executionHostId: "json_extract(snapshot_json,'$.generation.executionHostId')", agentSessionId: 'session_id' } as const
    return this.safe(() => this.database.prepare("SELECT sequence,snapshot_json FROM mote_chat_generation WHERE json_extract(snapshot_json,'$.generation.phase')='ready'" + entries.map(([key]) => ` AND ${columns[key as keyof typeof columns]}=?`).join('') + ' ORDER BY sequence')
      .all(...entries.map(([, value]) => value!)).map(row => generationRow(row as { sequence: unknown; snapshot_json: unknown })))
  }
  insertGeneration(row: MoteChatGenerationRow): MoteChatGenerationRow {
    const id = row.generation.generationId
    const saved = this.database.prepare('INSERT INTO mote_chat_generation(generation_id,lane_key,space_id,session_id,binding_id,grant_id,snapshot_json) VALUES(?,?,?,?,?,?,?)').run(id, row.laneKey, row.generation.target.spaceId, row.generation.agentSessionId, `${chatIdPrefix.binding}${id}`, `${chatIdPrefix.grant}${id}`, json(row))
    return { ...row, sequence: Number(saved.lastInsertRowid) }
  }
  saveGeneration(row: MoteChatGenerationRow): void { assertPrepared(row.prepared); this.database.prepare('UPDATE mote_chat_generation SET snapshot_json=? WHERE generation_id=?').run(json(row), row.generation.generationId) }
  admission(application: ConnectionApplication, messageId: string): MoteChatAdmission | null {
    return this.safe(() => { const row = this.database.prepare('SELECT snapshot_json FROM mote_chat_admission WHERE domain=? AND app_id=? AND message_id=?').get(connectionApplicationScope(application), application.appId, messageId); return row ? JSON.parse(String(row.snapshot_json)) : null })
  }
  admissionByIngress(ingressId: string): MoteChatAdmission | null {
    return this.safe(() => { const row = this.database.prepare('SELECT snapshot_json FROM mote_chat_admission WHERE ingress_id=?').get(ingressId); return row ? JSON.parse(String(row.snapshot_json)) : null })
  }
  mainAdmission(id: string, selector: 'binding' | 'grant'): MoteChatMainAdmission | null {
    return this.safe(() => {
      const column = selector === 'binding' ? "$.binding.bindingId" : "$.grant.grantId"
      const row = this.database.prepare(`SELECT snapshot_json FROM mote_chat_admission WHERE json_extract(snapshot_json,'$.kind')='main' AND json_extract(snapshot_json,'${column}')=?`).get(id)
      if (!row) return null
      const value = JSON.parse(String(row.snapshot_json)) as MoteChatMainAdmission
      return { ...value, binding: parseRoomBinding(value.binding), grant: parseConnectionGrant(value.grant) }
    })
  }
  saveAdmission(a: MoteChatAdmission): void {
    this.database.prepare('INSERT INTO mote_chat_admission(domain,app_id,message_id,ingress_id,snapshot_json) VALUES(?,?,?,?,?)').run(connectionApplicationScope(a.application), a.application.appId, a.externalMessageId, a.ingressId, json(a))
  }
}

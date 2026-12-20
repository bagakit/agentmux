import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, formatAmuxObjectLink, mintObjectId, parseAmuxObjectLink, parseContextSource,
  type UserContextParamsMap, type UserContextResultMap } from '@agentmux/core'
import { visibility } from './signals.js'
import { sourceKey } from './sources.js'

export function unavailableLink(): never {
  throw new AgentMuxError('Open the original personal archive and select a current saved conversation or message.', 'CONTROL_UNAVAILABLE')
}

// Edits and promotion from private to shared history can replace the sequence.
// Resolve only the current original in this exact source, never an archived body.
function currentMessage(db: DatabaseSync, key: string, id: string) {
  const { table } = visibility(undefined, true)
  const [row, duplicate] = db.prepare(`SELECT seq, json_extract(data,'$.id') AS id, json_extract(data,'$.deleted') AS withdrawn
    FROM ${table} WHERE source=? AND native=? LIMIT 2`).all(key, id)
  if (duplicate || row?.id !== id || row.withdrawn || typeof row.seq !== 'number') unavailableLink()
  return { sequence: row.seq, id }
}

// The owner holds one immediate transaction for validation, allocation and quota admission.
export function linkPersonal(db: DatabaseSync, { source, message }: UserContextParamsMap['context.link']) {
  const key = sourceKey(source)
  if (!db.prepare('SELECT 1 FROM personal_sources WHERE source=?').get(key)) unavailableLink()
  if (message && currentMessage(db, key, message.id).sequence !== message.sequence) unavailableLink()
  db.exec(`CREATE TABLE IF NOT EXISTS personal_chat_links (
    source TEXT PRIMARY KEY REFERENCES personal_sources(source) ON DELETE CASCADE, chat TEXT NOT NULL UNIQUE
  ) WITHOUT ROWID`)
  const prior = db.prepare('SELECT chat FROM personal_chat_links WHERE source=?').get(key)
  const chatId = prior ? String(prior.chat) : mintObjectId()
  if (!prior) db.prepare('INSERT INTO personal_chat_links(source,chat) VALUES(?,?)').run(key, chatId)
  if (!message) return { url: formatAmuxObjectLink({ kind: 'human-chat', chatId }) }
  db.exec(`CREATE TABLE IF NOT EXISTS personal_message_links (
    chat TEXT NOT NULL REFERENCES personal_chat_links(chat) ON DELETE CASCADE,
    native TEXT NOT NULL, message TEXT NOT NULL UNIQUE, PRIMARY KEY(chat,native)
  ) WITHOUT ROWID`)
  const saved = db.prepare('SELECT message FROM personal_message_links WHERE chat=? AND native=?').get(chatId, message.id)
  const messageId = saved ? String(saved.message) : mintObjectId()
  if (!saved) db.prepare('INSERT INTO personal_message_links(chat,native,message) VALUES(?,?,?)').run(chatId, message.id, messageId)
  return { url: formatAmuxObjectLink({ kind: 'human-chat', chatId, messageId }) }
}

export function resolvePersonalLink(db: DatabaseSync, { url }: UserContextParamsMap['context.resolve-link']): UserContextResultMap['context.resolve-link'] {
  const target = parseAmuxObjectLink(url)
  if (target.kind !== 'human-chat') unavailableLink()
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
  if (!exists.get('personal_chat_links')) unavailableLink()
  const row = db.prepare('SELECT source FROM personal_chat_links JOIN personal_sources USING(source) WHERE chat=?').get(target.chatId)
  if (typeof row?.source !== 'string') unavailableLink()
  const source = parseContextSource(JSON.parse(row.source))
  if (sourceKey(source) !== row.source) unavailableLink()
  if (!target.messageId) return { source }
  if (!exists.get('personal_message_links')) unavailableLink()
  const match = db.prepare('SELECT native FROM personal_message_links WHERE chat=? AND message=?').get(target.chatId, target.messageId)
  if (typeof match?.native !== 'string') unavailableLink()
  return { source, message: currentMessage(db, row.source, match.native) }
}

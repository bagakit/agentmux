import { AgentMuxError } from './errors.js'
import { deriveObjectId, isObjectId } from './object-id.js'
import type { AgentMuxRpcClient } from './public-rpc-client.js'
import { parseTopicKnowledgeResource, parseTopicParams, type TopicKnowledge, type TopicKnowledgeResource } from './public-rpc-topics.js'
import { rpcRecord } from './rpc-data.js'
import { isSurveySiteNotesPreference, SURVEY_SITE_NOTES_KEY } from './survey-site-notes.js'

type Client = Pick<AgentMuxRpcClient, 'call'>
export type SiteNoteTarget = {
  hostname: string
  topicId: string
  expectedResource: TopicKnowledgeResource | null
  expectedRevision: string | null
}
export type SiteNoteWrite = { target: SiteNoteTarget; content: string }
type SiteNote = { target: SiteNoteTarget; entry: TopicKnowledge | null }

function invalid(): never {
  throw new AgentMuxError('Use the exact HTTP(S) hostname from the current page, without a URL, port, login, path or query.', 'INVALID_CONTROL_REQUEST')
}

/** Only the host crosses the knowledge boundary. Never group sibling hosts by registrable domain. */
export function siteNoteHostname(value: unknown): string {
  if (typeof value !== 'string' || !value || /[\s\x00-\x1f\x7f/\\@%?#]/u.test(value) ||
      value.includes(':') && !(value.startsWith('[') && value.endsWith(']'))) invalid()
  let name: string
  try { name = new URL('https://' + value).hostname.replace(/\.$/u, '') }
  catch { return invalid() }
  if (name.length > 253 || name.split('.').some(label => !label || label.length > 63)) invalid()
  return name
}

const personalTopic = () => deriveObjectId('survey-site-notes', 'personal')
const noteId = (hostname: string) => deriveObjectId('survey-site-note', hostname)

async function destination(client: Client) {
  const { entries } = await client.call('settings.inspect', { target: SURVEY_SITE_NOTES_KEY })
  const value = entries.find(entry => entry.key === SURVEY_SITE_NOTES_KEY)?.value
  if (!isSurveySiteNotesPreference(value)) throw new AgentMuxError('The personal site notes setting is unknown.', 'CONTROL_PROTOCOL_ERROR')
  if (value === 'off') return null
  return { topicId: value === 'personal' ? personalTopic() : value, personal: value === 'personal' }
}

async function observe(client: Client, topicId: string, hostname: string, expectedResource?: TopicKnowledgeResource | null): Promise<SiteNote> {
  const { entry, resource } = await client.call('topic.knowledge.read', {
    topicId, entryId: noteId(hostname), ordinaryTopic: true, ...(expectedResource ? { expectedResource } : {})
  })
  if (entry && entry.scope !== hostname)
    throw new AgentMuxError('This entry belongs to a different scope. Inspect the original Topic before editing.', 'TOPIC_SCOPE_UNCONFIRMED')
  return { entry, target: { hostname, topicId, expectedRevision: entry?.revision ?? null, expectedResource: resource ?? null } }
}

function missingTopic(): never {
  throw new AgentMuxError('The chosen Survey Topic is missing. Restore it or select another existing Topic.', 'TOPIC_NOT_FOUND')
}

export async function readSiteNote(client: Client, host: string) {
  const hostname = siteNoteHostname(host)
  const selected = await destination(client)
  if (!selected) return { status: 'disabled' as const }
  const note = await observe(client, selected.topicId, hostname)
  if (!note.target.expectedResource && !selected.personal) missingTopic()
  return { status: note.entry ? 'found' as const : 'missing' as const, ...note }
}

function authored(target: SiteNoteTarget, content: string, current: TopicKnowledge | null) {
  const { topicId, hostname, expectedRevision } = target
  return {
    topicId, entryId: noteId(hostname), expectedRevision, scope: hostname, content,
    title: current?.title ?? (hostname.length <= 120 ? hostname : hostname.slice(0, 119) + '…'),
    form: current?.form ?? 'derived', certainty: current?.certainty ?? 'fact', sources: current?.sources ?? []
  }
}

export function parseSiteNoteWrite(input: unknown): SiteNoteWrite {
  const { target, content } = rpcRecord(input, ['target', 'content'])
  const { hostname, topicId, expectedResource, expectedRevision } = rpcRecord(target, ['hostname', 'topicId', 'expectedResource', 'expectedRevision'])
  if (!isObjectId(topicId) || typeof content !== 'string' || !content.trim() ||
      expectedRevision !== null && (typeof expectedRevision !== 'string' || !expectedResource))
    throw new AgentMuxError('Provide the original site note target and nonempty Markdown.', 'INVALID_CONTROL_REQUEST')
  const original = { hostname: siteNoteHostname(hostname), topicId, expectedRevision,
    expectedResource: expectedResource === null ? null : parseTopicKnowledgeResource(expectedResource) }
  // Validate content and revision against the real knowledge contract before lazy creation.
  parseTopicParams('topic.knowledge.write', authored(original, content, null))
  return { target: original, content }
}

/** No background writes. The same original client performs preference, identity and revision checks. */
export async function writeSiteNote(client: Client, input: SiteNoteWrite) {
  const { target, content } = parseSiteNoteWrite(input)
  const { hostname, topicId, expectedResource } = target
  const selected = await destination(client)
  if (selected?.topicId !== topicId)
    throw new AgentMuxError('The site notes destination changed or is disabled. Read the current target before saving.', 'TOPIC_SCOPE_UNCONFIRMED')
  let current = await observe(client, topicId, hostname, expectedResource)
  if (!expectedResource && !selected.personal && current.target.expectedResource)
    throw new AgentMuxError('Read the selected Topic before writing a site note.', 'TOPIC_SCOPE_UNCONFIRMED')
  if (!current.target.expectedResource) {
    if (!selected.personal || expectedResource) missingTopic()
    await client.call('topic.create', { topicId, title: 'Survey' })
    current = await observe(client, topicId, hostname)
  }
  const resource = current.target.expectedResource
  if (!resource) missingTopic()
  if (current.target.expectedRevision !== target.expectedRevision)
    throw new AgentMuxError('This site note changed. Read the current entry and merge the new evidence before saving.', 'TOPIC_CONTENT_CONFLICT')
  if (current.entry?.content === content) return { status: 'unchanged' as const, ...current }
  const { entry } = await client.call('topic.knowledge.write', {
    ...authored(target, content, current.entry), expectedResource: resource, ordinaryTopic: true
  })
  if (entry.content !== content || entry.scope !== hostname)
    throw new AgentMuxError('Site note contents are unconfirmed. Read the original entry before deciding.', 'TOPIC_SAVE_UNCONFIRMED')
  return { status: 'saved' as const, target: { hostname, topicId, expectedResource: resource, expectedRevision: entry.revision }, entry }
}

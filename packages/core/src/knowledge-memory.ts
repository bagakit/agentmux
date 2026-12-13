import { AgentMuxError } from './errors.js'
import { correctKnowledge, observeKnowledgeFile, parseKnowledgeCorrection, publishKnowledgeFile, sameKnowledgeZone,
  type KnowledgeEdit, type KnowledgeObservation } from './knowledge-correction.js'
import { isNoteMarkdownPath } from './note-format-metadata.js'
import { fileUploadRevision, parseFileReadResource, type FileReadResource } from './public-rpc-files.js'
import type { AgentMuxRpcClient } from './public-rpc-client.js'
import { rpcRecord, rpcString } from './rpc-data.js'

type Client = Pick<AgentMuxRpcClient, 'call'>
type Kind = 'replace' | 'withdraw' | 'reinstate'
type SubjectScope = { kind: 'project' | 'mote' | 'topic' | 'session'; id: string; key: string }
type Address = { index: FileReadResource; scopeRef: string | SubjectScope; spaceId?: string }
export type MemoryRequest = Address & (
  | { action: 'inspect'; includeContent?: boolean | 'entry' }
  | { action: 'begin'; kind: Kind; sourceRef: string; path: string; indexRevision: string; previousLine: string | null; previousTicket?: string; keepLines?: string[] }
  | { action: 'finish'; ticket: string; draft: KnowledgeEdit | null; preserve?: { scopeRef: string; text: string }[] }
)
export type MemoryResult = {
  scopeRef: string; ticket?: string; kind?: Kind; path?: string; indexRevision?: string
  status: 'pending' | 'omitted' | 'current' | 'withdrawn' | 'stale' | 'untracked' | 'conflict' | 'partial' | 'unknown'
  recall: 'hold' | 'withdrawn' | 'current'; entryRevision?: string; content?: string; code?: string
  entry?: KnowledgeObservation; index?: KnowledgeObservation
}

type Marker = { scope: string; path: string; ticket: string; kind: Kind; source: string; target: string; omitted: boolean; revision: string | null }
const prefix = '<!-- amux-memory:v1 '
const hash = (value: unknown) => fileUploadRevision(new TextEncoder().encode(JSON.stringify(value)))
const fail = (message: string): never => { throw new AgentMuxError(message, 'INVALID_CONTROL_REQUEST') }
const digest = (v: unknown) => typeof v === 'string' && /^sha256:[a-f0-9]{64}$/u.test(v) ? v : fail('Expected an exact revision or ticket.')
const scope = (v: unknown) => typeof v === 'string' && /^[\p{L}\p{N}_.:-]{1,120}$/u.test(v) ? v : fail('Use a stable scope key, not a private description.')

// Resolve the caller's exact identity to a portable v1 key. Display names and
// pronouns are evidence for the caller to check, never a second identity store.
function scopeKey(input: unknown): string {
  if (typeof input === 'string') return scope(input)
  const { kind, id, key } = rpcRecord(input, ['kind', 'id', 'key'])
  if (kind !== 'project' && kind !== 'mote' && kind !== 'topic' && kind !== 'session')
    return fail('Use the original subject kind.')
  const subject = rpcString(id, 'Original subject ID')
  if (!subject.trim() || subject !== subject.trim()) return fail('Use the exact original subject ID.')
  const fingerprint = hash([kind, subject]).slice('sha256:'.length, 'sha256:'.length + 24)
  return scope(kind + ':' + fingerprint + ':' + scope(key))
}
function pathOf(v: unknown) {
  const path = rpcString(v, 'Relative Markdown path')
  if (!/\.md$/iu.test(path) || isNoteMarkdownPath(path) || /^memory\.md$/iu.test(path) ||
      /[<>\\\u0000-\u001f\u007f]/u.test(path) || path.split('/').some(p => !p || p === '.' || p === '..')) return fail('Choose a different ordinary Markdown file inside this Zone.')
  return path
}
function kindOf(v: unknown): Kind {
  if (v !== 'replace' && v !== 'withdraw' && v !== 'reinstate') return fail('Declare a lasting replacement, withdrawal or explicit reinstatement.')
  return v
}
function targetKey(index: FileReadResource, path: string, spaceId?: string) {
  return hash([spaceId, index.hostId, index.workspaceId, index.workspacePath, index.zoneId, index.zonePath, index.logicalDirectory, index.path, path])
}
function original(index: FileReadResource, path: string) {
  return { ...index, path: index.path.slice(0, -'MEMORY.md'.length) + path }
}
function line(m: Marker) {
  const label = m.kind === 'withdraw' ? 'withdrawn' : !m.revision ? (m.omitted ? 'omitted' : 'pending') : 'check before use'
  const route = m.revision && m.kind !== 'withdraw' ? '[' + m.scope + '](<' + m.path + '>)' : m.scope
  return '- ' + route + ' (' + label + ') ' + prefix + JSON.stringify(m) + ' -->'
}
function markers(rows: readonly string[]) {
  const entries = new Map<string, Marker>()
  for (const row of rows) {
    const at = row.indexOf('<!-- amux-memory:')
    if (at < 0) continue
    if (!row.startsWith(prefix, at) || !row.endsWith(' -->')) fail('Unsupported or incomplete memory marker.')
    const raw = rpcRecord(JSON.parse(row.slice(at + prefix.length, -4)), ['scope', 'path', 'ticket', 'kind', 'source', 'target', 'omitted', 'revision'])
    if (typeof raw.omitted !== 'boolean' || (raw.omitted && raw.revision !== null)) return fail('Invalid completion state.')
    const m: Marker = { scope: scope(raw.scope), path: pathOf(raw.path), ticket: digest(raw.ticket), kind: kindOf(raw.kind),
      source: digest(raw.source), target: digest(raw.target), omitted: raw.omitted, revision: raw.revision === null ? null : digest(raw.revision) }
    if (entries.has(m.scope) || line(m) !== row) fail('Ambiguous memory marker.')
    entries.set(m.scope, m)
  }
  return entries
}

function launchStatus(m: Marker) {
  return m.kind === 'withdraw' ? 'withdrawn' : m.revision ? 'inspect' : m.omitted ? 'omitted' : 'pending'
}

/** A compact alternative never contains arbitrary prose, old values, or raw marker data.
 * Only complete status sets are shown. A missing scope in an overview grants no authority. */
export function projectMemoryIndex(text: string): { text: string; compact: string } {
  const statuses: string[] = []
  const counts = { withdrawn: 0, pending: 0, omitted: 0, inspect: 0 }
  const paths = new Set<string>()
  const rows = text.split(/\r?\n/u)
  let projected = text
  if (text.includes('<!-- amux-memory:')) {
    try {
      const entries = markers(rows).values()
      projected = rows.map(row => {
        if (!row.includes(prefix)) return row
        const m = entries.next().value!
        const status = launchStatus(m)
        counts[status]++
        const item = '- ' + m.scope + ' [' + status + ']'
        statuses.push(item)
        return item
      }).join('\n')
    } catch {
      const unknown = '[memory status unknown]'
      return { text: rows.map(row => row.includes('<!-- amux-memory:') ? unknown : row).join('\n'), compact: unknown }
    }
  }
  // Hints only. Do not resolve links, read targets or infer the meaning of a title.
  for (const row of rows) {
    if (paths.size === 12) break
    if (row.includes(prefix)) continue
    const link = /^\s*[-*+]\s+\[[^\]\n]*\]\(([\p{L}\p{N}_-][\p{L}\p{N}_.\/-]{0,115}\.md)\)/iu.exec(row)
    if (link && !link[1]!.split('/').includes('..')) paths.add(link[1]!)
  }
  const managed = statuses.join('\n')
  const compact = new TextEncoder().encode(managed).length <= 8192 ? managed :
    Object.entries(counts).map(([key, count]) => '[' + key + '] × ' + count).join(', ')
  return { text: projected, compact: [compact, ...paths].filter(Boolean).join('\n') }
}

export function memoryIndexForLaunch(text: string): string {
  return text.includes('<!-- amux-memory:') ? projectMemoryIndex(text).text : text
}

export function parseMemoryRequest(value: unknown): MemoryRequest & { scopeRef: string } {
  const action = rpcRecord(value).action
  const fields = action === 'begin' ? ['kind', 'path', 'sourceRef', 'indexRevision', 'previousLine', 'previousTicket', 'keepLines']
    : action === 'finish' ? ['ticket', 'draft', 'preserve'] : action === 'inspect' ? ['includeContent'] : []
  const p = rpcRecord(value, ['action', 'scopeRef', 'spaceId', 'index', ...fields])
  const index = { ...parseFileReadResource(p.index) }
  if (index.path.split('/').at(-1) !== 'MEMORY.md') fail('Use MEMORY.md in the original Zone.')
  const base = { index, scopeRef: scopeKey(p.scopeRef), ...(p.spaceId === undefined ? {} : { spaceId: rpcString(p.spaceId, 'Space') }) }
  if (action === 'inspect') {
    const mode = p.includeContent
    if (mode !== undefined && typeof mode !== 'boolean' && mode !== 'entry') return fail('Choose a boolean or "entry" for includeContent.')
    return { ...base, action, ...(mode ? { includeContent: mode } : {}) }
  }
  if (action === 'begin') {
    const path = pathOf(p.path)
    const previousLine = p.previousLine === null ? null : rpcString(p.previousLine, 'Exact old index line')
    if (previousLine !== null && (!previousLine.trim() || previousLine.includes('<!-- amux-memory:') || !previousLine.includes(path))) fail('Use one exact line containing the path, or previousTicket for a managed line.')
    if (p.keepLines !== undefined && (!Array.isArray(p.keepLines) || p.previousTicket !== undefined))
      return fail('Only first registration can distinguish ordinary sibling navigation.')
    const keepLines = (p.keepLines as unknown[] | undefined)?.map(item => rpcString(item, 'Exact neighboring line'))
    return { ...base, action, ...(keepLines ? { keepLines } : {}), sourceRef: rpcString(p.sourceRef, 'Original decision'), kind: kindOf(p.kind), path,
      indexRevision: digest(p.indexRevision), previousLine, ...(p.previousTicket === undefined ? {} : { previousTicket: digest(p.previousTicket) }) }
  }
  if (action !== 'finish') return fail('Choose begin, finish or inspect.')
  const ticket = digest(p.ticket)
  const draft = p.draft === null ? null : parseKnowledgeCorrection({ mode: 'apply', sourceRef: ticket, scopeRef: base.scopeRef,
    spaceId: base.spaceId, entry: p.draft }).entry
  if (p.preserve === undefined) return { ...base, action, ticket, draft }
  if (!draft?.before || !Array.isArray(p.preserve) || p.preserve.length > 16)
    return fail('Preserve only reviewed neighbors when editing an existing note.')
  const preserve = p.preserve.map(item => {
    const { scopeRef, text } = rpcRecord(item, ['scopeRef', 'text'])
    return { scopeRef: scope(scopeRef), text: rpcString(text, 'Exact neighboring rule') }
  })
  return { ...base, action, ticket, draft, preserve }
}

const address = (request: Address) => ({ path: 'MEMORY.md', expectedResource: request.index })
function editLine(body: string, previous: string | null, replacement: string, neighbors: Map<string, string>): string | null {
  if (previous === null) {
    const newline = body.includes('\r\n') ? '\r\n' : '\n'
    return body + (!body || body.endsWith('\n') ? '' : newline) + replacement + newline
  }
  const rows = body.split('\n')
  let hits = 0
  const result = rows.map(row => {
    const cr = row.endsWith('\r') ? '\r' : ''
    const value = cr ? row.slice(0, -1) : row
    if (value !== previous) return neighbors.has(value) ? neighbors.get(value)! + cr : row
    hits++
    return replacement + cr
  })
  return hits === 1 ? result.join('\n') : null
}

/** A pending entry is a durable omission check. Only an explicit fresh registration may replace a withdrawal. */
export async function manageKnowledgeMemory(client: Client, input: MemoryRequest): Promise<MemoryResult> {
  const q = parseMemoryRequest(input)
  const result: MemoryResult = { scopeRef: q.scopeRef, status: 'unknown', recall: 'hold' }
  try {
    const index = await observeKnowledgeFile(client, address(q), q.spaceId)
    if (index.revision === null) return { ...result, code: 'MISSING_INDEX' }
    result.indexRevision = index.revision
    const rows = index.content.split(/\r?\n/u)
    const entries = markers(rows)
    const previous = entries.get(q.scopeRef)
    if (previous) {
      if (previous.target !== targetKey(q.index, previous.path, q.spaceId)) return { ...result, code: 'CHANGED_ORIGINAL' }
      Object.assign(result, { kind: previous.kind, path: previous.path, ticket: previous.ticket })
      if (previous.kind === 'withdraw') result.recall = 'withdrawn'
    }
    const conflict = (code: string): MemoryResult => ({ ...result, status: 'conflict', code })
    const save = async (next: Marker, oldLine: string | null, neighbors = new Map<string, string>()) => {
      const content = editLine(index.content, oldLine, line(next), neighbors)
      if (content === null) return false
      result.index = await publishKnowledgeFile(client, { ...address(q), expectedRevision: index.revision }, content, q.spaceId)
      if (result.index.status !== 'verified') return false
      result.indexRevision = result.index.readBackRevision!
      return true
    }
    const saveFailure = (code: string): MemoryResult => result.index && result.index.status !== 'conflict'
      ? { ...result, status: 'unknown', code } : conflict(code)
    if (q.action === 'begin') {
      if (q.indexRevision !== index.revision || previous?.ticket !== q.previousTicket || (previous && q.previousLine !== null))
        return conflict('STALE_INDEX')
      if (previous && previous.path !== q.path) return conflict('CHANGED_ORIGINAL')
      if (!previous) {
        // Cover every ordinary reference at this revision. Never pick a row by position.
        const siblings = new Set(q.keepLines)
        // Replacing a whole row must not erase another inline link on it.
        const selected = q.previousLine
        if (selected !== null && (siblings.has(selected) || selected.indexOf('](') !== selected.lastIndexOf('](')))
          return conflict('AMBIGUOUS_NAVIGATION')
        let hits = 0
        for (const row of rows) {
          if (row.includes(prefix) || !row.includes(q.path)) continue
          if (row === selected) hits++
          else if (!siblings.delete(row)) return conflict('AMBIGUOUS_NAVIGATION')
        }
        if (siblings.size || hits !== Number(selected !== null)) return conflict('AMBIGUOUS_NAVIGATION')
      }
      const source = hash(q.sourceRef), target = targetKey(q.index, q.path, q.spaceId)
      if (previous && previous.source === source) return conflict('REUSED_DECISION')
      const withdrawn = previous?.kind === 'withdraw' || (previous?.kind === 'reinstate' && !previous.revision)
      if ((withdrawn && q.kind === 'replace') || (!withdrawn && q.kind === 'reinstate')) return conflict('REINSTATEMENT_REQUIRED')
      const ticket = hash([source, target, q.scopeRef, q.kind, index.revision])
      const next = { scope: q.scopeRef, path: q.path, ticket, kind: q.kind, source, target, omitted: false, revision: null }
      if (!await save(next, previous ? line(previous) : q.previousLine)) return saveFailure('REGISTRATION_NOT_CONFIRMED')
      return { ...result, ticket, kind: q.kind, path: q.path, status: 'pending', recall: q.kind === 'withdraw' ? 'withdrawn' : 'hold' }
    }
    if (!previous) return { ...result, status: 'untracked' }
    if (q.action === 'inspect') {
      if (previous.revision === null) return { ...result, status: previous.omitted ? 'omitted' : 'pending', code: 'MISSING_RECEIPT' }
      if (previous.kind === 'withdraw') return { ...result, status: 'withdrawn' }
      const doc = await observeKnowledgeFile(client, { path: previous.path, expectedResource: original(q.index, previous.path) }, q.spaceId)
      if (doc.revision !== previous.revision) return { ...result, status: 'stale' }
      // A concurrent withdrawal can arrive while the original is being read.
      if ((await observeKnowledgeFile(client, address(q), q.spaceId)).revision !== index.revision)
        return { ...result, status: 'stale', code: 'INDEX_CHANGED' }
      const current: MemoryResult = { ...result, status: 'current', recall: 'current', entryRevision: doc.revision }
      if (q.includeContent === 'entry') {
        // An opt-in, self-contained line in the verified original. Never guess a
        // boundary from prose or expand an ambiguous selection to the whole file.
        const tag = '- `memory:' + q.scopeRef + '`'
        const hits = doc.content.split(/\r\n?|\n/u).filter(row => row.startsWith(tag))
        const row = hits[0]
        if (hits.length !== 1 || !row?.startsWith(tag + ' ') || !row.slice(tag.length).trim())
          return { ...current, code: 'ENTRY_NOT_ISOLATED' }
        return { ...current, content: row }
      }
      return q.includeContent ? { ...current, content: doc.content } : current
    }
    if (previous.ticket !== q.ticket || previous.revision !== null) return conflict('STALE_TICKET')
    if (!q.draft) {
      if (!previous.omitted && !await save({ ...previous, omitted: true }, line(previous))) return saveFailure('OMISSION_NOT_CONFIRMED')
      return { ...result, status: 'omitted' }
    }
    const expected = original(q.index, previous.path)
    const { expectedResource } = q.draft
    if (q.draft.path !== previous.path || expectedResource.path !== expected.path ||
      !sameKnowledgeZone(expectedResource, expected)) return conflict('CHANGED_ORIGINAL')
    if (previous.kind === 'withdraw' && (!q.draft.before || q.draft.after !== '')) return conflict('REMOVE_EXACT_TEXT')
    if (previous.kind !== 'withdraw' && !q.draft.after.trim()) return conflict('WITHDRAWAL_REQUIRED')
    // Positive evidence of removal also lets a partial save resume with a fresh
    // revision. An absent, mistyped anchor alone never proves withdrawal.
    const entry = previous.kind === 'withdraw'
      ? { ...q.draft, after: '<!-- amux-withdrawn:' + previous.ticket + ' -->' } : q.draft
    // A same-file edit changes its revision for everyone. Carry only explicitly
    // reviewed siblings from that exact version through the same guarded write.
    const siblings: Marker[] = []
    for (const { scopeRef, text } of q.preserve ?? []) {
      const sibling = entries.get(scopeRef)
      if (!sibling || sibling === previous || sibling.path !== previous.path || sibling.target !== previous.target ||
        !sibling.revision || sibling.revision !== entry.expectedRevision || sibling.kind === 'withdraw' ||
        !text.trim() || entry.before!.includes(text) || siblings.includes(sibling)) return conflict('UNCONFIRMED_NEIGHBOR')
      siblings.push(sibling)
    }
    if (siblings.length) entry.keep = [...new Set([...(entry.keep ?? []), ...q.preserve!.map(p => p.text)])]
    const change = await correctKnowledge(client, { mode: 'apply', sourceRef: previous.ticket, scopeRef: q.scopeRef,
      ...(q.spaceId ? { spaceId: q.spaceId } : {}), entry })
    result.entry = change.entry
    const revision = change.entry.status === 'verified' ? change.entry.savedRevision :
      change.entry.status === 'current' ? change.entry.observedRevision : null
    if (!revision) return ['unavailable', 'unconfirmed', 'diverged'].includes(change.entry.status)
      ? { ...result, code: 'ENTRY_NOT_CONFIRMED' } : conflict('ENTRY_NOT_CONFIRMED')
    result.entryRevision = revision
    const neighbors = new Map(siblings.map(m => [line(m), line({ ...m, revision })]))
    if (!await save({ ...previous, omitted: false, revision }, line(previous), neighbors)) return { ...result, status: 'partial' }
    return previous.kind === 'withdraw' ? { ...result, status: 'withdrawn' } : { ...result, status: 'current', recall: 'current' }
  } catch (error) {
    return { ...result, code: error instanceof AgentMuxError ? error.code : 'INDEX_UNCONFIRMED' }
  }
}

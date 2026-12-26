import type { Root, RootContent } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { spaceIdFromHomeZone } from './space-identity.js'
import { AgentMuxError } from './errors.js'
import { observeKnowledgeFile, priorKnowledgeText, reconcile, withinMemoryScope, isolatedMemoryEntry, parseKnowledgeCorrection, publishKnowledgeFile, sameKnowledgeZone,
  type KnowledgeEdit, type KnowledgeObservation, type MemoryNeighbor } from './knowledge-correction.js'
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
  | { action: 'finish'; ticket: string; draft: KnowledgeEdit | null; preserve?: MemoryNeighbor[] }
)
export type MemoryResult = {
  scopeRef: string; ticket?: string; kind?: Kind; path?: string; indexRevision?: string
  status: 'pending' | 'omitted' | 'current' | 'withdrawn' | 'stale' | 'untracked' | 'conflict' | 'partial' | 'unknown'
  recall: 'hold' | 'withdrawn' | 'current'; entryRevision?: string; content?: string; code?: string
  entry?: KnowledgeObservation; index?: KnowledgeObservation
}

type Marker = { scope: string; path: string; ticket: string; kind: Kind; source: string; target: string; omitted: boolean; revision: string | null }
const lineBreak = /\r\n?|\n/u
const markerStart = '<!-- amux-memory:'
const prefix = markerStart + 'v1 '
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
// Files has already verified the original using the requested route. Home Zone IDs
// include their Space. Keep the former explicit-Space digest readable on that Home.
function targetKeys({ index, spaceId }: Address, path: string) {
  const key = (route?: string) => hash([route, index.hostId, index.workspaceId, index.workspacePath,
    index.zoneId, index.zonePath, index.logicalDirectory, index.path, path])
  const home = spaceIdFromHomeZone(index.zoneId)
  return home && (!spaceId || spaceId === home) ? [key(), key(home)] : [key(spaceId)]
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
  const ordered: Marker[] = []
  const disputed = new Set<string>()
  for (const row of rows) {
    const at = row.indexOf(markerStart)
    if (at < 0) continue
    if (!row.startsWith(prefix, at) || !row.endsWith(' -->')) fail('Unsupported or incomplete memory marker.')
    const raw = rpcRecord(JSON.parse(row.slice(at + prefix.length, -4)), ['scope', 'path', 'ticket', 'kind', 'source', 'target', 'omitted', 'revision'])
    if (typeof raw.omitted !== 'boolean' || (raw.omitted && raw.revision !== null)) return fail('Invalid completion state.')
    const m: Marker = { scope: scope(raw.scope), path: pathOf(raw.path), ticket: digest(raw.ticket), kind: kindOf(raw.kind),
      source: digest(raw.source), target: digest(raw.target), omitted: raw.omitted, revision: raw.revision === null ? null : digest(raw.revision) }
    if (line(m) !== row) fail('Ambiguous memory marker.')
    // A duplicate can implicate several originals. Never select a winner or
    // publish a new revision for any of them through a neighboring scope.
    const earlier = entries.get(m.scope)
    if (earlier) {
      disputed.add(earlier.path)
      disputed.add(m.path)
    }
    ordered.push(m)
    entries.set(m.scope, m)
  }
  return { entries, ordered, disputed }
}

const withdrawalAnchor = (m: Marker) => '<!-- amux-withdrawn:' + m.ticket + ' -->'

function launchStatus(m: Marker) {
  return m.kind === 'withdraw' ? 'withdrawn' : m.revision ? 'inspect' : m.omitted ? 'omitted' : 'pending'
}

/** A compact alternative never contains arbitrary prose, old values, or raw marker data.
 * Only complete status sets are shown. A missing scope in an overview grants no authority. */
export function projectMemoryIndex(text: string): { text: string; compact: string } {
  const statuses: string[] = []
  let warning = ''
  const counts = { withdrawn: 0, pending: 0, omitted: 0, inspect: 0 }
  const paths = new Set<string>()
  const rows = text.split(lineBreak)
  let projected = text
  if (text.includes(markerStart)) {
    const unknown = '[memory status unknown]'
    try {
      const { ordered, disputed } = markers(rows)
      let next = 0
      projected = rows.map(row => {
        if (!row.includes(markerStart)) return row
        const m = ordered[next++]!
        if (disputed.has(m.path)) return unknown
        const status = launchStatus(m)
        counts[status]++
        const item = '- ' + m.scope + ' [' + status + ']'
        statuses.push(item)
        return item
      }).join('\n')
      if (disputed.size) warning = unknown
    } catch {
      // Unknown syntax can conceal a withdrawal of any scope.
      projected = rows.map(row => row.includes(markerStart) ? unknown : row).join('\n')
      warning = unknown
    }
  }
  // Hints only. Do not resolve links, read targets or infer the meaning of a title.
  for (const row of rows) {
    if (paths.size === 12) break
    if (row.includes(markerStart)) continue
    for (const link of row.matchAll(/(?<![!`])\[[^\[\]\n]{0,256}\]\((?:\.\/)?([\p{L}\p{N}_-][\p{L}\p{N}_.\/-]{0,115}\.md)(?:#[^\s)]{0,128})?\)/giu)) {
      if (!link[1]!.split('/').includes('..')) paths.add(link[1]!)
      if (paths.size === 12) break
    }
  }
  const managed = statuses.join('\n')
  const compact = new TextEncoder().encode(managed).length <= 8192 ? managed :
    Object.entries(counts).map(([key, count]) => '[' + key + '] × ' + count).join(', ')
  return { text: projected, compact: [compact, warning, ...paths].filter(Boolean).join('\n') }
}

export function memoryIndexForLaunch(text: string): string {
  return projectMemoryIndex(text).compact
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
    if (previousLine !== null && (!previousLine.trim() || previousLine.includes(markerStart) || !previousLine.includes(path))) fail('Use one exact line pointing to the path, or previousTicket for a managed line.')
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
    return { scopeRef: scope(scopeRef), ...(text === undefined ? {} : { text: rpcString(text, 'Exact neighboring rule') }) }
  })
  return { ...base, action, ticket, draft, preserve }
}

const address = (request: Address) => ({ path: 'MEMORY.md', expectedResource: request.index })

// A row must stand alone: even a bare path can be part of another link's
// label, destination or title. Resolve spans and references in the same revision.
function sharesNavigation(body: string, line: number) {
  if (!body.includes(']:') && !body.includes('](')) return false
  const intersects = (node: Root | RootContent): boolean => {
    const span = node.position
    if (span && (span.start.line > line || span.end.line < line)) return false
    if ((node.type === 'link' || node.type === 'image') && span?.start.line !== span?.end.line) return true
    return node.type === 'linkReference' || node.type === 'imageReference' || node.type === 'definition' ||
      ('children' in node && node.children.some(intersects))
  }
  return intersects(unified().use(remarkParse).parse(body))
}

// Resolve the single destination on a self-contained row, including legacy paths.
function routesTo(row: string, path: string) {
  const linkStart = row.indexOf('](')
  if (linkStart !== row.lastIndexOf('](')) return false
  let routes = 0, matches = false
  const record = (exact: boolean, link = false) => {
    routes++
    // A malformed Markdown link must not fall back to its label or raw text.
    matches ||= exact && (link || linkStart < 0)
  }
  const namedRoute = (value: string, link = false) => {
    const relative = value.replace(/^\.\//u, '')
    const exact = relative === path || relative.startsWith(path + '#')
    if (link || exact || /.\.md(?:#|$)/iu.test(value)) record(exact, link)
  }
  // Check the stem at each extension, without searching the whole prefix.
  // "refs/name .md" is a filename, while a standalone ".md" is prose.
  const hasStem = /(?<=\S|\/[^/\s]+\s+)/uy
  const prose = (text: string) => {
    // Keep quoted filenames intact, ignoring word-internal apostrophes.
    const bare = text.replace(/"([^"]*)"|(?<![a-z0-9])'([^']*)'(?![a-z0-9])/giu, (_, double, single) => {
      namedRoute(double ?? single)
      return ' '
    })
    for (const end of bare.matchAll(/\.md(?=$|[\s\p{Ps}\p{Pe}>#,:;，。；：、]|\.(?:\s|$))/giu)) {
      const i = end.index + end[0].length - path.length
      const endsWithPath = i >= 0 && bare.startsWith(path, i)
      hasStem.lastIndex = end.index
      if (!endsWithPath && !hasStem.test(bare)) continue
      const start = i >= 2 && bare.startsWith('./', i - 2) ? i - 2 : i
      record(endsWithPath && (!start || /[\s(<:（：]/u.test(bare[start - 1]!)))
      if (routes > 1) return
    }
  }
  const visit = (node: Root | RootContent): void => {
    if (routes > 1) return
    if (node.type === 'link' || node.type === 'image') namedRoute(node.url, true)
    else if (node.type === 'inlineCode') namedRoute(node.value)
    else if (node.type === 'text') prose(node.value)
    else if ('children' in node) node.children.forEach(visit)
  }
  visit(unified().use(remarkParse).parse(row.trimStart()))
  return routes === 1 && matches
}

function editLine(body: string, previous: string | null, replacement: string, neighbors: Map<string, string>): string | null {
  if (previous === null) {
    const newline = body.match(lineBreak)?.[0] ?? '\n'
    return body + (!body || /[\r\n]$/u.test(body) ? '' : newline) + replacement + newline
  }
  let hits = 0
  const result = body.replace(/[^\r\n]+/gu, row => {
    if (row !== previous) return neighbors.get(row) ?? row
    hits++
    return replacement
  })
  return hits === 1 ? result : null
}

/** A pending entry is a durable omission check. Only an explicit fresh registration may replace a withdrawal. */
export async function manageKnowledgeMemory(client: Client, input: MemoryRequest): Promise<MemoryResult> {
  const q = parseMemoryRequest(input)
  const result: MemoryResult = { scopeRef: q.scopeRef, status: 'unknown', recall: 'hold' }
  try {
    const index = await observeKnowledgeFile(client, address(q), q.spaceId)
    if (index.revision === null) return { ...result, code: 'MISSING_INDEX' }
    result.indexRevision = index.revision
    const rows = index.content.split(lineBreak)
    const { entries, disputed } = markers(rows)
    const previous = entries.get(q.scopeRef)
    if ((previous && disputed.has(previous.path)) || (q.action === 'begin' && disputed.has(q.path)))
      return { ...result, code: 'AMBIGUOUS_MEMORY' }
    const targets = previous ? targetKeys(q, previous.path) : []
    if (previous) {
      if (!targets.includes(previous.target)) return { ...result, code: 'CHANGED_ORIGINAL' }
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
        const selected = q.previousLine
        if (selected !== null && (siblings.has(selected) || !routesTo(selected, q.path)))
          return conflict('AMBIGUOUS_NAVIGATION')
        let hits = 0
        for (const row of rows) {
          if (row.includes(markerStart) || !row.includes(q.path)) continue
          if (row === selected) hits++
          else if (!siblings.delete(row)) return conflict('AMBIGUOUS_NAVIGATION')
        }
        if (siblings.size || hits !== Number(selected !== null)) return conflict('AMBIGUOUS_NAVIGATION')
        if (selected !== null && sharesNavigation(index.content, rows.indexOf(selected) + 1))
          return conflict('AMBIGUOUS_NAVIGATION')
      }
      const source = hash(q.sourceRef), target = targets[0] ?? targetKeys(q, q.path)[0]!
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
        const row = isolatedMemoryEntry(doc.content, q.scopeRef)
        if (!row) return { ...current, code: 'ENTRY_NOT_ISOLATED' }
        return { ...current, content: row }
      }
      if (!q.includeContent) return current
      // A current entry is not evidence for the whole file. A completed
      // withdrawal may outlive its revision if only its receipt remains.
      for (const sibling of entries.values()) {
        if (sibling.path !== previous.path || sibling.revision === doc.revision) continue
        if (!sibling.revision || sibling.kind !== 'withdraw' ||
          !doc.content.includes(withdrawalAnchor(sibling)) || doc.content.includes('- `memory:' + sibling.scope + '`'))
          return { ...current, code: 'ENTRY_NOT_ISOLATED' }
      }
      return { ...current, content: doc.content }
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
    const entry = { ...q.draft }
    if (previous.kind === 'withdraw') {
      if (!entry.before || entry.after !== '') return conflict('REMOVE_EXACT_TEXT')
      // Keep the exact anchor for retries, including any line breaks separating adjacent entries.
      const marker = withdrawalAnchor(previous)
      entry.after = entry.before.replace(entry.before.trim(), marker)
    } else if (!entry.after.trim()) return conflict('WITHDRAWAL_REQUIRED')
    // A same-file edit changes its revision for everyone. Carry only explicitly
    // reviewed siblings from that exact version through the same guarded write.
    const siblings: Marker[] = []
    for (const { scopeRef } of q.preserve ?? []) {
      const sibling = entries.get(scopeRef)
      if (!sibling || sibling === previous || sibling.path !== previous.path || !targets.includes(sibling.target) ||
        !sibling.revision || sibling.kind === 'withdraw' ||
        siblings.includes(sibling)) return conflict('UNCONFIRMED_NEIGHBOR')
      siblings.push(sibling)
    }
    const lagging = siblings.some(m => m.revision !== entry.expectedRevision)
    const change = await reconcile(client, {
      mode: 'apply', sourceRef: previous.ticket, scopeRef: q.scopeRef, ...(q.spaceId ? { spaceId: q.spaceId } : {}), entry
    }, entry, (body, candidate) => {
      if (lagging) {
        // After a partial save only the index may lag. Undo the unique edit
        // in memory and require the exact original revision for every neighbor.
        const original = body === candidate ? priorKnowledgeText(candidate, entry) : undefined
        if (original === undefined) return false
        body = original
        const prior = fileUploadRevision(new TextEncoder().encode(original))
        if (siblings.some(m => m.revision !== prior)) return false
      }
      return withinMemoryScope(previous.scope, previous.kind, entry, body, candidate, q.preserve)
    })
    if (lagging && change.status === 'guard-failed') return conflict('UNCONFIRMED_NEIGHBOR')
    result.entry = change
    const revision = change.status === 'verified' ? change.savedRevision :
      change.status === 'current' ? change.observedRevision : null
    if (!revision) return ['unavailable', 'unconfirmed', 'diverged'].includes(change.status)
      ? { ...result, code: 'ENTRY_NOT_CONFIRMED' } : conflict('ENTRY_NOT_CONFIRMED')
    result.entryRevision = revision
    const neighbors = new Map(siblings.map(m => [line(m), line({ ...m, revision })]))
    if (!await save({ ...previous, omitted: false, revision }, line(previous), neighbors)) return { ...result, status: 'partial' }
    return previous.kind === 'withdraw' ? { ...result, status: 'withdrawn' } : { ...result, status: 'current', recall: 'current' }
  } catch (error) {
    return { ...result, code: error instanceof AgentMuxError ? error.code : 'INDEX_UNCONFIRMED' }
  }
}

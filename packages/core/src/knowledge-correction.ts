import { AgentMuxError } from './errors.js'
import { isNoteMarkdownPath } from './note-format-metadata.js'
import type { AgentMuxRpcClient } from './public-rpc-client.js'
import { fileUploadRevision, parseFileCreateParams, parseFileCreateResult, parseFileReadResource, parseFileReadResult,
  parseFileWriteParams, parseFileWriteResult, type FileReadResource, type FileWriteReceipt } from './public-rpc-files.js'
import { rpcRecord, rpcString } from './rpc-data.js'

/** An authorized, literal correction to an ordinary Markdown original. No pattern language or implicit append. */
export type KnowledgeEdit = {
  path: string; expectedResource: FileReadResource; expectedRevision: string | null
  before: string | null; after: string; keep?: string[]; exclude?: string[]
}
export type KnowledgeCorrection = {
  mode: 'check' | 'apply'; sourceRef: string; scopeRef: string; spaceId?: string
  entry: KnowledgeEdit; index?: KnowledgeEdit; cooling?: true
}
export type KnowledgeObservation = {
  resource: FileReadResource; expectedRevision: string | null; observedRevision?: string | null
  proposedRevision?: string; savedRevision?: string; readBackRevision?: string | null
  write: 'none' | FileWriteReceipt['status']
  status: 'current' | 'verified' | 'different' | 'conflict' | 'ambiguous' | 'guard-failed' |
    'unavailable' | 'unconfirmed' | 'diverged' | 'skipped'
  code?: string; failedKeep?: number[]; failedExclude?: number[]
}
export type KnowledgeCorrectionResult = Pick<KnowledgeCorrection, 'sourceRef' | 'scopeRef' | 'mode'> & {
  status: 'current' | 'verified' | 'partial' | 'review'
  entry: KnowledgeObservation; index?: KnowledgeObservation
}
type FilesClient = Pick<AgentMuxRpcClient, 'call'>
export const KNOWLEDGE_FILE_MAX_BYTES = 1024 * 1024
const bytes = (text: string) => new TextEncoder().encode(text)
const digest = (text: string) => fileUploadRevision(bytes(text))
function invalid(message: string): never { throw new AgentMuxError(message, 'INVALID_CONTROL_REQUEST') }
function fragment(value: unknown, empty = false): string {
  const message = 'Use exact UTF-8 Markdown fragments up to 1 MiB.'
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.includes('\0')) invalid(message)
  const encoded = bytes(value)
  if (encoded.length > KNOWLEDGE_FILE_MAX_BYTES || new TextDecoder('utf-8', { ignoreBOM: true }).decode(encoded) !== value) invalid(message)
  return value
}
function guards(input: unknown): string[] {
  if (input === undefined) return []
  if (!Array.isArray(input) || input.length > 16) invalid('Supply at most 16 literal checks per list.')
  return Array.from(input, item => fragment(rpcString(item, 'Guard')))
}

function target(edit: Pick<KnowledgeEdit, 'path' | 'expectedResource' | 'expectedRevision'>, spaceId?: string) {
  return { zoneId: edit.expectedResource.zoneId, ...(spaceId === undefined ? {} : { spaceId }),
    path: edit.path, expectedResource: edit.expectedResource, expectedRevision: edit.expectedRevision }
}
function parseEdit(input: unknown, spaceId?: string): KnowledgeEdit {
  const p = rpcRecord(input, ['path', 'expectedResource', 'expectedRevision', 'before', 'after', 'keep', 'exclude'])
  const path = rpcString(p.path, 'Zone-relative Markdown path')
  const resource = { ...parseFileReadResource(p.expectedResource) }
  if (!/\.md$/iu.test(path) || isNoteMarkdownPath(path) || isNoteMarkdownPath(resource.path)) invalid('Use ordinary Markdown only. Keep Notebook edits on their original Note workflow.')
  const create = p.expectedRevision === null
  const before = p.before === null ? null : fragment(p.before)
  const after = fragment(p.after, !create)
  if (create !== (before === null) || after === before) invalid('Use null before only for creation and supply a distinct change.')
  if (p.expectedRevision !== null && typeof p.expectedRevision !== 'string') invalid('Use the complete original revision or null.')
  const edit = { path, expectedResource: resource, expectedRevision: p.expectedRevision, before, after,
    keep: guards(p.keep), exclude: guards(p.exclude) }
  const fields = { ...target(edit, spaceId), content: after }
  if (create) parseFileCreateParams(fields)
  else parseFileWriteParams(fields)
  if (create && edit.keep.length) invalid('A new file has no existing literals to preserve.')
  return edit
}
const mapping = ['hostId', 'workspaceId', 'workspacePath', 'zoneId', 'zonePath', 'logicalDirectory'] as const
export const sameKnowledgeZone = (a: FileReadResource, b: FileReadResource) => mapping.every(k => a[k] === b[k])
// Cooling copies only selected ordinary navigation. Eligibility and approval belong to the caller.
const historyRoute = /^- \[[^\]\r\n<>]+\]\(HISTORY\.md\)$/u
function validateCooling(entry: KnowledgeEdit, index?: KnowledgeEdit) {
  if (!index?.before || index.path !== 'MEMORY.md' || entry.path !== 'HISTORY.md')
    invalid('Use sibling HISTORY.md and MEMORY.md with an exact navigation block.')
  const rows = index.before.split(/\r?\n/u)
  if (!rows.every(row => {
    const target = /^- \[[^\]\r\n<>]+\]\(([\p{L}\p{N}_.\/-]+\.md)(?:#[^\s()<>]+)?\)$/iu.exec(row)?.[1]
    return target && !/^(?:HISTORY|MEMORY)\.md$/iu.test(target) && !target.split('/').some(p => !p || p === '..' || p === '.')
  })) invalid('Select whole local Markdown links only. Leave protected markers and other text in place.')
  if (entry.before?.includes('<!-- amux-memory:')) invalid('Choose an ordinary history anchor.')
  const copy = index.before
  if (entry.before === null ? entry.after !== copy :
      !['\n', '\r\n'].some(eol => entry.after === entry.before + eol + copy))
    invalid('Preserve the history anchor and copy the exact navigation block.')
  if (index.after ? !historyRoute.test(index.after) || bytes(index.after).length >= bytes(copy).length :
      !index.keep?.some(line => historyRoute.test(line)))
    invalid('Replace the block with one shorter history link or preserve the existing link with keep.')
}

export function parseKnowledgeCorrection(input: unknown): KnowledgeCorrection {
  const p = rpcRecord(input, ['mode', 'sourceRef', 'scopeRef', 'spaceId', 'entry', 'index', 'cooling'])
  if (p.mode !== 'apply' && p.mode !== 'check') invalid('Choose check or apply explicitly.')
  const spaceId = p.spaceId === undefined ? undefined : rpcString(p.spaceId, 'Space')
  const entry = parseEdit(p.entry, spaceId)
  const index = p.index === undefined ? undefined : parseEdit(p.index, spaceId)
  if (index && (!sameKnowledgeZone(entry.expectedResource, index.expectedResource) || entry.expectedResource.path === index.expectedResource.path))
    invalid('Choose distinct originals within one exact Zone.')
  if (p.cooling !== undefined && p.cooling !== true) invalid('Use cooling:true only for an approved history block.')
  if (p.cooling) validateCooling(entry, index)
  return { ...(p.cooling ? { cooling: true } : {}), mode: p.mode, sourceRef: rpcString(p.sourceRef, 'Source reference'), scopeRef: rpcString(p.scopeRef, 'Scope reference'),
    ...(spaceId === undefined ? {} : { spaceId }), entry, ...(index ? { index } : {}) }
}

export async function observeKnowledgeFile(client: FilesClient, edit: Pick<KnowledgeEdit, 'expectedResource' | 'path'>, spaceId?: string) {
  const { hostId, workspaceId, workspacePath, zoneId } = edit.expectedResource
  const params = { zoneId, path: edit.path, expectedResource: { hostId, workspaceId, workspacePath },
    maxBytes: KNOWLEDGE_FILE_MAX_BYTES, ...(spaceId === undefined ? {} : { spaceId }) }
  const { resource, result } = parseFileReadResult(await client.call('file.read', params), params)
  if (!resource || !sameKnowledgeZone(resource, edit.expectedResource) || resource.path !== edit.expectedResource.path)
    throw new AgentMuxError('Missing or changed original.', result.status === 'unknown' ? result.code : 'RESOURCE_CHANGED')
  if (result.status === 'deleted') return { revision: null, content: '' }
  if (result.status !== 'read') throw new AgentMuxError('Original unavailable.', 'code' in result ? result.code : 'NOT_TEXT')
  if (digest(result.document.content) !== result.document.revision) throw new AgentMuxError('Revision mismatch.', 'REVISION_MISMATCH')
  return result.document
}

function unique(body: string, part: string) {
  const at = body.indexOf(part)
  return at !== -1 && body.indexOf(part, at + 1) === -1
}
/** Reconstruct only a literal edit that could have passed the original write guards. */
export function priorKnowledgeText(current: string, edit: KnowledgeEdit): string | undefined {
  const { before, after } = edit
  if (!before || !after || !unique(current, after)) return
  const original = current.replace(after, () => before)
  if (unique(original, before) && (edit.keep ?? []).every(part => unique(original, part))) return original
}

function wholeLines(body: string, part: string) {
  const at = body.indexOf(part)
  const end = at + part.length
  return (at === 0 || body[at - 1] === '\n') &&
    (end === body.length || body.startsWith('\n', end) || body.startsWith('\r\n', end))
}
function uniqueWholeLines(body: string, part: string) {
  return unique(body, part) && wholeLines(body, part)
}

// Only explicit, standalone tags define boundaries. Never infer them from prose.
function taggedRows(body: string) {
  return [...body.matchAll(/^- `memory:([^`\r\n]+)`[^\r\n]*/gmu)]
}
function isolated(rows: ReturnType<typeof taggedRows>, key: string) {
  const hits = rows.filter(row => row[1] === key)
  if (!hits.length) return undefined
  const tag = '- `memory:' + key + '` '
  const row = hits[0]!
  return hits.length === 1 && row[0].startsWith(tag) && row[0].slice(tag.length).trim() ? row : null
}

export function isolatedMemoryEntry(body: string, key: string) {
  return isolated(taggedRows(body), key)?.[0]
}

export type MemoryNeighbor = { scopeRef: string; text?: string }
// Check the same original and proposed bytes for a read-only preview and for publication.
export function withinMemoryScope(key: string, action: 'replace' | 'withdraw' | 'reinstate' | 'review',
  edit: KnowledgeEdit, original: string, candidate: string, preserve: MemoryNeighbor[] = []) {
  const before = taggedRows(original), after = original === candidate ? before : taggedRows(candidate)
  const from = isolated(before, key), to = isolated(after, key)
  if (from === null || to === null) return false
  if (from) {
    if (action === 'review' && ((from[0] !== edit.before && from[0] !== edit.after) || to?.[0] !== edit.after)) return false
    // A tagged rule can change in place or be withdrawn as a whole, including on retry.
    const replacement = action === 'withdraw' ? edit.after.trim() : to?.[0]
    if (!replacement?.includes(edit.after.trim())) return false
    if (original.slice(0, from.index) + replacement + original.slice(from.index + from[0].length) !== candidate) return false
  } else {
    // Legacy prose or first registration cannot borrow a match from another rule.
    if (action === 'review' && original !== candidate && edit.before) {
      // Even an unchanged neighbor is not evidence of a stale rule for this scope.
      const start = original.indexOf(edit.before), end = start + edit.before.length
      if (before.some(row => row.index < end && start < row.index + row[0].length)) return false
    }
    const others = (rows: typeof before) => rows.filter(row => row[1] !== key).map(row => row[0])
    const neighbors = others(after)
    if (others(before).join('\n') !== neighbors.join('\n')) return false
    if (original === candidate && neighbors.some(row => row.includes(edit.after.trim()))) return false
  }
  return preserve.every(({ scopeRef, text }) => {
    const row = isolated(before, scopeRef)
    if (row !== undefined) return row !== null && (text === undefined || text === row[0])
    return !!text?.trim() && !taggedRows(text).length && uniqueWholeLines(original, text) && uniqueWholeLines(candidate, text)
  })
}

function satisfies(body: string, edit: KnowledgeEdit, out: KnowledgeObservation, request: KnowledgeCorrection): boolean {
  if (request.cooling) {
    if (edit === request.entry) {
      if (!unique(body, request.index!.before!) || !wholeLines(body, edit.after)) return false
    } else {
      const routes = body.split(/\r?\n/u).filter(row => historyRoute.test(row))
      if (routes.length !== 1 || routes[0] !== (edit.after || edit.keep?.find(line => historyRoute.test(line)))) return false
    }
  }
  const missing = (edit.keep ?? []).flatMap((s, i) => unique(body, s) ? [] : [i])
  const leaked = (edit.exclude ?? []).flatMap((s, i) => body.includes(s) ? [i] : [])
  if (missing.length) out.failedKeep = missing
  if (leaked.length) out.failedExclude = leaked
  if (missing.length || leaked.length) return false
  if (edit.before === null) return body === edit.after
  if (edit.after && !unique(body, edit.after)) return false
  // An insertion may include its old anchor. No second, stale instance may remain elsewhere.
  return !body.includes(edit.before) || (edit.after.includes(edit.before) && unique(body, edit.before))
}
const initial = (edit: KnowledgeEdit): KnowledgeObservation => ({
  resource: edit.expectedResource, expectedRevision: edit.expectedRevision, write: 'none', status: 'skipped'
})
// Internal. Validate the exact observed and proposed bytes even for an interrupted write already on disk.
export async function reconcile(client: FilesClient, request: KnowledgeCorrection, edit: KnowledgeEdit,
  accepts?: (original: string, candidate: string) => boolean): Promise<KnowledgeObservation> {
  const out = initial(edit)
  try {
    const prior = await observeKnowledgeFile(client, edit, request.spaceId)
    out.observedRevision = prior.revision
    // A check can recognize an already corrected version. To publish anything, pin
    // the freshly observed version even when only the navigation needs work.
    const matches = prior.revision !== null && satisfies(prior.content, edit, { ...out }, request)
    // An interrupted creation can resume only with the exact complete history file, never a substring match.
    const copied = request.cooling && edit === request.entry && edit.before === null
    const recognized = matches && (request.mode === 'check' || copied)
    if (!recognized && prior.revision !== edit.expectedRevision) return { ...out, status: 'conflict' }
    if (!matches && edit.before !== null && !unique(prior.content, edit.before)) return { ...out, status: 'ambiguous' }
    if (!matches && request.cooling && edit.before !== null && !wholeLines(prior.content, edit.before))
      return { ...out, status: 'guard-failed', code: 'WHOLE_LINES_REQUIRED' }
    const content = matches ? prior.content : edit.before === null ? edit.after : prior.content.replace(edit.before, () => edit.after)
    if (accepts && !accepts(prior.content, content)) return { ...out, status: 'guard-failed', code: 'SCOPE_MISMATCH' }
    if (matches) return { ...out, status: 'current' }
    const missing = (edit.keep ?? []).flatMap((key, i) => unique(prior.content, key) ? [] : [i])
    if (missing.length) return { ...out, status: 'guard-failed', failedKeep: missing }
    const encoded = bytes(content)
    if (!content.trim() || encoded.length > KNOWLEDGE_FILE_MAX_BYTES || !satisfies(content, edit, out, request)) return { ...out, status: 'guard-failed' }
    if (request.mode === 'check') return { ...out, status: 'different', proposedRevision: fileUploadRevision(encoded) }
    return await publishKnowledgeFile(client, edit, content, request.spaceId)
  } catch (error) {
    return { ...out, status: 'unavailable', code: error instanceof AgentMuxError ? error.code : 'OBSERVATION_FAILED' }
  }
}

/** Internal exact-CAS publisher, also used for the guarded MEMORY.md line. */
export async function publishKnowledgeFile(client: FilesClient, edit: Pick<KnowledgeEdit, 'path' | 'expectedResource' | 'expectedRevision'>,
  content: string, spaceId?: string): Promise<KnowledgeObservation> {
  const out: KnowledgeObservation = { resource: edit.expectedResource, expectedRevision: edit.expectedRevision,
    observedRevision: edit.expectedRevision, write: 'none', status: 'skipped' }
  const encoded = bytes(content)
  if (encoded.length > KNOWLEDGE_FILE_MAX_BYTES) return { ...out, status: 'guard-failed', code: 'CONTENT_TOO_LARGE' }
  out.proposedRevision = fileUploadRevision(encoded)
  try {
    const fields = { ...target(edit, spaceId), content }
    out.write = 'unknown'
    let saved: FileWriteReceipt
    if (edit.expectedRevision === null) {
      const params = parseFileCreateParams(fields)
      saved = parseFileCreateResult(await client.call('file.create', params), params).result
    } else {
      const params = parseFileWriteParams(fields)
      saved = parseFileWriteResult(await client.call('file.write', params), params).result
    }
    out.write = saved.status
    if (saved.status === 'conflict') return { ...out, status: 'conflict', observedRevision: saved.observedRevision }
    if (saved.status !== 'written') return { ...out, status: saved.status === 'unknown' ? 'unconfirmed' : 'unavailable', code: saved.code }
    out.savedRevision = saved.revision
    const readBack = await observeKnowledgeFile(client, edit, spaceId)
    out.readBackRevision = readBack.revision
    out.status = readBack.revision === saved.revision && saved.revision === out.proposedRevision &&
      readBack.content === content ? 'verified' : 'diverged'
  } catch (error) {
    out.status = out.write === 'none' ? 'unavailable' : 'unconfirmed'
    out.code = error instanceof AgentMuxError ? error.code : 'OBSERVATION_FAILED'
  }
  return out
}

const confirmed = (r: KnowledgeObservation) => r.status === 'current' || r.status === 'verified'
/** Compose the original client's authorized Files operations. Never retry or infer an author from equal bytes. */
export async function correctKnowledge(client: FilesClient, input: KnowledgeCorrection): Promise<KnowledgeCorrectionResult> {
  const request = parseKnowledgeCorrection(input)
  const { mode, sourceRef, scopeRef } = request
  // Check the source before copying. A concurrent change after this point still meets the index CAS.
  if (request.cooling && mode === 'apply') {
    const check = { ...request, mode: 'check' as const }
    const index = await reconcile(client, check, request.index!)
    if (index.status !== 'different') {
      const entry = index.status === 'current' ? await reconcile(client, check, request.entry) : initial(request.entry)
      return { mode, sourceRef, scopeRef, index, entry,
        status: index.status === 'current' && entry.status === 'current' ? 'current' : 'review' }
    }
  }
  const entry = await reconcile(client, request, request.entry)
  const index = request.index && (mode === 'check' || confirmed(entry)
    ? await reconcile(client, request, request.index) : initial(request.index))
  let status: KnowledgeCorrectionResult['status'] = 'current'
  if (!confirmed(entry)) status = 'review'
  else if (index && !confirmed(index)) status = entry.status === 'verified' ? 'partial' : 'review'
  else if (entry.status === 'verified' || index?.status === 'verified') status = 'verified'
  return { mode, sourceRef, scopeRef, status, entry, ...(index ? { index } : {}) }
}

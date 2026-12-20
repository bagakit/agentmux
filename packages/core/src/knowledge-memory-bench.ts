import type { AgentMuxRpcClient } from './public-rpc-client.js'
import { fileUploadRevision, type FileReadParams, type FileReadResource, type FileWriteParams } from './public-rpc-files.js'
import { rpcRecord } from './rpc-data.js'
import { correctKnowledge, parseKnowledgeCorrection, reconcile, sameKnowledgeZone, withinMemoryScope, type KnowledgeEdit } from './knowledge-correction.js'
import { manageKnowledgeMemory, memoryIndexForLaunch, parseMemoryRequest, type MemoryRequest } from './knowledge-memory.js'

export type MemoryReview = Pick<MemoryRequest, 'scopeRef' | 'spaceId' | 'index'> & {
  unregistered?: { sourceRef: string; entry: KnowledgeEdit }
}
export function parseMemoryReview(input: unknown): MemoryReview & { scopeRef: string } {
  const { unregistered, ...address } = rpcRecord(input, ['scopeRef', 'index', 'spaceId', 'unregistered'])
  const { scopeRef, index, spaceId } = parseMemoryRequest({ ...address, action: 'inspect' })
  const base = { scopeRef, index, ...(spaceId ? { spaceId } : {}) }
  if (unregistered === undefined) return base
  const check = parseKnowledgeCorrection({ ...rpcRecord(unregistered, ['sourceRef', 'entry']), mode: 'check', scopeRef, spaceId })
  return { ...base, unregistered: { sourceRef: check.sourceRef, entry: check.entry } }
}

const version = (s: string) => fileUploadRevision(new TextEncoder().encode(s))
const note = 'refs/recovery.md'
const old = 'cold:45', fresh = 'cold:24', next = 'cold:15', adjacent = 'warm:8'
const route = '[cold](refs/recovery.md)'
const resource = (path: string): FileReadResource => ({ hostId: 'bench', zoneId: 'zone', workspaceId: 'bench',
  workspacePath: '/synthetic', zonePath: '/synthetic', path })

/** Each arm starts from identical synthetic bytes. Never accept an executable, caller files or a live client. */
async function replay(guarded: boolean, kind: 'withdraw' | 'replace') {
  const docs = new Map([['MEMORY.md', route + '\n'], [note, old + '\n' + adjacent]])
  const body = (key: string) => docs.get(key)!
  const client = { call: async (method: string, query: FileReadParams | FileWriteParams) => {
    const { path } = query
    if (!docs.has(path)) throw Error('Unexpected replay resource.')
    const content = body(path), revision = version(content)
    if (method === 'file.read') return { resource: resource(path), result: { status: 'read', document: { path, content, revision } } }
    if (method !== 'file.write' || !('content' in query)) throw Error('Unexpected replay operation.')
    if (query.expectedRevision !== revision) return { resource: resource(path), result: { status: 'conflict', observedRevision: revision } }
    docs.set(path, query.content)
    return { resource: resource(path), result: { status: 'written', revision: version(query.content) } }
  } } as unknown as Pick<AgentMuxRpcClient, 'call'>
  const ref = { scopeRef: 'cold', index: resource('MEMORY.md') }
  const inspect = () => manageKnowledgeMemory(client, { ...ref, action: 'inspect' })
  const edit = (before: string, after: string) => ({ path: note, expectedResource: resource(note),
    expectedRevision: version(body(note)), before, after, keep: [adjacent] })
  const begin = (action: 'withdraw' | 'replace' | 'reinstate', sourceRef: string, previousTicket?: string) =>
    manageKnowledgeMemory(client, { ...ref, action: 'begin', kind: action, sourceRef, path: note,
      indexRevision: version(body('MEMORY.md')), previousLine: previousTicket ? null : route,
      ...(previousTicket ? { previousTicket } : {}) })
  // Reproduce an absent draft. The legacy per-edit flow has no call when nothing was submitted.
  const pending = guarded ? await begin(kind, 'change') : undefined
  if (pending?.ticket) await manageKnowledgeMemory(client, { ...ref, action: 'finish', ticket: pending.ticket, draft: null })
  const observed = await inspect()
  const detected = observed.status === 'omitted' && observed.ticket === pending?.ticket
  const launch = memoryIndexForLaunch(body('MEMORY.md'))
  const invalidated = !launch.includes(note) && launch.includes('cold') &&
    observed.recall === (kind === 'withdraw' ? 'withdrawn' : 'hold')
  const preserved = body(note) === old + '\n' + adjacent
  // A repair after reviewing the original decision, followed by a distinct later decision.
  const repair = edit(old, kind === 'withdraw' ? '' : fresh)
  if (!guarded) await correctKnowledge(client, { mode: 'apply', scopeRef: 'cold', sourceRef: 'change', entry: repair })
  else if (pending?.ticket) await manageKnowledgeMemory(client, { ...ref, action: 'finish', ticket: pending.ticket, draft: repair })
  const removed = '<!-- amux-withdrawn:' + pending?.ticket + ' -->'
  const repaired = body(note) === (guarded && kind === 'withdraw' ? removed : repair.after) + '\n' + adjacent &&
    (!guarded || (await inspect()).status === (kind === 'withdraw' ? 'withdrawn' : 'current'))
  const later = kind === 'replace' ? edit(fresh, next)
    : guarded ? edit(removed, next) : edit(adjacent, next + '\n' + adjacent)
  let replayRejected = false
  if (guarded) {
    const changed = await begin(kind === 'withdraw' ? 'reinstate' : 'replace', 'approved-later', pending?.ticket)
    if (pending?.ticket) {
      const stale = await manageKnowledgeMemory(client, { ...ref, action: 'finish', ticket: pending.ticket, draft: later })
      replayRejected = stale.code === 'STALE_TICKET' && version(body(note)) === later.expectedRevision
    }
    if (changed.ticket) await manageKnowledgeMemory(client, { ...ref, action: 'finish', ticket: changed.ticket, draft: later })
  } else await correctKnowledge(client, { mode: 'apply', scopeRef: 'cold', sourceRef: 'approved-later', entry: later })
  const subsequent = body(note).trim() === next + '\n' + adjacent &&
    (!guarded || (await inspect()).recall === 'current')
  return { detected, invalidated, preserved, repaired, subsequent, replayRejected: guarded ? replayRejected : null }
}

/** Shared deterministic AMUX Mem Bench controls for Dreaming and the independent workflow runner. */
export async function runMemoryBench(kind: 'withdraw' | 'replace') {
  const baseline = await replay(false, kind), candidate = await replay(true, kind)
  const pass = !baseline.detected && !baseline.invalidated && baseline.preserved && baseline.repaired && baseline.subsequent &&
    candidate.detected && candidate.invalidated && candidate.preserved && candidate.repaired && candidate.subsequent && candidate.replayRejected === true
  return { suite: 'amux-mem-bench/v1' as const, kind, baseline, candidate, pass }
}

export async function reviewKnowledgeMemory(client: Pick<AgentMuxRpcClient, 'call'>, input: MemoryReview) {
  const request = parseMemoryReview(input)
  const { unregistered, ...address } = request
  const inspect = (includeContent: 'entry' | false = false) => manageKnowledgeMemory(client, { ...address, action: 'inspect', includeContent })
  const { content: row, ...observation } = await inspect(unregistered ? 'entry' : false)
  const base = { observation, adoption: 'requires-separate-decision' as const }
  // Only the reviewing Agent can establish an effective decision. A missing
  // marker alone supplies neither evidence nor permission to change a note.
  if (unregistered && (observation.status === 'untracked' || observation.status === 'current')) {
    const { entry } = unregistered
    const path = address.index.path.slice(0, -'MEMORY.md'.length) + entry.path
    if (!entry.before || entry.path === 'MEMORY.md' || !sameKnowledgeZone(entry.expectedResource, address.index) ||
      entry.expectedResource.path !== path) return { ...base, status: 'inconclusive' as const }
    // A verified receipt covers the last save, not a later decision that never got a ticket.
    if (observation.status === 'current') {
      const tag = '- `memory:' + request.scopeRef + '` '
      if (!row || observation.path !== entry.path || observation.entryRevision !== entry.expectedRevision ||
        (row !== entry.before && row !== entry.after) || [entry.before, entry.after].some(line =>
          !line.startsWith(tag) || !line.slice(tag.length).trim() || /[\r\n]/u.test(line)))
        return { ...base, status: 'inconclusive' as const }
    }
    const preview = await reconcile(client, {
      ...unregistered, mode: 'check', scopeRef: request.scopeRef, ...(address.spaceId ? { spaceId: address.spaceId } : {})
    }, entry, (body, candidate) => withinMemoryScope(request.scopeRef, 'review', entry, body, candidate))
    if (preview.observedRevision !== entry.expectedRevision || !['current', 'different'].includes(preview.status))
      return { ...base, status: 'inconclusive' as const }
    const current = await inspect()
    if (current.status !== observation.status || current.indexRevision !== observation.indexRevision)
      return { ...base, observation: current, status: 'inconclusive' as const }
    if (preview.status === 'current') return { ...base, status: 'unchanged' as const }
    return { ...base, status: 'candidate' as const, proposal: 'review-unregistered-correction' as const,
      entryRevision: preview.observedRevision, check: 'confirm-effective-decision-and-scope' as const }
  }
  if (observation.status === 'current' || observation.status === 'withdrawn') return { ...base, status: 'unchanged' as const }
  if (observation.status !== 'omitted') return { ...base, status: 'inconclusive' as const }
  const comparison = await runMemoryBench(observation.kind === 'withdraw' ? 'withdraw' : 'replace')
  const current = await inspect()
  if (current.status !== 'omitted' || current.ticket !== observation.ticket || current.indexRevision !== observation.indexRevision)
    return { ...base, observation: current, status: 'inconclusive' as const }
  if (!comparison.pass) return { ...base, comparison, status: 'inconclusive' as const }
  return { ...base, comparison, status: 'candidate' as const, check: 'confirm-original-task-ended-without-save' as const,
    proposal: observation.kind === 'withdraw' ? 'hold-withdrawal-until-cleanup' as const : 'verify-draft-before-completion' as const }
}

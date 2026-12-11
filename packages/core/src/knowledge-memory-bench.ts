import type { AgentMuxRpcClient } from './public-rpc-client.js'
import { fileUploadRevision, type FileReadParams, type FileReadResource, type FileWriteParams } from './public-rpc-files.js'
import { rpcRecord } from './rpc-data.js'
import { correctKnowledge } from './knowledge-correction.js'
import { manageKnowledgeMemory, memoryIndexForLaunch, parseMemoryRequest, type MemoryRequest } from './knowledge-memory.js'

export type MemoryReview = Omit<Extract<MemoryRequest, { action: 'inspect' }>, 'action'>
export function parseMemoryReview(input: unknown): MemoryReview {
  const request = parseMemoryRequest({ ...rpcRecord(input, ['scopeRef', 'index', 'spaceId']), action: 'inspect' })
  return { scopeRef: request.scopeRef, index: request.index, ...(request.spaceId ? { spaceId: request.spaceId } : {}) }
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
  const edit = (before: string, after: string) => ({ path: note, expectedResource: resource(note),
    expectedRevision: version(body(note)), before, after, keep: [adjacent] })
  const begin = (action: 'withdraw' | 'replace' | 'reinstate', sourceRef: string, previousTicket?: string) =>
    manageKnowledgeMemory(client, { ...ref, action: 'begin', kind: action, sourceRef, path: note,
      indexRevision: version(body('MEMORY.md')), previousLine: previousTicket ? null : route,
      ...(previousTicket ? { previousTicket } : {}) })
  // Reproduce an absent draft. The legacy per-edit flow has no call when nothing was submitted.
  const pending = guarded ? await begin(kind, 'change') : undefined
  if (pending?.ticket) await manageKnowledgeMemory(client, { ...ref, action: 'finish', ticket: pending.ticket, draft: null })
  const observed = await manageKnowledgeMemory(client, { ...ref, action: 'inspect' })
  const detected = observed.status === 'omitted' && observed.ticket === pending?.ticket
  const launch = memoryIndexForLaunch(body('MEMORY.md'))
  const invalidated = !launch.includes(note) && launch.includes('cold') &&
    observed.recall === (kind === 'withdraw' ? 'withdrawn' : 'hold')
  const preserved = body(note) === old + '\n' + adjacent
  // A repair after reviewing the original decision, followed by a distinct later decision.
  const repair = edit(old, kind === 'withdraw' ? '' : fresh)
  if (guarded && pending?.ticket) await manageKnowledgeMemory(client, { ...ref, action: 'finish', ticket: pending.ticket, draft: repair })
  else await correctKnowledge(client, { mode: 'apply', scopeRef: 'cold', sourceRef: 'change', entry: repair })
  const removed = '<!-- amux-withdrawn:' + pending?.ticket + ' -->'
  const checked = await manageKnowledgeMemory(client, { ...ref, action: 'inspect' })
  const repaired = body(note) === (guarded && kind === 'withdraw' ? removed : repair.after) + '\n' + adjacent &&
    (!guarded || checked.status === (kind === 'withdraw' ? 'withdrawn' : 'current'))
  const later = edit(kind === 'withdraw' ? adjacent : fresh, kind === 'withdraw' ? next + '\n' + adjacent : next)
  let replayRejected = false
  if (guarded) {
    if (kind === 'withdraw') {
      later.before = removed
      later.after = next
    }
    const changed = await begin(kind === 'withdraw' ? 'reinstate' : 'replace', 'approved-later', pending?.ticket)
    if (pending?.ticket) {
      const stale = await manageKnowledgeMemory(client, { ...ref, action: 'finish', ticket: pending.ticket, draft: later })
      replayRejected = stale.code === 'STALE_TICKET' && version(body(note)) === later.expectedRevision
    }
    if (changed.ticket) await manageKnowledgeMemory(client, { ...ref, action: 'finish', ticket: changed.ticket, draft: later })
  } else await correctKnowledge(client, { mode: 'apply', scopeRef: 'cold', sourceRef: 'approved-later', entry: later })
  const latest = await manageKnowledgeMemory(client, { ...ref, action: 'inspect' })
  const subsequent = body(note).trim() === next + '\n' + adjacent && (!guarded || latest.recall === 'current')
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
  const observation = await manageKnowledgeMemory(client, { ...request, action: 'inspect' })
  const base = { observation, adoption: 'requires-separate-decision' as const }
  if (observation.status === 'current' || observation.status === 'withdrawn') return { ...base, status: 'unchanged' as const }
  if (observation.status !== 'omitted') return { ...base, status: 'inconclusive' as const }
  const comparison = await runMemoryBench(observation.kind === 'withdraw' ? 'withdraw' : 'replace')
  const current = await manageKnowledgeMemory(client, { ...request, action: 'inspect' })
  if (current.status !== 'omitted' || current.ticket !== observation.ticket || current.indexRevision !== observation.indexRevision)
    return { ...base, observation: current, status: 'inconclusive' as const }
  if (!comparison.pass) return { ...base, comparison, status: 'inconclusive' as const }
  return { ...base, comparison, status: 'candidate' as const, check: 'confirm-original-task-ended-without-save' as const,
    proposal: observation.kind === 'withdraw' ? 'hold-withdrawal-until-cleanup' as const : 'verify-draft-before-completion' as const }
}

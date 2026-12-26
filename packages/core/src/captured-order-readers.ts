import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { capturedConversationProcessHeader } from './conversation-process-detail.js'
import { conversationRevision } from './conversation-stream.js'
import { checkpointSpan } from './captured-order-checkpoints.js'
import { assertPortableOrder } from './captured-order-format.js'
import { readCurrentSessionDatabase } from './agent-session-database.js'
import type { AgentMuxFileAgentSessionStore } from './agent-session-store.js'
import type { AgentTimelineItem } from './types.js'

type Store = AgentMuxFileAgentSessionStore
type Reader = new (path: string) => Pick<Store, 'readCapturedHistory' | 'applyTimelineMutation' | 'captureRecovery'> &
  Partial<Pick<Store, 'loadTimeline'>>
type Coverage = readonly Reader[] | 'inline' | 'unknown'

/** Local deployment inventory. Include every direct reader/writer, recovery
 * tool and rollback build, or specify unknown. RPC clients do not open SQLite. */
export interface AgentMuxCapturedOrderCompatibility {
  expectedIncarnation: string
  checkpoints?: boolean
  readers: { direct: Coverage; rollback: Coverage; recovery: Coverage }
}

type Prepare = (path: string) => Promise<{ store: Store; activate: (incarnation: string) => Promise<void> }>

export async function compatibleOrderMode({ direct, rollback, recovery }: AgentMuxCapturedOrderCompatibility['readers'],
  prepare: Prepare, checkpoints = false) {
  const groups = [direct, rollback, recovery]
  if (groups.includes('inline')) return 'inline' as const
  const builds = new Set<Reader>()
  for (const group of groups) {
    if (!Array.isArray(group) || !group.length) return 'unknown' as const
    for (const build of group) builds.add(build)
  }
  for (const build of builds) {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'amux-order-reader-'))
    try { await checkReader(root, build, prepare, checkpoints) }
    finally { await rm(root, { recursive: true, force: true }) }
  }
  return checkpoints ? 'checkpoints-v1' as const : 'reference-v1' as const
}

// Exercise the supplied build in isolation. Never hand it the real path,
// credentials or Session content. A version label cannot prove this behavior.
async function checkReader(root: string, Reader: Reader, prepare: Prepare, checkpoints: boolean) {
  const path = join(root, 'probe.sqlite')
  const { store, activate } = await prepare(path)
  const id = 'order-probe'
  await store.compareAndSwap(null, {
    kind: 'agent', agentSessionId: id, hostId: 'local', providerId: id, executorId: id, workspacePath: root,
    run: { runId: id }, retiredRuns: [], hookBindingId: id, hookToken: id, createdAt: 1, updatedAt: 1
  })
  const items: AgentTimelineItem[] = Array.from({ length: checkpoints ? checkpointSpan * 2 + 3 : 9 }, (_, i) => ({
    id: 'capture-history-reader-probe-' + i, agentSessionId: id, kind: 'tool_call', source: 'native-hook',
    status: 'complete', createdAt: 10 + i, updatedAt: 10 + i, title: checkpoints && i === 1 ? id.repeat(500) : id,
    toolName: id, toolOutput: String(i)
  }))
  const revisions = items.map(conversationRevision)
  const expected = capturedConversationProcessHeader(items[1]!)
  const checkSummary = (db: DatabaseSync, storage: 'text' | 'blob') => {
    if (!checkpoints) return
    const row = db.prepare(`SELECT header_json FROM captured_process_headers
      WHERE session_id=? AND epoch=? AND sequence=2 AND record_id=? AND revision=?
        AND typeof(header_json)=? AND header_revision=?`)
      .get(id, epoch, items[1]!.id, revisions[1]!, storage, conversationRevision(expected))
    if (!row || storage === 'text' && !isDeepStrictEqual(JSON.parse(String(row.header_json)), expected))
      throw new Error('The Session reader probe could not confirm the requested summary representation.')
  }
  const inspect = (check = false) => {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      if (check) checkSummary(db, 'blob')
      const row = db.prepare(`SELECT incarnation,
        EXISTS(SELECT 1 FROM captured_order_tree_nodes WHERE typeof(record_id)='blob') AS mixed,
        EXISTS(SELECT 1 FROM captured_order_roots WHERE root_id<0) AS deferred FROM identity`).get()!
      return { incarnation: String(row.incarnation), mixed: !!row.mixed, deferred: !!row.deferred }
    } finally { db.close() }
  }
  const append = (writer: InstanceType<Reader>, item: AgentTimelineItem) =>
    writer.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  const epoch = (await append(store, items[0]!)).stream.epoch
  const { incarnation } = inspect()
  await activate(incarnation)
  for (const item of items.slice(1, -1)) await append(store, item)
  const features = inspect(true)
  if (!features.mixed || checkpoints && !features.deferred)
    throw new Error('The Session reader probe did not exercise the requested storage format.')

  async function verify(reader: InstanceType<Reader>, through: number) {
    let before: import('./captured-history-contract.js').CapturedOrderPosition = []
    const limit = checkpoints ? 12 : 3
    for (let n = through; n > 0; n -= limit) {
      const page = await reader.readCapturedHistory(id, { epoch, throughSequence: through, order: { through, before }, limit })
      if (page.stream.sequence !== through || page.stream.gaps.length || page.more !== (n > limit) ||
          page.records.length !== Math.min(limit, n) || page.records.some(({ item, sequence, revision }, i) =>
            sequence !== n - i || revision !== revisions[n - i - 1] || !isDeepStrictEqual(item, items[n - i - 1])))
        throw new Error('A direct Session reader did not preserve the original order and records.')
      before = page.nextOrderBefore ?? []
    }
  }

  const candidate = new Reader(path)
  if (checkpoints) {
    if (!candidate.loadTimeline) throw new Error('The Session reader lacks independent summary support.')
    // Make only this private fixture's second body unreadable. A reader
    // reconstructing the header from the original would otherwise pass.
    const db = new DatabaseSync(path)
    try {
      const key = [id, epoch, 2] as const
      const where = ' WHERE session_id=? AND epoch=? AND sequence=?'
      const body = db.prepare('SELECT item_json FROM captured_record_versions' + where).get(...key)?.item_json
      if (!(body instanceof Uint8Array)) throw new Error('Missing original Session probe frame.')
      const replace = db.prepare('UPDATE captured_record_versions SET item_json=?' + where)
      replace.run(Buffer.alloc(body.length), ...key)
      try {
        const preview = await candidate.loadTimeline(id, 'deferred')
        const second = preview.items[1]
        if (preview.stream?.gaps.length || !isDeepStrictEqual(second, expected))
          throw new Error('The Session reader could not read the independent tool summary.')
        checkSummary(db, 'blob')
      } finally { replace.run(body, ...key) }
    } finally { db.close() }
  }
  for (let cut = 1; cut < items.length; cut++) await verify(candidate, cut)
  await append(candidate, items.at(-1)!)
  await verify(store, items.length)
  const directory = join(root, 'snapshot')
  const recovered = await new Reader(path).captureRecovery(directory)
  const member = recovered.members.find(item => item.kind === 'session-database')
  if (!member || recovered.gaps.length || member.target !== path || recovered.revision !== incarnation ||
      !(await realpath(member.file)).startsWith(directory + sep) || (await lstat(member.file)).nlink !== 1)
    throw new Error('A Session reader could not recover an independent mixed snapshot.')
  const copy = await readCurrentSessionDatabase(member.file, { readOnly: true })
  if (!copy) throw new Error('The Session reader produced no recovery database.')
  try {
    if (copy.prepare('SELECT incarnation FROM identity').get()?.incarnation !== incarnation)
      throw new Error('The recovered Session identity changed.')
    await assertPortableOrder(copy)
    checkSummary(copy, 'text')
  } finally { copy.close() }
  const restored = (await prepare(member.file)).store
  for (let cut = 1; cut <= items.length; cut++) await verify(restored, cut)
}

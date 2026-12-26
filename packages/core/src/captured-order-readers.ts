import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assertPortableOrder } from './captured-order-format.js'
import { readCurrentSessionDatabase } from './agent-session-database.js'
import type { AgentMuxFileAgentSessionStore } from './agent-session-store.js'
import type { AgentTimelineItem } from './types.js'

type Store = AgentMuxFileAgentSessionStore
type Reader = new (path: string) => Pick<Store, 'readCapturedHistory' | 'applyTimelineMutation' | 'captureRecovery'>
type Coverage = readonly Reader[] | 'inline' | 'unknown'

/** Local deployment inventory. Include every direct reader/writer, recovery
 * tool and rollback build, or specify unknown. RPC clients do not open SQLite. */
export interface AgentMuxCapturedOrderCompatibility {
  expectedIncarnation: string
  readers: { direct: Coverage; rollback: Coverage; recovery: Coverage }
}

type Prepare = (path: string) => Promise<{ store: Store; activate: (incarnation: string) => Promise<void> }>

export async function compatibleOrderMode({ direct, rollback, recovery }: AgentMuxCapturedOrderCompatibility['readers'],
  prepare: Prepare) {
  const groups = [direct, rollback, recovery]
  if (groups.includes('inline')) return 'inline' as const
  const builds = new Set<Reader>()
  for (const group of groups) {
    if (!Array.isArray(group) || !group.length) return 'unknown' as const
    for (const build of group) builds.add(build)
  }
  for (const build of builds) {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'amux-order-reader-'))
    try { await checkReader(root, build, prepare) }
    finally { await rm(root, { recursive: true, force: true }) }
  }
  return 'reference-v1' as const
}

// Exercise the supplied build in isolation. Never hand it the real path,
// credentials or Session content. A version label cannot prove this behavior.
async function checkReader(root: string, Reader: Reader, prepare: Prepare) {
  const path = join(root, 'probe.sqlite')
  const { store, activate } = await prepare(path)
  const id = 'order-probe'
  await store.compareAndSwap(null, {
    kind: 'agent', agentSessionId: id, hostId: 'local', providerId: id, executorId: id, workspacePath: root,
    run: { runId: id }, retiredRuns: [], hookBindingId: id, hookToken: id, createdAt: 1, updatedAt: 1
  })
  const items: AgentTimelineItem[] = Array.from({ length: 9 }, (_, i) => ({
    id: 'capture-history-reader-probe-' + i, agentSessionId: id, kind: 'tool_call', source: 'native-hook',
    status: 'complete', createdAt: 10 + i, updatedAt: 10 + i, title: id, toolName: id, toolOutput: String(i)
  }))
  const inspect = () => {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      const row = db.prepare("SELECT incarnation, EXISTS(SELECT 1 FROM captured_order_tree_nodes WHERE typeof(record_id)='blob') AS mixed FROM identity").get()!
      return { incarnation: String(row.incarnation), mixed: !!row.mixed }
    } finally { db.close() }
  }
  const append = (writer: InstanceType<Reader>, item: AgentTimelineItem) =>
    writer.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  const epoch = (await append(store, items[0]!)).stream.epoch
  const { incarnation } = inspect()
  await activate(incarnation)
  for (const item of items.slice(1, -1)) await append(store, item)
  if (!inspect().mixed) throw new Error('The Session reader probe did not exercise any short references.')

  async function verify(reader: InstanceType<Reader>, through: number) {
    let before: import('./captured-history-contract.js').CapturedOrderPosition = []
    for (let n = through; n > 0; n -= 3) {
      const page = await reader.readCapturedHistory(id, { epoch, throughSequence: through, order: { through, before }, limit: 3 })
      if (page.stream.sequence !== through || page.stream.gaps.length || page.more !== (n > 3) ||
          page.records.length !== Math.min(3, n) || page.records.some(({ item, sequence }, i) =>
            sequence !== n - i || !item || item.id !== items[n - i - 1]!.id || item.toolOutput !== String(n - i - 1)))
        throw new Error('A direct Session reader did not preserve the original order and records.')
      before = page.nextOrderBefore ?? []
    }
  }

  const candidate = new Reader(path)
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
  } finally { copy.close() }
  const restored = (await prepare(member.file)).store
  for (let cut = 1; cut <= items.length; cut++) await verify(restored, cut)
}

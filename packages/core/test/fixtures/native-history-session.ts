import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { vi } from 'vitest'
import { AgentMuxClient } from '../../src/client.js'
import { AgentMuxFileAgentSessionStore } from '../../src/agent-session-store.js'
import type { AgentMuxStoredAgentSession } from '../../src/types.js'
import type { CtxmuxRunAdapter } from '../../src/ctxmux-run-adapter.js'

/** An inherited queue authority otherwise takes precedence over the fixture Store. */
export function withFixtureMessageQueue<T>(root: string, construct: () => T): T {
  const inheritedQueue = process.env.AGENTMUX_MESSAGE_QUEUE_PATH
  try {
    process.env.AGENTMUX_MESSAGE_QUEUE_PATH = join(root, 'global-messages.ndjson')
    return construct()
  } finally {
    if (inheritedQueue === undefined) delete process.env.AGENTMUX_MESSAGE_QUEUE_PATH
    else process.env.AGENTMUX_MESSAGE_QUEUE_PATH = inheritedQueue
  }
}

/** Own the reads of every client sharing one private history Store. */
export function historyFixtureClient(root: string, store: AgentMuxFileAgentSessionStore, construct: () => AgentMuxClient) {
  // Cancellation stops delivery before the fixture's physical I/O has settled.
  const pendingIo = new Set<Promise<unknown>>()
  function trackIo<T>(operation: Promise<T>): Promise<T> {
    pendingIo.add(operation)
    const settled = () => { pendingIo.delete(operation) }
    void operation.then(settled, settled)
    return operation
  }
  const read = store.load.bind(store)
  vi.spyOn(store, 'load').mockImplementation(() => trackIo(read()))
  const createClient = <T extends AgentMuxClient>(construct: () => T): T => {
    const client = withFixtureMessageQueue(root, construct)
    // A cancelled RPC stops delivering before Core finishes checking the original
    // record. Keep the entire read, including that final Store check, in the drain.
    const readRecord = client['withSessionRecordRead'].bind(client)
    client['withSessionRecordRead'] = (agentSessionId, read) => trackIo(readRecord(agentSessionId, read))
    // View release and observation also resolve the original Session outside a record read.
    const descriptor = client['historyDescriptor'].bind(client)
    client['historyDescriptor'] = (...args) => trackIo(descriptor(...args))
    // A native page may win the opening race. Releasing its view cancels
    // delivery, while the other source can still be opening the private Store.
    const reader = client['conversationReader'].bind(client)
    client['conversationReader'] = async (...args) => {
      const owner = await reader(...args)
      const open = owner.port.capturedOpening?.bind(owner.port)
      if (open) owner.port.capturedOpening = (...input) => trackIo(open(...input))
      return owner
    }
    // The queue's promise includes work already enqueued for its SQLite mutex.
    const queue = client['messageQueue']
    const withLock = queue['withLock'].bind(queue)
    queue['withLock'] = (operation, durableReceipt, transaction) => trackIo(withLock(operation, durableReceipt, transaction))
    return client
  }
  const client = createClient(construct)
  return { client, createClient, async dispose() {
    try { await client.dispose() }
    finally { while (pendingIo.size) await Promise.allSettled([...pendingIo]) }
  } }
}

/** Real built-in Provider → public Client → FileStore, with no Runtime connection or model. */
export async function nativeHistoryFixture(
  providerId: 'codex' | 'claude' | 'pi' | 'antigravity' | 'droid' | 'grok' | 'kimi',
  data: string | Buffer | ((root: string) => string),
  options: { nativeSessionId?: string; relativePath?: string; agentSessionId?: string; compiled?: boolean } = {}
) {
  const compiledEntry = options.compiled ? pathToFileURL(join(import.meta.dirname, '../../dist/index.js')).href : undefined
  const core = compiledEntry
    ? await import(/* @vite-ignore */ compiledEntry) as Pick<typeof import('../../src/index.js'), 'AgentMuxClient' | 'AgentMuxFileAgentSessionStore'>
    : { AgentMuxClient, AgentMuxFileAgentSessionStore }
  const root = await mkdtemp(join(tmpdir(), `agentmux-${providerId}-history-`))
  const path = join(root, options.relativePath ?? 'native.jsonl')
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, typeof data === 'function' ? data(root) : data)
  const storePath = join(root, 'agent-sessions.json')
  const store = new core.AgentMuxFileAgentSessionStore(storePath)
  const session: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: options.agentSessionId ?? 'private-agent', providerId,
    executorId: providerId, hostId: 'local', workspacePath: root, run: { runId: 'unchanged-private-run' },
    retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'private-binding', hookToken: 'private-token',
    nativeHandle: { kind: 'provider', providerId, sessionId: options.nativeSessionId ?? 'native-main', transcriptPath: path } }
  await store.compareAndSwap(null, session)
  const before = { native: await readFile(path), store: await readFile(storePath) }
  const { client, createClient, dispose } = historyFixtureClient(root, store, () => new core.AgentMuxClient({ store }))
  const kernel = (client as unknown as { kernel: CtxmuxRunAdapter }).kernel
  const controls = ['start', 'input', 'resize', 'stop', 'attach', 'status'].map((name) => vi.spyOn(kernel, name as 'start'))
  return { root, path, storePath, store, session, client, createClient, controls, before,
    bytes: async () => ({ native: await readFile(path), store: await readFile(storePath) }),
    close: async (removeDirectory: typeof rm = rm) => {
      const failures: unknown[] = []
      try { await dispose() } catch (error) { failures.push(error) }
      try { await removeDirectory(root, { recursive: true, force: true }) } catch (error) { failures.push(error) }
      if (failures.length) throw new AggregateError(failures, 'Native history fixture cleanup failed')
    } }
}

export const jsonl = (values: unknown[]) => values.map((value) => JSON.stringify(value)).join('\n') + '\n'

export async function seedUnrelatedHistory(f: Awaited<ReturnType<typeof nativeHistoryFixture>>) {
  const transcriptPath = join(f.root, 'unrelated.jsonl'), agentSessionId = 'unrelated-original-session'
  const sessionId = 'unrelated-native-source'
  await writeFile(transcriptPath, jsonl([{ type: 'user', uuid: 'unrelated-original', sessionId,
    message: { role: 'user', content: 'Unrelated original history' } }]))
  await f.store.compareAndSwap(null, { ...f.session, agentSessionId, run: { runId: 'unrelated-original-run' },
    hookBindingId: 'unrelated-binding', hookToken: 'unrelated-token',
    nativeHandle: { kind: 'provider', providerId: 'claude', sessionId, transcriptPath } })
  return agentSessionId
}

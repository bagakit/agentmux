import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxCreationAuthority } from '../src/agent-creation-authority.js'
import { AgentMuxFileAgentSessionStore, type AgentMuxAgentSessionStore } from '../src/agent-session-store.js'
import { normalizeAgentContinuityPolicy } from '../src/agent-session-recovery/continuity-contract.js'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

async function dispatchFixture(replySuffix = '') {
  const h = await rpcOwnerFixture(['caller', 'recipient'])
  const queue = new DurableAgentMuxMessageQueue(h.client.agentMessageQueuePath())
  const server = new AgentMuxControlServer({ socketPath: join(h.root, 'dispatch.sock'), coreClients: h.coreClients })
  await server.start()
  const endpoint = { transport: 'unix' as const, path: server.path }
  const reader = await connectAgentMuxRpc({ endpoint })
  const managed = await connectAgentMuxRpc({ endpoint, credentials: h.credentials })
  const append = (id: string, sender: string, senderRunId: string, recipient: string, replyTo: string | null,
    recipientRunId: string | null = 'run-' + recipient) => queue.append({
    messageId: id, operationId: 'operation-' + id, createdAt: 1,
    sender: { kind: 'agent-session', agentSessionId: sender }, recipient: { kind: 'agent-session', agentSessionId: recipient },
    senderSessionId: sender, senderRunId, recipientSessionId: recipient, recipientRunId,
    threadId: 'work', correlationId: id, replyTo, workspaceId: null, body: 'Original ' + id + (replyTo ? replySuffix : '')
  })
  await append('source', 'caller', 'run-caller', 'recipient', null)
  await h.client.openDispatch({ capability: h.capability, callerAgentSessionId: 'caller', sourceMessageId: 'source' })
  await append('reply', 'recipient', 'earlier-run', 'caller', 'source')
  const db = new DatabaseSync(h.store.path)
  return { ...h, db, queue, append, read: () => reader.call('message.dispatch.read', { hostId: 'local', sourceMessageId: 'source' }),
    managedRead: () => managed.call('message.dispatch.read', { sourceMessageId: 'source' }),
    close: async () => { vi.restoreAllMocks(); db.close(); await managed.dispose(); await reader.dispose(); await server.stop(); await h.close() } }
}

async function measureDispatch(f: Awaited<ReturnType<typeof dispatchFixture>>, managed = false) {
  const ids: string[] = []
  const replyReads: string[] = []
  let replyBytes = 0
  let chainBytes = 0
  let returned = 0
  let ingress = 0
  const prepare = DatabaseSync.prototype.prepare
  const queries = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
    const stmt = prepare.call(this, sql)
    if (sql.includes('INDEXED BY message_reply_chain')) {
      const all = stmt.all.bind(stmt)
      stmt.all = (...parameters: unknown[]) => {
        const rows = Reflect.apply(all, undefined, parameters)
        for (const row of rows) for (const value of Object.values(row)) {
          if (typeof value === 'string') chainBytes += Buffer.byteLength(value)
        }
        return rows
      }
    } else if (/FROM sessions WHERE id=\?|FROM messages m/i.test(sql)) {
      const get = stmt.get.bind(stmt)
      stmt.get = (...parameters: unknown[]) => {
        const row = Reflect.apply(get, undefined, parameters)
        if (typeof row?.original === 'string' && parameters[0] !== 'source') {
          replyReads.push(String(parameters[0]))
          replyBytes += Buffer.byteLength(row.original)
        } else if (typeof row?.json === 'string') {
          ids.push(String(parameters[0]))
          // The public ingress still returns a complete authenticated Session.
          if (managed && ids.length === 1) ingress = Buffer.byteLength(row.json)
          else returned += Buffer.byteLength(row.json)
        }
        return row
      }
    }
    return stmt
  })
  try {
    const result = await (managed ? f.managedRead() : f.read())
    if (managed) expect(ingress).toBeGreaterThan(0)
    // Managed readers also authenticate at ingress and on both sides of the reply read.
    expect(ids.slice(0, -2)).toEqual(managed ? ['caller', 'caller', 'caller'] : [])
    expect(ids.slice(-2).sort()).toEqual(['caller', 'recipient'])
    expect(returned).toBeGreaterThan(0)
    return { result, returned, ingress, replyReads, replyBytes, chainBytes }
  } finally { queries.mockRestore() }
}

it.each([1, 16])('joins each of %i ordinary Dispatch replies once and keeps journal sequence', async count => {
  const f = await dispatchFixture()
  try {
    const expected = ['reply']
    for (let i = 1; i < count; i++) {
      const id = 'reply-' + i
      if (i % 2) await f.append(id, 'caller', 'run-caller', 'recipient', 'reply')
      else await f.append(id, 'recipient', 'run-recipient', 'caller', 'source')
      expected.push(id)
    }
    const { result, replyReads, replyBytes, chainBytes } = await measureDispatch(f)
    expect(result.replies.map(item => item.envelope.messageId)).toEqual(expected)
    expect(result.replies.map(item => item.envelope.body)).toEqual(expected.map(id => 'Original ' + id))
    expect(result.identityDiagnostics).toMatchObject([{ agentSessionId: 'recipient', runId: 'earlier-run' }])
    expect(chainBytes).toBeGreaterThan(0)
    expect(chainBytes).toBeLessThan(replyBytes)
    expect(replyReads.sort()).toEqual(expected.sort())
  } finally { await f.close() }
})

it('keeps reply bodies out of the Dispatch index read while returning the entire original once', async () => {
  const measure = async (suffix: string) => {
    const f = await dispatchFixture(suffix)
    try {
      const { result, replyReads, replyBytes, chainBytes } = await measureDispatch(f)
      expect(result.replies.map(item => item.envelope.body)).toEqual(['Original reply' + suffix])
      expect(replyReads).toEqual(['reply'])
      expect(chainBytes).toBeGreaterThan(0)
      return { chainBytes, replyBytes }
    } finally { await f.close() }
  }
  const suffix = '原文'.repeat(8192)
  const small = await measure(''), large = await measure(suffix)
  expect(large.replyBytes - small.replyBytes).toBe(Buffer.byteLength(suffix))
  expect(large.chainBytes).toBe(small.chainBytes)
})

it('reports an indexed reply with a damaged identity or missing original instead of omitting it', async () => {
  const f = await dispatchFixture()
  const db = new DatabaseSync(f.queue.path)
  try {
    const rename = db.prepare(`UPDATE records SET json=json_set(json,'$.envelope.messageId',?)
      WHERE sequence=(SELECT message_sequence FROM messages WHERE message_id='reply')`)
    expect(rename.run('source\0invalid').changes).toBe(1)
    await expect(f.read()).rejects.toMatchObject({ code: 'MESSAGE_ENVELOPE_INVALID' })
    rename.run('reply')
    expect(db.prepare("DELETE FROM messages WHERE message_id='reply'").run().changes).toBe(1)
    await expect(f.read()).rejects.toMatchObject({ code: 'DISPATCH_MESSAGE_UNAVAILABLE' })
  } finally { db.close(); await f.close() }
})

it('uses the original delivery condition for Dispatch admission without rewriting the reply', async () => {
  const f = await dispatchFixture()
  try {
    const original = await f.append('pending', 'caller', 'run-caller', 'recipient', 'reply', null)
    await expect(f.read()).rejects.toMatchObject({ code: 'DISPATCH_MESSAGE_INVALID' })
    const condition = { expectedRun: { runId: 'pending-run' }, afterSubmissionId: null }
    await f.queue.preparePrompt('pending', async () => condition)
    const first = await f.read()
    expect(first.replies[1]).toMatchObject({ envelope: original.envelope, promptCondition: condition, delivery: { state: 'queued' } })
    expect(first.identityDiagnostics).toContainEqual(expect.objectContaining({ agentSessionId: 'recipient', runId: 'pending-run' }))
    await f.queue.recordDelivery('pending', 'delivered', 2)
    expect((await f.read()).replies[1]).toMatchObject({ envelope: original.envelope, promptCondition: condition, delivery: { state: 'delivered' } })
  } finally { await f.close() }
})

it('reads each participant once for the full Dispatch including replies without an event', async () => {
  const f = await dispatchFixture()
  try {
    const { result: first } = await measureDispatch(f)
    expect(first.replies.map(reply => reply.envelope.messageId)).toEqual(['reply'])
    expect(first.identityDiagnostics).toMatchObject([{ agentSessionId: 'recipient', runId: 'earlier-run', code: 'DISPATCH_IDENTITY_UNAVAILABLE' }])
    const recipient = (await f.store.readMetadata('recipient'))!
    await f.store.compareAndSwap(recipient, { ...recipient, run: { runId: 'earlier-run' }, retiredRuns: [recipient.run],
      updatedAt: recipient.updatedAt + 1 })
    const policy = normalizeAgentContinuityPolicy(undefined)
    const measure = async (count: number) => {
      const caller = (await f.store.readMetadata('caller'))!
      const operations = Array.from({ length: count }, (_, i) => ({ operationId: 'active-' + i,
        agentSessionId: 'caller', trigger: 'startup', previousRun: caller.run, kind: 'reattachable', reason: 'reattachable',
        policy, admittedAt: 1, observedAt: 1, rechecks: 0, evidence: { kind: 'run-running', observedAt: 1 } } as const))
      await f.store.compareAndSwap(caller, { ...caller, continuity: operations[0]!,
        continuityOperations: Object.fromEntries(operations.map(op => [op.operationId, op])),
        continuityExecutors: Object.fromEntries(operations.map(op => [op.operationId, { args: [op.operationId] }])) })
      const source = Number(f.db.prepare('SELECT sum(length(CAST(json AS BLOB))) AS bytes FROM sessions').get()!.bytes)
      const { result, returned } = await measureDispatch(f)
      expect(result.identityDiagnostics).toEqual([])
      expect(result.replies).toEqual(first.replies)
      const managed = await measureDispatch(f, true)
      expect(managed.result).toEqual(result)
      expect(managed.result.dispatch).toEqual(first.dispatch)
      const reopened = await new AgentMuxFileAgentSessionStore(f.store.path).readMetadata('caller')
      expect(Object.values(reopened!.continuityOperations!)).toEqual(operations)
      return { source, returned, authorized: managed.returned, ingress: managed.ingress }
    }
    const small = await measure(4), large = await measure(512)
    expect(large.source).toBeGreaterThan(small.source * 20)
    expect(large.ingress).toBeLessThanOrEqual(large.source)
    expect(large.authorized).toBe(small.authorized)
    expect(large.returned).toBe(small.returned)
  } finally { await f.close() }
})

it('diagnoses only the original participant identity while retaining malformed and missing sources', async () => {
  const f = await dispatchFixture()
  try {
    const caller = (await f.store.readMetadata('caller'))!
    const update = f.db.prepare("UPDATE sessions SET json=? WHERE id='caller'")
    const issues = async () => {
      const result = await f.read()
      expect(result.replies.map(reply => reply.envelope.messageId)).toEqual(['reply'])
      return result.identityDiagnostics.filter(issue => issue.agentSessionId === 'caller').map(issue => issue.code)
    }
    // SQLite accepts trailing commas, but the Session document requires strict JSON.
    for (const row of [JSON.stringify(caller).slice(0, -1) + ',}', JSON.stringify({ ...caller, agentSessionId: 'other' }),
      JSON.stringify({ ...caller, retiredRuns: [caller.run] }), JSON.stringify({ ...caller, run: null })]) {
      update.run(row)
      expect.soft(await issues()).toEqual(['AGENT_SESSION_STORE_READ_UNCONFIRMED'])
    }
    for (const replacement of [{ ...caller, hostId: 'other-host' }, { ...caller, run: { runId: 'another-run' } }]) {
      update.run(JSON.stringify(replacement))
      expect(await issues()).toEqual(['DISPATCH_IDENTITY_UNAVAILABLE'])
    }
    update.run(JSON.stringify({ ...caller, continuityOperations: { unrelated: {} } }))
    await expect(f.store.readMetadata('caller')).rejects.toMatchObject({ code: 'INVALID_AGENT_CONTINUITY_TRIGGER' })
    expect.soft(await issues()).toEqual([])
    f.db.prepare("DELETE FROM sessions WHERE id='caller'").run()
    expect(await issues()).toEqual(['DISPATCH_IDENTITY_UNAVAILABLE'])
  } finally { await f.close() }
})

it.each([
  ['hostId', 'UNKNOWN_AGENT_SESSION'],
  ['agentSessionId', 'AGENT_SESSION_STORE_READ_UNCONFIRMED'],
  ['capabilityHash', 'AGENT_CAPABILITY_INVALID']
])('checks managed authority before reading replies and rejects a changed %s before returning the Dispatch', async (field, code) => {
  const f = await dispatchFixture()
  try {
    const change = vi.fn(() => {
      f.db.prepare("UPDATE sessions SET json=json_set(json,?,'replaced') WHERE id='caller'").run('$.' + field)
    })
    const prepare = DatabaseSync.prototype.prepare
    vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.includes('INDEXED BY message_reply_chain')) change()
      return prepare.call(this, sql)
    })
    // Start inside Core to isolate the first journal check from RPC ingress.
    const entered = vi.spyOn(DurableAgentMuxMessageQueue.prototype, 'readDispatch')
    await expect(f.client.readDispatch({ sourceMessageId: 'source', caller: { ...f.credentials, capability: 'invalid' } }))
      .rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    expect(entered).toHaveBeenCalledOnce()
    expect(change).not.toHaveBeenCalled()
    await expect(f.managedRead()).rejects.toMatchObject({ code })
    expect(change).toHaveBeenCalledOnce()
    expect(f.inner.kernel.input).not.toHaveBeenCalled()
  } finally { await f.close() }
})

it('public message and Dispatch reads retain the original Runtime identity without loading damaged signing material', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amx-read-signing-'))
  const authority = new AgentMuxCreationAuthority({ stateDirectory: directory, runtimeId: 'original-runtime' })
  class Client extends AgentMuxClient {
    constructor(options: { store: AgentMuxAgentSessionStore }) { super({ ...options, creationAuthority: authority }) }
  }
  const h = await rpcOwnerFixture(['caller', 'recipient'], { AgentMuxClient: Client, AgentMuxFileAgentSessionStore })
  const queue = new DurableAgentMuxMessageQueue(h.client.agentMessageQueuePath())
  const server = new AgentMuxControlServer({ socketPath: join(h.root, 'read.sock'), coreClients: h.coreClients })
  await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path }, credentials: h.credentials })
  try {
    await queue.append({ messageId: 'local-message', operationId: 'local-operation', createdAt: 1,
      sender: { kind: 'agent-session', agentSessionId: 'caller' }, recipient: { kind: 'agent-session', agentSessionId: 'recipient' },
      senderSessionId: 'caller', senderRunId: 'run-caller', recipientSessionId: 'recipient', recipientRunId: 'run-recipient',
      threadId: 'local-thread', correlationId: 'local-message', replyTo: null, workspaceId: null, body: 'Original local work.' })
    await h.client.openDispatch({ capability: h.capability, callerAgentSessionId: 'caller', sourceMessageId: 'local-message' })
    const target = { runtimeId: 'remote-runtime', agentSessionId: 'recipient', runId: 'remote-run' }
    await h.client.prepareFederatedMessage({ caller: h.credentials, target, targetKeyFingerprint: 'f'.repeat(64),
      text: 'Retained remote work.', operationId: 'remote-operation', messageId: 'remote-message' })
    await h.client.openDispatch({ capability: h.capability, callerAgentSessionId: 'caller', sourceMessageId: 'remote-message' })
    const identityFile = join(directory, 'agent-creation-identity.json')
    await writeFile(identityFile, 'damaged original signing material')
    const keyReads = vi.spyOn(authority, 'identity')
    const listing = await rpc.call('message.ls', { direction: 'outgoing' }).catch(error => ({ messages: [], readIssue: String(error) }))
    expect(listing.messages.map(message => message.envelope.messageId)).toEqual(['remote-message', 'local-message'])
    expect((await rpc.call('message.read', { messageId: 'remote-message' })).message?.envelope.senderRuntimeId).toBe('original-runtime')
    expect((await rpc.call('message.events', {})).events.length).toBeGreaterThan(0)
    expect((await rpc.call('message.dispatch.ls', {})).dispatches).toHaveLength(2)
    expect((await rpc.call('message.dispatch.read', { sourceMessageId: 'local-message' })).dispatch.sourceMessageId).toBe('local-message')
    expect((await rpc.call('message.dispatch.read', { sourceMessageId: 'remote-message' })).identityDiagnostics).toEqual([])
    expect(keyReads).not.toHaveBeenCalled()
    await expect(h.client.prepareFederatedMessage({ caller: h.credentials, target, targetKeyFingerprint: 'f'.repeat(64),
      text: 'A new signed operation.', operationId: 'new-remote-operation', messageId: 'new-remote-message' })).rejects.toThrow(/identity|authority/i)
    expect(await readFile(identityFile, 'utf8')).toBe('damaged original signing material')
    const unknown = new AgentMuxClient({ store: h.store })
    await (unknown as unknown as { registry: { load(hostId: string): Promise<void> } }).registry.load('local')
    const unknownServer = new AgentMuxControlServer({ socketPath: join(h.root, 'unknown-runtime.sock'), coreClients: () => [{ hostId: 'local', client: unknown }] })
    await unknownServer.start()
    const managed = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: unknownServer.path }, credentials: h.credentials })
    const trusted = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: unknownServer.path } })
    try {
      expect((await managed.call('message.ls', { direction: 'outgoing' })).messages.map(message => message.envelope.messageId)).toEqual(['local-message'])
      expect((await managed.call('message.dispatch.ls', {})).dispatches).toHaveLength(1)
      expect((await trusted.call('message.ls', { hostId: 'local', participantSessionId: 'caller', direction: 'outgoing' })).messages).toHaveLength(2)
      const retained = await trusted.call('message.dispatch.read', { sourceMessageId: 'remote-message', hostId: 'local' })
      expect(retained.dispatch?.sourceMessageId).toBe('remote-message')
      expect(retained.identityDiagnostics.some(issue => issue.code === 'DISPATCH_IDENTITY_UNAVAILABLE')).toBe(true)
    } finally { await managed.dispose(); await trusted.dispose(); await unknownServer.stop(); await unknown.dispose() }
    expect(h.inner.kernel.input).not.toHaveBeenCalled(); expect(h.inner.kernel.stop).not.toHaveBeenCalled()
  } finally { await rpc.dispose(); await server.stop(); await h.close(); await rm(directory, { recursive: true, force: true }) }
})

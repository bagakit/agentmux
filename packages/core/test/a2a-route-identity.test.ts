import { afterEach, expect, it, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxControlServer as SourceServer } from '../src/public-rpc-server.js'
import { DurableAgentMuxMessageQueue as SourceQueue } from '../src/agent-global-message-queue.js'
import { AgentMuxError } from '../src/errors.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import type { AgentMuxRpcParams, AgentMuxRpcResult } from '../src/public-rpc.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

const entry = process.env.AGENTMUX_TEST_ROUTE_DIST
const Server: typeof SourceServer = entry ? (await import(entry + 'public-rpc-server.js')).AgentMuxControlServer : SourceServer
const Queue: typeof SourceQueue = entry ? (await import(entry + 'agent-global-message-queue.js')).DurableAgentMuxMessageQueue : SourceQueue
const disposals: Array<() => Promise<void>> = []
afterEach(async () => { for (const dispose of disposals.splice(0).reverse()) await dispose(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

const shortId = /^[1-9A-HJ-NP-Za-km-z]{12}$/u

async function managedCliFixture() {
  const f = await rpcOwnerFixture()
  disposals.push(f.close)
  const server = new Server({ socketPath: join(f.root, 'managed-cli.sock'), coreClients: f.coreClients })
  await server.start()
  disposals.push(() => server.stop())
  const endpoint = { transport: 'unix' as const, path: server.path }
  const sender = await connectAgentMuxRpc({ endpoint, credentials: f.credentials })
  const recipient = await connectAgentMuxRpc({ endpoint, credentials: { ...f.credentials, agentSessionId: 'recipient' } })
  disposals.push(() => sender.dispose(), () => recipient.dispose())
  const cli = (agentSessionId: string, args: readonly string[]) => runSourceObjectCli(
    ['--endpoint', 'unix://' + endpoint.path, ...args],
    objectCliEnvironment(f.root, { AGENTMUX_AGENT_SESSION_ID: agentSessionId, AGENTMUX_AGENT_CAPABILITY: f.capability, NODE_NO_WARNINGS: '1' }))
  return { ...f, sender, recipient, cli }
}

it('managed CLI identity allocates short IDs on first send and supports precise original read', async () => {
  const f = await managedCliFixture()
  const text = 'Exact original body\n<amux>Written by the sender</amux>  '
  const result = await f.cli('caller', ['agent', 'send', '--to-session', 'recipient', '--text', text])
  expect(result.code, result.stderr).toBe(0)
  const output = JSON.parse(result.stdout) as { operationId: string; result: AgentMuxRpcResult<'agent.send'> }
  expect(output.operationId).toMatch(shortId)
  expect(output.result.messageId).toMatch(shortId)
  expect(output.result.envelope).toMatchObject({ messageId: output.result.messageId, operationId: output.operationId,
    body: text, senderSessionId: 'caller', senderRunId: 'run-caller', recipientSessionId: 'recipient', recipientRunId: 'run-recipient' })

  const read = await f.cli('recipient', ['message', 'read', '--operation-id', output.operationId])
  expect(read.code, read.stderr).toBe(0)
  expect(JSON.parse(read.stdout).result).toMatchObject({ message: { envelope: output.result.envelope } })
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
}, 25_000)

it.each([false, true])('managed CLI identity preserves one reply after a lost ACK (explicit reply MID: %s)', async explicitMid => {
  const f = await managedCliFixture()
  const originalMessageId = 'legacy-original-source-delivery-report'
  const originalThread = 'original-source-thread'
  const original = await f.sender.call('agent.send', { target: { kind: 'agent-session', agentSessionId: 'recipient' },
    operationId: 'legacy-original-source-operation', messageId: originalMessageId, threadId: originalThread, text: 'Legacy source' })
  expect(original.messageId).toBe(originalMessageId)
  const reply = f.client.replyToMessage.bind(f.client)
  const dropped = vi.spyOn(f.client, 'replyToMessage').mockImplementationOnce(async (...args) => {
    await reply(...args)
    throw new AgentMuxError('Private reply ACK lost after original Inbox save.', 'CONTROL_UNAVAILABLE')
  })
  const text = 'Exact authored reply 中\n  retained'
  const legacyReplyId = 'legacy-explicit-reply-identity-for-participants'
  const result = await f.cli('recipient', ['agent', 'send', '--reply-source', originalMessageId, '--text', text,
    ...(explicitMid ? ['--message-id', legacyReplyId] : [])])
  expect(result.code, result.stdout + result.stderr).toBe(1)
  expect(dropped).toHaveBeenCalledOnce()
  const failure = JSON.parse(result.stderr) as { operationId: string; error: { code: string; message: string } }
  expect(failure.operationId).toMatch(shortId)
  expect(failure.error).toMatchObject({ code: 'CONTROL_UNAVAILABLE', message: expect.stringContaining('reply ACK lost') })

  const read = await f.sender.call('message.read', { operationId: failure.operationId })
  const envelope = read.message!.envelope
  if (explicitMid) expect(envelope.messageId).toBe(legacyReplyId)
  else expect(envelope.messageId).toMatch(shortId)
  expect(envelope).toMatchObject({ operationId: failure.operationId, body: text,
    threadId: originalThread, correlationId: originalMessageId, replyTo: originalMessageId,
    senderSessionId: 'recipient', senderRunId: 'run-recipient', recipientSessionId: 'caller', recipientRunId: 'run-caller' })
  const retry = { target: { kind: 'reply' as const, sourceMessageId: originalMessageId },
    operationId: failure.operationId, text, sourceChannel: 'cli' as const }
  await expect(f.recipient.call('agent.send', retry)).resolves.toMatchObject({ envelope, messageId: envelope.messageId })
  await expect(f.recipient.call('agent.send', { ...retry, text: text + ' changed' })).rejects.toMatchObject({ code: 'MESSAGE_ID_CONFLICT' })
  expect(await f.sender.call('message.read', { messageId: envelope.messageId })).toMatchObject({ message: { envelope } })
  const durable = await new Queue(f.client.agentMessageQueuePath()).listAfter()
  expect(durable.map(message => message.envelope)).toEqual([original.envelope, envelope])
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
}, 25_000)

async function fixture() {
  const source = await rpcOwnerFixture(['source-agent'])
  disposals.push(source.close)
  const a = await rpcOwnerFixture(['recipient-a']), b = await rpcOwnerFixture(['recipient-b'])
  disposals.push(a.close, b.close)
  const queue = new Queue(source.client.agentMessageQueuePath())
  const queues = { a: new Queue(a.client.agentMessageQueuePath()), b: new Queue(b.client.agentMessageQueuePath()) }
  let occupant = 'recipient-a', loseAck = true, available = true, runtimeId = 'semantic-a'
  const forwarded: Array<AgentMuxRpcParams<'agent.send'>> = []
  const endpoints = await Promise.all([a, b].map(async owner => {
    // The actual Core input owner and journal remain intact. Only Runtime bytes are a port.
    const provider = Reflect.get(owner.client, 'providers').get('codex')
    vi.spyOn(provider, 'planPromptInput').mockImplementation((text: string) => ({ kind: 'single-phase', data: text + '\r' }))
    const server = new Server({ socketPath: join(owner.root, 'remote.sock'), coreClients: owner.coreClients })
    await server.start(); disposals.push(() => server.stop())
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    disposals.push(() => rpc.dispose())
    return { owner, rpc }
  }))
  const remotes = endpoints.map(({ owner, rpc }, index) => {
    const client = Object.create(owner.client) as typeof owner.client & { forwardRpc: NonNullable<import('../src/hosted-client-contract.js').AgentMuxHostedForwardRpc> }
    Object.assign(client, {
      runtimeOwnerIdentity: () => ({ runtimeId: index === 0 ? runtimeId : 'semantic-b', availability: 'connected' }),
      forwardRpc: async (method: string, params: any) => {
        if (method === 'agent.send') {
          // Durability precedes the possible remote side effect, even when its first ACK is lost.
          const route = await queue.readMessageRoute(params.operationId, params.messageId)
          expect(route, 'source must freeze route before remote admission').not.toBeNull()
          expect(route).toMatchObject({ messageId: params.messageId, agentSessionId: params.target.agentSessionId,
            expectedRun: params.expectedRun })
          forwarded.push(structuredClone(params))
        }
        const result = await rpc.call(method as 'agent.send', params)
        if (method === 'agent.send' && loseAck) { loseAck = false; throw Object.assign(new Error('private first remote ACK lost after commit'), { code: 'CONTROL_UNAVAILABLE' }) }
        return result
      }
    })
    return { hostId: index === 0 ? 'host-a' : 'host-b', client }
  })
  const coreClients = () => [...source.coreClients(), ...remotes.filter(scope => available || scope.hostId !== 'host-a')]
  const inspections = vi.fn(async () => ({ presentation: { region: { kind: 'agent', agentSessionId: occupant },
    tab: { regions: [{ kind: 'agent', agentSessionId: occupant }] } } }))
  const options = { coreClients, forwardControl: inspections as any }
  let server = new Server({ ...options, socketPath: join(source.root, 'source.sock') })
  await server.start()
  let rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  disposals.push(async () => { await rpc.dispose(); await server.stop() })
  const params: AgentMuxRpcParams<'agent.send'> = { target: { kind: 'region', regionId: 'original-region' },
    text: 'Original route body 中\n<reminder>authored text</reminder>  ', operationId: 'route-original-operation',
    messageId: 'route-original-message', execution: 'immediate', sourceChannel: 'cli' }
  return { source, a, b, queue, queues, forwarded, inspections, remotes, options, params,
    rpc: () => rpc, path: () => server.path, setOccupant: (id: string) => { occupant = id },
    available: (value: boolean) => { available = value }, runtime: (value: string) => { runtimeId = value },
    loseAck: (value: boolean) => { loseAck = value },
    reopen: async () => {
      await rpc.dispose(); await server.stop()
      server = new Server({ ...options, socketPath: join(source.root, 'source.sock') }); await server.start()
      rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    } }
}

it.each(['region', 'tab'] as const)('actual CLI + remote RPC retain original %s route across lost ACK, rebind and cold reopen', async kind => {
  const f = await fixture()
  f.params.target = kind === 'region' ? { kind, regionId: 'original-region' } : { kind, tabId: 'original-tab' }
  const result = await runCompiledObjectCli(['--endpoint', 'unix://' + f.path(), 'agent', 'send',
    kind === 'region' ? '--to-region' : '--to-tab', kind === 'region' ? 'original-region' : 'original-tab',
    '--text', f.params.text, '--execution', 'immediate', '--operation-id', f.params.operationId, '--message-id', f.params.messageId!],
  objectCliEnvironment(f.source.root))
  expect(result.code, result.stderr).toBe(1)
  expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'CONTROL_UNAVAILABLE', message: expect.stringContaining('first remote ACK lost') } })
  const original = (await f.queues.a.listAfter())[0]!
  expect(original.envelope).toMatchObject({ messageId: f.params.messageId, operationId: f.params.operationId,
    body: f.params.text, recipientSessionId: 'recipient-a', recipientRunId: 'run-recipient-a' })
  expect(await f.queues.b.listAfter()).toHaveLength(0)
  f.setOccupant('recipient-b'); await f.reopen()
  const repeated = await f.rpc().call('agent.send', f.params)
  const newControl = await f.rpc().call('agent.send', { ...f.params, operationId: 'another-control-operation' })
  for (const receipt of [repeated, newControl]) expect(receipt).toMatchObject({ messageId: original.envelope.messageId,
    sequence: original.sequence, envelope: original.envelope })
  for (const selector of [{ operationId: f.params.operationId }, { messageId: f.params.messageId! }]) {
    const inspected = await f.rpc().call('message.read', { ...selector, hostId: 'local' })
    expect(inspected).toMatchObject({ hostId: 'local', message: { envelope: original.envelope } })
  }
  expect(f.inspections).toHaveBeenCalledOnce()
  expect(await f.queues.a.listAfter()).toHaveLength(1); expect(await f.queues.b.listAfter()).toHaveLength(0)
  expect(await f.queue.listAfter()).toHaveLength(0)
  const routeRecords = (await f.queue.readJournal()).filter(item => item.kind === 'message-route')
  expect(routeRecords).toHaveLength(1)
  expect(JSON.stringify(routeRecords)).not.toContain(f.params.text)
  expect(f.forwarded.every(p => p.operationId === f.params.operationId && p.messageId === f.params.messageId &&
    p.expectedRun?.runId === original.envelope.recipientRunId)).toBe(true)
}, 25_000)

it.each([false, true])('issues or reuses one MID before remote delivery (original supplied: %s)', async supplied => {
  const f = await fixture()
  const { messageId: savedId, ...request } = f.params
  await expect(f.rpc().call('agent.send', { ...request, ...(supplied ? { messageId: savedId } : {}) }))
    .rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  const [original] = await f.queues.a.listAfter()
  const mid = original!.envelope.messageId
  if (supplied) expect(mid).toBe(savedId)
  else expect(mid).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/u)

  f.setOccupant('recipient-b')
  await f.reopen()
  expect(await f.rpc().call('agent.send', request)).toMatchObject({ messageId: mid, envelope: original!.envelope })
  expect(await f.queues.a.listAfter()).toHaveLength(1)
  expect(await f.queues.b.listAfter()).toHaveLength(0)
  expect(await f.rpc().call('message.read', { messageId: mid, hostId: 'local' }))
    .toMatchObject({ message: { envelope: original!.envelope } })
  await expect(f.rpc().call('agent.send', { ...request, text: request.text + ' changed' }))
    .rejects.toMatchObject({ code: 'MESSAGE_ID_CONFLICT' })

  f.setOccupant('recipient-a')
  const separate = await f.rpc().call('agent.send', { ...request, operationId: 'independent-identical-send' })
  expect(separate.messageId).not.toBe(mid)
  expect((await f.queues.a.listAfter()).map(message => message.envelope.body)).toEqual([request.text, request.text])
}, 25_000)

it('uses one short identity through managed Inbox, reply and concurrent retries', async () => {
  const f = await rpcOwnerFixture()
  disposals.push(f.close)
  const server = new Server({ socketPath: join(f.root, 'identity.sock'), coreClients: f.coreClients })
  await server.start(); disposals.push(() => server.stop())
  const endpoint = { transport: 'unix' as const, path: server.path }
  const sender = await connectAgentMuxRpc({ endpoint, credentials: f.credentials })
  const recipient = await connectAgentMuxRpc({ endpoint, credentials: { ...f.credentials, agentSessionId: 'recipient' } })
  disposals.push(() => sender.dispose(), () => recipient.dispose())
  const request = { target: { kind: 'agent-session' as const, agentSessionId: 'recipient' },
    operationId: 'original-inbox-operation', text: 'Same authored body' }
  const [first, retry] = await Promise.all([sender.call('agent.send', request), sender.call('agent.send', request)])
  expect(first.messageId).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/u)
  expect(retry).toMatchObject({ messageId: first.messageId, sequence: first.sequence })
  const response = { target: { kind: 'reply' as const, sourceMessageId: first.messageId },
    operationId: 'original-reply-operation', text: 'Original reply' }
  const reply = await recipient.call('agent.send', response)
  expect(reply.messageId).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/u)
  expect(await recipient.call('agent.send', response)).toMatchObject({ messageId: reply.messageId, sequence: reply.sequence })
  expect(reply.envelope.replyTo).toBe(first.messageId)
  const queue = new Queue(f.client.agentMessageQueuePath())
  const other = new Queue(join(f.root, 'independent.ndjson'))
  expect((await other.resolveOutboundMessage(request.operationId, undefined, true)).messageId).not.toBe(first.messageId)
  const originals = await queue.listAfter()
  expect(originals.map(message => message.envelope.messageId)).toEqual([first.messageId, reply.messageId])
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
}, 20_000)

it('rejects same-MID content, author, execution and explicit target conflicts before another remote call', async () => {
  const f = await fixture()
  await expect(f.rpc().call('agent.send', f.params)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  const calls = f.forwarded.length
  for (const changed of [{ text: 'different body' }, { sourceChannel: 'api' as const }, { execution: 'default' as const }]) {
    await expect(f.rpc().call('agent.send', { ...f.params, ...changed, operationId: 'changed-control' })).rejects.toMatchObject({ code: 'MESSAGE_ID_CONFLICT' })
  }
  for (const target of [{ kind: 'agent-session' as const, agentSessionId: 'recipient-b' }, { kind: 'region' as const, regionId: 'different-region' }]) {
    await expect(f.rpc().call('agent.send', { ...f.params, target })).rejects.toMatchObject({ code: 'MESSAGE_RECIPIENT_MISMATCH' })
  }
  const author = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.path() }, credentials: f.source.credentials })
  try { await expect(author.call('agent.send', f.params)).rejects.toMatchObject({ code: 'MESSAGE_ID_CONFLICT' }) }
  finally { await author.dispose() }
  await expect(f.rpc().call('agent.send', { ...f.params, messageId: 'another-message' })).rejects.toMatchObject({ code: 'MESSAGE_ID_CONFLICT' })
  expect(f.forwarded).toHaveLength(calls)
  expect(await f.queues.b.listAfter()).toHaveLength(0)
  // An independent new message is still allowed; a conflict does not close healthy capability.
  f.setOccupant('recipient-b')
  const separate = await f.rpc().call('agent.send', { ...f.params, operationId: 'independent-operation', messageId: 'independent-message' })
  expect(separate.envelope.recipientSessionId).toBe('recipient-b')
  expect(f.source.inner.kernel.stop).not.toHaveBeenCalled()
}, 20_000)

it('keeps the original binding when its Host is absent or its semantic identity changes', async () => {
  const f = await fixture()
  await expect(f.rpc().call('agent.send', f.params)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  f.setOccupant('recipient-b'); f.available(false)
  await expect(f.rpc().call('agent.send', f.params)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await expect(f.rpc().call('message.read', { operationId: f.params.operationId, hostId: 'local' })).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  f.available(true); f.runtime('replacement-semantic-owner')
  await expect(f.rpc().call('agent.send', { ...f.params, operationId: 'new-control' })).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(f.forwarded).toHaveLength(1); expect(await f.queues.b.listAfter()).toHaveLength(0)
  f.runtime('semantic-a')
  expect((await f.rpc().call('agent.send', f.params)).envelope.recipientSessionId).toBe('recipient-a')
}, 20_000)

it('cannot forward before the original routing journal is durable', async () => {
  const f = await fixture()
  const blocker = join(f.source.root, 'not-a-directory')
  await writeFile(blocker, 'private journal failure')
  const spy = vi.spyOn(f.source.client, 'agentMessageQueuePath').mockReturnValue(join(blocker, 'messages.sqlite'))
  await expect(f.rpc().call('agent.send', f.params)).rejects.toMatchObject({ code: 'MESSAGE_QUEUE_UNAVAILABLE' })
  expect(f.forwarded).toHaveLength(0); expect(await f.queues.a.listAfter()).toHaveLength(0)
  spy.mockRestore()
  await expect(f.rpc().call('agent.send', f.params)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(await f.queues.a.listAfter()).toHaveLength(1)
  expect(f.source.inner.kernel.stop).not.toHaveBeenCalled()
}, 20_000)

it('concurrent first bindings and two queue instances choose one original owner without a second envelope', async () => {
  const f = await fixture(); f.loseAck(false)
  const requests = await Promise.allSettled([f.rpc().call('agent.send', f.params),
    f.rpc().call('agent.send', { ...f.params, operationId: 'parallel-control' })])
  expect(requests.some(item => item.status === 'fulfilled')).toBe(true)
  expect(await f.queues.a.listAfter()).toHaveLength(1); expect(await f.queues.b.listAfter()).toHaveLength(0)
  const other = new Queue(f.queue.path)
  const original = (await other.readMessageRoute(f.params.operationId, f.params.messageId))!
  const selected = await other.claimMessageRoute({ ...original, operationId: 'third-control', hostId: 'host-b', agentSessionId: 'recipient-b' })
  expect(selected).toEqual(original)
  expect((await f.queue.readJournal()).filter(item => item.kind === 'message-route')).toHaveLength(1)
}, 20_000)

it('rejects managed remote immediate execution while retaining the ordinary local public send', async () => {
  const f = await fixture()
  const agent = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.path() }, credentials: f.source.credentials })
  try { await expect(agent.call('agent.send', f.params)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' }) }
  finally { await agent.dispose() }
  expect(await f.queue.readMessageRoute(f.params.operationId, f.params.messageId)).toBeNull()
  f.setOccupant('source-agent')
  const local = await f.rpc().call('agent.send', f.params)
  expect(local.envelope.recipientSessionId).toBe('source-agent')
  expect(await f.queue.listAfter()).toHaveLength(1); expect(f.forwarded).toHaveLength(0)
}, 20_000)

it('does not override an explicit Run fence when a concurrent first route wins admission', async () => {
  const f = await fixture()
  const claim = Queue.prototype.claimMessageRoute
  vi.spyOn(Queue.prototype, 'claimMessageRoute').mockImplementationOnce(async function (this: SourceQueue, candidate) {
    await claim.call(this, { ...candidate, operationId: 'winning-control', expectedRun: { runId: 'first-bound-run' } })
    return await claim.call(this, candidate)
  })
  await expect(f.rpc().call('agent.send', { ...f.params, expectedRun: { runId: 'run-recipient-a' } })).rejects.toMatchObject({ code: 'MESSAGE_RECIPIENT_MISMATCH' })
  expect(f.forwarded).toHaveLength(0)
  expect(await f.queue.readMessageRoute('winning-control', f.params.messageId)).toMatchObject({ expectedRun: { runId: 'first-bound-run' } })
  expect(await f.queues.a.listAfter()).toHaveLength(0)
}, 20_000)

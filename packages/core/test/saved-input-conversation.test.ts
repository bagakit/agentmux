import { afterEach, expect, it, vi } from 'vitest'
import { join, resolve } from 'node:path'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import * as core from '../src/index.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import { jsonl, nativeHistoryFixture } from './fixtures/native-history-session.js'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
const key = (submissionId: string): core.AgentPromptInputKey => ({ kind: 'prompt', agentSessionId: 'recipient', expectedRun: { runId: 'run-recipient' }, submissionId })
const input = (operationId: string) => ({ agentSessionId: 'recipient', expectedRun: { runId: 'run-recipient' }, operationId,
  prompt: 'Exact original public input 中文🙂', authorHuman: true, sourceChannel: 'message-tool' as const,
  agentMuxNote: 'PRIVATE generated context', admissionIntent: { kind: 'manual-actor' as const }, execution: 'immediate' as const })
const reference = { hostId: 'local', agentSessionId: 'recipient' }
function records(page: core.AgentConversationReadPage) { return page.items.flatMap(entry => entry.kind === 'item' ? entry.item.records : []) }
function inputs(page: core.AgentConversationReadPage) { return records(page).filter(record => record.original.kind === 'captured' && record.original.item.kind === 'user_message') }
async function owner() {
  const f = await rpcOwnerFixture(['recipient', 'other'], core); cleanup.push(f.close)
  f.inner.connected = false; f.inner.kernel.isConnected = () => false
  vi.spyOn(f.client.providers.get('codex'), 'planPromptInput').mockImplementation(text => ({ kind: 'single-phase', data: text + '\r' }))
  return f
}

it('foreground input saves and dispatches in order while the first capture write is held', async () => {
  const f = await owner(), journal = Reflect.get(f.client, 'messageQueue') as core.DurableAgentMuxMessageQueue
  const rpc = new core.AgentMuxRpcService({ coreClients: f.coreClients }); cleanup.push(() => rpc.dispose())
  const user = { principal: { kind: 'user' as const, id: 'foreground-person' } }
  const send = (id: string) => {
    const { authorHuman: _author, agentMuxNote: _note, ...request } = input(id)
    return rpc.call('agent.input.submit', { ...request, prompt: `Original foreground ${id}` }, user)
  }
  f.inner.connected = true; f.inner.kernel.isConnected = () => true
  const baseline = await send('unloaded')
  expect(baseline.input).toMatchObject({ key: key('unloaded'), persistence: 'confirmed' })
  await vi.waitFor(async () => expect((await rpc.call('agent.input.inspect', { key: key('unloaded') }, user)).input?.status).toBe('terminal-confirmed'))
  await f.client.readAgentConversation(reference)
  const unrelated = Array.from({ length: 32 }, (_, i) => ({ ...key(`unrelated-${i}`), agentSessionId: 'other', expectedRun: { runId: 'run-other' } }))
  for (const other of unrelated) await journal.savePromptInput({ key: other, admissionIntent: { kind: 'manual-actor', expectedRun: other.expectedRun },
    execution: 'immediate', environment: { providerId: 'codex', executorId: 'codex' }, source: { kind: 'prompt', authorHuman: true, prompt: 'Unrelated saved history' } })

  const readOrigin = vi.spyOn(journal, 'readConversationInputOrigin'), readCut = vi.spyOn(journal, 'readConversationInputCut'), pages = vi.spyOn(journal, 'readConversationInputPage')
  const observe = vi.spyOn(journal, 'observeInput'), project = vi.spyOn(journal, 'readConversationInput')
  let unblockCapture!: () => void, unblockAck!: () => void
  const heldCapture = new Promise<void>(resolve => { unblockCapture = resolve })
  const heldAck = new Promise<void>(resolve => { unblockAck = resolve })
  const persist = f.store.applyTimelineMutation.bind(f.store)
  let held = false
  const mutations = vi.spyOn(f.store, 'applyTimelineMutation').mockImplementation(async (...args) => {
    const [mutation] = args
    if (!held && mutation.type === 'upsert' && mutation.item.id === 'prompt:first-foreground') {
      held = true
      await heldCapture
    }
    return persist(...args)
  })
  const deliver = f.inner.kernel.input as (...args: unknown[]) => Promise<unknown>
  const wire = vi.fn(async (...args: Parameters<typeof deliver>) => {
    const result = await deliver(...args)
    if ((args[1] as { data: string }).data.includes('first-foreground')) await heldAck
    return result
  })
  f.inner.kernel.input = wire
  const events: core.AgentInputSubmissionReceipt[] = []
  const off = f.client.onEvent(event => { if (event.type === 'agent-input') events.push(event.receipt) }, { observeMessages: false }); cleanup.push(off)
  let firstReturned = false
  const first = send('first-foreground').then(receipt => { firstReturned = true; return receipt })
  try {
    await vi.waitFor(() => expect(held, 'the original captured writer started').toBe(true), { timeout: 5000 })
    await vi.waitFor(() => expect(firstReturned, 'first public intake must return while projection is held').toBe(true), { timeout: 3500 })
    expect((await first).input).toMatchObject({ key: key('first-foreground'), persistence: 'confirmed' })
    const second = await send('second-foreground')
    expect(second.input).toMatchObject({ key: key('second-foreground'), persistence: 'confirmed' })
    unblockAck()
    await vi.waitFor(() => expect(events.filter(event => event.status === 'terminal-confirmed').map(event => event.key),
      'both original terminal receipts must arrive in order while projection is held').toEqual([key('first-foreground'), key('second-foreground')]), { timeout: 3500 })
    expect(wire.mock.calls.map(([, input]) => (input as { data: string }).data)).toEqual([
      expect.stringContaining('Original foreground first-foreground'), expect.stringContaining('Original foreground second-foreground')])
    expect(mutations).toHaveBeenCalledOnce()
    expect(project.mock.calls.map(([original]) => original)).toEqual([key('first-foreground')])
    expect(readOrigin).not.toHaveBeenCalled(); expect(readCut).not.toHaveBeenCalled(); expect(pages).not.toHaveBeenCalled()
    expect(observe.mock.calls.map(([selector]) => 'key' in selector ? selector.key : selector)).toEqual([key('first-foreground'), key('second-foreground')])
  } finally { unblockCapture(); unblockAck(); await first }

  await vi.waitFor(async () => {
    const history = await f.store.readCapturedHistory('recipient')
    const projected = history.records.filter(row => row.item?.id.endsWith('-foreground'))
    expect(projected).toHaveLength(2)
    expect(projected.every(row => row.item?.inputSubmission?.status === 'terminal-confirmed')).toBe(true)
  })
  await f.client.dispose()
  const reopened = new core.AgentMuxClient({ store: new core.AgentMuxFileAgentSessionStore(f.store.path) })
  cleanup.push(() => reopened.dispose())
  const read = new core.AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client: reopened }] }); cleanup.push(() => read.dispose())
  const history = await read.call('agent.conversation.inspect', reference)
  const saved = inputs(history).flatMap(({ original }) => original.kind === 'captured' && original.item?.id.endsWith('-foreground') ? [original.item] : [])
  expect(saved).toEqual([
    expect.objectContaining({ id: 'prompt:second-foreground', content: 'Original foreground second-foreground', inputRef: key('second-foreground'), inputSubmission: { status: 'terminal-confirmed', observation: 'closed' } }),
    expect.objectContaining({ id: 'prompt:first-foreground', content: 'Original foreground first-foreground', inputRef: key('first-foreground'), inputSubmission: { status: 'terminal-confirmed', observation: 'closed' } })])
  expect(wire).toHaveBeenCalledTimes(2)
})

it('foreground input remains recoverable when Core closes during its captured write', async () => {
  const f = await owner()
  let writing = false
  vi.spyOn(f.store, 'applyTimelineMutation').mockImplementation(async (_mutation, signal) => {
    writing = true
    signal!.throwIfAborted()
    return await new Promise((_done, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })
    })
  })
  const receipt = await f.client.submitAgentPrompt(input('original-before-dispose'))
  expect(receipt).toMatchObject({ persistence: 'confirmed', key: key('original-before-dispose') })
  await vi.waitFor(() => expect(writing).toBe(true), { timeout: 5000 })
  await f.client.dispose()
  expect((await f.store.readCapturedHistory('recipient')).records).toHaveLength(0)
  const reopened = new core.AgentMuxClient({ store: new core.AgentMuxFileAgentSessionStore(f.store.path) })
  cleanup.push(() => reopened.dispose())
  const page = await reopened.readAgentConversation(reference)
  expect(inputs(page).map(record => record.original.item)).toEqual([expect.objectContaining({
    inputRef: key('original-before-dispose'), content: input('original-before-dispose').prompt,
    inputSubmission: { status: 'waiting', observation: 'rejoin-needed' } })])
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('saved waiting input reaches original public Conversation and compiled CLI before any native dispatch', async () => {
  const f = await owner(), receipt = await f.client.submitAgentPrompt(input('original-wait'))
  expect(receipt).toMatchObject({ persistence: 'confirmed', status: 'waiting' })
  const page = await f.client.readAgentConversation(reference)
  expect(core.parseConversationReadPage(page, reference)).toEqual(page)
  const captured = records(page).filter(record => record.original.kind === 'captured')
  expect(captured).toHaveLength(1)
  expect(captured[0]!.original.item).toMatchObject({ id: 'prompt:original-wait', kind: 'user_message', status: 'recorded',
    content: input('original-wait').prompt, authorHuman: true, publicContent: 'confirmed', inputRef: key('original-wait'),
    inputOrigin: { queueId: expect.any(String), sequence: expect.any(Number) }, inputSubmission: { status: 'waiting' } })
  expect(captured[0]!.original.item.content).not.toContain('PRIVATE')
  expect(page.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')).toMatchObject({ inputJournal: { sequence: expect.any(Number) } })
  const rpc = new core.AgentMuxRpcService({ coreClients: f.coreClients }); cleanup.push(() => rpc.dispose())
  expect(await rpc.call('agent.conversation.inspect', reference)).toMatchObject({ items: expect.any(Array) })
  const server = new core.AgentMuxControlServer({ socketPath: join(f.root, 'saved-input.sock'), coreClients: f.coreClients })
  await server.start(); cleanup.push(() => server.stop())
  vi.stubEnv('AGENTMUX_TEST_OBJECT_CLI', resolve('packages/core/bin/amux'))
  const env = objectCliEnvironment(f.root)
  for (const args of [['agent', 'conversation', 'inspect', '--host', 'local', '--session', 'recipient'],
    ['agent', 'input', 'ls', '--host-id', 'local', '--session', 'recipient']]) {
    const result = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, ...args], env, JSON.stringify(reference))
    expect(result.code, result.stderr + result.stdout).toBe(0)
    expect(JSON.stringify(JSON.parse(result.stdout).result)).toContain('waiting')
  }
  expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('stop, rejoin and terminal ACK update the same original record and keep admission separate from completion', async () => {
  const f = await owner(), saved = await f.client.submitAgentPrompt(input('same-original')) as core.AgentInputSubmissionReceipt
  const before = await f.client.readAgentConversation(reference), original = inputs(before)[0]!
  await f.client.stopAgentInputWaiting({ ref: saved.ref, cancelOperationId: 'stop-original' })
  expect((await f.client.inspectAgentInput({ key: saved.key }))?.status).toBe('stopped')
  await vi.waitFor(async () => {
    const page = await f.client.readAgentConversation(reference)
    expect(inputs(page)).toHaveLength(1)
    expect(inputs(page)[0]!.original.item).toMatchObject({ inputSubmission: { status: 'stopped' } })
  })
  f.inner.connected = true; f.inner.kernel.isConnected = () => true
  await f.client.rejoinAgentInputWaiting({ ref: saved.ref })
  await vi.waitFor(async () => expect((await f.client.inspectAgentInput({ key: key('same-original') }))?.status).toBe('terminal-confirmed'))
  let page!: core.AgentConversationReadPage
  await vi.waitFor(async () => {
    page = await f.client.readAgentConversation(reference)
    expect(inputs(page)).toHaveLength(1)
    expect(inputs(page)[0]!.original.item).toMatchObject({ status: 'recorded', inputSubmission: { status: 'terminal-confirmed', observation: 'closed' } })
  })
  expect(inputs(page)[0]!.id).toBe(original.id)
  expect(inputs(page)[0]!.order).toEqual(original.order)
  expect(f.inner.kernel.input).toHaveBeenCalledOnce()
  expect((f.inner.kernel.input as ReturnType<typeof vi.fn>).mock.calls[0]![1].data).toContain('PRIVATE generated context')
})

it('journal-first capture failure recovers original membership before a new cut without replay or public-content inference', async () => {
  const f = await owner(), failure = vi.spyOn(f.store, 'applyTimelineMutation').mockRejectedValue(new Error('Capture write unavailable'))
  const events: core.AgentMuxClientEvent[] = []
  cleanup.push(f.client.onEvent(event => { events.push(event) }, { observeMessages: false }))
  const saved = await f.client.submitAgentPrompt(input('before-later-cut')) as core.AgentInputSubmissionReceipt
  expect(saved.status).toBe('waiting'); expect(f.inner.kernel.input).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'agent-error', agentSessionId: 'recipient',
    code: 'AGENT_INPUT_CONVERSATION_UNCONFIRMED', message: 'Capture write unavailable' })))
  expect((await f.client.readAgentInputMailbox({ agentSessionId: 'recipient' })).items).toHaveLength(1)
  await f.client.dispose(); failure.mockRestore()
  const store = new core.AgentMuxFileAgentSessionStore(f.store.path), reader = new core.AgentMuxClient({ store })
  cleanup.push(() => reader.dispose())
  const unavailable = vi.spyOn(store, 'applyTimelineMutation').mockRejectedValue(new Error('Capture still unavailable after replacement'))
  const cut = await reader.conversationCheckpoint(reference)
  unavailable.mockRestore()
  const item = records(await reader.readAgentConversation(reference))[0]!
  expect(item.original.item).toMatchObject({ inputRef: key('before-later-cut'), inputSubmission: { status: 'waiting', observation: 'rejoin-needed' } })
  const capturedCut = cut.checkpoint.frontier.cuts.find(c => c.kind === 'captured')!
  expect(capturedCut.kind === 'captured' && capturedCut.inputJournal!.sequence).toBeGreaterThanOrEqual(item.original.kind === 'captured' ? item.original.item.inputOrigin!.sequence : Infinity)
  expect(capturedCut.kind === 'captured' && item.order.kind === 'captured-stream' && capturedCut.sequence < item.order.firstSequence).toBe(true)
  expect((await reader.readAgentInputMailbox({ agentSessionId: 'recipient' })).items).toHaveLength(1)
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('global user message search exposes capture gaps and recovers pending input without dispatch', async () => {
  const f = await owner()
  const at = fixtureEpoch(0, 0, 1)
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: 'recipient', item: { id: 'earlier-captured',
    agentSessionId: 'recipient', kind: 'user_message', source: 'user', status: 'complete', title: 'Earlier original',
    content: 'Earlier original', authorHuman: true, createdAt: at, updatedAt: at } })
  const gap = vi.spyOn(f.store, 'applyTimelineMutation').mockRejectedValue(new Error('Original capture unavailable'))
  await f.client.submitAgentPrompt({ ...input('recover-global'), authorProfile: { name: 'Author profile' } })
  const rpc = new core.AgentMuxRpcService({ coreClients: f.coreClients }); cleanup.push(() => rpc.dispose())
  const request = { mode: 'history', kind: 'user-message', query: '', ...reference, source: 'captured' } as const
  const partial = await rpc.call('app.search', request)
  expect(partial.hits).toMatchObject([{ kind: 'history', page: { userMessages: [{ rawId: 'earlier-captured', deliveryStatus: 'complete' }] } }])
  expect(partial.coverage).toMatchObject({ complete: false, unavailableCount: 1, unavailable: [{ code: 'AGENT_INPUT_CONVERSATION_UNCONFIRMED' }] })
  gap.mockRestore()
  const recovered = await rpc.call('app.search', request)
  expect(recovered.coverage.complete).toBe(true)
  expect(recovered.hits[0]).toMatchObject({ kind: 'history', page: { userMessages: [{ rawId: 'prompt:recover-global', inputRef: key('recover-global'),
    content: input('recover-global').prompt, authorProfile: { name: 'Author profile' }, inputSubmission: { status: 'waiting' } }] } })
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('committed conversation reads deliver native history and live changes while original input projection waits', async () => {
  const transcript = (id: string, second: number, text: string) => ({ uuid: id, type: 'assistant', sessionId: 'native-main',
    timestamp: new Date(fixtureEpoch(0, 0, second)).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } })
  const f = await nativeHistoryFixture('claude', jsonl([transcript('native-original', 1, 'Original native body')]))
  cleanup.push(f.close)
  const agentSessionId = f.session.agentSessionId, ref = { hostId: 'local', agentSessionId }
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { id: 'captured-original', agentSessionId,
    kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Original captured record', content: 'Committed captured body',
    createdAt: fixtureEpoch(0, 0, 2), updatedAt: fixtureEpoch(0, 0, 2) } })
  const savedKey: core.AgentPromptInputKey = { kind: 'prompt', agentSessionId, expectedRun: f.session.run, submissionId: 'unprojected-original' }
  const queue = Reflect.get(f.client, 'messageQueue') as core.DurableAgentMuxMessageQueue
  await queue.savePromptInput({ key: savedKey, admissionIntent: { kind: 'manual-actor', expectedRun: f.session.run }, execution: 'immediate',
    environment: { providerId: 'claude', executorId: 'claude' }, source: { kind: 'prompt', authorHuman: true, prompt: 'Previously saved original input' } })
  const birth = await queue.readConversationInputCut(agentSessionId)
  const rpc = new core.AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client: f.client }] })
  cleanup.push(() => rpc.dispose())

  let releaseProjection!: () => void
  const held = new Promise<void>(resolve => { releaseProjection = resolve })
  const projection = f.store.readInputConversationProjection.bind(f.store)
  const projectionRead = vi.spyOn(f.store, 'readInputConversationProjection').mockImplementation(async (...args) => {
    await held; return projection(...args)
  })
  const outstanding: Promise<unknown>[] = []
  const start = <T>(result: Promise<T>) => {
    const request = { result, settled: false }
    outstanding.push(result.then(() => { request.settled = true }, () => { request.settled = true }))
    return request
  }
  const settleBeforeRelease = async <T>(request: { result: Promise<T>; settled: boolean }, label: string) => {
    await vi.waitFor(() => expect(request.settled, label).toBe(true), { timeout: 8000 })
    return request.result
  }
  const captureCut = (page: core.AgentConversationReadPage) => page.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')!
  const originalIds = (page: core.AgentConversationReadPage) => records(page).map(record => record.original.item.id)
  const committed = { ...ref, inputProjection: 'committed' as const }
  const readBoth = () => settledConversationOpening(request => rpc.call('agent.conversation.inspect', request), committed)

  try {
    const seed = await settleBeforeRelease(start(readBoth()), 'The committed view can seed independently')
    expect(projectionRead).not.toHaveBeenCalled()
    const observed = vi.fn()
    const watch = await settleBeforeRelease(start(rpc.subscribe('agent.conversation.watch', { ...ref, view: seed.window.view! }, observed)),
      'The exact accepted view can open its original observation while input projection is held')
    cleanup.push(() => watch.dispose())
    await watch.start?.()
    expect(watch.initial.scope).toEqual(seed.scope)
    await vi.waitFor(() => expect(projectionRead, 'The exact observation starts real input recovery without a synchronized caller').toHaveBeenCalledOnce(),
      { timeout: 8000 })

    const current = await settleBeforeRelease(start(rpc.subscribe('agent.conversation.watch', committed, vi.fn())),
      'The public current observation proves the native source while original input projection is held')
    cleanup.push(() => current.dispose())
    await current.start?.()
    expect(current.initial.scope).toEqual(seed.scope)
    expect(current.initial.coverage.find(value => value.source.kind === 'native')).toMatchObject({
      source: { kind: 'native', providerId: 'claude', nativeSessionId: 'native-main' }, current: 'complete-through-cut',
      readExtent: { through: expect.any(String) } })
    await current.dispose()

    const synchronized = start(settledConversationOpening(request => rpc.call('agent.conversation.inspect', request), ref))
    const frozen = start(rpc.call('agent.conversation.checkpoint', ref))
    const opening = start(readBoth())
    const direct = start(settledConversationOpening(request => f.client.readAgentConversation(request), committed))
    const opened = await settleBeforeRelease(opening, 'The public committed page is readable while original input projection is held')
    const directPage = await settleBeforeRelease(direct, 'The local SDK uses the same committed source policy')
    for (const page of [opened, directPage]) {
      expect(originalIds(page).sort()).toEqual(['captured-original', 'native-original'])
      expect(records(page).find(record => record.original.item.id === 'native-original')?.original).toMatchObject({
        kind: 'native', item: { contentParts: [expect.objectContaining({ text: 'Original native body' })] } })
      expect(records(page).find(record => record.original.item.id === 'captured-original')?.original).toMatchObject({
        kind: 'captured', item: { content: 'Committed captured body' } })
      expect(captureCut(page)).toMatchObject({ kind: 'captured', epoch: expect.any(String), sequence: 1 })
      expect(captureCut(page)).not.toHaveProperty('inputJournal')
    }
    expect(opened.window.checkpoint.frontier.cuts).toContainEqual(expect.objectContaining({ kind: 'native', checkpoint: expect.objectContaining({ cursor: expect.any(String) }) }))
    expect(synchronized.settled).toBe(false)
    expect(frozen.settled).toBe(false)

    await appendFile(f.path, jsonl([transcript('native-append', 3, 'Same native source appended while projection waits')]))
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { id: 'captured-append', agentSessionId,
      kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'New captured record', content: 'New committed captured body',
      createdAt: fixtureEpoch(0, 0, 4), updatedAt: fixtureEpoch(0, 0, 4) } })
    const appendRequest = { ...ref, view: seed.window.view!, checkpoint: seed.window.checkpoint }
    const appended = await settleBeforeRelease(start(rpc.call('agent.conversation.changes', appendRequest)),
      'Native and captured appends reach the same signed view while original input projection is held')
    const directAppend = await settleBeforeRelease(start(f.client.readConversationChanges({ ...committed,
      view: directPage.window.view!, checkpoint: directPage.window.checkpoint })), 'The local SDK changes read uses the same committed policy')
    expect(appended.window.id).toBe(seed.window.id)
    expect(appended.scope).toEqual(seed.scope)
    expect(originalIds(appended).sort()).toEqual(['captured-append', 'captured-original', 'native-append', 'native-original'])
    expect(originalIds(directAppend).sort()).toEqual(originalIds(appended).sort())
    expect(captureCut(appended)).toEqual({ ...captureCut(seed), sequence: 2 })
    expect(synchronized.settled).toBe(false)
    expect(frozen.settled).toBe(false)

    releaseProjection()
    const strict = await synchronized.result, cut = await frozen.result
    expect(originalIds(strict)).toContain(`prompt:${savedKey.submissionId}`)
    expect(cut.checkpoint.frontier.cuts.find(value => value.kind === 'captured')).toMatchObject({ inputJournal: birth })
    const originalCaptured = seed.scope.sources.find(source => source.kind === 'captured')!
    await vi.waitFor(() => expect(observed).toHaveBeenCalledWith(expect.objectContaining({ type: 'snapshot',
      data: expect.objectContaining({ ...ref, kind: 'invalidated', source: originalCaptured }) })), { timeout: 8000 })
    const recovered = await rpc.call('agent.conversation.changes', { ...committed, view: appended.window.view!, checkpoint: appended.window.checkpoint })
    expect(recovered.window.id).toBe(seed.window.id)
    expect(recovered.scope).toEqual(seed.scope)
    expect(inputs(recovered).map(record => record.original.item)).toEqual([expect.objectContaining({
      id: `prompt:${savedKey.submissionId}`, content: 'Previously saved original input', inputRef: savedKey, inputOrigin: birth })])
    expect(originalIds(recovered).sort()).toEqual(['captured-append', 'captured-original', 'native-append', 'native-original', `prompt:${savedKey.submissionId}`])

    const strictView = { ...ref, view: strict.window.view!, checkpoint: strict.window.checkpoint }
    await expect(rpc.call('agent.conversation.changes', { ...strictView, inputProjection: committed.inputProjection })).rejects.toBeInstanceOf(core.AgentMuxError)
    await expect(rpc.call('agent.conversation.checkpoint', committed)).rejects.toBeInstanceOf(core.AgentMuxError)
    const frozenRange = { ...ref, checkpoint: cut.checkpoint, through: cut.checkpoint }
    await expect(rpc.call('agent.conversation.changes', { ...frozenRange, inputProjection: committed.inputProjection })).rejects.toBeInstanceOf(core.AgentMuxError)
    await expect(rpc.call('agent.conversation.changes', frozenRange)).resolves.toMatchObject({ items: [] })
    expect((await f.store.readMetadata(agentSessionId))?.run).toEqual(f.session.run)
    expect(f.controls.every(control => control.mock.calls.length === 0)).toBe(true)
  } finally {
    releaseProjection()
    await Promise.allSettled(outstanding)
  }
})

it('an input projection failure preserves unrelated captured reading and never turns an unqualified caller into human speech', async () => {
  const f = await owner()
  await f.client.submitAgentPrompt({ ...input('unknown-author'), authorHuman: undefined })
  expect(records(await f.client.readAgentConversation(reference))).toHaveLength(0)
  const saved = await f.client.submitAgentPrompt(input('qualified-original')) as core.AgentInputSubmissionReceipt
  await vi.waitFor(async () => expect((await f.store.readCapturedHistory('recipient', { recordId: 'prompt:qualified-original' })).records).toHaveLength(1))
  const broken = vi.spyOn(f.store, 'readInputConversationProjection').mockRejectedValue(new Error('Projection index unavailable'))
  const page = await f.client.readAgentConversation(reference)
  expect(records(page).map(record => record.original.item.id)).toContain('prompt:qualified-original')
  expect(page.coverage.flatMap(source => source.gaps).some(gap => gap.code === 'AGENT_INPUT_CONVERSATION_UNCONFIRMED')).toBe(true)
  expect((await f.client.inspectAgentInput({ key: saved.key }))?.status).toBe('waiting')
  broken.mockRestore(); expect((await f.client.readAgentConversation(reference)).coverage.flatMap(source => source.gaps).some(gap => gap.code === 'AGENT_INPUT_CONVERSATION_UNCONFIRMED')).toBe(false)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

// This fixture commits 260 original inputs to disk; the cost assertions count actual reads and writes.
it('current Send and stop do not recover historical inputs, and unchanged public reads do not manufacture revisions', { timeout: 120_000 }, async () => {
  const f = await owner(), queue = Reflect.get(f.client, 'messageQueue') as core.DurableAgentMuxMessageQueue
  const older = Array.from({ length: 260 }, (_, i) => 'older-' + (i % 2 ? 'a' : 'A') + Math.floor(i / 2))
  for (const [i, id] of older.entries()) await queue.savePromptInput({ key: key(id), admissionIntent: { kind: 'manual-actor', expectedRun: { runId: 'run-recipient' } },
    execution: 'immediate', environment: { providerId: 'codex', executorId: 'codex' }, source: { kind: 'prompt', authorHuman: true, prompt: 'Older saved input ' + i } })
  const recovery = vi.spyOn(queue, 'readConversationInputPage'), mutations = vi.spyOn(f.store, 'applyTimelineMutation')
  const saved = await f.client.submitAgentPrompt(input('current-bounded')) as core.AgentInputSubmissionReceipt
  await f.client.stopAgentInputWaiting({ ref: saved.ref, cancelOperationId: 'bounded-stop' })
  await vi.waitFor(async () => expect((await f.store.readCapturedHistory('recipient', { recordId: 'prompt:current-bounded' })).records[0]?.item?.inputSubmission?.status).toBe('stopped'))
  expect(recovery).not.toHaveBeenCalled()
  expect(new Set(mutations.mock.calls.map(([mutation]) => mutation.type === 'update' ? mutation.itemId : mutation.item.id))).toEqual(new Set(['prompt:current-bounded']))
  const first = await f.store.readCapturedHistory('recipient'), revision = first.stream.revision
  await f.client.stopAgentInputWaiting({ ref: saved.ref, cancelOperationId: 'bounded-stop' })
  await (Reflect.get(f.client, 'humanInputProjectionWork') as Promise<void> | undefined)
  expect((await f.store.readCapturedHistory('recipient')).stream.revision).toBe(revision)
  await f.client.readAgentConversation(reference)
  expect(recovery.mock.calls.length).toBeGreaterThan(1)
  const recovered = (await f.store.readCapturedHistory('recipient')).stream.revision
  const writes = mutations.mock.calls.length
  recovery.mockClear()
  await f.client.readAgentConversation(reference)
  expect(recovery).toHaveBeenCalledOnce()
  expect((await recovery.mock.results[0]!.value).items).toHaveLength(0)
  expect((await f.store.readCapturedHistory('recipient')).stream.revision).toBe(recovered)
  expect(mutations).toHaveBeenCalledTimes(writes)
  const memory = new core.AgentMuxMemoryAgentSessionStore()
  await memory.compareAndSwap(null, await f.store.readMetadata('recipient'))
  let beforeFirstSequence: number | undefined
  for (;;) {
    const page = await f.store.readCapturedHistory('recipient', { limit: 200, ...(beforeFirstSequence === undefined ? {} : { beforeFirstSequence }) })
    for (const record of page.records) await memory.applyTimelineMutation({ type: 'append', agentSessionId: 'recipient', item: record.item })
    if (!page.more) break
    beforeFirstSequence = page.nextBeforeFirstSequence!
  }
  await memory.recordInputConversationProjection('recipient', await queue.readConversationInputCut('recipient'))
  const pages = vi.spyOn(memory, 'readInputConversationProjection'), memoryClient = new core.AgentMuxClient({ store: memory })
  cleanup.push(() => memoryClient.dispose())
  const publicPage = await memoryClient.readAgentConversation(reference)
  expect(core.parseConversationReadPage(publicPage, reference)).toEqual(publicPage)
  const seen = new Set((await Promise.all(pages.mock.results.map(result => result.value))).flatMap(page => page.pending.map(row => row.key.kind === 'prompt' ? row.key.submissionId : '')))
  expect(seen).toEqual(new Set(older))
  expect(pages.mock.calls.length).toBeGreaterThan(2)
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('unknown original input bytes remain unknown without rejoin replay and retain readable public content', async () => {
  const f = await owner(); f.inner.connected = true; f.inner.kernel.isConnected = () => true
  const original = f.inner.kernel.input as (...args: unknown[]) => Promise<unknown>
  const lost = vi.fn(async (...args: unknown[]) => { await original(...args); throw new core.AgentMuxError('Original byte acknowledgment was lost', 'INPUT_ACK_UNKNOWN', undefined, { disposition: 'unknown', confirmedInputBytes: null }) })
  f.inner.kernel.input = lost
  await f.client.submitAgentPrompt(input('unknown-original'))
  await vi.waitFor(async () => expect((await f.client.inspectAgentInput({ key: key('unknown-original') }))?.status).toBe('unknown'))
  const receipt = (await f.client.inspectAgentInput({ key: key('unknown-original') }))!
  await f.client.rejoinAgentInputWaiting({ ref: receipt.ref })
  const page = await f.client.readAgentConversation(reference)
  expect(inputs(page)).toHaveLength(1)
  expect(inputs(page)[0]!.original.item).toMatchObject({ inputSubmission: { status: 'unknown', observation: 'closed' }, content: input('unknown-original').prompt })
  expect(lost).toHaveBeenCalledOnce(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  if (process.env.SAVED_INPUT_SCENE_DIRECTORY) {
    await mkdir(process.env.SAVED_INPUT_SCENE_DIRECTORY, { recursive: true })
    await writeFile(join(process.env.SAVED_INPUT_SCENE_DIRECTORY, 'unknown-scene.json'), JSON.stringify(page, null, 2))
  }
})


it('a generic content mutation cannot corrupt the saved original input across File commit and reopening', async () => {
  const f = await owner()
  await f.client.submitAgentPrompt({ ...input('immutable-original'), agentMuxNote: undefined })
  await vi.waitFor(async () => expect((await f.store.readCapturedHistory('recipient', { recordId: 'prompt:immutable-original' })).records).toHaveLength(1))
  const initial = await f.store.readCapturedHistory('recipient'), original = initial.records[0]!
  await expect(f.store.applyTimelineMutation({ type: 'update', agentSessionId: 'recipient', itemId: original.item.id,
    updatedAt: original.item.updatedAt + 1, content: 'A replacement must never inherit the original input witness' }))
    .rejects.toMatchObject({ code: 'AGENT_TIMELINE_ID_CONFLICT' })
  expect(await f.store.readCapturedHistory('recipient')).toEqual(initial)
  await f.store.applyTimelineMutation({ type: 'update', agentSessionId: 'recipient', itemId: original.item.id,
    updatedAt: original.item.updatedAt + 2, content: original.item.content })
  expect(await f.store.readCapturedHistory('recipient')).toEqual(initial)
  await f.client.readAgentConversation(reference)
  await f.client.dispose()
  const store = new core.AgentMuxFileAgentSessionStore(f.store.path), reader = new core.AgentMuxClient({ store })
  cleanup.push(() => reader.dispose())
  const originalInput = vi.spyOn(Reflect.get(reader, 'messageQueue') as core.DurableAgentMuxMessageQueue, 'inspectInput').mockResolvedValue(null)
  const unavailable = await reader.readAgentConversation(reference)
  expect(inputs(unavailable)).toHaveLength(1)
  expect(unavailable.coverage.flatMap(source => source.gaps).some(gap => gap.code === 'AGENT_INPUT_CONVERSATION_UNCONFIRMED')).toBe(true)
  originalInput.mockRestore()
  const page = await reader.readAgentConversation(reference)
  expect(page.coverage.flatMap(source => source.gaps).some(gap => gap.code === 'AGENT_INPUT_CONVERSATION_UNCONFIRMED')).toBe(false)
  expect(core.parseConversationReadPage(page, reference)).toEqual(page)
  expect(inputs(page)).toHaveLength(1)
  expect(inputs(page)[0]!.original.item).toMatchObject({ content: input('immutable-original').prompt,
    publicContent: 'confirmed', inputRef: key('immutable-original'), inputOrigin: original.item.inputOrigin,
    inputSubmission: { status: 'waiting', observation: 'rejoin-needed' } })
  expect((await reader.readAgentInputMailbox({ agentSessionId: 'recipient' })).items).toHaveLength(1)
  const inner = Reflect.get(reader, 'kernel')
  for (const method of ['status', 'input', 'identity', 'observeOutput', 'attach', 'detach', 'stop']) inner[method] = f.inner.kernel[method]
  inner.isConnected = () => true; Reflect.set(reader, 'connected', true)
  await Reflect.get(reader, 'registry').load('local')
  vi.spyOn(reader.providers.get('codex'), 'planPromptInput').mockImplementation(text => ({ kind: 'single-phase', data: text + '\r' }))
  const observed = vi.fn(), unrelated = vi.fn()
  const watch = await reader.observeConversation(reference, observed), other = await reader.observeConversation({ ...reference, agentSessionId: 'other' }, unrelated)
  cleanup.push(() => { watch.dispose(); other.dispose() }); observed.mockClear(); unrelated.mockClear()
  const notifications: Array<Extract<core.AgentMuxClientEvent, { type: 'agent-error' }>> = [], expectedInvalidations: core.AgentMuxClientEvent[] = []
  cleanup.push(reader.onEvent(event => {
    if (event.type === 'agent-error' && event.code === 'AGENT_INPUT_CONVERSATION_UNCONFIRMED') notifications.push(event)
    if (event.type === 'agent-input' ? event.receipt.key.agentSessionId === 'recipient' : (event.type === 'agent-timeline' || event.type === 'agent-error' && event.code === 'AGENT_INPUT_CONVERSATION_UNCONFIRMED') && event.agentSessionId === 'recipient') expectedInvalidations.push(event)
  }))
  const originalRecord = Reflect.get(reader, 'recordPromptMessageAfterSideEffect').bind(reader)
  const afterEffect = vi.spyOn(reader as unknown as { recordPromptMessageAfterSideEffect(...args: unknown[]): Promise<void> }, 'recordPromptMessageAfterSideEffect')
    .mockImplementation(async (...args) => {
      vi.spyOn(Reflect.get(reader, 'messageQueue') as core.DurableAgentMuxMessageQueue, 'readConversationInput')
        .mockRejectedValueOnce(new Error('Saved-input projection lookup unavailable after the native ACK'))
      await originalRecord(...args)
    })
  const failedReceipt = vi.spyOn(store, 'applyTimelineMutation').mockRejectedValue(new Error('Receipt projection unavailable after reader warmup'))
  const saved = (await reader.inspectAgentInput({ key: key('immutable-original') }))!
  await reader.rejoinAgentInputWaiting({ ref: saved.ref })
  await vi.waitFor(async () => expect((await reader.inspectAgentInput({ key: saved.key }))?.status).toBe('terminal-confirmed'))
  await vi.waitFor(() => expect(notifications.some(event => event.message?.includes('after the native ACK'))).toBe(true), { timeout: 5000 })
  const missingReceipt = await reader.readAgentConversation(reference)
  expect(missingReceipt.coverage.flatMap(source => source.gaps).some(gap => gap.code === 'AGENT_INPUT_CONVERSATION_UNCONFIRMED')).toBe(true)
  expect(failedReceipt.mock.calls.some(([mutation]) => mutation.type !== 'update' && mutation.item.inputSubmission?.status === 'terminal-confirmed')).toBe(true)
  expect(afterEffect).toHaveBeenCalledOnce(); afterEffect.mockRestore()
  await vi.waitFor(() => expect(observed.mock.calls.filter(([value]) => value.kind === 'invalidated' && value.source.kind === 'captured')).toHaveLength(expectedInvalidations.length))
  expect(expectedInvalidations.length).toBeGreaterThanOrEqual(2); expect(expectedInvalidations.length).toBeLessThan(10)
  expect(unrelated).not.toHaveBeenCalled()
  const beforeFailedRead = observed.mock.calls.length
  for (let retry = 0; retry < 2; retry++) expect((await reader.readAgentConversation(reference)).coverage.flatMap(source => source.gaps).some(gap => gap.code === 'AGENT_INPUT_CONVERSATION_UNCONFIRMED')).toBe(true)
  expect(observed).toHaveBeenCalledTimes(beforeFailedRead)
  failedReceipt.mockRestore()
  const recovered = await reader.readAgentConversation(reference)
  expect(inputs(recovered)).toHaveLength(1)
  expect(inputs(recovered)[0]!.id).toBe(inputs(page)[0]!.id)
  expect(inputs(recovered)[0]!.original.item).toMatchObject({ content: input('immutable-original').prompt,
    inputSubmission: { status: 'terminal-confirmed', observation: 'closed' } })
  expect(f.inner.kernel.input).toHaveBeenCalledOnce(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('retains unqualified historical prompt keys and projects independent later inputs through the original watch', async () => {
  const f = await owner()
  const write = vi.spyOn(f.store, 'applyTimelineMutation').mockRejectedValue(new Error('Captured writer was offline'))
  for (const id of ['before-gap', 'missing-key', 'foreign-run', 'after-gap']) await f.client.submitAgentPrompt(input(id))
  await (Reflect.get(f.client, 'humanInputProjectionWork') as Promise<void> | undefined)
  write.mockRestore()
  for (const id of ['missing-key', 'foreign-run']) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: 'recipient', item: {
    id: 'prompt:' + id, agentSessionId: 'recipient', kind: 'user_message', source: 'user', status: 'complete',
    authorHuman: true, content: input(id).prompt, title: 'Saved human input', createdAt: 1, updatedAt: 1,
    ...(id === 'foreign-run' ? { publicContent: 'confirmed', inputRef: { ...key(id), expectedRun: { runId: 'other-original-run' } } } : {})
  } })
  const original = (await f.store.readCapturedHistory('recipient')).records
  const queue = Reflect.get(f.client, 'messageQueue') as core.DurableAgentMuxMessageQueue
  const inspected = vi.spyOn(queue, 'inspectInput'), pages = vi.spyOn(queue, 'readConversationInputPage')
  const timeline = vi.spyOn(f.store, 'applyTimelineMutation')
  const open = async (reason = 'no saved Run reference') => {
    const frame = await f.client.readAgentConversation({ ...reference, inputProjection: 'committed' })
    const events: core.ConversationObservation[] = []
    const observer = await f.client.observeConversation({ ...reference, view: frame.window.view! }, event => events.push(event))
    try {
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'unavailable',
        code: 'AGENT_INPUT_CONVERSATION_UNCONFIRMED', message: expect.stringContaining(reason) })))
    } finally {
      observer.dispose()
      await f.client.releaseConversationView({ ...reference, view: frame.window.view! })
    }
  }
  await open()
  const rows = (await f.store.readCapturedHistory('recipient')).records
  for (const item of original) expect(rows.find(row => row.item.id === item.item.id)).toEqual(item)
  expect(rows.map(row => row.item.id)).toEqual(expect.arrayContaining(['prompt:before-gap', 'prompt:after-gap']))
  const before = await queue.inspectInput({ key: key('before-gap') })
  expect((await f.store.readInputConversationProjection('recipient')).cut?.sequence).toBe(before!.sequence)
  inspected.mockClear(); pages.mockClear(); timeline.mockClear()
  await open()
  expect(inspected.mock.calls.map(([ref]) => ref.key)).toEqual([key('missing-key'), key('foreign-run')])
  expect(pages).toHaveBeenCalledOnce()
  expect((await pages.mock.results[0]!.value).items).toHaveLength(0)
  expect(timeline).not.toHaveBeenCalled()

  // Independent authoritative evidence repairs only the first gap in this private store.
  const missing = original.find(row => row.item.id === 'prompt:missing-key')!.item
  await f.store.applyTimelineMutation({ type: 'upsert', agentSessionId: 'recipient',
    item: { ...missing, publicContent: 'confirmed', inputRef: key('missing-key') } })
  await open('conflicts with its original public conversation record')
  expect((await f.store.readInputConversationProjection('recipient')).cut?.sequence)
    .toBe((await queue.inspectInput({ key: key('missing-key') }))!.sequence)
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

it('a missing pending original keeps its cut while independent new input is projected on reopening', async () => {
  const f = await owner()
  await f.client.submitAgentPrompt(input('pending-original'))
  await f.client.readAgentConversation(reference)
  const original = await f.store.readInputConversationProjection('recipient')
  expect(original.pending.map(entry => entry.key)).toEqual([key('pending-original')])
  const store = new core.AgentMuxFileAgentSessionStore(f.store.path), reader = new core.AgentMuxClient({ store })
  cleanup.push(() => reader.dispose())
  const queue = Reflect.get(reader, 'messageQueue') as core.DurableAgentMuxMessageQueue
  await queue.savePromptInput({ key: key('new-behind-pending'), execution: 'immediate', environment: { providerId: 'codex', executorId: 'codex' },
    source: { kind: 'prompt', authorHuman: true, prompt: 'Independently saved input' }, admissionIntent: { kind: 'manual-actor', expectedRun: key('new-behind-pending').expectedRun } })
  const read = queue.inspectInput.bind(queue)
  const pending = vi.spyOn(queue, 'inspectInput').mockImplementation(request =>
    request.key.kind === 'prompt' && request.key.submissionId === 'pending-original' ? Promise.resolve(null) : read(request))
  const page = await reader.readAgentConversation(reference)
  expect(page.coverage.flatMap(source => source.gaps).map(gap => gap.code)).toContain('AGENT_INPUT_CONVERSATION_UNCONFIRMED')
  expect((await store.readCapturedHistory('recipient')).records.map(row => row.item.id)).toContain('prompt:new-behind-pending')
  expect((await store.readInputConversationProjection('recipient')).cut).toEqual(original.cut)
  pending.mockRestore()
  await reader.readAgentConversation(reference)
  expect((await store.readInputConversationProjection('recipient')).cut).toEqual(await queue.readConversationInputCut('recipient'))
})

it('an external Run mismatch leaves that input unconfirmed while a journal I/O failure stops the scan', async () => {
  const f = await owner(), queue = Reflect.get(f.client, 'messageQueue') as core.DurableAgentMuxMessageQueue
  const sender: core.AgentExternalMessageAuthor = { kind: 'external', connectionId: 'connection',
    actor: { application: { domain: 'chat.example', appId: 'app' }, idType: 'user_id', userId: 'author' },
    externalConversationId: 'room', externalMessageId: 'external-message', bindingId: 'binding', bindingRevision: 1, grantId: 'grant', grantRevision: 1 }
  const expectedRun = { runId: 'run-recipient' }, environment = { providerId: 'codex', executorId: 'codex' }
  const admissionIntent = { kind: 'manual-actor' as const, expectedRun }
  await queue.append({ operationId: 'original-message', messageId: 'external-id', sender, createdAt: Date.now(),
    recipient: { kind: 'agent-session', agentSessionId: 'recipient' }, recipientSessionId: 'recipient', recipientRunId: expectedRun.runId,
    senderSessionId: null, senderRunId: null, threadId: 'thread', correlationId: 'correlation', replyTo: null, workspaceId: null,
    body: 'Original external input', execution: 'immediate', admissionIntent }, { inputEnvironment: environment })
  const message = (await queue.readByOperationId('original-message'))!
  await queue.savePromptInput({ key: key('after-external'), execution: 'immediate', environment, admissionIntent,
    source: { kind: 'prompt', authorHuman: true, prompt: 'Independent later input' } })
  const read = vi.spyOn(queue, 'readByOperationId').mockRejectedValue(new Error('Journal storage unavailable'))
  const gaps = async () => (await f.client.readAgentConversation(reference)).coverage.flatMap(source => source.gaps)
  expect(await gaps()).toContainEqual(expect.objectContaining({ message: 'Journal storage unavailable' }))
  expect((await f.store.readCapturedHistory('recipient')).records).toHaveLength(0)
  read.mockResolvedValue({ ...message, envelope: { ...message.envelope, recipientRunId: 'other-run' } })
  expect(await gaps()).toContainEqual(expect.objectContaining({ message: 'The original external input journal does not match its message.' }))
  expect((await f.store.readCapturedHistory('recipient')).records.map(row => row.item.id)).toEqual(['prompt:after-external'])
  expect((await f.store.readInputConversationProjection('recipient')).cut).toBeNull()
  read.mockRestore()
  expect(await gaps()).not.toContainEqual(expect.objectContaining({ code: 'AGENT_INPUT_CONVERSATION_UNCONFIRMED' }))
  const rows = (await f.store.readCapturedHistory('recipient')).records
  expect(rows).toHaveLength(2)
  expect(rows.map(row => row.item)).toContainEqual(expect.objectContaining({ content: message.envelope.body,
    inputRef: { kind: 'message', agentSessionId: 'recipient', messageId: 'external-id', expectedRun } }))
  expect((await f.store.readInputConversationProjection('recipient')).cut).toEqual(await queue.readConversationInputCut('recipient'))
  expect(f.inner.kernel.input).not.toHaveBeenCalled()
})

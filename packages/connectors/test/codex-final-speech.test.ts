import { appendFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { parseRoomBinding } from '@agentmux/core/connections'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '../../core/src/agent-session-recovery/continuity-contract.js'
import { NativeJsonlHistoryReader } from '../../core/dist/native-jsonl-history-reader.js'
import { createPublicationConversationPort } from '../src/core-conversation-port.js'
import type { PublicationAdapter } from '../src/publication-adapter.js'
import { PublicationHost } from '../src/publication-host.js'
import { PublicationStore } from '../src/publication-store.js'
import { roomBindingFixture, context } from './fixtures/room-binding.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const row = (value: unknown) => JSON.stringify(value) + '\n'
const legacy = (message: string) => row({ type: 'event_msg', payload: { type: 'agent_message', message, phase: 'final_answer' } })
const structured = (id: string | undefined, text: string) => row({ type: 'response_item', payload: { type: 'message', id,
  role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text }] } })
const completed = (id: string, ...body: string[]) => row({ type: 'event_msg', payload: { type: 'item_completed', thread_id: 'original-native',
  turn_id: 'original-turn', item: { type: 'AgentMessage', id, phase: 'final_answer', content: body.map(text => ({ type: 'Text', text })) } } })
const usage = row({ type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: null } })

async function fixture() {
  const sent: Array<{ key: string; text: string }> = []
  const adapter: PublicationAdapter = { adapterId: 'sample', renderVersion: 'original-body', supportedRenderVersions: ['original-body'], fragmentBytes: 4096,
    prepare: operation => ({ adapterId: 'sample', renderVersion: 'original-body', requestKey: operation.operationId,
      request: { method: 'POST', path: '/original-room', contentType: 'application/json', body: operation.payload.kind === 'speech' ? operation.payload.text : '' } }),
    dispatch: async (request, target) => {
      expect(target.externalConversationId).toBe('original-group')
      if (request.request.body) sent.push({ key: request.requestKey, text: request.request.body })
      return { state: 'confirmed', mapping: { messageId: `original-platform-${request.requestKey}` } }
    } }
  const f = await roomBindingFixture(true, { retired: false, provider: 'codex', adapters: [{ adapterId: 'sample', publication: adapter,
    test: async () => ({ authentication: { state: 'ready' }, transport: { state: 'ready' }, intake: { state: 'unknown', reason: 'not-started' }, delivery: { state: 'unknown', reason: 'not-started' } }) }] })
  cleanup.push(() => f.close())
  const result = await f.bindings.bind(f.input, context)
  if (result.state !== 'applied') throw new Error(`The original test binding was ${result.state}.`)
  const { sourceFrontier: _sharedCut, ...sharedBinding } = result.binding
  // Supply the room owner's recorded narrow boundary at the same port used by the Mote connector.
  const binding = parseRoomBinding({ ...sharedBinding, sourceCheckpoints: [], publicationOrigin: { createOperationId: 'create-original-group-session' },
    scope: { ...sharedBinding.scope, publication: 'future-native-user-facing' } })
  const exact = (id: string, revision: number) => id === binding.bindingId && revision === binding.revision ? binding : null
  vi.spyOn(f.bindings, 'readExact').mockImplementation(exact)
  vi.spyOn(f.bindings, 'readCurrent').mockImplementation(id => exact(id, binding.revision))
  vi.spyOn(f.bindings, 'listActive').mockReturnValue([binding])
  const start = () => {
    const owner = new PublicationHost({ connections: f.connections, bindings: f.bindings,
      conversation: createPublicationConversationPort(() => [{ hostId: 'local', client: f.client }]) })
    cleanup.push(() => owner.close())
    return owner
  }
  const observed = (owner: PublicationHost) => owner.store.list(binding).filter(operation => operation.payload.kind === 'speech')
  const observeWriterEnd = async () => {
    const original = (await f.store.readMetadata(f.session.agentSessionId))!
    const operationId = 'original-continuity'
    await f.store.compareAndSwapMetadata(original, { ...original, continuity: { operationId, agentSessionId: original.agentSessionId,
      trigger: 'creation', policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY }, previousRun: original.run,
      admittedAt: 1, observedAt: 2, rechecks: 0, kind: 'reattachable', reason: 'original-creation', evidence: { kind: 'run-running', observedAt: 1 },
      supervision: { phase: 'settled', reason: 'frontend-backend-ended', activeAttemptOperationId: operationId, attemptCount: 1,
        attemptLimit: 1, observedAt: 2, process: { run: original.run, state: 'interrupted', observedAt: 2 } }
    } })
    return original
  }
  return { ...f, start, binding, observed, sent, observeWriterEnd }
}

it.each([false, true])('retains the complete legacy final across bookkeeping and owner reopen (multipart: %s)', async multipart => {
  const f = await fixture()
  const before = await f.client.sessionHistoryCheckpoint(f.reference.agentSessionId)
  const parts = multipart ? ['', 'The retained ', '', 'conclusion.', ''] : ['The retained conclusion.']
  const finalRows = parts.map(legacy).join(usage)
  await appendFile(f.transcript, finalRows)
  const waiting = await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })
  expect(waiting).toMatchObject({ items: [], more: false, checkpoint: before })
  const first = f.start()
  await vi.waitFor(() => expect(first.observation(f.binding.bindingId, f.binding.revision).state).toBe('ready'), { timeout: 10_000 })
  expect(f.sent).toEqual([])
  first.close()
  await appendFile(f.transcript, usage + '{"type":"response_item"')

  await f.observeWriterEnd()
  const second = f.start()
  await vi.waitFor(() => expect(f.observed(second)).toMatchObject([{ state: 'confirmed', payload: { kind: 'speech', phase: 'final', text: 'The retained conclusion.' } }]), { timeout: 10_000 })
  const [saved] = f.observed(second)
  expect(saved!.reference.source).toMatchObject({ kind: 'native', nativeSessionId: 'original-native', recordId: expect.stringMatching(/^codex-record:/u) })
  const history = await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })
  const speeches = history.items.filter(item => item.kind === 'assistant-message')
  expect(speeches).toMatchObject([{ messagePhase: 'final', contentParts: [{ kind: 'text', text: parts.join('') }] }])
  expect(speeches[0]).not.toHaveProperty('turnOutcome')
  expect(history.digests?.[speeches[0]!.id]).toBe(createHash('sha256').update(finalRows.slice(0, -1)).digest('hex'))
  const latest = await f.client.sessionHistoryPage(f.reference.agentSessionId)
  expect(latest.items.filter(item => item.kind === 'assistant-message')).toMatchObject([{ id: speeches[0]!.id, messagePhase: 'final' }])
  second.close()
  const third = f.start()
  await vi.waitFor(() => expect(third.observation(f.binding.bindingId, f.binding.revision).state).toBe('ready'), { timeout: 10_000 })
  expect(f.observed(third)).toMatchObject([{ operationId: saved!.operationId, mapping: saved!.mapping }])
  expect(f.sent).toEqual([{ key: saved!.operationId, text: 'The retained conclusion.' }])
})

it('does not publish a legacy final that contains only empty fragments', async () => {
  const f = await fixture()
  const before = await f.client.sessionHistoryCheckpoint(f.reference.agentSessionId)
  await appendFile(f.transcript, legacy('') + usage + legacy(''))
  expect(await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })).toMatchObject({ items: [], checkpoint: before })

  await f.observeWriterEnd()
  const owner = f.start()
  await vi.waitFor(() => expect(owner.observation(f.binding.bindingId, f.binding.revision).state).toBe('ready'), { timeout: 10_000 })
  const history = await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })
  expect(history.checkpoint).not.toEqual(before)
  expect(history.items.filter(item => item.kind === 'assistant-message')).toEqual([])
  expect(f.observed(owner)).toEqual([])
  expect(f.sent).toEqual([])
})

it.each(['absent', 'with-id', 'without-id'] as const)('publishes one paginated final in the original room (structured copy: %s)', async copy => {
  const f = await fixture()
  const id = 'completed-original', body = 'First part. Second part.'
  await writeFile(f.transcript, row({ type: 'session_meta', payload: { id: 'original-native', cwd: f.root, history_mode: 'paginated' } }))
  const before = await f.client.sessionHistoryCheckpoint(f.reference.agentSessionId)
  await appendFile(f.transcript, completed(id, 'First part. ', 'Second part.') + usage)
  expect(await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })).toMatchObject({ items: [], checkpoint: before })
  if (copy !== 'absent') await appendFile(f.transcript, structured(copy === 'with-id' ? id : undefined, body))
  else await f.observeWriterEnd()
  const first = f.start()
  await vi.waitFor(() => expect(f.observed(first)).toMatchObject([{ state: 'confirmed', payload: { kind: 'speech', phase: 'final', text: body } }]), { timeout: 10_000 })
  const changes = await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })
  const speeches = changes.items.filter(item => item.kind === 'assistant-message')
  expect(speeches).toMatchObject([{ id: copy === 'without-id' ? expect.stringMatching(/^codex-record:/u) : id, messagePhase: 'final' }])
  expect(speeches[0]).not.toHaveProperty('turnOutcome')
  expect(changes.identities?.[speeches[0]!.id]).toBe(copy === 'without-id' ? 'position' : 'protocol')
  first.close()
  const reopened = f.start()
  await vi.waitFor(() => expect(reopened.observation(f.binding.bindingId, f.binding.revision).state).toBe('ready'), { timeout: 10_000 })
  expect(f.sent.map(item => item.text)).toEqual([body])
})

it('does not borrow a previous Run exit for new bytes in the same native source', async () => {
  const f = await fixture()
  const before = await f.client.sessionHistoryCheckpoint(f.reference.agentSessionId)
  await f.observeWriterEnd()
  const original = (await f.store.readMetadata(f.session.agentSessionId))!
  const provider = f.client.providers.get('codex')
  const body = 'The resumed writer has the same native source.'
  const read = vi.fn(async (...args: Parameters<NonNullable<typeof provider.readConversationChanges>>) => {
    expect(typeof args[0].confirmNativeWriterEnded).toBe('function')
    const { continuity: _oldContinuity, ...retained } = original
    await f.store.compareAndSwap(original, { ...retained, run: { runId: 'resumed-original-run' } })
    await appendFile(f.transcript, legacy(body))
    return await provider.readConversationChanges!(...args)
  })
  f.client.providers.replace({ ...provider, readConversationChanges: read })
  const changed = await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })
  expect(read).toHaveBeenCalledTimes(1)
  expect(changed).toMatchObject({ items: [], checkpoint: before })
  f.client.providers.replace(provider)
  await appendFile(f.transcript, structured('resumed-copy', body))
  const owner = f.start()
  await vi.waitFor(() => expect(f.observed(owner)).toMatchObject([{ state: 'confirmed', reference: { source: { recordId: 'resumed-copy' } } }]), { timeout: 10_000 })
  expect(f.sent.map(item => item.text)).toEqual([body])
})

it('publishes the adjacent structured original once without reading the preceding record', async () => {
  const f = await fixture()
  const before = await f.client.sessionHistoryCheckpoint(f.reference.agentSessionId)
  await appendFile(f.transcript, legacy('The ordinary answer.'))
  expect(await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })).toMatchObject({ items: [], checkpoint: before })
  await appendFile(f.transcript, structured('structured-original', 'The ordinary answer.'))
  const predecessor = vi.spyOn(NativeJsonlHistoryReader.prototype, 'readBefore')
  try {
    const changes = await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })
    expect(changes.items.filter(item => item.kind === 'assistant-message').map(item => item.id)).toEqual(['structured-original'])
    expect(predecessor).not.toHaveBeenCalled()
  } finally { predecessor.mockRestore() }
  const owner = f.start()
  await vi.waitFor(() => expect(f.observed(owner)).toMatchObject([{ state: 'confirmed', reference: { source: { recordId: 'structured-original' } } }]), { timeout: 10_000 })
  expect(f.sent.map(item => item.text)).toEqual(['The ordinary answer.'])
})

it.each([true, false])('reviews a skipped final using only the writer evidence sealed with its range (closed at capture: %s)', async closedAtCapture => {
  const f = await fixture()
  await appendFile(f.transcript, legacy('Original final behind the old cut.'))
  const { checkpoint } = await f.client.conversationCheckpoint(f.reference)
  const cuts = checkpoint.frontier.cuts.filter(cut => cut.kind === 'native')
  const sources = checkpoint.frontier.scope.sources.filter(source => source.kind === 'native')
  // Reproduce the prior reader's committed end before starting this worker.
  const saved = new PublicationStore(f.connections.database, f.bindings).checkpoint(f.binding, checkpoint.sourceHostId,
    { ...checkpoint, frontier: { ...checkpoint.frontier, scope: { sources }, cuts } })
  const liveBeforeCapture = closedAtCapture ? await f.observeWriterEnd() : undefined
  const owner = f.start()
  await vi.waitFor(() => expect(owner.observation(f.binding.bindingId, f.binding.revision).state).toBe('ready'))
  const input = { connectionId: f.binding.connectionId, bindingId: f.binding.bindingId, bindingRevision: f.binding.revision }
  const operationId = 'review-original-skipped-final'
  await owner.recoverSource({ ...input, review: { action: 'prepare', operationId } }, context)
  await vi.waitFor(() => expect(owner.store.nativeReview(f.binding, operationId)?.state).toBe('ready'), { timeout: 10_000 })
  expect(owner.store.retainedCheckpoint(f.binding)).toEqual(saved)
  expect(f.sent).toEqual([])
  if (liveBeforeCapture) await f.store.compareAndSwapMetadata(await f.store.readMetadata(f.session.agentSessionId), liveBeforeCapture)
  else await f.observeWriterEnd()
  owner.close()

  const reopened = f.start()
  const { review } = await reopened.recoverSource({ ...input, review: { action: 'inspect', operationId } }, context)
  if (closedAtCapture) {
    expect(review).toMatchObject({ publicRecords: 1, items: [{ disposition: 'unconfirmed', text: 'Original final behind the old cut.' }] })
    const approved = await reopened.recoverSource({ ...input, review: { action: 'approve', operationId, digest: review!.digest! } }, context)
    expect(approved.review?.acceptedDigest).toBe(review!.digest)
    await vi.waitFor(() => expect(reopened.store.nativeRecovery(f.binding)?.phase).toBe('complete'), { timeout: 10_000 })
  } else expect(review).toMatchObject({ publicRecords: 0, items: [] })
  expect(f.sent).toEqual([])
})

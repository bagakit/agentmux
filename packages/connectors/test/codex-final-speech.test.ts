import { appendFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { parseRoomBinding } from '@agentmux/core/connections'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '../../core/src/agent-session-recovery/continuity-contract.js'
import { createPublicationConversationPort } from '../src/core-conversation-port.js'
import type { PublicationAdapter } from '../src/publication-adapter.js'
import { PublicationHost } from '../src/publication-host.js'
import { roomBindingFixture, context } from './fixtures/room-binding.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const legacy = (message: string) => JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message, phase: 'final_answer' } }) + '\n'
const structured = (id: string, text: string) => JSON.stringify({ type: 'response_item', payload: { type: 'message', id,
  role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text }] } }) + '\n'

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
  return { ...f, start, binding, observed, sent }
}

it('retains the final frame and publishes it exactly once after reopening a closed original source without a completion', async () => {
  const f = await fixture()
  const before = await f.client.sessionHistoryCheckpoint(f.reference.agentSessionId)
  await appendFile(f.transcript, legacy('The retained conclusion.'))
  const waiting = await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })
  expect(waiting).toMatchObject({ items: [], more: false, checkpoint: before })
  const first = f.start()
  await vi.waitFor(() => expect(first.observation(f.binding.bindingId, f.binding.revision).state).toBe('ready'), { timeout: 10_000 })
  expect(f.sent).toEqual([])
  first.close()
  await appendFile(f.transcript, '{"type":"response_item"')

  const current = (await f.store.readMetadata(f.session.agentSessionId))!
  const operationId = 'original-continuity'
  await f.store.compareAndSwapMetadata(current, { ...current, continuity: { operationId, agentSessionId: current.agentSessionId,
    trigger: 'creation', policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY }, previousRun: current.run,
    admittedAt: 1, observedAt: 2, rechecks: 0, kind: 'reattachable', reason: 'original-creation', evidence: { kind: 'run-running', observedAt: 1 },
    supervision: { phase: 'settled', reason: 'frontend-backend-ended', activeAttemptOperationId: operationId, attemptCount: 1,
      attemptLimit: 1, observedAt: 2, process: { run: current.run, state: 'interrupted', observedAt: 2 } }
  } })
  const second = f.start()
  await vi.waitFor(() => expect(f.observed(second)).toMatchObject([{ state: 'confirmed', payload: { kind: 'speech', phase: 'final', text: 'The retained conclusion.' } }]), { timeout: 10_000 })
  const [saved] = f.observed(second)
  expect(saved!.reference.source).toMatchObject({ kind: 'native', nativeSessionId: 'original-native', recordId: expect.stringMatching(/^codex-record:/u) })
  const history = await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })
  expect(history.items).toMatchObject([{ kind: 'assistant-message', messagePhase: 'final' }])
  expect(history.items[0]).not.toHaveProperty('turnOutcome')
  const latest = await f.client.sessionHistoryPage(f.reference.agentSessionId)
  expect(latest.items.at(-1)).toMatchObject({ id: history.items[0]!.id, kind: 'assistant-message', messagePhase: 'final' })
  second.close()
  const third = f.start()
  await vi.waitFor(() => expect(third.observation(f.binding.bindingId, f.binding.revision).state).toBe('ready'), { timeout: 10_000 })
  expect(f.observed(third)).toMatchObject([{ operationId: saved!.operationId, mapping: saved!.mapping }])
  expect(f.sent).toEqual([{ key: saved!.operationId, text: 'The retained conclusion.' }])
})

it('keeps the structured original as the only speech when its adjacent Codex final arrives later', async () => {
  const f = await fixture(), owner = f.start()
  const before = await f.client.sessionHistoryCheckpoint(f.reference.agentSessionId)
  await appendFile(f.transcript, legacy('The ordinary answer.'))
  expect(await f.client.readSessionHistoryChanges(f.reference.agentSessionId, { checkpoint: before })).toMatchObject({ items: [], checkpoint: before })
  await appendFile(f.transcript, structured('structured-original', 'The ordinary answer.'))
  await vi.waitFor(() => expect(f.observed(owner)).toMatchObject([{ state: 'confirmed', reference: { source: { recordId: 'structured-original' } } }]), { timeout: 10_000 })
  expect(f.sent.map(item => item.text)).toEqual(['The ordinary answer.'])
})

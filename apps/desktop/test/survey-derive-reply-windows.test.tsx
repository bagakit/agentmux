// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { api } from '../src/renderer/src/lib/api'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { sourceConversationPort } from '../src/renderer/src/lib/focus-source-conversation'
import type { QueryRecipient } from '../src/renderer/src/lib/focus-query-rounds'
import { readQueryReply, type QueryReplyWindows } from '../src/renderer/src/lib/focus-replies'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
composerDOM()
const session = composerSession()
const { hostId, agentSessionId, run } = session.control
const source = { providerId: 'codex', nativeSessionId: 'original-thread' } as const
function task(operationId: string, sid = agentSessionId, host = hostId): QueryRecipient {
  return { agent: { hostId: host, sid, contextId: sid, name: 'Research' },
    receipt: 'Queued', input: { runId: run.runId, operationId } }
}

it('shares one original conversation view for separate submissions and inspects each operation independently', async () => {
  const reader = await conversationPagePortFixture(session.control, source, async id => ({
    agentSessionId: id, source, nextCursor: null,
    items: ['a', 'b'].map(turnId => ({ id: 'message-' + turnId, kind: 'assistant-message', turnId, messagePhase: 'final',
      contentParts: [{ kind: 'text', contentEligibility: 'public', text: 'Answer ' + turnId }] }))
  }))
  try {
    const inspect = vi.spyOn(api.sessions, 'inspectSubmission').mockImplementation(async (_, key) => {
      if (key.kind !== 'prompt') return null
      const { submissionId } = key
      return { agentSessionId, run, admission: { operationId: submissionId, submissionId, startByte: 0, endByte: 1 },
        nativeResult: { state: 'completed', run, promptSubmissionId: submissionId, nativeTurnId: submissionId,
          nativeSessionId: source.nativeSessionId, sourceId: JSON.stringify([source.providerId, source.nativeSessionId]),
          recordId: 'end-' + submissionId, observedAt: 1, correlation: { kind: 'native-ack', clientCorrelation: submissionId } } }
    })
    const windows: QueryReplyWindows = new Map()
    const signal = new AbortController().signal
    const read = (operation: string) => readQueryReply(task(operation), [], signal, windows)
    await expect(Promise.all([read('a'), read('b')])).resolves.toMatchObject([
      { state: 'reply', text: 'Answer a' }, { state: 'reply', text: 'Answer b' }
    ])
    await expect(read('other')).resolves.toMatchObject({ state: 'unknown' })
    expect(inspect.mock.calls.map(([, key]) => key)).toEqual(['a', 'b', 'other'].map(submissionId =>
      ({ agentSessionId, kind: 'prompt', expectedRun: run, submissionId })))
    expect(api.conversation.releaseConversationView).toHaveBeenCalledTimes(1)
  } finally { await reader.close() }
})

it('isolates targets and signals, retains three recent windows, and retries a rejected read', async () => {
  const windows: QueryReplyWindows = new Map()
  const first = new AbortController()
  const read = vi.spyOn(api.conversation, 'readAgentConversation').mockRejectedValue(new Error('Offline'))
  const open = (id: string, host?: string, signal = first.signal) => readQueryReply(task('op', id, host), [], signal, windows)
  const pending = [open('a'), open('b'), open('c'), open('a'), open('d'), open('a'), open('b')]
  const kept = windows.size
  pending.push(open('b', 'other-host'), open('b', hostId, new AbortController().signal))
  for (const outcome of await Promise.allSettled(pending)) expect(outcome).toMatchObject({ status: 'rejected' })
  expect(read.mock.calls.map(([input]) => input.agentSessionId)).toEqual(['a', 'b', 'c', 'd', 'b', 'b', 'b'])
  expect(kept).toBe(3)
  expect(windows.size).toBe(0)
  await expect(open('a')).rejects.toThrow('Offline')
  first.abort()
  await expect(open('a')).rejects.toMatchObject({ name: 'AbortError' })
  expect(read).toHaveBeenCalledTimes(8)
})

it('never shares across Runtimes, pinned records, original space readers or ordinary unscoped reads', async () => {
  const windows: QueryReplyWindows = new Map()
  const signal = new AbortController().signal
  const read = vi.spyOn(api.conversation, 'readAgentConversation').mockRejectedValue(new Error('Offline'))
  const item = task('op')
  const identity = { runtimeId: 'original', agentSessionId }
  const context = agentContextForSession(session, undefined, undefined, undefined, null)
  const call = vi.fn(async () => { throw new Error('Offline space') })
  context.access = { identity, locations: [], select() {}, open() {}, refresh() {},
    conversationPort: sourceConversationPort({ call }, agentSessionId, new Map(), signal), conversationReference: { hostId, agentSessionId } }
  const pending = ['original', 'replacement'].map(runtimeId => {
    useAppStore.setState({ hostTransports: { [hostId]: { runtimeId, state: 'connected', transport: 'ssh',
      fallback: false, establishedAt: 1, observedAt: 2 } } })
    return readQueryReply({ ...item, agent: { ...item.agent, runtimeId } }, [], signal, windows)
  })
  const kept = windows.size
  const pinned = { revision: 'version', record: { hostId, agentSessionId, source: { ...source, kind: 'native' as const, recordId: 'saved' } } }
  for (let n = 0; n < 2; n++) pending.push(
    readQueryReply({ ...item, reply: pinned }, [], signal, windows),
    readQueryReply({ ...item, agent: { ...item.agent, source: identity } }, [context], signal, windows),
    readQueryReply(item, [], signal))
  await Promise.allSettled(pending)
  expect(kept).toBe(2)
  expect(call).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledTimes(6)
  expect(read.mock.calls.filter(([input]) => input.record)).toHaveLength(2)
})

it('uses only the original native source from the exact submission if the current thread cannot open', async () => {
  const reader = await conversationPagePortFixture(session.control, source, async id => ({
    agentSessionId: id, source, nextCursor: null, items: [{
      id: 'original-answer', kind: 'assistant-message', turnId: 'retained', messagePhase: 'final',
      contentParts: [{ kind: 'text', contentEligibility: 'public', text: 'Archived reply' }] }]
  }))
  try {
    const read = vi.mocked(api.conversation.readAgentConversation).mockRejectedValueOnce(new Error('Current unavailable'))
    const submissionId = 'retained'
    vi.spyOn(api.sessions, 'inspectSubmission').mockResolvedValue({ agentSessionId, run,
      admission: { operationId: submissionId, submissionId, startByte: 0, endByte: 1 },
      nativeSource: { actorId: 'original-actor', nativeHandle: { kind: 'provider', providerId: source.providerId,
        sessionId: source.nativeSessionId } },
      nativeResult: { state: 'completed', run, promptSubmissionId: submissionId, nativeTurnId: submissionId,
        nativeSessionId: source.nativeSessionId, sourceId: JSON.stringify([source.providerId, source.nativeSessionId]),
        recordId: 'end', observedAt: 1, correlation: { kind: 'native-ack', clientCorrelation: submissionId } } })
    const signal = new AbortController().signal
    await expect(readQueryReply(task(submissionId), [], signal, new Map())).resolves.toMatchObject({ state: 'reply', text: 'Archived reply' })
    expect(read.mock.calls[1]?.[0].nativeSource).toEqual(source)
    read.mockRejectedValueOnce(new Error('No original receipt'))
    await expect(readQueryReply(task('different'), [], signal, new Map())).rejects.toThrow('No original receipt')
    expect(api.conversation.releaseConversationView).toHaveBeenCalledTimes(1)
  } finally { await reader.close() }
})

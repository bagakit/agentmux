import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { consumeConversationWindowPage, parseConversationTimelineReadInput } from '../src/conversation-changes.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { jsonl, nativeHistoryFixture, seedUnrelatedHistory } from './fixtures/native-history-session.js'
import { holdSourceOpening, settledConversationOpening, type HistoryPageProvider } from './helpers/settled-conversation-opening.js'

it('reserves a Unix inspect for user navigation while five background windows keep their original pages', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'active-original', sessionId: 'native-main',
    message: { role: 'user', content: 'Active page' } }]))
  const active = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: active.hostId, client: f.client }] })
  const held = Array.from({ length: 5 }, holdSourceOpening)
  const provider = f.client.providers.get('claude') as HistoryPageProvider, original = provider.readSessionHistoryPage.bind(provider)
  const reads = vi.spyOn(provider, 'readSessionHistoryPage')
  try {
    const unrelated = await seedUnrelatedHistory(f)
    const path = join(f.root, 'inspect.json')
    await writeFile(path, JSON.stringify({ ...active, agentSessionId: unrelated, background: true }))
    const invocation = await parseAgentMuxCliInvocation(['agent', 'conversation', 'inspect', '--input', path])
    expect(invocation.command.method).toBe('agent.conversation.inspect')
    const background = parseConversationTimelineReadInput(invocation.params)
    let started = 0
    reads.mockImplementation(async request => {
      if (request.agentSessionId === unrelated) await held[started++]!.promise
      return original(request)
    })
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      await expect(rpc.call('agent.conversation.inspect', { ...active, background: 'high' as never }))
        .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      const windows = await Promise.all(held.map(() => rpc.call('agent.conversation.inspect', background)))
      await vi.waitFor(() => expect(started).toBe(4))
      expect(new Set(windows.map(page => page.window.id)).size).toBe(5)
      const current = await settledConversationOpening(input => rpc.call('agent.conversation.inspect', input), active)
      expect(consumeConversationWindowPage(current)).toMatchObject({ kind: 'complete', snapshot: {
        units: [{ records: [{ original: { kind: 'native', item: { id: 'active-original' } } }] }] } })
      expect(started).toBe(4)
      await rpc.call('agent.conversation.release', { ...active, view: current.window.view! })
      held[0]!.resolve()
      await vi.waitFor(() => expect(started).toBe(5))
      for (const gate of held) gate.resolve()
      for (const page of windows) {
        const cursor = page.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
        if (!cursor) throw Error('The original background opening must return its continuation')
        const joined = await rpc.call('agent.conversation.inspect', { ...background, cursor })
        expect(joined.window.id).toBe(page.window.id)
        expect(consumeConversationWindowPage(joined)).toMatchObject({ kind: 'complete', snapshot: {
          units: [{ records: [{ original: { kind: 'native', item: { id: 'unrelated-original' } } }] }] } })
        await rpc.call('agent.conversation.release', { hostId: 'local', agentSessionId: unrelated, view: joined.window.view! })
      }
      expect(reads).toHaveBeenCalledTimes(6)
      expect(f.controls.flatMap(control => control.mock.calls)).toEqual([])
    } finally { await rpc.dispose() }
  } finally {
    for (const gate of held) gate.resolve()
    reads.mockRestore()
    await server.stop()
    await f.close()
  }
})

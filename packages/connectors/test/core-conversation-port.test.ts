import { expect, it, vi } from 'vitest'
import { jsonl, nativeHistoryFixture } from '../../core/test/fixtures/native-history-session.js'
import { settledConversationOpening } from '../../core/test/helpers/settled-conversation-opening.js'
import { createPublicationConversationPort } from '../src/core-conversation-port.js'

it('uses ordinary capacity for publication reads while retaining the routed original and cancellation', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'assistant', sessionId: 'native-main', uuid: 'original',
    message: { role: 'assistant', content: 'Original publication' } }]))
  const ref = { hostId: 'publication-host', agentSessionId: f.session.agentSessionId }
  const port = createPublicationConversationPort(() => [{ hostId: ref.hostId, client: f.client }])
  const reads = vi.spyOn(f.client, 'readAgentConversation'), release = vi.spyOn(f.client, 'releaseConversationView')
  const { signal } = new AbortController()
  try {
    const page = await settledConversationOpening(input => port.inspect(input, signal), ref)
    expect(page).toMatchObject({ ...ref, window: { complete: true, itemCount: 1 } })
    expect(reads).toHaveBeenCalled()
    for (const [request, options] of reads.mock.calls) {
      expect(request).toMatchObject({ hostId: 'local', agentSessionId: ref.agentSessionId, background: true })
      expect(options?.signal).toBe(signal)
    }
    await port.release!({ ...ref, view: page.window.view! })
    expect(release).toHaveBeenCalledTimes(1)
    expect(await release.mock.results[0]!.value).toMatchObject({ viewId: page.window.id, released: true })
    expect(f.controls.flatMap(control => control.mock.calls)).toEqual([])
  } finally { await f.close() }
})

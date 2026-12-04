// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { holdSourceOpening } from '../../../packages/core/test/helpers/settled-conversation-opening'
import { readCapturedHistoryOpening } from '../../../packages/core/src/captured-history'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import type { ConversationReadApi } from '../src/shared/conversation-read'
import { readSourceConversationRecap } from '../src/renderer/src/lib/focus-source-conversation'
import { isolateCoreFixtureEnvironment } from './helpers/isolate-core-environment'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })

it.each(['failure', 'cancel'] as const)('releases the original partial Focus recap after a later %s', async failure => {
  const directory = await mkdtemp(join(tmpdir(), 'amx-focus-recap-'))
  isolateCoreFixtureEnvironment(directory)
  const fixture = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 4 }, (_, index) => ({
    type: 'assistant', uuid: `original-${index}`, sessionId: 'native-main',
    message: { role: 'assistant', content: `Original recap ${index}.`.repeat(3000) }
  }))))
  await fixture.store.applyTimelineMutation({ type: 'append', agentSessionId: fixture.session.agentSessionId,
    item: { id: 'original-captured', agentSessionId: fixture.session.agentSessionId, kind: 'assistant_message',
      source: 'native-hook', status: 'complete', title: 'Original captured recap', content: 'Another original recap source.'.repeat(2000),
      createdAt: 1, updatedAt: 1 } })
  const controller = new AbortController()
  const originalError = new Error(`The original recap continuation ${failure}.`)
  const release = vi.spyOn(fixture.client, 'releaseConversationView')
  let first: Awaited<ReturnType<ConversationReadApi['readAgentConversation']>> | undefined, reads = 0
  const port: ConversationReadApi = {
    readAgentConversation: async (input, options) => {
      expect(input.background).toBe(true)
      if (++reads === 1) {
        // Either original exceeds the transport budget, whichever first becomes readable.
        first = await fixture.client.readAgentConversation({ ...input, limit: 1, maxBytes: 32 * 1024 }, options)
        expect(first.window.complete).toBe(false)
        expect(first.window.view).toBeNull()
        expect(first.window.replay).toEqual(expect.any(String))
        expect(first.nextCursor).toEqual(expect.any(String))
        return first
      }
      if (failure === 'cancel') {
        controller.abort(originalError)
        options?.signal?.throwIfAborted()
      }
      throw originalError
    },
    readConversationChanges: fixture.client.readConversationChanges.bind(fixture.client),
    observeConversation: fixture.client.observeConversation.bind(fixture.client),
    releaseConversationView: fixture.client.releaseConversationView.bind(fixture.client)
  }
  try {
    await expect(readSourceConversationRecap(port, fixture.session.agentSessionId, controller.signal)).rejects.toBe(originalError)
    expect(reads).toBe(2)
    expect(first).toBeDefined()
    expect(release.mock.calls.map(([input]) => input.view)).toEqual([first!.window.replay])
    await expect(release.mock.results[0]!.value).resolves.toMatchObject({ released: true })
    // The real Core owner confirms the consumer already released this exact candidate.
    await expect(fixture.client.releaseConversationView({ hostId: 'local', agentSessionId: fixture.session.agentSessionId,
      view: first!.window.replay })).resolves.toMatchObject({ released: false })
    expect(fixture.controls.flatMap(control => control.mock.calls)).toEqual([])
  } finally {
    await fixture.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('shows the verified Focus recap while its captured opening is pending, then releases the completed original view', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amx-focus-recap-'))
  isolateCoreFixtureEnvironment(directory)
  const fixture = await nativeHistoryFixture('claude', jsonl([{ type: 'assistant', uuid: 'original-native', sessionId: 'native-main',
    message: { role: 'assistant', content: 'Original native recap' } }]))
  const agentSessionId = fixture.session.agentSessionId, resume = holdSourceOpening()
  try {
    await fixture.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { id: 'original-captured', agentSessionId,
      kind: 'assistant_message', source: 'native-hook', status: 'complete', title: 'Captured recap', content: 'Original captured recap', createdAt: 1, updatedAt: 1 } })
    const read = fixture.store[readCapturedHistoryOpening].bind(fixture.store)
    const captured = vi.spyOn(fixture.store, readCapturedHistoryOpening).mockImplementationOnce(async (...args) => { await resume.promise; return read(...args) })
    const release = vi.spyOn(fixture.client, 'releaseConversationView'), shown = holdSourceOpening()
    let visible: string[] | undefined
    const final = readSourceConversationRecap(fixture.client, agentSessionId, new AbortController().signal, reading => {
      visible = reading.records.map(record => record.content); shown.resolve()
    })
    try {
      await shown.promise
      expect(visible).toEqual(['Original native recap'])
      expect(release).not.toHaveBeenCalled()
    } finally { resume.resolve() }
    expect((await final).records.map(record => record.content).sort()).toEqual(['Original captured recap', 'Original native recap'])
    expect(captured).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
    // Publishing the finished recap does not wait for the Core release receipt.
    await expect(release.mock.results[0]!.value).resolves.toMatchObject({ released: true })
    await expect(fixture.client.releaseConversationView(release.mock.calls[0]![0])).resolves.toMatchObject({ released: false })
  } finally { resume.resolve(); await fixture.close(); await rm(directory, { recursive: true, force: true }) }
})

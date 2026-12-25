import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CONVERSATION_MAX_READ_BYTES, CONVERSATION_MAX_WINDOW_RECORDS, projectConversationWindow, requestRelativeConversationView,
  type AgentConversationReadPage, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import { isolateCoreFixtureEnvironment } from '../../../apps/desktop/test/helpers/isolate-core-environment.js'
import { jsonl, nativeHistoryFixture } from '../../core/test/fixtures/native-history-session.js'
import { readTemporaryConversation, sourceOpeningCursor } from '../src/lib/read-conversation-frame.js'

const longBody = 'x'.repeat(96 * 1024)
let root: string
let history: Awaited<ReturnType<typeof nativeHistoryFixture>>
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'amx-temp-read-'))
  isolateCoreFixtureEnvironment(root)
  history = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 4 }, (_, i) => ({
    type: 'assistant', uuid: 'body-' + i, sessionId: 'native-main',
    message: { role: 'assistant', content: 'Reply ' + i + (i === 1 ? longBody : '') }
  }))))
})
afterEach(async () => {
  try {
    expect(history.controls.flatMap(control => control.mock.calls)).toEqual([])
  } finally {
    try { await history.close() }
    finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) }
  }
})

function reader() {
  const { client, session } = history
  const input = { hostId: 'local', agentSessionId: session.agentSessionId, background: true, processDetails: 'deferred',
    nativeSource: { providerId: session.providerId, nativeSessionId: 'native-main' }, limit: 1, maxBytes: 32 * 1024 } as const
  const read = vi.spyOn(client, 'readAgentConversation')
  const release = vi.spyOn(client, 'releaseConversationView')
  const released = async (snapshot: ConversationWindowSnapshot) => {
    expect(release).toHaveBeenCalledTimes(1)
    expect(release.mock.calls[0]![0].view).toBe(snapshot.window.view)
    await expect(release.mock.results[0]!.value).resolves.toMatchObject({ viewId: snapshot.window.id, released: true })
  }
  return { client, input, read, released }
}

const count = (snapshot: ConversationWindowSnapshot) => projectConversationWindow(snapshot).historyPage?.items.length

it('visits complete native replacements on one lease, including a fragmented reply, and stops on demand', async () => {
  const { client, input, read, released } = reader()
  const seen: ConversationWindowSnapshot[] = []
  const last = await readTemporaryConversation(client, input, undefined, undefined, frame => {
    expect(sourceOpeningCursor(frame)).toBeUndefined()
    seen.push(frame)
    return seen.length < 3
  })
  expect(seen.map(count)).toEqual([1, 2, 3])
  expect(last).toBe(seen.at(-1))
  expect(projectConversationWindow(last).records.some(row =>
    row.contentParts.some(part => part.kind === 'text' && part.text === 'Reply 1' + longBody))).toBe(true)
  expect(last.window.navigation.older).toBeTruthy()
  const pages = await Promise.all(read.mock.results.map(result => result.value))
  expect(new Set(pages.map(page => page.window.id))).toEqual(new Set([last.window.id]))
  expect(pages.some(page => !page.window.complete)).toBe(true)
  expect(pages.some(page => typeof page.update === 'object')).toBe(true)
  const requests = read.mock.calls.map(([request]) => request)
  expect(requests.filter(request => !request.cursor)).toEqual([input])
  for (const frame of seen.slice(0, -1)) {
    const cursor = requestRelativeConversationView(frame.window.navigation.older!)
    expect(requests).toContainEqual(expect.objectContaining({ cursor, processDetails: 'deferred', background: true }))
  }
  expect(requests.map(request => request.cursor)).not.toContain(requestRelativeConversationView(last.window.navigation.older!))
  await released(last)
})

it('reports the final window to the visitor when no more older history is available', async () => {
  const { client, input, released } = reader()
  const seen: number[] = []
  const last = await readTemporaryConversation(client, input, undefined, undefined, frame => {
    seen.push(count(frame)!)
    return true
  })
  expect(seen).toEqual([1, 2, 3, 4])
  expect(last.window.navigation.older).toBeNull()
  await released(last)
})

it('continues past a sparse native page when its source read extent advanced', async () => {
  const { client, input, released } = reader()
  const provider = client.providers.get('claude')
  const native = provider.readSessionHistoryPage!.bind(provider)
  vi.spyOn(provider as { readSessionHistoryPage: typeof native }, 'readSessionHistoryPage')
    .mockImplementationOnce(native)
    .mockImplementationOnce(async context => ({ ...await native(context), items: [] }))
  const seen: number[] = []
  const last = await readTemporaryConversation(client, input, undefined, undefined, frame => {
    seen.push(count(frame)!)
    return true
  })
  expect(seen).toEqual([1, 1, 2, 3])
  expect(projectConversationWindow(last).historyPage?.items[0]?.id).toBe('body-0')
  await released(last)
})

it('reaches the oldest original when a full history window must evict newer records', async () => {
  await appendFile(history.path, jsonl(Array.from({ length: CONVERSATION_MAX_WINDOW_RECORDS + 100 }, (_, i) => ({
    type: 'assistant', uuid: 'newer-' + i, sessionId: 'native-main', message: { role: 'assistant', content: 'Newer ' + i }
  }))))
  const { client, input, released } = reader()
  const sizes: number[] = []
  const last = await readTemporaryConversation(client, { ...input, limit: 100, maxBytes: CONVERSATION_MAX_READ_BYTES },
    undefined, undefined, frame => {
      sizes.push(frame.units.length)
      return true
    })
  expect(sizes.slice(-3)).toEqual(Array(3).fill(CONVERSATION_MAX_WINDOW_RECORDS))
  expect(last.window.navigation.older).toBeNull()
  expect(last.window.navigation.newer).toBeTruthy()
  expect(projectConversationWindow(last).historyPage?.items[0]?.id).toBe('body-0')
  await released(last)
})

it.each(['one-off', 'recap', 'visit'])('awaits a delayed native opening only on request (%s)', async mode => {
  const original = history.client.readAgentConversation.bind(history.client)
  const { client, input, read, released } = reader()
  const provider = client.providers.get('claude')
  const native = provider.readSessionHistoryPage!.bind(provider)
  let resume!: () => void
  const waiting = new Promise<void>(resolve => { resume = resolve })
  vi.spyOn(provider as { readSessionHistoryPage: typeof native }, 'readSessionHistoryPage').mockImplementationOnce(async context => {
    await waiting
    return native(context)
  })
  read.mockImplementationOnce(async (...args) => {
    try { return await original(...args) } finally { resume() }
  })
  const visitor = vi.fn(() => false)
  const opening = vi.fn()
  const first = await readTemporaryConversation(client, input, undefined, mode === 'recap' ? opening : undefined,
    mode === 'visit' ? visitor : undefined)
  const initial: AgentConversationReadPage = await read.mock.results[0]!.value
  expect(initial.coverage.some(row => row.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING'))).toBe(true)
  if (mode !== 'one-off') {
    expect(count(first)).toBe(1)
    expect(sourceOpeningCursor(first)).toBeUndefined()
    if (mode === 'visit') expect(visitor).toHaveBeenCalledExactlyOnceWith(first)
    else expect(opening).toHaveBeenCalledTimes(1)
  } else {
    expect(sourceOpeningCursor(first)).toBeTruthy()
    expect(read).toHaveBeenCalledTimes(1)
  }
  await released(first)
})

it('uses the available source and stops if it repeats the cursor despite a newer revision', async () => {
  const original = history.client.readAgentConversation.bind(history.client)
  const { client, input, read, released } = reader()
  let cursor: string | null = null
  read.mockImplementation(async (...args) => {
    const page = await original(...args)
    if (!page.window.complete || page.coverage.some(row => row.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING'))) return page
    cursor ??= page.window.navigation.older
    const navigation = { older: null, newer: null, available: { older: cursor, newer: null } }
    return { ...page, window: { ...page.window, navigation } }
  })
  const seen: ConversationWindowSnapshot[] = []
  await expect(readTemporaryConversation(client, input, undefined, undefined, frame => {
    seen.push(frame)
    return true
  })).rejects.toThrow(/repeated its continuation/)
  expect(seen.map(count)).toEqual([1, 2])
  await released(seen.at(-1)!)
})

it.each(['abort', 'error', 'replay', 'stalled', 'foreign window', 'foreign source'] as const)(
  'rejects %s during backfill and returns only the original lease', async failure => {
    const { client, input, read, released } = reader()
    const controller = new AbortController()
    const problem = new Error('No more pages')
    let accepted!: ConversationWindowSnapshot
    const result = readTemporaryConversation(client, input, controller.signal, undefined, frame => {
      if (accepted) throw new Error('Unexpected second frame')
      accepted = frame
      if (failure === 'abort') controller.abort(problem)
      else if (failure === 'error') read.mockRejectedValueOnce(problem)
      else {
        const previous = read.mock.results.at(-1)!.value
        read.mockImplementationOnce(async () => {
          const page = await previous
          if (failure === 'replay') return page
          const window = { ...page.window, revision: page.window.revision + 1 }
          if (failure === 'stalled') return { ...page, window: { ...window,
            navigation: { ...window.navigation, older: 'new-cursor-for-the-same-page' } } }
          if (failure === 'foreign window') return { ...page, window: { ...window, id: 'foreign' } }
          return { ...page, sourceHostId: 'other-host', window }
        })
      }
      return true
    })
    if (failure === 'error' || failure === 'abort') await expect(result).rejects.toBe(problem)
    else await expect(result).rejects.toThrow(failure === 'replay' || failure === 'stalled' ? /did not advance/ : /window changed/)
    await released(accepted)
  })

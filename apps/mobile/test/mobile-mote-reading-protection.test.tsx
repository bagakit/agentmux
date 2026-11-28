import { appendFileSync } from 'node:fs'
import { act, useState } from 'react'
import { MobileConversationStatusDetails, type MobileConversationStatus } from '../src/conversation/MobileConversationStatus'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage } from '@agentmux/core'
import type { MoteDialoguePage } from '@agentmux/core/mote-dialogue'
import { MobileConversationSurface, type MobileConversationSurfaceProps } from '../src/conversation/MobileConversationSurface'
import type { MobileMoteDialogue } from '../src/conversation/MobileMoteConversation'
import { createBrowserPlatform } from '../src/platform/browser'
import { emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, deferred, editor, evidence, fixture, history, mount, mounted, paste } from './conversation-fixture'
import { fixturePath } from '../../../test/fixture-values.mjs'

const sid = 'session-original', member = 'other', hostId = 'host-original'
const target = { spaceId: 'mote-reading', zoneId: 'zone-reading', expectedResource: { hostId, workspaceId: 'workspace-reading', workspacePath: fixturePath('mote-reading') } }
const reference = { hostId, sessionId: sid, displayWorkspaceId: 'display-reading', groupId: 'group-reading', tabId: 'tab-reading', regionId: 'region-reading' }
function page(): MoteDialoguePage {
  return { main: { target, identity: { hostId, moteId: target.spaceId }, status: 'ready',
    resource: { ...target.expectedResource, zoneId: target.zoneId, zonePath: target.expectedResource.workspacePath, path: 'MOTE.md' },
    documentRevision: 'document-A', roleRevision: 'role-A', current: reference, issue: null },
    links: [], incarnation: 'journal-reading', throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null }
}
function dialogue(value = page()): MobileMoteDialogue {
  return { key: 'reading', read: undefined, page: value, issue: null, unavailable: false, loading: false, refresh: () => {}, older: async () => {} }
}
function props(f: ReturnType<typeof fixture>): MobileConversationSurfaceProps {
  return { client: f.client, agentSessionId: sid, moteTarget: target, moteDialogue: dialogue(), moteName: '持续 Mote',
    platform: createBrowserPlatform(), connection: { state: 'connected', message: '原 Host 已连接' } }
}
async function wait(check: () => void) { await vi.waitFor(async () => { await act(async () => {}); check() }, { timeout: process.env.AGENTMUX_MOBILE_READING_MUTATION ? 2000 : 10000 }) }
beforeEach(async () => {
  const loaded = (globalThis as any).__mobileReadingProtectionEvaluated as Array<{ name: string; file: string; applied: boolean; originalSha256: string; loadedSha256: string }>
  expect(loaded.some(value => value.file.endsWith('/use-mobile-conversation-reading.tsx'))).toBe(true)
  expect(loaded.some(value => value.file.endsWith('/mote-main-input.ts'))).toBe(true)
  const variant = process.env.AGENTMUX_MOBILE_READING_MUTATION
  if (variant) expect(loaded.some(value => value.name === variant && value.applied && value.originalSha256 !== value.loadedSha256)).toBe(true)
  if (process.env.AGENTMUX_MOBILE_READING_TRACE) for (const value of loaded) appendFileSync(process.env.AGENTMUX_MOBILE_READING_TRACE, JSON.stringify({ phase: 'evaluated', ...value }) + '\n')
  localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
})
async function unmountReaders() {
  for (const item of mounted.splice(0)) { await act(async () => item.root.unmount()); item.element.remove() }
}
afterEach(async () => {
  await unmountReaders()
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('keeps the empty first source opening visible until the original hosted Reader supplies its first body', async () => {
  const { nativeHistoryFixture, jsonl } = await import('../../../packages/core/test/fixtures/native-history-session')
  const native = await nativeHistoryFixture('claude', jsonl([{ type: 'assistant', uuid: 'source-opening-original', sessionId: 'native-main',
    message: { role: 'assistant', content: [{ type: 'text', text: '迟到来源的原始正文' }] } }]), { agentSessionId: sid })
  const provider = native.client.providers.get('claude')
  const original = provider.readSessionHistoryPage!
  const readPage = original.bind(provider)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  provider.readSessionHistoryPage = vi.fn(readPage).mockImplementationOnce(async input => { await held; return readPage(input) })
  const f = fixture()
  Object.assign(f.client, { readAgentConversation: native.client.readAgentConversation.bind(native.client),
    readConversationChanges: native.client.readConversationChanges.bind(native.client), observeConversation: native.client.observeConversation.bind(native.client),
    releaseConversationView: native.client.releaseConversationView.bind(native.client) })
  try {
    const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} platform={createBrowserPlatform()}
      connection={{state:'connected',message:'原 Host 已连接'}} />)
    await wait(() => expect(view.element.querySelector('[data-conversation-gap="AGENT_CONVERSATION_SOURCE_OPENING"]')).not.toBeNull())
    expect(view.element.querySelector('.mobile-conversation__reading [role="status"]')?.textContent).toContain('正在读取对话')
    const originalEditor = editor(view.element)
    await paste(view.element, '保留等待中的草稿')
    await act(async () => release())
    await wait(() => expect(view.element.textContent).toContain('迟到来源的原始正文'))
    expect(view.element.querySelector('.mobile-conversation__reading')?.textContent).not.toContain('正在读取对话')
    expect(editor(view.element)).toBe(originalEditor)
    expect(originalEditor.textContent).toBe('保留等待中的草稿')
  } finally { release(); provider.readSessionHistoryPage = original; await unmountReaders(); await native.close() }
})

it('shows an explicit reread in the original header after the first read fails without a frame', async () => {
  const f = fixture(), options = props(f)
  const originalRead = f.client.readAgentConversation.bind(f.client)
  const first = deferred<void>(), retry = deferred<void>()
  const reads = vi.spyOn(f.client, 'readAgentConversation')
    .mockImplementationOnce(async input => { await first.promise; return originalRead(input) })
    .mockImplementationOnce(async input => { await retry.promise; return originalRead(input) })
  function Surface() {
    const [header, setHeader] = useState<HTMLElement | null>(null)
    const [status, setStatus] = useState<MobileConversationStatus | null>(null)
    const [diagnosing, setDiagnosing] = useState(false)
    return <><header ref={setHeader} /><MobileConversationSurface {...options} statusTarget={header} visible={!diagnosing} onStatusChange={setStatus} />
      <button type="button" onClick={() => setDiagnosing(true)}>打开读取诊断</button>
      {diagnosing && status && <MobileConversationStatusDetails status={status} onConnection={() => {}} returnToConversation={() => setDiagnosing(false)} />}</>
  }
  const view = await mount(<Surface />)
  const header = view.element.querySelector('header')!
  expect(reads).toHaveBeenCalledTimes(1)
  expect(header.textContent).not.toContain('正在重读')
  await act(async () => first.reject(Error('Original first read failed')))
  await wait(() => expect(header.textContent).toContain('读取失败'))
  await click(button(view.element, '打开读取诊断'))
  await click(button(view.element, '返回并重试原读取'))
  await wait(() => expect(reads).toHaveBeenCalledTimes(2))
  expect(reads.mock.calls[1]![0]).toEqual(reads.mock.calls[0]![0])
  expect(view.element.querySelector('.mobile-session-diagnostic')).toBeNull()
  expect(header.querySelector('[role="status"]')?.textContent).toBe('正在重读…')
  expect(view.element.querySelector('.mobile-conversation__empty')).toBeNull()
  await act(async () => retry.resolve())
  await wait(() => expect(view.element.textContent).toContain('原生回答'))
  expect(header.textContent).not.toContain('正在重读')
})

it('mobile reading navigation retries its failed cursor and returns to its accepted native source', async () => {
  const f = fixture(), originalRead = f.client.readAgentConversation.bind(f.client)
  let failed = false
  const retry = deferred<void>()
  const read = vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async input => {
    // Force an actual foreground return even when a separate latest page
    // could normally satisfy it without another read.
    if (input.background && input.retainLatest) throw new Error('Latest preparation deferred')
    if (input.cursor && !failed) { failed = true; throw new Error('Original reading cursor failed') }
    if (input.cursor) await retry.promise
    return originalRead(input)
  })
  const options = props(f)
  function Surface() {
    const [status, setStatus] = useState<MobileConversationStatus | null>(null)
    const [diagnosing, setDiagnosing] = useState(false)
    return <><MobileConversationSurface {...options} visible={!diagnosing} onStatusChange={setStatus} />
      <button type="button" onClick={() => setDiagnosing(true)}>打开读取诊断</button>
      {diagnosing && status && <MobileConversationStatusDetails status={status} onConnection={() => {}} returnToConversation={() => setDiagnosing(false)} />}</>
  }
  const view = await mount(<Surface />)
  await paste(view.element, '保留我的草稿')
  const originalEditor = editor(view.element)
  await click(button(view.element, '更早消息'))
  await wait(() => expect(failed).toBe(true))
  const failedCursor = read.mock.calls.at(-1)![0].cursor
  expect(failedCursor).toBeTruthy()
  read.mockClear()
  await click(button(view.element, '打开读取诊断'))
  await wait(() => expect(view.element.textContent).toContain('Original reading cursor failed'))
  expect(button(view.element, '返回并读取当前记录')).toBeDefined()
  expect(read).not.toHaveBeenCalled()
  await click(button(view.element, '返回并重试原读取'))
  await wait(() => expect(read.mock.calls[0]?.[0].cursor).toBe(failedCursor))
  expect(view.element.querySelector('.mobile-conversation-read-status')?.textContent).toBe('正在重读…')
  await act(async () => retry.resolve())
  await wait(() => expect(button(view.element, '较新消息')).toBeDefined())
  expect(read.mock.calls.map(([input]) => [input.cursor, input.background, input.nativeSource])).toEqual([
    [failedCursor, undefined, undefined], [undefined, true, history().source]
  ])
  expect(view.element.querySelector('.mobile-session-diagnostic')).toBeNull()
  read.mockClear()
  const originalObserve = f.client.observeConversation.bind(f.client)
  vi.spyOn(f.client, 'observeConversation').mockImplementation(async (...args) => {
    const handle = await originalObserve(...args)
    if (!args[0].view) return { ...handle, scope: { sources: handle.scope.sources.map(source =>
      source.kind === 'native' ? { ...source, nativeSessionId: 'replacement-native-session' } : source) } }
    return handle
  })
  const latest = button(view.element, '滚动到最新')!
  expect(latest.getAttribute('aria-label')).toBe('滚动到最新')
  expect(latest.parentElement).toBe(view.element.querySelector('.mobile-conversation__reading')?.parentElement)
  await act(async () => originalEditor.focus())
  expect(latest.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))).toBe(false)
  expect(document.activeElement).toBe(originalEditor)
  await click(latest)
  await wait(() => expect(read.mock.calls[0]?.[0]).toMatchObject({
    agentSessionId: 'session-original', hostId: 'local', nativeSource: history().source
  }))
  expect(read.mock.calls[0]![0].cursor).toBeUndefined()
  expect(editor(view.element)).toBe(originalEditor)
  expect(originalEditor.textContent).toBe('保留我的草稿')
  expect(f.submit).not.toHaveBeenCalled()
})

it('mobile reading navigation retries historical question answers without replacing the history window', async () => {
  const f = fixture(), options = props(f), read = f.client.readAgentConversation.bind(f.client)
  let historical = false, failAnswers = true
  f.readHistory.mockImplementation(async (id, input) => {
    const page = history(id)
    if (input?.cursor) page.items = [{ id: 'question-record', kind: 'assistant-message',
      contentParts: [{ kind: 'text', text: '原历史问题' }], questionRequest: {
        delivery: 'async', questions: [{ id: 'question', prompt: '如何继续？', options: [], acceptsText: true }]
      } }]
    return page
  })
  const reads = vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async input => {
    if (input.cursor) historical = true
    else if (historical && !input.background && !input.retainLatest && failAnswers) { failAnswers = false; throw new Error('Original answer context unavailable') }
    return read(input)
  })
  const status = vi.fn()
  const view = await mount(<MobileConversationSurface {...options} onStatusChange={status} />)
  await click(button(view.element, '更早消息'))
  await wait(() => expect(status.mock.calls.at(-1)?.[0].readingIssue).toContain('Original answer context unavailable'))
  reads.mockClear()
  const diagnostics = await mount(<MobileConversationStatusDetails status={status.mock.calls.at(-1)![0]} onConnection={() => {}} />)
  await click(button(diagnostics.element, '重试原读取'))
  await wait(() => expect(status.mock.calls.at(-1)?.[0].readingIssue).toBeNull())
  expect(reads.mock.calls.length).toBeGreaterThan(0)
  expect(reads.mock.calls.every(([input]) => input.agentSessionId === sid && !input.background && !input.retainLatest && input.cursor === undefined)).toBe(true)
  expect(button(view.element, '较新消息')).toBeDefined()
  expect(view.element.textContent).toContain('如何继续？')
})

it('mobile reading navigation shows sliding history in both directions after touch input and leaves passive layout alone', async () => {
  const f = fixture(), read = vi.spyOn(f.client, 'readAgentConversation')
  f.readHistory.mockImplementation(async (id, input) => {
    const page: AgentSessionHistoryPage = history(id)
    if (input?.cursor) {
      page.nextCursor = null
      page.items.unshift({ id: 'older-body', kind: 'assistant-message', contentParts: [{ kind: 'text', text: '较早一页里的原话' }] })
    }
    return page
  })
  const view = await mount(<MobileConversationSurface {...props(f)} />)
  await wait(() => expect(view.element.textContent).toContain('原生回答'))
  const feed = view.element.querySelector<HTMLElement>('.mobile-conversation__reading')!
  Object.defineProperties(feed, { scrollHeight: { configurable: true, value: 1800 }, clientHeight: { configurable: true, value: 300 } })
  const touch = async (type: string, y: number) => {
    const event = new Event(type, { bubbles: true })
    Object.defineProperty(event, 'touches', { value: [{ clientX: 80, clientY: y }] })
    await act(async () => { feed.dispatchEvent(event) })
  }
  await paste(view.element, '回翻时保留输入')
  const input = editor(view.element)
  read.mockClear()
  feed.scrollTop = 80
  await act(async () => { feed.dispatchEvent(new Event('scroll', { bubbles: true })) })
  expect(read).not.toHaveBeenCalled()
  await touch('touchstart', 80)
  await touch('touchmove', 160)
  await wait(() => expect(view.element.textContent).toContain('较早一页里的原话'))
  expect(read.mock.calls[0]![0].cursor).toBe('older-opaque')
  // Near the newer edge of a folded window the first visible row can still
  // belong to its older edge. The next valid page retires that ordinary anchor.
  const earlier = view.element.querySelector<HTMLElement>('[data-native-record-id="older-body"]')!
  const original = view.element.querySelector<HTMLElement>('[data-native-record-id="native-answer"]')!
  expect(original).not.toBeNull()
  const shell = earlier.closest<HTMLElement>('[data-conversation-layout-key]')!
  vi.spyOn(feed, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 360, 300))
  vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 8, 360, 32))
  feed.scrollTop = 1400
  await touch('touchstart', 160)
  await touch('touchmove', 80)
  await wait(() => expect(read.mock.calls.some(([request]) => request.cursor === 'fixture-latest')).toBe(true))
  await wait(() => expect(view.element.textContent).not.toContain('较早一页里的原话'))
  expect(original.isConnected).toBe(true)
  expect(editor(view.element)).toBe(input)
  expect(input.textContent).toBe('回翻时保留输入')
})

it('mobile bidirectional prefetch keeps a full window until an actual edge gesture', { timeout: 60000 }, async () => {
  const { nativeHistoryFixture, jsonl } = await import('../../../packages/core/test/fixtures/native-history-session')
  const { consumeConversationWindowPage } = await import('@agentmux/core/conversation')
  const olderText = '更早的原始答复'
  const latestText = '当前可见的最新回复'
  const native = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 1400 }, (_, index) => {
    const text = index === 130 ? olderText : index === 1399 ? latestText : null
    return { type: 'assistant', uuid: 'native-step-' + index, sessionId: 'native-main',
      message: { role: 'assistant', content: [text ? { type: 'text', text } : { type: 'thinking', thinking: 'Original process' }] } }
  })), { agentSessionId: sid })
  try {
    const f = fixture()
    const reference = { hostId: 'local', agentSessionId: sid, processDetails: 'outline' as const, maxBytes: 4 * 1024 * 1024, limit: 100 }
    const read = native.client.readAgentConversation.bind(native.client)
    async function frame(cursor?: string) {
      let assembly: Parameters<typeof consumeConversationWindowPage>[1]
      for (;;) {
        const packet = await read({ ...reference, ...(cursor ? { cursor } : { retainLatest: true }) })
        const accepted = consumeConversationWindowPage(packet, assembly)
        if (accepted.kind === 'complete') return accepted.snapshot
        assembly = accepted.pending
        cursor = packet.nextCursor!
      }
    }
    let full = await frame()
    const opening = full.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
    if (opening?.continuation) full = await frame(opening.continuation)
    for (let page = 1; page < 12; page++) full = await frame(full.window.navigation.older!)
    expect(full.outline?.reduce((count, row) => count + (row.kind === 'group' ? row.group.recordCount : row.unit.records.length), 0)).toBe(1200)

    let openingView = full.window.view
    const requests: Array<Parameters<typeof read>[0]> = []
    const preparations: Parameters<typeof read>[0][] = [], continuations: string[] = []
    const failures = new Map<Parameters<typeof read>[0], unknown>()
    const waitForFullWindow = (index: number) => wait(() => {
      const request = requests[index]!
      expect(request).toMatchObject({ agentSessionId: sid, preserveCurrent: true, cursor: expect.any(String) })
      expect(failures.get(request)).toMatchObject({ code: 'AGENT_CONVERSATION_WINDOW_FULL' })
    })
    let completedReads = 0
    const mountedRead: typeof read = async (input, options) => {
      const view = openingView
      openingView = null
      if (input.background && input.retainLatest) preparations.push(input)
      else requests.push(input)
      try {
        // Keep the first background preparation in flight until the foreground
        // reaches the current page. Its cancellation must not count as a full window.
        if (input === preparations[0]) {
          const signal = options!.signal!
          if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
          signal.throwIfAborted()
        }
        const packet = await read({ ...input, ...(view ? { view } : {}) }, options)
        if (packet.window.complete && !input.background) completedReads++
        if (input.background && !options?.signal?.aborted) {
          // A completed frame's ordinary older cursor is not a wire continuation.
          const next = !packet.window.complete ? packet.nextCursor : (!packet.window.itemCount
            ? packet.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation : undefined)
          if (next) continuations.push(next)
        }
        return packet
      }
      catch (error) { failures.set(input, error); throw error }
    }
    Object.assign(f.client, { readAgentConversation: mountedRead,
      readConversationChanges: native.client.readConversationChanges.bind(native.client),
      observeConversation: native.client.observeConversation.bind(native.client),
      releaseConversationView: native.client.releaseConversationView.bind(native.client) })
    const view = await mount(<MobileConversationSurface client={f.client} agentSessionId={sid} platform={createBrowserPlatform()}
      connection={{ state: 'connected', message: '原 Host 已连接' }} />)
    await wait(() => expect(view.element.textContent).toContain(latestText))
    await paste(view.element, '保留原草稿')
    const field = editor(view.element)
    const latest = view.element.querySelector('[data-native-record-id="native-step-1399"]')!
    const feed = view.element.querySelector<HTMLElement>('.mobile-conversation__reading')!
    let scrollHeight = 6000
    Object.defineProperties(feed, { scrollHeight: { get: () => scrollHeight }, clientHeight: { value: 300 } })
    const swipe = async (top: number, delta = -20) => {
      feed.scrollTop = top
      await act(async () => {
        for (const [kind, y] of [['touchstart', 80], ['touchmove', 80 - delta]] as const) {
          const event = new Event(kind, { bubbles: true })
          Object.defineProperty(event, 'touches', { value: [{ clientX: 80, clientY: y }] })
          feed.dispatchEvent(event)
        }
      })
    }

    const before = requests.length
    await swipe(130)
    await waitForFullWindow(before)
    expect(view.element.querySelector('[data-native-record-id="native-step-1399"]')).toBe(latest)
    expect(view.element.textContent).not.toContain('读取失败')
    expect(view.element.textContent).not.toContain(olderText)
    await wait(() => expect(view.element.querySelector('[aria-busy="true"]')).toBeNull())
    await swipe(110)
    expect(requests).toHaveLength(before + 1)
    scrollHeight = 300
    await swipe(0, -1)
    expect(requests).toHaveLength(before + 1)
    expect(view.element.querySelector('[data-native-record-id="native-step-1399"]')).toBe(latest)
    scrollHeight = 6000
    await swipe(0)
    await wait(() => expect(view.element.textContent).toContain(olderText))
    expect(requests[before + 1]?.preserveCurrent).toBeUndefined()
    const older = view.element.querySelector('[data-native-record-id="native-step-130"]')!
    expect(view.element.textContent).not.toContain(latestText)
    expect(preparations.filter(input => !input.cursor)).toHaveLength(1)
    expect(preparations[0]).toMatchObject({ agentSessionId: sid, nativeSource: { providerId: 'claude', nativeSessionId: 'native-main' } })
    const returnStart = requests.length
    await swipe(5500, 1)
    await waitForFullWindow(returnStart)
    expect(view.element.querySelector('[data-native-record-id="native-step-130"]')).toBe(older)
    expect(view.element.textContent).not.toContain('读取失败')
    await wait(() => expect(view.element.querySelector('[aria-busy="true"]')).toBeNull())
    await swipe(5600, 1)
    expect(requests).toHaveLength(returnStart + 1)
    const completed = completedReads
    await swipe(5700, 1)
    await wait(() => expect(view.element.textContent).toContain(latestText))
    expect(requests[returnStart + 1]?.preserveCurrent).toBeUndefined()
    expect(completedReads).toBe(completed + 1)
    expect(requests.slice(returnStart + 1).some(input => input.preserveCurrent)).toBe(false)
    await wait(() => expect(failures.get(preparations[0]!)).toMatchObject({ name: 'AbortError' }))
    const backStart = requests.length
    await swipe(130)
    await waitForFullWindow(backStart)
    await swipe(0)
    await wait(() => expect(view.element.textContent).toContain(olderText))
    const source = native.client as unknown as { readSessionHistoryPage: typeof native.client.sessionHistoryPage }
    const originalRead = source.readSessionHistoryPage.bind(source)
    const stalled = deferred<void>()
    const physical = vi.spyOn(source, 'readSessionHistoryPage').mockImplementation(async (...args) => {
      await stalled.promise
      return originalRead(...args)
    })
    try {
      await click(button(view.element, '滚动到最新'))
      await wait(() => expect(view.element.textContent).toContain(latestText))
      expect(physical).not.toHaveBeenCalled()
    } finally { stalled.resolve(); physical.mockRestore() }
    expect(preparations.filter(input => !input.cursor)).toHaveLength(2)
    expect(preparations.filter(input => input.cursor).map(input => input.cursor)).toEqual(continuations)
    expect(editor(view.element)).toBe(field)
    expect(field.textContent).toBe('保留原草稿')
    for (const control of native.controls) expect(control).not.toHaveBeenCalled()
  } finally { await unmountReaders(); await native.close() }
})

it('keeps an observed Discussion role after its current Main becomes unknown, freezing the original public input instead of generic input', async () => {
  const f = fixture(), options = props(f), owner = getDeviceWorkface()
  const rpc = vi.fn().mockImplementation(async (method: string, input: any) => {
    if (method === 'message.delivery.report') return
    expect(method).toBe('space.mote.dialogue.input.submit')
    const retained = owner.snapshot().record.conversation.attempts.find(([, attempt]) => attempt.operationId === input.input.operationId)?.[1]
    expect(retained?.moteMain).toEqual({ target, identity: page().main.identity, expectedRoleRevision: 'role-A', reference })
    throw Object.assign(new Error('原主角色暂不可确认；原操作保留。'), { code: 'MOTE_MAIN_INPUT_UNCONFIRMED' })
  })
  f.client.forwardRpc = rpc
  const view = await mount(<MobileConversationSurface {...options} />)
  await wait(() => expect(view.element.textContent).toContain('原生回答'))
  await paste(view.element, '留在原 Discussion 的草稿')
  const unknown = page(); unknown.main = { ...unknown.main, status: 'unconfirmed', current: null, roleRevision: null, issue: '角色来源未知' }
  await view.render(<MobileConversationSurface {...options} moteDialogue={dialogue(unknown)} />)
  await click(button(view.element, 'Send'))
  await wait(() => expect(rpc.mock.calls.filter(([method]) => method === 'space.mote.dialogue.input.submit')).toHaveLength(1))
  expect(rpc.mock.calls.find(([method]) => method === 'space.mote.dialogue.input.submit')![1]).toMatchObject({ target, expectedRoleRevision: 'role-A', input: { agentSessionId: sid, prompt: '留在原 Discussion 的草稿' } })
  expect(f.submit).not.toHaveBeenCalled()
  expect(editor(view.element).textContent).toBe('留在原 Discussion 的草稿')
  expect(button(view.element, 'Send').disabled).toBe(false)
})

it('shows the known Main handoff without turning old Discussion input into direct input, while an explicit original Thread remains usable', async () => {
  const f = fixture(), options = props(f), back = vi.fn(), rpc = vi.fn()
  f.client.forwardRpc = rpc
  const view = await mount(<MobileConversationSurface {...options} onReturnMoteMain={back} />)
  await paste(view.element, '留给 Mote 的原正文')
  const replacement = page(); replacement.main = { ...replacement.main, roleRevision: 'role-B', current: { ...reference, sessionId: member } }
  await view.render(<MobileConversationSurface {...options} moteDialogue={dialogue(replacement)} onReturnMoteMain={back} />)
  await click(button(view.element, 'Send'))
  expect(f.submit).not.toHaveBeenCalled(); expect(rpc).not.toHaveBeenCalled()
  expect(editor(view.element).textContent).toBe('留给 Mote 的原正文')
  await click(button(view.element, '返回当前主对话')); expect(back).toHaveBeenCalledWith()
  await view.render(<MobileConversationSurface {...options} moteDialogue={dialogue(replacement)} moteDirectAgent />)
  await click(button(view.element, 'Send'))
  await wait(() => expect(f.submit).toHaveBeenCalledOnce())
  expect(f.submit.mock.calls[0]![0]).toMatchObject({ agentSessionId: sid, prompt: '留给 Mote 的原正文' })
  expect(rpc).not.toHaveBeenCalled()
})

it('parks original Main and member Readers through round trips, retaining each window, scroll, follow state and draft without hidden reads', async () => {
  const f = fixture(), options = props(f)
  f.readHistory.mockImplementation(async (id, input) => {
    const original: AgentSessionHistoryPage = history(id)
    const label = id === sid ? 'Main' : 'Thread'
    const older = Boolean(input?.cursor)
    const result: AgentSessionHistoryPage = { ...original, items: [...(older ? [{ id: label + '-older', kind: 'assistant-message' as const,
      startedAt: 1, contentParts: [{ kind: 'text' as const, text: label + ' 原历史窗口' }] }] : []),
      ...original.items.map(item => ({ ...item, contentParts: [{ kind: 'text' as const, text: label + ' 原最新窗口' }] }))] }
    if (older) result.nextCursor = null
    return result
  })
  const read = vi.fn(f.client.readAgentConversation), release = vi.fn(f.client.releaseConversationView)
  f.client.readAgentConversation = read; f.client.releaseConversationView = release
  const view = await mount(<MobileConversationSurface {...options} />)
  await wait(() => expect(view.element.textContent).toContain('Main 原最新窗口'))
  const feed = view.element.querySelector<HTMLElement>('.mobile-conversation__reading')!
  Object.defineProperties(feed, { scrollHeight: { configurable: true, value: 1600 }, clientHeight: { configurable: true, value: 400 } })
  const scroll = async (top: number) => { await act(async () => { feed.scrollTop = top; feed.dispatchEvent(new Event('scroll', { bubbles: true })) }) }
  await scroll(1200); await scroll(350)
  await paste(view.element, 'Main 原草稿')
  await click(button(view.element, '更早消息'))
  await wait(() => expect(view.element.textContent).toContain('Main 原历史窗口'))
  await scroll(350)
  const mainRequests = read.mock.calls.filter(([input]) => input.agentSessionId === sid).length
  await view.render(<MobileConversationSurface {...options} agentSessionId={member} moteDirectAgent />)
  await wait(() => expect(view.element.textContent).toContain('Thread 原最新窗口'))
  await scroll(1200); await scroll(780); await paste(view.element, 'Thread 原草稿')
  expect(read.mock.calls.filter(([input]) => input.agentSessionId === sid)).toHaveLength(mainRequests)
  await act(async () => { f.emit({ type: 'agent-timeline', agentSessionId: sid, revision: 9, evidence, sourceHostId: hostId,
    mutation: { type: 'update', agentSessionId: sid, itemId: 'parked-input', updatedAt: evidence.observedAt },
    stream: { epoch: 'original-mobile-stream', sequence: 9, revision: 9, origin: 'beginning', gaps: [] },
    position: { id: 'parked-input', firstSequence: 8, sequence: 9, revision: 'parked-revision' } }) })
  expect(read.mock.calls.filter(([input]) => input.agentSessionId === sid)).toHaveLength(mainRequests)
  const prepared = () => read.mock.results.flatMap((result, n) => read.mock.calls[n]![0].background ? [result.value] : [])
  const firstHead = await Promise.all(prepared())
  expect(firstHead).toHaveLength(1)
  expect(release.mock.calls.map(([input]) => input.view)).toEqual([firstHead[0]!.window.view])
  const beforeMainReturn = read.mock.calls.length
  await view.render(<MobileConversationSurface {...options} />)
  await wait(() => expect(view.element.textContent).toContain('Main 原历史窗口'))
  await wait(() => expect(read.mock.calls.length).toBeGreaterThan(beforeMainReturn))
  const resumed = read.mock.calls.slice(beforeMainReturn).map(([input]) => input)
  expect(resumed).toHaveLength(2)
  expect(resumed[0]).toMatchObject({ agentSessionId: sid, view: expect.any(String) })
  expect(resumed[1]).toMatchObject({ agentSessionId: sid, background: true, retainLatest: true, nativeSource: history().source })
  expect(editor(view.element).textContent).toBe('Main 原草稿')
  expect(feed.scrollTop).toBe(350)
  expect(button(view.element, '滚动到最新')).toBeDefined()
  await view.render(<MobileConversationSurface {...options} agentSessionId={member} moteDirectAgent />)
  await wait(() => expect(view.element.textContent).toContain('Thread 原最新窗口'))
  expect(editor(view.element).textContent).toBe('Thread 原草稿')
  expect(feed.scrollTop).toBe(780)
  expect(button(view.element, '滚动到最新')).toBeDefined()
  expect(f.submit).not.toHaveBeenCalled(); expect(f.respond).not.toHaveBeenCalled()
  const heads = await Promise.all(prepared())
  expect(heads).toHaveLength(2)
  expect(release.mock.calls.map(([input]) => input.view)).toEqual(heads.map(head => head.window.view))
  release.mockClear()
  await view.render(<MobileConversationSurface {...options} moteTarget={{ ...target, spaceId: 'another-mote' }} />)
  await wait(() => expect(release).toHaveBeenCalledTimes(2))
})


it('retains a cold-remounted Discussion draft when no Main role is qualified, and permits the same healthy Agent only after explicit Thread selection', async () => {
  const f = fixture(), options = props(f), owner = getDeviceWorkface(), rpc = vi.fn()
  f.client.forwardRpc = rpc
  const unknown = page(); unknown.main = { ...unknown.main, status: 'unconfirmed', current: null, roleRevision: null, issue: '原主角色未确认' }
  const source = { ...dialogue(unknown), refresh: vi.fn() }
  const first = await mount(<MobileConversationSurface {...options} moteDialogue={source} />)
  await paste(first.element, '冷重挂仍属于 Discussion 的原稿')
  await wait(() => expect(owner.snapshot().record.conversation.drafts.some(([, draft]) => draft === '冷重挂仍属于 Discussion 的原稿')).toBe(true))
  const original = mounted.pop()!
  await act(async () => original.root.unmount()); original.element.remove()
  const view = await mount(<MobileConversationSurface {...options} moteDialogue={source} />)
  await wait(() => expect(editor(view.element).textContent).toBe('冷重挂仍属于 Discussion 的原稿'))
  await click(button(view.element, 'Send'))
  expect(f.submit).not.toHaveBeenCalled(); expect(rpc).not.toHaveBeenCalled()
  expect(editor(view.element).textContent).toBe('冷重挂仍属于 Discussion 的原稿')
  expect(button(view.element, 'Send').disabled).toBe(false)
  await click(button(view.element, '重新核对')); expect(source.refresh).toHaveBeenCalledOnce()
  expect(f.submit).not.toHaveBeenCalled(); expect(rpc).not.toHaveBeenCalled()
  await view.render(<MobileConversationSurface {...options} moteDialogue={source} moteDirectAgent />)
  await click(button(view.element, 'Send'))
  await wait(() => expect(f.submit).toHaveBeenCalledOnce())
  expect(f.submit.mock.calls[0]![0]).toMatchObject({ agentSessionId: sid, prompt: '冷重挂仍属于 Discussion 的原稿' })
  expect(rpc).not.toHaveBeenCalled()
})

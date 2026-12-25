// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { fixture, NOW, HOUR, BODY } from './fixtures/focus-history-public'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { recordButtons, recordTotal, scrollRecords } from './helpers/focus-conversation-list'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { observeTimelineReader } from './helpers/focus-timeline-reader'
import * as Conversation from '@agentmux/client-ui/conversation-records'

async function mounted(...args: Parameters<typeof fixture>) {
  // Core's original Host is local. The desktop transport exposes it as private-host.
  const h = await fixture(args[0], args[1], { ...args[2], sourceHostId: 'local' })
  const port = await h.openConversationRead()
  const page = vi.mocked(api.conversation.readAgentConversation)
  const settled = observeTimelineReader()
  const projector = vi.spyOn(Conversation, 'describeConversationWindow')
  const openings = () => page.mock.calls.filter(([request]) => !request.cursor).map(([request]) => request.agentSessionId)
  const rawIds = () => h.markers().flatMap(mark => JSON.parse(mark.dataset.messageRawIds!) as string[])
  const counts = () => [h.calls.catalogue.mock.calls.length, page.mock.calls.length, projector.mock.calls.length]
  const noRuntime = () => {
    h.noRuntime()
    expect(h.calls.page).not.toHaveBeenCalled()
    expect(h.calls.timeline).not.toHaveBeenCalled()
  }
  return { ...h, settled, openings, inputs: recordButtons, counts, rawIds, page, projector, port, noRuntime }
}

const refresh = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Refresh source')!


it('keeps both genuine retired sources after explicit A/B reads and reuses A without another physical read', async () => {
  const h = await mounted(undefined, 2); await h.render(); await h.selectSource()
  await h.wait(() => expect(h.rawIds()).toContain('one'))
  await h.selectSource('archived-1')
  await h.wait(() => expect(h.rawIds()).toEqual(['one', 'captured', 'other-1']))
  expect([...h.element.querySelectorAll<HTMLElement>('[data-focus-timeline-id]')].map(n => n.dataset.focusTimelineId)).toEqual(['archived-0', 'archived-1'])
  expect(h.element.querySelector('.recent-focus')!.getAttribute('data-read-source-count')).toBe('2')
  const before = h.counts(); await h.selectSource()
  await h.wait(() => expect(h.inputs()).toHaveLength(4))
  expect(h.counts()).toEqual(before)
  await act(async () => h.inputs().find(n => n.dataset.recordRawId === 'two')!.click())
  expect(document.querySelector('[data-input-preview-id]')?.textContent).toContain(BODY)
  expect(document.querySelector('.recent-focus__message-preview')?.textContent).toContain('Record time unknown')
  h.noRuntime()
})

it('updates only B projection on genuine B refresh and preserves original A bodies, ids and source', async () => {
  const h = await mounted(undefined, 2); await h.render(); await h.selectSource(); await h.wait(() => expect(h.inputs()).toHaveLength(4))
  await h.selectSource('archived-1'); await h.wait(() => expect(h.inputs()).toHaveLength(1))
  await h.settled('archived-1')
  const before = h.projector.mock.calls.length
  const first = h.page.mock.calls.length
  expect(h.openings()).toEqual(['archived-0', 'archived-1'])
  await h.button('Refresh source')
  await h.wait(() => { expect(h.openings()).toEqual(['archived-0', 'archived-1', 'archived-1']); expect(refresh().disabled).toBe(false) })
  await h.settled('archived-1')
  // Either source can finish first. When the first frame is empty, only
  // its exact opening cursor can supply B's body without reopening B.
  const page: Awaited<ReturnType<typeof h.page>> = await h.page.mock.results[first]!.value
  const continuation = page.window.itemCount === 0 && page.coverage.flatMap(source => source.gaps)
    .find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')?.continuation
  expect(h.page.mock.calls.slice(first).map(([request]) => [request.hostId, request.agentSessionId, request.cursor])).toEqual([
    ['private-host', 'archived-1', undefined],
    ...(continuation ? [['private-host', 'archived-1', continuation]] : [])
  ])
  if (continuation) {
    const next = await h.page.mock.results[first + 1]!.value
    expect(next.window.id).toBe(page.window.id)
    expect(next.window.itemCount).toBeGreaterThan(0)
  }
  const consumed = h.projector.mock.calls.slice(before)
  expect(consumed.length).toBeGreaterThan(0)
  expect(consumed.map(([facts]) => facts.records[0]?.agentSessionId)).toEqual(consumed.map(() => 'archived-1'))
  expect(h.rawIds()).toEqual(['one', 'captured', 'other-1'])
  expect(h.inputs()[0]!.dataset.recordSource).toBe('native')
  const counts = h.counts()
  for (let i = 0; i < 200; i++) await act(async () => {
    h.element.querySelector<HTMLButtonElement>('[aria-label="Next focus window"]')!.click()
    useAppStore.setState(state => ({ timelines: { ...state.timelines, unrelated: { agentSessionId: 'unrelated', revision: i, items: [] } } }))
  })
  expect(h.counts()).toEqual(counts); h.noRuntime()
})

it('keeps complete accepted frames, exact pinned originals and the selection while reading another source', async () => {
  const h = await mounted(undefined, 2, { recordsBySource: i => Array.from({ length: 100 }, (_, n) => ({ id: `native-${i}-${n}`, body: `Source ${i} input ${n}`, at: NOW - HOUR })) })
  await h.render(); await h.selectSource(); await h.wait(() => expect(recordTotal()).toBe(101))
  await h.settled('archived-0')
  const record = await scrollRecords(80)
  expect(record.dataset.recordSource).toBe('native')
  const rawId = record.dataset.recordRawId!
  expect(rawId).toMatch(/^native-0-\d+$/)
  const original = 'Source 0 input ' + rawId.slice('native-0-'.length)
  // The provider has not confirmed the input for use as a public excerpt.
  expect(record.textContent).not.toContain(original)
  await act(async () => record.click()); const id = record.dataset.conversationRecordId!
  const body = document.querySelector('[data-input-preview-id]')!
  const text = document.createTreeWalker(body, NodeFilter.SHOW_TEXT).nextNode()!
  const range = document.createRange(); range.selectNodeContents(text); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
  const selected = selection.toString(); expect(selected.length).toBeGreaterThan(0)
  expect(body.textContent).toContain(original)
  const before = h.page.mock.calls.length
  await h.selectSource('archived-1'); await h.wait(() => { expect(recordTotal()).toBe(100); expect(refresh().disabled).toBe(false) })
  await h.settled('archived-1')
  const timeline = h.element.querySelector<HTMLElement>('.recent-focus')!
  expect(Number(timeline.dataset.nativeRecordCount)).toBe(200)
  expect(timeline.dataset.readSourceCount).toBe('2')
  // A source can be delivered in several pages. Reading B cannot reopen A.
  expect(h.openings()).toEqual(['archived-0', 'archived-1'])
  for (const [request] of h.page.mock.calls.slice(before)) {
    expect(request).toMatchObject({ hostId: 'private-host', agentSessionId: 'archived-1' })
  }
  expect(document.querySelector('[data-input-preview-id]')).toBe(body)
  expect(selection.toString()).toBe(selected)
  expect(body.getAttribute('data-record-preview-id')).toBe(id)
  // The fixed A body remains; the source chooser only changes B's read/list.
  expect(document.querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!.value).toBe(focusContextIdentityKey('private-host', 'archived-1'))
  expect(body.textContent).toContain(original)
  expect(document.querySelector('.recent-focus__message-caption')?.textContent).not.toContain('archived-1')
  expect(h.markers().flatMap(n => JSON.parse(n.dataset.messageIds!))).toContain(id)
  expect(h.inputs().length).toBeGreaterThan(0)
  for (const input of h.inputs()) {
    expect(input.dataset.recordRawId).toMatch(/^native-1-\d+$/)
    expect(input.textContent).not.toContain('Source 1 input')
  }
  h.noRuntime()
})

it('keeps captured and native contributions in complete public frames without guessing equal-body correspondence', async () => {
  const h = await mounted(undefined, 3, { capturedPerSource: 80 }); await h.render()
  for (let i = 0; i < 3; i++) {
    await h.selectSource('archived-' + i)
    await h.settled('archived-' + i)
    expect(recordTotal()).toBe(i === 0 ? 84 : 81)
    expect(h.openings()).toHaveLength(i + 1)
  }
  const section = h.element.querySelector<HTMLElement>('.recent-focus')!
  expect(Number(section.dataset.capturedRecordCount)).toBe(241)
  expect(Number(section.dataset.nativeRecordCount)).toBe(5)
  expect(section.dataset.readSourceCount).toBe('3')
  const captured = h.rawIds().filter(id => id.startsWith('input-') || id === 'captured')
  expect(new Set(captured).size).toBe(241)
  h.noRuntime()
})

it('enforces aggregate UTF8 bytes using real multibyte public-reader records across sources', async () => {
  const body = '真实记录'.repeat(80_000)
  const h = await mounted(undefined, 14, { recordsBySource: i => [{ id: `bytes-${i}`, body, at: NOW - HOUR }] })
  await h.render()
  for (let i = 0; i < 14; i++) { await h.selectSource(`archived-${i}`); await h.wait(() => { expect(h.openings()).toHaveLength(i + 1); expect(h.inputs().map(n => n.dataset.recordRawId)).toContain(`bytes-${i}`); expect(refresh().disabled).toBe(false) }) }
  const section = h.element.querySelector<HTMLElement>('.recent-focus')!
  expect(new Set(h.openings()).size).toBe(14)
  expect(Number(section.dataset.readBytes)).toBeGreaterThan(0)
  expect(Number(section.dataset.readBytes)).toBeLessThanOrEqual(12 * 1024 * 1024)
  expect(Number(section.dataset.nativeRecordCount)).toBeLessThan(14)
  expect(section.dataset.readingTrimmed).toBe('true')
  const record = h.inputs()[0]!
  expect(record.dataset.recordRawId).toBe('bytes-13')
  expect(record.textContent).not.toContain('真实记录')
  await act(async () => record.click())
  const original = document.querySelector<HTMLElement>('[data-input-preview-id]')!
  expect(original.dataset.recordPreviewId).toBe(record.dataset.conversationRecordId)
  expect(original.textContent).toContain('真实记录')
  h.noRuntime()
})

it('retains valid accepted A but discards an actually read late B page after returning to A', async () => {
  const h = await mounted(undefined, 2); await h.render(); await h.selectSource(); await h.wait(() => expect(h.inputs()).toHaveLength(4))
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve }); let read = false
  h.page.mockImplementation(async request => { const page = await h.port.readAgentConversation(request); if (request.agentSessionId === 'archived-1') { read = true; await gate }; return page })
  await h.selectSource('archived-1'); await h.wait(() => expect(read).toBe(true))
  await h.selectSource(); await h.wait(() => expect(h.inputs()).toHaveLength(4))
  await act(async () => { release(); await gate })
  expect(h.rawIds()).toEqual(['one', 'captured'])
  expect(h.openings()).toEqual(['archived-0', 'archived-1'])
  await h.selectSource('archived-1'); await h.wait(() => expect(h.inputs().map(n => n.dataset.recordRawId)).toEqual(['other-1']))
  expect(h.openings()).toEqual(['archived-0', 'archived-1', 'archived-1'])
  expect(h.rawIds()).toEqual(['one', 'captured', 'other-1'])
  h.noRuntime()
})

it('pauses hidden scopes while retaining accepted A and ignores a real late B page without disposing the healthy public client', async () => {
  const h = await mounted(undefined, 2); await h.render(); await h.selectSource(); await h.wait(() => expect(h.inputs()).toHaveLength(4))
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve }); let read = false
  h.page.mockImplementation(async request => { const page = await h.port.readAgentConversation(request); read = true; await gate; return page })
  await h.selectSource('archived-1'); await h.wait(() => expect(read).toBe(true))
  expect(h.rawIds()).toEqual(['one', 'captured'])
  const accepted = h.markers(), reads = h.page.mock.calls.length
  const ids = accepted.map(node => node.dataset.messageId)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  await act(async () => { release(); await gate })
  // Hidden rows retain native buttons and identity, deferring the rich view.
  const hidden = h.markers()
  expect(hidden.map(node => node.dataset.messageId)).toEqual(ids)
  hidden.forEach((node, i) => expect(node).toBe(accepted[i]))
  expect(h.element.querySelector('.recent-focus')!.getAttribute('data-read-source-count')).toBe('1')
  expect(h.page.mock.calls).toHaveLength(reads)
  expect((await h.client.sessionHistorySources()).map(source => source.agentSessionId)).toEqual(['archived-0', 'archived-1'])
  h.noRuntime()
})

it('counts an accepted empty read and keeps it when its original Host becomes unavailable', async () => {
  const h = await fixture([], 2, { recordsBySource: () => [], sourceHostId: 'local' })
  const closes: Array<() => unknown | Promise<unknown>> = []
  let online = true
  const settled = observeTimelineReader()
  try {
    await desktopConversationReadBridge({ root: h.directory, client: h.client }, closes,
      () => online ? [{ hostId: 'private-host', client: h.client }] : [])
    const read = vi.mocked(api.conversation.readAgentConversation)
    const sourceCount = () => h.element.querySelector('.recent-focus')!.getAttribute('data-read-source-count')
    await h.render()
    await h.selectSource('archived-1')
    await settled('archived-1')
    expect(sourceCount()).toBe('1')
    expect(recordTotal()).toBe(0)
    // Losing the transport must not conflate an unavailable read with accepted empty history.
    online = false
    const failed = async (id: string) => {
      await h.wait(() => {
        expect(read.mock.calls.at(-1)?.[0]).toMatchObject({ hostId: 'private-host', agentSessionId: id })
        expect(read.mock.settledResults.at(-1)?.type).toBe('rejected')
        expect(document.querySelector('.recent-focus__input-error')?.textContent).toMatch(/host|unavailable|not connected/i)
      })
      expect(sourceCount()).toBe('1')
    }
    await h.selectSource('archived-0')
    await failed('archived-0')
    await h.selectSource('archived-1')
    await h.wait(() => expect(refresh().disabled).toBe(false))
    await h.button('Refresh source')
    await failed('archived-1')
    expect(await h.client.sessionHistorySources()).toHaveLength(2)
    h.noRuntime()
  } finally {
    online = true // Let unmount release accepted windows through the original Host.
    await act(async () => h.root.render(null))
    for (const close of closes.reverse()) await close()
  }
})

it('lists ninety-one sources and bounds parked readers at sixteen while protecting the original pinned preview', async () => {
  const h = await mounted([], 91, { recordsBySource: () => [] }); await h.render(); await h.click('View conversation records')
  await h.wait(() => expect(document.querySelectorAll('[aria-label="Conversation records Context"] option:not([disabled])')).toHaveLength(30))
  for (const available of [60, 64, 91]) {
    await h.button('Show more record sources')
    await h.wait(() => expect(document.querySelectorAll('[aria-label="Conversation records Context"] option:not([disabled])')).toHaveLength(available))
  }
  expect(document.querySelectorAll('[aria-label="Conversation records Context"] option:not([disabled])')).toHaveLength(91)
  await h.selectSource('archived-0'); await h.wait(() => expect(h.inputs()).toHaveLength(1))
  await act(async () => h.inputs()[0]!.click())
  const body = document.querySelector('[data-input-preview-id]')!
  const text = document.createTreeWalker(body, NodeFilter.SHOW_TEXT).nextNode()!; const range = document.createRange(); range.selectNodeContents(text)
  const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); const selected = selection.toString()
  expect(selected.length).toBeGreaterThan(0)
  // Cross the 16-reader limit and include the final source on the next catalogue page.
  const activated = [...Array.from({ length: 16 }, (_, i) => i), 90]
  for (const [index, i] of activated.entries()) {
    await h.selectSource(`archived-${i}`)
    await h.settled('archived-' + i)
    expect(h.openings()).toHaveLength(index + 1)
  }
  const section = h.element.querySelector<HTMLElement>('.recent-focus')!
  expect(section.dataset.readSourceCount).toBe('16'); expect(section.dataset.mountedReaderCount).toBe('16'); expect(section.dataset.readingTrimmed).toBe('true')
  expect(document.body.textContent).toContain('released')
  const count = h.openings().length
  await h.selectSource('archived-90'); expect(h.openings()).toHaveLength(count)
  await h.selectSource('archived-0'); expect(h.openings()).toHaveLength(count)
  expect(document.querySelector('[data-input-preview-id]')).toBe(body); expect(selection.toString()).toBe(selected)
  await h.selectSource('archived-1'); await h.wait(() => expect(h.openings()).toHaveLength(count + 1))
  await h.wait(() => expect(h.inputs()).toEqual([]))
  expect(document.querySelector('[data-input-preview-id]')).toBe(body)
  expect(h.openings().at(-1)).toBe('archived-1')
  expect(h.page.mock.calls.filter(([request]) => !request.cursor).at(-1)?.[0]).toMatchObject({ hostId: 'private-host', agentSessionId: 'archived-1' })
  h.noRuntime()
})

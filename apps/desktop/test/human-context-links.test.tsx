// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { locateHumanLink, openHumanLink, releaseHumanLink } from '../src/renderer/src/lib/human-context-links'
import { api } from '../src/renderer/src/lib/api'
import { HumanInbox } from '../src/renderer/src/components/human-context/HumanInbox'
import { HumanMessage } from '../src/renderer/src/components/human-context/HumanMessage'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { adapterId: 'sample', accountId: 'original', channelId: 'chat' }
const event = { id: 'm', sequence: 7, senderId: 'sender', kind: 'text', text: 'Saved message', at: 11000, truncated: false } as const
const address = { source, message: { sequence: event.sequence, id: event.id } }
const conversation = { source, revision: 'current', enabled: true, retention: 'full', coverage: 'unknown',
  issue: null, collectedAt: null, more: false, range: null, latest: event } as const
const chatLink = '[aria-label="Copy conversation link"]'
const messageLink = '[aria-label="Copy message link"]'
const body = '[aria-label="Copy message"]'
const row = (accountId = source.accountId) => dom.render(<HumanMessage source={{ ...source, accountId }} event={event}
  revision="current" self={undefined} continuation />)
const response = { url: 'amux://test/opaque-saved-target' }

it('copies only Host-issued personal links for the selected room and exact saved message, independently of text', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const call = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce({ sources: [conversation], next: null })
    .mockResolvedValueOnce({ source, events: [event], next: null })
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  expect(call.mock.calls.map(([name]) => name)).toEqual(['context.sources', 'context.history'])
  expect(dom.container.querySelectorAll(chatLink)).toHaveLength(1)
  expect(dom.container.querySelectorAll(messageLink)).toHaveLength(1)
  await dom.click(body)
  expect(copy.mock.calls).toEqual([[event.text]])
  const room = { url: 'amux://test/opaque-saved-room' }
  call.mockResolvedValueOnce(room).mockResolvedValueOnce(response)
  await dom.click(chatLink)
  const button = dom.container.querySelector<HTMLButtonElement>(messageLink)!
  expect(button.title).toContain('original personal archive')
  button.focus()
  expect(document.activeElement).toBe(button)
  await dom.click(messageLink)
  expect(document.activeElement).toBe(button)
  expect(call.mock.calls.slice(2)).toEqual([['context.link', { source }], ['context.link', address]])
  expect(copy.mock.calls).toEqual([[event.text], [room.url], [response.url]])
  expect(button.getAttribute('data-copy-state')).toBe('copied')
})

it('rejects concurrent requests and drops an old response across accounts with identical message IDs and sequences', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  let complete!: (value: typeof response) => void
  const call = vi.spyOn(api.userContext, 'call').mockReturnValueOnce(new Promise<typeof response>(done => { complete = done }))
  await row()
  await dom.click(messageLink)
  await dom.click(messageLink)
  expect(call).toHaveBeenCalledExactlyOnceWith('context.link', address)
  expect(dom.container.querySelector(messageLink)?.getAttribute('aria-busy')).toBe('true')
  await row('other')
  await act(async () => complete(response))
  expect(copy).not.toHaveBeenCalled()
  call.mockResolvedValueOnce(response)
  await dom.click(messageLink)
  expect(call).toHaveBeenLastCalledWith('context.link', { ...address, source: { ...source, accountId: 'other' } })
  expect(copy).toHaveBeenCalledExactlyOnceWith(response.url)
})

it('links a saved record with no text without requesting the body or changing retention', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValue(response)
  await dom.render(<HumanMessage source={source} event={{ ...event, text: '', retained: 'metadata' }}
    revision="current" self={undefined} continuation={false} />)
  expect(dom.container.querySelector(body)).toBeNull()
  expect(call).not.toHaveBeenCalled()
  await dom.click(messageLink)
  expect(call).toHaveBeenCalledExactlyOnceWith('context.link', address)
  expect(copy).toHaveBeenCalledExactlyOnceWith(response.url)
})

it('keeps the more recent text copy when preparing a link is slow', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  let complete!: (value: typeof response) => void
  vi.spyOn(api.userContext, 'call').mockReturnValueOnce(new Promise<typeof response>(done => { complete = done }))
  await row()
  await dom.click(messageLink)
  await dom.click(body)
  await act(async () => complete(response))
  expect(copy.mock.calls).toEqual([[event.text]])
  expect(dom.container.querySelector(messageLink)?.getAttribute('data-copy-state')).toBe('idle')
})

it('keeps the same action available after a lookup error and a clipboard error', async () => {
  const call = vi.spyOn(api.userContext, 'call').mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(response)
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockRejectedValueOnce(new Error('Clipboard busy')).mockResolvedValue(undefined)
  await row()
  const button = dom.container.querySelector<HTMLButtonElement>(messageLink)!
  await dom.click(messageLink)
  expect(copy).not.toHaveBeenCalled()
  expect(button.getAttribute('data-copy-state')).toBe('failed')
  expect(button.title).toContain('Unavailable')
  await dom.click(messageLink)
  expect(button.getAttribute('data-copy-state')).toBe('failed')
  expect(button.title).toContain('Clipboard busy')
  await dom.click(messageLink)
  expect(button.getAttribute('data-copy-state')).toBe('copied')
  expect(call.mock.calls).toEqual(Array(3).fill(['context.link', address]))
  expect(copy.mock.calls).toEqual([[response.url], [response.url]])
})

const chat = { kind: 'human-chat' as const, chatId: 'Kzd5Qt1abCSX' }
const target = { ...chat, messageId: 'RZKvsfW7q8xy' }

it('opens a cold linked details-only message without collecting and returns to the original chat', async () => {
  const current = { ...event, text: '', retained: 'metadata' as const }
  const record = { ...conversation, retention: 'metadata' as const, latest: current }
  const call = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce(address)
    .mockResolvedValueOnce({ sources: [record], next: null })
    .mockResolvedValueOnce({ source, events: [current], next: null })
    .mockResolvedValueOnce({ sources: [record], next: null })
    .mockResolvedValue({ source, events: [current], next: null })
  const link = await locateHumanLink(target)
  expect(call.mock.calls[0]).toEqual(['context.resolve-link', { url: 'amux://context/human/chat/Kzd5Qt1abCSX/message/RZKvsfW7q8xy' }])
  expect(call.mock.calls[2]?.[1]).toMatchObject({ source, anchor: event.sequence })
  openHumanLink(link)
  try {
    await dom.render(<HumanInbox />)
    expect(dom.container.querySelector('[data-selected=true][data-message-id=m]')).toBeTruthy()
    expect(dom.container.querySelector('.hi-room')?.textContent).not.toContain(event.text)
    await dom.click('.hi-context-reader .hi-search-summary button')
    expect(dom.container.querySelector('.hi-context-reader')).toBeNull()
    expect(dom.container.querySelector('.hi-room')).toBeTruthy()
    expect(call.mock.calls.every(([name]) => ['context.sources', 'context.history', 'context.resolve-link'].includes(name))).toBe(true)
  } finally { releaseHumanLink(link) }
})

it('preserves the original reader when an address or its original record is unavailable', async () => {
  const call = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce({ source })
    .mockResolvedValueOnce(address)
    .mockResolvedValueOnce({ sources: [{ ...conversation, source: { ...source, accountId: 'elsewhere' } }], next: null })
  await expect(locateHumanLink(target)).rejects.toThrow('original saved message')
  await expect(locateHumanLink(target)).rejects.toThrow('original saved chat')
  for (const changed of [{ ...event, id: 'another' }, { ...event, sequence: 72 }, { ...event, deleted: true as const }]) {
    call.mockResolvedValueOnce(address).mockResolvedValueOnce({ sources: [conversation], next: null })
      .mockResolvedValueOnce({ source, events: [changed], next: null })
    await expect(locateHumanLink(target)).rejects.toThrow(changed.sequence === event.sequence ? 'no longer available' : 'Could not verify this saved version')
  }
  await dom.render(<HumanMessage source={source} event={{ ...event, text: '', deleted: true }}
    revision="current" self={undefined} continuation={false} />)
  expect(dom.container.querySelector(messageLink)).toBeNull()
})

it('does not revive a cancelled chat navigation on a later mount', async () => {
  const call = vi.spyOn(api.userContext, 'call').mockResolvedValueOnce({ source })
    .mockResolvedValue({ sources: [conversation], next: null })
  const reading = await locateHumanLink(chat)
  openHumanLink(reading)
  releaseHumanLink(reading)
  await dom.render(<HumanInbox />)
  expect(dom.container.querySelector('.hi-room')).toBeNull()
  expect(call.mock.calls.some(([name]) => name === 'context.history')).toBe(false)
})

const next = { ...event, id: 'new', sequence: event.sequence + 1, at: event.at + 1, text: 'New saved message' }
const updated = { ...conversation, latest: next, revision: 'new' }

it.each(['missed notice', 'unchanged data', 'hidden reader'])('rechecks a direct link once for the same chat with %s', async state => {
  const changed = state !== 'unchanged data'
  const latest = changed ? updated : conversation
  const call = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce({ sources: [conversation], next: null })
    .mockResolvedValueOnce({ source, events: [event], next: null })
    .mockResolvedValueOnce({ source })
    .mockResolvedValueOnce({ sources: [latest], next: null })
    .mockImplementation(async method => {
      if (method === 'context.history') return { source, events: changed ? [next, event] : [event], next: null }
      if (method === 'context.sources') return { sources: [latest], next: null }
      throw Error('Unexpected linked read')
    })
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  const reader = dom.container.querySelector('.hi-log')!
  expect(reader.textContent).toContain(event.text)
  if (state === 'hidden reader') await dom.render(<HumanInbox active={false} />)
  const reading = await locateHumanLink(chat)
  try {
    await act(async () => openHumanLink(reading))
    if (state === 'hidden reader') {
      expect(reader.textContent).not.toContain(next.text)
      await dom.render(<HumanInbox />)
    }
    expect(dom.container.querySelector('.hi-log')).toBe(reader)
    expect(reader.textContent).toContain(latest.latest.text)
    expect(dom.container.querySelector('.hi-row')?.textContent).toContain(latest.latest.text)
    expect(call.mock.calls.filter(([method]) => method === 'context.history')).toEqual([
      ['context.history', expect.objectContaining({ source, recent: true, limit: 20 })],
      ['context.history', expect.objectContaining({ source, recent: true, limit: 20 })]
    ])
    expect(call.mock.calls.every(([method]) => ['context.resolve-link', 'context.sources', 'context.history'].includes(method))).toBe(true)
  } finally { releaseHumanLink(reading) }
})

it('opens another account with the same room ID, then an exact message, without reloading the previous chat', async () => {
  const other = { ...source, accountId: 'other' }
  const otherRoom = { ...updated, source: other, latest: { ...next, at: event.at - 10 } }
  const call = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce({ sources: [conversation, otherRoom], next: null })
    .mockResolvedValueOnce({ source, events: [event], next: null })
    .mockResolvedValueOnce({ source: other })
    .mockResolvedValueOnce({ sources: [otherRoom], next: null })
    .mockResolvedValueOnce({ source: other, events: [next], next: null })
    .mockResolvedValueOnce({ source: other, message: { id: next.id, sequence: next.sequence } })
    .mockResolvedValueOnce({ sources: [otherRoom], next: null })
    .mockResolvedValueOnce({ source: other, events: [next], next: null })
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  expect(dom.container.querySelector('.hi-log')?.textContent).toContain(event.text)
  for (const address of [chat, target]) {
    const reading = await locateHumanLink(address)
    try {
      await act(async () => openHumanLink(reading))
      expect(dom.container.querySelector('.hi-log')?.textContent).toContain(next.text)
      expect(dom.container.querySelector('.hi-log')?.textContent).not.toContain(event.text)
    } finally { releaseHumanLink(reading) }
  }
  expect(dom.container.querySelector('[data-selected=true][data-message-id=new]')).toBeTruthy()
  expect(call.mock.calls.filter(([method]) => method === 'context.history')).toEqual([
    ['context.history', expect.objectContaining({ source })],
    ['context.history', expect.objectContaining({ source: other })],
    ['context.history', expect.objectContaining({ source: other, anchor: next.sequence })]
  ])
  expect(call).toHaveBeenCalledTimes(8)
})

it('uses the exact preview across loaded directory pages and coalesces a pending collection into one history read', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const elsewhere = { ...conversation, source: { ...source, channelId: 'elsewhere' } }
  const call = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce({ sources: [conversation], next: source })
    .mockResolvedValueOnce({ sources: [elsewhere], next: null })
    .mockResolvedValueOnce({ source, events: [event], next: null })
  await dom.render(<HumanInbox />)
  const more = [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Load more conversations')
  await act(async () => more!.click())
  expect(dom.container.querySelectorAll('.hi-row')).toHaveLength(2)
  await dom.click('.hi-row')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    for (const pending of [false, true]) {
      const before = call.mock.calls.length
      call.mockResolvedValueOnce({ source })
        .mockResolvedValueOnce({ sources: [updated], next: null })
        .mockResolvedValueOnce({ source, events: [next, event], next: null })
      if (pending) watch.mock.calls[0]![0]({ kind: 'collection', source })
      const reading = await locateHumanLink(chat)
      await act(async () => openHumanLink(reading))
      expect(dom.container.querySelector('.hi-log')?.textContent).toContain(next.text)
      expect(dom.container.querySelector('.hi-preview')?.textContent).toContain(next.text)
      expect(call.mock.calls.slice(before)).toEqual([
        ['context.resolve-link', expect.anything()],
        ['context.sources', expect.objectContaining({ source, previews: true })],
        ['context.history', expect.objectContaining({ source, recent: true, limit: 20 })]
      ])
      if (pending) {
        call.mockResolvedValueOnce({ sources: [updated], next: source })
          .mockResolvedValueOnce({ sources: [elsewhere], next: null })
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(160) })
      expect(call.mock.calls.slice(before + 3).map(([name]) => name)).toEqual(pending ? ['context.sources', 'context.sources'] : [])
      expect(dom.container.querySelectorAll('.hi-row')).toHaveLength(2)
    }
  } finally { vi.useRealTimers() }
})

it('keeps a later exact preview when the old directory returns, then accepts the next live update', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const old = Promise.withResolvers<{ sources: (typeof conversation)[]; next: null }>()
  const call = vi.spyOn(api.userContext, 'call')
    .mockResolvedValueOnce({ sources: [conversation], next: null })
    .mockResolvedValueOnce({ source })
    .mockResolvedValueOnce({ sources: [conversation], next: null })
    .mockResolvedValueOnce({ source, events: [event], next: null })
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ source })
    .mockResolvedValueOnce({ sources: [updated], next: null })
    .mockResolvedValueOnce({ source, events: [next, event], next: null })
  await dom.render(<HumanInbox />)
  const first = await locateHumanLink(chat)
  await act(async () => openHumanLink(first))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const notify = watch.mock.calls[0]![0]
    notify({ kind: 'source', source: { ...source, channelId: 'elsewhere' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    expect(call).toHaveBeenCalledTimes(5)
    const later = await locateHumanLink(chat)
    await act(async () => openHumanLink(later))
    const preview = () => dom.container.querySelector('.hi-preview')?.textContent
    expect(preview()).toContain(next.text)
    await act(async () => old.resolve({ sources: [conversation], next: null }))
    expect(preview()).toContain(next.text)
    expect(dom.container.querySelector('.hi-log')?.textContent).toContain(next.text)
    const last = { ...next, text: 'Updated after reopening' }
    call.mockImplementation(async method => {
      if (method === 'context.history') return { source, events: [last, event], next: null }
      if (method === 'context.sources') return { sources: [{ ...updated, latest: last }], next: null }
      throw Error('Unexpected linked read')
    })
    notify({ kind: 'collection', source })
    await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    expect(preview()).toContain(last.text)
    expect(dom.container.querySelector('.hi-log')?.textContent).toContain(last.text)
  } finally { vi.useRealTimers() }
})

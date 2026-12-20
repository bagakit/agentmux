// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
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

// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { HumanInbox } from '../src/renderer/src/components/human-context/HumanInbox'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const first = { adapterId: 'feishu', accountId: 'ou_self', channelId: 'oc_chat' }
const second = { ...first, accountId: 'ou_other' }
const base = { displayName: 'Launch', revision: 'r1', enabled: true, retention: 'full',
  coverage: 'unknown', issue: null, collectedAt: null, more: false, range: null } as const
const latest = { id: 'one', sequence: 14, truncated: false, at: 10000, text: 'Ready for Friday', senderId: 'A', kind: 'text' as const }
const receipt = { receiptId: 91, at: 12000, event: 'group', status: 'unknown', subscriptionId: 'original' } as const
const rows = [{ ...base, source: second }, { ...base, source: first, latest }]
const calls: string[] = []
const history = vi.fn<(input: UserContextParamsMap['context.history']) => Promise<UserContextResultMap['context.history']>>()
const collect = vi.fn<(input: UserContextParamsMap['context.collect']) => Promise<UserContextResultMap['context.collect']>>()
const rail = () => dom.container.querySelectorAll<HTMLButtonElement>('.hi-row')
const log = () => dom.container.querySelector('.hi-room')!.textContent!
async function click(text: string) {
  const button = [...dom.container.querySelectorAll('button')].find(row => row.textContent === text)
  expect(button).toBeDefined()
  await act(async () => button!.click())
}

beforeEach(() => {
  calls.length = 0
  history.mockReset().mockImplementation(async ({ source }) => ({ source, next: null, events: [] }))
  collect.mockReset()
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
    calls.push(method)
    if (method === 'context.sources' && 'previews' in input && input.previews)
      return { sources: input.source ? [] : rows, next: null } as UserContextResultMap[M]
    if (method === 'context.history') return await history(input as UserContextParamsMap['context.history']) as UserContextResultMap[M]
    if (method === 'context.collect') return await collect(input as UserContextParamsMap['context.collect']) as UserContextResultMap[M]
    if (method === 'context.item') {
      const { sequence, truncated: _, ...event } = latest
      const full: UserContextResultMap['context.item'] = { source: first, sequence, event: { ...event, text: 'Original body' } }
      return full as UserContextResultMap[M]
    }
    throw Error('Unexpected action ' + method)
  })
})

it('reads only the displayed account, fetches a bounded page on demand and shows the recorded Hook batch', async () => {
  history.mockResolvedValueOnce({ source: first, next: 14, events: [{ ...latest, truncated: true, hooks: [receipt] }] })
    .mockResolvedValueOnce({ source: first, next: null, events: [
      { ...latest, sequence: 13, id: 'two', text: '', deleted: true },
      { ...latest, sequence: 12, id: 'three', text: '', retained: 'metadata' }
    ] })
  await dom.render(<HumanInbox />)
  expect(calls).toEqual(['context.sources'])
  expect(rail()[0]?.textContent).toContain(first.accountId)
  await act(async () => rail()[0]!.click())
  expect(history).toHaveBeenCalledWith({ source: first, recent: true, limit: 20 })
  expect(log()).toContain('Outcome unknown')
  expect(log()).toContain('Batch #91 recorded ' + new Date(receipt.at).toLocaleString())
  await click('Show full message')
  expect(log()).toContain('Original body')
  await click('Load earlier changes')
  expect(history).toHaveBeenLastCalledWith({ source: first, recent: true, limit: 20, after: 14 })
  expect(log()).toContain('Metadata only')
  expect(log()).toContain('Deleted message')
  expect(log().indexOf('Deleted message')).toBeLessThan(log().indexOf('Original body'))
  await click('Hook matches')
  expect(log()).not.toContain('Deleted message')
  expect(log()).toContain('Outcome unknown')
  expect(calls).toEqual(['context.sources', 'context.history', 'context.item', 'context.history'])
})

it('ignores late local history after switching accounts with the same channel and name', async () => {
  let release!: () => void
  history.mockImplementationOnce(async ({ source }) => {
    await new Promise<void>(resolve => { release = resolve })
    return { source, next: null, events: [latest] }
  })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await act(async () => rail()[1]!.click())
  await act(async () => release())
  expect(log()).toContain(second.accountId)
  expect(log()).not.toContain(latest.text)
  expect(history).toHaveBeenCalledTimes(2)
})

it('rechecks local history only after the exact collection reply and never repeats a write after an error', async () => {
  collect.mockRejectedValueOnce(Error('Source changed')).mockResolvedValueOnce({
    ...base, source: second, revision: 'r2', more: true, page: { received: 3, written: 1 }
  })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[1]!.click())
  expect(log()).toContain('No saved messages')
  await click('Collect now')
  expect(log()).toContain('Source changed')
  expect(collect).toHaveBeenCalledTimes(1)
  await click('Collect now')
  expect(collect).toHaveBeenCalledWith({ source: second, expectedRevision: 'r1' })
  expect(log()).toContain('3 received · 1 new or updated')
  expect(log()).toContain('Collect next page')
  expect(history).toHaveBeenCalledTimes(2)
  expect(calls).not.toContain('context.subscribe')
})

it('keeps a slow collection local to its source and reopens the newest page after a second collection', async () => {
  let finish!: (result: UserContextResultMap['context.collect']) => void
  collect.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ ...base, source: second, revision: 'r2', page: { received: 2, written: 1 } })
    .mockResolvedValueOnce({ ...base, source: second, revision: 'r3', page: { received: 4, written: 2 } })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Collect now')
  expect(log()).toContain('Collecting…')
  await act(async () => rail()[1]!.click())
  history.mockResolvedValueOnce({ source: second, events: [latest], next: 14 })
  await click('Collect now')
  await click('Load earlier changes')
  expect(history).toHaveBeenLastCalledWith({ source: second, recent: true, limit: 20, after: 14 })
  await act(async () => finish({ ...base, source: first, revision: 'r4', page: { received: 8, written: 0 } }))
  expect(log()).toContain('2 received')
  expect(log()).not.toContain('8 received')
  await click('Collect now')
  expect(collect).toHaveBeenLastCalledWith({ source: second, expectedRevision: 'r2' })
  expect(history).toHaveBeenLastCalledWith({ source: second, recent: true, limit: 20 })
  expect(log()).toContain('4 received')
})

it('retries only the read and ignores a superseded response for the same conversation', async () => {
  let finish!: (page: UserContextResultMap['context.history']) => void
  history.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockRejectedValueOnce(Error('History unavailable'))
    .mockResolvedValueOnce({ source: first, next: null, events: [latest] })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Retry')
  expect(log()).toContain('History unavailable')
  await click('Retry')
  await act(async () => finish({ source: first, next: null, events: [] }))
  expect(log()).toContain(latest.text)
  expect(collect).not.toHaveBeenCalled()
})

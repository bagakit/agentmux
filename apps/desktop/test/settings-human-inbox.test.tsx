// @vitest-environment happy-dom
import { act } from 'react'
import { humanChannelDefinitions } from '@agentmux/connectors/human-catalog'
import { beforeEach, expect, it, vi } from 'vitest'
import type { UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { HumanContextSurface } from '../src/renderer/src/components/human-context/HumanContextSurface'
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
const directory = vi.fn<(input: UserContextParamsMap['context.sources']) => Promise<UserContextResultMap['context.sources']>>()
const history = vi.fn<(input: UserContextParamsMap['context.history']) => Promise<UserContextResultMap['context.history']>>()
const collect = vi.fn<(input: UserContextParamsMap['context.collect']) => Promise<UserContextResultMap['context.collect']>>()
const configure = vi.fn<(input: UserContextParamsMap['context.source']) => Promise<UserContextResultMap['context.source']>>()
let sources: UserContextResultMap['context.sources']['sources']
const rail = () => dom.container.querySelectorAll<HTMLButtonElement>('.hi-row')
const log = () => dom.container.querySelector('.hi-room')!.textContent!
async function click(text: string) {
  const button = [...dom.container.querySelectorAll('button')].find(row => row.textContent === text)
  expect(button).toBeDefined()
  await act(async () => button!.click())
}

beforeEach(() => {
  calls.length = 0
  sources = rows
  configure.mockReset()
  directory.mockReset().mockImplementation(async ({ source }) => ({ sources: source ? [] : sources, next: null }))
  history.mockReset().mockImplementation(async ({ source }) => ({ source, next: null, events: [] }))
  collect.mockReset()
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
    calls.push(method)
    if (method === 'context.sources' && 'previews' in input && input.previews)
      return await directory(input as UserContextParamsMap['context.sources']) as UserContextResultMap[M]
    if (method === 'context.history') return await history(input as UserContextParamsMap['context.history']) as UserContextResultMap[M]
    if (method === 'context.source') return await configure(input as UserContextParamsMap['context.source']) as UserContextResultMap[M]
    if (method === 'context.collect') return await collect(input as UserContextParamsMap['context.collect']) as UserContextResultMap[M]
    if (method === 'context.item') {
      const { sequence, truncated: _, ...event } = latest
      const full: UserContextResultMap['context.item'] = { source: first, sequence, event: { ...event, text: 'Original body' } }
      return full as UserContextResultMap[M]
    }
    throw Error('Unexpected action ' + method)
  })
})

it.each([
  { more: false, range: { from: 1, to: 100 }, coverage: 'partial', timing: 'Background', action: 'Review dates', detail: 'Pending dates' },
  { more: true, range: null, coverage: 'partial', timing: 'Background', action: 'Collect next page', detail: 'A regular check is unfinished.' },
  { more: false, range: { from: 1, to: 100 }, coverage: 'unknown', timing: 'Background', action: 'Choose dates', detail: 'Collect by date' }
] as const)('shows the saved timing without negotiating live access and offers $action', async ({ action, detail, timing, ...progress }) => {
  sources = [{ ...base, source: first, continuous: true, ...progress }]
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  expect(dom.container.querySelector('.hi-timing')?.textContent).toBe(timing)
  expect(log()).toContain(action)
  await dom.click('.hi-identity')
  expect(dom.container.querySelector('.hi-import')?.textContent).toContain(detail)
  expect(calls).toEqual(['context.sources', 'context.history'])
})

it.each([
  { enabled: true, continuous: true, pending: false, expected: 'Check source' },
  { enabled: true, continuous: true, pending: true, expected: 'Check source' },
  { enabled: true, continuous: false, pending: false, expected: 'On demand' },
  { enabled: false, continuous: false, pending: true, expected: 'Collection off' }
])('keeps $expected separate from the last successful page after a failure', async ({ enabled, continuous, pending, expected }) => {
  sources = [{ ...base, source: first, enabled, continuous, issue: 'Original check failed', collectedAt: 9876,
    range: pending ? { from: 1, to: 100 } : null, coverage: 'partial' }]
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  const description = dom.container.querySelector('.hi-identity')?.getAttribute('aria-describedby')
  expect(dom.container.querySelector('.hi-timing')?.id).toBe(description)
  expect(dom.container.querySelector('.hi-timing')?.textContent).toBe(expected)
  if (enabled) {
    expect(log()).toContain('Original check failed')
    expect(log()).toContain('Retry page')
  }
  expect(calls).toEqual(['context.sources', 'context.history'])
})

it('distinguishes the automatic check from a failed date import and a local reader outage', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const lastSuccessAt = Date.now()
  const nextAt = lastSuccessAt + 60_000
  const checkStatus = { lastSuccessAt, received: 2, written: 1, more: false, nextAt }
  const item = { ...base, source: first, continuous: true, coverage: 'partial' as const, collectedAt: lastSuccessAt - 30_000,
    range: { from: 1, to: 100 }, issue: 'Date window unavailable' }
  sources = [{ ...item, checkStatus }]
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  const timing = () => dom.container.querySelector('.hi-timing')?.textContent
  expect(timing()).toContain('Background · Checked')
  expect(log()).toContain('Date window unavailable')
  await dom.click('.hi-identity')
  expect(log()).toContain('Last successful automatic check ' + new Date(lastSuccessAt).toLocaleString())
  expect(log()).not.toContain('Last successful check')
  expect(log()).toContain('Date backfill · Date window unavailable')
  expect(log()).toContain('Next check scheduled for ' + new Date(nextAt).toLocaleString())
  expect(log()).toContain('2 received · 1 new or updated')
  const [notify, state] = watch.mock.calls[0]!
  const pending = Promise.withResolvers<UserContextResultMap['context.sources']>()
  directory.mockReturnValueOnce(pending.promise)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await act(async () => state('unavailable'))
    expect(log()).toContain('Reconnecting to local history')
    expect(timing()).toContain('Status unknown')
    expect(log()).not.toContain('Next check scheduled')
    await act(async () => { state('ready'); await vi.advanceTimersByTimeAsync(200) })
    expect(timing()).toContain('Status unknown')
    await act(async () => pending.resolve({ sources: [{ ...item, checkStatus: { startedAt: nextAt } }], next: null }))
    expect(timing()).toContain('Background · Checking')
    expect(log()).toContain('Checking since ' + new Date(nextAt).toLocaleString())
    const later = lastSuccessAt + 10_000
    sources = [{ ...item, collectedAt: later, checkStatus: { ...checkStatus, issue: 'Channel rate limited' } }]
    for (let i = 0; i < 100; i++) notify({ kind: 'collection', source: first })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(timing()).toContain('Background · Check failed')
    expect(log()).toContain('Channel rate limited')
    expect(log()).toContain('Last successful check ' + new Date(later).toLocaleString())
    expect(log()).toContain('Last successful automatic check ' + new Date(lastSuccessAt).toLocaleString())
    expect(log()).toContain('Date window unavailable')
    expect(log()).not.toContain('Reconnecting')
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000) })
    expect(directory).toHaveBeenCalledTimes(3)
    expect(collect).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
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
  expect(history).toHaveBeenCalledWith({ source: first, recent: true, order: 'sent', bodies: true, checkpoint:true, limit: 20 })
  expect(log()).toContain('Outcome unknown')
  expect(log()).toContain('Batch #91 recorded ' + new Date(receipt.at).toLocaleString())
  await click('Show full message')
  expect(log()).toContain('Original body')
  await click('Earlier messages')
  expect(history).toHaveBeenLastCalledWith({ source: first, recent: true, order: 'sent', bodies: true, limit: 20, after: 14, beforeAt: latest.at })
  expect(log()).toContain('1 message loaded without saved text')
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
  expect(log()).not.toContain('Saving message text is on.')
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
  await click('Earlier messages')
  expect(history).toHaveBeenLastCalledWith({ source: second, recent: true, order: 'sent', bodies: true, limit: 20, after: 14, beforeAt: latest.at })
  await act(async () => finish({ ...base, source: first, revision: 'r4', page: { received: 8, written: 0 } }))
  expect(log()).toContain('2 received')
  expect(log()).not.toContain('8 received')
  await click('Collect now')
  expect(collect).toHaveBeenLastCalledWith({ source: second, expectedRevision: 'r2' })
  expect(history).toHaveBeenLastCalledWith({ source: second, recent: true, order: 'sent', bodies: true, checkpoint:true, limit: 20 })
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

const limited = { ...base, source: first, retention: 'metadata', continuous: true, collectedAt: 123456,
  latest: { ...latest, retained: 'metadata', text: '' }, savedSpan: { earliestAt: 0, latestAt: 86400000 } } as const

it('restores message text only on explicit review of the exact source, dates and new policy revision', async () => {
  sources = [limited, { ...base, source: { ...second, adapterId: 'slack' } }]
  history.mockResolvedValueOnce({ source: first, next: null, events: [limited.latest] })
    .mockResolvedValueOnce({ source: first, next: null, events: [latest] })
  configure.mockResolvedValueOnce({ ...base, source: first, continuous: true, revision: 'policy' })
  collect.mockResolvedValueOnce({ ...base, source: first, continuous: true, revision: 'after-import', page: { received: 1, written: 1 } })
  await dom.render(<HumanInbox />)
  const filter = dom.container.querySelector<HTMLSelectElement>('select[aria-label="Filter by connector"]')!
  function select(id: string) {
    filter.value = id
    filter.dispatchEvent(new Event('change', { bubbles: true }))
  }
  await act(async () => select('slack'))
  expect(rail()).toHaveLength(1)
  await act(async () => select(''))
  await act(async () => rail()[0]!.click())
  const datesInHeader = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
  expect(dom.container.querySelector('.hi-identity')?.textContent).toContain('Saved span · Saved ' +
    datesInHeader.formatRange(limited.savedSpan.earliestAt, limited.savedSpan.latestAt))
  expect(log()).toContain('1 message loaded without saved text')
  await click('Choose dates to import')
  const saved = dom.container.querySelector('[aria-label="Saved records"]')!
  expect(saved.textContent).toContain('Saved span · 1d · Gaps possible')
  expect([...saved.querySelectorAll('time')].map(time => time.parentElement?.textContent)).toEqual([
    expect.stringMatching(/^Earliest .+/), expect.stringMatching(/^Latest .+/)
  ])
  await click('Last 30 days')
  const range = () => Array.from(dom.container.querySelectorAll<HTMLInputElement>('.hi-import input')).map(field => field.value)
  const dates = range()
  expect(dates.length).toBeGreaterThanOrEqual(2)
  await act(async () => rail()[0]!.click())
  expect(range()).toEqual(dates)
  await act(async () => dom.container.querySelector<HTMLButtonElement>('.hi-back[aria-label="Back to chat"]')!.click())
  expect(log()).toContain('Choose dates to import')
  expect(range()).toHaveLength(0)
  expect(configure).not.toHaveBeenCalled()
  expect(collect).not.toHaveBeenCalled()
  await click('Import text…')
  const now = new Date().setHours(12, 1, 1, 0)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  await click('Last 7 days')
  await click('Enable full messages and import')
  expect(configure.mock.calls).toEqual([[{ source: first, enabled: true, expectedRevision: 'r1', retention: 'full' }]])
  expect(collect.mock.calls).toEqual([[{ source: first, expectedRevision: 'policy', range: { from: now - 604800000, to: now } }]])
  expect(log()).toContain(latest.text)
  expect(log()).toContain('Background')
  expect(calls).not.toContain('context.subscribe')
})

it.each([null, 'Earlier check failed.'])('keeps a paused date import separate from the earlier check (%s)', async issue => {
  sources = [{ ...limited, issue }]
  const now = new Date().setHours(12, 1, 1, 0)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  let finish!: (result: UserContextResultMap['context.source']) => void
  configure.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  collect.mockResolvedValueOnce({ ...base, source: first, revision: 'imported', page: { received: 1, written: 1 } })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Import text…')
  await click('Last 30 days')
  await click('Enable full messages and import')
  expect(configure).toHaveBeenCalledOnce()
  await click('Pause')
  await act(async () => finish({ ...base, source: first, revision: 'policy', issue }))
  expect(collect).not.toHaveBeenCalled()
  expect(log()).toContain('Text saving on')
  expect(dom.container.querySelector('.hi-receipt[role=status]')?.textContent).toContain('Import paused before collection started')
  if (issue) expect(dom.container.querySelector('.hi-collection-error')?.textContent).toContain('Regular check · ' + issue)
  await click('Choose dates')
  await click('Collect date range')
  expect(collect.mock.calls).toEqual([[{
    source: first, expectedRevision: 'policy', range: { from: now - 30 * 86_400_000, to: now }
  }]])
  expect(configure).toHaveBeenCalledOnce()
})

it('shows the current retention after another writer changes it during a date import', async () => {
  sources = [limited]
  configure.mockResolvedValueOnce({ ...base, source: first, revision: 'policy' })
  let reject!: (reason: Error) => void
  collect.mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Import text…')
  await click('Last 30 days')
  await click('Enable full messages and import')
  expect(collect).toHaveBeenCalledOnce()
  const newer = { ...limited, revision: 'peer' }
  directory.mockResolvedValue({ sources: [newer], next: null })
  await act(async () => reject(Error('Source changed')))
  expect(log()).toContain('Text saving off')
  expect(log()).toContain('Import unconfirmed')
  expect(log()).not.toContain('Full messages enabled')
  expect(configure).toHaveBeenCalledOnce()
  expect(collect).toHaveBeenCalledOnce()
})

it('keeps an accepted retention update after the date request fails and never repeats it on retry', async () => {
  sources = [limited]
  configure.mockResolvedValue({ ...base, source: first, revision: 'new' })
  collect.mockRejectedValueOnce(Error('Connection lost')).mockResolvedValueOnce({ ...base, source: first })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Import text…')
  await click('Last 30 days')
  await click('Enable full messages and import')
  expect(log()).toContain('Full messages enabled. Import unconfirmed.')
  expect(log()).not.toContain('Retry page')
  expect(log()).not.toContain('History import incomplete.')
  await click('Choose dates')
  await click('Collect date range')
  expect(collect).toHaveBeenLastCalledWith({ source: first, expectedRevision: 'new', range: collect.mock.calls[0]![0].range })
  expect(configure).toHaveBeenCalledTimes(1)
})

it('respects a pending page and stops before requesting a collection if the retention update conflicts', async () => {
  sources = [{ ...limited, coverage: 'partial', more: true }]
  configure.mockRejectedValueOnce(Error('Source changed'))
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Import text…')
  expect(log()).not.toContain('Last 7 days')
  await click('Enable full messages and continue')
  expect(log()).toContain('Source changed')
  expect(log()).not.toContain('Saving message text is on.')
  expect(collect).not.toHaveBeenCalled()
})

it('labels a unique chat and its return target, restores focus and falls back to the same initials after an image error', async () => {
  const avatarDataUrl = 'data:image/png;base64,YQ=='
  sources = [{ ...base, source: first, displayName: 'New conversation', avatarDataUrl }]
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  const identity = dom.container.querySelector('.hi-scope')!
  expect(identity.textContent).toContain(first.accountId)
  expect(identity.querySelector('span')?.title).toBe(first.accountId)
  expect(identity.textContent).toContain('Lark OpenAPI')
  await act(async () => {
    for (const image of dom.container.querySelectorAll('img.hi-avatar')) image.dispatchEvent(new Event('error'))
  })
  expect(rail()[0]?.querySelector('.hi-avatar')?.textContent).toBe('NC')
  expect(dom.container.querySelector('.hi-room .hi-avatar')?.textContent).toBe('NC')
  expect(dom.container.querySelector('.hi-back')?.textContent).toBe('Conversations')
  await dom.click('.hi-back')
  expect(dom.container.querySelector('.hi-room')).toBeNull()
  expect(document.activeElement).toBe(rail()[0])
})

it('keeps a known name and photo on both surfaces through partial receipts without lending them to a namesake account', async () => {
  const avatarDataUrl = 'data:image/png;base64,YQ=='
  const { displayName, ...policy } = base
  const saved = { ...policy, source:first, revision:'new' }
  sources = [{ ...base, source:first, latest, avatarDataUrl }, { ...policy, source:second }]
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  collect.mockResolvedValueOnce({ ...saved, page:{received:1,written:1} })
  directory.mockResolvedValueOnce({sources:[saved],next:null})
  await click('Collect now')
  expect(rail()[0]?.textContent).toContain(displayName)
  expect(log()).toContain(displayName)
  expect(dom.container.querySelectorAll('img.hi-avatar')).toHaveLength(2)
  await act(async () => rail()[1]!.click())
  expect(log()).not.toContain(displayName)
  expect(dom.container.querySelector('.hi-room img.hi-avatar')).toBeNull()
  expect(log()).toContain(second.channelId)
})

it('keeps long conversation and sender names available without reading beyond the selected source', async () => {
  const displayName = '设计共创 · Product and engineering weekly planning · East'
  const senderName = 'Chen Jiayi · Product and engineering · Shanghai'
  sources = [{ ...base, source: first, displayName, latest: { ...latest, senderName } }]
  history.mockResolvedValueOnce({ source: first, next: null, events: [{ ...latest, senderName }] })
  await dom.render(<HumanInbox />)
  expect(rail()[0]?.title).toContain(displayName)
  expect(rail()[0]?.textContent).toContain(senderName)
  expect(rail()[0]?.textContent).toContain(latest.text)
  await dom.click('.hi-row')
  expect(dom.container.querySelector('.hi-room-title h3')?.getAttribute('title')).toBe(displayName)
  const sender = dom.container.querySelector<HTMLElement>('.hi-message .log-turn__sender bdi')
  expect(sender?.title).toContain(senderName)
  expect(sender?.title).toContain(latest.senderId)
  expect(calls).toEqual(['context.sources', 'context.history'])
})

it('uses the verified sender of each source for previews and keeps withheld text and unnamed IDs private', async () => {
  const mine = { ...latest, senderId: 'verified-writer' }
  sources = [
    { ...base, source: first, latest: mine, selfSenderId: mine.senderId },
    { ...base, source: second, latest: mine, selfSenderId: 'different-writer' },
    { ...limited, source: { ...first, channelId: 'withheld' }, selfSenderId: limited.latest.senderId }
  ]
  await dom.render(<HumanInbox />)
  const previews = [...rail()].map(row => row.querySelector('.hi-preview')?.textContent)
  expect(previews).toEqual(['You · ' + latest.text, latest.text, 'Text not saved'])
  expect(calls).toEqual(['context.sources'])
})

it('keeps the full source available for ambiguous short names and shows only the conversation on the reading surface', async () => {
  const prefix = 'workspace:engineering:'
  const one = { ...first, accountId: prefix + 'a:participant', channelId: 'oc_long_conversation_1234567890' }
  const two = { ...one, accountId: prefix + 'b:participant' }
  sources = [one, two].map(source => ({ ...base, source, displayName: 'Design studio' }))
  await dom.render(<HumanInbox />)
  expect(rail()[0]?.title).toContain(one.accountId)
  expect(rail()[1]?.title).toContain(two.accountId)
  expect(rail()[0]?.getAttribute('aria-label')).not.toEqual(rail()[1]?.getAttribute('aria-label'))
  await act(async () => rail()[1]!.click())
  expect(history).toHaveBeenLastCalledWith({ source: two, recent: true, order: 'sent', bodies: true, checkpoint:true, limit: 20 })
  expect(log()).not.toContain(two.channelId)
  expect(dom.container.querySelector('.hi-scope')?.textContent).toContain(two.accountId)
  expect(rail()[0]?.textContent).toContain(one.accountId)
  expect(rail()[1]?.textContent).toContain(two.accountId)
  await act(async () => dom.container.querySelector<HTMLButtonElement>('.hi-identity')!.click())
  expect(log()).toContain(two.accountId)
  expect(log()).toContain(two.channelId)
  expect(calls).toEqual(['context.sources', 'context.history'])
})

it('renders a failed date page once, retries the same cursor and shows recovered text and the local avatar', async () => {
  const avatarDataUrl = 'data:image/png;base64,YQ=='
  sources = [{ ...limited, avatarDataUrl }]
  history.mockResolvedValueOnce({ source:first, next:null, events:[limited.latest] })
    .mockResolvedValueOnce({ source:first, next:null, events:[limited.latest] })
    .mockResolvedValueOnce({ source:first, next:null, events:[latest] })
  configure.mockResolvedValue({ ...base, source:first, revision:'full' })
  const pending = { ...base, source:first, revision:'pending', coverage:'partial' as const, issue:'Page not confirmed.',
    range:{from:123,to:456} }
  collect.mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ ...base, source:first, revision:'done', page:{received:1,written:1} })
  await dom.render(<HumanInbox />)
  expect(rail()[0]?.querySelector('img.hi-avatar')?.getAttribute('src')).toBe(avatarDataUrl)
  expect(rail()[0]?.textContent).toContain('Text not saved')
  await act(async () => rail()[0]!.click())
  await click('Import text…')
  directory.mockResolvedValueOnce({ sources: [pending], next: null })
  await click('Enable full messages and import')
  expect(dom.container.querySelectorAll('.hi-receipt')).toHaveLength(1)
  expect(dom.container.querySelector('.hi-receipt[role=alert]')?.textContent).toBe('Saving message text is on. History import incomplete. Page not confirmed.')
  expect(log()).not.toMatch(/Source checked|Full messages enabled|Details only/)
  expect(dom.container.querySelector('.hi-collection-error button')?.textContent).toBe('Retry page')
  expect(log()).toContain('1 message loaded without saved text')
  await click('Retry page')
  expect(collect).toHaveBeenLastCalledWith({source:first,expectedRevision:'pending'})
  expect(configure).toHaveBeenCalledTimes(1)
  expect(log()).toContain(latest.text)
  expect(log()).not.toContain('Page not confirmed.')
})

it.each(['chat', 'archive'])('shows the first saved messages before the next page resolves, while avoiding a local reread on every page in %s', async surface => {
  sources = [{ ...base, source: first }]
  const partial = { ...base, source: first, coverage: 'partial' as const, more: true, page: { received: 3, written: 1 } }
  let firstWrite!: (result: UserContextResultMap['context.collect']) => void
  let nextWrite!: (result: UserContextResultMap['context.collect']) => void
  let finish!: (result: UserContextResultMap['context.collect']) => void
  collect.mockResolvedValueOnce({ ...partial, revision: 'r2', page: { received: 3, written: 0 } })
    .mockReturnValueOnce(new Promise(resolve => { firstWrite = resolve }))
    .mockReturnValueOnce(new Promise(resolve => { nextWrite = resolve }))
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  const archive = surface === 'archive'
  const initial = archive ? 2 : 1
  if (archive) await dom.click('.hi-open-archive')
  await click('Collect now')
  const reading = () => dom.container.querySelector(archive ? '.hi-archive-results' : '.hi-log')!
  expect(reading().closest('[hidden]')).toBeNull()
  if (archive) expect(reading().textContent).toContain('No saved messages match these filters.')
  else {
    expect(reading().textContent).toContain('Collecting messages…')
    expect(reading().textContent).not.toContain('No saved messages')
  }
  expect(rail()[0]?.textContent).toContain('Collecting')
  expect(history).toHaveBeenCalledTimes(initial)
  history.mockResolvedValueOnce({ source: first, next: null, events: [latest] })
  await act(async () => firstWrite({ ...partial, revision: 'r3' }))
  expect(history).toHaveBeenCalledTimes(initial + 1)
  expect(reading().querySelector('[role=article]')?.textContent).toContain(latest.text)
  if (archive) expect(dom.container.querySelector('.hi-archive [role=status]')?.textContent).toContain('1 match · 1 checked')
  expect(dom.container.querySelector('.hi-receipt[role=status]')?.textContent).toContain('Collecting')
  await act(async () => nextWrite({ ...partial, revision: 'r4' }))
  expect(history).toHaveBeenCalledTimes(initial + 1)
  await act(async () => finish({ ...base, source: first, revision: 'r5', page: { received: 2, written: 2 } }))
  expect(history).toHaveBeenCalledTimes(initial + 2)
  expect(dom.container.querySelector('.hi-receipt[role=status]')?.textContent).toContain('11 received · 4 new or updated')
  expect(rail()[0]?.textContent).not.toContain('Collecting')
})

it('offers independent dates alongside retry after a regular failure, and distinguishes the date receipt', async () => {
  sources = [{ ...base, source: first, coverage: 'partial', issue: 'Regular check failed.' }]
  collect.mockImplementationOnce(async ({ range }) => ({
    ...base, source: first, revision: 'dated', range: range!, page: { received: 2, written: 1 }
  }))
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  expect(log()).toContain('Retry page')
  expect(log()).not.toContain('Restart this window')
  await dom.click('.hi-collect-actions button')
  expect(dom.container.querySelector('.hi-import')?.textContent).toContain('regular check')
  await click('Collect date range')
  expect(collect.mock.calls).toEqual([[{ source: first, expectedRevision: 'r1', range: expect.any(Object) }]])
  expect(log()).toContain('2 received · 1 new or updated')
  expect(log()).toContain('Regular check not retried')
  expect(configure).not.toHaveBeenCalled()
})

it('chains only the confirmed next revision and pauses at a page boundary', async () => {
  sources = [{...base,source:first}]
  const partial = {...base,source:first,coverage:'partial' as const,more:true,page:{received:5,written:4}}
  let finish!: (result:UserContextResultMap['context.collect'])=>void
  collect.mockResolvedValueOnce({...partial,revision:'r2'})
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({...base,source:first,revision:'done',page:{received:1,written:1}})
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Choose dates')
  await click('Collect date range')
  expect(collect.mock.calls).toEqual([[{source:first,expectedRevision:'r1',range:expect.any(Object)}],[{source:first,expectedRevision:'r2'}]])
  await click('Pause')
  await act(async () => finish({...partial,revision:'r3'}))
  expect(log()).toContain('Paused · 10 received · 8 new or updated')
  expect(collect).toHaveBeenCalledTimes(2)
  await click('Collect next page')
  expect(collect).toHaveBeenLastCalledWith({source:first,expectedRevision:'r3'})
})

it('keeps previews in send order after backfill and crosses equal timestamps with both cursor fields', async () => {
  const old = { ...latest, id: 'old', at: 0, sequence: 1000 }
  sources = [{ ...base, source: second, latest: old }, { ...base, source: first, latest }]
  history.mockResolvedValueOnce({ source: first, events: [latest, old], next: old.sequence })
    .mockResolvedValueOnce({ source: first, events: [{ ...old, sequence: 999, id: 'peer', text: 'Same instant' }], next: null })
  await dom.render(<HumanInbox />)
  expect(api.userContext.call).toHaveBeenCalledWith('context.sources', { previews: true, order: 'sent', rich:'structured', includeCapabilities: true, includeCheckStatus: true })
  expect(rail()[0]?.title).toContain(first.accountId)
  await act(async () => rail()[0]!.click())
  await click('Earlier messages')
  expect(history).toHaveBeenLastCalledWith({ source: first, recent: true, order: 'sent', bodies: true, after: 1000, beforeAt: 0, limit: 20 })
  expect(log()).toContain('Same instant')
})

it('negotiates rich and sent fields on the first directory read and does not switch order mid-read', async () => {
  const unsupported = Object.assign(Error('Unsupported read'), { code: 'INVALID_CONTROL_REQUEST' })
  directory.mockImplementation(async query => {
    if (query.order) throw unsupported
    return { sources, next:null }
  })
  history.mockRejectedValueOnce(unsupported)
    .mockRejectedValueOnce(unsupported)
    .mockResolvedValueOnce({ source: first, next: 14, events: [{ ...latest, truncated: true }] })
    .mockRejectedValueOnce(unsupported)
  await dom.render(<HumanInbox />)
  expect(directory.mock.calls.map(([query]) => query)).toEqual([
    { previews: true, order: 'sent', rich: 'structured', includeCapabilities: true, includeCheckStatus: true },
    { previews: true, order: 'sent', rich: 'structured', includeCapabilities: true },
    { previews: true, order: 'sent', rich: 'structured' },
    { previews: true, order: 'sent', rich: 'detailed' },
    { previews: true, order: 'sent', rich: 'styled' },
    { previews: true, order: 'sent', rich: true },
    { previews: true, order: 'sent' },
    { previews: true }
  ])
  expect(api.userContext.call).toHaveBeenLastCalledWith('context.sources', { previews: true })
  await act(async () => rail()[0]!.click())
  expect(history).toHaveBeenLastCalledWith({ source: first, recent: true, limit: 20 })
  await click('Show full message')
  expect(log()).toContain('Original body')
  await click('Load earlier changes')
  expect(history).toHaveBeenLastCalledWith({ source: first, recent: true, limit: 20, after: 14 })
  expect(history.mock.calls.map(([query])=>[query.checkpoint,query.order])).toEqual([
    [true,'sent'],[undefined,'sent'],[undefined,undefined],[undefined,undefined]])
  expect(log()).toContain('Unsupported read')
  expect(log()).toContain('Original body')
})

it('never retries a denied local read as a preview or a different order', async () => {
  history.mockRejectedValueOnce(Object.assign(Error('Not allowed'), { code: 'PERMISSION_DENIED' }))
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  expect(log()).toContain('Not allowed')
  expect(history).toHaveBeenCalledTimes(1)
})

it('keeps edited dates per account when switching chats without starting collection', async () => {
  await dom.render(<HumanInbox />)
  const dates = () => Array.from(dom.container.querySelectorAll<HTMLInputElement>('.hi-import input')).map(input => input.value)
  await act(async () => rail()[0]!.click())
  await click('Choose dates')
  await click('Last 30 days')
  const firstDraft = dates()
  expect(firstDraft).toHaveLength(2)
  await act(async () => rail()[1]!.click())
  await click('Choose dates')
  expect(dates()).not.toEqual(firstDraft)
  await act(async () => rail()[0]!.click())
  await click('Choose dates')
  expect(dates()).toEqual(firstDraft)
  await act(async () => dom.container.querySelector('.hi-import')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(dates()).toHaveLength(0)
  expect(collect).not.toHaveBeenCalled()
  expect(configure).not.toHaveBeenCalled()
})

it('restarts only a failed continuation and resumes with the next confirmed revision', async () => {
  const item = { ...base, source: first, coverage: 'partial' as const, range: { from: 2000, to: 4200 }, more: true }
  sources = [{ ...item, issue: 'Page expired' }]
  collect.mockResolvedValueOnce({ ...item, revision: 'p2', page: { received: 4, written: 1 } })
    .mockResolvedValueOnce({ ...base, source: first, revision: 'p3', page: { received: 6, written: 6 } })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Restart this window')
  expect(collect.mock.calls).toEqual([[{ source: first, expectedRevision: 'r1', restartWindow: true }], [{ source: first, expectedRevision: 'p2' }]])
  expect(log()).toContain('10 received · 7 new or updated')
  expect(log()).not.toContain('Restart this window')
  expect(configure).not.toHaveBeenCalled()
})

it('stops only the reviewed pending dates and keeps the original policy', async () => {
  const range = { from: 1000, to: 2000 }
  sources = [{ ...limited, range, issue: 'Page interrupted', coverage: 'partial' }]
  configure.mockResolvedValueOnce({ ...limited, revision: 'cancelled' })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  expect(log()).not.toContain('Restart this window')
  await click('Review dates')
  expect(configure).not.toHaveBeenCalled()
  expect(log()).toContain('Pending dates')
  await click('Stop this backfill')
  expect(configure.mock.calls).toEqual([[{ source: first, enabled: true, retention: 'metadata', expectedRevision: 'r1', cancelRange: range }]])
  expect(collect).not.toHaveBeenCalled()
  expect(log()).toContain('Saved messages kept')
})

it('offers the actual saved days for an old archive without silently replacing the default week', async () => {
  const year = new Date().getFullYear() - 2
  const secondSunday = 8 + (7 - new Date(year, 2, 1).getDay()) % 7
  const at = new Date(year, 2, secondSunday, 21, 30).getTime()
  sources = [{ ...limited, savedSpan: { earliestAt: at, latestAt: at } }]
  configure.mockResolvedValueOnce({ ...base, source: first, revision: 'enabled' })
  collect.mockResolvedValueOnce({ ...base, source: first, revision: 'imported', page: { received: 1, written: 1 } })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Import text…')
  await click('Use saved dates')
  expect(collect).not.toHaveBeenCalled()
  expect(configure).not.toHaveBeenCalled()
  await click('Enable full messages and import')
  expect(collect).toHaveBeenCalledWith({ source: first, expectedRevision: 'enabled',
    range: { from: new Date(year, 2, secondSunday).getTime(), to: new Date(year, 2, secondSunday + 1).getTime() } })
})

it('reopens the same reader with new local previews, messages and date review, without touching the channel', async () => {
  const change = (mainSurface: 'human-context' | 'survey') => act(async () => useAppStore.setState({ mainSurface }))
  await change('survey')
  await dom.render(<HumanContextSurface />)
  expect(calls).toEqual([])
  await change('human-context')
  await act(async () => rail()[0]!.click())
  await click('Choose dates')
  await click('Last 30 days')
  const field = () => dom.container.querySelector<HTMLInputElement>('.hi-import input')!
  const dates = field().value
  const mounted = dom.container.querySelector('.hi-log')
  await change('survey')
  expect(calls).toEqual(['context.sources', 'context.history'])

  const received = { ...latest, text: 'New local content' }
  sources = [{ ...base, source: first, revision: 'r2', latest: received }, { ...base, source: second, displayName: 'New chat' }]
  history.mockResolvedValueOnce({ source: first, next: null, events: [received] })
  await change('human-context')
  expect(rail()[0]?.textContent).toContain(received.text)
  expect(rail()[1]?.textContent).toContain('New chat')
  expect(log()).toContain('Keep dates for this version')
  await click('Keep dates for this version')
  expect(field().value).toEqual(dates)
  await click('Back to chat')
  expect(dom.container.querySelector('.hi-log')).toBe(mounted)
  expect(log()).toContain(received.text)
  expect([...calls].sort()).toEqual(['context.history', 'context.history', 'context.sources', 'context.sources'])
})

it('refreshes a selected conversation beyond the first directory page and discards older collection receipts', async () => {
  const incoming = { ...latest, text: 'Edited from the other app' }
  const page = { sources: [{ ...base, source: first }], next: first }
  const old = { ...base, source: second, latest }
  const updated = { ...old, latest: incoming, revision: 'r3' }
  directory.mockResolvedValueOnce(page).mockResolvedValueOnce({ sources: [old], next: null })
  await dom.render(<HumanInbox />)
  await click('Load more conversations')
  await act(async () => rail()[0]!.click())
  collect.mockResolvedValueOnce({ ...old, revision: 'r2', page: { received: 1, written: 1 } })
  await click('Collect now')
  expect(log()).toContain('1 new or updated')
  directory.mockImplementation(async ({ source }) => source ? { sources: [updated], next: null } : page)
  history.mockResolvedValueOnce({ source: second, events: [incoming], next: null })
  await dom.click('[aria-label="Refresh conversations"]')
  expect(directory).toHaveBeenLastCalledWith({ source: second, previews: true, order: 'sent', rich:'structured', includeCapabilities: true, includeCheckStatus: true })
  expect(rail()).toHaveLength(2)
  expect(rail()[0]?.getAttribute('aria-current')).toBe('true')
  expect(rail()[0]?.textContent).toContain(incoming.text)
  expect(log()).toContain(incoming.text)
  expect(log()).not.toContain('1 new or updated')
  expect(history).toHaveBeenCalledTimes(3)
  expect(collect).toHaveBeenCalledTimes(1)
})

it('keeps an active collection attached while refreshing and accepts only its completion', async () => {
  let finish!: (result: UserContextResultMap['context.collect']) => void
  collect.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Collect now')
  await dom.click('[aria-label="Refresh conversations"]')
  expect(log()).toContain('Collecting…')
  await act(async () => finish({ ...base, revision: 'r4', source: first, page: { received: 3, written: 2 } }))
  expect(log()).toContain('3 received · 2 new or updated')
  expect(collect).toHaveBeenCalledTimes(1)
})

it('keeps the fresh directory when refreshing a later page fails and ignores its late retry after changing accounts', async () => {
  await dom.render(<HumanInbox />)
  await act(async () => rail()[1]!.click())
  collect.mockResolvedValueOnce({ ...base, source: second, revision: 'r2', continuous: true, page: { received: 1, written: 1 } })
  await click('Collect now')
  const page = { sources: [{ ...base, source: first, displayName: 'New name' }], next: first }
  directory.mockResolvedValueOnce(page).mockRejectedValueOnce(Error('Unavailable'))
  await dom.click('[aria-label="Refresh conversations"]')
  expect(rail()).toHaveLength(2)
  expect(rail()[0]?.textContent).toContain('New name')
  expect(rail()[1]?.getAttribute('aria-current')).toBe('true')
  expect(log()).toContain('Could not refresh')
  expect(log()).toContain('Background')
  let finish!: (page: UserContextResultMap['context.sources']) => void
  const reads = directory.mock.calls.length
  const messages = history.mock.calls.length
  directory.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await dom.click('.hi-receipt[role="alert"] button')
  expect(directory.mock.calls.slice(reads).map(([query]) => query.source)).toEqual([second])
  expect(history).toHaveBeenCalledTimes(messages)
  await act(async () => rail()[0]!.click())
  await act(async () => finish({ sources: [{ ...base, source: second, displayName: 'Late lookup' }], next: null }))
  expect(log()).toContain('New name')
  expect(log()).not.toContain('Late lookup')
  expect(log()).not.toContain('Could not refresh')
  expect(collect).toHaveBeenCalledTimes(1)
})

it('keeps a collection completed during an older directory refresh, including a failed page', async () => {
  let finishRead!: (page: UserContextResultMap['context.sources']) => void
  let rejectWrite!: (error: Error) => void
  collect.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectWrite = reject }))
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Collect now')
  directory.mockReturnValueOnce(new Promise(resolve => { finishRead = resolve }))
  await dom.click('[aria-label="Refresh conversations"]')
  await act(async () => rejectWrite(new Error('Unconfirmed collection')))
  await act(async () => finishRead({ sources: [...rows], next: null }))
  expect(log()).toContain('Unconfirmed collection')
  expect(collect).toHaveBeenCalledTimes(1)
})

it.each(['success', 'failure'])('keeps a pending selected chat lookup through unrelated directory pages (%s)', async outcome => {
  await dom.render(<HumanInbox />)
  await act(async () => rail()[1]!.click())
  const other = { ...first, channelId: 'other' }
  let finish!: () => void
  directory.mockResolvedValueOnce({ sources: [{ ...base, source: first }], next: first })
    .mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => outcome === 'failure' ? reject(Error('Unavailable')) :
        resolve({ sources: [{ ...base, source: second, displayName: 'Fresh name' }], next: null })
    }))
    .mockResolvedValueOnce({ sources: [{ ...base, source: other }], next: other })
  await dom.click('[aria-label="Refresh conversations"]')
  await click('Load more conversations')
  await act(async () => finish())
  expect(log()).toContain(outcome === 'failure' ? 'Could not refresh' : 'Fresh name')
  expect(directory.mock.calls.filter(([input]) => input.source)).toHaveLength(1)
  expect(collect).not.toHaveBeenCalled()
})

function searchSaved(value: string) {
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search saved conversations"]')!
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('reads and searches a projected caption verbatim without showing native JSON in the directory', async () => {
  sources = [
    {...base,source:first,latest:{...latest,kind:'post',text:'[OK]明天见',projected:true}},
    {...base,source:second,latest:{...latest,kind:'card',text:'{"text":"明天见"}'}}
  ]
  await dom.render(<HumanInbox />)
  expect([...rail()].map(row => row.querySelector('.hi-preview')?.textContent)).toEqual(
    expect.arrayContaining(['[OK]明天见','Card']))
  await searchSaved('明天见')
  expect(rail()).toHaveLength(1)
  expect(rail()[0]?.title).toContain(first.accountId)
  expect(calls).toEqual(['context.sources'])
})

it('finds a saved conversation beyond the first fifty and stops at the first matching page', async () => {
  vi.useFakeTimers()
  try {
    const page = Array.from({ length: 50 }, (_, i) => ({ ...base, source: { ...first, channelId: 'ch' + i } }))
    directory.mockResolvedValueOnce({ sources: page, next: page[49]!.source })
      .mockResolvedValueOnce({ sources: [{ ...base, displayName: 'Review', source: second }], next: second })
    await dom.render(<HumanInbox />)
    await searchSaved('Rev')
    await act(async () => vi.advanceTimersByTimeAsync(200))
    await searchSaved('Review')
    await act(async () => vi.advanceTimersByTimeAsync(200))
    expect(calls).toEqual(['context.sources'])
    await act(async () => vi.advanceTimersByTimeAsync(500))
    expect(rail()).toHaveLength(1)
    expect(rail()[0]!.textContent).toContain('Review')
    expect(directory.mock.calls[1]?.[0].after).toEqual(page[49]!.source)
    expect(calls).toEqual(['context.sources','context.sources'])
    await searchSaved('')
    expect(rail()).toHaveLength(51)
  } finally { vi.useRealTimers() }
})

it('limits a missed search to five additional local pages until the reader continues', async () => {
  vi.useFakeTimers()
  try {
    let n = 0
    directory.mockImplementation(async () => {
      const source = { ...first, channelId: 'ch' + ++n }
      return { sources: [{ ...base, source, displayName: n === 7 ? 'Release' : 'Launch' }], next: source }
    })
    await dom.render(<HumanInbox />)
    await searchSaved('Release')
    await act(async () => vi.advanceTimersByTimeAsync(500))
    await act(async () => vi.advanceTimersByTimeAsync(500))
    expect(n).toBe(6)
    expect(rail()).toHaveLength(0)
    await click('Search more conversations')
    expect(rail()[0]!.textContent).toContain('Release')
    expect(n).toBe(7)
  } finally { vi.useRealTimers() }
})

it.each(['clear','stop','hide'])('stops after an in-flight local directory page on %s', async action => {
  vi.useFakeTimers()
  try {
    let finish!: (page: UserContextResultMap['context.sources']) => void
    directory.mockResolvedValueOnce({ sources: [{...base, source: first}], next: first })
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await dom.render(<HumanInbox />)
    await searchSaved('missing')
    await act(async () => vi.advanceTimersByTimeAsync(500))
    if (action === 'clear') await searchSaved('')
    if (action === 'stop') await click('Stop')
    if (action === 'hide') await dom.render(<HumanInbox active={false} />)
    await act(async () => finish({ sources: [{...base, source: second}], next: second }))
    await act(async () => vi.advanceTimersByTimeAsync(500))
    expect(calls).toEqual(['context.sources','context.sources'])
    if (action === 'clear') expect(rail()).toHaveLength(2)
  } finally { vi.useRealTimers() }
})

it.each([
  {rich:'structured', attempts:['structured']},
  {rich:'structured', attempts:['structured','structured']},
  {rich:'structured', attempts:['structured','structured','structured']},
  {rich:'detailed', attempts:['structured','structured','structured','detailed']},
  {rich:'styled', attempts:['structured','structured','structured','detailed','styled']},
  {rich:true, attempts:['structured','structured','structured','detailed','styled',true]}
] as const)('reuses the negotiated $rich format on subsequent pages, history and expanded messages', async ({rich,attempts}) => {
  const item = { ...base, source: first, canReadRichHistory: rich }
  for (const format of attempts.slice(0,-1)) directory.mockRejectedValueOnce(Object.assign(Error('Unsupported ' + format), { code:'INVALID_CONTROL_REQUEST' }))
  directory.mockResolvedValueOnce({ sources: [item], next:first })
    .mockResolvedValueOnce({ sources: [{...item, source:second}], next:null })
  history.mockResolvedValueOnce({ source:first, next:null, events:[{ ...latest, truncated:true }] })
  await dom.render(<HumanInbox />)
  await click('Load more conversations')
  expect(directory.mock.calls.map(([query]) => query.rich)).toEqual([...attempts,rich])
  expect(directory).toHaveBeenLastCalledWith({ after:first, previews:true, order:'sent', rich,
    ...(attempts.length <= 2 && { includeCapabilities:true }), ...(attempts.length === 1 && { includeCheckStatus:true }) })
  await act(async () => rail()[0]!.click())
  expect(history).toHaveBeenCalledExactlyOnceWith({ source: first, recent: true, order: 'sent', bodies: true, limit: 20, rich, checkpoint:true,
    ...(rich === 'structured' && { reactions: true, presentation: 'identified' }) })
  await click('Show full message')
  expect(api.userContext.call).toHaveBeenCalledWith('context.item', { source: first, sequence: latest.sequence, rich,
    ...(rich === 'structured' && { presentation: 'identified' }) })
  expect(log()).toContain('Original body')
})

it('reads a styled source without assuming reference support from the initial structured request', async () => {
  sources = [{ ...base, source:first, canReadRichHistory:'styled' }]
  history.mockResolvedValueOnce({ source:first, events:[{...latest,parentId:'outside'}], next:null })
  await dom.render(<HumanInbox />)
  expect(directory).toHaveBeenCalledExactlyOnceWith({ previews:true, order:'sent', rich:'structured', includeCapabilities:true, includeCheckStatus:true })
  await act(async () => rail()[0]!.click())
  await dom.click('.hi-quote')
  expect(history).toHaveBeenCalledExactlyOnceWith({ source:first, recent:true, bodies:true, order:'sent', checkpoint:true, limit:20, rich:'styled' })
  expect(dom.container.querySelector('.hi-thread')?.textContent).toContain(latest.text)
})

it('preserves the accepted directory format and loaded conversations on an invalid continuation', async () => {
  const rejected = Object.assign(Error('Invalid cursor'), { code:'INVALID_CONTROL_REQUEST' })
  directory.mockRejectedValueOnce(rejected).mockRejectedValueOnce(rejected).mockRejectedValueOnce(rejected).mockRejectedValueOnce(rejected)
    .mockResolvedValueOnce({ sources:[{ ...base, source:first, canReadRichHistory:'styled' }], next:first })
    .mockRejectedValueOnce(rejected)
  await dom.render(<HumanInbox />)
  await click('Load more conversations')
  expect(directory.mock.calls.map(([query]) => query.rich)).toEqual(['structured','structured','structured','detailed','styled','styled'])
  expect(directory).toHaveBeenLastCalledWith({ after:first, previews:true, order:'sent', rich:'styled' })
  expect(rail()).toHaveLength(1)
  expect(dom.container.textContent).toContain('Invalid cursor')
})

it('keeps unconfirmed imports across live directory reads without pinning the old policy', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  sources = [limited, rows[0]!]
  configure.mockResolvedValueOnce({ ...base, source: first, revision: 'policy' })
  collect.mockRejectedValueOnce(Error('Connection lost'))
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Import text…')
  await click('Last 7 days')
  await click('Enable full messages and import')
  expect(log()).toContain('Full messages enabled. Import unconfirmed.')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const notify = watch.mock.calls[0]![0]
    sources = [{ ...base, source: first, revision: 'policy' }, { ...rows[0]!, displayName: 'Changed elsewhere' }]
    notify({ kind: 'collection', source: second })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(dom.container.textContent).toContain('Changed elsewhere')
    expect(log()).toContain('Full messages enabled. Import unconfirmed.')
    sources = [{ ...limited, revision: 'peer' }, rows[0]!]
    notify({ kind: 'source', source: first })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(log()).toContain('Text saving off')
    expect(log()).toContain('Import unconfirmed. Connection lost')
    expect(log()).not.toContain('Full messages enabled')
    await dom.click('[aria-label="Refresh conversations"]')
    expect(log()).not.toContain('Import unconfirmed')
    expect(configure).toHaveBeenCalledOnce()
    expect(collect).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it('reopens only loaded pages on a live update and never reads message bodies for a different account', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const watch = vi.spyOn(api.userContext, 'onChange')
    history.mockImplementation(async ({ source, after }) => after === undefined
      ? { source, events: [latest], next: latest.sequence }
      : { source, events: [{ ...latest, sequence: latest.sequence - 1, id: 'old', text: 'Older record' }], next: null })
    await dom.render(<HumanInbox />)
    const notify = watch.mock.calls[0]![0]
    await act(async () => rail()[0]!.click())
    await click('Earlier messages')
    expect(log()).toContain('Older record')
    expect(history).toHaveBeenCalledTimes(2)
    sources = [{ ...rows[0]!, displayName: 'Changed elsewhere' }, rows[1]!]
    for (let index = 0; index < 100; index++) notify({ kind: 'source', source: second })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(directory).toHaveBeenCalledTimes(2)
    expect(rail()[1]!.textContent).toContain('Changed elsewhere')
    expect(history).toHaveBeenCalledTimes(2)
    history.mockResolvedValueOnce({ source: first, events: [{ ...latest, text: 'Cross-window update' }], next: latest.sequence })
    notify({ kind: 'collection', source: first })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(history).toHaveBeenCalledTimes(4)
    expect(log()).toContain('Cross-window update')
    expect(log()).toContain('Older record')
    expect(collect).not.toHaveBeenCalled()
    expect(configure).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('gives an explicit earlier page priority over a slow background check and discards its stale reply', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const slow = Promise.withResolvers<UserContextResultMap['context.history']>()
  const firstPage = { source: first, events: [latest], next: latest.sequence }
  const older = { source: first, events: [{ ...latest, id: 'prior', sequence: latest.sequence - 1, text: 'Prior record' }], next: null }
  history.mockResolvedValueOnce(firstPage).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(older)
    .mockResolvedValueOnce(firstPage).mockResolvedValueOnce(older)
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    watch.mock.calls[0]![0]({ kind: 'collection', source: first })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(history).toHaveBeenCalledTimes(2)
    await click('Earlier messages')
    expect(log()).toContain('Prior record')
    await act(async () => slow.resolve({ source: first, events: [], next: null }))
    expect(log()).toContain('Prior record')
    expect(history.mock.calls[2]![0].after).toBe(latest.sequence)
  } finally { vi.useRealTimers() }
})

it.each(['failed activity', 'failed reconnect', 'saved', 'paused', 'before the timer'])(
  'reconciles one history read after collection with a pending update (%s)', async outcome => {
    const watch = vi.spyOn(api.userContext, 'onChange')
    const local = Promise.withResolvers<UserContextResultMap['context.collect']>()
    collect.mockReturnValueOnce(local.promise)
    history.mockResolvedValueOnce({ source: first, events: [latest], next: null })
      .mockResolvedValue({ source: first, events: [{ ...latest, hooks: [receipt] }], next: null })
    await dom.render(<HumanInbox />)
    await act(async () => rail()[0]!.click())
    await click('Collect now')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const [notify, state] = watch.mock.calls[0]!
      const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(200) })
      for (let n = 0; n < 8; n++) {
        if (outcome === 'failed reconnect') state('ready')
        else notify({ kind: 'activity', source: first, scopeId: 'home', subscriptionId: 'original' })
      }
      if (outcome !== 'before the timer') await tick()
      expect(history).toHaveBeenCalledOnce()
      if (outcome === 'paused') await click('Pause')
      await act(async () => {
        if (outcome.startsWith('failed')) local.reject(Error('Unconfirmed page'))
        else local.resolve({ ...base, source: first, revision: 'new', page: { received: 1, written: 1 },
          ...(outcome === 'paused' && { more: true, coverage: 'partial' as const }) })
      })
      await tick()
      expect(log()).toContain('Outcome unknown')
      if (outcome.startsWith('failed')) expect(log()).toContain('Unconfirmed page')
      if (outcome === 'paused') expect(log()).toContain('Paused')
      expect(history).toHaveBeenCalledTimes(2)
      expect(collect).toHaveBeenCalledOnce()
      expect(configure).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

it('rechecks only the source disabled during collection after a lookup failure and keeps the receipt', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const local = Promise.withResolvers<UserContextResultMap['context.collect']>()
  collect.mockReturnValueOnce(local.promise)
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Collect now')
  watch.mock.calls[0]![0]({ kind: 'source', source: first })
  directory.mockRejectedValueOnce(Error('Source lookup timed out'))
    .mockResolvedValueOnce({ sources: [{ ...base, source: first, enabled: false, revision: 'peer' }], next: null })
  await act(async () => local.resolve({ ...base, source: first, revision: 'saved', page: { received: 3, written: 2 } }))
  expect(log()).toContain('3 received · 2 new or updated')
  expect(log()).toContain('Could not refresh this conversation’s settings')
  await dom.click('.hi-receipt[role="alert"] button')
  expect(log()).toContain('Collection off')
  expect(log()).not.toContain('Collect now')
  expect(log()).not.toContain('Could not refresh')
  expect(log()).toContain('3 received · 2 new or updated')
  expect(directory.mock.calls.map(([query]) => query.source)).toEqual([undefined, first, first])
  expect(collect).toHaveBeenCalledOnce()
  expect(configure).not.toHaveBeenCalled()
})

it('refreshes late author photos and confirmed mentions on the open source even when its revision stays unchanged', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const source = { ...first, adapterId: 'feishu-cli' }
  const senderId = 'writer'
  const avatarDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const message = { ...latest, senderId, text: '请 @_user_1 查收' }
  sources = [{ ...base, source, canReadRichHistory: 'structured', latest: message }]
  history.mockResolvedValueOnce({ source, events: [message], next: null })
    .mockResolvedValue({ source, events: [{ ...message, parts: [
      { kind: 'text', text: '请 ' }, { kind: 'text', text: '@林晓', style: { role: 'mention' } }, { kind: 'text', text: ' 查收' }
    ] }], people: [{ senderId, name: '赵安', observedAt: message.at, avatarDataUrl }], next: null })
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  const body = () => dom.container.querySelector('.hi-log .log-turn__text')!
  expect(body().textContent).toBe(message.text)
  expect(dom.container.querySelector('.hi-sender-avatar img')).toBeNull()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const notify = watch.mock.calls[0]![0]
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(200) })
    notify({ kind: 'collection', source: { ...source, accountId: 'different' } })
    await tick()
    expect(history).toHaveBeenCalledOnce()
    notify({ kind: 'collection', source })
    notify({ kind: 'collection', source })
    await tick()
    expect(history).toHaveBeenCalledTimes(2)
    expect(history).toHaveBeenLastCalledWith({ source, recent: true, order: 'sent', bodies: true, limit: 20,
      rich: 'structured', reactions: true, presentation: 'identified' })
    expect(body().textContent).toBe('请 @林晓 查收')
    expect(body().querySelector('[data-part-role="mention"]')?.textContent).toBe('@林晓')
    expect(dom.container.querySelector('.hi-sender-avatar img')?.getAttribute('src')).toBe(avatarDataUrl)
    expect(dom.container.querySelector('.hi-profile-trigger')?.textContent).toBe('赵安')
    expect(collect).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('rejects a same-channel page for another account before showing the body or author', async () => {
  sources = [{ ...base, source: first, canReadRichHistory: 'structured' }]
  history.mockResolvedValueOnce({ source: second, next: null, events: [latest],
    people: [{ senderId: latest.senderId, name: 'Unrelated', observedAt: latest.at }] })
    .mockResolvedValueOnce({ source: first, next: null, events: [latest] })
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  expect(log()).not.toContain('Unrelated')
  expect(log()).not.toContain(latest.text)
  await dom.click('.hi-log [role="alert"] button')
  expect(log()).toContain(latest.text)
  expect(history.mock.calls.map(([request]) => request.source)).toEqual([first, first])
})

it('never spends a pending collection update on a different account with the same channel', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const local = Promise.withResolvers<UserContextResultMap['context.collect']>()
  collect.mockReturnValueOnce(local.promise)
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  await click('Collect now')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    watch.mock.calls[0]![0]({ kind: 'activity', source: first, scopeId: 'home', subscriptionId: 'original' })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    await act(async () => rail()[1]!.click())
    await act(async () => local.reject(Error('Unconfirmed page')))
    expect(log()).not.toContain('Unconfirmed page')
    expect(history.mock.calls.map(([request]) => request.source)).toEqual([first, second])
    history.mockResolvedValueOnce({ source: first, events: [{ ...latest, hooks: [receipt] }], next: null })
    await act(async () => rail()[0]!.click())
    expect(log()).toContain('Outcome unknown')
    expect(history.mock.calls.map(([request]) => request.source)).toEqual([first, second, first])
    expect(collect).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it.each(['Work', 'Find', 'dates'])('suspends an archive walk behind %s without granting a fresh search budget', async surface => {
  const page = { source: first, events: [latest], next: latest.sequence }
  const slow = Promise.withResolvers<UserContextResultMap['context.history']>()
  const earlier = { ...latest, id: 'earlier', sequence: 2, text: 'Earlier message', at: 1 }
  history.mockResolvedValueOnce(page).mockResolvedValueOnce(page).mockReturnValueOnce(slow.promise)
    .mockImplementation(async ({ after }) => after ? { source: first, events: [earlier], next: null } : page)
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  await dom.click('.hi-open-archive')
  expect(history).toHaveBeenCalledTimes(3)
  if (surface === 'Work') await dom.render(<HumanInbox active={false} />)
  else await click(surface === 'Find' ? 'Find a conversation' : 'Choose dates')
  await act(async () => slow.resolve({ source: first, events: [earlier], next: earlier.sequence }))
  expect(history).toHaveBeenCalledTimes(3)
  if (surface === 'Work') await dom.render(<HumanInbox />)
  else await click(surface === 'Find' ? 'Back to messages' : 'Back to chat')
  expect(history).toHaveBeenCalledTimes(surface === 'Work' ? 4 : 3)
  expect(dom.container.querySelector('.hi-archive-results')?.textContent).not.toContain(earlier.text)
  await click('Search earlier')
  expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ source: first, after: latest.sequence, beforeAt: latest.at }))
  expect(dom.container.querySelector('.hi-archive-results')?.textContent).toContain(earlier.text)
  expect(collect).not.toHaveBeenCalled()
  expect(configure).not.toHaveBeenCalled()
})

it('finishes an authorized collection while away and shows its receipt with a single refreshed reading on return', async () => {
  const pending = Promise.withResolvers<UserContextResultMap['context.collect']>()
  collect.mockReturnValueOnce(pending.promise)
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  await click('Collect now')
  await dom.render(<HumanInbox active={false} />)
  const result = { ...base, source: first, revision: 'done', latest }
  sources = [result]
  directory.mockResolvedValue({ sources, next: null })
  await act(async () => pending.resolve({ ...result, page: { received: 4, written: 1 } }))
  expect(history).toHaveBeenCalledOnce()
  history.mockResolvedValueOnce({ source: first, next: null, events: [latest] })
  await dom.render(<HumanInbox />)
  expect(history).toHaveBeenCalledTimes(2)
  expect(log()).toContain('4 received · 1 new or updated')
  expect(log()).toContain(latest.text)
  expect(collect).toHaveBeenCalledOnce()
  expect(configure).not.toHaveBeenCalled()
})

it('opens the directory once on first activation', async () => {
  await dom.render(<HumanInbox active={false} />)
  expect(directory).not.toHaveBeenCalled()
  await dom.render(<HumanInbox />)
  expect(directory).toHaveBeenCalledOnce()
  expect(rail()).toHaveLength(rows.length)
})

it.each(['Work', 'Find'])('retires an in-flight directory check behind %s and resumes only the needed window', async surface => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const slow = Promise.withResolvers<UserContextResultMap['context.sources']>()
  const third = { ...second, channelId: 'another' }
  let displayName = 'Initial name'
  directory.mockImplementation(async ({ after }) => !after
    ? { sources: [{ ...base, source: first, displayName }], next: first }
    : after.accountId === first.accountId
      ? { sources: [{ ...base, source: second }], next: second }
      : { sources: [{ ...base, source: third }], next: null })
  await dom.render(<HumanInbox />)
  await click('Load more conversations')
  await click('Load more conversations')
  expect(rail()).toHaveLength(3)
  directory.mockReturnValueOnce(slow.promise)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const notify = watch.mock.calls[0]![0]
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(200) })
    notify({ kind: 'source', source: first })
    await tick()
    expect(directory).toHaveBeenCalledTimes(4)
    if (surface === 'Work') await dom.render(<HumanInbox active={false} />)
    else await click('Find a conversation')
    await act(async () => slow.resolve({ sources: [{ ...base, source: first, displayName: 'Stale' }], next: first }))
    notify({ kind: 'collection', source: second })
    await tick()
    expect(directory).toHaveBeenCalledTimes(4)
    displayName = 'New name'
    if (surface === 'Work') await dom.render(<HumanInbox />)
    else await click('Back to messages')
    expect(directory.mock.calls.slice(4).map(([query]) => query.after))
      .toEqual(surface === 'Work' ? [undefined] : [undefined, first, second])
    expect(rail()[0]?.textContent).toContain(displayName)
    expect(history).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it.each(['initial read', 'background check'])('replaces a suspended chat %s once on return from Work', async phase => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const slow = Promise.withResolvers<UserContextResultMap['context.history']>()
  if (phase === 'background check') history.mockResolvedValueOnce({ source: first, events: [latest], next: null })
  history.mockReturnValueOnce(slow.promise)
    .mockResolvedValue({ source: first, events: [{ ...latest, text: 'Refreshed message' }], next: null })
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    if (phase === 'background check') {
      watch.mock.calls[0]![0]({ kind: 'activity', source: first, scopeId: 'home', subscriptionId: 'original' })
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    }
    const count = phase === 'background check' ? 2 : 1
    expect(history).toHaveBeenCalledTimes(count)
    await dom.render(<HumanInbox active={false} />)
    await dom.render(<HumanInbox />)
    await act(async () => slow.resolve({ source: first, events: [], next: null }))
    expect(history).toHaveBeenCalledTimes(count + 1)
    expect(log()).toContain('Refreshed message')
  } finally { vi.useRealTimers() }
})

it('keeps both read pages and the collection receipt when a later rename arrives after the history check', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const slow = Promise.withResolvers<UserContextResultMap['context.sources']>()
  const saved = { ...base, source: first, latest, revision: 'saved' }
  const older = { ...latest, id: 'older', sequence: 13, text: 'Older record' }
  history.mockImplementation(async ({ source, after }) => after === undefined
    ? { source, events: [latest], next: latest.sequence }
    : { source, events: [older], next: null })
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  collect.mockResolvedValueOnce({ ...saved, page: { received: 3, written: 2 } })
  directory.mockResolvedValueOnce({ sources: [saved], next: null }).mockReturnValueOnce(slow.promise)
  await click('Collect now')
  await click('Earlier messages')
  expect(log()).toContain(older.text)
  const reads = history.mock.calls.length
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    watch.mock.calls[0]![0]({ kind: 'source', source: first })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(history.mock.calls.slice(reads).map(([query]) => query.after)).toEqual([undefined, latest.sequence])
    await act(async () => slow.resolve({ sources: [{ ...saved, displayName: 'Peer rename', revision: 'renamed' }], next: null }))
    expect(log()).toContain('Peer rename')
    expect(log()).toContain('3 received · 2 new or updated')
    expect(log()).toContain(older.text)
    expect(history).toHaveBeenCalledTimes(reads + 2)
    expect(collect).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it.each(['Work', 'Find', 'History', 'thread', 'replaced version'])(
  'pauses expanded bodies while hidden and reopens only the same visible version (%s)', async surface => {
    const stop = vi.fn()
    const watch = vi.spyOn(api.userContext, 'onChange').mockReturnValue(stop)
    const message = { ...latest, truncated: true, ...(surface === 'thread' && { parentId: 'parent' }) }
    const chat = { source: first, events: [message], next: null }
    const reads = () => calls.filter(method => method === 'context.item').length
    history.mockResolvedValue(chat)
    await dom.render(<HumanInbox />)
    await dom.click('.hi-row')
    if (surface === 'thread') {
      await dom.click('.hi-quote')
      await dom.click('.hi-thread .hi-message button[aria-expanded="false"].hi-link')
    } else await click('Show full message')
    expect(log()).toContain('Original body')
    expect(reads()).toBe(1)
    if (surface === 'Find') await click('Find a conversation')
    else if (surface === 'History') {
      // The visible archive reads a complete message without requesting a body.
      history.mockResolvedValue({ source: first, events: [latest], next: null })
      await dom.click('.hi-open-archive')
    } else {
      await dom.render(<HumanInbox active={false} />)
      expect(stop).toHaveBeenCalledOnce()
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      watch.mock.calls[0]![0]({ kind: 'collection', source: first })
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(reads()).toBe(1)
      history.mockResolvedValue(surface === 'replaced version'
        ? { source: first, events: [{ ...latest, sequence: latest.sequence + 1, text: 'Replacement' }], next: null }
        : chat)
      if (surface === 'Find') await click('Back to messages')
      else if (surface === 'History') await dom.click('.hi-archive .hi-toolbar .hi-link')
      else await dom.render(<HumanInbox />)
      if (surface === 'replaced version') {
        expect(reads()).toBe(1)
        expect(log()).toContain('Replacement')
        expect(log()).not.toContain('Original body')
      } else {
        expect(reads()).toBe(2)
        const view = dom.container.querySelector(surface === 'thread' ? '.hi-thread' : '.hi-log')
        expect(view?.textContent).toContain('Collapse message')
        expect(view?.textContent).toContain('Original body')
      }
    } finally { vi.useRealTimers() }
  })

it('rechecks chat after another source refreshes the directory over a collection completed in History', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const pending = Promise.withResolvers<UserContextResultMap['context.collect']>()
  const added = { ...latest, id: 'new', sequence: latest.sequence + 1, at: latest.at + 1, text: 'Collected in History' }
  const saved = { ...base, source: first, revision: 'saved', latest: added }
  collect.mockReturnValueOnce(pending.promise)
  history.mockResolvedValue({ source: first, events: [latest], next: null })
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  await dom.click('.hi-open-archive')
  await click('Collect now')
  const notify = watch.mock.calls[0]![0]
  notify({ kind: 'collection', source: first })
  history.mockResolvedValue({ source: first, events: [added, latest], next: null })
  directory.mockResolvedValueOnce({ sources: [saved], next: null })
  await act(async () => pending.resolve({ ...saved, page: { received: 1, written: 1 } }))
  expect(dom.container.querySelector('.hi-archive-results')?.textContent).toContain(added.text)
  const chat = () => dom.container.querySelector('.hi-reader .hi-log')?.textContent
  expect(chat()).not.toContain(added.text)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    sources = [saved, { ...base, source: second, displayName: 'Other conversation updated' }]
    notify({ kind: 'source', source: second })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(rail()[1]?.textContent).toContain('Other conversation updated')
    expect(chat()).not.toContain(added.text)
    const before = history.mock.calls.length
    await dom.click('.hi-archive .hi-toolbar .hi-link')
    expect(history).toHaveBeenCalledTimes(before + 1)
    expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ source: first }))
    expect(chat()).toContain(added.text)
    expect(log()).toContain('1 received · 1 new or updated')
    expect(collect).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it('resumes the pending Show in chat location only once on return from Work', async () => {
  const pending = Promise.withResolvers<UserContextResultMap['context.history']>()
  history.mockResolvedValue({ source: first, events: [latest], next: null })
  await dom.render(<HumanInbox />)
  await dom.click('.hi-row')
  await dom.click('.hi-open-archive')
  history.mockReturnValueOnce(pending.promise)
  await dom.click('.hi-archive-results .hi-show-chat')
  const anchors = () => history.mock.calls.flatMap(([query]) => query.anchor === undefined ? [] : [query.anchor])
  expect(anchors()).toEqual([latest.sequence])
  await dom.render(<HumanInbox active={false} />)
  await dom.render(<HumanInbox />)
  await act(async () => pending.resolve({ source: first, events: [], next: null }))
  expect(anchors()).toEqual([latest.sequence, latest.sequence])
  expect(dom.container.querySelector('.hi-context-reader .hi-log')?.textContent).toContain(latest.text)
})

const savedDocumentId = Object.values(humanChannelDefinitions).find(channel => 'accountAdapterId' in channel)!.id
it.each([
  { adapterId: 'records', capabilities: ['document'], documentOnly: true },
  { adapterId: savedDocumentId, capabilities: ['history', 'range'], documentOnly: false },
  { adapterId: 'mixed', capabilities: ['history', 'document', 'range'], documentOnly: false },
  { adapterId: savedDocumentId, documentOnly: true }
] as const)('uses channel capabilities for the $adapterId header and collection panel ($documentOnly)', async row => {
  const source = { ...first, adapterId: row.adapterId }
  sources = [{ ...base, source, retention: 'metadata', ...('capabilities' in row && { capabilities: [...row.capabilities] }) }]
  history.mockResolvedValueOnce({ source, events: [], next: null })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  expect(log().includes('Latest edit only')).toBe(row.documentOnly)
  expect(log().includes('Import text…')).toBe(!row.documentOnly)
  await dom.click('.hi-identity')
  const panel = dom.container.querySelector('.hi-import')!
  expect(panel.textContent).toContain(row.documentOnly ? 'Only the latest edit time and editor' : 'Save message text')
  expect(!!panel.querySelector('input[type=datetime-local]')).toBe(!row.documentOnly)
  expect(calls).toEqual(['context.sources', 'context.history'])
})

it('keeps the confirmed channel description when a collection reply outlives the directory refresh', async () => {
  const source = { ...second, adapterId: 'records' }
  const item = { ...base, source, retention: 'metadata' } as const
  sources = [{ ...item, capabilities: ['document'] }]
  history.mockResolvedValue({ source, events: [], next: null })
  collect.mockResolvedValueOnce({ ...item, revision: 'checked', page: { received: 1, written: 1 } })
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  directory.mockRejectedValueOnce(Error('Unavailable'))
  await click('Collect now')
  expect(collect).toHaveBeenCalledExactlyOnceWith({ source, expectedRevision: 'r1' })
  expect(log()).toContain('Latest edit only')
  expect(log()).not.toContain('Import text…')
})

it('keeps regular checks without offering an unsupported backfill', async () => {
  sources = [{ ...base, source: second, capabilities: ['history'] }]
  await dom.render(<HumanInbox />)
  await act(async () => rail()[0]!.click())
  expect(log()).toContain('Collect now')
  expect(log()).not.toContain('Choose dates')
  await dom.click('.hi-identity')
  expect(log()).toContain('regular checks only')
  expect(dom.container.querySelector('.hi-import input[type=datetime-local]')).toBeNull()
})

const contextMenu = () => document.querySelector<HTMLElement>('[role="menu"][aria-label="Conversation actions"]')
async function summon(node: Element) {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 64, clientY: 80 })
  await act(async () => { node.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(true)
}
async function selectCommand(name: string) {
  const item = [...contextMenu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === name)
  expect(item).toBeDefined()
  await act(async () => item!.click())
}

it('the conversation menu uses the hit account without switching chats or invoking the desktop menu', async () => {
  const fallback = vi.fn()
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await dom.render(<div onContextMenu={fallback}><HumanInbox /></div>)
  await dom.click('.hi-row')
  await summon(rail()[1]!.querySelector('.hi-preview span')!)
  expect(fallback).not.toHaveBeenCalled()
  expect(contextMenu()?.textContent).toContain(second.accountId)
  expect(calls).toEqual(['context.sources', 'context.history'])
  const url = 'amux://context/human/chat/saved'
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ url })
  await selectCommand('Copy conversation link')
  expect(api.userContext.call).toHaveBeenLastCalledWith('context.link', { source: second })
  expect(copy).toHaveBeenCalledExactlyOnceWith(url)
  expect(rail()[0]?.getAttribute('aria-current')).toBe('true')
  expect(history).toHaveBeenCalledTimes(1)
  expect(dom.container.textContent).toContain('Link copied')
  expect(contextMenu()).toBeNull()
})

it('the conversation menu restores keyboard focus, opens the exact settings and leaves different shortcuts alone', async () => {
  const fallback = vi.fn()
  await dom.render(<div onKeyDown={fallback}><HumanInbox /></div>)
  const target = rail()[1]!
  target.focus()
  expect((await dom.press('F10', {}, target)).defaultPrevented).toBe(false)
  expect(contextMenu()).toBeNull()
  fallback.mockClear()
  expect((await dom.press('F10', { shiftKey: true }, target)).defaultPrevented).toBe(true)
  expect(fallback).not.toHaveBeenCalled()
  expect(contextMenu()).not.toBeNull()
  await dom.press('Escape', {}, contextMenu()!)
  await vi.waitFor(() => expect(document.activeElement).toBe(target))
  expect(contextMenu()).toBeNull()
  await dom.press('ContextMenu', {}, target)
  await selectCommand('Collection settings')
  expect(dom.container.querySelector('.hi-import')).not.toBeNull()
  expect(target.getAttribute('aria-current')).toBe('true')
  expect(collect).not.toHaveBeenCalled()
  expect(configure).not.toHaveBeenCalled()
  await dom.click('.hi-more')
  await selectCommand('Open conversation')
  expect(rail()[0]!.getAttribute('aria-current')).toBe('true')
  expect(dom.container.querySelector('.hi-import')).toBeNull()
})

it('the conversation menu closes when the hit source disappears and never reassigns the open menu', async () => {
  await dom.render(<HumanInbox />)
  await summon(rail()[1]!)
  expect(contextMenu()).not.toBeNull()
  sources = [rows[1]!]
  await dom.click('[aria-label="Refresh conversations"]')
  expect(rail()).toHaveLength(1)
  expect(contextMenu()).toBeNull()
  expect(history).not.toHaveBeenCalled()
  await summon(rail()[0]!)
  await dom.render(<HumanInbox active={false} />)
  expect(contextMenu()).toBeNull()
  expect(calls).toEqual(['context.sources','context.sources'])
})

it('the conversation menu does not take over text editing and suppresses a fallback on directory whitespace or paging', async () => {
  const fallback = vi.fn()
  directory.mockResolvedValueOnce({ sources, next: first })
  await dom.render(<div onContextMenu={fallback}><HumanInbox /></div>)
  await summon(dom.container.querySelector('.hi-rows')!)
  await summon(dom.container.querySelector('.hi-rows > button')!)
  expect(fallback).not.toHaveBeenCalled()
  expect(contextMenu()).toBeNull()
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
  await act(async () => { dom.container.querySelector('input')!.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(false)
  expect(fallback).toHaveBeenCalledOnce()
  expect(contextMenu()).toBeNull()
})

it('the conversation menu keeps duplicate names distinct and retries link failures for the original source', async () => {
  const similar = { ...first, channelId: 'oc_other_channel' }
  sources = [...rows, { ...base, source: similar }]
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await dom.render(<HumanInbox />)
  await summon(rail()[1]!)
  expect(contextMenu()!.textContent).not.toContain(first.channelId)
  await summon(rail()[2]!)
  expect(contextMenu()!.textContent).toContain(similar.channelId)
  vi.mocked(api.userContext.call).mockRejectedValueOnce(new Error('Try later'))
  await selectCommand('Copy conversation link')
  expect(dom.container.textContent).toContain('Could not copy link')
  expect(copy).not.toHaveBeenCalled()
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ url: 'amux://context/human/chat/test' })
  await dom.click('.hi-row-copy button')
  expect(api.userContext.call).toHaveBeenLastCalledWith('context.link', { source: similar })
  expect(copy).toHaveBeenCalledExactlyOnceWith('amux://context/human/chat/test')
  expect(history).not.toHaveBeenCalled()
})

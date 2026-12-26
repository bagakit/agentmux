// @vitest-environment happy-dom
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { MessageTimeline } from '../src/renderer/src/components/human-context/MessageTimeline'
import { api } from '../src/renderer/src/lib/api'
import { createHostContext } from '../../host/src/context/index'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { adapterId: 'fixture', accountId: 'account', channelId: 'chat' }
const item: HumanSource = { source, revision: 'v1', enabled: true, retention: 'full',
  coverage: 'partial', issue: null, collectedAt: null, more: false, range: null }
const current = { sequence: 8, at: 1000, updatedAt: 3000, text: '周五见 👩🏽‍💻' }
const former = { sequence: 6, at: 1000, updatedAt: 2000, text: '周四见 👩🏻‍💻' }
const first = { sequence: 2, at: 1000, text: '周三见 👩🏻‍💻' }
const row = { ...current, id: 'msg', kind: 'text', senderId: 'writer', truncated: false } as const
type Page = UserContextResultMap['context.versions']
const latest: Page = { source, sequence: 8, versions: [current, former], next: 6 }
const older = '[aria-label="Older edit"]'
const newer = '[aria-label="Newer edit"]'
const panel = () => dom.container.querySelector<HTMLElement>('.hi-edits')!
const texts = (selector: string) => [...panel().querySelectorAll(selector)].map(node => node.textContent)

function history(events: UserContextResultMap['context.history']['events'] = [row]) {
  const read = vi.fn(async (_: UserContextParamsMap['context.versions']): Promise<Page> => latest)
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
    if (method === 'context.history') return { source, events, next: null } as UserContextResultMap[M]
    if (method === 'context.versions') return await read(input as UserContextParamsMap['context.versions']) as UserContextResultMap[M]
    throw Error('Unexpected action ' + method)
  })
  return read
}

it('opens only edited rows on demand, compares adjacent pairs and preserves graphemes and surrounding text', async () => {
  const read = history([row, { ...row, id: 'original', sequence: 2, updatedAt: row.at }])
  await dom.render(<MessageTimeline item={item} collected={false} />)
  expect(dom.container.querySelectorAll('.hi-edit-trigger')).toHaveLength(1)
  expect(dom.container.querySelector('.hi-edit-trigger')?.textContent).toBe('Updated')
  expect(read).not.toHaveBeenCalled()
  await dom.click('.hi-edit-trigger')
  expect(read.mock.calls).toEqual([[{ source, sequence: 8, limit: 2 }]])
  expect(texts('.hi-edit-version [dir]')).toEqual([former.text, current.text])
  expect(texts('del')).toEqual(['四', '👩🏻‍💻'])
  expect(texts('ins')).toEqual(['五', '👩🏽‍💻'])
  await dom.click(newer)
  expect(read).toHaveBeenCalledOnce()
  read.mockResolvedValueOnce({ ...latest, versions: [former, first], next: null })
  await dom.click(older)
  expect(read).toHaveBeenLastCalledWith({ source, sequence: 8, before: 8, limit: 2 })
  expect(texts('del')).toEqual(['三'])
  expect(texts('ins')).toEqual(['四'])
  expect(panel().textContent).not.toContain(current.text)
  await dom.click(older)
  expect(read).toHaveBeenCalledTimes(2)
  await dom.click(newer)
  expect(texts('ins')).toEqual(['五', '👩🏽‍💻'])
  await dom.click('[aria-label="Close edit history"]')
  expect(panel()).toBeNull()
  expect(document.activeElement).toBe(dom.container.querySelector('.hi-edit-trigger'))
})

it('keeps the thread open when dismissing a comparison from the keyboard', async () => {
  const read = history([{ ...row, threadId: 'root', parentId: 'root' },
    { ...row, id: 'root', sequence: 1, threadId: 'root', updatedAt: row.at }])
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-open-thread')
  await dom.click('.hi-thread .hi-edit-trigger')
  expect(read).toHaveBeenCalledOnce()
  expect(dom.container.querySelector('.hi-thread ins')?.textContent).toBe('五')
  await dom.press('Escape', {}, panel().querySelector<HTMLButtonElement>(older)!)
  expect(panel()).toBeNull()
  expect(dom.container.querySelector('.hi-thread')).not.toBeNull()
  expect(document.activeElement).toBe(dom.container.querySelector('.hi-thread .hi-edit-trigger'))
})

it('leaves the original readable when history is missing, failed or incomplete', async () => {
  const read = history()
  read.mockRejectedValueOnce(Error('Disconnected'))
    .mockResolvedValueOnce({ ...latest, versions: [current], next: null })
    .mockResolvedValueOnce({ ...latest, versions: [current, { ...former, truncated: true }] })
    .mockResolvedValueOnce({ ...latest, versions: [current, { ...former, text: current.text }] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-edit-trigger')
  expect(texts('[role="alert"]')).toHaveLength(1)
  expect(dom.container.querySelector('.log-turn__text')?.textContent).toBe(current.text)
  await dom.click('.hi-edits [role="alert"] button')
  expect(panel().textContent).toContain('No earlier text was saved on this device.')
  expect(panel().querySelector(older + ', ' + newer)).toBeNull()
  await dom.click('.hi-edit-trigger')
  await dom.click('.hi-edit-trigger')
  expect(panel().textContent).toContain('Partial text')
  expect(texts('ins, del')).toEqual([])
  await dom.click('.hi-edit-trigger')
  await dom.click('.hi-edit-trigger')
  expect(panel().textContent).toContain('No text changes')
})

it.each(['show in chat', 'hidden workspace', 'unapplied filter'])('suspends hidden archive edit reads during %s and resumes on return', async reason => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const read = history()
  const render = (hidden: boolean) => dom.render(<MessageTimeline item={item} collected={false} hidden={hidden} />)
  await render(false)
  await dom.click('.hi-open-archive')
  await dom.click('.hi-archive-results .hi-edit-trigger')
  expect(texts('ins')).toEqual(['五', '👩🏽‍💻'])
  if (reason === 'show in chat') await dom.click('.hi-archive-results .hi-show-chat')
  else if (reason === 'hidden workspace') await render(true)
  else {
    const sender = dom.container.querySelector<HTMLInputElement>('[aria-label="From sender"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(sender, 'other')
      sender.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  async function notify() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await act(async () => {
        watch.mock.calls.at(-1)![0]({ kind: 'collection', source })
        await vi.advanceTimersByTimeAsync(200)
      })
    } finally { vi.useRealTimers() }
  }
  await notify()
  expect(read).toHaveBeenCalledOnce()
  expect(panel()).toBeNull()
  if (reason === 'show in chat') await dom.click('.hi-context-reader .hi-search-summary button')
  else if (reason === 'hidden workspace') await render(false)
  else await dom.click('.hi-archive .hi-search-summary button')
  expect(read).toHaveBeenCalledTimes(2)
  expect(texts('ins')).toEqual(['五', '👩🏽‍💻'])
  await notify()
  expect(read).toHaveBeenCalledTimes(3)
})

it('retires late replies and withholds history for disabled sources', async () => {
  const read = history()
  let finish!: (page: Page) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-edit-trigger')
  expect(panel().textContent).toContain('Reading edit history')
  await dom.render(<MessageTimeline item={{ ...item, enabled: false, revision: 'v2' }} collected={false} />)
  await act(async () => finish(latest))
  expect(dom.container.querySelector('.hi-edit-trigger')).toBeNull()
  expect(panel()).toBeNull()
  expect(dom.container.textContent).not.toContain(former.text)
})

it.each([256, 16000])('keeps both texts without building an unbounded diff for %i replacements', async length => {
  const before = 'a'.repeat(length)
  const after = 'b'.repeat(length)
  history().mockResolvedValue({ ...latest, versions: [{ ...current, text: after }, { ...former, text: before }] })
  await dom.render(<MessageTimeline item={item} collected={false} />)
  await dom.click('.hi-edit-trigger')
  expect(texts('.hi-edit-version [dir]')).toEqual([before, after])
  expect(texts('ins, del')).toEqual([])
  expect(panel().textContent).toContain('without highlights')
})

it('reads saved revisions from the local Host even when edits share the send timestamp', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'human-edits-'))
  const collect = vi.fn(async (_: typeof source, cursor: string | null) => {
    const index = Number(cursor)
    const text = [first, former, current][index]!.text
    const message = { at: row.at, senderId: row.senderId, kind: row.kind, text }
    return { cursor: String(index + 1), more: false, events: [
      { ...message, id: row.id, ...(index > 0 && { updatedAt: row.at, updatedAtUs: row.at * 1000 + index }) },
      ...(index > 1 ? [] : [{ ...message, id: 'explicit', ...(index > 0 && { edited: true as const, updatedAt: row.at }) }])
    ] }
  })
  const host = createHostContext({
    path: join(dir, 'context.sqlite'), configurationPath: join(dir, 'config.json'),
    channels: [{ adapterId: source.adapterId, account: async () => source.accountId, collect }],
    agentAudience: async () => { throw Error('Unexpected Mote access') },
    main: { readCurrentMoteMain: async () => { throw Error('Unexpected Main read') }, assertCurrent: async () => {} }
  })
  const person = { assertCurrent: async () => {} }
  try {
    vi.spyOn(api.userContext, 'call').mockImplementation((method, input) => host.owner.call(method, input, person))
    const saved = await api.userContext.call('context.source', { source, enabled: true, retention: 'full' })
    for (let i = 0; i < 3; i++) await api.userContext.call('context.collect', { source })
    await dom.render(<MessageTimeline item={saved} collected={false} />)
    expect(dom.container.querySelector('[data-message-id="explicit"] .hi-edit-trigger')?.textContent).toBe('Edited')
    expect(dom.container.querySelector('[data-message-id="msg"] .log-turn__text')?.textContent).toBe(current.text)
    await dom.click('[data-message-id="msg"] .hi-edit-trigger')
    expect(texts('.hi-edit-version [dir]')).toEqual([former.text, current.text])
    await dom.click(older)
    expect(texts('.hi-edit-version [dir]')).toEqual([first.text, former.text])
    expect(collect).toHaveBeenCalledTimes(3)
  } finally {
    await dom.render(null)
    host.close()
    rmSync(dir, { recursive: true })
  }
})

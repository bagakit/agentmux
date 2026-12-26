// @vitest-environment happy-dom
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { createHostContext } from '../../host/src/context/index'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { HumanInbox } from '../src/renderer/src/components/human-context/HumanInbox'
import { FindConversation } from '../src/renderer/src/components/human-context/FindConversation'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const source = { adapterId: 'feishu', accountId: 'ou_self', channelId: 'oc_design' }
const saved: HumanSource = { source, revision: 'saved', enabled: true, retention: 'full', more: false,
  range: null, collectedAt: null, coverage: 'unknown', issue: null }
const open = vi.fn()
const back = vi.fn()
const submit = vi.fn<(request: UserContextParamsMap['context.source']) => Promise<UserContextResultMap['context.source']>>()
const calls: [string, unknown][] = []
const render = (busy = false) => dom.render(<FindConversation collecting={() => busy} onBack={back} onOpen={open} />)

beforeEach(() => {
  open.mockClear()
  back.mockClear()
  submit.mockReset().mockResolvedValue(saved)
  calls.length = 0
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(
    method: M, input: UserContextParamsMap[M]
  ): Promise<UserContextResultMap[M]> => {
    calls.push([method, input])
    let result: unknown
    if (method === 'context.accounts') result = { ...input, accountIds: [], custom: false, hasDefault: true }
    else if (method === 'context.account') result = { adapterId: source.adapterId, accountId: source.accountId }
    else if (method === 'context.connectors') result = { connectors: [
      { adapterId: source.adapterId, identity: 'human', capabilities: ['account', 'discover', 'search-groups', 'history'] }
    ] }
    else if (method === 'context.discover') result = { adapterId: source.adapterId, accountId: source.accountId,
      conversations: [{ channelId: source.channelId, name: 'Design review' }], next: null }
    else if (method === 'context.source') result = await submit(input as UserContextParamsMap['context.source'])
    else if (method === 'context.sources') result = { sources: [], next: null }
    else if (method === 'context.history') result = { source, events: [], next: null }
    else if (method === 'context.collect') result = { ...saved, page: { received: 0, written: 0 } }
    else throw Error('Unexpected operation ' + method)
    return result as UserContextResultMap[M]
  })
})

async function click(label: string) {
  const button = [...dom.container.querySelectorAll('button')].find(node => node.textContent === label)
  if (!button) throw Error('Missing button ' + label)
  await act(async () => button.click())
}
async function type(selector: string, value: string) {
  const field = dom.container.querySelector<HTMLInputElement>(selector)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function verify() {
  await render()
  await dom.click('[data-connector-instance="feishu:file"]')
  expect(calls.every(([method]) => method === 'context.accounts')).toBe(true)
  await click('Check account')
}
async function select() {
  await verify()
  await click('Browse conversations')
  await dom.click('[role=option]')
}

it('hands automatic collection of the selected private chat to the Host without a duplicate import', async () => {
  await verify()
  await click('Search groups')
  await type('[role=combobox]', 'Design')
  expect(calls.some(([method]) => method === 'context.discover')).toBe(false)
  await click('Search')
  expect(calls.at(-1)).toEqual(['context.discover', { adapterId: source.adapterId, accountId: source.accountId, groupQuery: 'Design' }])
  await dom.click('[role=option]')
  expect(submit).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[data-option=full]')?.getAttribute('aria-checked')).toBe('true')
  expect(dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('background')
  expect(dom.container.querySelector('[aria-label="First collection"]')).toBeNull()
  submit.mockResolvedValue({ ...saved, continuous: true })
  await click('Save and collect')
  expect(submit.mock.calls).toEqual([[{
    source, displayName: 'Design review', enabled: true, continuous: true, createOnly: true, retention: 'full'
  }]])
  expect(open.mock.calls).toEqual([[{ ...saved, continuous: true }, 'scheduled']])
  expect(calls.map(([method]) => method).filter(method => method !== 'context.accounts')).toEqual([
    'context.account', 'context.connectors', 'context.discover', 'context.source'
  ])
})

async function schedule(value: string) {
  const select = dom.container.querySelector<HTMLSelectElement>('.source-policy select')!
  await act(async () => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

it.each(['automatic', 'manual', 'recent', 'unconfirmed'] as const)('offers a %s import from Find without reconfiguring the account', async mode => {
  await render()
  await dom.click('[data-connector-instance="feishu:file"]')
  const { adapterId, accountId } = source
  const capabilities: UserContextResultMap['context.connectors']['connectors'][number]['capabilities'] =
    mode === 'unconfirmed' ? [] : ['history', 'on-demand', 'scheduled-history', 'all-history']
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ adapterId, accountId })
    .mockResolvedValueOnce({ connectors: [{ adapterId, identity: 'human', capabilities }] })
  await click('Check account')
  expect(api.userContext.call).toHaveBeenCalledWith('context.connectors', { acceptCapabilities: ['scheduled-history', 'all-history'] })
  await click('Enter ID')
  await type('[aria-label="Conversation ID"]', source.channelId)
  if (mode === 'unconfirmed') {
    expect(dom.container.querySelector('.source-policy__timing')?.textContent).toContain('Automatic checks are unconfirmed')
    expect(dom.container.querySelector('[aria-label="First collection"]')).toBeNull()
    expect(dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('on')
  } else {
    expect(dom.container.querySelector('[data-option=all]')?.getAttribute('aria-checked')).toBe('true')
    if (mode === 'manual') await schedule('on')
    if (mode === 'recent') await dom.click('[data-option=recent]')
  }
  const continuous = mode === 'automatic' || mode === 'recent'
  submit.mockResolvedValueOnce({ ...saved, continuous })
  await click('Save and collect')
  expect(submit.mock.calls).toEqual([[{
    source, createOnly: true, enabled: true, continuous, retention: 'full',
    ...((mode === 'automatic' || mode === 'manual') && { initialHistory: 'all' })
  }]])
  expect(open.mock.calls).toEqual([[{ ...saved, continuous }, continuous ? 'scheduled' : 'collect']])
})

it('starts fresh after changing account in Find, without carrying over the last manual import choices', async () => {
  await render()
  for (const accountId of [source.accountId, 'ou_new']) {
    await dom.click('[data-connector-instance="feishu:file"]')
    const { adapterId } = source
    vi.mocked(api.userContext.call).mockResolvedValueOnce({ adapterId, accountId })
      .mockResolvedValueOnce({ connectors: [{ adapterId, identity: 'human', capabilities: ['history', 'all-history'] }] })
    await click('Check account')
    expect(dom.container.querySelector('.source-policy')).toBeNull()
    await click('Enter ID')
    await type('[aria-label="Conversation ID"]', source.channelId)
    expect(dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('background')
    expect(dom.container.querySelector('[data-option=all]')?.getAttribute('aria-checked')).toBe('true')
    expect(dom.container.querySelector('[data-option=full]')?.getAttribute('aria-checked')).toBe('true')
    await schedule('on')
    await dom.click('[data-option=recent]')
    await dom.click('[data-option=metadata]')
    await click('Change account')
  }
  expect(submit).not.toHaveBeenCalled()
})

it('hands the first all-history read to the original Host exactly once and resumes incrementally', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'human-inbox-checks-'))
  const { adapterId, accountId } = source
  const openLiveWindow = vi.fn(() => 'all-pages')
  const past = { id: 'early', at: Date.now() - 60 * 86400000, senderId: 'member', kind: 'text' as const, text: 'Earlier note' }
  const collect = vi.fn(async (_: typeof source, cursor: string | null) => ({
    events: cursor === 'all-pages' ? [past] : [], more: false, cursor: cursor === 'all-pages' ? 'incremental' : 'next'
  }))
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const host = createHostContext({
    path: join(dir, 'context.sqlite'), configurationPath: join(dir, 'config.json'),
    channels: [{ adapterId, account: async () => accountId, collect, openLiveWindow,
      capabilities: ['account', 'history', 'on-demand', 'scheduled-history', 'all-history'],
      accounts: async () => ({ adapterId, accountIds: [], custom: false, hasDefault: true }) }],
    agentAudience: async () => { throw Error('Unexpected Mote access') },
    main: { readCurrentMoteMain: async () => { throw Error('Unexpected Main read') }, assertCurrent: async () => {} }
  })
  const person = { assertCurrent: async () => {} }
  try {
    const rpc = vi.mocked(api.userContext.call)
    rpc.mockImplementation((method, input) => host.owner.call(method, input, person))
    await dom.render(<HumanInbox />)
    await click('Find a conversation')
    await dom.click('[data-connector-instance="feishu:file"]')
    await click('Check account')
    await click('Enter ID')
    await type('[aria-label="Conversation ID"]', source.channelId)
    expect(collect).not.toHaveBeenCalled()
    await click('Save and collect')
    expect(openLiveWindow).toHaveBeenCalledExactlyOnceWith(source, 0)
    expect(collect).not.toHaveBeenCalled()
    expect(dom.container.textContent).toContain('This Host will collect messages automatically.')
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(collect.mock.calls.map(call => call[1])).toEqual(['all-pages'])
    expect((await host.owner.call('context.history', { source }, person)).events).toMatchObject([{ text: past.text }])
    await act(async () => { await vi.advanceTimersByTimeAsync(60000) })
    expect(collect.mock.calls.map(call => call[1])).toEqual(['all-pages', 'incremental'])
    expect(rpc.mock.calls.some(([method]) => method === 'context.collect' || method === 'context.subscribe')).toBe(false)
  } finally {
    await dom.render(null)
    host.close()
    vi.useRealTimers()
    rmSync(dir, { recursive: true })
  }
})

it('does not race the Host after losing the receipt for an automatic creation', async () => {
  const original = { ...saved, continuous: true }
  submit.mockRejectedValueOnce(new Error('Reply lost')).mockResolvedValue({ ...original, existing: true })
  await select()
  await click('Save and collect')
  expect(open).not.toHaveBeenCalled()
  await click('Save and collect')
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0])
  expect(open.mock.calls).toEqual([[original, 'read']])
  await schedule('on')
  await click('Save and collect')
  expect(open.mock.calls.at(-1)).toEqual([original, 'collect'])
})

it('fills the selected name for a paused source without changing its stored policy or scheduling a collection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'human-inbox-'))
  const host = createHostContext({
    path: join(dir, 'context.sqlite'), configurationPath: join(dir, 'config.json'),
    channels: [{ adapterId: source.adapterId, account: async () => source.accountId,
      collect: async () => { throw Error('Unexpected platform read') } }],
    agentAudience: async () => { throw Error('Unexpected Mote access') },
    main: { readCurrentMoteMain: async () => { throw Error('Unexpected Main read') }, assertCurrent: async () => {} }
  })
  const person = { assertCurrent: async () => {} }
  try {
    const existing = await host.owner.call('context.source', { source, enabled: false, retention: 'full' }, person)
    submit.mockImplementation(request => host.owner.call('context.source', request, person))
    await select()
    await click('Save and collect')
    const named = { ...existing, displayName: 'Design review' }
    expect(open.mock.calls).toEqual([[named, 'read']])
    expect((await host.owner.call('context.sources', { source }, person)).sources).toEqual([named])
    expect(calls.some(([method]) => method === 'context.collect')).toBe(false)
  } finally {
    host.close()
    rmSync(dir, { recursive: true })
  }
})

it('never downgrades an existing full conversation or starts collection under a different policy', async () => {
  submit.mockResolvedValue({ ...saved, existing: true })
  await select()
  await click('Details only')
  await click('Save and collect')
  expect(open.mock.calls).toEqual([[saved, 'read']])
})

it('keeps the pending dates when reopening an existing full conversation', async () => {
  const item = { ...saved, coverage: 'partial' as const, range: { from: 1, to: 2 } }
  submit.mockResolvedValue({ ...item, existing: true })
  await select()
  await click('Save and collect')
  expect(open.mock.calls).toEqual([[item, 'read']])
})

it('opens review for an existing details-only chat and waits for confirmation before enabling text or importing', async () => {
  submit.mockResolvedValueOnce({ ...saved, existing: true, retention: 'metadata', revision: 'old' })
    .mockResolvedValueOnce({ ...saved, revision: 'enabled' })
  await dom.render(<HumanInbox />)
  await click('Find a conversation')
  await dom.click('[data-connector-instance="feishu:file"]')
  await click('Check account')
  await click('Browse conversations')
  await dom.click('[role=option]')
  await click('Save and collect')
  expect(dom.container.querySelector('.hi-import')?.textContent).toContain('Enable full messages and import')
  expect(submit).toHaveBeenCalledOnce()
  expect(calls.some(([method]) => method === 'context.collect')).toBe(false)
  await click('Last 30 days')
  await click('Enable full messages and import')
  expect(submit).toHaveBeenLastCalledWith({ source, enabled: true, retention: 'full', expectedRevision: 'old' })
  expect(calls.filter(([method]) => method === 'context.collect')).toEqual([
    ['context.collect', { source, expectedRevision: 'enabled', range: expect.any(Object) }]
  ])
})

it('keeps the exact ID and metadata choice after a failed save, and clears the chat on account change', async () => {
  submit.mockRejectedValueOnce(new Error('Storage busy')).mockResolvedValue({ ...saved, retention: 'metadata' })
  await verify()
  await click('Enter ID')
  await type('[aria-label="Conversation ID"]', 'oc_design')
  await schedule('on')
  await click('Details only')
  await click('Save and collect')
  expect(dom.container.textContent).toContain('Storage busy')
  expect(open).not.toHaveBeenCalled()
  await click('Save and collect')
  expect(submit.mock.calls[0]).toEqual(submit.mock.calls[1])
  expect(submit.mock.calls[0]).toEqual([{ source, enabled: true, continuous: false, createOnly: true, retention: 'metadata' }])
  expect(open).toHaveBeenCalledWith({ ...saved, retention: 'metadata' }, 'collect')
  await click('Change account')
  expect(dom.container.textContent).not.toContain('Save and collect')
  await click('Back to messages')
  expect(back).toHaveBeenCalledOnce()
})

it('does not reopen or collect a late receipt after leaving the reader', async () => {
  let finish!: (item: HumanSource) => void
  submit.mockReturnValue(new Promise(resolve => { finish = resolve }))
  await select()
  await render(true)
  await click('Collecting…')
  expect(submit).not.toHaveBeenCalled()
  await render()
  const trigger = dom.container.querySelector<HTMLButtonElement>('.inbox-find__save .primary-button')!
  await act(async () => { trigger.click(); trigger.click() })
  expect(trigger.disabled).toBe(true)
  expect(submit).toHaveBeenCalledOnce()
  await dom.render(null)
  await act(async () => finish(saved))
  expect(open).not.toHaveBeenCalled()
})

it('opens the newest messages in a real local archive after collecting older pages last', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'human-inbox-order-'))
  const event = (n: number) => ({ id: 'm-' + n, at: n * 1000, text: 'Delivery note ' + n, senderId: 'member', kind: 'text' as const })
  let pages = 0
  const read = vi.fn(async () => {
    const first = ++pages === 1
    const events = Array.from({ length: first ? 10 : 30 }, (_, i) => event((first ? 31 : 1) + i))
    return { events, cursor: first ? 'older' : 'end', more: first }
  })
  const host = createHostContext({
    path: join(dir, 'context.sqlite'), configurationPath: join(dir, 'config.json'),
    channels: [{ adapterId: source.adapterId, account: async () => source.accountId, collect: read }],
    agentAudience: async () => { throw Error('Unexpected Mote access') },
    main: { readCurrentMoteMain: async () => { throw Error('Unexpected Main read') }, assertCurrent: async () => {} }
  })
  const person = { assertCurrent: async () => {} }
  try {
    await host.owner.call('context.source', { source, enabled: true, retention: 'full', displayName: 'Archive' }, person)
    vi.mocked(api.userContext.call).mockImplementation((method, input) => host.owner.call(method, input, person))
    await dom.render(<HumanInbox />)
    await dom.click('.hi-row')
    expect(read).not.toHaveBeenCalled()
    await click('Collect now')
    expect(read).toHaveBeenCalledTimes(2)
    expect(dom.container.querySelector('.hi-row')?.textContent).toContain('Delivery note 40')
    const messages = () => Array.from(dom.container.querySelectorAll('.hi-log [data-message-id]'), row => row.getAttribute('data-message-id'))
    expect(messages()).toEqual(Array.from({ length: 20 }, (_, i) => 'm-' + (21 + i)))
    await click('Earlier messages')
    expect(messages()).toEqual(Array.from({ length: 40 }, (_, i) => 'm-' + (1 + i)))
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    host.close()
    rmSync(dir, { recursive: true })
  }
})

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

it('searches the verified account on demand and hands one private on-demand source to the reader', async () => {
  await verify()
  await click('Search groups')
  await type('[role=combobox]', 'Design')
  expect(calls.some(([method]) => method === 'context.discover')).toBe(false)
  await click('Search')
  expect(calls.at(-1)).toEqual(['context.discover', { adapterId: source.adapterId, accountId: source.accountId, groupQuery: 'Design' }])
  await dom.click('[role=option]')
  expect(submit).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('Keep message text')
  await click('Save and collect')
  expect(submit.mock.calls).toEqual([[{
    source, displayName: 'Design review', enabled: true, continuous: false, createOnly: true, retention: 'full'
  }]])
  expect(open.mock.calls).toEqual([[saved, 'collect']])
  expect(calls.map(([method]) => method).filter(method => method !== 'context.accounts')).toEqual([
    'context.account', 'context.connectors', 'context.discover', 'context.source'
  ])
})

it('opens a previously paused source without changing its stored policy or scheduling a collection', async () => {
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
    expect(open.mock.calls).toEqual([[existing, 'read']])
    expect((await host.owner.call('context.sources', { source }, person)).sources).toEqual([existing])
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

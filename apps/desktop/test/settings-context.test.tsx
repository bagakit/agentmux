// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { ContextHomeProvider } from '../src/renderer/src/components/settings/context/ContextHome'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ContextSubscription, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { contextAccessSettingsModule, contextSubscriptionsSettingsModule } from '../src/renderer/src/components/settings/modules/context'
import { composerDOM } from './helpers/composer-dom-fixture'
import { moteConfig, moteTopics, scratchWorkspace } from './fixtures/mote-workface'

function deferred<T>() {
  let resolve!: (result: T) => void, reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const dom = composerDOM()
const render = (element: ReactNode) => dom.render(<ContextHomeProvider>{element}</ContextHomeProvider>)
const props = { active: true, config: moteConfig, onClose() {}, onNavigate: vi.fn() }
const { Pane: Access } = contextAccessSettingsModule, { Pane: Subscriptions } = contextSubscriptionsSettingsModule
const account = { adapterId: 'feishu', accountId: 'ou_original' }
const source = { ...account, channelId: 'oc_selected' }
const slack = { adapterId: 'slack', accountId: 'T12345:U54321', channelId: 'CABCDEF' }
const original = { id: 'msg01', kind: 'text' as const, at: 3200, senderId: 'U1234', text: '<em>Private original</em>' }
const calls: [string, unknown][] = []
let fixtures: (target: ContextSubscription['target'], after?: string) => ContextSubscription[]
function directory(count: number, archived = false) {
  useAppStore.setState({ config: moteConfig, refreshScratchTopics: vi.fn(), scratchTopicSnapshots: {
    [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), topics: moteTopics.slice(0,count).map((topic,index) => archived && index === 1 ?
      { ...topic, moteArchive: { state: 'archived' as const, version: 'original' } } : topic),
      revision: 1, error: null, reading: false }
  } })
}
function row(target: ContextSubscription['target']): ContextSubscription {
  return { source, target, userId: 'local', subscriptionId: 'first', active: true, pending: true,
    collectedAt: null, reviewed: 41, more: true, issue: null }
}
async function click(text: string, root: Element = dom.container) {
  const button = [...root.querySelectorAll('button')].find(node => node.textContent === text)
  if (!button) throw new Error('Missing ' + text + ' in ' + dom.container.textContent)
  await act(async () => button.click())
}
async function type(value: string, input: HTMLInputElement | HTMLTextAreaElement = dom.container.querySelector('[aria-label="Conversation ID"]')!) {
  await act(async () => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function choose(label: string, value: string) {
  const node = dom.container.querySelector<HTMLSelectElement>('select[aria-label="' + label + '"]')!
  await act(async () => { node.value = value; node.dispatchEvent(new Event('change', { bubbles: true })) })
}
async function select(index: number) {
  const el = dom.container.querySelector('select')!
  await act(async () => { el.selectedIndex = index; el.dispatchEvent(new Event('change', { bubbles: true })) })
}
beforeEach(() => {
  directory(1)
  calls.length = 0
  fixtures = (target, after) => after ? [] : [row(target)]
  let granted: ContextSubscription | undefined
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(
    method: M, input: UserContextParamsMap[M]): Promise<UserContextResultMap[M]> => {
    calls.push([method, input])
    let result: unknown
    if (method === 'context.connectors') result = { connectors: [
      { adapterId: 'feishu', identity: 'human', capabilities: ['send', 'account', 'history', 'range'] },
      { adapterId: 'slack', identity: 'human', capabilities: ['account', 'history', 'range'] },
      { adapterId: 'slack', identity: 'agent', capabilities: ['send'] }
    ] }
    else if (method === 'context.account' && 'adapterId' in input) result = input.adapterId === 'slack'
      ? { adapterId: 'slack', accountId: slack.accountId } : account
    else if (method === 'context.ls' && 'target' in input) result = {
      subscriptions: granted ? (granted.active ? [granted] : []) : fixtures(input.target, 'after' in input ? input.after : undefined),
      next: 'after' in input ? null : 'after-first'
    }
    else if (method === 'context.subscribe' && 'userId' in input) result = granted = { ...row(input.target), ...input }
    else if (method === 'context.revoke' && granted) result = granted = { ...granted, active: false }
    else if (method === 'context.sync') result = row((calls[0]![1] as UserContextParamsMap['context.ls']).target)
    else if (method === 'context.events') result = {
      subscription: fixtures((calls[0]![1] as UserContextParamsMap['context.ls']).target)[1],
      events: [{ ...original, text: 'Preview', sequence: 19, truncated: true },
        { ...original, text: '', sequence: 20, truncated: false, deleted: true },
        { ...original, text: '', sequence: 21, truncated: false, retained: 'metadata' }], next: null
    }
    else if (method === 'context.read') result = { ...input, source: slack, event: original }
    else if (method === 'context.disclose' || method === 'context.approve')
      result = { ...input, status: method === 'context.disclose' ? 'disclosed' : 'approved', messageId: null }
    else throw new Error('Unexpected operation ' + method)
    return result as UserContextResultMap[M]
  })
})

it('requires verified user and explicit chat, reads the original grant back and confirms revocation', async () => {
  await render(<Access {...props} />)
  expect(dom.container.querySelector('[aria-label="Conversation ID"]')).toBeNull()
  expect(calls.map(([method]) => method)).toEqual(['context.ls', 'context.connectors'])
  const target = (calls[0]![1] as UserContextParamsMap['context.ls']).target
  await click('Check account')
  await type('ou_wrong')
  expect(dom.container.querySelector<HTMLButtonElement>('fieldset .primary-button')!.disabled).toBe(true)
  await type('oc_new')
  await click('Grant read access')
  const grant = calls[3]![1] as UserContextParamsMap['context.subscribe']
  expect(calls[3]).toEqual(['context.subscribe', { target, scope: { read: 'metadata' }, userId: 'local', subscriptionId: expect.any(String), source: { ...account, channelId: 'oc_new' } }])
  expect(dom.container.querySelector('li')?.textContent).toContain('oc_new')
  await click('Revoke…')
  await click('Cancel')
  expect(calls).toHaveLength(5)
  await click('Revoke…')
  await click('Revoke access')
  expect(calls.slice(5)).toEqual([['context.revoke', { subscriptionId: grant.subscriptionId }], ['context.ls', { target }]])
  expect(dom.container.textContent).toContain('No conversations shared')
})

it('reads one selected page only, syncs the original source explicitly and keeps the Mote review position independent', async () => {
  await render(<Subscriptions {...props} />)
  expect(calls).toHaveLength(1)
  await click('Sync next page')
  expect(calls[1]).toEqual(['context.sync', { subscriptionId: 'first' }])
  await click('Next page')
  expect(calls[3]).toEqual(['context.ls', { ...(calls[0]![1] as object), after: 'after-first' }])
  expect(dom.container.textContent).toContain('No more conversations')
  await click('First page')
  expect(dom.container.textContent).toContain('Reviewed through #41')
  expect(dom.container.textContent).toContain('Unread messages')
  expect(dom.container.textContent).toContain('Sync next page')
  expect(calls.map(([name]) => name)).toEqual(['context.ls','context.sync','context.ls','context.ls','context.ls'])
})

it('does not scan all Motes or replace the selected Home with a delayed response', async () => {
  directory(3)
  await render(<Subscriptions {...props} />)
  expect(calls).toEqual([])
  const waiting = deferred<UserContextResultMap['context.ls']>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(waiting.promise)
  await select(1)
  await select(2)
  expect(calls).toHaveLength(1)
  const first = vi.mocked(api.userContext.call).mock.calls[0]![1] as UserContextParamsMap['context.ls']
  expect(calls[0]![1]).not.toEqual(first)
  await act(async () => { waiting.resolve({ subscriptions: [{ ...row(first.target), source: { ...source, channelId: 'oc_wrong' } }], next: null }) })
  expect(dom.container.textContent).toContain('oc_selected')
  expect(dom.container.textContent).not.toContain('oc_wrong')
})

it('clears the chat draft on a change of verified user and keeps retries bound to the original request', async () => {
  await render(<Access {...props} />)
  await click('Check account')
  await type('oc_private')
  const subscribe = vi.mocked(api.userContext.call)
  subscribe.mockRejectedValueOnce(new Error('Confirmation unavailable'))
  await click('Grant read access')
  const request = subscribe.mock.calls.at(-1)![1]
  subscribe.mockRejectedValueOnce(new Error('Confirmation unavailable'))
  await click('Grant read access')
  expect(subscribe.mock.calls.at(-1)![1]).toEqual(request)
  subscribe.mockResolvedValueOnce({ ...account, accountId: 'ou_new' })
  await click('Check again')
  expect(dom.container.textContent).toContain('ou_new')
  expect(dom.container.querySelector('[role=alert]')).toBeNull()
  expect(dom.container.querySelector<HTMLInputElement>('fieldset input')!.value).toBe('')
  expect(dom.container.querySelector<HTMLButtonElement>('fieldset .primary-button')!.disabled).toBe(true)
})

it('returns from Subscriptions to the same Mote, even when Access kept another mounted pane', async () => {
  directory(2)
  await dom.render(<SettingsPanel initialSection="context-access" onClose={() => {}} />)
  await select(1)
  await click('Check account')
  await type('oc_first')
  await dom.click('nav [data-settings-target="context-subscriptions"]')
  const chooser = dom.container.querySelector<HTMLSelectElement>('[data-settings-pane=context-subscriptions] select')!
  expect(chooser.selectedIndex).toBe(1)
  await act(async () => { chooser.selectedIndex = 2; chooser.dispatchEvent(new Event('change', { bubbles: true })) })
  const second = calls.at(-1)
  expect(second?.[1]).not.toEqual(calls[0]![1])
  await dom.click('[data-settings-pane=context-subscriptions] .context-settings > div:last-child button')
  expect(calls.filter(([method]) => method === 'context.ls').at(-1)).toEqual(second)
  const pane = dom.container.querySelector('[data-settings-pane=context-access]:not([hidden])')!
  expect(pane.querySelector('select')?.selectedIndex).toBe(2)
  expect(pane.querySelector('[aria-label="Conversation ID"]')).toBeNull()
  expect(pane.textContent).not.toContain('["local"')
})

it('keeps existing permissions visible for an archived Mote without offering a new grant', async () => {
  directory(2)
  await render(<Access {...props} />)
  await select(2)
  expect(dom.container.textContent).toContain('Check account')
  await act(async () => directory(2, true))
  expect(dom.container.textContent).toContain('Archived Mote')
  expect(dom.container.textContent).not.toContain('Check account')
  expect(dom.container.textContent).toContain('Revoke…')
  expect(dom.container.textContent).not.toContain('Message approval')
  expect(calls.map(([method]) => method)).toEqual(['context.ls', 'context.connectors'])
})

it('retains an in-flight sync failure on its original source and can retry after it settles', async () => {
  await render(<Subscriptions {...props} />)
  const pending = deferred<ContextSubscription>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(pending.promise)
  await click('Sync next page')
  for (const text of ['Refresh', 'Next page']) {
    const button = [...dom.container.querySelectorAll('button')].find(node => node.textContent === text)!
    expect(button.disabled).toBe(true)
  }
  await act(async () => pending.reject(new Error('Account changed')))
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('oc_selected · Account changed')
  await click('Sync next page')
  expect(calls.at(-2)).toEqual(['context.sync', { subscriptionId: 'first' }])
  expect(dom.container.querySelector('[role=alert]')).toBeNull()
})

it('a late observation cannot replace a newer refresh for the same Home', async () => {
  const old = deferred<UserContextResultMap['context.ls']>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(old.promise)
  await render(<Subscriptions {...props} />)
  await click('Refresh')
  expect(dom.container.textContent).toContain('oc_selected')
  await act(async () => old.resolve({ subscriptions: [], next: null }))
  expect(dom.container.textContent).toContain('oc_selected')
})

it('limits Slack access to the chosen level and a complete half-open personal archive range', async () => {
  await render(<Access {...props} />)
  await choose('Human connector', 'slack')
  await click('Check account')
  await type('oc_other')
  await click('Grant read access')
  await type(' ' + slack.channelId + ' ')
  await choose('Reading level', 'summary')
  await choose('History access', 'range')
  const [from, to] = dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  const minute = (day: number, hour: number, minutes = 0) =>
    new Date(Date.UTC(new Date().getFullYear(), 0, day, hour, minutes)).toISOString().slice(0, 16)
  const start = minute(1, 9), end = minute(2, 10, 15)
  await type(start, from!)
  await type(start, to!)
  await click('Grant read access')
  expect(calls.map(([method]) => method)).toEqual(['context.ls', 'context.connectors', 'context.account'])
  expect(dom.container.textContent).toContain('Includes personal archives')
  await type(end, to!)
  await click('Grant read access')
  expect(calls[3]).toEqual(['context.subscribe', {
    userId: 'local', target: (calls[0]![1] as UserContextParamsMap['context.ls']).target,
    source: slack, subscriptionId: expect.any(String), scope: { read: 'summary', range: { from: Date.parse(start), to: Date.parse(end) } }
  }])
  expect(dom.container.querySelector('[data-subscription]')?.textContent).toContain('Text previews · History only')
  expect(dom.container.textContent).not.toContain('Message approval')
  expect(dom.container.textContent).not.toContain('Sync now')
})

function twoConversations(target: ContextSubscription['target']): ContextSubscription[] {
  return [
    { ...row(target), issue: 'Continuation unconfirmed' },
    { ...row(target), source: slack, subscriptionId: 'second', scope: { read: 'full', range: { from: 2100, to: 4800 } }, more: false },
    { ...row(target), source: { ...slack, channelId: 'GSECOND' }, subscriptionId: 'summaries', scope: { read: 'summary' } }
  ]
}

it('offers recovery only for the live subscription and keeps unread history separate from sync', async () => {
  fixtures = twoConversations
  await render(<Subscriptions {...props} />)
  const archive = dom.container.querySelector('[data-subscription=second]')!
  expect(archive.textContent).toContain('Full messages · History only')
  expect(archive.textContent).toContain('Unread messages')
  expect(archive.querySelector('button')).toBeNull()
  expect(dom.container.textContent).toContain('Continuation unconfirmed')
  await click('Restart this window')
  expect(calls.map(([method]) => method)).toEqual(['context.ls', 'context.sync', 'context.ls'])
  expect(calls[1]).toEqual(['context.sync', { subscriptionId: 'first', restartWindow: true }])
})

const exact = '  Prepared text\nSecond line  '
async function enterDraft() {
  await type(exact, dom.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Exact message"]')!)
}

it('discloses an explicitly read full original before approving the same exact message without a send', async () => {
  fixtures = twoConversations
  await render(<Access {...props} />)
  expect(dom.container.querySelector('[data-subscription=second]')?.textContent).not.toContain('Message approval')
  await click('Message approval')
  const options = dom.container.querySelectorAll<HTMLOptionElement>('select[aria-label="Message source"] option')
  expect([...options].map(option => option.value)).toEqual(['', 'second'])
  await choose('Message source', 'second')
  expect(calls.map(([method]) => method)).toEqual(['context.ls', 'context.connectors'])
  expect(dom.container.querySelector('textarea')).toBeNull()
  await click('Browse messages')
  expect(calls[2]).toEqual(['context.events', { subscriptionId: 'second', after: 0 }])
  expect(dom.container.querySelectorAll('[data-original]')).toHaveLength(1)
  expect(dom.container.textContent).not.toContain(original.text)
  await dom.click('[data-original="19"]')
  expect(calls[3]).toEqual(['context.read', { subscriptionId: 'second', sequence: 19 }])
  expect(dom.container.textContent).toContain(original.text)
  expect(dom.container.querySelector('.context-message em')).toBeNull()
  expect(dom.container.querySelector('textarea')!.value).toBe('')
  await enterDraft()
  expect(dom.container.textContent).not.toContain('Approve this message')
  await click('Allow disclosure')
  const input = { source, subscriptionId: 'first', operationId: expect.any(String), text: exact, origin: { subscriptionId: 'second', sequence: 19 } }
  expect(calls[4]).toEqual(['context.disclose', input])
  expect(calls).toHaveLength(5)
  expect(dom.container.querySelector('.context-exact-message')?.textContent).toBe(exact)
  expect(dom.container.querySelector('textarea')).toBeNull()
  await click('Approve this message')
  expect(calls[5]).toEqual(['context.approve', calls[4]![1]])
  expect(dom.container.textContent).toContain('Approved for one send')
  expect(dom.container.textContent).not.toContain('Approve this message')
  expect(calls).toHaveLength(6)
  expect(dom.container.querySelectorAll('.context-lookup option:not([value=""])')).toHaveLength(1)
})

it('preserves the original standalone request after a missing reply and never repeats an uncertain send', async () => {
  await render(<Access {...props} />)
  await click('Message approval')
  await enterDraft()
  const mock = vi.mocked(api.userContext.call)
  mock.mockRejectedValueOnce(new Error('Reply missing'))
  await click('Approve this message')
  const request = mock.mock.calls.at(-1)![1] as UserContextParamsMap['context.approve']
  expect(request).toEqual({ source, subscriptionId: 'first', operationId: expect.any(String), text: exact })
  expect(dom.container.textContent).toContain('Reply missing')
  expect(dom.container.querySelector('textarea')).toBeNull()
  mock.mockRejectedValueOnce(new Error('Still missing'))
  await click('Approve this message')
  expect(mock.mock.calls.at(-1)).toEqual(['context.approve', request])
  mock.mockResolvedValueOnce({ ...request, status: 'unknown', messageId: null })
  await click('Check receipt')
  expect(mock.mock.calls.at(-1)).toEqual(['context.inspect', { subscriptionId: 'first', operationId: request.operationId }])
  expect(dom.container.querySelectorAll('.context-lookup option:not([value=""])')).toHaveLength(1)
  expect(dom.container.textContent).toContain('Delivery unknown')
  expect(dom.container.textContent).not.toContain('Approve this message')
  expect(mock.mock.calls.map(([name]) => name)).toEqual([
    'context.ls', 'context.connectors', 'context.approve', 'context.approve', 'context.inspect'
  ])
})

it('inspects the exact receipt even when its Home and grant are gone', async () => {
  useAppStore.setState({ config: { ...moteConfig, workspaces: [] }, sessions: [], scratchTopicSnapshots: {} })
  await render(<Access {...props} />)
  expect(calls).toHaveLength(0)
  await dom.click('summary')
  const [id, operation] = dom.container.querySelectorAll<HTMLInputElement>('details input')
  const request = { subscriptionId: ' prior-grant', operationId: 'prior-op ' }
  await type(request.subscriptionId, id!)
  await type(request.operationId, operation!)
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ ...request, source, text: exact, messageId: null, status: 'revoked' })
  await click('Look up receipt')
  expect(vi.mocked(api.userContext.call).mock.calls).toEqual([['context.inspect', request]])
  expect(dom.container.textContent).toContain('Permission revoked')
  expect(dom.container.querySelector('.context-exact-message')?.textContent).toBe(exact)
  await type('other-op', operation!)
  expect(dom.container.textContent).not.toContain(exact)
})

it('pages other grants on demand without silently reading or reusing another conversation’s original', async () => {
  fixtures = (target, after) => after ? twoConversations(target).slice(1) : [row(target)]
  await render(<Access {...props} />)
  await click('Message approval')
  await click('More sources')
  expect(calls[2]).toEqual(['context.ls', { ...(calls[0]![1] as object), after: 'after-first' }])
  await choose('Message source', 'second')
  await click('Browse messages')
  const read = deferred<UserContextResultMap['context.read']>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(read.promise)
  await dom.click('[data-original="19"]')
  await choose('Message source', '')
  await act(async () => { read.resolve({ source: slack, event: original, subscriptionId: 'second', sequence: 19 }) })
  expect(dom.container.textContent).not.toContain(original.text)
  expect(dom.container.textContent).not.toContain('Allow disclosure')
  expect(dom.container.querySelector('textarea')!.value).toBe('')
})

it('keeps a late approval bound to its original destination and lookup after changing conversations', async () => {
  const other = { ...account, channelId: 'oc_other' }
  fixtures = target => [row(target), { ...row(target), subscriptionId: 'other', source: other }]
  await render(<Access {...props} />)
  await click('Message approval', dom.container.querySelector('[data-subscription=first]')!)
  await enterDraft()
  const pending = deferred<UserContextResultMap['context.approve']>()
  const mock = vi.mocked(api.userContext.call)
  mock.mockReturnValueOnce(pending.promise)
  await click('Approve this message')
  const request = mock.mock.calls.at(-1)![1] as UserContextParamsMap['context.approve']
  expect(request).toEqual({ subscriptionId: 'first', operationId: expect.any(String), text: exact, source })
  await click('Message approval', dom.container.querySelector('[data-subscription=other]')!)
  await act(async () => pending.resolve({ ...request, messageId: null, status: 'approved' }))
  expect(dom.container.querySelector('textarea')!.value).toBe('')
  expect(dom.container.textContent).not.toContain('Approved for one send')
  await dom.click('summary')
  mock.mockResolvedValueOnce({ ...request, messageId: 'original-message', status: 'sent' })
  await click('Look up receipt')
  expect(mock.mock.calls.at(-1)).toEqual(['context.inspect', { subscriptionId: 'first', operationId: request.operationId }])
  expect(dom.container.querySelector('details')?.textContent).toContain('original-message')
  await enterDraft()
  await click('Approve this message')
  expect(mock.mock.calls.at(-1)).toEqual(['context.approve', {
    source: other, subscriptionId: 'other', text: exact, operationId: expect.not.stringMatching(request.operationId)
  }])
})

it('recovers the first unconfirmed operation after a second destination was approved in the same Settings session', async () => {
  const other = { ...account, channelId: 'oc_other' }
  fixtures = target => [row(target), { ...row(target), subscriptionId: 'other', source: other }]
  await dom.render(<SettingsPanel initialSection="context-access" onClose={() => {}} />)
  await click('Message approval', dom.container.querySelector('[data-subscription=first]')!)
  await enterDraft()
  const pending = deferred<UserContextResultMap['context.approve']>()
  const mock = vi.mocked(api.userContext.call)
  mock.mockReturnValueOnce(pending.promise)
  await click('Approve this message')
  const first = mock.mock.calls.at(-1)![1] as UserContextParamsMap['context.approve']

  await click('Message approval', dom.container.querySelector('[data-subscription=other]')!)
  const draft = dom.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Exact message"]')!
  expect(draft.value).toBe('')
  await type('For the other audience', draft)
  await click('Approve this message')
  const second = mock.mock.calls.at(-1)![1] as UserContextParamsMap['context.approve']
  expect(second.subscriptionId).toBe('other')
  expect(second.operationId).not.toBe(first.operationId)
  await act(async () => pending.reject(new Error('Original reply lost')))
  expect(dom.container.querySelector('.context-approval')?.textContent).toContain('For the other audience')
  expect(dom.container.textContent).not.toContain('Original reply lost')
  await dom.click('nav [data-settings-target="context-subscriptions"]')
  await dom.click('nav [data-settings-target="context-access"]')
  await dom.click('.context-lookup summary')
  const options = dom.container.querySelectorAll<HTMLOptionElement>('.context-lookup option')
  expect([...options].map(option => option.value)).toEqual([second.operationId, first.operationId, ''])
  expect(dom.container.querySelector('.context-lookup')?.textContent).not.toContain(exact)
  expect(dom.container.querySelector('.context-lookup')?.textContent).not.toContain(second.text)
  await choose('Operations in this session', first.operationId)
  expect(mock.mock.calls.filter(([method]) => method === 'context.inspect')).toHaveLength(0)
  mock.mockResolvedValueOnce({ ...first, status: 'approved', messageId: null })
  await click('Look up receipt')
  expect(mock.mock.calls.at(-1)).toEqual(['context.inspect', { subscriptionId: 'first', operationId: first.operationId }])
  expect(dom.container.querySelector('.context-lookup .context-exact-message')?.textContent).toBe(exact)
  await choose('Operations in this session', second.operationId)
  expect(dom.container.querySelector('.context-lookup .context-exact-message')).toBeNull()
  mock.mockResolvedValueOnce({ ...second, status: 'sent', messageId: 'second-message' })
  await click('Look up receipt')
  expect(mock.mock.calls.at(-1)).toEqual(['context.inspect', { subscriptionId: 'other', operationId: second.operationId }])
  expect(dom.container.querySelector('.context-lookup .context-exact-message')?.textContent).toBe(second.text)
  expect(mock.mock.calls.filter(([method]) => method === 'context.approve')).toHaveLength(2)
})

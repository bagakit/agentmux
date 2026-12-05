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
import { contextAccessSettingsModule, contextSourcesSettingsModule, contextSubscriptionsSettingsModule,
  humanLarkSettingsModule } from '../src/renderer/src/components/settings/modules/context'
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
const { Pane: Access } = contextAccessSettingsModule, { Pane: Sources } = contextSourcesSettingsModule
const { Pane: Subscriptions } = contextSubscriptionsSettingsModule, { Pane: Lark } = humanLarkSettingsModule
const account = { adapterId: 'feishu', accountId: 'ou_original' }
const source = { ...account, channelId: 'oc_selected' }
const calls: [string, unknown][] = []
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
async function click(text: string) {
  const button = [...dom.container.querySelectorAll('button')].find(node => node.textContent === text)
  if (!button) throw new Error('Missing ' + text + ' in ' + dom.container.textContent)
  await act(async () => button.click())
}
async function type(value: string) {
  const input = dom.container.querySelector('fieldset input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function select(index: number) {
  const el = dom.container.querySelector('select')!
  await act(async () => { el.selectedIndex = index; el.dispatchEvent(new Event('change', { bubbles: true })) })
}
beforeEach(() => {
  directory(1)
  calls.length = 0
  let granted: ContextSubscription | undefined
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(
    method: M, input: UserContextParamsMap[M]): Promise<UserContextResultMap[M]> => {
    calls.push([method, input])
    if (method === 'context.account') return account as UserContextResultMap[M]
    if (method === 'context.ls' && 'target' in input) return {
      subscriptions: 'after' in input ? [] : granted ? (granted.active ? [granted] : []) : [row(input.target)], next: 'after' in input ? null : 'after-first'
    } as UserContextResultMap[M]
    if (method === 'context.subscribe' && 'source' in input) granted = { ...row(input.target), ...input }
    else if (method === 'context.revoke' && granted) granted.active = false
    else if (method === 'context.sync') return row((calls[0]![1] as UserContextParamsMap['context.ls']).target) as UserContextResultMap[M]
    else throw new Error('Unexpected operation ' + method)
    return granted as UserContextResultMap[M]
  })
})

it('only checks the personal account on explicit request and cannot subscribe or sync from the connector', async () => {
  const bot = vi.spyOn(api.connections, 'hostingTarget')
  await render(<Lark {...props} />)
  expect(calls).toEqual([])
  vi.mocked(api.userContext.call).mockRejectedValueOnce(new Error('The credential is missing'))
  await click('Check account')
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('credential')
  await click('Check account')
  expect(dom.container.textContent).toContain(account.accountId)
  await click('Access & Permissions')
  expect(props.onNavigate).toHaveBeenCalledWith('context-access')
  expect(calls).toEqual([['context.account', { adapterId: 'feishu' }]])
  expect(bot).not.toHaveBeenCalled()
})

it('requires verified user and explicit chat, reads the original grant back and confirms revocation', async () => {
  await render(<Access {...props} />)
  expect(dom.container.querySelector('fieldset input')).toBeNull()
  const target = (calls[0]![1] as UserContextParamsMap['context.ls']).target
  await click('Check account')
  await type('ou_wrong')
  expect(dom.container.querySelector<HTMLButtonElement>('fieldset .primary-button')!.disabled).toBe(true)
  await type('oc_new')
  await click('Grant read access')
  const grant = calls[2]![1] as UserContextParamsMap['context.subscribe']
  expect(calls[2]).toEqual(['context.subscribe', { target, userId: 'local', subscriptionId: expect.any(String), source: { ...account, channelId: 'oc_new' } }])
  expect(dom.container.querySelector('li')?.textContent).toContain('oc_new')
  await click('Revoke…')
  await click('Cancel')
  expect(calls).toHaveLength(4)
  await click('Revoke…')
  await click('Revoke access')
  expect(calls.slice(4)).toEqual([['context.revoke', { subscriptionId: grant.subscriptionId }], ['context.ls', { target }]])
  expect(dom.container.textContent).toContain('No chats shared')
})

it('reads one selected page only, syncs the original source explicitly and keeps the Mote review position independent', async () => {
  await render(<Sources {...props} />)
  expect(calls).toHaveLength(1)
  await click('Sync next page')
  expect(calls[1]).toEqual(['context.sync', { subscriptionId: 'first' }])
  await click('Next page')
  expect(calls[3]).toEqual(['context.ls', { ...(calls[0]![1] as object), after: 'after-first' }])
  expect(dom.container.textContent).toContain('No more chats')
  await render(<Subscriptions {...props} />)
  expect(dom.container.textContent).toContain('Reviewed through #41')
  expect(dom.container.textContent).toContain('Unread messages')
  expect(dom.container.textContent).not.toContain('Sync next page')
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

it('returns from Sources to the same Mote, even when Access kept another mounted pane', async () => {
  directory(2)
  await dom.render(<SettingsPanel initialSection="context-access" onClose={() => {}} />)
  await select(1)
  await click('Check account')
  await type('oc_first')
  await dom.click('nav [data-settings-target="context-sources"]')
  const chooser = dom.container.querySelector<HTMLSelectElement>('[data-settings-pane=context-sources] select')!
  expect(chooser.selectedIndex).toBe(1)
  await act(async () => { chooser.selectedIndex = 2; chooser.dispatchEvent(new Event('change', { bubbles: true })) })
  const second = calls.at(-1)
  expect(second?.[1]).not.toEqual(calls[0]![1])
  await dom.click('[data-settings-pane=context-sources] .context-settings > div:last-child button')
  expect(calls.at(-1)).toEqual(second)
  const pane = dom.container.querySelector('[data-settings-pane=context-access]:not([hidden])')!
  expect(pane.querySelector('select')?.selectedIndex).toBe(2)
  expect(pane.querySelector('input')).toBeNull()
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
  expect(calls).toHaveLength(1)
})

it('retains an in-flight sync failure on its original source and can retry after it settles', async () => {
  await render(<Sources {...props} />)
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
  expect(calls[1]).toEqual(['context.sync', { subscriptionId: 'first' }])
  expect(dom.container.querySelector('[role=alert]')).toBeNull()
})

it('a late observation cannot replace a newer refresh for the same Home', async () => {
  const old = deferred<UserContextResultMap['context.ls']>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(old.promise)
  await render(<Sources {...props} />)
  await click('Refresh')
  expect(dom.container.textContent).toContain('oc_selected')
  await act(async () => old.resolve({ subscriptions: [], next: null }))
  expect(dom.container.textContent).toContain('oc_selected')
})

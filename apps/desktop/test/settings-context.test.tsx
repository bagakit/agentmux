// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { contextScopeId } from '@agentmux/core/mote-preferences'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { ContextHomeProvider } from '../src/renderer/src/components/settings/context/ContextHome'
import { beforeEach, expect, it, vi } from 'vitest'
import type {
  AutomationHookMethod, AutomationHookParamsMap, AutomationHookPort, AutomationHookResultMap,
  ContextSubscription, UserContextCaller, UserContextChannel, UserContextParamsMap, UserContextPort, UserContextResultMap
} from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { checkpointSourceSetupDrafts } from '../src/renderer/src/lib/source-setup-draft'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { contextAccessSettingsModule, contextSubscriptionsSettingsModule, contextSharingSettingsModule } from '../src/renderer/src/components/settings/modules/context'
import { composerDOM } from './helpers/composer-dom-fixture'
import { moteConfig, moteTopic, moteTopics, scratchWorkspace } from './fixtures/mote-workface'
import { createHostContext } from '../../host/src/context/index'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

function deferred<T>() {
  let resolve!: (result: T) => void, reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const localMinute = (day: number, hour: number, minutes = 0) =>
  new Date(Date.UTC(new Date().getFullYear(), 0, day, hour, minutes)).toISOString().slice(0, 16)
const dom = composerDOM()
const render = (element: ReactNode) => dom.render(<ContextHomeProvider>{element}</ContextHomeProvider>)
const props = { active: true, config: moteConfig, onClose() {}, onNavigate: vi.fn() }
const { Pane: Sharing } = contextSharingSettingsModule
const { Pane: Access } = contextAccessSettingsModule, { Pane: Subscriptions } = contextSubscriptionsSettingsModule
const profile = { adapterId: 'feishu-cli', accountId: 'feishu:work:cli_demo:ou_person' }
const account = { adapterId: 'feishu', accountId: 'ou_original' }
const source = { ...account, channelId: 'oc_selected' }
const slack = { adapterId: 'slack', accountId: 'T12345:U54321', channelId: 'CABCDEF' }
const original = { id: 'msg01', kind: 'text' as const, at: 3200, senderId: 'U1234', text: '<em>Private original</em>' }
const calls: [string, unknown][] = []
const inventories: string[] = []
async function chooseAccount(adapterId = 'feishu') {
  await dom.click(`[data-connector-instance="${adapterId}:file"]`)
  expect(inventories).toEqual(['feishu-cli', 'feishu', 'slack'])
  await click('Check account')
}
let pendingCatalog: Promise<UserContextResultMap['context.connectors']> | undefined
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
  const disclosure = button.closest('.sharing-tools details:not([open])')
  if (disclosure) await act(async () => disclosure.querySelector('summary')!.click())
  await act(async () => button.click())
}
async function type(value: string, input: HTMLInputElement | HTMLTextAreaElement = dom.container.querySelector('[aria-label="Conversation ID"]')!) {
  await act(async () => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function enterId(value: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await type(value)
    await act(async () => vi.advanceTimersByTimeAsync(500))
  } finally { vi.useRealTimers() }
}
async function choose(label: string, value: string) {
  const node = dom.container.querySelector<HTMLSelectElement>('select[aria-label="' + label + '"]')!
  await act(async () => { node.value = value; node.dispatchEvent(new Event('change', { bubbles: true })) })
}
async function select(index: number) {
  const el = dom.container.querySelector('select')!
  await act(async () => { el.selectedIndex = index; el.dispatchEvent(new Event('change', { bubbles: true })) })
}
function subscriptionChoices(root: Element = dom.container) {
  return [...root.querySelectorAll<HTMLButtonElement>('[aria-label="Local Motes"] button')]
}
const noGrants = () => []

beforeEach(() => {
  directory(1)
  pendingCatalog = undefined
  calls.length = 0
  inventories.length = 0
  fixtures = (target, after) => after ? [] : [row(target)]
  let granted: ContextSubscription | undefined
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(
    method: M, input: UserContextParamsMap[M]): Promise<UserContextResultMap[M]> => {
    if (method === 'context.accounts' && 'adapterId' in input) {
      inventories.push(input.adapterId)
      const cli = input.adapterId === profile.adapterId
      const inventory: UserContextResultMap['context.accounts'] = {
        adapterId: input.adapterId, accountIds: cli ? [profile.accountId] : [], custom: false, hasDefault: !cli
      }
      return inventory as UserContextResultMap[M]
    }
    calls.push([method, input])
    let result: unknown
    if (method === 'context.connectors') result = pendingCatalog ?? { connectors: [
      { adapterId: 'feishu-docx', identity: 'human', capabilities: ['account','document','automation'] },
      { adapterId: profile.adapterId, identity: 'human', capabilities: ['account', 'history', 'range', 'on-demand'] },
      { adapterId: 'feishu', identity: 'human', capabilities: ['send', 'account', 'discover', 'history', 'range', 'automation', 'search-groups', 'search-direct'] },
      { adapterId: 'slack', identity: 'human', capabilities: ['account', 'discover', 'history', 'range', 'automation'] },
      { adapterId: 'slack', identity: 'agent', capabilities: ['send'] }
    ] }
    else if (method === 'context.sharing') result = { items: [], next: null }
    else if (method === 'context.sources') result = { sources: [{
      source, enabled: true, retention: 'metadata', coverage: 'unknown', more: false, range: null,
      revision: 'source-revision', collectedAt: null, issue: null
    }], next: null }
    else if (method === 'context.account' && 'adapterId' in input && input.adapterId === profile.adapterId) result = profile
    else if (method === 'context.account' && 'adapterId' in input) result = input.adapterId === 'slack'
      ? { adapterId: 'slack', accountId: slack.accountId } : account
    else if (method === 'context.ls' && 'target' in input) {
      const subscriptions = granted ? (granted.active ? [granted] : []) : fixtures(input.target, 'after' in input ? input.after : undefined)
      result = { subscriptions, next: fixtures === noGrants || 'after' in input ? null : 'after-first' }
    }
    else if (method === 'context.subscribe' && 'userId' in input) result = granted = { ...row(input.target), ...input }
    else if (method === 'context.revoke' && granted) result = granted = { ...granted, active: false }
    else if (method === 'context.sync') result = row((calls[0]![1] as UserContextParamsMap['context.ls']).target)
    else if (method === 'context.events' && 'subscriptionId' in input) {
      const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
      const subscription = [...fixtures(target), ...fixtures(target, 'after-first')].find(item => item.subscriptionId === input.subscriptionId)
      if (!subscription) throw new Error('No fixture for the requested subscription')
      result = { subscription, events: [{ ...original, text: 'Preview', sequence: 19, truncated: true },
        { ...original, text: '', sequence: 20, truncated: false, deleted: true },
        { ...original, text: '', sequence: 21, truncated: false, retained: 'metadata' }], next: null }
    }
    else if (method === 'context.read') result = { ...input, source: slack, event: original }
    else if (method === 'context.disclose' || method === 'context.approve')
      result = { ...input, status: method === 'context.disclose' ? 'disclosed' : 'approved', messageId: null }
    else throw new Error('Unexpected operation ' + method)
    return result as UserContextResultMap[M]
  })
})

it('shows saved page defaults without a Mote and keeps the confirmed value when an edit fails', async () => {
  directory(0)
  const save = vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  await dom.render(<SettingsPanel initialSection="context-access" onClose={() => {}} />)
  const toggles = () => [...dom.container.querySelectorAll<HTMLInputElement>('[data-settings-field=agent-page] [role=switch]')]
  expect(toggles().map(item => item.checked)).toEqual([true, true, true])
  await act(async () => toggles()[2]!.click())
  expect(toggles().map(item => item.checked)).toEqual([true, true, false])
  expect(useAppStore.getState().config?.humanContext?.agentPage).toEqual({ capture: false })
  save.mockRejectedValueOnce(new Error('Storage unavailable'))
  await act(async () => toggles()[2]!.click())
  expect(toggles()[2]!.checked).toBe(false)
  expect(dom.container.querySelector('[data-settings-field=agent-page] [role=alert]')?.textContent).toContain('Storage unavailable')
  await act(async () => toggles()[2]!.click())
  expect(toggles()[2]!.checked).toBe(true)
  expect(calls.some(([method]) => method === 'context.subscribe')).toBe(false)
})

it('requires verified user and explicit chat, reads the original grant back and confirms revocation', async () => {
  await render(<Access {...props} />)
  expect(dom.container.querySelector('[aria-label="Conversation ID"]')).toBeNull()
  expect(calls.map(([method]) => method)).toEqual(['context.ls', 'context.connectors', 'context.sources'])
  const target = (calls[0]![1] as UserContextParamsMap['context.ls']).target
  await chooseAccount()
  await click('Enter ID')
  await type('ou_wrong')
  expect(dom.container.querySelector<HTMLButtonElement>('fieldset .primary-button')!.disabled).toBe(true)
  await enterId('oc_new')
  await click('Grant read access')
  expect(calls[2]).toEqual(['context.sources', { source }])
  expect(calls[4]).toEqual(['context.sharing', { source: { ...account, channelId: 'oc_new' } }])
  const grant = calls[5]![1] as UserContextParamsMap['context.subscribe']
  expect(calls[5]).toEqual(['context.subscribe', { target, receiving: false, scope: { read: 'metadata' }, userId: 'local', subscriptionId: expect.any(String), source: { ...account, channelId: 'oc_new' } }])
  expect(dom.container.querySelector('li')?.textContent).toContain('oc_new')
  await click('Revoke…')
  await click('Cancel')
  expect(calls).toHaveLength(8)
  await click('Revoke…')
  await click('Revoke access')
  expect(calls.slice(8)).toEqual([['context.revoke', { subscriptionId: grant.subscriptionId }], ['context.ls', { target }]])
  expect(dom.container.textContent).toContain('No sources shared')
})

it('reviews the original grant and returns keyboard focus without revoking or closing Settings', async () => {
  const onClose = vi.fn()
  await dom.render(<SettingsPanel initialSection="context-access" onClose={onClose} />)
  const first = dom.container.querySelector('[data-subscription=first]')!
  const trigger = [...first.querySelectorAll('button')].find(button => button.textContent === 'Revoke…')!
  trigger.focus()
  await click('Revoke…', first)
  const confirmation = first.querySelector('.grant-confirm')!
  for (const fact of [source.channelId, source.accountId, 'Full messages', 'first', 'unused disclosures and approvals'])
    expect(confirmation.textContent).toContain(fact)
  const cancel = [...confirmation.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!
  cancel.focus()
  await act(async () => { cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(first.querySelector('.grant-confirm')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(onClose).not.toHaveBeenCalled()
  expect(calls.some(([method]) => method === 'context.revoke')).toBe(false)
})

function expectNamedActions(row: Element, labels: string[], ...coordinates: string[]) {
  const actions = [...row.querySelectorAll('button, summary')]
  for (const label of labels) {
    const action = actions.find(node => node.textContent === label)
    const name = action?.getAttribute('aria-label') ?? action?.textContent ?? ''
    expect(name, label).toContain(label)
    for (const coordinate of coordinates) expect(name, label).toContain(coordinate)
  }
}

it.each(['access', 'subscriptions'])('names lookalike %s actions with the same complete coordinates as the visible source', async view => {
  const chats = ['alpha', 'beta'].map(label => ({
    ...source, channelId: 'oc_' + label + '_same_suffix', accountId: 'ou_' + label + '_same_suffix'
  }))
  fixtures = target => chats.map((chat, index) => ({ ...row(target), source: chat, subscriptionId: 'grant-' + index }))
  const Pane = view === 'access' ? Access : Subscriptions
  await render(<Pane {...props} />)
  const target = (calls[0]![1] as UserContextParamsMap['context.ls']).target
  const inventory = fixtures(target)
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ subscriptions: inventory, next: null })
    .mockResolvedValueOnce({ sources: chats.map(chat => ({ ...shared(target).personal!, source: chat, displayName: 'Planning' })), next: null })
  await click('Refresh')
  for (const [index, chat] of chats.entries()) {
    const entry = dom.container.querySelector('[data-subscription=grant-' + index + ']')!
    const toggle = entry.querySelector('[role=switch]')!
    for (const coordinate of [chat.channelId, chat.accountId]) {
      expect(entry.querySelector('summary')?.textContent).toContain(coordinate)
      expect(toggle.getAttribute('aria-label')).toContain(coordinate)
    }
    expect(toggle.getAttribute('aria-label')).toContain('Planning')
    expectNamedActions(entry, view === 'access' ? ['Subscriptions', 'Message approval', 'Revoke…']
      : ['Permissions', 'Hooks & activity', 'Sync next page'], 'Planning', chat.channelId, chat.accountId)
  }
})

it('starts Access & Permissions with the requested saved source and keeps the alternate account path', async () => {
  await render(<Access {...props} navigationRequest={{ section: 'context-access', humanSource: { source, retention: 'metadata' } }} />)
  expect(calls).toHaveLength(4)
  expect(calls).toContainEqual(['context.ls', expect.any(Object)])
  expect(calls).toContainEqual(['context.connectors', {}])
  expect(calls).toContainEqual(['context.sources', { source }])
  expect(dom.container.textContent).toContain(source.channelId)
  expect(dom.container.textContent).toContain('Check a new account')
  await click('Check a new account')
  expect(dom.container.textContent).toContain('Connect an account')
})

it('replaces a mounted manual and saved draft on repeated Source navigation without submitting', async () => {
  fixtures = noGrants
  const otherAccount = { ...account, accountId: 'ou_other' }
  const otherSource = { ...source, accountId: otherAccount.accountId }
  const saved = (value: typeof source, retention: 'full' | 'metadata') => ({
    source: value, enabled: true, retention, coverage: 'unknown' as const, more: false, range: null,
    revision: 'source-revision', collectedAt: null, issue: null
  })
  const invoke = vi.mocked(api.userContext.call)
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (method, input) => {
    if (method === 'context.account' && 'adapterId' in input && input.adapterId === account.adapterId)
      return otherAccount as Awaited<ReturnType<typeof api.userContext.call>>
    if (method === 'context.sources') {
      if ('source' in input)
        return { sources: [input.source.accountId === otherSource.accountId ? saved(otherSource, 'full') : saved(source, 'metadata')], next: null } as Awaited<ReturnType<typeof api.userContext.call>>
      return { sources: [saved(source, 'full'), saved(otherSource, 'full')], next: null } as Awaited<ReturnType<typeof api.userContext.call>>
    }
    return original(method, input)
  })

  await dom.render(<SettingsPanel initialSection="context-access" onClose={() => {}} />)
  await chooseAccount()
  await click('Enter ID')
  await type(source.channelId)
  await dom.click('nav [data-settings-target="context-sources"]')
  await click('Share with Mote…')

  let accessPane = dom.container.querySelector('[data-settings-pane=context-access]:not([hidden])')!
  expect(accessPane.textContent).toContain(source.accountId)
  expect(accessPane.textContent).not.toContain(otherSource.accountId)
  expect(calls.some(([method]) => method === 'context.subscribe')).toBe(false)

  await click('Change source', accessPane)
  await choose('Saved source', '1')
  expect(accessPane.textContent).toContain(otherSource.accountId)
  await click('Check a new account', accessPane)
  await click('Use a saved source', accessPane)
  expect(accessPane.querySelector('.context-grant-target')?.textContent).toContain(otherSource.accountId)
  await dom.click('nav [data-settings-target="context-sources"]')
  await click('Share with Mote…')

  accessPane = dom.container.querySelector('[data-settings-pane=context-access]:not([hidden])')!
  expect(accessPane.textContent).toContain(source.accountId)
  expect(accessPane.textContent).not.toContain(otherSource.accountId)
  expect(accessPane.textContent).toContain('Retention changed')
  expect(calls.some(([method]) => method === 'context.subscribe')).toBe(false)

  await click('Check a new account', accessPane)
  accessPane = dom.container.querySelector('[data-settings-pane=context-access]:not([hidden])')!
  expect(accessPane.textContent).toContain(otherSource.accountId)
  expect(accessPane.textContent).not.toContain('Retention changed')
  await click('Use a saved source', accessPane)
  await click('Use current retention', accessPane)
  await click('Grant read access', accessPane)
  const grant = calls.filter(([method]) => method === 'context.subscribe').at(-1)?.[1] as UserContextParamsMap['context.subscribe']
  expect(grant).toMatchObject({ source, expectedRetention: 'metadata' })
})

it('reviews the retention seen on this visit even when an older draft matches the latest value', async () => {
  const { saved } = savedGrantFixture()
  saved.retention = 'full'
  const visit = (retention: 'metadata' | 'full') => render(<Access {...props}
    navigationRequest={{ section: 'context-access', humanSource: { source, retention } }} />)
  await visit('full')
  await choose('Reading level', 'summary')
  await visit('metadata')
  expect(dom.container.textContent).toContain('Retention changed from metadata only to full messages')
  expect(dom.container.querySelector<HTMLSelectElement>('[aria-label="Reading level"]')?.value).toBe('summary')
  await click('Grant read access')
  expect(calls.some(([method]) => method === 'context.subscribe')).toBe(false)
  await click('Use current retention')
  await click('Check a new account')
  await click('Use a saved source')
  expect(dom.container.textContent).not.toContain('Retention changed')
  await click('Grant read access')
  expect(calls.at(-2)).toEqual(['context.subscribe', expect.objectContaining({ expectedRetention: 'full', scope: { read: 'summary' } })])
})

it('keeps the selected account after visiting one grant and returning to all permissions', async () => {
  const { saved, invoke } = savedGrantFixture()
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (method, input) => {
    if (method === 'context.sources' && 'source' in input && input.source.accountId === 'ou_other')
      return { sources: [{ ...saved, source: input.source }], next: null }
    return original(method, input)
  })
  await render(<Access {...props} navigationRequest={{ section: 'context-access', humanSource: { source, retention: saved.retention } }} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  await click('Change source')
  await choose('Saved source', '0')
  const account = () => dom.container.querySelector('.context-grant-target')?.textContent
  expect(account()).toContain('ou_other')
  await render(<Access {...props} navigationRequest={{ section: 'context-access', field: JSON.stringify({ target, subscriptionId: 'first' }) }} />)
  await click('Show all')
  expect(account()).toContain('ou_other')
})

it.each([true, false])('carries a pending grant across remounts and scopes its reply, same account %s', async same => {
  fixtures = noGrants
  const visit = (accountId: string) => render(<Access {...props} navigationRequest={{
    section: 'context-access', humanSource: { source: { ...source, accountId }, retention: 'metadata' }
  }} />)
  const pending = deferred<void>()
  const invoke = vi.mocked(api.userContext.call)
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (method, input) => {
    if (method === 'context.subscribe') {
      const accepted = await original(method, input)
      await pending.promise
      return accepted
    }
    if (method === 'context.sources' && 'source' in input) return { sources: [{
      source: input.source, enabled: true, retention: 'metadata', coverage: 'unknown', more: false, range: null,
      revision: 'source-revision', collectedAt: null, issue: null
    }], next: null }
    return original(method, input)
  })
  await visit(source.accountId)
  await click('Grant read access')
  const request = invoke.mock.calls.at(-1)![1] as UserContextParamsMap['context.subscribe']
  await visit(same ? source.accountId : 'other-account')
  if (same) expect(dom.container.textContent).toContain('Granting…')
  else expect(dom.container.querySelector<HTMLButtonElement>('fieldset .primary-button')!.disabled).toBe(false)
  await act(async () => pending.resolve())
  expect(invoke.mock.calls.filter(([method]) => method === 'context.subscribe')).toHaveLength(1)
  expect(dom.container.textContent?.includes('Grant saved')).toBe(same)
  if (!same) {
    expect(dom.container.querySelector('.context-grant-target')?.textContent).toContain('other-account')
    await click('Refresh')
    await click('Revoke…')
    await click('Revoke access')
    expect(calls).toContainEqual(['context.revoke', { subscriptionId: request.subscriptionId }])
    await visit(source.accountId)
    expect(dom.container.textContent).not.toContain('Grant saved')
    expect(dom.container.textContent).not.toContain('Manage receiving')
    expect(dom.container.querySelector('.context-grant-target')?.textContent).toContain(source.accountId)
  }
})

it('settles an immediate grant once and keeps an offscreen failure on the original request', async () => {
  fixtures = noGrants
  const visit = () => render(<Access {...props} navigationRequest={{
    section: 'context-access', humanSource: { source, retention: 'metadata' }
  }} />)
  const invoke = vi.mocked(api.userContext.call)
  await visit()
  await click('Grant read access')
  expect(dom.container.textContent).toContain('Grant saved')
  await click('Revoke…')
  await click('Revoke access')
  await visit()
  expect(dom.container.textContent).not.toContain('Grant saved')
  const pending = deferred<ContextSubscription>()
  invoke.mockReturnValueOnce(pending.promise)
  await click('Grant read access')
  const request = invoke.mock.calls.at(-1)
  const { target, subscriptionId } = request![1] as UserContextParamsMap['context.subscribe']
  await render(<Access {...props} navigationRequest={{ section: 'context-access', field: JSON.stringify({ target, subscriptionId }) }} />)
  await act(async () => pending.reject(new Error('Grant reply unavailable')))
  expect(dom.container.textContent).not.toContain('Grant reply unavailable')
  await visit()
  expect(dom.container.textContent).toContain('Grant reply unavailable')
  expect(invoke.mock.calls.filter(([method]) => method === 'context.subscribe')).toHaveLength(2)
  await click('Grant read access')
  expect(invoke.mock.calls.filter(([method]) => method === 'context.subscribe').at(-1)).toEqual(request)
})

it('states that Mote reading metadata does not change Host retention', async () => {
  await render(<Access {...props} />)
  await chooseAccount()
  await click('Enter ID')
  await enterId('oc_new')
  expect(dom.container.querySelector('[data-context-boundary="retention"]')?.textContent)
    .toContain('Host may keep full messages locally')
  expect(dom.container.querySelector('[data-context-boundary="retention"]')?.textContent)
    .toContain('metadata only')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Start receiving now"]')?.checked).toBe(false)
})

it('reads one selected page only, syncs the original source explicitly and keeps the Mote review position independent', async () => {
  await render(<Subscriptions {...props} />)
  expect(dom.container.querySelector('.mote-destination h3')?.textContent).toContain(moteTopics[0]!.title)
  expect(dom.container.querySelector('.mote-destination :is(select, button)')).toBeNull()
  expect(calls.map(([name]) => name)).toEqual(['context.ls', 'context.sources'])
  await click('Sync next page')
  expect(calls[2]).toEqual(['context.sync', { subscriptionId: 'first' }])
  await click('Next page')
  expect(calls[5]).toEqual(['context.ls', { ...(calls[0]![1] as object), after: 'after-first' }])
  expect(dom.container.textContent).toContain('No more sources')
  await click('First page')
  expect(dom.container.textContent).toContain('Reviewed through #41')
  expect(dom.container.textContent).toContain('Unread messages')
  expect(dom.container.textContent).toContain('Sync next page')
  expect(calls.map(([name]) => name)).toEqual(['context.ls', 'context.sources', 'context.sync', 'context.ls', 'context.sources', 'context.ls', 'context.ls', 'context.sources'])
})

it('does not scan all Motes or replace the selected Home with a delayed response', async () => {
  directory(3, true)
  await render(<Subscriptions {...props} />)
  expect(calls).toEqual([])
  const choices = subscriptionChoices()
  expect(choices).toHaveLength(3)
  expect(choices[1]?.textContent).toContain('Archived')
  expect(dom.container.querySelector('.mote-destination select')).toBeNull()
  const waiting = deferred<UserContextResultMap['context.ls']>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(waiting.promise)
  await act(async () => choices[0]!.click())
  await act(async () => choices[1]!.click())
  expect(subscriptionChoices().filter(el => el.getAttribute('aria-current') === 'true')).toEqual([choices[1]])
  expect(calls).toHaveLength(2)
  const first = vi.mocked(api.userContext.call).mock.calls[0]![1] as UserContextParamsMap['context.ls']
  expect(calls[0]![1]).not.toEqual(first)
  await act(async () => { waiting.resolve({ subscriptions: [{ ...row(first.target), source: { ...source, channelId: 'oc_wrong' } }], next: null }) })
  expect(dom.container.textContent).toContain('oc_selected')
  expect(dom.container.textContent).not.toContain('oc_wrong')
})

it('filters a large Subscriptions directory locally and only reads the explicitly chosen namesake', async () => {
  const extra = Array.from({ length: 200 }, (_, i) => moteTopic('launcher:related-' + i, 'Other ' + i, true))
  const namesakes = moteTopics.slice(1, 3).map(topic => ({ ...topic, title: 'Design' }))
  useAppStore.setState({ scratchTopicSnapshots: {
    [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), topics: [...extra, ...namesakes],
      revision: 2, error: null, reading: false }
  } })
  await render(<Subscriptions {...props} />)
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Find a Mote"]')!
  await type('missing', input)
  expect(dom.container.textContent).toContain('No matching Motes')
  await type('DESIGN', input)
  const choices = subscriptionChoices()
  expect(choices).toHaveLength(2)
  expect(choices[0]!.textContent).not.toEqual(choices[1]!.textContent)
  expect(calls).toEqual([])
  await act(async () => choices[1]!.click())
  expect(input.value).toBe('')
  expect(calls.map(([name]) => name)).toEqual(['context.ls', 'context.sources'])
  expect(choices[1]!.getAttribute('aria-current')).toBe('true')
  await type('missing', input)
  expect(dom.container.textContent).toContain('Reviewed through #41')
  expect(calls).toHaveLength(2)
})

it('keeps an unavailable Subscriptions target separate from the only remaining Mote', async () => {
  directory(2)
  await render(<Subscriptions {...props} />)
  await act(async () => subscriptionChoices()[1]!.click())
  calls.length = 0
  await act(async () => directory(1))
  expect(dom.container.textContent).toContain('The selected home is unavailable')
  expect(dom.container.querySelector('[data-subscription]')).toBeNull()
  expect(calls).toEqual([])
  await act(async () => subscriptionChoices()[0]!.click())
  expect(dom.container.textContent).toContain('Reviewed through #41')
  expect(subscriptionChoices()).toHaveLength(0)
})

it('keeps a cleared saved source empty across input methods until it is explicitly selected again', async () => {
  fixtures = noGrants
  await render(<Access {...props} navigationRequest={{ section: 'context-access', humanSource: { source, retention: 'metadata' } }} />)
  await choose('Reading level', 'full')
  await dom.click('[aria-label="Start receiving now"]')
  await click('Change source')
  await click('Check a new account')
  await click('Use a saved source')
  expect(dom.container.querySelector<HTMLSelectElement>('[aria-label="Saved source"]')?.value).toBe('')
  expect(dom.container.querySelector('.context-grant-review')).toBeNull()
  expect(calls.at(-1)).toEqual(['context.sources', {}])
  await choose('Saved source', '0')
  expect(calls.at(-1)).toEqual(['context.sources', { source }])
  expect(dom.container.querySelector<HTMLSelectElement>('[aria-label="Reading level"]')?.value).toBe('full')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Start receiving now"]')?.checked).toBe(true)
  expect(calls.some(([method]) => method === 'context.subscribe')).toBe(false)
})

it('holds a grant during a file recheck and retries the original request only after the same identity returns', async () => {
  fixtures = noGrants
  await render(<Access {...props} />)
  await chooseAccount()
  await click('Enter ID')
  await type(source.channelId)
  await choose('Reading level', 'full')
  await dom.click('[aria-label="Start receiving now"]')
  const invoke = vi.mocked(api.userContext.call)
  invoke.mockRejectedValueOnce(Error('Confirmation unavailable'))
  await click('Grant read access')
  const request = invoke.mock.calls.filter(([method]) => method === 'context.subscribe').at(-1)
  expect(request).toEqual(['context.subscribe', expect.objectContaining({ source, receiving: true, scope: { read: 'full' } })])
  const recheck = deferred<typeof account>()
  invoke.mockReturnValueOnce(recheck.promise)
  await click('Check again')
  expect(dom.container.querySelector('.context-grant-review')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Conversation ID"]')).toBeNull()
  await act(async () => recheck.resolve(account))
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')?.value).toBe(source.channelId)
  expect(dom.container.querySelector<HTMLSelectElement>('[aria-label="Reading level"]')?.value).toBe('full')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Start receiving now"]')?.checked).toBe(true)
  expect(invoke.mock.calls.filter(([method]) => method === 'context.subscribe')).toEqual([request])
  await click('Grant read access')
  expect(invoke.mock.calls.filter(([method]) => method === 'context.subscribe')).toEqual([request, request])
})

it('does not let a late file recheck unlock a remounted draft', async () => {
  await render(<Access {...props} />)
  await chooseAccount()
  await click('Enter ID')
  await type(source.channelId)
  const invoke = vi.mocked(api.userContext.call)
  const recheck = deferred<typeof account>()
  invoke.mockReturnValueOnce(recheck.promise)
  await click('Check again')
  await click('Use a saved source')
  await click('Check a new account')
  await act(async () => recheck.resolve(account))
  expect(dom.container.querySelector('.context-grant-review')).toBeNull()
  invoke.mockResolvedValueOnce({ ...account, accountId: 'ou_other' })
  await click('Check account')
  expect(dom.container.textContent).toContain('different account')
  expect(dom.container.querySelector('.context-grant-review')).toBeNull()
  await click('Check again')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')?.value).toBe(source.channelId)
  expect(calls.some(([method]) => method === 'context.subscribe')).toBe(false)
})

it('clears the chat draft on a change of verified user and keeps retries bound to the original request', async () => {
  await render(<Access {...props} />)
  await chooseAccount()
  await click('Enter ID')
  await enterId('oc_private')
  const subscribe = vi.mocked(api.userContext.call)
  subscribe.mockRejectedValueOnce(new Error('Confirmation unavailable'))
  await click('Grant read access')
  const request = subscribe.mock.calls.filter(([method]) => method === 'context.subscribe').at(-1)![1]
  subscribe.mockRejectedValueOnce(new Error('Confirmation unavailable'))
  await click('Grant read access')
  expect(subscribe.mock.calls.filter(([method]) => method === 'context.subscribe').at(-1)![1]).toEqual(request)
  subscribe.mockResolvedValueOnce({ ...account, accountId: 'ou_new' })
  await click('Check again')
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('different account')
  expect(dom.container.textContent).not.toContain('Confirmation unavailable')
  expect(dom.container.textContent).not.toContain('oc_private')
  expect(dom.container.querySelector('.verified-account')).toBeNull()
  await click('Change account')
  await dom.click('[data-connector-instance="feishu:file"]')
  subscribe.mockResolvedValueOnce({ ...account, accountId: 'ou_new' })
  await click('Check account')
  expect(dom.container.textContent).toContain('ou_new')
  expect(dom.container.querySelector('[role=alert]')).toBeNull()
  expect(dom.container.textContent).not.toContain('oc_private')
  expect(dom.container.querySelector('[aria-label="Conversation ID"]')).toBeNull()
  expect([...dom.container.querySelectorAll('button')].find(node => node.textContent === 'Grant read access')?.disabled).toBe(true)
})

it('returns from Subscriptions to the same Mote, even when Access kept another mounted pane', async () => {
  directory(2)
  await dom.render(<SettingsPanel initialSection="context-access" onClose={() => {}} />)
  await select(1)
  await chooseAccount()
  await click('Enter ID')
  await type('oc_first')
  await dom.click('nav [data-settings-target="context-subscriptions"]')
  const choices = subscriptionChoices()
  expect(choices[0]?.getAttribute('aria-current')).toBe('true')
  await act(async () => choices[1]!.click())
  expect(choices[1]?.getAttribute('aria-current')).toBe('true')
  const second = calls.filter(([method]) => method === 'context.ls').at(-1)
  expect(second?.[1]).not.toEqual(calls[0]![1])
  const reading = () => dom.container.querySelector('[data-settings-pane=context-subscriptions] [aria-label="Reading permissions"]')!
  await click('Access & Permissions', reading())
  expect(calls.filter(([method]) => method === 'context.ls').at(-1)).toEqual(second)
  const pane = dom.container.querySelector('[data-settings-pane=context-access]:not([hidden])')!
  expect(pane.querySelector('select')?.selectedIndex).toBe(2)
  expect(pane.querySelector('[aria-label="Conversation ID"]')).toBeNull()
  expect(pane.textContent).not.toContain('["local"')
  await dom.click('nav [data-settings-target="context-subscriptions"]')
  await click('Choose sources', reading())
  const sources = dom.container.querySelector('[data-settings-pane=context-sources]:not([hidden])')!
  await click('Share with Mote…', sources)
  expect(pane.querySelector('select')?.selectedIndex).toBe(2)
  expect(pane.querySelector('.context-grant-target')?.textContent).toContain(source.channelId)
  expect(calls.some(([name]) => name === 'context.subscribe')).toBe(false)
  await click('Check a new account', pane)
  await select(1)
  expect(pane.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')?.value).toBe('oc_first')
})

it('keeps existing permissions visible for an archived Mote without offering a new grant', async () => {
  directory(2)
  await render(<Access {...props} />)
  await select(2)
  expect(dom.container.querySelector('[data-connector-instance="feishu:file"]')).not.toBeNull()
  await act(async () => directory(2, true))
  expect(dom.container.textContent).toContain('Archived Mote')
  expect(dom.container.querySelector('[data-connector-instance]')).toBeNull()
  expect(dom.container.querySelector('[data-connector-type]')).toBeNull()
  expect(dom.container.textContent).toContain('Revoke…')
  expect(dom.container.textContent).not.toContain('Message approval')
  expect(calls.map(([method]) => method)).toEqual(['context.ls', 'context.connectors', 'context.sources'])
})

it('retains an in-flight sync failure on its original source and can retry after it settles', async () => {
  await render(<Subscriptions {...props} />)
  const pending = deferred<ContextSubscription>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(pending.promise)
  await click('Sync next page')
  await click('Refresh')
  const sync = [...dom.container.querySelectorAll('button')].find(node => node.textContent === 'Syncing…')!
  expect(sync.disabled).toBe(true)
  await act(async () => sync.click())
  expect(vi.mocked(api.userContext.call).mock.calls.filter(([method]) => method === 'context.sync')).toHaveLength(1)
  await act(async () => pending.reject(new Error('Account changed')))
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('oc_selected · Account changed')
  await click('Sync next page')
  expect(calls.at(-3)).toEqual(['context.sync', { subscriptionId: 'first' }])
  expect(dom.container.querySelector('[role=alert]')).toBeNull()
})

it('keeps the original rows, focus and independent actions on a failed refresh', async () => {
  fixtures = target => [row(target), { ...row(target), subscriptionId: 'other', source: slack }]
  await render(<Subscriptions {...props} />)
  const other = () => dom.container.querySelector<HTMLInputElement>('[data-subscription=other] [role=switch]')!
  const original = other()
  original.focus()
  const client = vi.mocked(api.userContext.call)
  const read = deferred<UserContextResultMap['context.ls']>()
  client.mockReturnValueOnce(read.promise)
  await click('Refresh')
  expect(other()).toBe(original)
  await act(async () => read.reject(new Error('Offline')))
  expect(other()).toBe(original)
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Showing the last view')
  expect(other().disabled).toBe(false)
  const target = (calls[0]![1] as UserContextParamsMap['context.ls']).target
  client.mockResolvedValueOnce({ ...row(target), subscriptionId: 'other', source: slack, receiving: false, deliveryRevision: 1 })
  await act(async () => other().click())
  expect(client).toHaveBeenLastCalledWith('context.delivery', { target, subscriptionId: 'other', expectedRevision: 0, receiving: false })
  expect(other().checked).toBe(false)
})

it('keeps a sync tied to its own row across refresh and lets the other source sync', async () => {
  fixtures = target => [row(target), { ...row(target), subscriptionId: 'other', source: slack }]
  await render(<Subscriptions {...props} />)
  const pending = deferred<ContextSubscription>()
  const client = vi.mocked(api.userContext.call)
  client.mockReturnValueOnce(pending.promise)
  await click('Sync next page')
  await click('Refresh')
  await click('Sync next page', dom.container.querySelector('[data-subscription=other]')!)
  expect(client.mock.calls.filter(([method]) => method === 'context.sync').map(([,input]) => input))
    .toEqual([{ subscriptionId: 'first' }, { subscriptionId: 'other' }])
  expect(dom.container.querySelector('[data-subscription=first]')?.textContent).toContain('Syncing…')
  await act(async () => pending.reject(new Error('Check this account')))
  expect(dom.container.querySelector('[data-subscription=first] [role=alert]')?.textContent).toContain('Check this account')
  expect(dom.container.querySelector('[data-subscription=other] [role=alert]')).toBeNull()
})

it('holds a newer sync open when the first sync returns after a failed revocation', async () => {
  await dom.render(<SettingsPanel initialSection="context-subscriptions" onClose={() => {}} />)
  const client = vi.mocked(api.userContext.call)
  const first = deferred<ContextSubscription>()
  const second = deferred<ContextSubscription>()
  const panel = (name: string) => dom.container.querySelector('[data-settings-pane=context-' + name + ']')!
  client.mockReturnValueOnce(first.promise)
  await click('Sync next page', panel('subscriptions'))
  await click('Permissions', panel('subscriptions'))
  await click('Revoke…', panel('access'))
  client.mockRejectedValueOnce(Error('Offline'))
  await click('Revoke access', panel('access'))
  expect(panel('access').textContent).toContain('Revocation unconfirmed')
  await click('Subscriptions', panel('access').querySelector('[data-subscription=first]')!)
  client.mockReturnValueOnce(second.promise)
  await click('Sync next page', panel('subscriptions'))
  await act(async () => first.reject(Error('First sync failed')))
  expect(panel('subscriptions').textContent).toContain('Syncing…')
  expect(panel('subscriptions').textContent).not.toContain('First sync failed')
  await act(async () => second.reject(Error('Second sync failed')))
  expect(panel('subscriptions').textContent).toContain('Second sync failed')
  expect(client.mock.calls.filter(([method]) => method === 'context.sync')).toHaveLength(2)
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
  await chooseAccount('slack')
  await click('Enter ID')
  await type('oc_other')
  await click('Grant read access')
  await enterId(' ' + slack.channelId + ' ')
  await choose('Reading level', 'summary')
  await choose('History access', 'range')
  const [from, to] = dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  const start = localMinute(1, 9), end = localMinute(2, 10, 15)
  await type(start, from!)
  await type(start, to!)
  expect(dom.container.textContent).toContain('Archive reading paused')
  expect(dom.container.textContent).not.toContain('Start receiving now')
  await dom.click('[aria-label="Allow archive reading now"]')
  expect(dom.container.textContent).toContain('Read saved records in the selected dates only')
  expect(dom.container.textContent).toContain('No live sync or Hook runs')
  await dom.click('[aria-label="Allow archive reading now"]')
  await click('Grant read access')
  expect(calls.map(([method]) => method)).toEqual(['context.ls', 'context.connectors', 'context.sources', 'context.account', 'context.sharing'])
  expect(dom.container.textContent).toContain('Includes personal archives')
  await type(end, to!)
  await click('Grant read access')
  expect(calls[5]).toEqual(['context.subscribe', {
    userId: 'local', target: (calls[0]![1] as UserContextParamsMap['context.ls']).target,
    source: slack, receiving: false, subscriptionId: expect.any(String), scope: { read: 'summary', range: { from: Date.parse(start), to: Date.parse(end) } }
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
  expect(archive.textContent).toContain('Archive reading on')
  expect(archive.textContent).toContain('Permissions')
  expect(archive.textContent).not.toMatch(/Sync now|Sync next page|Hooks & activity|Restart this window/)
  expect(dom.container.textContent).toContain('Continuation unconfirmed')
  await click('Restart this window')
  expect(calls.map(([method]) => method)).toEqual(['context.ls', 'context.sources', 'context.sync', 'context.ls', 'context.sources'])
  expect(calls[2]).toEqual(['context.sync', { subscriptionId: 'first', restartWindow: true }])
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
  expect(calls.map(([method]) => method)).toEqual(['context.ls', 'context.connectors', 'context.sources'])
  expect(dom.container.querySelector('textarea')).toBeNull()
  await click('Browse messages')
  expect(calls[3]).toEqual(['context.events', { subscriptionId: 'second', after: 0 }])
  expect(dom.container.querySelectorAll('[data-original]')).toHaveLength(1)
  expect(dom.container.textContent).not.toContain(original.text)
  await dom.click('[data-original="19"]')
  expect(calls[4]).toEqual(['context.read', { subscriptionId: 'second', sequence: 19 }])
  expect(dom.container.textContent).toContain(original.text)
  expect(dom.container.querySelector('.context-message em')).toBeNull()
  expect(dom.container.querySelector('textarea')!.value).toBe('')
  await enterDraft()
  expect(dom.container.textContent).not.toContain('Approve this message')
  await click('Allow disclosure')
  const input = { source, subscriptionId: 'first', operationId: expect.any(String), text: exact, origin: { subscriptionId: 'second', sequence: 19 } }
  expect(calls[5]).toEqual(['context.disclose', input])
  expect(calls).toHaveLength(6)
  expect(dom.container.querySelector('.context-exact-message')?.textContent).toBe(exact)
  expect(dom.container.querySelector('textarea')).toBeNull()
  await click('Approve this message')
  expect(calls[6]).toEqual(['context.approve', calls[5]![1]])
  expect(dom.container.textContent).toContain('Approved for one send')
  expect(dom.container.textContent).not.toContain('Approve this message')
  expect(calls).toHaveLength(7)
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
    'context.accounts', 'context.accounts', 'context.accounts', 'context.ls', 'context.connectors', 'context.sources', 'context.approve', 'context.approve', 'context.inspect'
  ])
})

it('inspects the exact receipt even when its Home and grant are gone', async () => {
  useAppStore.setState({ config: { ...moteConfig, workspaces: [] }, sessions: [], scratchTopicSnapshots: {} })
  await render(<Access {...props} />)
  expect(calls).toHaveLength(0)
  expect(inventories).toEqual([])
  await dom.click('.context-lookup summary')
  const [id, operation] = dom.container.querySelectorAll<HTMLInputElement>('.context-lookup input')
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
  expect(calls[3]).toEqual(['context.ls', { ...(calls[0]![1] as object), after: 'after-first' }])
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
  expect(dom.container.querySelector('.context-lookup')?.textContent).toContain('original-message')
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

it.each(['Group', 'Direct'])('selects a native %s from Access without browsing or granting on selection', async kind => {
  await render(<Access {...props} />)
  await chooseAccount()
  const context = vi.mocked(api.userContext.call)
  const before = context.mock.calls.length
  await click('Search chats')
  await type('sheji', dom.container.querySelector<HTMLInputElement>('[aria-label="Search groups and direct chats"]')!)
  expect(context.mock.calls).toHaveLength(before)
  context.mockResolvedValueOnce({ ...account, conversations: [{ name: '设计', channelId: source.channelId }], next: null })
  context.mockResolvedValueOnce({ ...account, conversations: [{ name: '设计', channelId: 'oc_peer' }], next: null })
  await click('Search')
  await dom.click('[role=listbox] [role=option][aria-label^="' + kind + '"]')
  expect(dom.container.querySelector('.conversation-choice')?.textContent).toContain(kind === 'Group' ? source.channelId : 'oc_peer')
  expect(context.mock.calls.slice(before)).toEqual([
    ['context.discover', { ...account, groupQuery: 'sheji' }], ['context.discover', { ...account, directQuery: 'sheji' }],
    ...(kind === 'Direct' ? [['context.sharing', { source: { ...account, channelId: 'oc_peer' } }]] : [])
  ])
})

it('grants a saved source from its exact page, opting in separately, and restores the manual draft', async () => {
  fixtures = noGrants
  await render(<Access {...props} />)
  await chooseAccount()
  const context = vi.mocked(api.userContext.call)
  context.mockResolvedValueOnce({ ...account, conversations: [{ name: 'Reviews', channelId: source.channelId }], next: null })
  await click('Browse conversations')
  expect(calls).toHaveLength(3)
  expect(context.mock.calls.at(-1)).toEqual(['context.discover', account])
  await dom.click('[role=listbox] [role=option]')
  await choose('Reading level', 'summary')
  context.mockResolvedValueOnce({ sources: [], next: source })
  await click('Use a saved source')
  expect(context.mock.calls.at(-1)).toEqual(['context.sources', {}])
  const page: UserContextResultMap['context.sources'] = { sources: [{ source: slack, retention: 'metadata', enabled: false, coverage: 'unknown',
    more: false, range: null, revision: 'r1', collectedAt: null, issue: null }], next: null }
  context.mockResolvedValueOnce(page)
  await click('Next sources')
  expect(context.mock.calls.at(-1)).toEqual(['context.sources', { after: source }])
  context.mockResolvedValueOnce(page)
  await choose('Saved source', '0')
  expect(context.mock.calls.at(-1)).toEqual(['context.sources', { source: slack }])
  expect(dom.container.textContent).toContain('Source retention · Metadata only')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Start receiving now"]')?.checked).toBe(false)
  await dom.click('[aria-label="Start receiving now"]')
  expect(dom.container.textContent).toContain('Allow reading, subscription sync and enabled hooks.')
  await click('Grant read access')
  expect(calls[3]).toEqual(['context.subscribe', { target: (calls[0]![1] as UserContextParamsMap['context.ls']).target,
    subscriptionId: expect.any(String), source: slack, expectedRetention: 'metadata', scope: { read: 'metadata' }, receiving: true, userId: 'local' }])
  await click('Check a new account')
  expect(dom.container.querySelector('.conversation-choice')?.textContent).toContain(source.channelId)
  expect(dom.container.querySelector('.conversation-choice')?.textContent).toContain('Reviews')
  expect(dom.container.querySelector<HTMLSelectElement>('[aria-label="Reading level"]')?.value).toBe('summary')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Start receiving now"]')?.checked).toBe(false)
})

function savedGrantFixture() {
  fixtures = noGrants
  const invoke = vi.mocked(api.userContext.call)
  const original = invoke.getMockImplementation()!
  const saved: UserContextResultMap['context.sources']['sources'][number] = {
    source, enabled: true, retention: 'metadata', coverage: 'unknown', revision: 'a', issue: null, collectedAt: null, more: false, range: null
  }
  const exact = vi.fn(async () => ({ sources: [{ ...saved }], next: null }))
  const other = { ...saved, source: { ...source, accountId: 'ou_other' } }
  invoke.mockImplementation(async (method, input) => {
    if (method !== 'context.sources') return original(method, input)
    if ('source' in input) {
      expect(input.source).toEqual(source)
      return exact()
    }
    return 'after' in input ? { sources: [{ ...saved }], next: null } : { sources: [other], next: other.source }
  })
  return { saved, exact, invoke }
}

async function chooseSavedGrant() {
  await click('Use a saved source')
  await click('Next sources')
  await choose('Saved source', '0')
  await choose('Reading level', 'full')
}

it.each([false, true])('rechecks a saved source off the first page and keeps the Home and draft, receiving %s', async receiving => {
  const { saved, exact } = savedGrantFixture()
  directory(2)
  await render(<Access {...props} />)
  await select(1)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  await chooseSavedGrant()
  if (receiving) await dom.click('[aria-label="Start receiving now"]')
  expect(dom.container.textContent).toContain('Source retention · Metadata only')
  await select(2)
  expect(dom.container.textContent).not.toContain('Source retention · Metadata only')
  await select(1)
  expect(dom.container.textContent).toContain('Source retention · Metadata only')
  await render(<Access {...props} active={false} />)
  saved.retention = 'full'
  const pending = deferred<Awaited<ReturnType<typeof exact>>>()
  exact.mockReturnValueOnce(pending.promise)
  await render(<Access {...props} />)
  expect(dom.container.textContent).toContain('Checking saved source')
  expect(dom.container.textContent).not.toContain('Source retention · Metadata only')
  await click('Grant read access')
  await act(async () => pending.resolve({ sources: [saved], next: null }))
  expect(dom.container.textContent).toContain('Source retention · Full messages')
  expect(dom.container.textContent).toContain('Retention changed from metadata only to full messages')
  expect(dom.container.textContent).not.toContain('metadata only for new records')
  await click('Grant read access')
  expect(calls.some(([method]) => method === 'context.subscribe')).toBe(false)
  await click('Use current retention')
  await click('Grant read access')
  expect(calls.filter(([method]) => method === 'context.subscribe')).toEqual([['context.subscribe', {
    subscriptionId: expect.any(String), target, userId: 'local', source, scope: { read: 'full' }, expectedRetention: 'full', receiving
  }]])
})

it('requires confirmation when current retention changes from full to metadata', async () => {
  const { saved, exact } = savedGrantFixture()
  saved.retention = 'full'
  await render(<Access {...props} />)
  await chooseSavedGrant()
  expect(dom.container.textContent).toContain('Current source retention allows full messages')

  await render(<Access {...props} active={false} />)
  const pending = deferred<Awaited<ReturnType<typeof exact>>>()
  saved.retention = 'metadata'
  exact.mockReturnValueOnce(pending.promise)
  await render(<Access {...props} />)
  expect(dom.container.textContent).toContain('Checking the current source retention')
  expect(dom.container.textContent).not.toContain('allows full messages for new records')
  expect(dom.container.textContent).not.toContain('metadata only for new records')
  expect(dom.container.querySelector<HTMLButtonElement>('.grant-single button.primary-button')?.disabled).toBe(true)

  await act(async () => pending.resolve({ sources: [{ ...saved }], next: null }))
  expect(dom.container.textContent).toContain('Retention changed from full messages to metadata only')
  expect(dom.container.textContent).not.toContain('allows full messages for new records')
  expect(dom.container.querySelector<HTMLButtonElement>('.grant-single button.primary-button')?.disabled).toBe(true)
  await click('Use current retention')
  expect(dom.container.textContent).not.toContain('Retention changed')
  expect(dom.container.textContent).toContain('metadata only for new records')
  expect(dom.container.querySelector<HTMLButtonElement>('.grant-single button.primary-button')?.disabled).toBe(false)
})

it('preserves dates through a failed lookup and a policy race at submission, without retrying the grant', async () => {
  const { exact, saved, invoke } = savedGrantFixture()
  await render(<Access {...props} />)
  await chooseSavedGrant()
  await choose('History access', 'range')
  const [from, to] = dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  const start = localMinute(1, 9), end = localMinute(2, 10)
  await type(start, from!)
  await type(end, to!)
  await render(<Access {...props} active={false} />)
  exact.mockRejectedValueOnce(new Error('Source offline')).mockResolvedValueOnce({ sources: [], next: null })
  await render(<Access {...props} />)
  expect(dom.container.textContent).toContain('Source offline')
  await click('Retry source')
  expect(dom.container.textContent).toContain('Saved source unavailable')
  expect(dom.container.textContent).toContain('Current source retention could not be confirmed')
  expect(dom.container.querySelector<HTMLButtonElement>('button.primary-button')?.disabled).toBe(true)
  await click('Grant read access')
  expect(calls.some(([method]) => method === 'context.subscribe')).toBe(false)
  saved.revision = 'page-advanced'
  await click('Retry source')
  const conflict = deferred<ContextSubscription>()
  invoke.mockReturnValueOnce(conflict.promise)
  await click('Grant read access')
  expect(invoke.mock.calls.at(-1)).toMatchObject(['context.subscribe', { source, expectedRetention: 'metadata' }])
  saved.retention = 'full'
  await act(async () => conflict.reject(new Error('Changed at commit')))
  expect(dom.container.textContent).toContain('Retention changed')
  await click('Use current retention')
  await click('Grant read access')
  expect(calls.filter(([method]) => method === 'context.subscribe')).toEqual([['context.subscribe', expect.objectContaining({
    source, expectedRetention: 'full', scope: { read: 'full', range: { from: Date.parse(start), to: Date.parse(end) } }
  })]])
})

it('changes receiving on one exact grant only after confirmation, preserves review position and checks a failed resume', async () => {
  fixtures = target => [{ ...row(target), deliveryRevision: 7 }, { ...row(target), source: slack, subscriptionId: 'other' }]
  await render(<Subscriptions {...props} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const pending = deferred<ContextSubscription>()
  const context = vi.mocked(api.userContext.call)
  context.mockReturnValueOnce(pending.promise)
  const toggle = '[data-subscription=first] [role=switch]'
  await dom.click(toggle)
  expect(dom.container.querySelector('[data-subscription=first] .context-delivery strong')?.textContent).toBe('Updating…')
  expect(context.mock.calls.at(-1)).toEqual(['context.delivery', { target, subscriptionId: 'first', receiving: false, expectedRevision: 7 }])
  expect(dom.container.querySelector<HTMLInputElement>(toggle)?.disabled).toBe(true)
  expect(dom.container.querySelector<HTMLInputElement>(toggle)?.checked).toBe(true)
  await act(async () => pending.resolve({ ...row(target), deliveryRevision: 8, receiving: false }))
  const first = dom.container.querySelector('[data-subscription=first]')!
  expect(first.textContent).toContain('Paused')
  expect(first.textContent).toContain('Reviewed through #41')
  expect(first.textContent).not.toContain('Sync next page')
  expect(dom.container.querySelector('[data-subscription=other]')?.textContent).toContain('Sync next page')
  context.mockRejectedValueOnce(new Error('Access changed'))
  await dom.click(toggle)
  expect(context.mock.calls.at(-1)).toEqual(['context.delivery', { target, subscriptionId: 'first', receiving: true, expectedRevision: 8 }])
  expect(first.querySelector('.context-delivery strong')?.textContent).toBe('Check status')
  expectNamedActions(first, ['Refresh status'], source.channelId)
  expect(dom.container.querySelector<HTMLInputElement>(toggle)?.checked).toBe(false)
  await click('Refresh')
  expect(dom.container.querySelector<HTMLInputElement>(toggle)?.checked).toBe(true)
})

function shared(target: ContextSubscription['target']): UserContextResultMap['context.sharing']['items'][number] {
  return { subscription: { ...row(target), receiving: true, deliveryRevision: 9, scope: { read: 'summary' } },
    personal: { source, retention: 'metadata', enabled: true, continuous: true, more: false, coverage: 'unknown',
      revision: 'r1', collectedAt: null, range: null, issue: null },
    hook: { subscriptionId: 'first', source, enabled: false, executable: true,
      context: { read: 'summary', archive: false, retention: 'metadata', receiving: true },
      rules: [{ event: 'direct', enabled: true, thread: 'reuse', prompt: 'Private prompt', debounceMs: 0, maxWaitMs: 60, revision: 1 }] },
    latest: { id: 42, at: 5321, through: 8, subscriptionId: 'first', scheduleId: 'private', submissionId: 's',
      execution: { event: 'direct', status: 'unknown', count: 3, revision: 1, issue: 'Private issue' } } }
}

it('routes Sharing to the original Home and grant, then offers the full list without scanning other Homes', async () => {
  directory(3)
  await dom.render(<SettingsPanel initialSection="context-access" onClose={() => {}} />)
  await select(2)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  await select(1)
  const context = vi.mocked(api.userContext.call)
  context.mockClear().mockResolvedValueOnce({ items: [shared(target)], next: null })
  await dom.click('nav [data-settings-target="context-sharing"]')
  expect(context.mock.calls).toEqual([['context.sharing', {}]])
  const pane = dom.container.querySelector('[data-settings-pane=context-sharing]')!
  for (const fact of ['Analyst with a long persistent name', 'Background', 'Metadata only', 'Text previews', 'Direct messages', 'unknown'])
    expect(pane.textContent).toContain(fact)
  for (const privateValue of [account.accountId, source.channelId, 'Private prompt', 'Private issue', scratchWorkspace.path])
    expect(pane.textContent).not.toContain(privateValue)
  await click('Subscriptions', pane)
  expect(context.mock.calls.slice(1)).toEqual([['context.ls', { target, subscriptionId: 'first' }], ['context.sources', { source }]])
  const subscriptions = dom.container.querySelector('[data-settings-pane=context-subscriptions]:not([hidden])')!
  expect(subscriptionChoices(subscriptions)[1]?.getAttribute('aria-current')).toBe('true')
  await click('Show all', subscriptions)
  expect(context.mock.calls.filter(([method]) => method === 'context.ls').at(-1)).toEqual(['context.ls', { target }])
})

it('keeps the confirmed switch state if the activity refresh fails and retries the read in place', async () => {
  await render(<Subscriptions {...props} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const item = shared(target)
  const client = vi.mocked(api.userContext.call)
  client.mockResolvedValueOnce({ items: [item], next: null })
  await render(<Sharing {...props} />)
  const toggle = dom.container.querySelector<HTMLInputElement>('[role=switch]')!
  const paused = { ...item.subscription, receiving: false, deliveryRevision: 10 }
  client.mockResolvedValueOnce(paused).mockRejectedValueOnce(Error('Offline'))
  await act(async () => toggle.click())
  expect(toggle.isConnected).toBe(true)
  expect(toggle.checked).toBe(false)
  expect(toggle.disabled).toBe(false)
  expect(dom.container.textContent).toContain('Showing the last view')
  client.mockRejectedValueOnce(Error('Connection lost'))
  await act(async () => toggle.click())
  expect(client).toHaveBeenLastCalledWith('context.delivery', { target, subscriptionId: 'first', receiving: true, expectedRevision: 10 })
  expect(toggle.disabled).toBe(true)
  client.mockResolvedValueOnce({ items: [{ ...item, subscription: paused }], next: null })
  await click('Refresh status')
  expect(client).toHaveBeenLastCalledWith('context.sharing', {})
  expect(toggle.disabled).toBe(false)
  expect(toggle.checked).toBe(false)
})

it('removes only the confirmed revocation when the follow-up inventory is unavailable', async () => {
  fixtures = target => [row(target), { ...row(target), subscriptionId: 'other', source: slack }]
  await render(<Access {...props} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const other = dom.container.querySelector('[data-subscription=other]')
  await click('Revoke…')
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ ...row(target), active: false }).mockRejectedValueOnce(Error('Offline'))
  await click('Revoke access')
  expect(dom.container.querySelector('[data-subscription=first]')).toBeNull()
  expect(dom.container.querySelector('[data-subscription=other]')).toBe(other)
  expect(dom.container.textContent).toContain('Showing the last view')
})

it('reads activity only on request and keeps late and failed pages on their original grant', async () => {
  await render(<Subscriptions {...props} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const first = shared(target)
  const second = { ...shared(target), subscription: { ...row(target), subscriptionId: 'second', source: slack } }
  const receipt = { ...first.latest!, submissionId: 'first-input' }
  const delayed = deferred<AutomationHookResultMap['automation.history']>()
  const read = vi.spyOn(api.automation, 'call').mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({ events: [{ ...receipt, subscriptionId: 'second', submissionId: 'second-input' }], next: 42, buckets: [] })
    .mockRejectedValueOnce(Error('Offline'))
    .mockResolvedValueOnce({ events: [], next: null, buckets: [] })
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ items: [first, second], next: null })
  await render(<Sharing {...props} />)
  expect(read).not.toHaveBeenCalled()
  const rows = dom.container.querySelectorAll('li')
  await click('View activity', rows[0]!)
  await click('Hide activity', rows[0]!)
  await click('View activity', rows[1]!)
  const query = { target, subscriptionId: 'second', from: 0, to: Number.MAX_SAFE_INTEGER, limit: 5 }
  expect(read).toHaveBeenLastCalledWith('automation.history', query)
  await act(async () => delayed.resolve({ events: [receipt], next: null, buckets: [] }))
  expect(dom.container.textContent).not.toContain('first-input')
  expect(rows[1]!.textContent).toContain('Outcome unknown')
  await click('Refresh activity', rows[1]!)
  expect(rows[1]!.textContent).toContain('Activity unconfirmed')
  expect(rows[1]!.textContent).toContain('second-input')
  await click('Older receipts', rows[1]!)
  expect(read).toHaveBeenLastCalledWith('automation.history', { ...query, before: 42 })
  expect(rows[1]!.textContent).toContain('No older receipts')
  expect(rows[1]!.textContent).not.toContain('second-input')
  expect(read).toHaveBeenCalledTimes(4)
})

it('keeps the confirmed receipts readable through failed page changes and retries the requested cursor', async () => {
  await render(<Subscriptions {...props} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const item = shared(target)
  const latest = { ...item.latest!, submissionId: 'latest-input' }
  const older = { ...latest, id: 41, submissionId: 'older-input' }
  const delayed = deferred<AutomationHookResultMap['automation.history']>()
  const read = vi.spyOn(api.automation, 'call')
    .mockResolvedValueOnce({ events: [latest], next: 42, buckets: [] })
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({ events: [older], next: null, buckets: [] })
    .mockRejectedValueOnce(Error('Offline'))
    .mockResolvedValueOnce({ events: [latest], next: 42, buckets: [] })
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ items: [item], next: null })
  await render(<Sharing {...props} />)
  await click('View activity')
  const panel = dom.container.querySelector('.hook-activity')!
  const query = { target, subscriptionId: item.subscription.subscriptionId, from: 0, to: Number.MAX_SAFE_INTEGER, limit: 5 }
  await click('Older receipts')
  expect(panel.textContent).toContain('latest-input')
  await act(async () => delayed.reject(Error('Offline')))
  expect(panel.textContent).toContain('latest-input')
  expect(panel.querySelector('[role=alert]')?.textContent).toContain('Older receipts')
  await click('Refresh activity')
  expect(panel.textContent).toContain('older-input')
  expect(panel.textContent).not.toContain('latest-input')
  await click('Latest receipts')
  expect(panel.textContent).toContain('older-input')
  expect(panel.querySelector('[role=alert]')?.textContent).toContain('Latest receipts')
  await click('Refresh activity')
  expect(panel.textContent).toContain('latest-input')
  expect(panel.textContent).not.toContain('older-input')
  expect(read.mock.calls).toEqual([query, { ...query, before: 42 }, { ...query, before: 42 }, query, query]
    .map(input => ['automation.history', input]))
})

it('keeps sharing observable without a local Home, filters exactly and retries uncertainty before revocation', async () => {
  await render(<Subscriptions {...props} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const item = shared({ ...target, expectedResource: { ...target.expectedResource, workspacePath: target.expectedResource.workspacePath + '-lost' } })
  const context = vi.mocked(api.userContext.call)
  context.mockClear().mockRejectedValueOnce(new Error('Private account failure'))
  await render(<Sharing {...props} />)
  expect(dom.container.textContent).toContain('Sharing status unknown')
  expect(dom.container.querySelector('[role=alert] button')?.textContent).toBe('Refresh')
  expect(dom.container.textContent).not.toContain('This snapshot shows')
  expect(dom.container.querySelector('[aria-label="Sharing rules"]')?.textContent).toContain('Retention')
  expect(dom.container.textContent).not.toContain('Private account')
  context.mockResolvedValueOnce({ items: [item], next: null })
  await click('Refresh')
  expect(dom.container.textContent).toContain('Home unavailable')
  expect(dom.container.textContent).not.toContain('Subscriptions')
  context.mockResolvedValueOnce({ items: [item], next: 'first' })
  await click('Same conversation')
  expect(context.mock.calls.at(-1)).toEqual(['context.sharing', { source }])
  context.mockResolvedValueOnce({ items: [], next: null })
  await click('Next page')
  expect(context.mock.calls.at(-1)).toEqual(['context.sharing', { source, after: 'first' }])
  expect(dom.container.textContent).toContain('No more grants')
  context.mockResolvedValueOnce({ items: [item], next: null })
  await click('First page')
  const paused = { ...item.subscription, receiving: false, deliveryRevision: 10 }
  context.mockResolvedValueOnce(paused).mockResolvedValueOnce({ items: [{ ...item, subscription: paused,
    hook: { ...item.hook, context: { ...item.hook.context!, receiving: false } },
    latest: { ...item.latest!, execution: { ...item.latest!.execution!, status: 'cancelled' } } }], next: null })
  await dom.click('[role=switch]')
  expect(context.mock.calls.slice(-2)).toEqual([['context.delivery',
    { target: item.subscription.target, subscriptionId: 'first', receiving: false, expectedRevision: 9 }], ['context.sharing', { source }]])
  expect(dom.container.querySelector<HTMLInputElement>('[role=switch]')?.disabled).toBe(true)
  expect(dom.container.textContent).toContain('cancelled')
  expect(dom.container.textContent).toContain('Paused · Direct messages')
  expect(dom.container.textContent).not.toContain(source.accountId)
  await click('Revoke…')
  expect(dom.container.textContent).toContain(source.accountId)
  expect(dom.container.textContent).toContain(source.channelId)
  expect(dom.container.textContent).toContain(item.subscription.target.expectedResource.workspacePath)
  await click('Cancel')
  expect(context.mock.calls.some(([method]) => method === 'context.revoke')).toBe(false)
  await click('Revoke…')
  context.mockResolvedValueOnce({ ...item.subscription, active: false }).mockResolvedValueOnce({ items: [], next: null })
  await click('Revoke access')
  expect(context.mock.calls.slice(-2)).toEqual([['context.revoke', { subscriptionId: 'first' }], ['context.sharing', { source }]])
  expect(dom.container.textContent).toContain('No grants for this conversation.')
})

it('opens an external calendar target on the original Home without showing a missing setting', async () => {
  directory(2)
  await render(<Subscriptions {...props} />)
  await act(async () => subscriptionChoices()[1]!.click())
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const field = JSON.stringify({ target })
  calls.length = 0
  await dom.render(<SettingsPanel initialSection="context-access" navigationRequest={{ section: 'context-access', field }} onClose={() => {}} />)
  expect(calls).toEqual([['context.ls', { target }], ['context.connectors', {}], ['context.sources', { source }]])
  expect(dom.container.querySelector('[data-settings-target-issue]')).toBeNull()
  expect(dom.container.querySelector('[data-settings-pane=context-access] select')?.textContent).toContain('Analyst')
  expect(dom.container.querySelector<HTMLSelectElement>('[data-settings-pane=context-access] select')?.selectedIndex).toBe(2)
})

it('fetches one overview page regardless of the number of unrelated Homes, and keeps Hooks and Permissions exact', async () => {
  await render(<Subscriptions {...props} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const context = vi.mocked(api.userContext.call)
  context.mockClear().mockResolvedValueOnce({ items: [shared(target)], next: null })
  const navigate = vi.fn()
  await render(<Sharing {...props} onNavigate={navigate} />)
  expect(context.mock.calls).toEqual([['context.sharing', {}]])
  const extra = Array.from({ length: 200 }, (_, i) => moteTopic('launcher:related-' + i, 'Mote', true))
  await act(async () => {
    useAppStore.setState({ scratchTopicSnapshots: {
      [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), topics: [moteTopics[0]!, ...extra],
        revision: 2, error: null, reading: false }
    } })
  })
  expect(context.mock.calls).toEqual([['context.sharing', {}]])
  await click('Hooks')
  await click('Permissions')
  const field = JSON.stringify({ target, subscriptionId: 'first' })
  expect(navigate.mock.calls).toEqual([['automation-hooks', field], ['context-access', field]])
  await render(<Sharing {...props} active={false} />)
  expect(context.mock.calls).toEqual([['context.sharing', {}]])
  context.mockResolvedValueOnce({ items: [], next: null })
  await render(<Sharing {...props} />)
  expect(context.mock.calls).toEqual([['context.sharing', {}], ['context.sharing', {}]])
  expect(dom.container.textContent).toContain('No conversations shared yet.')
})

it('makes no live sync or Hook promise before the connector confirms its capabilities', async () => {
  const catalog = deferred<UserContextResultMap['context.connectors']>()
  pendingCatalog = catalog.promise
  await render(<Access {...props} />)
  await dom.click('[data-connector-type="human-lark-cli"]')
  await click('Check account')
  await click('Enter ID')
  await type('oc_work')
  await dom.click('[aria-label="Start receiving now"]')
  expect(dom.container.textContent).toContain('Confirm connector capabilities')
  expect(dom.container.textContent).not.toContain('New live collections')
  expect(dom.container.textContent).not.toContain('enabled hooks')
  await click('Grant read access')
  expect(calls.some(([name]) => name === 'context.subscribe')).toBe(false)
  await act(async () => catalog.resolve({ connectors: [
    { adapterId: profile.adapterId, identity: 'human', capabilities: ['on-demand', 'history', 'range'] }
  ] }))
  expect(dom.container.textContent).toContain('No live sync or Hook runs.')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')?.value).toBe('oc_work')
})

it.each([true, false])('rechecks the original API account selection after switching modes, saved account %s', async named => {
  const invoke = vi.mocked(api.userContext.call)
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (method, input) => {
    if (method === 'context.accounts' && 'adapterId' in input && input.adapterId === account.adapterId)
      return { adapterId: account.adapterId, accountIds: [account.accountId], custom: false, hasDefault: true }
    if (method === 'context.account') return 'accountId' in input ? account : { ...account, accountId: 'ou_default' }
    return original(method, input)
  })
  await render(<Access {...props} />)
  await dom.click(`[data-connector-instance="feishu:${named ? account.accountId : 'file'}"]`)
  await click('Check account')
  await click('Use a saved source')
  await click('Check a new account')
  await click('Check again')
  const expected = named ? account : { adapterId: account.adapterId }
  expect(invoke.mock.calls.filter(([name]) => name === 'context.account')).toEqual([
    ['context.account', expected], ['context.account', expected]
  ])
  expect(dom.container.querySelector('.verified-account')?.textContent).toContain(named ? account.accountId : 'ou_default')
})

it.each([
  ['file', false], ['connector', false], ['file', true], ['connector', true]
] as const)('requires a new file selection after a different account via %s, restored draft %s', async (entry, restored) => {
  const invoke = vi.mocked(api.userContext.call)
  const original = invoke.getMockImplementation()!
  let fileAccount = account
  invoke.mockImplementation(async (method, input) => {
    if (method === 'context.account') return fileAccount
    return original(method, input)
  })
  await render(<Access {...props} />)
  if (entry === 'file') await chooseAccount()
  else {
    await dom.click('[data-connector-type="human-lark"]')
    await click('Check token file')
  }
  expect(dom.container.textContent).not.toContain('draft is still open')
  await click('Enter ID')
  await type('oc_private_a')
  await choose('Reading level', 'full')
  await dom.click('[aria-label="Start receiving now"]')
  if (restored) {
    await click('Use a saved source')
    await click('Check a new account')
  }
  expect(dom.container.querySelector('.context-grant-target')?.textContent).toContain('oc_private_a')
  fileAccount = { ...account, accountId: 'ou_other' }
  for (let attempt = 0; attempt < 2; attempt++) {
    await click('Check again')
    expect(dom.container.textContent).toContain('different account')
    expect(dom.container.querySelector('.verified-account')).toBeNull()
  }
  expect(dom.container.textContent).not.toContain('oc_private_a')
  expect(dom.container.querySelector('[aria-label="Reading level"]')).toBeNull()
  expect(dom.container.querySelector('.context-grant-review')).toBeNull()
  await click('Change account')
  await dom.click('[data-connector-instance="feishu:file"]')
  await click('Check account')
  expect(dom.container.querySelector('.verified-account')?.textContent).toContain(fileAccount.accountId)
  expect(dom.container.querySelector<HTMLSelectElement>('[aria-label="Reading level"]')?.value).toBe('metadata')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Start receiving now"]')?.checked).toBe(false)
  await click('Grant read access')
  expect(invoke.mock.calls.some(([method]) => method === 'context.subscribe')).toBe(false)
  await click('Enter ID')
  await enterId('oc_new_b')
  await click('Grant read access')
  expect(invoke.mock.calls.filter(([method]) => method === 'context.subscribe')).toEqual([
    ['context.subscribe', expect.objectContaining({ source: { ...fileAccount, channelId: 'oc_new_b' },
      scope: { read: 'metadata' }, receiving: false })]
  ])
})

it('can retry the same file selection when the original account returns after a mismatch', async () => {
  const invoke = vi.mocked(api.userContext.call)
  const original = invoke.getMockImplementation()!
  let fileAccount = account
  invoke.mockImplementation(async (method, input) => method === 'context.account' ? fileAccount : original(method, input))
  await render(<Access {...props} />)
  await chooseAccount()
  fileAccount = { ...account, accountId: 'ou_other' }
  await click('Check again')
  expect(dom.container.textContent).toContain('different account')
  fileAccount = account
  await click('Check again')
  expect(dom.container.textContent).not.toContain('different account')
  expect(dom.container.querySelector('.verified-account')?.textContent).toContain(account.accountId)
  expect(invoke.mock.calls.filter(([name]) => name === 'context.account')).toEqual(
    Array(3).fill(['context.account', { adapterId: account.adapterId }]))
  expect(invoke.mock.calls.some(([name]) => name === 'context.subscribe')).toBe(false)
})

it('keeps the exact CLI account after returning from saved sources and offers only dated archive grants', async () => {
  await render(<Access {...props} />)
  await dom.click('[data-connector-type="human-lark-cli"]')
  await click('Check account')
  await click('Enter ID')
  await type('oc_work')
  await click('Use a saved source')
  await click('Check a new account')
  await click('Check again')
  expect(calls.filter(([name]) => name === 'context.account')).toEqual([['context.account', profile], ['context.account', profile]])
  expect(dom.container.querySelector('select[aria-label="History access"]')).toBeNull()
  expect(dom.container.textContent).toContain('No live sync or Hook runs.')
  expect(dom.container.textContent).toContain('Archive reading paused')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')?.value).toBe('oc_work')
  await enterId('oc_team')
  await dom.click('[aria-label="Allow archive reading now"]')
  expect(dom.container.textContent).toContain('Read saved records in the selected dates only')
  expect(dom.container.textContent).not.toContain('Start receiving now')
  await click('Grant read access')
  expect(calls.some(([name]) => name === 'context.subscribe')).toBe(false)
  const [from, to] = dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  await type(localMinute(1, 10), from!)
  await type(localMinute(2, 10), to!)
  await click('Grant read access')
  expect(calls.find(([name]) => name === 'context.subscribe')?.[1]).toMatchObject({
    source: { ...profile, channelId: 'oc_team' }, scope: { range: { from: expect.any(Number), to: expect.any(Number) } }
  })
})

it('reads the Home grant list for approval options even when the destination was opened by its exact ID', async () => {
  await render(<Subscriptions {...props} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  fixtures = twoConversations
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ subscriptions: [row(target)], next: null })
  await render(<Access {...props} navigationRequest={{ section: 'context-access', field: JSON.stringify({ target, subscriptionId: 'first' }) }} />)
  await click('Message approval')
  expect(calls.at(-1)).toEqual(['context.ls', { target }])
  expect([...dom.container.querySelectorAll<HTMLOptionElement>('[aria-label="Message source"] option')].map(item => item.value)).toEqual(['', 'second'])
  expect(dom.container.querySelectorAll('[data-subscription]')).toHaveLength(1)
  expect(calls.some(([method]) => method === 'context.read')).toBe(false)
})

it('requires a fresh observation of an unconfirmed pause before another delivery change or sync', async () => {
  fixtures = target => [row(target), { ...row(target), subscriptionId: 'other', source: slack }]
  await render(<Subscriptions {...props} />)
  vi.mocked(api.userContext.call).mockRejectedValueOnce(new Error('Reply lost'))
  const toggle = '[data-subscription=first] [role=switch]'
  await dom.click(toggle)
  expect(dom.container.querySelector<HTMLInputElement>(toggle)?.disabled).toBe(true)
  expect(dom.container.querySelector('[data-subscription=first]')?.textContent).not.toContain('Sync next page')
  expect(dom.container.querySelector('[data-subscription=other]')?.textContent).toContain('Sync next page')
  await click('Refresh')
  expect(dom.container.querySelector<HTMLInputElement>(toggle)?.disabled).toBe(false)
})

function settingsContextHost(directoryPath: string) {
  const collect = vi.fn<NonNullable<UserContextChannel['collect']>>(async (_source, cursor, check) => {
    await check()
    return { cursor: String(Number(cursor) + 1), more: false, events: [] }
  })
  const send = vi.fn(async () => { throw new Error('No external action in this test') })
  const host = createHostContext({
    path: join(directoryPath, 'context.sqlite'),
    configurationPath: join(directoryPath, 'config.json'),
    agentAudience: async () => ({ assertOwnAgent: async () => {} }),
    channels: [{
      adapterId: source.adapterId,
      account: async () => source.accountId,
      capabilities: ['account', 'history', 'range', 'automation'],
      collect,
      send
    }],
    main: {
      async readCurrentMoteMain(target) {
        return {
          target,
          identity: { hostId: 'local', moteId: 'original' },
          status: 'ready',
          current: { hostId: 'local', sessionId: 'private', displayWorkspaceId: target.spaceId, groupId: 'group', tabId: 'tab', regionId: 'region' },
          roleRevision: 'current',
          documentRevision: null,
          resource: null,
          issue: null
        }
      },
      assertCurrent: async () => {}
    }
  })
  return { host, collect, send }
}

it.each([false, true])('uses the same grant for rules, receipts, pause and revocation with initial receiving %s', async receiving => {
  const directoryPath = mkdtempSync(join(tmpdir(), 'agentmux-settings-'))
  const person: UserContextCaller = { assertCurrent: async () => {} }
  const trace: { method: string; input: unknown; result?: unknown }[] = []
  const { host, collect, send } = settingsContextHost(directoryPath)
  const dispatch = vi.fn(async (_work, _message, tick) => ({
    conversationId: 'thread',
    agentSessionId: 'worker',
    messageId: tick.operationId
  }))
  const controls = (method: string) => trace.filter(item => item.method === method)
  const pane = (name: string) => dom.container.querySelector(`[data-settings-pane="${name}"]:not([hidden])`)! as HTMLElement
  const settle = async () => {
    for (let index = 0; index < 3; index++) await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)) })
  }
  const bridgeUserContext = (owner: UserContextPort) => async <M extends DesktopContextMethod,>(
    method: M, input: UserContextParamsMap[M]
  ): Promise<UserContextResultMap[M]> => {
    const item = { method, input, result: undefined as unknown }
    trace.push(item)
    const result = await owner.call(method, input, person)
    item.result = result
    return result
  }
  const bridgeAutomation = (owner: AutomationHookPort) => async <M extends AutomationHookMethod,>(
    method: M, input: AutomationHookParamsMap[M]
  ): Promise<AutomationHookResultMap[M]> => {
    const item = { method, input, result: undefined as unknown }
    trace.push(item)
    const result = await owner.call(method, input, person)
    item.result = result
    return result
  }
  const navigate = async (section: string) => {
    await dom.click(`nav [data-settings-target="${section}"]`)
    await settle()
  }

  try {
    await host.owner.call('context.source', { source, enabled: true, retention: 'metadata', createOnly: true }, person)
    vi.mocked(api.userContext.call).mockImplementation(bridgeUserContext(host.owner))
    vi.spyOn(api.automation, 'call').mockImplementation(bridgeAutomation(host.automationHooks))

    await dom.render(<SettingsPanel initialSection="context-sources" onClose={() => {}} />)
    await settle()
    await click('Share with Mote…', pane('context-sources'))
    await settle()

    const access = pane('context-access')
    const review = access.querySelector('.context-grant-target')!
    expect(review.textContent).toContain(moteTopics[0]!.title)
    expect(review.textContent).toContain(source.channelId)
    expect(review.textContent).toContain(source.accountId)
    if (receiving) await dom.click('[aria-label="Start receiving now"]')
    expect(controls('context.subscribe')).toHaveLength(0)

    await click('Grant read access', access)
    await settle()
    expect(controls('context.subscribe')).toHaveLength(1)
    const grant = controls('context.subscribe').at(-1)!
    expect(grant.input).toMatchObject({ source, expectedRetention: 'metadata', receiving })
    const { target, subscriptionId } = grant.input as UserContextParamsMap['context.subscribe']
    expect(grant.result).toMatchObject({ source, subscriptionId, active: true, receiving, deliveryRevision: 0 })

    const toggle = `[data-settings-pane=context-subscriptions]:not([hidden]) [data-subscription="${subscriptionId}"] [role=switch]`
    if (!receiving) {
      expect(access.textContent).not.toContain('Set up hooks')
      await click('Manage receiving', access)
      await settle()
      expect(controls('context.ls').at(-1)?.input).toEqual({ target, subscriptionId })
      await dom.click(toggle)
      await settle()
      expect(controls('context.delivery').at(-1)).toMatchObject({
        input: { target, subscriptionId, receiving: true, expectedRevision: 0 },
        result: { subscriptionId, receiving: true, deliveryRevision: 1 }
      })
    } else expect(controls('context.delivery')).toHaveLength(0)

    host.runner.start({
      threads: {
        dispatch,
        validateDestination: vi.fn(),
        isDispatching: () => false,
        inspectOccurrence: vi.fn(),
        reconcileOccurrence: vi.fn(),
        readHistory: vi.fn()
      },
      resource: async () => ({ path: target.expectedResource.workspacePath })
    })
    if (receiving) await click('Set up hooks', access)
    else await click('Hooks & activity', pane('context-subscriptions'))
    await settle()
    expect(controls('automation.hooks').at(-1)?.input).toEqual({ target, subscriptionId })
    const hooks = pane('automation-hooks')
    const group = hooks.querySelector('[aria-label="Group messages"]')!
    await click('Set up', group)
    await type('Inspect this event only', group.querySelector('[aria-label="Hook prompt"]') as HTMLTextAreaElement)
    await click('Enable hook', group)
    await settle()
    const configured = controls('automation.hook').at(-1)!
    const configuredInput = configured.input as AutomationHookParamsMap['automation.hook']
    expect(configured.input).toMatchObject({
      target,
      subscriptionId,
      enabled: true,
      rule: { event: 'group', prompt: 'Inspect this event only' }
    })

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const at = Date.now() + 10
    const rule = configuredInput.rule!
    collect.mockResolvedValueOnce({
      cursor: 'new',
      more: false,
      events: [{ id: 'new', at, kind: 'text', senderId: 'someone', text: 'fixture-private', automationEvent: rule.event }]
    })
    vi.setSystemTime(at + 60_000)
    await host.runner.poll()
    vi.setSystemTime(at + 60_000 + rule.debounceMs + 1)
    await host.runner.poll()

    expect(dispatch).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
    expect(controls('automation.history')).toHaveLength(0)
    await click('View activity', hooks)
    await settle()
    expect(controls('automation.history')).toHaveLength(1)
    const read = controls('automation.history')[0]!
    expect(read.input).toMatchObject({ target, subscriptionId, limit: 5 })
    const history = read.result as AutomationHookResultMap['automation.history']
    const overview = await api.userContext.call('context.sharing', { source })
    expect(history.events).toHaveLength(1)
    const receipt = history.events[0]!
    expect(receipt).toMatchObject({
      subscriptionId,
      execution: { event: 'group', status: 'accepted', count: 1 }
    })
    const activity = hooks.querySelector('[aria-label="Activity for this subscription"]')!
    expect(activity.textContent).toContain('Input accepted')
    expect(activity.textContent).toContain('Completion unconfirmed')
    expect(activity.textContent).toContain(receipt.submissionId)
    expect(activity.textContent).not.toContain('fixture-private')
    expect(overview.items[0]).toMatchObject({
      subscription: { subscriptionId },
      latest: {
        id: receipt.id,
        submissionId: receipt.submissionId,
        execution: { event: 'group', status: 'accepted', count: 1 }
      }
    })
    expect(JSON.stringify([history, overview, dispatch.mock.calls[0]?.[1]])).not.toContain('fixture-private')

    await navigate('context-sharing')
    const sharing = pane('context-sharing')
    expect(sharing.textContent).toContain('Group messages · accepted')
    expect(sharing.textContent).not.toContain('fixture-private')
    expect(sharing.textContent).not.toContain('Inspect this event only')
    const visibleReceipt = controls('context.sharing').at(-1)!.result as UserContextResultMap['context.sharing']
    expect(visibleReceipt.items[0]?.latest).toMatchObject({
      id: receipt.id,
      submissionId: receipt.submissionId,
      execution: { event: 'group', status: 'accepted', count: 1 }
    })
    expect(visibleReceipt.items[0]?.subscription.subscriptionId).toBe(subscriptionId)

    await click('Hooks', sharing)
    await settle()
    expect(controls('automation.hooks').at(-1)).toMatchObject({ input: { target, subscriptionId } })
    expect(pane('automation-hooks').textContent).toContain(subscriptionId)
    await click('Subscriptions', pane('automation-hooks'))
    await settle()
    expect(controls('context.ls').at(-1)).toMatchObject({ input: { target, subscriptionId } })

    await dom.click(toggle)
    await settle()
    const expectedRevision = receiving ? 0 : 1
    expect(controls('context.delivery').at(-1)).toMatchObject({
      input: { target, subscriptionId, receiving: false, expectedRevision },
      result: { subscriptionId, receiving: false, deliveryRevision: expectedRevision + 1 }
    })
    const collectedBeforePause = collect.mock.calls.length
    await host.runner.poll()
    expect(collect.mock.calls.length).toBe(collectedBeforePause)
    await click('Permissions', pane('context-subscriptions'))
    await settle()
    await click('Revoke…', pane('context-access'))
    expect(controls('context.revoke')).toHaveLength(0)
    await click('Revoke access', pane('context-access'))
    await settle()
    expect(controls('context.revoke')).toHaveLength(1)
    expect(controls('context.revoke')[0]).toMatchObject({ input: { subscriptionId }, result: { active: false } })
    expect(pane('context-access').textContent).toContain('This grant is no longer available')
    expect((await host.automationHooks.call('automation.hooks', { target, subscriptionId }, person)).hooks).toEqual([])
    expect(controls('context.subscribe')).toHaveLength(1)
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    host.close()
    rmSync(directoryPath, { recursive: true, force: true })
  }
})

it('grants selected sources through Settings, checks retention at commit and only retries the missing grant', async () => {
  const path = mkdtempSync(join(tmpdir(), 'agentmux-batch-'))
  const { host, collect, send } = settingsContextHost(path)
  const person: UserContextCaller = { assertCurrent: async () => {} }
  const other = { ...source, channelId: 'oc_other' }
  const next = { ...source, channelId: 'oc_third' }
  const requests: UserContextParamsMap['context.subscribe'][] = []
  const pane = (name: string) => dom.container.querySelector(`[data-settings-pane="${name}"]:not([hidden])`)!
  const check = (id: string) => dom.click(`[data-personal-source="${id}"] [role=checkbox]`)
  const open = async (count: number) => {
    expect(pane('context-sources').querySelector('.source-grant-actions')?.textContent).toContain('Selected sources (' + count + ')')
    await click('Review access', pane('context-sources'))
    return pane('context-access')
  }
  try {
    for (const item of [source, other, next]) await host.owner.call('context.source', {
      source: item, displayName: item === source ? 'Design' : 'Engineering', enabled: true, retention: 'metadata', createOnly: true
    }, person)
    vi.mocked(api.userContext.call).mockImplementation(async (method, input) => {
      if (method === 'context.subscribe') requests.push(input as UserContextParamsMap['context.subscribe'])
      return host.owner.call(method, input, person)
    })
    await dom.render(<SettingsPanel initialSection="context-sources" onClose={() => {}} />)
    await check(source.channelId)
    await check(other.channelId)
    const access = await open(2)
    expect(access.textContent).toContain('Design')
    expect(access.textContent).toContain('Engineering')
    expect(access.textContent).toContain(source.channelId)
    expect(access.textContent).toContain(source.accountId)
    expect(access.textContent).toContain(other.channelId)
    expect(access.textContent).not.toContain(next.channelId)
    expect(access.querySelector('.context-grant-target')?.textContent).toContain(moteTopics[0]!.title)
    expect(requests).toHaveLength(0)

    await host.owner.call('context.source', { source: other, enabled: true, retention: 'full' }, person)
    await click('Grant access to 2 sources', access)
    expect(requests).toHaveLength(2)
    const { target } = requests[0]!
    const failed = requests[1]!
    const grants = async () => (await host.owner.call('context.ls', { target }, person)).subscriptions
    expect(requests[0]).toMatchObject({ source, receiving: false, expectedRetention: 'metadata', scope: { read: 'metadata' } })
    expect(failed).toMatchObject({ source: other, receiving: false, expectedRetention: 'metadata', scope: { read: 'metadata' } })
    expect(await grants()).toMatchObject([{ source, receiving: false, subscriptionId: requests[0]!.subscriptionId }])
    expect(access.textContent).toContain('1 of 2 grants confirmed')
    expect(access.textContent).toContain('Retention changed from metadata only to full messages')
    await click('Use current retention', access)
    expect(requests).toHaveLength(2)
    await click('Retry 1 source', access)
    expect(requests).toHaveLength(3)
    expect(requests[2]).toEqual({ ...failed, expectedRetention: 'full' })
    expect(await grants()).toHaveLength(2)
    expect(access.textContent).toContain('2 of 2 grants confirmed')

    await click('Revoke…', access.querySelector('[data-subscription="' + failed.subscriptionId + '"]')!)
    await click('Revoke access', access)
    expect(await grants()).toHaveLength(1)
    await click('Change sources', access)
    await open(2)
    expect(review().textContent).not.toContain('grants confirmed')
    expect(review().querySelector('[aria-label="Already shared · unchanged"]')?.textContent).toContain('Design')
    expect(requests).toHaveLength(3)
    expect(access.textContent).not.toContain('Use current retention')
    expect(review().querySelector('[aria-label="New access"]')?.textContent).toContain('Engineering')
    expect(review().querySelector('.grant-operation')?.textContent).toContain('Only Engineering')
    await click('Grant access to 1 source', access)
    expect(requests[3]!.subscriptionId).not.toBe(failed.subscriptionId)
    expect(await grants()).toHaveLength(2)
    await click('Change sources', access)
    await check(next.channelId)
    await open(3)
    expect(access.textContent).toContain('Already shared')
    await choose('Reading level', 'summary')
    await dom.click('[aria-label="Start receiving now"]')
    await click('Grant access to 1 source', access)
    expect(requests).toHaveLength(5)
    expect(requests[4]).toMatchObject({ target, source: next, receiving: true, expectedRetention: 'metadata', scope: { read: 'summary' } })
    expect((await grants()).filter(grant => grant.receiving)).toMatchObject([{ source: next, scope: { read: 'summary' } }])
    expect(collect).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  } finally {
    host.close()
    rmSync(path, { recursive: true, force: true })
  }
})

function batchFixture() {
  const invoke = vi.mocked(api.userContext.call)
  const original = invoke.getMockImplementation()!
  const archive = { ...profile, channelId: source.channelId }
  const exact = vi.fn(async (value: typeof source): Promise<UserContextResultMap['context.sources']> => ({
    sources: [{ source: value, displayName: 'Design', enabled: true, retention: value.adapterId === archive.adapterId ? 'full' : 'metadata',
      coverage: 'unknown', revision: 'a', issue: null, collectedAt: null, more: false, range: null }], next: null
  }))
  const grants = new Map<string, ContextSubscription>()
  const subscribe = vi.fn(async (input: UserContextParamsMap['context.subscribe']) => {
    const item = { ...row(input.target), ...input }
    grants.set(item.subscriptionId, item)
    return item
  })
  invoke.mockImplementation(async (method, input) => {
    if (method === 'context.sources' && 'source' in input) return exact(input.source)
    if (method === 'context.subscribe') return subscribe(input as UserContextParamsMap['context.subscribe'])
    if (method === 'context.sharing') return { items: [], next: null }
    return original(method, input)
  })
  fixtures = target => [...grants.values()].filter(item => item.target.zoneId === target.zoneId)
  const visit = (active = true) => render(<Access {...props} active={active} navigationRequest={{
    section: 'context-access', humanSources: [
      { source, retention: 'metadata' }, { source: archive, retention: 'full' }, { source, retention: 'metadata' }
    ]
  }} />)
  return { visit, exact, subscribe, archive, grants }
}

it.each(['single', 'documents', 'mixed'])('limits document grants to edit details in a %s selection', async mode => {
  const { subscribe } = batchFixture()
  pendingCatalog = Promise.resolve({ connectors: [
    { adapterId: 'records', identity: 'agent', capabilities: ['send'] },
    { adapterId: 'records', identity: 'human', capabilities: ['document'] },
    { adapterId: source.adapterId, identity: 'human', capabilities: ['history', 'document'] }
  ] })
  const doc = { source: { ...account, adapterId: 'records', channelId: 'Proposal1' }, retention: 'metadata' as const }
  const next = mode === 'mixed' ? source : { ...doc.source, channelId: 'Proposal2' }
  await render(<Access {...props} navigationRequest={{ section: 'context-access', ...(mode === 'single'
    ? { humanSource: doc } : { humanSources: [doc, { source: next, retention: 'metadata' }] }) }} />)
  if (mode === 'mixed') await choose('Reading level', 'full')
  else {
    expect(dom.container.querySelector('[aria-label="Reading level"]')).toBeNull()
    expect(dom.container.textContent).toContain('Editor and modification time only')
    expect(dom.container.textContent).not.toContain('24 hours')
  }
  await click(mode === 'single' ? 'Grant read access' : 'Grant access to 2 sources')
  expect(subscribe.mock.calls[0]?.[0]).toMatchObject({ source: doc.source, scope: { read: 'metadata' }, receiving: false })
  if (mode !== 'single') expect(subscribe.mock.calls[1]?.[0]).toMatchObject({
    source: next, scope: { read: mode === 'mixed' ? 'full' : 'metadata' }
  })
})

it('limits mixed batch grants to the reviewed dates and keeps a pending retry on the original Home', async () => {
  directory(2)
  const { visit, exact, subscribe, archive, grants } = batchFixture()
  const pending = deferred<ContextSubscription>()
  subscribe.mockImplementationOnce(() => pending.promise)
  await visit()
  expect(exact).not.toHaveBeenCalled()
  await select(1)
  expect(exact).toHaveBeenCalledTimes(2)
  expect(dom.container.querySelector('[aria-label="History access"]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Start receiving now"]')).toBeNull()
  await choose('Reading level', 'summary')
  await dom.click('[aria-label="Allow archive reading now"]')
  await click('Grant access to 2 sources')
  expect(subscribe).not.toHaveBeenCalled()
  const [from, to] = dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  const start = localMinute(1, 9), end = localMinute(2, 10)
  await type(start, from!)
  await type(end, to!)
  expect(exact).toHaveBeenCalledTimes(2)
  await click('Grant access to 2 sources')
  expect(subscribe).toHaveBeenCalledTimes(2)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const scope = { read: 'summary', range: { from: Date.parse(start), to: Date.parse(end) } }
  const [first, second] = subscribe.mock.calls
  expect(first![0]).toEqual({ target, source, expectedRetention: 'metadata', userId: 'local', scope, receiving: true, subscriptionId: expect.any(String) })
  expect(second![0]).toEqual({ target, source: archive, expectedRetention: 'full', userId: 'local', scope, receiving: true, subscriptionId: expect.any(String) })
  expect(first![0].subscriptionId).not.toBe(second![0].subscriptionId)

  await select(2)
  expect(dom.container.querySelector<HTMLSelectElement>('[aria-label="Reading level"]')?.value).toBe('metadata')
  expect(dom.container.querySelector<HTMLInputElement>('[type=datetime-local]')?.value).toBe('')
  await select(1)
  await visit()
  expect(dom.container.textContent).toContain('Granting…')
  await select(2)
  await act(async () => pending.reject(new Error('No grant reply')))
  expect(dom.container.textContent).not.toContain('No grant reply')
  await select(1)
  expect(dom.container.textContent).toContain('No grant reply')
  expect(dom.container.querySelector<HTMLInputElement>('[type=datetime-local]')?.value).toBe(start)
  expect(subscribe).toHaveBeenCalledTimes(2)
  await click('Retry 1 source')
  expect(subscribe).toHaveBeenCalledTimes(3)
  expect(subscribe.mock.calls[2]).toEqual(first)
  expect(dom.container.textContent).toContain('2 of 2 grants confirmed')
  await select(2)
  grants.clear()
  await select(1)
  expect(dom.container.textContent).not.toContain('Grant saved')
  expect(dom.container.textContent).not.toContain('grants confirmed')
  expect(review().querySelectorAll('li')).toHaveLength(2)
  for (const row of review().querySelectorAll('li')) expect(row.textContent).toContain('Choose this source again')
  expect(review().textContent).not.toContain('Grant access to')
  expect(subscribe).toHaveBeenCalledTimes(3)
})

it('retires hidden reviews and keeps an unconfirmed source out of a batch without blocking the other grant', async () => {
  const { visit, exact, subscribe, archive } = batchFixture()
  const old = deferred<UserContextResultMap['context.sources']>()
  exact.mockImplementationOnce(() => old.promise)
  await visit()
  await visit(false)
  exact.mockRejectedValueOnce(new Error('Cannot read source'))
  await visit()
  expect(dom.container.textContent).toContain('Cannot read source')
  await act(async () => old.resolve({ sources: [], next: null }))
  expect(dom.container.textContent).toContain('Cannot read source')
  const [from, to] = dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  await type(localMinute(1, 8), from!)
  await type(localMinute(1, 12), to!)
  await click('Grant access to 1 source')
  expect(subscribe).toHaveBeenCalledTimes(1)
  expect(subscribe.mock.calls[0]![0]).toMatchObject({ source: archive, expectedRetention: 'full', receiving: false, scope: { read: 'metadata' } })
  expect(dom.container.textContent).toContain('1 of 2 grants confirmed')
})

const second = { ...source, channelId: 'oc_reviews' }
const accessPanel = () => dom.container.querySelector('[data-settings-pane=context-access]:not([hidden])')!
const review = () => dom.container.querySelector('[aria-label="Grant selected sources"]')!
type Subscribe = UserContextParamsMap['context.subscribe']

const thirdSource = { ...source, channelId: 'oc_spec' }
const sourcesPanel = () => dom.container.querySelector('[data-settings-pane=context-sources]:not([hidden])')!
const goContext = (name: string) => dom.click('nav [data-settings-target="context-' + name + '"]')
const toggleSource = (id: string) => dom.click('[data-personal-source="' + id + '"] [role=checkbox]')

async function openPair(run: (controls: {
  fillPage(): Promise<void>
  pause(): Promise<unknown>
  rename(): Promise<void>
  requests: Subscribe[]
  grants(): Promise<ContextSubscription[]>
  revoke(id: string): Promise<unknown>
}) => Promise<void>, before?: (request: Subscribe) => Promise<void>, after?: (request: Subscribe) => Promise<void>) {
  await checkpointSourceSetupDrafts()
  const previous = await api.ui.readSourceSetupDraft()
  if (previous) await api.ui.writeSourceSetupDraft(previous.revision, null)
  const path = mkdtempSync(join(tmpdir(), 'agentmux-selected-'))
  const { host, collect, send } = settingsContextHost(path)
  const person: UserContextCaller = { assertCurrent: async () => {} }
  const requests: Subscribe[] = []
  try {
    for (const item of [source, second, thirdSource]) await host.owner.call('context.source', {
      source: item, displayName: item === source ? 'Design' : 'Reviews', enabled: true, retention: 'metadata', createOnly: true
    }, person)
    vi.mocked(api.userContext.call).mockImplementation(async (method, input) => {
      if (method === 'context.subscribe') {
        const request = input as Subscribe
        requests.push(request)
        await before?.(request)
        const result = await host.owner.call(method, request, person)
        await after?.(request)
        return result
      }
      if (method === 'context.accounts' && 'adapterId' in input)
        return { adapterId: input.adapterId, accountIds: [], custom: false, hasDefault: true }
      if (method === 'context.account') return account
      return host.owner.call(method, input, person)
    })
    await dom.render(<SettingsPanel initialSection="context-sources" onClose={() => {}} />)
    for (const item of [source, second]) await dom.click(`[data-personal-source="${item.channelId}"] [role=checkbox]`)
    await click('Review access')
    await choose('Reading level', 'full')
    await dom.click('[aria-label="Start receiving now"]')
    await run({
      requests,
      async fillPage() {
        for (let i = 0; i < 50; i++) await host.owner.call('context.subscribe', {
          userId: 'local', target: requests[0]!.target, subscriptionId: '00000000-0000-4000-8000-4000000000' + String(i).padStart(2, '0'),
          source: { ...source, channelId: 'oc_fixture_' + i }, receiving: false, scope: { read: 'metadata' }
        }, person)
      },
      async pause() {
        const { target, subscriptionId } = requests[0]!
        const [item] = (await host.owner.call('context.ls', { target, subscriptionId }, person)).subscriptions
        return host.owner.call('context.delivery', { target, subscriptionId, receiving: false, expectedRevision: item!.deliveryRevision ?? 0 }, person)
      },
      async rename() {
        const current = (await host.owner.call('context.sources', { source }, person)).sources[0]!
        await host.owner.call('context.source', {
          source, expectedRevision: current.revision, displayName: 'Revised design', enabled: true, retention: 'full'
        }, person)
      },
      grants: async () => (await host.owner.call('context.ls', { target: requests[0]!.target }, person)).subscriptions,
      revoke: subscriptionId => host.owner.call('context.revoke', { subscriptionId }, person)
    })
    expect(collect).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  } finally {
    host.close()
    rmSync(path, { recursive: true, force: true })
  }
}

it('reads only the changed source while reviewing a multi-source grant', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  await openPair(async ({ rename }) => {
    const calls = vi.mocked(api.userContext.call).mock.calls
    const before = calls.length
    await rename()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      watch.mock.calls.at(-1)![0]({ kind: 'source', source })
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(review().textContent).toContain('Revised design')
      expect(calls.slice(before).filter(([method, input]) => method === 'context.sources' && 'source' in input))
        .toEqual([['context.sources', { source }]])
    } finally { vi.useRealTimers() }
  })
})

it('retires the batch when the source selection is explicitly cleared but not on a detour', async () => {
  await openPair(async ({ requests }) => {
    await click('Change sources')
    await click('Access & Permissions', dom.container.querySelector('[data-settings-pane=context-sources]')!)
    expect(review().querySelector<HTMLSelectElement>('[aria-label="Reading level"]')?.value).toBe('full')
    await click('Change sources')
    await click('Clear selection')
    await click('Access & Permissions', dom.container.querySelector('[data-settings-pane=context-sources]')!)
    expect(review()).toBeNull()
    expect(requests).toEqual([])
    await checkpointSourceSetupDrafts()
    expect(await api.ui.readSourceSetupDraft()).toBeNull()
  })
})

it('reports each saved grant while another reply is still outstanding', async () => {
  const slow = deferred<void>()
  await openPair(async ({ grants, requests }) => {
    await click('Grant access to 2 sources')
    expect(await grants()).toHaveLength(1)
    expect(review().textContent).toContain('1 of 2 grants confirmed')
    expect(review().querySelector('[aria-label="Grant saved"] li')?.textContent).toContain(source.channelId)
    const sending = review().querySelector('[aria-label="New access"] li')
    expect(sending?.textContent).toContain(second.channelId)
    expect(sending?.textContent).toContain('Granting…')
    await act(async () => slow.resolve())
    expect(review().textContent).toContain('2 of 2 grants confirmed')
    expect(requests).toHaveLength(2)
  }, async request => { if (request.source.channelId === second.channelId) await slow.promise })
})

it('retries only the failed request after revoking a successful grant on the same page', async () => {
  let fail = true
  await openPair(async ({ requests, grants }) => {
    await click('Grant access to 2 sources')
    expect(review().textContent).toContain('Retry 1 source')
    await click('Revoke…', accessPanel())
    await click('Revoke access', accessPanel())
    expect(await grants()).toHaveLength(0)
    expect(review().textContent).not.toContain('Retry 2 sources')
    await click('Retry 1 source', review())
    expect(requests).toHaveLength(3)
    expect(requests[2]).toEqual(requests[1])
    expect(await grants()).toMatchObject([{ source: second, receiving: true, scope: { read: 'full' } }])
    expect(review().textContent).toContain('No longer shared')
    expect(review().textContent).not.toContain('Grant access to 1 source')
  }, async request => {
    if (fail && request.source.channelId === second.channelId) {
      fail = false
      throw new Error('No reply')
    }
  })
})

it('reconciles the batch receipt with a full refresh after an independent revocation', async () => {
  await openPair(async ({ requests, grants, revoke }) => {
    await click('Grant access to 2 sources')
    expect(review().textContent).toContain('2 of 2 grants confirmed')
    await revoke(requests[0]!.subscriptionId)
    await click('Refresh', accessPanel())
    expect(await grants()).toHaveLength(1)
    expect(review().textContent).toContain('1 of 2 grants confirmed')
    expect(review().textContent).toContain('No longer shared')
    expect(review().textContent).not.toContain('Done')
    expect(requests).toHaveLength(2)
  })
})

const visitPair = () => render(<Access {...props} navigationRequest={{ section: 'context-access',
  humanSources: [source, second].map(source => ({ source, retention: 'metadata' as const })) }} />)

it('keeps a newly verified source separate from a retry and preserves both requests', async () => {
  const { exact, subscribe } = batchFixture()
  const normal = exact.getMockImplementation()!
  exact.mockImplementationOnce(normal).mockRejectedValueOnce(new Error('Check failed'))
  subscribe.mockRejectedValueOnce(new Error('Missing receipt'))
  await visitPair()
  await click('Grant access to 1 source')
  expect(review().textContent).toContain('Retry 1 source')
  expect(review().textContent).toContain('Grant access to 1 source')
  await click('Retry 1 source')
  expect(subscribe.mock.calls[1]).toEqual(subscribe.mock.calls[0])
  expect(subscribe).toHaveBeenCalledTimes(2)
  await click('Grant access to 1 source')
  expect(subscribe.mock.calls[2]?.[0].source).toEqual(second)
})

it('checks existing access before offering new grants and distinguishes the resulting scopes', async () => {
  const { subscribe, grants } = batchFixture()
  const wait = deferred<void>()
  const invoke = vi.mocked(api.userContext.call)
  const originalCall = invoke.getMockImplementation()!
  let checking = true
  invoke.mockImplementation(async (method, input) => {
    if (method === 'context.ls' && 'target' in input && checking) {
      checking = false
      grants.set('first', { ...row(input.target), receiving: false, scope: { read: 'metadata' } })
      await wait.promise
    }
    return originalCall(method, input)
  })
  await visitPair()
  expect(review().textContent).not.toContain('Grant access to 2 sources')
  expect(review().textContent).toContain('Checking access')
  await choose('Reading level', 'full')
  await dom.click('[aria-label="Start receiving now"]')
  await act(async () => wait.resolve())
  await click('Grant access to 1 source')
  expect(subscribe.mock.calls.map(([item]) => item.source)).toEqual([second])
  expect(review().textContent).toContain('1 new')
  expect(review().textContent).toContain('1 already shared')
  const existing = review().querySelector('[aria-label="Already shared · unchanged"] li')
  expect(existing?.textContent).toContain(source.channelId)
  expect(existing?.textContent).toContain('Source retention · Metadata only')
  expect(existing?.textContent).toContain('Read access · Metadata only')
  expect(existing?.textContent).toContain('Paused')
  expectNamedActions(existing!, ['Manage receiving'], 'Design', source.accountId, source.channelId)
  expect(review().querySelector('[aria-label="Grant saved"] li')?.textContent).toContain('Receiving')
})

it('keeps known rows usable when a paged access check fails and retries only the lookup', async () => {
  const { subscribe } = batchFixture()
  const invoke = vi.mocked(api.userContext.call)
  const originalCall = invoke.getMockImplementation()!
  const later = deferred<UserContextResultMap['context.sharing']>()
  let checks = 0
  invoke.mockImplementation(async (method, input) => {
    if (method === 'context.sharing' && 'source' in input && input.source.channelId === second.channelId) {
      checks++
      if (checks === 1) return later.promise
      if (checks === 2) throw new Error('Lookup offline')
    }
    return originalCall(method, input)
  })
  await visitPair()
  expect(review().textContent).toContain('Checking access')
  expect(review().textContent).toContain('Grant access to 1 source')
  await click('Grant access to 1 source')
  expect(subscribe.mock.calls.map(([item]) => item.source)).toEqual([source])
  expect(review().textContent).toContain('Lookup offline')
  expect(review().textContent).toContain('Access unknown')
  await act(async () => later.resolve({ items: [], next: null }))
  expect(review().textContent).toContain('Lookup offline')
  await click('Retry check', review())
  expect(checks).toBe(3)
  expect(subscribe).toHaveBeenCalledTimes(1)
  expect(review().textContent).toContain('Grant access to 1 source')
  expect(review().textContent).not.toContain('Lookup offline')
})

it('shows in-flight and queued grants separately and keeps the four-write limit', async () => {
  const { subscribe } = batchFixture()
  const blocked = deferred<void>()
  const original = subscribe.getMockImplementation()!
  subscribe.mockImplementation(async request => { await blocked.promise; return original(request) })
  await render(<Access {...props} navigationRequest={{ section: 'context-access',
    humanSources: Array.from({ length: 6 }, (_, i) => ({ source: { ...source, channelId: 'oc_' + i }, retention: 'metadata' })) }} />)
  await click('Grant access to 6 sources')
  expect(subscribe).toHaveBeenCalledTimes(4)
  const states = [...review().querySelectorAll('li strong')].map(el => el.textContent)
  expect(states).toEqual(['Granting…', 'Granting…', 'Granting…', 'Granting…', 'Queued', 'Queued'])
  await act(async () => blocked.resolve())
  expect(subscribe).toHaveBeenCalledTimes(6)
  expect(review().textContent).toContain('6 of 6 grants confirmed')
})

it('requires a fresh choice if an already shared row disappears from the refreshed inventory', async () => {
  const { grants, subscribe } = batchFixture()
  fixtures = target => {
    if (!grants.size) grants.set('first', { ...row(target), receiving: false })
    return [...grants.values()]
  }
  await visitPair()
  expect(review().textContent).toContain('Already shared')
  await click('Grant access to 1 source')
  expect(review().textContent).toContain('2 of 2 grants confirmed')
  fixtures = () => []
  grants.clear()
  await click('Refresh')
  expect([...review().querySelectorAll('li')].map(item => item.textContent)).toEqual([
    expect.stringContaining('No longer shared'), expect.stringContaining('No longer shared')
  ])
  expect(review().textContent).not.toContain('Grant access to 1 source')
  expect(subscribe.mock.calls.map(([request]) => request.source)).toEqual([second])
})

it.each([true, false])('keeps a previously shared CLI archive out of the new live grant and exposes the correct next step (reading %s)', async receiving => {
  const { visit, subscribe, archive, grants } = batchFixture()
  fixtures = target => [
    { ...row(target), receiving, source: archive, scope: { read: 'metadata', range: { from: 1, to: 2 } } },
    ...grants.values()
  ]
  await visit()
  const existing = review().querySelector('[aria-label="Already shared · unchanged"] li')!
  const status = receiving ? 'Archive reading on' : 'Paused'
  expect(existing.querySelector('strong')?.textContent).toBe(status)
  expect(dom.container.querySelector('[data-subscription=first] .context-delivery strong')?.textContent).toBe(status)
  expect(existing.textContent).toContain('Read access · Metadata only · History only')
  expect(existing.querySelectorAll('time')).toHaveLength(2)
  if (!receiving) expectNamedActions(existing, ['Review archive access'], 'Design', archive.accountId, archive.channelId)
  expect(dom.container.querySelector('[aria-label="Start receiving now"]')).not.toBeNull()
  await dom.click('[aria-label="Start receiving now"]')
  await click('Grant access to 1 source')
  expect(subscribe.mock.calls.map(([input]) => input)).toMatchObject([{ source, receiving: true, scope: { read: 'metadata' } }])
  expect(subscribe.mock.calls[0]![0].scope?.range).toBeUndefined()
  expect(dom.container.textContent).toContain('Set up multiple hooks')
})

it('uses the selected grants to enable new rules only, and checks the same Host receipt after a dropped reply', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const path = mkdtempSync(join(tmpdir(), 'agentmux-hook-setup-'))
  const { host, send, collect } = settingsContextHost(path)
  const person: UserContextCaller = { assertCurrent: async () => {} }
  const selected = [source, { ...source, channelId: 'oc_more' }, { ...source, channelId: 'oc_paused' }]
  const grants: ContextSubscription[] = []
  const writes: AutomationHookParamsMap['automation.hook'][] = []
  try {
    for (const item of selected) await host.owner.call('context.source', {
      source: item, enabled: true, retention: 'metadata', createOnly: true
    }, person)
    vi.mocked(api.userContext.call).mockImplementation(async (method, input) => {
      if (method === 'context.subscribe') {
        const sub = await host.owner.call(method, input as UserContextParamsMap['context.subscribe'], person)
        grants.push(sub)
        return sub
      }
      return host.owner.call(method, input, person)
    })
    vi.spyOn(api.automation, 'call').mockImplementation(async (method, input) => {
      const result = await host.automationHooks.call(method, input, person)
      if (method === 'automation.hook') {
        writes.push(input as AutomationHookParamsMap['automation.hook'])
        if (writes.length === 1) throw Error('Reply lost after commit')
      }
      return result
    })
    await dom.render(<SettingsPanel initialSection="context-sources" onClose={() => {}} />)
    if (dom.container.querySelector('[data-settings-pane=context-sources] .source-grant-actions')) await click('Clear selection')
    for (const item of selected) await dom.click(`[data-personal-source="${item.channelId}"] [role=checkbox]`)
    await click('Review access')
    const access = dom.container.querySelector('[data-settings-pane=context-access]')!
    await dom.click('[aria-label="Start receiving now"]')
    await click('Grant access to 3 sources', access)
    const { target } = grants[0]!
    const paused = grants[2]!
    const prior = { target, subscriptionId: paused.subscriptionId, rule: {
      event: 'group' as const, thread: 'shared' as const, prompt: 'Leave unchanged', debounceMs: 1000, maxWaitMs: 2000, revision: 0
    } }
    await host.automationHooks.call('automation.hook', { ...prior, enabled: true }, person)
    await host.automationHooks.call('automation.hook', { ...prior, enabled: false, rule: { ...prior.rule, revision: 1 } }, person)
    await click('Set up multiple hooks', access)
    await choose('Batch event', 'group')
    await choose('Batch destination', 'hits')
    await type('Watch release decisions', access.querySelector<HTMLTextAreaElement>('[aria-label="Batch prompt"]')!)
    expect(access.textContent).toContain('No new message text')
    expect(access.textContent).toContain('Existing rule paused')
    expect(writes).toHaveLength(0)
    const first = grants[0]!
    const event = { kind: 'subscription', scopeId: contextScopeId(target), source: first.source, subscriptionId: first.subscriptionId } as const
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (const receiving of [false, true]) {
        await host.owner.call('context.delivery', { target, subscriptionId: first.subscriptionId, receiving,
          expectedRevision: (first.deliveryRevision ?? 0) + Number(receiving) }, person)
        watch.mock.calls.at(-1)![0](event)
        await act(async () => { await vi.advanceTimersByTimeAsync(200) })
        expect(access.querySelector('.hook-batch')?.textContent).toContain(receiving ? 'Enable 2 hooks' : 'Enable 1 hook')
        expect(access.querySelector<HTMLTextAreaElement>('[aria-label="Batch prompt"]')!.value).toBe('Watch release decisions')
        expect(writes).toHaveLength(0)
      }
    } finally { vi.useRealTimers() }
    await click('Enable 2 hooks', access)
    expect(writes).toHaveLength(2)
    expect(writes.map(write => write.subscriptionId).sort()).toEqual(grants.slice(0, 2).map(sub => sub.subscriptionId).sort())
    for (const write of writes) expect(write).toMatchObject({ target, enabled: true, rule: {
      event: 'group', prompt: 'Watch release decisions', revision: 0, thread: 'reuse', access: 'hits', debounceMs: 30000, maxWaitMs: 120000
    } })
    expect(access.textContent).toContain('1 of 2 changes confirmed')
    expect(access.textContent).toContain('Already enabled')
    await click('Recheck', access)
    expect(access.textContent).toContain('Enable 0 hooks')
    const { hooks } = await host.automationHooks.call('automation.hooks', { target }, person)
    for (const hook of hooks) {
      expect(hook.enabled).toBe(false)
      expect(hook.delegated).toBe(false)
      expect(hook.rules).toMatchObject([hook.subscriptionId === paused.subscriptionId
        ? { revision: 2, enabled: false, prompt: 'Leave unchanged' }
        : { revision: 1, enabled: true, prompt: 'Watch release decisions' }])
    }
    expect(writes).toHaveLength(2)
    expect(collect).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  } finally { host.close(); rmSync(path, { recursive: true }) }
})

async function chooseJustDesign() {
  await click('Change sources', review())
  await toggleSource(second.channelId)
  await click('Review access', sourcesPanel())
}

async function switchGrantHome(index: number) {
  const el = accessPanel().querySelector<HTMLSelectElement>('.mote-destination select')!
  await act(async () => { el.selectedIndex = index; el.dispatchEvent(new Event('change', { bubbles: true })) })
}

async function chooseSavedSource(id: string) {
  const el = accessPanel().querySelector<HTMLSelectElement>('[aria-label="Saved source"]')!
  await choose('Saved source', [...el.options].find(option => option.textContent?.includes(id))!.value)
}

it.each(['empty', 'changed', 'revoked'])('resumes the %s picker after visiting another Home without replaying a Sources choice', async mode => {
  await openPair(async ({ requests, grants }) => {
    await act(async () => directory(2))
    await switchGrantHome(1)
    await chooseJustDesign()
    await choose('Reading level', 'full')
    await dom.click('[aria-label="Start receiving now"]')
    if (mode === 'revoked') {
      await click('Grant read access', accessPanel())
      await click('Revoke…', accessPanel())
      await click('Revoke access', accessPanel())
    } else {
      await click('Change source', accessPanel())
      if (mode === 'changed') await chooseSavedSource(second.channelId)
    }
    await switchGrantHome(2)
    await switchGrantHome(1)
    if (mode === 'changed') {
      await click('Grant read access', accessPanel())
      expect(requests).toMatchObject([{ source: second, scope: { read: 'metadata' }, receiving: false }])
    } else {
      expect(accessPanel().querySelector('[aria-label="Saved source"]')).not.toBeNull()
      expect(accessPanel().querySelector('.context-grant-review')).toBeNull()
      if (mode === 'revoked') {
        expect(await grants()).toEqual([])
        expect(requests).toHaveLength(1)
        return
      }
      await chooseSavedSource(source.channelId)
      await click('Grant read access', accessPanel())
      expect(requests).toMatchObject([{ source, scope: { read: 'full' }, receiving: true }])
    }
    const { source: selected, receiving, scope, subscriptionId } = requests[0]!
    expect(await grants()).toMatchObject([{ source: selected, receiving, scope, subscriptionId }])
  })
})

it.each(['before clear', 'after clear', 'before edit'])('keeps the exact sent grant when its reply fails %s', async order => {
  const held = deferred<void>()
  let first = true
  await openPair(async ({ requests, grants }) => {
    await chooseJustDesign()
    await choose('Reading level', 'full')
    await dom.click('[aria-label="Start receiving now"]')
    await click('Grant read access', accessPanel())
    const fail = () => act(async () => held.reject(new Error('No reply')))
    if (order !== 'after clear') await fail()
    await goContext('sources')
    if (order === 'before edit') {
      await toggleSource(second.channelId)
      await toggleSource(second.channelId)
    } else {
      await click('Clear selection', sourcesPanel())
      if (order === 'after clear') await fail()
      await toggleSource(source.channelId)
    }
    await click('Review access', sourcesPanel())
    expect(requests).toHaveLength(1)
    expect(await grants()).toEqual([])
    await click('Grant read access', accessPanel())
    expect(requests[1]).toEqual(requests[0])
    expect(await grants()).toMatchObject([{ subscriptionId: requests[0]!.subscriptionId, source, scope: { read: 'full' }, receiving: true }])
  }, async () => { if (first) { first = false; await held.promise } })
})

it.each(['editor', 'subscriptions', 'sharing'])('rereads only the active %s inventory after the original grant editor leaves', async route => {
  const held = deferred<void>()
  await openPair(async ({ requests, grants }) => {
    await chooseJustDesign()
    await click('Grant read access', accessPanel())
    if (route === 'editor') {
      await goContext('sources')
      await toggleSource(source.channelId)
      await toggleSource(second.channelId)
      await click('Review access', sourcesPanel())
      await choose('Reading level', 'summary')
    } else await goContext(route)
    const panel = route === 'editor' ? accessPanel() :
      dom.container.querySelector('[data-settings-pane=context-' + route + ']:not([hidden])')!
    const rows = () => panel.querySelectorAll('[data-subscription], .sharing-row')
    expect(rows()).toHaveLength(0)
    const call = vi.mocked(api.userContext.call)
    call.mockClear()
    await act(async () => held.resolve())
    expect(call.mock.calls.filter(([name]) => name === 'context.ls' || name === 'context.sharing')).toEqual(
      route === 'sharing' ? [['context.sharing', {}]] : [['context.ls', { target: requests[0]!.target }]])
    expect(await grants()).toMatchObject([{ subscriptionId: requests[0]!.subscriptionId, source }])
    expect(rows()).toHaveLength(1)
    if (route === 'editor') {
      expect(panel.querySelector('.context-grant-target')?.textContent).toContain(second.channelId)
      expect(panel.querySelector<HTMLSelectElement>('[aria-label="Reading level"]')?.value).toBe('summary')
    }
  }, () => held.promise)
})

it('keeps a grant observed before leaving its Home even when a lost receipt arrives after revocation', async () => {
  const held = deferred<void>()
  await openPair(async ({ requests, revoke, grants }) => {
    await act(async () => directory(2))
    await switchGrantHome(1)
    await chooseJustDesign()
    await click('Grant read access', accessPanel())
    const id = requests[0]!.subscriptionId
    await click('Refresh', accessPanel())
    expect(accessPanel().querySelector('[data-subscription="' + id + '"]')).not.toBeNull()
    await switchGrantHome(2)
    await revoke(id)
    await act(async () => held.reject(new Error('Lost reply after commit')))
    await switchGrantHome(1)
    expect(accessPanel().textContent).toContain('Choose again')
    expect(accessPanel().textContent).not.toContain('Grant read access')
    expect(requests).toHaveLength(1)
    expect(await grants()).toEqual([])
  }, undefined, () => held.promise)
})

it('clears the current checked review without discarding an unrelated earlier batch', async () => {
  await openPair(async ({ requests }) => {
    await goContext('sources')
    for (const item of [thirdSource, source, second]) await toggleSource(item.channelId)
    await click('Review access', sourcesPanel())
    await choose('Reading level', 'summary')
    await goContext('sources')
    await click('Clear selection', sourcesPanel())
    for (const item of [source, second]) await toggleSource(item.channelId)
    await click('Review access', sourcesPanel())
    await click('Grant access to 2 sources', review())
    expect(requests.map(({ receiving, scope }) => [receiving, scope?.read])).toEqual([[true, 'full'], [true, 'full']])
  })
})

it('retires only the checked single grant on clear, including its unsent scope', async () => {
  await openPair(async ({ requests }) => {
    await chooseJustDesign()
    await choose('Reading level', 'full')
    await dom.click('[aria-label="Start receiving now"]')
    await goContext('sources')
    await click('Clear selection', sourcesPanel())
    await goContext('access')
    expect(accessPanel().querySelector('.context-grant-review')).toBeNull()
    await goContext('sources')
    await toggleSource(source.channelId)
    await click('Review access', sourcesPanel())
    await click('Grant read access', accessPanel())
    expect(requests).toMatchObject([{ source, scope: { read: 'metadata' }, receiving: false }])
  })
})

it.each([true, false])('keeps the need to reselect across a sharing detour after revoke (local %s)', async local => {
  await openPair(async ({ requests, grants, revoke }) => {
    await click('Grant access to 2 sources', review())
    if (local) {
      await click('Revoke…', accessPanel())
      await click('Revoke access', accessPanel())
    } else {
      await revoke(requests[0]!.subscriptionId)
      await click('Refresh', accessPanel())
    }
    expect(review().textContent).toContain('No longer shared')
    await goContext('sharing')
    await goContext('access')
    expect(review().textContent).toContain('Choose this source again')
    expect(review().textContent).not.toContain('Grant access to 1 source')
    expect(await grants()).toHaveLength(1)
    await click('Change sources', review())
    await click('Review access', sourcesPanel())
    await click('Grant access to 1 source', review())
    expect(await grants()).toHaveLength(2)
    expect(requests[2]!.subscriptionId).not.toBe(requests[0]!.subscriptionId)
  })
})

it.each([true, false])('reserves a pending grant across another selection (single %s) without blocking independent sources', async single => {
  const wait = deferred<void>()
  await openPair(async ({ requests, grants }) => {
    await click('Grant access to 2 sources', review())
    if (single) await chooseJustDesign()
    else {
      await click('Change sources', review())
      await toggleSource(second.channelId)
      await toggleSource(thirdSource.channelId)
      await click('Review access', sourcesPanel())
    }
    expect(accessPanel().textContent).toContain('Another request is in progress')
    if (single) expect(accessPanel().textContent).not.toContain('Grant read access')
    else {
      await click('Grant access to 1 source', review())
      expect(requests.map(r => r.source)).toEqual([source, second, thirdSource])
    }
    await act(async () => wait.resolve())
    expect(accessPanel().textContent).not.toContain('Another request is in progress')
    expect(accessPanel().textContent).toContain('Already shared')
    expect(requests.filter(r => r.source.channelId === source.channelId)).toHaveLength(1)
    expect(await grants()).toContainEqual(expect.objectContaining({ source, receiving: true, scope: { read: 'full' } }))
  }, async input => { if (input.source.channelId === source.channelId) await wait.promise })
})

it('distinguishes an existing single grant from an editable grant', async () => {
  await openPair(async ({ requests }) => {
    await click('Grant access to 2 sources', review())
    await click('Done', review())
    await goContext('sources')
    await click('Share with Mote…', sourcesPanel().querySelector('[data-personal-source=oc_selected]')!)
    expect(accessPanel().textContent).toContain('Already shared')
    expect(accessPanel().textContent).not.toContain('Grant read access')
    await click('View grant', accessPanel())
    expect(accessPanel().querySelectorAll('[data-subscription]')).toHaveLength(1)
    expect(requests).toHaveLength(2)
  })
})

it.each([true, false])('recognizes a saved grant by its request after the reply is lost (single %s)', async single => {
  await openPair(async ({ requests, grants }) => {
    if (single) await chooseJustDesign()
    await click(single ? 'Grant read access' : 'Grant access to 2 sources', accessPanel())
    // A lost acknowledgement requires immediate reconciliation.
    expect(accessPanel().textContent).not.toContain('Lost grant receipt')
    expect(accessPanel().textContent).toContain(single ? 'Grant saved' : '2 new · 0 already shared')
    expect(accessPanel().textContent).not.toContain('Grant read access')
    expect(await grants()).toHaveLength(single ? 1 : 2)
    expect(requests).toHaveLength(single ? 1 : 2)
  }, undefined, async input => { if (input.source.channelId === source.channelId) throw Error('Lost grant receipt') })
})

it('shows an observed write separately from its pending receipt and respects a subsequent revoke', async () => {
  const wait = deferred<void>()
  await openPair(async ({ requests, revoke, grants }) => {
    await click('Grant access to 2 sources', review())
    await click('Refresh', accessPanel())
    expect(review().textContent).toContain('2 new · 0 already shared')
    expect(review().textContent).toContain('Waiting for receipt')
    await revoke(requests[0]!.subscriptionId)
    await click('Refresh', accessPanel())
    await act(async () => wait.resolve())
    expect(review().textContent).toContain('No longer shared')
    expect(await grants()).toHaveLength(1)
  }, undefined, async input => { if (input.source.channelId === source.channelId) await wait.promise })
})

it.each([true, false])('refreshes source names and carries only acknowledged retention into review (single %s)', async single => {
  await openPair(async ({ rename, requests }) => {
    if (single) await chooseJustDesign()
    await rename()
    if (single) await click('Refresh', accessPanel())
    else {
      await click('Change sources', review())
      await click('Refresh', sourcesPanel())
      await click('Selected sources (2)', sourcesPanel())
      expect(sourcesPanel().querySelector('[aria-label="Selected sources"]')?.textContent).toContain('Revised design')
      await click('Review access', sourcesPanel())
    }
    await click('Use current retention', accessPanel())
    await goContext('sources')
    await click('Review access', sourcesPanel())
    expect(accessPanel().textContent).not.toContain('Use current retention')
    expect(requests).toEqual([])
    await click(single ? 'Grant read access' : 'Grant access to 2 sources', accessPanel())
    expect(requests[0]).toMatchObject({ source, expectedRetention: 'full' })
  })
})

it('offers receiving before batch hooks when every live grant is paused', async () => {
  await openPair(async ({ grants }) => {
    await dom.click('[aria-label="Start receiving now"]')
    await click('Grant access to 2 sources', review())
    expect(review().textContent).not.toContain('Set up multiple hooks')
    expect(review().textContent).toContain('Turn on receiving')
    await click('Manage receiving', review())
    await dom.click('[data-settings-pane=context-subscriptions] [data-subscription] [role=switch]')
    await goContext('access')
    expect(review().textContent).toContain('Set up multiple hooks')
    expect((await grants()).filter(s => s.receiving)).toHaveLength(1)
  })
})


it.each([true, false])('edits the receipt selection, preserves prior marks and clears the correct batch (unrelated %s)', async unrelated => {
  await openPair(async ({ requests }) => {
    await click('Change sources', review())
    await click('Clear selection', sourcesPanel())
    if (unrelated) await toggleSource(second.channelId)
    await click('Add source', sourcesPanel())
    await dom.click('[data-connector-instance="feishu:file"]')
    await click('Check account', sourcesPanel())
    await click('Enter ID', sourcesPanel())
    const input = sourcesPanel().querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')!
    await type(source.channelId, input)
    await click('Add ID', sourcesPanel())
    await type('oc_daily', input)
    await click('Save 2 sources', sourcesPanel())
    expect(sourcesPanel().querySelector('[data-saved-batch]')?.textContent).toContain('1 new · 1 already saved')
    await click('Review access for 2 sources', sourcesPanel())
    await choose('Reading level', 'full')
    await dom.click('[aria-label="Start receiving now"]')
    await click('Change sources', review())
    const marked = () => [...sourcesPanel().querySelectorAll('[data-personal-source]')]
      .filter(li => li.querySelector<HTMLInputElement>('[role=checkbox]')?.checked)
      .map(li => li.getAttribute('data-personal-source')).sort()
    expect(marked()).toEqual(['oc_daily', source.channelId])
    await toggleSource(source.channelId)
    await click('Clear selection', sourcesPanel())
    expect(marked()).toEqual([])
    await goContext('access')
    expect(review()).toBeNull()
    expect(requests).toEqual([])
    if (unrelated) {
      await goContext('sources')
      await click('Restore previous selection (1)', sourcesPanel())
      expect(marked()).toEqual([second.channelId])
    }
  })
})

it('distinguishes lookalike shares before a switch and reveals full IDs only on request', async () => {
  directory(1)
  await dom.render(<SettingsPanel initialSection="context-access" onClose={() => {}} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const items = ['Design', 'Reviews'].map((displayName, index) => {
    const original = shared(target)
    const chat = { ...source, channelId: 'oc_' + index + '_common' }
    return { ...original, subscription: { ...original.subscription, subscriptionId: 'share' + index, source: chat },
      personal: { ...original.personal!, source: chat, displayName } }
  })
  const context = vi.mocked(api.userContext.call)
  context.mockResolvedValueOnce({ items, next: null })
  await goContext('sharing')
  const pane = dom.container.querySelector('[data-settings-pane=context-sharing]')!
  const rows = pane.querySelectorAll('li')
  expect(rows.length).toBe(2)
  for (const [index, item] of items.entries()) {
    const title = item.personal.displayName
    expect(rows[index]!.querySelector('h3')?.textContent).toContain(title)
    expect(rows[index]!.querySelector('[role=switch]')?.getAttribute('aria-label')).toContain(title)
    expect(pane.textContent).not.toContain(item.personal.source.channelId)
  }
  await click('Show IDs', rows[1]!)
  expectNamedActions(rows[1]!, ['Hide IDs'], 'Reviews')
  expect(rows[1]!.textContent).toContain('oc_1_common')
  expect(rows[1]!.textContent).toContain(items[1]!.subscription.subscriptionId)
  expect(pane.textContent).not.toContain('oc_0_common')
  const disclosure = rows[1]!.querySelector<HTMLButtonElement>('button[aria-expanded=true]')!
  disclosure.focus()
  context.mockResolvedValueOnce({ items: items.map(item => ({ ...item })), next: null })
  await click('Refresh', pane)
  expect(disclosure.getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(disclosure)
  expect(rows[1]!.textContent).toContain('oc_1_common')
  await click('Hide IDs', rows[1]!)
  expect(pane.textContent).not.toContain(source.accountId)
  expect(context.mock.calls.some(([method]) => method === 'context.delivery')).toBe(false)
})

it('keeps a pending single request out of the next batch and releases it after failure', async () => {
  const wait = deferred<void>()
  await openPair(async ({ requests, grants }) => {
    await chooseJustDesign()
    await click('Grant read access', accessPanel())
    await goContext('sources')
    await toggleSource(second.channelId)
    await click('Review access', sourcesPanel())
    expect(review().textContent).toContain('Another request is in progress')
    await click('Grant access to 1 source', review())
    expect(requests.map(r => r.source)).toEqual([source, second])
    await act(async () => wait.reject(new Error('Offline')))
    expect(review().textContent).not.toContain('Another request is in progress')
    expect(review().textContent).toContain('Grant access to 1 source')
    expect(await grants()).toMatchObject([{ source: second }])
  }, async input => { if (input.source.channelId === source.channelId) await wait.promise })
})

it('requires a deliberate new selection after a viewed single grant disappears', async () => {
  await openPair(async ({ requests, revoke }) => {
    await click('Grant access to 2 sources', review())
    await click('Done', review())
    await goContext('sources')
    const row = sourcesPanel().querySelector('[data-personal-source=oc_selected]')!
    await click('Share with Mote…', row)
    expect(accessPanel().textContent).toContain('Already shared')
    await revoke(requests[0]!.subscriptionId)
    await goContext('sharing')
    await goContext('access')
    expect(accessPanel().textContent).toContain('No longer shared')
    expect(accessPanel().textContent).not.toContain('Grant read access')
    await click('Choose again', accessPanel())
    expect(accessPanel().querySelector('.context-grant-review')).toBeNull()
    expect(requests).toHaveLength(2)
  })
})

it.each(['switch', 'edit'])('clears the linked unsent policy after an intervening %s', async path => {
  await openPair(async ({ requests }) => {
    if (path === 'switch') {
      await chooseJustDesign()
      await choose('Reading level', 'full')
      await dom.click('[aria-label="Start receiving now"]')
      await click('Check a new account', accessPanel())
    }
    await goContext('sources')
    if (path === 'edit') await toggleSource(second.channelId)
    await click('Clear selection', sourcesPanel())
    await goContext('access')
    if (path === 'switch') {
      await click('Use a saved source', accessPanel())
      expect(accessPanel().querySelector('[aria-label="Saved source"]')).not.toBeNull()
      expect(accessPanel().textContent).not.toContain('Grant read access')
    } else {
      await goContext('sources')
      await toggleSource(source.channelId)
      await toggleSource(second.channelId)
      await click('Review access', sourcesPanel())
      await click('Grant access to 2 sources', review())
      expect(requests.map(({ receiving, scope }) => [receiving, scope?.read])).toEqual([[false, 'metadata'], [false, 'metadata']])
    }
  })
})

it.each(['toggle', 'details', 'same', 'sources'])('requires one explicit choice after revocation through %s', async path => {
  await openPair(async ({ requests, grants }) => {
    await chooseJustDesign()
    await click('Grant read access', accessPanel())
    await goContext('sources')
    await click('Review access', sourcesPanel())
    if (path === 'details') await click('View grant', accessPanel())
    await click('Revoke…', accessPanel())
    await click('Revoke access', accessPanel())
    if (path === 'details') await click('Show all', accessPanel())
    if (path === 'toggle') {
      await click('Check a new account', accessPanel())
      await click('Use a saved source', accessPanel())
    }
    expect(accessPanel().textContent).toContain('Choose again')
    expect(accessPanel().textContent).not.toContain('Grant read access')
    if (path === 'sources') {
      await goContext('sources')
      await click('Review access', sourcesPanel())
    } else {
      await click('Choose again', accessPanel())
      const field = accessPanel().querySelector<HTMLSelectElement>('[aria-label="Saved source"]')!
      await choose('Saved source', [...field.options].find(o => o.textContent?.includes(source.channelId))!.value)
    }
    await click('Grant read access', accessPanel())
    expect(requests).toHaveLength(2)
    expect(requests[1]!.subscriptionId).not.toBe(requests[0]!.subscriptionId)
    expect(await grants()).toMatchObject([{ source, receiving: false }])
  })
})

it('does not restore a revoked grant or its actions when the original reply arrives', async () => {
  const late = deferred<void>()
  await openPair(async ({ grants }) => {
    await chooseJustDesign()
    await dom.click('[aria-label="Start receiving now"]')
    await click('Grant read access', accessPanel())
    await click('Refresh', accessPanel())
    await click('Revoke…', accessPanel())
    await click('Revoke access', accessPanel())
    await act(async () => late.resolve())
    expect(accessPanel().textContent).not.toMatch(/Grant saved for|Manage receiving|Set up hooks/)
    expect(accessPanel().textContent).toContain('no longer shared')
    expect(await grants()).toEqual([])
  }, undefined, () => late.promise)
})

it('distinguishes switching modes from granting only the ready source', async () => {
  await openPair(async ({ requests, rename }) => {
    await rename()
    await click('Refresh', accessPanel())
    expect(review().querySelector('.context-grant-review')?.textContent).toContain('Only Reviews')
    await click('Switch to single grant', review())
    expect(review()).toBeNull()
    expect(requests).toEqual([])
  })
})

it('shows the same personal name at confirmation and on receipt without sending it to the Mote', async () => {
  await openPair(async ({ requests }) => {
    await chooseJustDesign()
    expect(accessPanel().querySelector('.context-grant-target')?.textContent).toContain('Design')
    await click('Grant read access', accessPanel())
    expect(accessPanel().querySelector('.context-detail')?.textContent).toContain('Design')
    expect(requests[0]).not.toHaveProperty('displayName')
    expect(requests[0]?.source).toEqual(source)
    await click('Manage receiving', accessPanel())
    expect(dom.container.querySelector('[data-settings-pane=context-subscriptions] [data-subscription] h3')?.textContent).toContain('Design')
  })
})

it('keeps the current personal name in the result, subscription and batch hook review', async () => {
  await openPair(async ({ rename }) => {
    await rename()
    await click('Refresh', accessPanel())
    await click('Use current retention', review())
    await click('Grant access to 2 sources', review())
    expect(review().querySelector('li h3')?.textContent).toContain('Revised design')
    expect(accessPanel().querySelector('[data-subscription]')?.parentElement?.textContent).toContain('Revised design')
    await click('Set up multiple hooks', review())
    expect(review().textContent?.match(/Revised design/g)?.length).toBeGreaterThan(1)
  })
})


it('checks manual entry against the same off-page grant as the saved source', async () => {
  await openPair(async ({ requests, fillPage }) => {
    await chooseJustDesign()
    await click('Grant read access', accessPanel())
    await fillPage()
    await goContext('sources')
    await click('Review access', sourcesPanel())
    expect(accessPanel().querySelector('[data-subscription="' + requests[0]!.subscriptionId + '"]')).toBeNull()
    expect(accessPanel().textContent).toContain('View grant')
    await click('Check a new account', accessPanel())
    await dom.click('[data-settings-pane=context-access] [data-connector-instance="feishu:file"]')
    await click('Check account', accessPanel())
    if (accessPanel().textContent?.includes('Enter ID')) await click('Enter ID', accessPanel())
    const input = accessPanel().querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')!
    const calls = vi.mocked(api.userContext.call).mock.calls
    const start = calls.length
    const lookups = () => calls.slice(start).filter(([method]) => method === 'context.sharing')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (let i = 1; i <= source.channelId.length; i++) await type(source.channelId.slice(0, i), input)
      expect(lookups()).toEqual([])
      await act(async () => vi.advanceTimersByTimeAsync(500))
      expect(lookups()).toEqual([['context.sharing', { source }]])
      expect(accessPanel().textContent).toContain('View grant')
      await type(source.channelId + 'x', input)
      expect(accessPanel().textContent).not.toContain('View grant')
      await type(source.channelId, input)
      await act(async () => vi.advanceTimersByTimeAsync(500))
      expect(lookups()).toHaveLength(2)
    } finally { vi.useRealTimers() }
    expect(accessPanel().textContent).toContain('View grant')
    expect(accessPanel().textContent).not.toContain('Grant read access')
    expect(requests).toHaveLength(1)
  })
})

it('keeps receiving paused and hides hook setup after a delayed receipt', async () => {
  const late = deferred<void>()
  await openPair(async ({ pause, grants }) => {
    await chooseJustDesign()
    await dom.click('[aria-label="Start receiving now"]')
    await click('Grant read access', accessPanel())
    await click('Refresh', accessPanel())
    await pause()
    await click('Refresh', accessPanel())
    await act(async () => late.resolve())
    expect(accessPanel().textContent).toContain('Paused')
    expect(accessPanel().textContent).not.toContain('Set up hooks')
    expect(await grants()).toMatchObject([{ source, receiving: false }])
  }, undefined, () => late.promise)
})

async function failSharingRefresh() {
  const invoke = vi.mocked(api.userContext.call)
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation(async (method, input) => {
    if (method === 'context.ls') throw new Error('Inventory unavailable')
    return original(method, input)
  })
  try {
    await click('Refresh', accessPanel())
    return [...accessPanel().querySelectorAll('button')].filter(button => !button.matches(':disabled')).map(button => button.textContent)
  } finally { invoke.mockImplementation(original) }
}

it.each(['single', 'batch'])('requires reselection after confirmed removal even when the next read fails (%s)', async mode => {
  await openPair(async ({ requests, revoke, grants }) => {
    const single = mode === 'single'
    if (single) await chooseJustDesign()
    await click(single ? 'Grant read access' : 'Grant access to 2 sources', accessPanel())
    if (single) {
      await goContext('sources')
      await click('Review access', sourcesPanel())
    }
    await revoke(requests[0]!.subscriptionId)
    await click('Refresh', accessPanel())
    expect(accessPanel().textContent).toContain('No longer shared')
    const buttons = await failSharingRefresh()
    expect(buttons).toContain('Retry check')
    expect(buttons.filter(text => /grant via Host|^Grant (read )?access/.test(text ?? ''))).toEqual([])
    expect(accessPanel().textContent).toContain('Current access is unconfirmed')
    await click('Retry check', accessPanel())
    expect(accessPanel().textContent).toContain('No longer shared')
    expect(requests).toHaveLength(single ? 1 : 2)
    expect(await grants()).toHaveLength(single ? 0 : 1)
  })
})

it('preserves explicit Host verification when a new source lookup fails', async () => {
  await openPair(async ({ requests }) => {
    await chooseJustDesign()
    expect(await failSharingRefresh()).toContain('Check and grant via Host')
    expect(requests).toHaveLength(0)
    await click('Check and grant via Host', accessPanel())
    expect(requests).toMatchObject([{ source, receiving: false }])
  })
})

it.each(['refresh', 'sharing', 'newer revision', 'late inventory'])('keeps one delivery operation across %s', async path => {
  await openPair(async ({ requests, grants }) => {
    await click('Grant access to 2 sources', review())
    const { target, subscriptionId } = requests[0]!
    const fromSharing = path === 'sharing'
    await goContext(fromSharing ? 'sharing' : 'subscriptions')
    const panel = () => dom.container.querySelector('[data-settings-pane=context-subscriptions]:not([hidden])')!
    const line = () => panel().querySelector('[data-subscription="' + subscriptionId + '"]')!
    const toggle = () => line().querySelector<HTMLInputElement>('[role=switch]')!
    const hold = deferred<void>(), list = deferred<void>()
    const client = vi.mocked(api.userContext.call)
    const send = client.getMockImplementation()!
    const newer = path === 'newer revision'
    let writes = 0
    client.mockImplementation(async (method, input) => {
      if (method === 'context.delivery') {
        writes++
        if (!newer) await hold.promise
      }
      const result = await send(method, input)
      if (method === 'context.delivery' && newer) await hold.promise
      if (method === 'context.ls' && path === 'late inventory') await list.promise
      return result
    })
    if (fromSharing) {
      const control = [...dom.container.querySelectorAll<HTMLInputElement>('.sharing-row [role=switch]')]
        .find(e => e.getAttribute('aria-label')?.includes('Design'))!
      await act(async () => control.click())
      await click('Subscriptions', control.closest('.sharing-row')!)
    } else {
      await act(async () => toggle().click())
      if (newer) {
        await send('context.delivery', { target, subscriptionId, receiving: true, expectedRevision: 1 })
        await goContext('sources')
        await goContext('subscriptions')
      } else await click('Refresh', panel())
    }
    const checkPending = path !== 'late inventory' && !newer
    const locked = !checkPending || toggle().disabled && !line().textContent?.includes('Sync now')
    if (checkPending && !toggle().disabled) await act(async () => toggle().click())
    await act(async () => hold.resolve())
    await act(async () => list.resolve())
    const current = (await grants()).find(item => item.subscriptionId === subscriptionId)!
    expect(current).toMatchObject({ receiving: newer, deliveryRevision: newer ? 2 : 1 })
    expect({ locked, writes, checked: toggle().checked, sync: line().textContent?.includes('Sync now') })
      .toEqual({ locked: true, writes: 1, checked: newer, sync: newer })
  })
})

it('does not restore a revoked row from a late batch receipt after leaving the batch', async () => {
  const late = deferred<void>()
  await openPair(async ({ requests, revoke, grants }) => {
    await click('Grant access to 2 sources', review())
    const id = requests[0]!.subscriptionId
    await click('Switch to single grant', review())
    await revoke(id)
    await goContext('sharing')
    await goContext('access')
    const present = () => accessPanel().querySelector('[data-subscription="' + id + '"]')
    expect(present()).toBeNull()
    await act(async () => late.resolve())
    expect(await grants()).toMatchObject([{ source: second }])
    expect(present()).toBeNull()
  }, undefined, async req => { if (req.source.channelId === source.channelId) await late.promise })
})

it.each(['single', 'batch', 'single retention', 'batch retention'])('ends a lost request on confirmed revocation and allows a fresh selection (%s)', async mode => {
  const single = mode.startsWith('single')
  const changed = mode.endsWith('retention')
  const late = deferred<void>()
  let first = true
  await openPair(async ({ requests, revoke, grants, rename }) => {
    if (single) await chooseJustDesign()
    await click(single ? 'Grant read access' : 'Grant access to 2 sources', accessPanel())
    const id = requests[0]!.subscriptionId
    expect((await grants()).some(item => item.subscriptionId === id)).toBe(true)
    await revoke(id)
    if (changed) await rename()
    await act(async () => late.reject(Error('Lost reply after commit')))
    if (changed) {
      await click('Use current retention', accessPanel())
      await goContext('sources')
      await click('Review access', sourcesPanel())
    }
    expect(requests).toHaveLength(single ? 1 : 2)
    await click(single ? 'Grant read access' : 'Retry 1 source', accessPanel())
    expect(requests.at(-1)).toEqual(changed ? { ...requests[0], expectedRetention: 'full' } : requests[0])
    expect((await grants()).filter(item => item.source.channelId === source.channelId)).toEqual([])
    expect(accessPanel().textContent).toContain('This grant was revoked.')
    expect(accessPanel().textContent).toContain('Choose this source again')
    await goContext('sources')
    await click('Review access', sourcesPanel())
    await click(single ? 'Grant read access' : 'Grant access to 1 source', accessPanel())
    expect(requests.at(-1)!.subscriptionId).not.toBe(id)
    expect((await grants()).filter(item => item.source.channelId === source.channelId)).toHaveLength(1)
  }, undefined, async req => {
    if (first && req.source.channelId === source.channelId) { first = false; await late.promise }
  })
})

it('keeps the original choice when switching Homes after revoke', async () => {
  await openPair(async ({ requests, revoke, grants }) => {
    await chooseJustDesign()
    await click('Grant read access', accessPanel())
    await goContext('sources')
    await click('Review access', sourcesPanel())
    expect(accessPanel().textContent).toContain('Already shared')
    await revoke(requests[0]!.subscriptionId)
    await click('Refresh', accessPanel())
    expect(accessPanel().textContent).toContain('Choose again')
    await act(async () => directory(2))
    for (const index of [2, 1]) await act(async () => {
      const el = accessPanel().querySelector<HTMLSelectElement>('.mote-destination select')!
      el.selectedIndex = index
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(accessPanel().textContent).toContain('Choose again')
    expect(requests).toHaveLength(1)
    expect(await grants()).toEqual([])
  })
})

it('keeps the original choice when returning to the unedited manual ID after revoke', async () => {
  await render(<Access {...props} />)
  await chooseAccount()
  await click('Enter ID')
  await enterId(source.channelId)
  expect(dom.container.textContent).toContain('Already shared')
  fixtures = noGrants
  await click('Refresh')
  expect(dom.container.textContent).toContain('Choose again')
  await click('Browse conversations')
  await click('Enter ID')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')?.value).toBe(source.channelId)
  expect(dom.container.textContent).toContain('Choose again')
  expect(dom.container.textContent).not.toContain('Grant read access')
})

it('distinguishes same-name grants with matching suffixes in visible and spoken actions', async () => {
  directory(1)
  await dom.render(<SettingsPanel initialSection="context-access" onClose={() => {}} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const items = [0, 1].map(index => {
    const row = shared(target)
    const chat = { ...source, channelId: 'oc_' + index + '_common' }
    return { ...row, subscription: { ...row.subscription, subscriptionId: 'shared-' + index + '-end001', source: chat },
      personal: { ...row.personal!, source: chat, displayName: 'Ops' } }
  })
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ items, next: null })
  await goContext('sharing')
  const rows = [...dom.container.querySelectorAll('.sharing-row')]
  expect(rows).toHaveLength(2)
  for (const [index, row] of rows.entries()) {
    const channel = items[index]!.subscription.source.channelId
    expectNamedActions(row, ['Show IDs', 'Collection & activity', 'Subscriptions', 'More actions', 'Same conversation',
      'Hooks', 'Permissions', 'Revoke…'], 'Ops', moteTopics[0]!.title, channel, source.accountId)
    for (const coordinate of [channel, source.accountId]) {
      expect(row.querySelector('.context-home')?.textContent).toContain(coordinate)
      expect(row.querySelector('[role=switch]')?.getAttribute('aria-label')).toContain(coordinate)
    }
  }
})

it('names the exact grant when a conversation has two unavailable recipients', async () => {
  await render(<Subscriptions {...props} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  const items = ['one', 'two'].map(id => {
    const item = shared({ ...target, zoneId: 'unavailable-' + id })
    return { ...item, subscription: { ...item.subscription, subscriptionId: 'grant-' + id } }
  })
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ items, next: null })
  await render(<Sharing {...props} />)
  const rows = dom.container.querySelectorAll('.sharing-row')
  for (const [index, { subscription }] of items.entries()) {
    expectNamedActions(rows[index]!, ['Mote settings', 'Revoke…'], 'Home unavailable', subscription.subscriptionId)
  }
})

it('finds sharing and source selection using everyday search terms', async () => {
  const { settingsCatalog } = await import('../src/renderer/src/components/settings/settings-modules')
  const results = (query: string) => settingsCatalog.navigation(query).results.map(row => row.module.id)
  expect(results('share')).toContain('context-sharing')
  expect(results('来源')).toContain('context-sources')
})

it.each([true, false])('loads names once when returning via Sharing to review sources (single %s)', async single => {
  await openPair(async ({ requests }) => {
    await click('Grant access to 2 sources', review())
    await goContext('sharing')
    await click('Grant access', dom.container.querySelector('[data-settings-pane=context-sharing]')!)
    if (single) await toggleSource(second.channelId)
    const client = vi.mocked(api.userContext.call)
    client.mockClear()
    await click('Review access', sourcesPanel())
    expect(accessPanel().textContent).toContain('Already shared')
    const reads = client.mock.calls.filter(([method]) => method === 'context.sources')
    expect(reads.filter(([, input]) => !('source' in input))).toHaveLength(1)
    expect(reads.filter(([, input]) => 'source' in input)).toHaveLength(single ? 1 : 2)
    expect(requests).toHaveLength(2)
  })
})
it.each(['before', 'after'])('keeps a retry immutable when granting an edited scope %s the retry', async order => {
  const { exact, subscribe } = batchFixture()
  exact.mockImplementationOnce(exact.getMockImplementation()!).mockRejectedValueOnce(new Error('Cannot check Reviews'))
  subscribe.mockRejectedValueOnce(new Error('Missing Design receipt'))
  await visitPair()
  await choose('Reading level', 'full')
  await dom.click('[aria-label="Start receiving now"]')
  await click('Grant access to 1 source', review())
  const original = subscribe.mock.calls[0]![0]
  expect(original).toMatchObject({ source, receiving: true, scope: { read: 'full' } })

  await choose('Reading level', 'summary')
  await dom.click('[aria-label="Start receiving now"]')
  expect(review().textContent).toContain('Retry 1 source')
  if (order === 'before') await click('Grant access to 1 source', review())
  await click('Retry 1 source', review())
  if (order === 'after') await click('Grant access to 1 source', review())
  expect(subscribe).toHaveBeenCalledTimes(3)
  const edited = subscribe.mock.calls[order === 'before' ? 1 : 2]![0]
  expect(edited).toMatchObject({ source: second, receiving: false, scope: { read: 'summary' } })
  expect(edited.subscriptionId).not.toBe(original.subscriptionId)
  expect(subscribe.mock.calls[order === 'before' ? 2 : 1]![0]).toEqual(original)
})

it.each(['unsent', 'confirmed', 'pending', 'unconfirmed'])(
  'clears only unsent limits when the first grant is %s', async state => {
    const late = deferred<void>()
    const retry = state === 'pending' || state === 'unconfirmed'
    let hold = retry
    await openPair(async ({ requests, grants }) => {
      const client = vi.mocked(api.userContext.call)
      const send = client.getMockImplementation()!
      if (state !== 'unsent') {
        client.mockImplementation(async (method, input) => {
          if (method === 'context.sources' && 'source' in input && input.source?.channelId === second.channelId)
            throw new Error('Cannot check Reviews')
          return send(method, input)
        })
        await click('Refresh', accessPanel())
        await click('Grant access to 1 source', review())
        expect(requests).toMatchObject([{ source, receiving: true, scope: { read: 'full' } }])
      }
      const fail = () => act(async () => late.reject(new Error('Missing Design receipt')))
      if (state === 'unconfirmed') await fail()
      await goContext('sources')
      await click('Clear selection', sourcesPanel())
      if (state === 'pending') await fail()
      client.mockImplementation(send)
      await toggleSource(source.channelId)
      await toggleSource(second.channelId)
      await click('Review access', sourcesPanel())
      expect(review().querySelector<HTMLSelectElement>('[aria-label="Reading level"]')?.value).toBe('metadata')
      expect(review().querySelector<HTMLInputElement>('[aria-label="Start receiving now"]')?.checked).toBe(false)
      await click(state === 'unsent' ? 'Grant access to 2 sources' : 'Grant access to 1 source', review())
      expect(requests).toHaveLength(2)
      expect(requests[1]).toMatchObject({ source: second, receiving: false, scope: { read: 'metadata' } })
      if (retry) {
        await click('Retry 1 source', review())
        expect(requests[2]).toEqual(requests[0])
      }
      expect(requests).toHaveLength(retry ? 3 : 2)
      expect(await grants()).toHaveLength(2)
    }, async request => {
      if (hold && request.source.channelId === source.channelId) {
        hold = false
        await late.promise
      }
    })
  }
)

it('retires a grant confirmed by read-back while preserving the unresolved request for its sibling', async () => {
  let failSecond = true, loseFirst = true
  await openPair(async ({ requests, revoke, grants }) => {
    await click('Grant access to 2 sources', review())
    expect(await grants()).toMatchObject([{ source, subscriptionId: requests[0]!.subscriptionId }])
    expect(review().textContent).toContain('1 of 2 grants confirmed')
    await revoke(requests[0]!.subscriptionId)
    await click('Refresh', accessPanel())
    expect(review().textContent).toContain('No longer shared')
    await goContext('sources')
    await click('Review access', sourcesPanel())
    expect(review().textContent).toContain('Grant access to 1 source')
    expect(review().textContent).toContain('Retry 1 source')
    await click('Grant access to 1 source', review())
    await click('Retry 1 source', review())
    expect(requests).toHaveLength(4)
    expect(requests[2]!.source).toEqual(source)
    expect(requests[2]!.subscriptionId).not.toBe(requests[0]!.subscriptionId)
    expect(requests[3]).toEqual(requests[1])
    expect(await grants()).toHaveLength(2)
  }, async request => {
    if (failSecond && request.source.channelId === second.channelId) {
      failSecond = false
      throw new Error('Reviews unavailable')
    }
  }, async request => {
    if (loseFirst && request.source.channelId === source.channelId) {
      loseFirst = false
      throw new Error('Design receipt lost after commit')
    }
  })
})

it.each(['before', 'after'])('allows archive date edits when an independent request fails %s the live grant', async order => {
  const { visit, archive, subscribe } = batchFixture()
  const late = deferred<Awaited<ReturnType<typeof subscribe>>>()
  subscribe.mockImplementationOnce(() => late.promise)
  await render(<Access {...props} navigationRequest={{
    section: 'context-access', humanSource: { source: archive, retention: 'full' }
  }} />)
  const [from, to] = dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  await type(localMinute(1, 8), from!)
  await type(localMinute(2, 8), to!)
  await click('Grant read access')
  expect(subscribe).toHaveBeenCalledTimes(1)
  await visit()
  expect(review().textContent).toContain('Another request is in progress')
  if (order === 'after') await click('Grant access to 1 source', review())
  await act(async () => late.reject(new Error('Archive unavailable')))

  const dates = review().querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  expect(dates).toHaveLength(2)
  for (const input of dates) expect(input.closest('fieldset[disabled], input[disabled]')).toBeNull()
  const start = localMinute(3, 9), end = localMinute(4, 10)
  await type(start, dates[0]!)
  await type(end, dates[1]!)
  await click(order === 'after' ? 'Grant access to 1 source' : 'Grant access to 2 sources', review())
  expect(subscribe).toHaveBeenCalledTimes(3)
  expect(subscribe.mock.calls[2]![0]).toMatchObject({
    source: archive, expectedRetention: 'full', scope: { range: { from: Date.parse(start), to: Date.parse(end) } }
  })
})

it.each(['selection', 'disclosure', 'approval'])('keeps a paused original out of cross-chat sharing at %s', async step => {
  const path = mkdtempSync(join(tmpdir(), 'agentmux-approval-'))
  const { host, collect, send } = settingsContextHost(path)
  const person: UserContextCaller = { assertCurrent: async () => {} }
  const call = <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => host.owner.call(method, input, person)
  try {
    await render(<Access {...props} />)
    const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
    for (const [subscriptionId, chat] of [['destination', source], ['origin', second]] as const)
      await call('context.subscribe', { target, subscriptionId, source: chat, userId: 'local', receiving: true, scope: { read: 'full' } })
    const origin = { subscriptionId: 'origin' }
    collect.mockResolvedValueOnce({ cursor: '1', more: false, events: [{ ...original, at: Date.now() }] })
    await call('context.sync', origin)
    const pause = () => call('context.delivery', { ...origin, target, expectedRevision: 0, receiving: false })
    if (step === 'selection') await pause()
    const bridge = vi.mocked(api.userContext.call).mockImplementation(call)
    await click('Refresh')
    await click('Message approval', dom.container.querySelector('[data-subscription="destination"]')!)
    const form = dom.container.querySelector('.context-approval')!
    if (step === 'selection') {
      const option = form.querySelector<HTMLOptionElement>('[aria-label="Message source"] option[value="origin"]')!
      expect(option.disabled).toBe(true)
      expect(option.textContent).toContain('Paused')
      expect(form.textContent).toContain('Subscriptions')
      const [event] = (await call('context.events', origin)).events
      expect((await call('context.read', { ...origin, sequence: event!.sequence })).event.text).toBe(original.text)
      await enterDraft()
      await click('Approve this message', form)
      expect(bridge.mock.calls.some(([method]) => method === 'context.disclose')).toBe(false)
      expect(form.textContent).toContain('Approved for one send')
    } else {
      await choose('Message source', origin.subscriptionId)
      await click('Browse messages', form)
      await dom.click('[data-original]')
      await enterDraft()
      if (step === 'approval') await click('Allow disclosure', form)
      const label = step === 'approval' ? 'Approve this message' : 'Allow disclosure'
      const method = step === 'approval' ? 'context.approve' : 'context.disclose'
      const requests = () => bridge.mock.calls.filter(([name]) => name === method).map(([, input]) => input)
      const paused = await pause()
      await click(label, form)
      expect(requests()).toHaveLength(1)
      expect(form.textContent).not.toContain('Confirmation pending')
      expect(form.querySelector('[role=alert]')?.textContent).toContain('Subscriptions')
      expect(form.querySelector('.context-exact-message')?.textContent).toBe(exact)
      await call('context.delivery', { ...origin, target, expectedRevision: paused.deliveryRevision!, receiving: true })
      await click(label, form)
      expect(requests()).toHaveLength(2)
      expect(requests()[1]).toEqual(requests()[0])
      expect(form.textContent).toContain(step === 'approval' ? 'Approved for one send' : 'Disclosure allowed')
    }
    expect(send).not.toHaveBeenCalled()
  } finally {
    host.close()
    rmSync(path, { recursive: true, force: true })
  }
})

it.each(['stay', 'switch', 'remount', 'switch then remount'])('reads the inventory once after the entire batch settles (%s)', async path => {
  const wait = deferred<void>()
  await openPair(async ({ requests, grants }) => {
    const reads = () => vi.mocked(api.userContext.call).mock.calls.filter(([method]) => method === 'context.ls').length
    const initial = reads()
    await click('Grant access to 2 sources', review())
    expect(reads()).toBe(initial)
    expect(await grants()).toHaveLength(1)
    if (path.includes('switch')) await click('Switch to single grant', review())
    if (path.includes('remount')) {
      await act(async () => directory(2))
      await switchGrantHome(2)
      await switchGrantHome(1)
    }
    const before = reads()
    await act(async () => wait.resolve())
    expect(reads() - before).toBe(1)
    expect(await grants()).toHaveLength(2)
    for (const { subscriptionId } of requests)
      expect(accessPanel().querySelector('[data-subscription="' + subscriptionId + '"]')).not.toBeNull()
  }, async request => { if (request.source.channelId === second.channelId) await wait.promise })
})

async function withApprovalDraft(run: (controls: {
  form(): Element
  pause(): Promise<unknown>
  changeOriginal(change: 'edit' | 'withdraw'): Promise<void>
  moveOriginalOffPage(): void
  addOriginal(): Promise<void>
  loseDisclosureReply(): void
  revoke(subscriptionId: string): Promise<unknown>
  requests(method: DesktopContextMethod): unknown[]
}) => Promise<void>) {
  const path = mkdtempSync(join(tmpdir(), 'agentmux-approval-draft-'))
  const { host, collect, send } = settingsContextHost(path)
  const person: UserContextCaller = { assertCurrent: async () => {} }
  const call = <M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => host.owner.call(method, input, person)
  try {
    await dom.render(<SettingsPanel visible initialSection="context-access" onClose={() => {}} />)
    const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
    for (const [subscriptionId, chat] of [['destination', source], ['origin', second]] as const)
      await call('context.subscribe', { target, subscriptionId, source: chat, userId: 'local', receiving: true, scope: { read: 'full' } })
    const saved = { ...original, at: Date.now() }
    collect.mockResolvedValueOnce({ cursor: '1', more: false, events: [saved] })
    await call('context.sync', { subscriptionId: 'origin' })
    let offPage = false, loseDisclosure = false
    const bridge = vi.mocked(api.userContext.call).mockImplementation(async (method, input) => {
      if (offPage && method === 'context.ls' && !('subscriptionId' in input)) {
        const page = await call('context.ls', { target })
        return { subscriptions: page.subscriptions.filter(item => item.subscriptionId !== 'origin'), next: 'page-2' }
      }
      if (method === 'context.accounts' && 'adapterId' in input)
        return { adapterId: input.adapterId, accountIds: [], custom: false, hasDefault: true }
      const result = await call(method, input)
      if (loseDisclosure && method === 'context.disclose') {
        loseDisclosure = false
        throw new Error('Disclosure reply lost')
      }
      return result
    })
    await click('Refresh', accessPanel())
    await click('Message approval', accessPanel().querySelector('[data-subscription=destination]')!)
    await choose('Message source', 'origin')
    await click('Browse messages', accessPanel())
    await dom.click('[data-original]')
    await enterDraft()
    await run({
      form: () => accessPanel().querySelector('.context-approval')!,
      async changeOriginal(change) {
        const version = change === 'edit' ? { edited: true as const, text: 'Replacement' } : { deleted: true as const, text: '' }
        collect.mockResolvedValueOnce({ cursor: '2', more: false, events: [{ ...saved, ...version }] })
        await call('context.sync', { subscriptionId: 'origin' })
      },
      moveOriginalOffPage: () => { offPage = true },
      async addOriginal() {
        collect.mockResolvedValueOnce({ cursor: '2', more: false, events: [{ ...saved, id: 'msg02', text: 'Second original' }] })
        await call('context.sync', { subscriptionId: 'origin' })
      },
      loseDisclosureReply: () => { loseDisclosure = true },
      pause: () => call('context.delivery', { subscriptionId: 'origin', target, expectedRevision: 0, receiving: false }),
      revoke: subscriptionId => call('context.revoke', { subscriptionId }),
      requests: method => bridge.mock.calls.filter(([name]) => name === method).map(([, input]) => input)
    })
    expect(send).not.toHaveBeenCalled()
  } finally {
    host.close()
    rmSync(path, { recursive: true, force: true })
  }
}

it.each(['edit', 'withdraw'] as const)('checks the exact approval original after another reader requests %s', async change => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  await withApprovalDraft(async ({ form, changeOriginal, requests }) => {
    const editor = form().querySelector('textarea')
    expect(form().textContent).toContain(original.text)
    await changeOriginal(change)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const notify = watch.mock.calls.at(-1)![0]
      notify({ kind: 'collection', source })
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(requests('context.read')).toHaveLength(1)
      notify({ kind: 'collection', source: second })
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(form().textContent).not.toContain(original.text)
      expect(form().textContent).not.toContain('Replacement')
      expect(form().querySelector('[role=alert]')?.textContent).toContain('This message could not be verified in the current reading range.')
      expect(form().querySelector('textarea')).toBe(editor)
      expect(editor?.value).toBe(exact)
      await click('Allow disclosure', form())
      expect(requests('context.disclose')).toEqual([])
      expect(requests('context.read')).toEqual(Array(2).fill({ subscriptionId: 'origin', sequence: 1 }))
      expect(form().textContent).toContain('Choose another message')
      await click('Check original', form())
      notify({ kind: 'collection', source })
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(requests('context.read')).toHaveLength(3)
    } finally { vi.useRealTimers() }
  })
})

it('retires the displayed original on a live change while keeping the approval draft in place', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  await withApprovalDraft(async ({ form, pause, requests }) => {
    const editor = form().querySelector('textarea')
    const { target } = requests('context.ls')[0] as UserContextParamsMap['context.ls']
    await pause()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const before = requests('context.ls').length
      act(() => watch.mock.calls.at(-1)![0]({
        kind: 'subscription', scopeId: contextScopeId(target), source: second, subscriptionId: 'origin'
      }))
      expect(form().textContent).toContain('Original access unconfirmed')
      expect(form().querySelector('textarea')).toBe(editor)
      expect(editor?.value).toBe(exact)
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
      expect(form().textContent).toContain('Receiving paused')
      expect(requests('context.ls')).toHaveLength(before + 1)
      expect(requests('context.disclose')).toEqual([])
    } finally { vi.useRealTimers() }
  })
})

it('refreshes an off-page original on each explicit access refresh without losing the editor', async () => {
  await withApprovalDraft(async ({ form, pause, moveOriginalOffPage, requests }) => {
    const editor = form().querySelector<HTMLTextAreaElement>('textarea')!
    moveOriginalOffPage()
    await click('Refresh', accessPanel())
    expect(form().textContent).not.toContain('Original access unconfirmed')
    const lookups = () => requests('context.ls').filter(input => (input as { subscriptionId?: string }).subscriptionId === 'origin')
    const previous = lookups().length
    await pause()
    await click('Refresh', accessPanel())
    expect(form().textContent).toContain('Receiving paused')
    expect(lookups()).toHaveLength(previous + 1)
    expect(form().querySelector('textarea')).toBe(editor)
    expect(editor.value).toBe(exact)
    expect(requests('context.disclose')).toEqual([])
  })
})

it('preserves the approval draft while checking a stale or revoked original without switching to a new message', async () => {
  await withApprovalDraft(async ({ form, pause, revoke, requests }) => {
    const input = () => form().querySelector<HTMLTextAreaElement>('[aria-label="Exact message"]')!
    const editor = input()
    await click('Refresh', accessPanel())
    expect(input()).toBe(editor)
    expect(input().value).toBe(exact)
    await pause()
    vi.mocked(api.userContext.call).mockRejectedValueOnce(new Error('Inventory unavailable'))
    await click('Refresh', accessPanel())
    expect(accessPanel().textContent).toContain('Inventory unavailable')
    expect(requests('context.ls').at(-1)).toMatchObject({ subscriptionId: 'origin' })
    expect(form().textContent).toContain('Receiving paused')
    expect(form().textContent).not.toContain(original.text)
    await revoke('origin')
    await click('Refresh', accessPanel())
    expect(form().textContent).toContain('Original access unconfirmed')
    expect(input().value).toBe(exact)
    expect(form().querySelector('select')!.value).toBe('origin')
    expect(form().textContent).not.toContain('Approve this message')
    await click('Allow disclosure', form())
    await choose('Message source', '')
    expect(input().value).toBe('')
    expect(form().textContent).toContain('Approve this message')
    expect(requests('context.disclose')).toEqual([])
    expect(requests('context.approve')).toEqual([])
  })
})

it('recovers only the writer’s unsubmitted text after the approval destination is revoked and allows discarding it', async () => {
  await withApprovalDraft(async ({ revoke, requests }) => {
    await revoke('destination')
    await click('Refresh', accessPanel())
    const drafts = () => accessPanel().querySelector('[aria-label="Unsubmitted messages"]')
    await act(async () => drafts()!.querySelector('summary')!.click())
    expect(drafts()!.querySelector('.context-exact-message')?.textContent).toBe(exact)
    expect(drafts()!.textContent).toContain('destination')
    expect(drafts()!.textContent).not.toContain(original.text)
    expect(drafts()!.textContent).not.toMatch(/Approve this message|Allow disclosure/)
    await click('Discard draft…', drafts()!)
    await click('Keep draft', drafts()!)
    await click('Discard draft…', drafts()!)
    await click('Discard local draft', drafts()!)
    await click('Refresh', accessPanel())
    expect(drafts()).toBeNull()
    expect(requests('context.disclose')).toEqual([])
    expect(requests('context.approve')).toEqual([])
  })
})

it.each(['context.disclose', 'context.approve'] as const)('resumes a denied %s after restoring receiving in Subscriptions', async method => {
  await withApprovalDraft(async ({ form, pause, requests }) => {
    const approval = method === 'context.approve'
    if (approval) await click('Allow disclosure', form())
    const label = approval ? 'Approve this message' : 'Allow disclosure'
    await pause()
    await click(label, form())
    expect(form().querySelector('[role=alert]')?.textContent).toContain('Subscriptions')
    const [request] = requests(method)
    expect(request).toMatchObject({ subscriptionId: 'destination', text: exact, origin: { subscriptionId: 'origin', sequence: 1 } })
    await goContext('subscriptions')
    await dom.click('[data-settings-pane=context-subscriptions] [data-subscription=origin] [role=switch]')
    await goContext('access')
    if (!form()) await click('Message approval', accessPanel().querySelector('[data-subscription=destination]')!)
    expect(form().querySelector('.context-exact-message')?.textContent).toBe(exact)
    expect(form().textContent).not.toContain(original.text)
    expect(requests(method)).toEqual([request])
    await click(label, form())
    expect(requests(method)).toEqual([request, request])
    expect(form().textContent).toContain(approval ? 'Approved for one send' : 'Disclosure allowed')
    expect(requests(approval ? 'context.disclose' : 'context.approve')).toEqual(approval ? [request] : [])
  })
})

it('reopens the checked original and chooses another from that grant without changing a frozen request', async () => {
  await withApprovalDraft(async ({ form, requests, addOriginal }) => {
    await click('Allow disclosure', form())
    const request = requests('context.disclose')[0] as UserContextParamsMap['context.disclose']
    expect(request.origin).toEqual({ subscriptionId: 'origin', sequence: 1 })
    await addOriginal()
    await goContext('subscriptions')
    await goContext('access')
    if (!form()) await click('Message approval', accessPanel().querySelector('[data-subscription=destination]')!)
    expect(form().textContent).not.toContain(original.text)
    expect(requests('context.events')).toHaveLength(1)
    const reads = requests('context.read')
    expect(reads.at(-1)).toEqual({ subscriptionId: 'origin', sequence: 1 })
    await click('Show original', form())
    expect(form().textContent).toContain(original.text)
    expect(requests('context.read')).toEqual(reads)
    await click('Choose another message', form())
    expect(requests('context.events')).toEqual(Array(2).fill({ subscriptionId: 'origin', after: 0 }))
    expect(form().querySelector('[data-original="1"]')).not.toBeNull()
    expect(form().querySelector('textarea')).toBeNull()
    await dom.click('[data-original="2"]')
    expect(form().textContent).toContain('Second original')
    expect(form().querySelector('textarea')?.value).toBe('')
    await type('For the second original', form().querySelector('textarea')!)
    await click('Allow disclosure', form())
    const secondRequest = requests('context.disclose')[1] as UserContextParamsMap['context.disclose']
    expect(secondRequest.origin).toEqual({ subscriptionId: 'origin', sequence: 2 })
    expect(secondRequest.operationId).not.toBe(request.operationId)
    expect(form().querySelector('.context-exact-message')?.textContent).toBe('For the second original')
    expect(form().querySelector('.context-receipt')?.textContent).toContain(secondRequest.operationId)
    const resume = [...form().querySelectorAll('button')].find(button => button.textContent?.includes('Continue draft'))!
    await act(async () => { resume.click() })
    expect(form().querySelector('select')?.value).toBe('origin')
    expect(form().textContent).not.toContain(original.text)
    expect(form().textContent).not.toContain('Second original')
    expect(requests('context.read').at(-1)).toEqual(request.origin)
    expect(form().querySelector('.context-exact-message')?.textContent).toBe(exact)
    expect(form().querySelector('.context-receipt')?.textContent).toContain(request.operationId)
    expect(requests('context.disclose')).toEqual([request, secondRequest])
    expect(requests('context.approve')).toEqual([])
    await click('Approve this message', form())
    expect(requests('context.approve')).toEqual([request])
    await click('New message', form())
    expect(form().querySelector('textarea')?.value).toBe('')
    expect(form().querySelector('select')?.value).toBe('')
    await type('Next message', form().querySelector('textarea')!)
    await click('Approve this message', form())
    const next = requests('context.approve')[1] as UserContextParamsMap['context.approve']
    expect(next).toEqual({ subscriptionId: 'destination', operationId: expect.any(String), source, text: 'Next message' })
    expect(next.operationId).not.toBe(request.operationId)
    expect(requests('context.disclose')).toEqual([request, secondRequest])
  })
})

it('checks a lost disclosure from either view and never regresses on a late receipt', async () => {
  await withApprovalDraft(async ({ form, requests, loseDisclosureReply }) => {
    loseDisclosureReply()
    await click('Allow disclosure', form())
    const request = requests('context.disclose')[0] as UserContextParamsMap['context.disclose']
    expect(form().textContent).toContain('Disclosure reply lost')
    expect(form().textContent).not.toContain('Approve this message')
    await dom.click('.context-lookup summary')
    await click('Look up receipt')
    expect(form().textContent).toContain('Approve this message')
    expect(form().textContent).not.toContain('Disclosure reply lost')
    const delayed = deferred<UserContextResultMap['context.inspect']>()
    vi.mocked(api.userContext.call).mockReturnValueOnce(delayed.promise)
    await click('Look up receipt')
    await click('Approve this message', form())
    await act(async () => delayed.resolve({ ...request, status: 'disclosed', messageId: null }))
    const lookup = accessPanel().querySelector('.context-lookup')!
    for (const view of [form(), lookup]) {
      expect(view.textContent).toContain('Approved for one send')
      expect(view.textContent).not.toContain('Disclosure allowed')
      expect(view.textContent).not.toContain('Approve this message')
    }
    expect(requests('context.inspect')).toEqual(Array(2).fill({ subscriptionId: 'destination', operationId: request.operationId }))
    expect(requests('context.disclose')).toEqual([request])
    expect(requests('context.approve')).toEqual([request])
    await click('New message', form())
    await click('Look up receipt', lookup)
    expect(lookup.textContent).toContain('Approved for one send')
    expect(lookup.querySelector('.context-exact-message')?.textContent).toBe(exact)
    expect(form().querySelector('textarea')?.value).toBe('')
  })
})

it('keeps the lookup bound to a remounted editor and validates the entire frozen disclosure', async () => {
  fixtures = twoConversations
  await render(<Access {...props} />)
  await click('Message approval')
  await choose('Message source', 'second')
  await click('Browse messages')
  await dom.click('[data-original]')
  await enterDraft()
  const bridge = vi.mocked(api.userContext.call)
  bridge.mockRejectedValueOnce(new Error('No receipt'))
  await click('Allow disclosure')
  const request = bridge.mock.calls.at(-1)![1] as UserContextParamsMap['context.disclose']
  await render(null)
  await render(<Access {...props} />)
  await click('Message approval')
  await dom.click('.context-lookup summary')
  await choose('Operations in this session', '')
  const [id, operation] = dom.container.querySelectorAll<HTMLInputElement>('.context-lookup input')
  await type(request.subscriptionId, id!)
  await type(request.operationId, operation!)
  const form = dom.container.querySelector('.context-approval')!
  const lookup = dom.container.querySelector('.context-lookup')!
  const valid = { ...request, status: 'disclosed' as const, messageId: null }
  for (const different of [{ text: exact.trim() }, { source: second }, { origin: { ...request.origin, sequence: 20 } },
    { origin: { ...request.origin, subscriptionId: 'different' } }, { operationId: 'different' }, { subscriptionId: 'other' }]) {
    bridge.mockResolvedValueOnce({ ...valid, ...different })
    await click('Look up receipt', lookup)
    expect(lookup.querySelector('[role=alert]')?.textContent).toContain('does not match')
    expect(form.textContent).toContain('Allow disclosure')
    expect(form.textContent).not.toContain('Approve this message')
  }
  bridge.mockResolvedValueOnce(valid)
  await click('Look up receipt', lookup)
  expect(form.textContent).toContain('Approve this message')
  expect(bridge.mock.calls.filter(([name]) => name === 'context.approve')).toEqual([])
  await click('Approve this message', form)
  expect(bridge.mock.calls.at(-1)).toEqual(['context.approve', request])
  expect(lookup.textContent).toContain('Approved for one send')
  expect(lookup.textContent).not.toContain('Disclosure allowed')
})

it('keeps rejected text recoverable when revocation leaves no receipt to look up', async () => {
  await withApprovalDraft(async ({ form, requests, pause, revoke }) => {
    await pause()
    await click('Allow disclosure', form())
    expect(form().textContent).toContain('Permission denied')
    const request = requests('context.disclose')[0] as UserContextParamsMap['context.disclose']
    await revoke('destination')
    await click('Refresh', accessPanel())
    await dom.click('[aria-label="Unsubmitted messages"] summary')
    const draft = accessPanel().querySelector('[aria-label="Unsubmitted messages"]')!
    expect(draft.querySelector('.context-exact-message')?.textContent).toBe(exact)
    expect(draft.textContent).toContain(request.operationId)
    expect(draft.textContent).not.toContain(original.text)
    expect(draft.textContent).not.toMatch(/Approve this message|Allow disclosure/)
    await dom.click('.context-settings > section > .context-lookup summary')
    await click('Look up receipt', accessPanel())
    expect(requests('context.inspect')).toEqual([{ subscriptionId: 'destination', operationId: request.operationId }])
    expect(draft.querySelector('.context-exact-message')?.textContent).toBe(exact)
    expect(requests('context.disclose')).toEqual([request])
    expect(requests('context.approve')).toEqual([])
  })
})

it('recovers the local message when the destination is listed but its connector cannot be confirmed', async () => {
  await render(<Access {...props} />)
  await click('Message approval')
  await enterDraft()
  await render(<Access {...props} active={false} />)
  const pending = deferred<UserContextResultMap['context.connectors']>()
  pendingCatalog = pending.promise
  await render(<Access {...props} />)
  await act(async () => pending.reject(new Error('Connector unavailable')))
  expect(dom.container.querySelector('[data-subscription="first"]')).not.toBeNull()
  expect(dom.container.textContent).toContain('Connector unavailable')
  await dom.click('[aria-label="Unsubmitted messages"] summary')
  expect(dom.container.querySelector('[aria-label="Unsubmitted messages"] .context-exact-message')?.textContent).toBe(exact)
  expect(dom.container.textContent).not.toContain('Approve this message')
  pendingCatalog = undefined
  await click('Retry connectors')
  expect(dom.container.querySelector('[aria-label="Unsubmitted messages"]')).toBeNull()
  expect(dom.container.querySelector('textarea')?.value).toBe(exact)
  expect(calls.filter(([name]) => name === 'context.approve')).toEqual([])
})

it('ignores review and unrelated collection while reading an explicit approval page and editing its original', async () => {
  fixtures = twoConversations
  const watch = vi.spyOn(api.userContext, 'onChange')
  await render(<Access {...props} />)
  const { target } = calls[0]![1] as UserContextParamsMap['context.ls']
  await click('Message approval')
  await choose('Message source', 'second')
  const mock = vi.mocked(api.userContext.call)
  const page = deferred<UserContextResultMap['context.events']>()
  mock.mockReturnValueOnce(page.promise)
  const reads = () => mock.mock.calls.filter(([method]) =>
    method === 'context.events' || method === 'context.read' || method === 'context.ls')
  const notify = watch.mock.calls.at(-1)![0]
  function updateOthers() {
    notify({ kind: 'review', scopeId: contextScopeId(target), subscriptionId: 'second', source: slack })
    notify({ kind: 'collection', source })
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await click('Browse messages')
    expect(reads()).toEqual([['context.ls', { target }], ['context.events', { subscriptionId: 'second', after: 0 }]])
    await act(async () => {
      updateOthers()
      page.resolve({ subscription: twoConversations(target)[1]!, events: [{ ...original, sequence: 19, truncated: false }], next: null })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(reads()).toHaveLength(2)
    await dom.click('[data-original="19"]')
    const editor = dom.container.querySelector('textarea')!
    await enterDraft()
    const before = reads()
    expect(before).toHaveLength(3)
    expect(before.at(-1)).toEqual(['context.read', { subscriptionId: 'second', sequence: 19 }])
    await act(async () => {
      updateOthers()
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(dom.container.querySelector('textarea')).toBe(editor)
    expect(editor.value).toBe(exact)
    expect(dom.container.textContent).toContain(original.text)
    expect(reads()).toEqual(before)
    await act(async () => {
      notify({ kind: 'collection', source: slack })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(reads().slice(before.length)).toEqual([['context.read', { subscriptionId: 'second', sequence: 19 }]])
  } finally { vi.useRealTimers() }
})

it.each(['unknown', 'revoked'] as const)('retains %s when an approval reply arrives after inspecting the operation', async status => {
  await render(<Access {...props} />)
  await click('Message approval')
  await enterDraft()
  const response = deferred<UserContextResultMap['context.approve']>()
  const bridge = vi.mocked(api.userContext.call)
  bridge.mockReturnValueOnce(response.promise)
  await click('Approve this message')
  const request = bridge.mock.calls.at(-1)![1] as UserContextParamsMap['context.approve']
  await dom.click('.context-lookup summary')
  bridge.mockResolvedValueOnce({ ...request, status, messageId: null })
  await click('Look up receipt')
  await act(async () => response.resolve({ ...request, status: 'approved', messageId: null }))
  const form = dom.container.querySelector('.context-approval')!
  expect(form.textContent).toContain(status === 'unknown' ? 'Delivery unknown' : 'Permission revoked')
  expect(dom.container.textContent).not.toMatch(/Approved for one send|Approve this message/)
  if (status === 'unknown') {
    expect([...form.querySelectorAll('button')].some(button => button.textContent === 'New message')).toBe(false)
    bridge.mockResolvedValueOnce({ ...request, status: 'sent', messageId: 'confirmed' })
    await click('Check receipt', form)
    expect(form.textContent).toContain('confirmed')
    expect(dom.container.querySelector('.context-lookup')?.textContent).toContain('confirmed')
  }
  await click('New message', form)
  expect(form.querySelector('textarea')?.value).toBe('')
  expect(bridge.mock.calls.filter(([name]) => name === 'context.approve')).toEqual([['context.approve', request]])
})

it('continues from each confirmed receipt without waiting for the disclosure or approval reply', async () => {
  await withApprovalDraft(async ({ form, requests }) => {
    const disclosure = deferred<void>(), approval = deferred<void>()
    const bridge = vi.mocked(api.userContext.call)
    const invoke = bridge.getMockImplementation()!
    bridge.mockImplementation(async (method, input) => {
      const receipt = await invoke(method, input)
      if (method === 'context.disclose') await disclosure.promise
      if (method === 'context.approve') await approval.promise
      return receipt
    })
    await click('Allow disclosure', form())
    const request = requests('context.disclose')[0] as UserContextParamsMap['context.disclose']
    await dom.click('.context-lookup summary')
    await click('Look up receipt')
    expect(form().textContent).toContain('Disclosure allowed')
    expect(requests('context.approve')).toEqual([])
    await click('Approve this message', form())
    expect(requests('context.approve')).toEqual([request])

    await act(async () => disclosure.reject(new Error('Late disclosure failure')))
    expect(form().textContent).not.toContain('Late disclosure failure')
    expect(form().querySelector('fieldset')?.disabled).toBe(true)
    await click('Approve this message', form())
    expect(requests('context.approve')).toEqual([request])
    await click('Look up receipt')
    expect(form().textContent).toContain('Approved for one send')
    await click('New message', form())
    await type('Next message', form().querySelector('textarea')!)
    await act(async () => approval.resolve())
    expect(form().querySelector('textarea')?.value).toBe('Next message')
    expect(form().textContent).not.toContain(request.operationId)
    expect(requests('context.disclose')).toEqual([request])
    expect(requests('context.inspect')).toEqual(Array(2).fill({ subscriptionId: request.subscriptionId, operationId: request.operationId }))
  })
})

it('allows approval during an editor check without letting that check unlock a second approval', async () => {
  await withApprovalDraft(async ({ form, requests }) => {
    await click('Allow disclosure', form())
    const request = requests('context.disclose')[0] as UserContextParamsMap['context.disclose']
    const check = deferred<UserContextResultMap['context.inspect']>()
    const approval = deferred<UserContextResultMap['context.approve']>()
    const bridge = vi.mocked(api.userContext.call)
    bridge.mockReturnValueOnce(check.promise)
    await click('Check receipt', form())
    expect(form().querySelector('fieldset')?.disabled).toBe(false)
    await click('Check receipt', form())
    expect(requests('context.inspect')).toEqual([{ subscriptionId: request.subscriptionId, operationId: request.operationId }])
    bridge.mockReturnValueOnce(approval.promise)
    await click('Approve this message', form())
    expect(requests('context.approve')).toEqual([request])
    await act(async () => check.resolve({ ...request, status: 'disclosed', messageId: null }))
    expect(form().querySelector('fieldset')?.disabled).toBe(true)
    await click('Approve this message', form())
    expect(requests('context.approve')).toEqual([request])
    await act(async () => approval.resolve({ ...request, status: 'approved', messageId: null }))
    expect(form().textContent).toContain('Approved for one send')
  })
})

it.each(['new message', 'discard'])('keeps %s available during an editor check and ignores superseded failures', async action => {
  await withApprovalDraft(async ({ form, requests }) => {
    await click('Allow disclosure', form())
    const request = requests('context.disclose')[0] as UserContextParamsMap['context.disclose']
    const stale = deferred<UserContextResultMap['context.inspect']>()
    const current = deferred<UserContextResultMap['context.inspect']>()
    const bridge = vi.mocked(api.userContext.call)
    const button = () => [...form().querySelectorAll('button')].find(node => node.textContent === 'Check receipt')!
    bridge.mockReturnValueOnce(stale.promise)
    await click('Check receipt', form())
    expect(button().disabled).toBe(true)
    if (action === 'new message') {
      await click('Approve this message', form())
      expect(form().textContent).toContain('Approved for one send')
    } else {
      await dom.click('.context-lookup summary')
      await click('Look up receipt')
      expect(form().textContent).toContain('Disclosure allowed')
    }
    expect(button().disabled).toBe(false)
    bridge.mockReturnValueOnce(current.promise)
    await click('Check receipt', form())
    await act(async () => stale.reject(new Error('Late receipt error')))
    expect(form().textContent).not.toContain('Late receipt error')
    expect(button().disabled).toBe(true)
    if (action === 'new message') await click('New message', form())
    else {
      await click('Discard draft…', form())
      await click('Discard local draft', form())
    }
    expect(form().querySelector('textarea')?.value).toBe('')
    await type('Replacement', form().querySelector('textarea')!)
    await act(async () => current.resolve({ ...request, status: 'approved', messageId: null }))
    expect(form().querySelector('textarea')?.value).toBe('Replacement')
    expect(form().textContent).not.toContain(request.operationId)
    expect(requests('context.approve')).toEqual(action === 'new message' ? [request] : [])
  })
})

it.each(['before', 'after'])('preserves an approval error when disclosure is reconfirmed %s the write fails', async order => {
  await withApprovalDraft(async ({ form, requests }) => {
    await click('Allow disclosure', form())
    const request = requests('context.disclose')[0] as UserContextParamsMap['context.disclose']
    const lookup = deferred<UserContextResultMap['context.inspect']>()
    const approval = deferred<UserContextResultMap['context.approve']>()
    const bridge = vi.mocked(api.userContext.call)
    await dom.click('.context-lookup summary')
    bridge.mockReturnValueOnce(lookup.promise)
    await click('Look up receipt')
    bridge.mockReturnValueOnce(approval.promise)
    await click('Approve this message', form())
    const checked = () => act(async () => lookup.resolve({ ...request, status: 'disclosed', messageId: null }))
    if (order === 'before') {
      await checked()
      expect(form().querySelector('fieldset')?.disabled).toBe(true)
      await click('Approve this message', form())
      expect(requests('context.approve')).toEqual([request])
    }
    await act(async () => approval.reject(new Error('Approval offline')))
    if (order === 'after') await checked()
    expect(form().textContent).toContain('Approval offline')
    expect(form().textContent).toContain('Disclosure allowed')
    bridge.mockRejectedValueOnce(new Error('Lookup offline'))
    await click('Check receipt', form())
    expect(form().textContent).toContain('Lookup offline')
    expect(form().textContent).toContain('Approval offline')
    await click('Look up receipt')
    expect(form().textContent).not.toContain('Lookup offline')
    expect(form().textContent).toContain('Approval offline')
    await click('Approve this message', form())
    expect(form().textContent).not.toContain('Approval offline')
    expect(form().textContent).toContain('Approved for one send')
    expect(requests('context.approve')).toEqual([request, request])
  })
})

it('recovers a confirmed disclosure while approval is unconfirmed and the editor is offline', async () => {
  await withApprovalDraft(async ({ form, requests, revoke }) => {
    await click('Allow disclosure', form())
    const request = requests('context.disclose')[0] as UserContextParamsMap['context.disclose']
    const approval = deferred<UserContextResultMap['context.approve']>()
    const bridge = vi.mocked(api.userContext.call)
    bridge.mockReturnValueOnce(approval.promise)
    await click('Approve this message', form())
    await act(async () => approval.reject(new Error('Approval offline')))
    await revoke('destination')
    await click('Refresh', accessPanel())
    await dom.click('[aria-label="Unsubmitted messages"] summary')
    const draft = accessPanel().querySelector('[aria-label="Unsubmitted messages"]')!
    expect(draft.querySelector('.context-exact-message')?.textContent).toBe(exact)
    expect(draft.textContent).toContain('Disclosure confirmed · Approval unconfirmed')
    expect(draft.textContent).toContain(request.operationId)
    expect(draft.textContent).not.toContain(original.text)
    expect(draft.textContent).not.toMatch(/Approve this message|Allow disclosure/)
    await dom.click('.context-settings > section > .context-lookup summary')
    bridge.mockRejectedValueOnce(new Error('Receipt unavailable'))
    await click('Look up receipt', accessPanel())
    expect(draft.querySelector('.context-exact-message')?.textContent).toBe(exact)
    await click('Look up receipt', accessPanel())
    expect(accessPanel().textContent).toContain('Permission revoked')
    expect(accessPanel().querySelector('[aria-label="Unsubmitted messages"]')).toBeNull()
    expect(requests('context.approve')).toEqual([request])
  })
})

it.each(['new message', 'discard'] as const)('keeps an in-flight lookup on its original receipt after %s', async action => {
  await withApprovalDraft(async ({ form, requests }) => {
    await click('Allow disclosure', form())
    const request = requests('context.disclose')[0] as UserContextParamsMap['context.disclose']
    const lookup = deferred<UserContextResultMap['context.inspect']>()
    const bridge = vi.mocked(api.userContext.call)
    await dom.click('.context-lookup summary')
    bridge.mockReturnValueOnce(lookup.promise)
    await click('Look up receipt')
    if (action === 'new message') {
      await click('Approve this message', form())
      await click('New message', form())
    } else {
      await click('Discard draft…', form())
      await click('Discard local draft', form())
    }
    await type('Another request', form().querySelector('textarea')!)
    await act(async () => lookup.resolve({ ...request, status: 'disclosed', messageId: null }))
    const footer = accessPanel().querySelector('.context-lookup')!
    expect(footer.querySelector('.context-exact-message')?.textContent).toBe(exact)
    expect(footer.textContent).toContain(request.operationId)
    expect(footer.textContent).toContain(action === 'new message' ? 'Approved for one send' : 'Disclosure allowed')
    expect(form().querySelector('textarea')?.value).toBe('Another request')
    expect(form().textContent).not.toContain(request.operationId)
    expect(requests('context.approve')).toEqual(action === 'new message' ? [request] : [])
    expect(requests('context.inspect')).toEqual([{ subscriptionId: 'destination', operationId: request.operationId }])
  })
})

it('displays the actual original reading level after a channel becomes document-only', async () => {
  pendingCatalog = Promise.resolve({ connectors: [
    { adapterId: source.adapterId, identity: 'human', capabilities: ['document'] }
  ] })
  fixtures = target => [
    { ...row(target), scope: { read: 'full' } },
    { ...row(target), subscriptionId: 'second', source: { ...source, channelId: 'other' }, scope: { read: 'metadata' } }
  ]
  await render(<Access {...props} />)
  const original = dom.container.querySelector('[data-subscription="first"] .reading-scope')
  expect(original?.textContent).toContain('Full messages')
  expect(original?.textContent).not.toContain('Editor and time only')
  expect(dom.container.querySelector('[data-subscription="second"] .reading-scope')?.textContent).toContain('Editor and time only')
})

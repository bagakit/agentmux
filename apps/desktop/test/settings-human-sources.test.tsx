// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { parseRange } from '../src/renderer/src/components/settings/context/ContextRange'
import { contextSourcesSettingsModule } from '../src/renderer/src/components/settings/modules/context'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM } from './helpers/composer-dom-fixture'
import { moteConfig } from './fixtures/mote-workface'

function pendingContext<M extends DesktopContextMethod>() {
  let resolve!: (page: UserContextResultMap[M]) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<UserContextResultMap[M]>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const dom = composerDOM()
const { Pane } = contextSourcesSettingsModule
const navigate = vi.fn()
const source = { adapterId: 'slack', accountId: 'TABCDE:U12345', channelId: 'CROOM123' }
const event = { kind: 'text' as const, id: 'original', senderId: 'U124', at: 123, text: 'Design notes' }
const year = new Date().getFullYear()
const localHour = (month: number, day: number, hour: number) => {
  const pad = (value: number) => String(value).padStart(2, '0')
  return [year, pad(month), pad(day)].join('-') + 'T' + pad(hour) + ':00'
}
const draft = { from: localHour(1, 1, 10), to: localHour(1, 1, 11) }
const range = { from: Date.parse(draft.from), to: Date.parse(draft.to) }
const calls: [string, unknown][] = []
let items: HumanSource[], next: HumanSource | undefined
const render = (active = true) => dom.render(<Pane config={moteConfig} active={active} onClose={() => {}} onNavigate={navigate} />)
async function click(text: string) {
  const node = [...dom.container.querySelectorAll('button')].find(it => it.textContent === text)
  if (!node) throw new Error('Missing ' + text + ' in ' + dom.container.textContent)
  await act(async () => node.click())
}
async function change(node: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    if (node instanceof HTMLSelectElement) {
      node.value = value
      node.dispatchEvent(new Event('change', { bubbles: true }))
    } else {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value)
      node.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
}
async function dates() {
  const [from, to] = dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  await change(from!, draft.from)
  await change(to!, draft.to)
}
function row(patch: Partial<HumanSource> = {}): HumanSource {
  return { source, revision: 'initial', enabled: true, retention: 'metadata', more: false, issue: null, collectedAt: null,
    coverage: 'unknown', range: null, ...patch }
}
beforeEach(() => {
  useAppStore.setState({ config: { ...moteConfig, workspaces: [] }, sessions: [], scratchTopicSnapshots: {} })
  calls.length = 0
  navigate.mockClear()
  items = [row()]
  next = undefined
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(
    method: M, input: UserContextParamsMap[M]): Promise<UserContextResultMap[M]> => {
    calls.push([method, input])
    let value: unknown
    if (method === 'context.sources') value = 'after' in input ? { sources: [], next: null } : { sources: items, next: null }
    else if (method === 'context.connectors') value = { connectors: ['feishu','slack'].map(adapterId =>
      ({ adapterId, identity: 'human', capabilities: ['account','history','range','automation'] })) }
    else if (method === 'context.accounts') value = { ...input, accountIds: [], hasDefault: true, custom: false }
    else if (method === 'context.account') value = { adapterId: source.adapterId, accountId: source.accountId }
    else if (method === 'context.discover') value = { adapterId: source.adapterId, accountId: source.accountId,
      ...('after' in input ? { conversations: [{ channelId: source.channelId, name: 'Design review' }], next: null } :
        { conversations: [], next: 'next-page' }) }
    else if (method === 'context.source' && 'enabled' in input) {
      items = [row({ source: input.source, retention: input.retention, enabled: input.enabled, continuous: !!input.continuous })]
      value = items[0]
    } else if (method === 'context.collect') value = next ?? row({ more: true, coverage: 'partial', collectedAt: 900 })
    else if (method === 'context.history') value = { source, events: 'after' in input ?
      [{ ...event, text: '', sequence: 19, retained: 'metadata', truncated: false },
        { ...event, text: '', sequence: 21, deleted: true, truncated: false }] :
      [{ ...event, sequence: 12, truncated: true }], next: 'after' in input ? null : 12 }
    else if (method === 'context.item') value = { source, sequence: 12,
      event: { ...event, text: '<em>Saved body</em>', updatedAt: 1102, resources: ['file-id'], threadId: 'thread' } }
    else throw new Error('Unexpected ' + method)
    return value as UserContextResultMap[M]
  })
})

it('opens Sources without a Mote, verifies the selected personal account and saves without collecting or granting', async () => {
  items = []
  await dom.render(<SettingsPanel visible initialSection="context-sources" onClose={() => {}} />)
  expect(dom.container.querySelector('[data-settings-pane=context-sources]')).not.toBeNull()
  expect(calls).toEqual([['context.sources', {}]])
  await click('Add source')
  expect(dom.container.textContent).not.toContain('Add a conversation from a personal account to get started.')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  expect(calls.slice(-2)).toEqual([['context.account', { adapterId: 'slack' }], ['context.connectors', {}]])
  expect(dom.container.querySelector('.source-policy [data-option=metadata][aria-checked=true]')).not.toBeNull()
  expect(dom.container.textContent).not.toContain('Save source')
  expect(dom.container.querySelector('[aria-label="Conversation ID"]')).toBeNull()
  await click('Enter ID')
  expect(dom.container.textContent).toContain('Where do I find the conversation ID?')
  await change(dom.container.querySelector('[data-settings-pane=context-sources] input')!, source.channelId)
  await click('Save source')
  expect(calls.filter(([name]) => name === 'context.source')).toEqual([['context.source', { source, createOnly: true, enabled: true, continuous: false, retention: 'metadata' }]])
  expect(calls.some(([name]) => ['context.collect', 'context.ls', 'context.subscribe'].includes(name))).toBe(false)
  expect(dom.container.textContent).toContain(source.channelId)
  expect(dom.container.textContent).toContain('Coverage unconfirmed')
  expect(dom.container.querySelector('[data-just-saved]')?.textContent).toContain('Details only')
})

it('browses only the verified account on request, follows an empty page and saves background collection for the selected chat', async () => {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  expect(calls.map(([name]) => name)).toEqual(['context.sources', 'context.accounts', 'context.accounts', 'context.accounts',
    'context.accounts', 'context.account', 'context.connectors'])
  const account = { adapterId: source.adapterId, accountId: source.accountId }
  await click('Browse conversations')
  expect(calls.at(-1)).toEqual(['context.discover', account])
  await click('Load more')
  expect(calls.at(-1)).toEqual(['context.discover', { ...account, after: 'next-page' }])
  expect(dom.container.textContent).toContain('Design review')
  await dom.click('[role=listbox] [role=option]')
  await change(dom.container.querySelector('.context-policy select')!, 'background')
  expect(calls).toHaveLength(9)
  await click('Save source')
  expect(calls.slice(9)).toEqual([['context.source', { source, createOnly: true, enabled: true, continuous: true, retention: 'metadata' }], ['context.sources', {}]])
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Background')
})

it('keeps the selected chat when returning to Sources without making another platform request', async () => {
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  await click('Browse conversations')
  await click('Load more')
  await dom.click('[role=listbox] [role=option]')
  const before = calls.length
  await render(false)
  await render()
  expect(calls.slice(before)).toEqual([['context.sources', {}]])
  expect(dom.container.querySelector('.conversation-choice')?.textContent).toContain(source.channelId)
  expect(dom.container.textContent).toContain('Design review')
  expect(dom.container.textContent).toContain('Change conversation')
})

it('keeps manual entry available after discovery fails and retires a retry on account change', async () => {
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  const late = pendingContext<'context.discover'>()
  vi.mocked(api.userContext.call).mockRejectedValueOnce(new Error('Directory unavailable'))
  await click('Browse conversations')
  expect(dom.container.textContent).toContain('Directory unavailable')
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
  expect([...dom.container.querySelectorAll('button')].find(node => node.textContent === 'Save source')?.disabled).toBe(false)
  vi.mocked(api.userContext.call).mockReturnValueOnce(late.promise)
  await click('Browse conversations')
  await click('Change account')
  await dom.click('[data-connector-instance="feishu:file"]')
  await act(async () => late.resolve({ ...source, conversations: [{ channelId: source.channelId, name: 'Late chat' }], next: null }))
  expect(dom.container.textContent).not.toContain('Late chat')
  expect(dom.container.querySelector('[aria-label="Conversation ID"]')).toBeNull()
})

it.each([true, false])('sets background collection to %s without disabling manual collection', async continuous => {
  items = [row({ continuous: !continuous })]
  await render()
  await click('Edit source')
  await change(dom.container.querySelector('.context-policy select')!, continuous ? 'background' : 'on')
  await click('Save changes')
  expect(calls.at(-1)).toEqual(['context.source', { source, enabled: true, continuous, retention: 'metadata', expectedRevision: 'initial' }])
  expect(dom.container.textContent).toContain('Collect now')
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe(continuous ? 'Background' : 'On demand')
})

it('clears the previous conversation and full retention draft when the user checks their account again', async () => {
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  const chat = () => dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')!
  const retention = () => dom.container.querySelector<HTMLElement>('.source-policy [aria-checked=true]')!.dataset.option
  await click('Enter ID')
  await change(chat(), source.channelId)
  await dom.click('[data-option=full]')
  expect(retention()).toBe('full')
  await dom.click('.verified-account summary')
  await click('Check again')
  expect(retention()).toBe('metadata')
  expect(dom.container.textContent).not.toContain('Save source')
  await click('Enter ID')
  expect(chat().value).toBe('')
  await change(chat(), source.channelId)
  expect(retention()).toBe('metadata')
  expect(calls.some(([method]) => method === 'context.source')).toBe(false)
})

it('edits retention and turns collection off independently of access and saved history', async () => {
  await render()
  await click('Edit source')
  const controls = dom.container.querySelectorAll<HTMLSelectElement>('.context-policy select')
  await change(controls[0]!, 'off')
  await dom.click('[data-option=full]')
  await click('Save changes')
  expect(calls.at(-1)).toEqual(['context.source', { source, enabled: false, continuous: false, retention: 'full', expectedRevision: 'initial' }])
  expect(dom.container.textContent).not.toContain('Collect now')
  await click('History')
  expect(calls.at(-1)).toEqual(['context.history', { source, limit: 10 }])
  await click('Access & Permissions')
  expect(navigate).toHaveBeenCalledWith('context-access')
})

it('opens Access & Permissions with the exact saved source from its row', async () => {
  await render()
  await click('Grant this source to a Mote')
  expect(navigate).toHaveBeenCalledWith({
    section: 'context-access',
    humanSource: { source, retention: 'metadata' }
  })
})

it('collects one page per click and recovers the exact unfinished window on a failed continuation', async () => {
  await render()
  await click('Collect now')
  expect(calls).toEqual([['context.sources', {}], ['context.collect', { source, expectedRevision: 'initial' }]])
  expect(dom.container.textContent).toContain('Partial coverage')
  next = row({ revision: 'failed', issue: 'Page unavailable', coverage: 'partial', more: true })
  await click('Collect next page')
  expect(dom.container.textContent).toContain('Page unavailable')
  await click('Review account')
  expect(navigate).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[data-account-editor=slack]')).not.toBeNull()
  expect(dom.container.textContent).not.toContain('Backfill dates')
  next = row()
  await click('Restart this window')
  expect(calls.at(-1)).toEqual(['context.collect', { source, restartWindow: true, expectedRevision: 'failed' }])
  expect(dom.container.textContent).not.toContain('Restart this window')
})

it('requests one half-open backfill, resumes without dates and cancels the exact failed range', async () => {
  await render()
  await click('Backfill dates')
  await click('Collect date range')
  expect(calls).toHaveLength(1)
  await dates()
  next = row({ range, revision: 'pending', more: true, coverage: 'partial' })
  await click('Collect date range')
  expect(calls.at(-1)).toEqual(['context.collect', { source, range, expectedRevision: 'initial' }])
  next = row({ range, revision: 'retry', issue: 'Account unavailable', coverage: 'partial' })
  await click('Collect next page')
  expect(calls.at(-1)).toEqual(['context.collect', { source, expectedRevision: 'pending' }])
  await click('Stop backfill…')
  expect(calls).toHaveLength(3)
  await click('Stop backfill')
  expect(calls.at(-1)).toEqual(['context.source', { source, enabled: true, continuous: false, retention: 'metadata', expectedRevision: 'retry', cancelRange: range }])
  expect(dom.container.textContent).not.toContain('Pending backfill')
})

it('keeps history queries bounded and opens only the requested saved item as text', async () => {
  await render()
  await click('History')
  expect(dom.container.textContent).toContain('Design notes…')
  await click('Filter by date')
  await dates()
  await click('Apply dates')
  expect(calls.at(-1)).toEqual(['context.history', { source, range, limit: 10 }])
  expect(calls.some(([name]) => name === 'context.item')).toBe(false)
  await click('View message')
  expect(calls.at(-1)).toEqual(['context.item', { source, sequence: 12 }])
  expect(dom.container.textContent).toContain('<em>Saved body</em>')
  expect(dom.container.querySelector('.context-history em')).toBeNull()
  expect(dom.container.textContent).toContain('file-id')
  await click('Next messages')
  expect(calls.at(-1)).toEqual(['context.history', { source, range, limit: 10, after: 12 }])
  expect(dom.container.textContent).toContain('Deleted message')
  expect(dom.container.textContent).not.toContain('Saved body')
  await click('Clear dates')
  expect(calls.at(-1)).toEqual(['context.history', { source, limit: 10 }])
})

it('retires late pages and uses the exact source cursor without observing hidden settings', async () => {
  await render(false)
  expect(calls).toHaveLength(0)
  let complete!: (page: UserContextResultMap['context.sources']) => void
  vi.mocked(api.userContext.call).mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  await render()
  await render(false)
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ sources: items, next: source })
  await render()
  await act(async () => complete({ sources: [row({ issue: 'Old page' })], next: null }))
  expect(dom.container.textContent).not.toContain('Old page')
  expect(dom.container.textContent).toContain('Next page')
  await click('Next page')
  expect(calls.at(-1)).toEqual(['context.sources', { after: source }])
  await click('First page')
  expect(calls.at(-1)).toEqual(['context.sources', {}])
})

it('renders 50 sources at a constant one list request and one preview page for the selected source', async () => {
  items = Array.from({ length: 50 }, (_, i) => row({ source: { ...source, channelId: 'C' + i } }))
  await render()
  expect(dom.container.querySelectorAll('[data-personal-source]')).toHaveLength(50)
  await click('History')
  expect(calls).toEqual([['context.sources', {}], ['context.history', { source: items[0]!.source, limit: 10 }]])
})

it('recovers a backfill interrupted before the first receipt and keeps an external policy change on conflict', async () => {
  items = [row({ range, coverage: 'partial' })]
  await render()
  expect(dom.container.textContent).toContain('Resume backfill')
  expect(dom.container.textContent).not.toContain('Backfill dates')
  await click('Stop backfill…')
  vi.mocked(api.userContext.call).mockRejectedValueOnce(new Error('Refresh the original source.'))
  await click('Stop backfill')
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Refresh')
  items = [row({ range, enabled: false, coverage: 'partial' })]
  await click('Refresh')
  expect(dom.container.textContent).not.toContain('Resume backfill')
  expect(dom.container.textContent).toContain('Stop backfill…')
  expect(calls.some(([name]) => name === 'context.collect')).toBe(false)
})

it('does not silently widen invalid local times or reverse a half-open range', () => {
  expect(parseRange({ from: localHour(2, 30, 10), to: localHour(3, 4, 11) })).toBeUndefined()
  expect(parseRange({ from: draft.from, to: draft.from })).toBeUndefined()
  expect(parseRange({ from: draft.to, to: draft.from })).toBeUndefined()
  expect(parseRange({ from: draft.from + ':00.123', to: draft.to })).toEqual({ ...range, from: range.from + 123 })
})

it('connects a personal account inside Human Context, then discovers and saves a source without granting access', async () => {
  items = []
  const configure = vi.spyOn(api.userContext, 'configureAccount').mockRejectedValueOnce(new Error('Expired user token'))
    .mockResolvedValueOnce({ adapterId: source.adapterId, accountId: source.accountId })
  await render()
  await click('Add source')
  await dom.click('[data-connector-type=human-slack]')
  const password = () => dom.container.querySelector<HTMLInputElement>('input[type=password]')!
  await click('Verify and connect')
  expect(configure).not.toHaveBeenCalled()
  password().value = 'old-fixture'
  await click('Verify and connect')
  expect(dom.container.textContent).toContain('Expired user token')
  expect(password().value).toBe('')
  expect(dom.container.textContent).not.toContain('Browse conversations')
  password().value = 'unsent-draft'
  await render(false)
  expect(password()).toBeNull()
  await render()
  expect(password().value).toBe('')
  password().value = 'new-fixture'
  await click('Verify and connect')
  expect(configure.mock.calls).toEqual([[{ adapterId: 'slack', token: 'old-fixture' }], [{ adapterId: 'slack', token: 'new-fixture' }]])
  expect(password()).toBeNull()
  expect(dom.container.textContent).toContain(source.accountId)
  expect(calls.some(([name]) => name === 'context.discover')).toBe(false)
  await click('Browse conversations')
  await click('Load more')
  await dom.click('[role=listbox] [role=option]')
  await click('Save source')
  expect(calls.filter(([name]) => !['context.sources','context.accounts','context.discover','context.connectors'].includes(name)))
    .toEqual([['context.source', { source, createOnly: true, enabled: true, continuous: false, retention: 'metadata' }]])
  expect(JSON.stringify(calls)).not.toContain('fixture')
  expect(navigate).not.toHaveBeenCalled()
})

it('locks a new token to the existing source on account repair', async () => {
  items = [row({ issue: 'Expired token' })]
  const save = vi.spyOn(api.userContext, 'configureAccount').mockRejectedValue(new Error('Different identity'))
  await render()
  await click('Review account')
  dom.container.querySelector<HTMLInputElement>('input[type=password]')!.value = 'other-fixture'
  await click('Verify and connect')
  expect(save).toHaveBeenCalledWith({ adapterId: 'slack', token: 'other-fixture', expectedAccountId: source.accountId })
  expect(dom.container.textContent).toContain('Different identity')
  expect(dom.container.textContent).toContain('Expired token')
  expect(calls.some(([method]) => method === 'context.collect' || method === 'context.source')).toBe(false)
})

it('keeps on-demand collection available while capabilities load, fail and recover for the chosen profile', async () => {
  const profile = {adapterId:'feishu-cli',accountId:'feishu:work:cli_demo:ou_person',channelId:'oc_team'}
  items = [row({source:profile})]
  await render()
  const held = pendingContext<'context.connectors'>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(held.promise).mockResolvedValueOnce({
    connectors:[{adapterId:profile.adapterId,identity:'human',capabilities:['history','on-demand']}]
  })
  await click('Edit source')
  const policy = () => [...dom.container.querySelectorAll<HTMLOptionElement>('.context-policy select:first-of-type option')]
    .map(item => item.value)
  const scope = () => dom.container.querySelector('.source-policy__scope')!.textContent
  expect(scope()).not.toContain('Hooks')
  expect(policy()).toContain('on')
  expect(policy()).not.toContain('background')
  await act(async () => held.reject(new Error('Offline connector catalog')))
  expect(dom.container.textContent).toContain('Offline connector catalog')
  expect(policy()).not.toContain('background')
  await click('Retry connectors')
  expect(dom.container.textContent).toContain('Use Collect now or the CLI')
  expect(scope()).toContain('Share saved history by date only.')
  expect(scope()).toContain('No live sync or Hook runs.')
  expect(policy()).not.toContain('background')
  await change(dom.container.querySelector('.context-policy select')!, 'off')
  await click('Save changes')
  expect(calls.at(-1)).toEqual(['context.source',{source:profile,enabled:false,continuous:false,retention:'metadata',expectedRevision:'initial'}])
})

it('keeps a source policy draft through paging and requires review before adopting a newer revision', async () => {
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ sources: items, next: source })
  await render()
  await click('Edit source')
  const policy = () => dom.container.querySelectorAll<HTMLSelectElement>('.context-policy select')
  await dom.click('[data-option=full]')
  await click('Next page')
  expect(policy()).toHaveLength(0)
  items = [row({ revision: 'changed', enabled: false })]
  await click('First page')
  expect(dom.container.querySelector('[data-option=full]')?.getAttribute('aria-checked')).toBe('true')
  expect(dom.container.textContent).toContain('The saved source changed')
  await click('Save changes')
  expect(calls.some(([name]) => name === 'context.source')).toBe(false)
  await click('Keep draft on current revision')
  await click('Save changes')
  expect(calls.at(-1)).toEqual(['context.source', { source, enabled: true, continuous: false, retention: 'full', expectedRevision: 'changed' }])
})

it('keeps dates through hide and refresh, then shows a late receipt error only on its own source', async () => {
  await render()
  await click('Backfill dates')
  await dates()
  await render(false)
  await render()
  await click('Refresh')
  const values = () => [...dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')].map(node => node.value)
  expect(values()).toEqual([draft.from, draft.to])
  let fail!: (error: Error) => void
  vi.mocked(api.userContext.call).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
  await click('Collect date range')
  await render(false)
  await act(async () => fail(new Error('Range response lost')))
  items = [row({ source: { ...source, accountId: 'different' } })]
  await render()
  expect(dom.container.textContent).not.toContain('Range response lost')
  items = [row()]
  await click('Refresh')
  expect(dom.container.textContent).toContain('Range response lost')
  expect(values()).toEqual([draft.from, draft.to])
})

it('shows the unchanged duplicate outside the first page without injecting it into later pages', async () => {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ ...row({ enabled: false }), existing: true })
    .mockResolvedValueOnce({ sources: [], next: source })
  await click('Save source')
  expect(dom.container.textContent).toContain('Already saved')
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Off')
  await click('Next page')
  expect(dom.container.querySelector('[data-personal-source]')).toBeNull()
  expect(dom.container.textContent).not.toContain('Already saved')
})

async function openPicker() {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
}
const directoryAccount = { adapterId: source.adapterId, accountId: source.accountId }
const searchBox = () => dom.container.querySelector<HTMLInputElement>('[role=combobox]')!
const options = () => [...dom.container.querySelectorAll('[role=option]')].map(item => item.getAttribute('aria-label'))
async function key(key: string, isComposing = false) {
  await act(async () => { searchBox().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing })) })
}

it('continues a search through partial and empty pages, without disclosing search text or selecting a hit', async () => {
  await openPicker()
  const directory = vi.mocked(api.userContext.call)
  const partial = { name: 'Design archive', channelId: 'CARCHIVE' }
  const target = { name: 'Design', channelId: source.channelId }
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [partial], next: 'more' })
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [], next: 'last' })
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [target, partial], next: null })
  await click('Browse conversations')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await advance()
    expect(directory.mock.calls.at(-1)).toEqual(['context.discover', directoryAccount])
    await change(searchBox(), 'other')
    await change(searchBox(), 'Design')
    expect(options()).toEqual(['Design archive · CARCHIVE'])
    expect(dom.container.textContent).toContain('Searching')
    await advance()
    await advance()
    expect(directory.mock.calls.slice(-3)).toEqual([['context.discover', directoryAccount],
      ['context.discover', { ...directoryAccount, query: 'Design' }],
      ['context.discover', { ...directoryAccount, query: 'Design', after: 'last' }]])
    expect(options()).toEqual(['Design · CROOM123', 'Design archive · CARCHIVE'])
    expect(document.activeElement).toBe(searchBox())
    directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [], next: null })
    await change(searchBox(), 'absent')
    await advance()
    expect(dom.container.textContent).toContain('No conversations found')
    expect(dom.container.textContent).toContain('Try another name or use Enter ID')
    expect(dom.container.textContent).not.toContain('Searching')
  } finally { vi.useRealTimers() }
})

it('stops advancing after clearing the query even if the last page arrives later', async () => {
  await openPicker()
  const late = pendingContext<'context.discover'>()
  const directory = vi.mocked(api.userContext.call)
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [], next: 'more' }).mockReturnValueOnce(late.promise)
  await click('Browse conversations')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await change(searchBox(), 'late')
    await advance()
    expect(directory.mock.calls.at(-1)).toEqual(['context.discover', { ...directoryAccount, query: 'late' }])
    await dom.click('[aria-label="Clear search"]')
    expect(directory.mock.calls.at(-1)).toEqual(['context.discover', directoryAccount])
    await act(async () => late.resolve({ ...directoryAccount, conversations: [{ channelId: 'C1' }], next: 'stop' }))
    await advance()
    expect(directory.mock.calls.filter(([method]) => method === 'context.discover')).toHaveLength(3)
    expect(options()).not.toContain('C1')
    expect(dom.container.textContent).toContain('Load more')
  } finally { vi.useRealTimers() }
})

it('resets the same query after direct A to B to A and discards its late old page', async () => {
  await openPicker()
  const late = pendingContext<'context.discover'>()
  const directory = vi.mocked(api.userContext.call)
  const base = { ...directoryAccount, conversations: [], next: null }
  directory.mockResolvedValueOnce(base)
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [{ name: 'A first', channelId: 'CA1' }], next: 'old-cursor' })
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [{ name: 'B result', channelId: 'CB1' }], next: null })
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [{ name: 'A again', channelId: 'CA2' }], next: null })
  await click('Browse conversations')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await change(searchBox(), 'A')
    await advance()
    await advance()
    await change(searchBox(), 'B')
    expect(directory.mock.calls.filter(([method]) => method === 'context.discover').map(([, input]) => input)).toEqual([
      directoryAccount,
      { ...directoryAccount, query: 'A' },
      { ...directoryAccount, query: 'A', after: 'old-cursor' }
    ])
    await advance()
    expect(options()).toEqual(['B result · CB1'])
    await change(searchBox(), 'A')
    await advance()
    await act(async () => late.resolve({ ...directoryAccount, conversations: [{ name: 'A late', channelId: 'COLD123' }], next: null }))
    expect(directory.mock.calls.filter(([method]) => method === 'context.discover').map(([, input]) => input)).toEqual([
      directoryAccount,
      { ...directoryAccount, query: 'A' },
      { ...directoryAccount, query: 'A', after: 'old-cursor' },
      { ...directoryAccount, query: 'B' },
      { ...directoryAccount, query: 'A' }
    ])
    expect(options()).toEqual(['A again · CA2'])
  } finally { vi.useRealTimers() }
})

it('keeps a confirmed result without rereading when a draft is reverted before debounce', async () => {
  await openPicker()
  const directory = vi.mocked(api.userContext.call)
  const confirmed = { name: 'AB team', channelId: 'C12' }
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [], next: null })
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [confirmed, { channelId: 'CA3' }], next: null })
    .mockRejectedValueOnce(new Error('Rate limited'))
  await click('Browse conversations')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await change(searchBox(), 'A')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(options()).toEqual(['AB team · C12', 'CA3'])
    await change(searchBox(), 'AB')
    await act(async () => { await vi.advanceTimersByTimeAsync(299) })
    expect(options()).toEqual(['AB team · C12'])
    await change(searchBox(), ' A ')
    await act(async () => { await vi.advanceTimersByTimeAsync(301) })
    expect(options()).toEqual(['AB team · C12', 'CA3'])
    expect(directory.mock.calls.filter(([method]) => method === 'context.discover')).toEqual([
      ['context.discover', directoryAccount], ['context.discover', { ...directoryAccount, query: 'A' }]
    ])
  } finally { vi.useRealTimers() }
})

it('retires an old page while a replacement query is still debouncing', async () => {
  await openPicker()
  const late = pendingContext<'context.discover'>()
  const directory = vi.mocked(api.userContext.call)
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [], next: null })
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [{ name: 'B result', channelId: 'CB1' }], next: null })
  await click('Browse conversations')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await change(searchBox(), 'A')
    await advance()
    await change(searchBox(), 'B')
    await act(async () => late.resolve({ ...directoryAccount, conversations: [{ name: 'Stale B', channelId: 'COLD123' }], next: null }))
    expect(options()).not.toContain('Stale B · COLD123')
    await advance()
    expect(options()).toEqual(['B result · CB1'])
    expect(directory.mock.calls.filter(([method]) => method === 'context.discover').map(([, input]) => input)).toEqual([
      directoryAccount,
      { ...directoryAccount, query: 'A' },
      { ...directoryAccount, query: 'B' }
    ])
  } finally { vi.useRealTimers() }
})

it.each(['CPEER123', 'Pe'])('keeps a local hit for %s through failed and partial searches and retires it after a confirmed miss', async query => {
  await openPicker()
  const directory = vi.mocked(api.userContext.call)
  const chat = { channelId: 'CPEER123', name: 'Peer' }
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [chat], next: null })
    .mockRejectedValueOnce(new Error('Try later'))
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [], next: 'more' })
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [], next: null })
  await click('Browse conversations')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(300) })
    const revertDraft = async () => {
      await change(searchBox(), query === 'Pe' ? 'Pee' : 'CPEER12')
      expect(options()).toEqual(['Peer · CPEER123'])
      await change(searchBox(), query)
      expect(options()).toEqual(['Peer · CPEER123'])
    }
    await change(searchBox(), query)
    expect(options()).toEqual(['Peer · CPEER123'])
    await advance()
    expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Try later')
    expect(options()).toEqual(['Peer · CPEER123'])
    await revertDraft()
    await advance()
    expect(directory.mock.calls.filter(([method]) => method === 'context.discover')).toHaveLength(2)
    await click('Retry')
    expect(options()).toEqual(['Peer · CPEER123'])
    expect(dom.container.textContent).toContain('Searching')
    await revertDraft()
    await advance()
    expect(options()).toEqual([])
    expect(dom.container.textContent).toContain('No conversations found')
    await key('Enter')
    expect(searchBox()).not.toBeNull()
    const search = { ...directoryAccount, query }
    expect(directory.mock.calls.slice(-3)).toEqual([
      ['context.discover', search], ['context.discover', search], ['context.discover', { ...search, after: 'more' }]
    ])
  } finally { vi.useRealTimers() }
})

it.each(['opening', 'clearing a draft', 'clearing a search'])('keeps a quickly loaded second page after %s', async scenario => {
  await openPicker()
  const directory = vi.mocked(api.userContext.call)
  const first = { name: 'First page', channelId: 'CFIRST' }
  const second = { name: 'Second page', channelId: 'CSECOND' }
  const browse = { ...directoryAccount, conversations: [first], next: 'page-2' }
  directory.mockResolvedValueOnce(browse)
  if (scenario === 'clearing a search') directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [], next: null })
    .mockResolvedValueOnce(browse)
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [second], next: null })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await click('Browse conversations')
    expect(options()).toEqual(['First page · CFIRST'])
    if (scenario !== 'opening') {
      await change(searchBox(), 'Needle')
      if (scenario === 'clearing a search') await act(async () => { await vi.advanceTimersByTimeAsync(300) })
      await dom.click('[aria-label="Clear search"]')
    }
    await click('Load more')
    expect(options()).toEqual(['First page · CFIRST', 'Second page · CSECOND'])
    await act(async () => { await vi.advanceTimersByTimeAsync(330) })
    expect(directory.mock.calls.filter(([method]) => method === 'context.discover')).toHaveLength(scenario === 'clearing a search' ? 4 : 2)
    expect(directory.mock.calls.at(-1)).toEqual(['context.discover', { ...directoryAccount, after: 'page-2' }])
    expect(options()).toEqual(['First page · CFIRST', 'Second page · CSECOND'])
  } finally { vi.useRealTimers() }
})

it('pauses automatic search after the first page plus twenty continuations', async () => {
  await openPicker()
  const directory = vi.mocked(api.userContext.call)
  let page = 0
  directory.mockImplementation(async (method, input) => {
    if (method !== 'context.discover') throw new Error('Unexpected ' + method)
    page++
    return { ...directoryAccount, conversations: [], next: 'page-' + page } as UserContextResultMap['context.discover']
  })
  await click('Browse conversations')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await change(searchBox(), 'Needle')
    for (let index = 0; index < 30; index++) await advance()
    const requests = directory.mock.calls.filter(([method, input]) => method === 'context.discover' && 'query' in input)
    expect(requests).toHaveLength(21)
    expect(dom.container.textContent).toContain('Search paused after 20 automatic continuations')
    expect(dom.container.textContent).not.toContain('Searching')
    expect([...dom.container.querySelectorAll('button')].some(button => button.textContent === 'Load more')).toBe(true)
    await click('Load more')
    await advance()
    expect(directory.mock.calls.filter(([method, input]) => method === 'context.discover' && 'query' in input)).toHaveLength(22)
  } finally { vi.useRealTimers() }
})

it('stops a repeated cursor without losing results or making another automatic request', async () => {
  await openPicker()
  const directory = vi.mocked(api.userContext.call)
  const result = { ...directoryAccount, conversations: [{ channelId: 'C1' }], next: 'same' }
  directory.mockResolvedValueOnce(result).mockResolvedValueOnce(result)
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [{ channelId: 'C1' }], next: null })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await click('Browse conversations')
    await click('Load more')
    await advance()
    expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('previous page')
    expect(options()).toEqual(['C1'])
    expect(directory.mock.calls.filter(([method]) => method === 'context.discover')).toHaveLength(2)
    await change(searchBox(), 'C1')
    expect(dom.container.querySelector('[role=alert]')).toBeNull()
    expect(options()).toEqual(['C1'])
    await advance()
    expect(directory.mock.calls.filter(([method]) => method === 'context.discover').map(([, input]) => input)).toEqual([
      directoryAccount,
      { ...directoryAccount, after: 'same' },
      { ...directoryAccount, query: 'C1' }
    ])
    expect(dom.container.querySelector('[role=alert]')).toBeNull()
    expect(options()).toEqual(['C1'])
  } finally { vi.useRealTimers() }
})

it.each([{ tokens: ['first', 'first'] }, { tokens: ['first', 'second', 'first'] }])('stops automatic search after a repeated cursor $tokens', async ({ tokens }) => {
  await openPicker()
  const directory = vi.mocked(api.userContext.call)
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [], next: null })
  for (const next of tokens) directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [{ channelId: 'C1' }], next })
  await click('Browse conversations')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await change(searchBox(), 'C1')
    for (const _token of tokens) await advance()
    expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('previous page')
    expect(options()).toEqual(['C1'])
    await advance()
    expect(directory.mock.calls.filter(([method]) => method === 'context.discover').map(([, input]) => input)).toEqual([
      directoryAccount,
      { ...directoryAccount, query: 'C1' },
      ...tokens.slice(0, -1).map(after => ({ ...directoryAccount, query: 'C1', after }))
    ])
  } finally { vi.useRealTimers() }
})

it('searches names and IDs across pages, retries the same cursor and preserves the exact selected conversation', async () => {
  await openPicker()
  const first = { name: 'Design 评审', channelId: 'CROOM456' }
  const second = { name: 'Design 评审', channelId: source.channelId }
  const directory = vi.mocked(api.userContext.call)
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [first, { channelId: 'DOTHER' }], next: 'page-2' })
    .mockRejectedValueOnce(new Error('Try later'))
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [first, second], next: null })
  await click('Browse conversations')
  expect(document.activeElement).toBe(searchBox())
  expect(options()).toEqual(['Design 评审 · CROOM456', 'DOTHER'])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await change(searchBox(), '评审 123')
    expect(dom.container.textContent).toContain('Searching')
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(dom.container.textContent).toContain('Try later')
  } finally { vi.useRealTimers() }
  await click('Retry')
  expect(directory.mock.calls.slice(-2)).toEqual(Array(2).fill(['context.discover', { ...directoryAccount, query: '评审 123' }]))
  expect(searchBox().value).toBe('评审 123')
  expect(options()).toEqual(['Design 评审 · CROOM123'])
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [first, second], next: null })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await change(searchBox(), 'DESign')
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  vi.useRealTimers()
  expect(options()).toEqual(['Design 评审 · CROOM456', 'Design 评审 · CROOM123'])
  expect(dom.container.textContent).toContain('2 conversations found')
  await key('Enter', true)
  expect(searchBox()).not.toBeNull()
  await key('ArrowDown')
  expect(document.getElementById(searchBox().getAttribute('aria-activedescendant')!)?.getAttribute('aria-label')).toBe('Design 评审 · CROOM123')
  await key('Enter')
  expect(document.activeElement?.textContent).toBe('Change conversation')
  expect(dom.container.querySelector('.conversation-choice')?.textContent).toContain('CROOM123')
  await dom.click('[data-option=full]')
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [first, second], next: null })
  await click('Change conversation')
  expect(dom.container.textContent).toContain('Add a source')
  expect(dom.container.querySelector('.source-setup [role=listbox]')).not.toBeNull()
  expect(dom.container.textContent).not.toContain('Save source')
  expect(dom.container.querySelector('[aria-selected=true]')?.textContent).toContain('CROOM123')
  await key('ArrowUp')
  await key('Escape')
  expect(dom.container.textContent).toContain('Save source')
  expect(document.activeElement?.textContent).toBe('Change conversation')
  expect(dom.container.querySelector('[data-option=full]')?.getAttribute('aria-checked')).toBe('true')
  await click('Save source')
  expect(calls.find(([method]) => method === 'context.source')).toEqual(['context.source',
    { source, enabled: true, continuous: false, retention: 'full', createOnly: true }])
  expect(dom.container.querySelector('[data-just-saved]')?.textContent).toContain('Design 评审')
  await click('Collect now')
  expect(calls.at(-1)).toEqual(['context.collect', { source, expectedRevision: 'initial' }])
  expect(dom.container.textContent).not.toContain('Choose Collect now')
})

it('prioritizes exact matches over prefixes and substrings without fetching during search', async () => {
  await openPicker()
  const directory = vi.mocked(api.userContext.call)
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [
    { name: 'A C123', channelId: 'CA' }, { name: 'C123 group', channelId: 'CB' },
    { name: 'C123', channelId: 'CC' }, { name: 'Other', channelId: 'C123' }
  ], next: null })
  await click('Browse conversations')
  const before = directory.mock.calls.length
  await change(searchBox(), '  c123 ')
  expect(options()).toEqual(['Other · C123', 'C123 · CC', 'C123 group · CB', 'A C123 · CA'])
  await change(searchBox(), 'no match')
  await key('Enter')
  expect(options()).toEqual([])
  await dom.click('[aria-label="Clear search"]')
  expect(options()).toHaveLength(4)
  expect(directory.mock.calls.length).toBe(before)
})

it.each([{ accountId: 'TOTHER:U12345' }, { adapterId: 'feishu' }])('rejects a misdirected discovery page %o', async mismatch => {
  await openPicker()
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ ...directoryAccount, ...mismatch,
    conversations: [{ name: 'Wrong room', channelId: source.channelId }], next: 'wrong-page' })
  await click('Browse conversations')
  expect(dom.container.textContent).toContain('Account changed')
  expect(dom.container.textContent).not.toContain('Wrong room')
  expect(dom.container.textContent).not.toContain('Load more')
  expect(options()).toEqual([])
})

it('retires open results on leaving Sources without reopening a directory on return', async () => {
  await openPicker()
  const request = pendingContext<'context.discover'>()
  const client = vi.mocked(api.userContext.call).mockReturnValueOnce(request.promise)
  await click('Browse conversations')
  await render(false)
  await act(async () => request.resolve({ ...directoryAccount, conversations: [{ name: 'Late room', channelId: source.channelId }], next: null }))
  await render()
  expect(dom.container.textContent).not.toContain('Late room')
  expect(searchBox()).toBeNull()
  expect(client.mock.calls.filter(([method]) => method === 'context.discover')).toEqual([['context.discover', directoryAccount]])
})

it('retires an off-page save receipt after leaving, without restoring a stale revision or collection state', async () => {
  await openPicker()
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
  const client = vi.mocked(api.userContext.call)
  const offPage = { sources: [], next: source }
  client.mockResolvedValueOnce(row()).mockResolvedValueOnce(offPage)
  await click('Save source')
  expect(dom.container.querySelector('[data-just-saved]')?.textContent).toContain('Collect now')
  await click('Edit source')
  await change(dom.container.querySelector('.source-policy select')!, 'off')
  const updated = row({ enabled: false, revision: 'changed' })
  client.mockResolvedValueOnce(updated)
  await click('Save changes')
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Off')
  await render(false)
  client.mockResolvedValueOnce(offPage)
  await render()
  expect(dom.container.querySelector('[data-personal-source]')).toBeNull()
  client.mockResolvedValueOnce({ sources: [updated], next: null })
  await click('Next page')
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Off')
  await click('Edit source')
  await change(dom.container.querySelector('.source-policy select')!, 'on')
  await click('Save changes')
  expect(client.mock.calls.at(-1)).toEqual(['context.source',
    { source, expectedRevision: 'changed', enabled: true, continuous: false, retention: 'metadata' }])
})

it('edits collection independently before choosing a conversation and while changing it', async () => {
  await openPicker()
  const setup = dom.container.querySelector('.source-setup')!
  const heading = setup.querySelector('h3')
  expect(heading?.textContent).toBe('Add a source')
  expect(setup.textContent).toContain('for you, Motes and Hooks')
  expect(setup.querySelector('[aria-current=step]')).toBeNull()
  expect(setup.querySelector('[role=radiogroup] [data-option=metadata][aria-checked=true]')).not.toBeNull()
  const timing = setup.querySelector<HTMLSelectElement>('.source-policy select')!
  await change(timing, 'background')
  await dom.click('.source-policy [data-option=full]')
  expect(setup.textContent).toContain('Includes text and attachment references.')
  expect(setup.textContent).not.toContain('Save source')
  expect(calls.filter(([method]) => ['context.discover','context.collect','context.source'].includes(method))).toEqual([])
  await click('Browse conversations')
  await click('Load more')
  await dom.click('[role=listbox] [role=option]')
  expect(setup.querySelector('h3')).toBe(heading)
  expect(setup.querySelector('.source-policy [data-option=full][aria-checked=true]')).not.toBeNull()
  expect(setup.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('background')
  expect(setup.textContent).toContain('Save source')
  await click('Change conversation')
  expect(setup.textContent).not.toContain('Save source')
  await change(setup.querySelector<HTMLSelectElement>('.source-policy select')!, 'on')
  await click('Close list')
  await click('Save source')
  expect(calls.filter(([method]) => method === 'context.source')).toEqual([['context.source',
    { source, enabled: true, continuous: false, retention: 'full', createOnly: true }]])
})

it('discards the account’s policy and manual ID on cancel without writing a source', async () => {
  await openPicker()
  await dom.click('.source-policy [data-option=full]')
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
  await click('Cancel')
  expect(dom.container.querySelector('.source-setup')).toBeNull()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  expect(dom.container.querySelector('.source-policy [data-option=metadata][aria-checked=true]')).not.toBeNull()
  expect(dom.container.textContent).not.toContain('Save source')
  expect(calls.filter(([method]) => ['context.discover','context.collect','context.source'].includes(method))).toEqual([])
})

it.each([false, true])('refreshes without pinning an old receipt when an add finishes after leaving Sources, returned=%s', async returned => {
  await openPicker()
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
  const pending = pendingContext<'context.source'>()
  const client = vi.mocked(api.userContext.call).mockReturnValueOnce(pending.promise)
  await click('Save source')
  await render(false)
  if (returned) await render()
  const readsBefore = calls.filter(([name]) => name === 'context.sources').length
  await act(async () => pending.resolve(row({ revision: 'old' })))
  if (!returned) {
    expect(calls.filter(([name]) => name === 'context.sources')).toHaveLength(readsBefore)
    await render()
  }
  expect(calls.filter(([name]) => name === 'context.sources')).toHaveLength(readsBefore + 1)
  expect(client.mock.calls.filter(([name]) => name === 'context.source')).toHaveLength(1)
  expect(dom.container.querySelector('[data-just-saved]')).toBeNull()
  expect(dom.container.querySelector('[data-personal-source]')).toBeNull()
  items = [row({ revision: 'current', enabled: false })]
  await click('Refresh')
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Off')
})

it('shares one on-demand capability read across multiple source editors and their retry', async () => {
  items = Array.from({ length: 50 }, (_, n) => row({ source: { ...source, channelId: 'CROOM' + n } }))
  await render()
  const client = vi.mocked(api.userContext.call)
  const requests = () => client.mock.calls.filter(([name]) => name === 'context.connectors').length
  expect(requests()).toBe(0)
  client.mockRejectedValueOnce(new Error('Capability read failed'))
  const editors = [...dom.container.querySelectorAll('button')].filter(button => button.textContent === 'Edit source')
  await act(async () => editors.forEach(button => button.click()))
  expect(requests()).toBe(1)
  expect(dom.container.querySelectorAll('.source-policy')).toHaveLength(50)
  await click('Retry connectors')
  expect(requests()).toBe(2)
  expect(dom.container.querySelectorAll('.source-policy option[value="background"]')).toHaveLength(50)
  await change(dom.container.querySelector('.source-policy select')!, 'off')
  await render(false)
  expect(requests()).toBe(2)
  await render()
  expect(requests()).toBe(3)
  expect(dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('off')
  expect(dom.container.querySelectorAll('.source-policy option[value="background"]')).toHaveLength(50)
})

it('keeps arrow navigation local to the changed conversation labels across loaded pages', async () => {
  await openPicker()
  let namesRead = 0
  const client = vi.mocked(api.userContext.call)
  for (let n = 0; n < 4; n++) {
    client.mockResolvedValueOnce({ ...directoryAccount, next: n === 3 ? null : 'page-' + (n + 1),
      conversations: Array.from({ length: 50 }, (_, i) => ({
        channelId: 'CTEST' + (n * 50 + i),
        get name() { namesRead++; return 'Available ' + (n * 50 + i) }
      })) })
  }
  await click('Browse conversations')
  namesRead = 0
  await key('ArrowDown')
  const onePage = namesRead
  for (let n = 0; n < 3; n++) await click('Load more')
  expect(options()).toHaveLength(200)
  namesRead = 0
  await key('ArrowDown')
  expect(namesRead).toBeLessThanOrEqual(onePage)
  await change(searchBox(), 'CTEST199')
  await key('Enter')
  expect(dom.container.querySelector('.conversation-choice')?.textContent).toContain('CTEST199')
  expect(client.mock.calls.filter(([name]) => name === 'context.discover')).toHaveLength(4)
})

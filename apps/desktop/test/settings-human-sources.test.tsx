// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HumanSource, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import type { DesktopContextMethod } from '../src/shared/contracts'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { savedSpanLabel } from '../src/renderer/src/components/settings/context/CollectionRange'
import { GrantLimits } from '../src/renderer/src/components/settings/context/GrantControls'
import { formatEndpoint, parseRange } from '../src/renderer/src/components/settings/context/ContextRange'
import { contextSourcesSettingsModule } from '../src/renderer/src/components/settings/modules/context'
import { api } from '../src/renderer/src/lib/api'
import { checkpointSourceSetupDrafts } from '../src/renderer/src/lib/source-setup-draft'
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
const listSources = ['context.sources', { includeCheckStatus: true, includeCapabilities: true, acceptCapabilities: ['scheduled-history', 'media-archive'] }] as const
const saveButton = () => dom.container.querySelector<HTMLButtonElement>('.source-setup__actions .primary-button')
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
let items: HumanSource[], next: UserContextResultMap['context.collect'] | undefined
const render = (active = true) => dom.render(<Pane config={moteConfig} active={active} onClose={() => {}} onNavigate={navigate} />)
async function click(text: string) {
  const node = [...dom.container.querySelectorAll('button')].find(it => it.textContent === text)
  if (!node) throw new Error('Missing ' + text + ' in ' + dom.container.textContent)
  const row = node.closest('[data-personal-source]')
  if (row && (node.closest('.source-extra[hidden]') || (row.hasAttribute('data-compact') && node.closest('.source-row-actions') && !node.classList.contains('source-more')))) {
    await act(async () => row.querySelector<HTMLButtonElement>('.source-more')!.click())
  }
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
let directSearch = false
beforeEach(async () => {
  // Each case gets a fresh private workstation. Remounts inside a case keep it.
  await checkpointSourceSetupDrafts()
  const prior = await api.ui.readSourceSetupDraft()
  if (prior) await api.ui.writeSourceSetupDraft(prior.revision, null)
  directSearch = false
  useAppStore.setState({ config: { ...moteConfig, workspaces: [] }, sessions: [], scratchTopicSnapshots: {} })
  calls.length = 0
  navigate.mockClear()
  items = [row()]
  next = undefined
  vi.spyOn(api.userContext, 'call').mockImplementation(async <M extends DesktopContextMethod,>(
    method: M, input: UserContextParamsMap[M]): Promise<UserContextResultMap[M]> => {
    calls.push([method, input])
    let value: unknown
    if (method === 'context.sources') {
      const requested = 'source' in input && input.source
      const sources = requested ? items.filter(({ source }) => source.channelId === requested.channelId &&
        source.accountId === requested.accountId && source.adapterId === requested.adapterId) : items
      value = { sources: 'after' in input ? [] : sources, next: null }
    } else if (method === 'context.connectors') value = { connectors: ['feishu','slack','feishu-docx'].map(adapterId =>
      ({ adapterId, identity: 'human', capabilities: adapterId === 'feishu-docx' ? ['account','document','automation'] : ['account','discover','history','range','automation',...(adapterId === 'feishu' ? directSearch ? ['search-groups','search-direct'] : ['search-groups'] : [])] })) }
    else if (method === 'context.accounts') value = { ...input, accountIds: [], hasDefault: true, custom: false }
    else if (method === 'context.account') value = 'adapterId' in input && input.adapterId === 'feishu' ? groupsAccount : directoryAccount
    else if (method === 'context.discover') value = { adapterId: source.adapterId, accountId: source.accountId,
      ...('after' in input ? { conversations: [{ channelId: source.channelId, name: 'Design review' }], next: null } :
        { conversations: [], next: 'next-page' }) }
    else if (method === 'context.source' && 'enabled' in input) {
      const saved = row({ source: input.source, ...(input.displayName && { displayName: input.displayName }), retention: input.retention, enabled: input.enabled, continuous: !!input.continuous })
      items = [saved, ...items.filter(item => item.source.channelId !== input.source.channelId)]
      value = saved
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

it('opens Sources without a Mote, verifies the selected personal account and schedules collection without a manual check or grant', async () => {
  items = []
  await dom.render(<SettingsPanel visible initialSection="context-sources" onClose={() => {}} />)
  const destination = dom.container.querySelector('nav [data-settings-target="context-sources"]')
  expect(destination?.getAttribute('aria-current')).toBe('page')
  const navIcon = destination?.closest('[role="group"][aria-label="Human Context"]')?.querySelector('svg')
  expect(navIcon?.getAttribute('data-semantic-icon')).toBe('object.human-context')
  expect(calls).toEqual([listSources])
  await click('Add source')
  expect(dom.container.textContent).not.toContain('Add a source from a personal account to get started.')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  expect(calls.slice(-2)).toEqual([['context.account', { adapterId: 'slack' }], ['context.connectors', { acceptCapabilities: ['scheduled-history', 'all-history'] }]])
  expect(dom.container.querySelector('.source-policy [data-option=full][aria-checked=true]')).not.toBeNull()
  expect(saveButton()?.disabled).toBe(true)
  expect(dom.container.querySelector('[aria-label="Conversation ID"]')).toBeNull()
  await click('Enter ID')
  expect(dom.container.textContent).toContain('Where do I find the conversation ID?')
  await change(dom.container.querySelector('[data-settings-pane=context-sources] input')!, source.channelId)
  await click('Save source')
  expect(calls.filter(([name]) => name === 'context.source')).toEqual([['context.source', { source, createOnly: true, enabled: true, continuous: true, retention: 'full' }]])
  expect(calls.some(([name]) => ['context.collect', 'context.ls', 'context.subscribe'].includes(name))).toBe(false)
  expect(dom.container.textContent).toContain(source.channelId)
  expect(dom.container.textContent).toContain('No successful check yet')
  expect(dom.container.textContent).not.toContain('Coverage unconfirmed')
  expect(dom.container.querySelector('[data-just-saved]')?.textContent).toContain('Full message')
  expect(dom.container.querySelector('[data-just-saved] .context-source-state')?.textContent).toBe('Automatic')
})

it('browses only the verified account on request, follows an empty page and saves background collection for the selected chat', async () => {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  expect(calls.map(([name]) => name)).toEqual(['context.sources', 'context.accounts', 'context.accounts', 'context.accounts',
    'context.account', 'context.connectors'])
  const account = { adapterId: source.adapterId, accountId: source.accountId }
  await click('Browse conversations')
  expect(calls.at(-1)).toEqual(['context.discover', account])
  await click('Load more')
  expect(calls.at(-1)).toEqual(['context.discover', { ...account, after: 'next-page' }])
  expect(dom.container.textContent).toContain('Design review')
  await dom.click('[role=listbox] [role=option]')
  await change(dom.container.querySelector('.context-policy select')!, 'background')
  expect(calls).toHaveLength(8)
  await click('Save source')
  expect(calls.slice(8)).toEqual([['context.source', { source, displayName: 'Design review', createOnly: true, enabled: true, continuous: true, retention: 'full' }], listSources])
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Automatic')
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
  expect(calls.slice(before)).toEqual([listSources])
  expect(dom.container.querySelector('.source-selection__items')?.textContent).toContain(source.channelId)
  expect(dom.container.textContent).toContain('Design review')
  expect(dom.container.textContent).toContain('Browse conversations')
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
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe(continuous ? 'Automatic' : 'On demand')
})

it('keeps the conversation and full retention draft on re-verification of the same account', async () => {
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
  expect(retention()).toBe('full')
  expect(saveButton()?.disabled).toBe(false)
  expect(chat().value).toBe(source.channelId)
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
  await click('Share with Mote…')
  expect(navigate).toHaveBeenCalledWith({
    section: 'context-access',
    humanSource: { source, retention: 'metadata' }
  })
})

it('distinguishes a confirmed page, repeats, an empty page, and an unavailable check without replaying counts', async () => {
  await render()
  const status = () => dom.container.querySelector('[data-collection-status]')?.textContent
  const page = () => dom.container.querySelector('[data-collection-page]')?.textContent
  next = { ...row({ revision: 'new', collectedAt: 900, more: true, coverage: 'partial' }), page: { received: 3, written: 1 } }
  await click('Collect now')
  expect(page()).toBe('3 received · 1 new or updated')
  expect(status()).toContain('More available')
  next = { ...row({ revision: 'repeat', collectedAt: 950 }), page: { received: 3, written: 0 } }
  await click('Collect next page')
  expect(page()).toBe('3 received · No changes')
  expect(status()).not.toContain('More available')
  next = { ...row({ revision: 'empty', collectedAt: 1000 }), page: { received: 0, written: 0 } }
  await click('Collect now')
  expect(page()).toBe('No records returned')
  expect(status()).toContain('Last successful check')
  expect(dom.container.textContent).not.toContain('Updated on this Host.')
  next = row({ revision: 'retry', issue: 'Source unreachable', coverage: 'partial', collectedAt: 1000 })
  await click('Collect now')
  expect(page()).toBeUndefined()
  expect(status()).toContain(new Date(1000).toLocaleString())
  expect(dom.container.textContent).toContain('Source unreachable')
  next = row({ revision: 'joined', collectedAt: 3020 })
  await click('Retry page')
  expect(page()).toBeUndefined()
  expect(status()).toContain(new Date(3020).toLocaleString())
  expect(dom.container.textContent).not.toContain('Updated on this Host.')
  expect(calls.map(([method]) => method)).toEqual(['context.sources', ...Array(5).fill('context.collect')])
})

it('keeps source edits during Collect and uses the new confirmed revision when saving', async () => {
  await render()
  await click('Edit source')
  await change(dom.container.querySelector('[data-personal-source] .context-detail input')!, 'My draft')
  await dom.click('[data-option=full]')
  next = { ...row({ revision: 'page', collectedAt: 1000 }), page: { received: 1, written: 1 } }
  await click('Collect now')
  expect(dom.container.querySelector<HTMLInputElement>('[data-personal-source] .context-detail input')?.value).toBe('My draft')
  expect(dom.container.querySelector('[data-option=full]')?.getAttribute('aria-checked')).toBe('true')
  await click('Save changes')
  expect(calls.at(-1)).toEqual(['context.source', { source, expectedRevision: 'page', displayName: 'My draft',
    enabled: true, continuous: false, retention: 'full' }])
})

it.each(['collect','edit'])('keeps the current grant selection after a late %s receipt for a deselected source', async kind => {
  const other = { ...source, channelId: 'DOTHER' }
  items = [row(),row({ source: other })]
  await render()
  const first = '[data-personal-source=CROOM123] [role=checkbox]'
  await dom.click(first)
  if (kind === 'edit') {
    await click('Edit source')
    await dom.click('[data-option=full]')
  }
  const late = pendingContext<'context.collect'>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(late.promise)
  await click(kind === 'collect' ? 'Collect now' : 'Save changes')
  await dom.click(first)
  await dom.click('[data-personal-source=DOTHER] [role=checkbox]')
  await act(async () => late.resolve(row({ revision: 'late', retention: kind === 'edit' ? 'full' : 'metadata' })))
  await checkpointSourceSetupDrafts()
  expect((await api.ui.readSourceSetupDraft())?.draft.selected).toEqual([{ source: other, retention: 'metadata' }])
  await click('Review access')
  expect(navigate).toHaveBeenCalledWith({ section: 'context-access', humanSource: { source: other, retention: 'metadata' } })
})

it('collects one page per click and recovers the exact unfinished window on a failed continuation', async () => {
  await render()
  await click('Collect now')
  expect(calls).toEqual([listSources, ['context.collect', { source, expectedRevision: 'initial' }]])
  expect(dom.container.textContent).toContain('More available')
  expect(dom.container.textContent).toContain('Last successful check')
  expect(dom.container.querySelector('[data-collection-page]')).toBeNull()
  next = row({ revision: 'failed', issue: 'Page unavailable', coverage: 'partial', more: true })
  await click('Collect next page')
  expect(dom.container.textContent).toContain('Page unavailable')
  await click('Review account')
  expect(navigate).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[data-account-editor=slack]')).not.toBeNull()
  expect([...dom.container.querySelectorAll('button')].map(button => button.textContent)).not.toContain('Backfill dates')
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

it('uses confirmed text from the opened item and keeps its original without another read', async () => {
  await render()
  await click('History')
  const client = vi.mocked(api.userContext.call)
  client.mockResolvedValueOnce({ source, sequence: 12,
    event: { ...event, text: '请 @_user_1 查收' },
    parts: [{ kind: 'text', text: '请 @林晓 查收' }] })
  await click('View message')
  expect(dom.container.querySelector('.context-message')?.textContent).toContain('请 @林晓 查收')
  expect(dom.container.querySelector('.context-history details')?.textContent).toContain('请 @_user_1 查收')
  expect(client.mock.calls).toEqual([listSources, ['context.history', { source, limit: 10 }], ['context.item', { source, sequence: 12 }]])
})

it('retries the exact page without capability hints when the original Host rejects that field', async () => {
  const client = vi.mocked(api.userContext.call)
  const second = { ...source, channelId: 'CNEXT' }
  client.mockResolvedValueOnce({ sources: items, next: source })
    .mockRejectedValueOnce(Object.assign(new Error('Unsupported field'), { code: 'INVALID_CONTROL_REQUEST' }))
    .mockRejectedValueOnce(Object.assign(new Error('Unsupported field'), { code: 'INVALID_CONTROL_REQUEST' }))
    .mockResolvedValueOnce({ sources: [row({ source: second })], next: null })
  await render()
  await click('Next page')
  expect(client.mock.calls).toEqual([listSources, ['context.sources', { ...listSources[1], after: source }],
    ['context.sources', { includeCapabilities: true, acceptCapabilities: ['scheduled-history', 'media-archive'], after: source }], ['context.sources', { after: source }]])
  expect(dom.container.textContent).toContain(second.channelId)
})

it('keeps a source directory error visible without retrying an unrelated failure', async () => {
  const client = vi.mocked(api.userContext.call)
  client.mockRejectedValueOnce(Object.assign(new Error('Directory unavailable'), { code: 'CONTROL_UNAVAILABLE' }))
  await render()
  expect(client.mock.calls).toEqual([listSources])
  expect(dom.container.textContent).toContain('Directory unavailable')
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
  expect(calls.at(-1)).toEqual(['context.sources', { ...listSources[1], after: source }])
  await click('First page')
  expect(calls.at(-1)).toEqual(listSources)
})

it('renders 50 sources at a constant one list request and one preview page for the selected source', async () => {
  items = Array.from({ length: 50 }, (_, i) => row({ source: { ...source, channelId: 'C' + i } }))
  await render()
  expect(dom.container.querySelectorAll('[data-personal-source]')).toHaveLength(50)
  await click('History')
  expect(calls).toEqual([listSources, ['context.history', { source: items[0]!.source, limit: 10 }]])
})

it('recovers a backfill interrupted before the first receipt and keeps an external policy change on conflict', async () => {
  items = [row({ range, coverage: 'partial' })]
  await render()
  expect(dom.container.textContent).toContain('Resume backfill')
  expect([...dom.container.querySelectorAll('button')].map(button => button.textContent)).not.toContain('Backfill dates')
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
    .toEqual([['context.source', { source, displayName: 'Design review', createOnly: true, enabled: true, continuous: true, retention: 'full' }]])
  expect(JSON.stringify(calls)).not.toContain('fixture')
  expect(navigate).not.toHaveBeenCalled()
})

it.each([['account', 'work'], ['schedule', 'on-call'], ['both', 'prod$(true)']])('exposes the original profile next to a failed %s without switching identity or starting collection', async (kind, profile) => {
  const original = { adapterId: 'feishu-cli', accountId: 'feishu:' + profile + ':cli_demo:ou_original', channelId: 'oc_room' }
  const issue = 'The original credential could not be confirmed.'
  items = [timingRow(original.channelId, {
    source: original, continuous: true, issue: kind === 'schedule' ? null : issue,
    checkStatus: kind === 'account' ? {} : { issue }
  })]
  await render()
  const buttons = [...dom.container.querySelectorAll('button')].filter(node => node.textContent === 'Review account')
  expect(buttons).toHaveLength(1)
  expect(buttons[0]!.closest('[hidden]')).toBeNull()
  expect(dom.container.querySelectorAll('[data-personal-source] [role=alert]')).toHaveLength(1)
  expect(calls).toEqual([listSources])
  await act(async () => buttons[0]!.click())
  const editor = dom.container.querySelector('[data-account-editor]')!
  expect(editor.textContent).toContain('Original profile ' + profile)
  expect(editor.querySelector('.human-scope-check')!.textContent).toBe('lark-cli auth status --json --profile ' + (kind === 'both' ? 'NAME' : profile))
  expect(calls).toEqual([listSources])
  await click('Check account')
  expect(calls.at(-1)).toEqual(['context.account', { adapterId: original.adapterId, accountId: original.accountId }])
  expect(calls.some(([method]) => method === 'context.collect' || method === 'context.source')).toBe(false)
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

const availableHistory: UserContextResultMap['context.connectors'] = { connectors: [{ adapterId: source.adapterId, identity: 'human',
  capabilities: ['history', 'range', 'on-demand', 'scheduled-history', 'all-history'] }] }

async function startSourceDraft() {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  vi.mocked(api.userContext.call).mockResolvedValueOnce(directoryAccount).mockResolvedValueOnce(availableHistory)
  await click('Check account')
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
}

it.each([
  { mode: 'background', recent: false }, { mode: 'on', recent: false },
  { mode: 'background', recent: true }, { mode: 'off', recent: false }
])('sets automatic timing and initial history independently for a new $mode source (recent=$recent)', async ({ mode, recent }) => {
  await startSourceDraft()
  const timing = dom.container.querySelector<HTMLSelectElement>('.source-policy select')!
  expect(timing.value).toBe('background')
  expect(dom.container.querySelector('[aria-label="First collection"] [aria-checked=true]')?.textContent).toBe('All available')
  if (mode !== 'background') await change(timing, mode)
  const help = dom.container.querySelector('.source-policy__timing small')!.textContent
  if (mode === 'background') {
    expect(help).toContain('more often in active chats where supported')
    expect(help).toContain('Rate limits')
    expect(help).toContain('withdrawn between checks')
  } else {
    expect(help).not.toContain('once a minute')
    expect(help).not.toContain('withdrawn between checks')
  }
  if (recent) await dom.click('[data-option=recent]')
  if (mode === 'off') expect(dom.container.querySelector('[aria-label="First collection"]')).toBeNull()
  await click('Save source')
  expect(calls.filter(([method]) => method === 'context.source')).toEqual([['context.source', {
    source, enabled: mode !== 'off', continuous: mode === 'background', retention: 'full', createOnly: true,
    ...(!recent && mode !== 'off' && { initialHistory: 'all' })
  }]])
  if (mode === 'on') expect(dom.container.querySelector('.source-receipt')?.textContent).toContain('read the first page')
  expect(calls.some(([method]) => method === 'context.collect' || method === 'context.subscribe')).toBe(false)
})

it('clears manual timing, range and retention choices when leaving the verified account', async () => {
  await startSourceDraft()
  await change(dom.container.querySelector('.source-policy select')!, 'on')
  await dom.click('[data-option=recent]')
  await dom.click('[data-option=metadata]')
  await click('Change account')
  await checkpointSourceSetupDrafts()
  expect((await api.ui.readSourceSetupDraft())?.draft.adding).toBeFalsy()
  await dom.click('[data-connector-instance="feishu:file"]')
  vi.mocked(api.userContext.call).mockResolvedValueOnce(groupsAccount).mockResolvedValueOnce({
    connectors: [{ adapterId: groupsAccount.adapterId, identity: 'human', capabilities: ['history', 'all-history'] }]
  })
  await click('Check account')
  expect(dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('background')
  expect(dom.container.querySelector('[data-option=all]')?.getAttribute('aria-checked')).toBe('true')
  expect(dom.container.querySelector('[data-option=full]')?.getAttribute('aria-checked')).toBe('true')
  expect(saveButton()?.disabled).toBe(true)
  expect(calls.some(([method]) => method === 'context.source')).toBe(false)
})

it('restores the reviewed all-history window and the manual schedule without submitting them', async () => {
  await startSourceDraft()
  await change(dom.container.querySelector('.source-policy select')!, 'on')
  await checkpointSourceSetupDrafts()
  expect((await api.ui.readSourceSetupDraft())?.draft.adding?.policy).toEqual({
    enabled: true, retention: 'full', continuous: false, initialHistory: 'all'
  })
  await dom.render(null)
  await render()
  await click('Resume adding sources')
  vi.mocked(api.userContext.call).mockResolvedValueOnce(directoryAccount).mockResolvedValueOnce(availableHistory)
  await click('Check account')
  expect(dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('on')
  expect(dom.container.querySelector('[data-option=all]')?.getAttribute('aria-checked')).toBe('true')
  expect(calls.some(([method]) => method === 'context.source')).toBe(false)
  await click('Save source')
  expect(calls).toContainEqual(['context.source', {
    source, createOnly: true, retention: 'full', enabled: true, continuous: false, initialHistory: 'all'
  }])
})

it('does not turn an older on-demand draft into an automatic check or widen its first window', async () => {
  const draft = { revision: 'original', draft: { adding: { ...directoryAccount, fromFile: true, manual: source.channelId,
    chats: [], policy: { enabled: true, retention: 'full' as const, continuous: false } }, selected: [] } }
  vi.spyOn(api.ui, 'readSourceSetupDraft').mockResolvedValueOnce(draft)
  await render()
  await click('Resume adding sources')
  vi.mocked(api.userContext.call).mockResolvedValueOnce(directoryAccount).mockResolvedValueOnce(availableHistory)
  await click('Check account')
  expect(dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('on')
  expect(dom.container.querySelector('[data-option=recent]')?.getAttribute('aria-checked')).toBe('true')
  await click('Save source')
  expect(calls).toContainEqual(['context.source', {
    source, createOnly: true, retention: 'full', enabled: true, continuous: false
  }])
})

it('preserves manual addition when the original Host only accepts a legacy connector read', async () => {
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  const client = vi.mocked(api.userContext.call)
  client.mockResolvedValueOnce(directoryAccount).mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' })
    .mockResolvedValueOnce({ connectors: [{ adapterId: source.adapterId, identity: 'human', capabilities: ['history', 'on-demand'] }] })
  await click('Check account')
  expect(client.mock.calls.slice(-2)).toEqual([
    ['context.connectors', { acceptCapabilities: ['scheduled-history', 'all-history'] }],
    ['context.connectors', {}]
  ])
  expect(dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('on')
  expect(dom.container.querySelector('[aria-label="First collection"]')).toBeNull()
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
  await click('Save source')
  expect(calls).toContainEqual(['context.source', {
    source, createOnly: true, retention: 'full', enabled: true, continuous: false
  }])
})

it('offers automatic personal checks for an opted-in on-demand connector while creating a source', async () => {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  const client = vi.mocked(api.userContext.call)
  client.mockResolvedValueOnce(directoryAccount).mockResolvedValueOnce({
    connectors: [{ adapterId: source.adapterId, identity: 'human', capabilities: ['history', 'on-demand', 'scheduled-history'] }]
  })
  await click('Check account')
  expect(client).toHaveBeenCalledWith('context.connectors', { acceptCapabilities: ['scheduled-history', 'all-history'] })
  const timing = dom.container.querySelector<HTMLSelectElement>('.source-policy select')!
  expect(timing.value).toBe('background')
  expect(timing.querySelector('option[value=background]')?.textContent).toContain('Automatic')
  expect(dom.container.querySelector('.source-policy__history')).toBeNull()
  expect(dom.container.querySelector('.source-policy__timing')?.textContent).toContain('about once a minute')
  expect(dom.container.querySelector('.source-policy__scope')?.textContent).toContain('No live sync or Hook runs.')
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
  await click('Save source')
  expect(client).toHaveBeenCalledWith('context.source', {
    source, createOnly: true, enabled: true, continuous: true, retention: 'full'
  })
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Automatic')
  expect(dom.container.textContent).toContain('No successful check yet')
  expect(client.mock.calls.some(([name]) => ['context.background-source', 'context.collect', 'context.subscribe'].includes(name))).toBe(false)
})

it.each([
  { retention: 'metadata' as const, capabilities: ['history', 'on-demand', 'scheduled-history'] as const },
  { retention: 'full' as const, capabilities: ['history', 'automation'] as const }
])('switches automatic collection from one row only after the Host confirms, preserving $retention', async ({ retention, capabilities }) => {
  const room = { ...row({ displayName: 'Daily', retention, more: true, coverage: 'partial' }), capabilities }
  items = [room, ...Array.from({ length: 49 }, (_, i) => ({
    ...room, source: { ...source, channelId: 'other-' + i }, displayName: 'Other ' + i
  }))]
  await render()
  const toggle = () => dom.container.querySelector<HTMLInputElement>('[role=switch][aria-label="Automatic collection · Daily"]')!
  const rowNode = toggle().closest('[data-personal-source]')!
  expect(toggle().checked).toBe(false)
  expect(calls).toEqual([listSources])
  const client = vi.mocked(api.userContext.call)
  const pending = pendingContext<'context.source'>()
  client.mockReturnValueOnce(pending.promise)
  await act(async () => toggle().click())
  expect(client).toHaveBeenLastCalledWith('context.source', {
    source, enabled: true, retention, continuous: true, expectedRevision: 'initial'
  })
  expect(toggle().checked).toBe(false)
  expect(toggle().getAttribute('aria-disabled')).toBe('true')
  await act(async () => toggle().click())
  expect(toggle().checked).toBe(false)
  await act(async () => pending.resolve({ ...row({ retention, more: true, coverage: 'partial' }), continuous: true, displayName: 'Daily', revision: 'next' }))
  expect(toggle().checked).toBe(true)
  expect(toggle().hasAttribute('aria-disabled')).toBe(false)
  expect(rowNode.querySelector('.source-collect')?.textContent).toBe('Collect next page')
  expect(dom.container.querySelectorAll('[role=switch]:checked')).toHaveLength(1)
  client.mockResolvedValueOnce({ ...room, revision: 'manual', continuous: false })
  await act(async () => toggle().click())
  expect(client).toHaveBeenLastCalledWith('context.source', {
    source, enabled: true, retention, continuous: false, expectedRevision: 'next'
  })
  expect(toggle().checked).toBe(false)
  expect(client.mock.calls.map(([name]) => name)).toEqual(['context.sources', 'context.source', 'context.source'])
})

type ListedSource = UserContextResultMap['context.sources']['sources'][number]

function timingRow(channelId: string, patch: Partial<ListedSource> = {}): ListedSource {
  return { ...row({ source: { ...source, channelId } }), capabilities: ['history', 'automation'], ...patch }
}

function timingWrite(item: HumanSource, continuous: boolean) {
  return ['context.source', { source: item.source, enabled: true, retention: item.retention, continuous, expectedRevision: item.revision }]
}

const clockAt = (at: number) => new Date(at).toTimeString().slice(0, 8)

it.each(['switch', 'selection'])('keeps the %s save separate from actual automatic pages updated within a minute', async trigger => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const item = timingRow('LIVE')
  items = [item]
  await render()
  if (trigger === 'switch') await dom.click('.context-source-state [role=switch]')
  else {
    await click('Select visible')
    await click('Enable automatic')
  }
  const summary = () => dom.container.querySelector<HTMLElement>('.source-checked')!
  const details = () => dom.container.querySelector('[data-collection-status]')!
  expect(summary().textContent).toContain('Awaiting status')
  expect(summary().textContent).not.toContain('Checking')
  const notify = watch.mock.calls[0]![0]
  const at = new Date().setHours(10, 40, 0, 0)
  const update = async (checkStatus: NonNullable<ListedSource['checkStatus']>) => {
    const next = { ...item, continuous: true, checkStatus }
    items = [next]
    notify({ kind: 'collection', source: item.source })
    notify({ kind: 'collection', source: item.source })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await update({})
    expect(summary().textContent).toBe('Scheduled')
    await update({ startedAt: at })
    expect(summary().textContent).toContain('Checking')
    expect(summary().textContent).toContain(clockAt(at))
    await update({ lastSuccessAt: at + 1000, received: 7, written: 3, more: true, nextAt: at + 2000 })
    expect(summary().textContent).toContain(clockAt(at + 1000) + ' · More')
    expect(summary().textContent).toContain('Next ' + clockAt(at + 2000))
    expect(summary().title).toContain('7 received · 3 new or updated')
    expect(summary().closest('[hidden]')).toBeNull()
    await dom.click('.source-more')
    expect(details().closest('[hidden]')).toBeNull()
    expect(details().textContent).toContain('7 received · 3 new or updated · More pages available')
    expect(details().textContent).toContain('Next check scheduled for ' + new Date(at + 2000).toLocaleString())
    await update({ lastSuccessAt: at + 3000, received: 0, written: 0, nextAt: at + 63000 })
    expect(summary().textContent).toContain(clockAt(at + 3000))
    expect(summary().textContent).not.toContain('More')
    expect(summary().textContent).toContain('Next ' + clockAt(at + 63000))
    expect(details().textContent).toContain('No records returned')
    expect(details().textContent).not.toContain('7 received')
    expect(dom.container.querySelector('[data-collection-page]')).toBeNull()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(calls).toEqual([listSources, timingWrite(item, true), ...Array(4).fill(listSources)])
  } finally { vi.useRealTimers() }
})

it('retains a failed date page and the next source check without assuming which window it will read', async () => {
  const at = new Date().setHours(11, 6, 2, 0)
  const pending = { continuous: true, range, coverage: 'partial' as const, issue: 'Check the selected dates', collectedAt: at }
  items = [
    timingRow('RECENT', { ...pending, checkStatus: { lastSuccessAt: at, received: 12, written: 0, nextAt: at + 60000 } }),
    timingRow('RETRY', { ...pending, checkStatus: { lastSuccessAt: at - 5000, more: true, issue: 'Rate limited', nextAt: at + 70000 } })
  ]
  await render()
  const [recent, retry] = dom.container.querySelectorAll('[data-personal-source]')
  expect(recent!.querySelector('.source-checked')!.textContent).toContain(clockAt(at))
  expect(recent!.textContent).toContain('Automatic checks run separately')
  expect(recent!.textContent).toContain('12 received · No changes')
  expect(recent!.querySelector('.source-collect')!.textContent).toContain('Retry page')
  const status = retry!.querySelector<HTMLElement>('.source-checked')!
  expect(status.textContent).toContain('Check failed')
  expect(status.textContent).toContain('Next ' + clockAt(at + 70000))
  expect(status.title).toContain('More pages available')
  expect(status.title).toContain('Next check scheduled for ' + new Date(at + 70000).toLocaleString())
  expect(retry!.textContent).toContain('Check the selected dates')
  expect(retry!.textContent).toContain('Rate limited')
  await click('Select visible')
  expect(retry!.querySelector('.source-checked')!.closest('[hidden]')).toBeNull()
  expect(calls).toEqual([listSources])
})

it('requires a fresh Host snapshot after losing observation of an in-flight automatic check', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const item = timingRow('ACTIVE', { continuous: true, checkStatus: { startedAt: Date.now() } })
  items = [item]
  await render()
  const status = () => dom.container.querySelector('.source-checked')!.textContent
  const connection = watch.mock.calls[0]![1]
  expect(status()).toContain('Checking')
  await act(async () => connection('unavailable'))
  expect(status()).toContain('Status unknown')
  const pending = pendingContext<'context.sources'>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(pending.promise)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await act(async () => { connection('ready'); await vi.advanceTimersByTimeAsync(200) })
    expect(status()).toContain('Status unknown')
    await act(async () => pending.resolve({ sources: [{ ...item, checkStatus: { lastSuccessAt: Date.now(), nextAt: Date.now() + 60000 } }], next: null }))
    expect(status()).toContain('Next')
    expect(status()).not.toContain('Checking')
  } finally { vi.useRealTimers() }
})

it('keeps automatic switches when a Host supports timing but declines check status', async () => {
  const client = vi.mocked(api.userContext.call)
  const item = timingRow('EARLIER', { continuous: true, collectedAt: Date.now() })
  client.mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' }).mockResolvedValueOnce({ sources: [item], next: null })
  await render()
  expect(client.mock.calls).toEqual([listSources, ['context.sources', { includeCapabilities: true, acceptCapabilities: ['scheduled-history', 'media-archive'] }]])
  expect(dom.container.querySelector<HTMLInputElement>('.context-source-state [role=switch]')!.checked).toBe(true)
  expect(dom.container.querySelector('.source-checked')!.textContent).toContain('Awaiting status')
  await dom.click('.context-source-state [role=switch]')
  expect(client.mock.calls.at(-1)).toEqual(timingWrite(item, false))
  expect(dom.container.querySelector('.source-checked')!.textContent).not.toContain('Awaiting status')
})

// Resolve concurrent writes by identity, independently of the Host's response order.
function answerTimingWrites(write: (input: UserContextParamsMap['context.source']) => Promise<HumanSource>) {
  const client = vi.mocked(api.userContext.call)
  const read = client.getMockImplementation()!
  client.mockImplementation(<M extends DesktopContextMethod,>(method: M, input: UserContextParamsMap[M]) => {
    if (method === 'context.source' && 'enabled' in input) return write(input) as Promise<UserContextResultMap[M]>
    return read(method, input)
  })
  return client
}

it.each([1, 49])('batches automatic collection across filtered pages with constant requests (unrelated sources: %i)', async count => {
  const first = timingRow(source.channelId, { displayName: 'Design' })
  const second = timingRow(source.channelId, {
    source: { ...source, accountId: 'TOTHER:U12345' }, displayName: 'Design', revision: 'second'
  })
  const others = Array.from({ length: count }, (_, i) => timingRow('OTHER' + i))
  const client = answerTimingWrites(async input => row({ source: input.source, displayName: 'Design',
    retention: input.retention, continuous: true, revision: 'updated' }))
  client.mockResolvedValueOnce({ sources: [first], next: first.source })
    .mockResolvedValueOnce({ sources: [second, ...others], next: null })
  await render()
  await click('Select visible')
  await click('Next page')
  const filter = dom.container.querySelector<HTMLInputElement>('[aria-label="Filter personal sources"]')!
  await change(filter, 'Design')
  await click('Select visible')
  await click('Deselect visible')
  expect(dom.container.textContent).toContain('Selected sources (1)')
  expect(dom.container.querySelector<HTMLInputElement>('[data-personal-source] [role=checkbox]')?.checked).toBe(false)
  await click('Select visible')
  expect(client.mock.calls).toEqual([listSources, ['context.sources', { ...listSources[1], after: first.source }]])

  // A different window changed the off-page policy. Preserve it without widening the sharing draft.
  const current = { ...first, retention: 'full' as const, revision: 'new-policy' }
  items = [current]
  await click('Enable automatic')
  expect(client.mock.calls.slice(2)).toHaveLength(3)
  expect(client.mock.calls.slice(2)).toEqual(expect.arrayContaining([
    ['context.sources', { ...listSources[1], source: first.source }], timingWrite(current, true), timingWrite(second, true)
  ]))
  expect(filter.value).toBe('Design')
  expect(dom.container.querySelector<HTMLInputElement>('[data-personal-source] [role=switch]')?.checked).toBe(true)
  const selected = [first, second].map(({ source, retention, displayName }) => ({ source, retention, displayName }))
  await checkpointSourceSetupDrafts()
  expect((await api.ui.readSourceSetupDraft())?.draft.selected).toEqual(selected)
  await click('Review access')
  expect(navigate).toHaveBeenCalledWith({ section: 'context-access', humanSources: selected })
})

it('batches automatic collection only for eligible changes while preserving a busy row and a policy draft', async () => {
  const editing = timingRow('EDIT')
  const busy = timingRow('BUSY')
  const manual = timingRow('MANUAL', { retention: 'full', capabilities: ['history', 'scheduled-history', 'on-demand'] })
  const scheduled = timingRow('SCHEDULED', { continuous: true })
  items = [editing, busy, manual, scheduled, timingRow('PAUSED', { enabled: false }),
    timingRow('UNSUPPORTED', { capabilities: ['history', 'on-demand'] })]
  await render()
  await dom.click('[data-personal-source=EDIT] .context-source-state button')
  await change(dom.container.querySelector('[data-personal-source=EDIT] .context-detail input')!, 'Keep this draft')
  await dom.click('[data-option=full]')
  const pending = pendingContext<'context.collect'>()
  const client = vi.mocked(api.userContext.call)
  client.mockReturnValueOnce(pending.promise)
  await dom.click('[data-personal-source=BUSY] .source-collect')
  expect(client).toHaveBeenLastCalledWith('context.collect', { source: busy.source, expectedRevision: busy.revision })
  await click('Select visible')
  client.mockClear()
  const saved = { ...manual, continuous: true, revision: 'automatic' }
  client.mockResolvedValueOnce(saved)
  await click('Enable automatic')
  expect(client.mock.calls).toEqual([timingWrite(manual, true)])
  expect(dom.container.querySelectorAll('[role=switch]:checked')).toHaveLength(2)
  const result = dom.container.querySelector('[data-timing-result]')?.textContent
  expect(result).toContain('1 updated')
  expect(result).toContain('1 unchanged')
  expect(result).toContain('4 skipped')
  await click('Turn off automatic')
  expect(client.mock.calls.slice(1)).toHaveLength(2)
  expect(client.mock.calls.slice(1)).toEqual(expect.arrayContaining([timingWrite(saved, false), timingWrite(scheduled, false)]))
  for (const item of [manual, scheduled]) {
    expect(dom.container.querySelector<HTMLInputElement>(`[data-personal-source="${item.source.channelId}"] [role=switch]`)?.checked).toBe(false)
  }
  await act(async () => pending.resolve({ ...busy, revision: 'collected', page: { received: 2, written: 1 } }))
  expect(dom.container.querySelector('[data-personal-source=BUSY] [data-collection-page]')?.textContent).toContain('2 received')
  await click('Save changes')
  expect(client).toHaveBeenLastCalledWith('context.source', {
    source: editing.source, enabled: true, continuous: false, retention: 'full', displayName: 'Keep this draft', expectedRevision: editing.revision
  })
})

it('includes an off-page source in automatic collection once its manual check finishes while hidden', async () => {
  const checking = timingRow('CHECKING')
  const client = vi.mocked(api.userContext.call)
  client.mockResolvedValueOnce({ sources: [checking], next: checking.source })
  await render()
  const pending = pendingContext<'context.collect'>()
  client.mockReturnValueOnce(pending.promise)
  await dom.click('[data-personal-source=CHECKING] .source-collect')
  expect(client).toHaveBeenLastCalledWith('context.collect', { source: checking.source, expectedRevision: checking.revision })
  await click('Select visible')
  client.mockResolvedValueOnce({ sources: [timingRow('OTHER')], next: null })
  await click('Next page')
  client.mockClear()
  await click('Enable automatic')
  expect(client).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[data-timing-result]')?.textContent).toContain('1 skipped')
  const current = { ...checking, revision: 'collected', collectedAt: 1000 }
  items = [current]
  await act(async () => pending.resolve(current))
  await click('Enable automatic')
  expect(client.mock.calls).toEqual([
    ['context.sources', { ...listSources[1], source: checking.source }], timingWrite(current, true)
  ])
  expect(dom.container.querySelector('[data-timing-result]')?.textContent).toContain('1 updated')
})

it('retries failed automatic collection changes against fresh settings without replaying a success', async () => {
  const confirmed = timingRow('CONFIRMED')
  const failed = timingRow('FAILED')
  items = [confirmed, failed]
  await render()
  await click('Select visible')
  const client = answerTimingWrites(async input => {
    if (input.source.channelId === failed.source.channelId && input.expectedRevision === failed.revision) {
      throw new Error('Source revision changed')
    }
    return row({ source: input.source, continuous: true, retention: input.retention, revision: 'saved' })
  })
  client.mockClear()
  await click('Enable automatic')
  expect(client.mock.calls).toHaveLength(2)
  expect(client.mock.calls).toEqual(expect.arrayContaining([timingWrite(confirmed, true), timingWrite(failed, true)]))
  const result = () => dom.container.querySelector('[data-timing-result]')?.textContent
  expect(result()).toContain('Source revision changed')
  expect(result()).toContain('FAILED')
  expect(dom.container.querySelector<HTMLInputElement>('[data-personal-source=CONFIRMED] [role=switch]')?.checked).toBe(true)
  expect(dom.container.querySelector<HTMLInputElement>('[data-personal-source=FAILED] [role=switch]')?.checked).toBe(false)
  const current = { ...failed, revision: 'newer', retention: 'full' as const }
  items = [current]
  await click('Retry failed')
  expect(client.mock.calls.slice(2)).toEqual([
    ['context.sources', { ...listSources[1], source: failed.source }], timingWrite(current, true)
  ])
  expect(dom.container.querySelectorAll('[role=switch]:checked')).toHaveLength(2)
  expect(dom.container.textContent).not.toContain('Retry failed')
})

it('releases each automatic collection row on confirmation and keeps failed details after changing selection', async () => {
  const quick = timingRow('QUICK')
  const slow = timingRow('SLOW')
  const failed = timingRow('FAILED')
  items = [quick, slow, failed]
  await render()
  await click('Select visible')
  const pending = pendingContext<'context.source'>()
  const saved = { ...quick, continuous: true, revision: 'confirmed' }
  const client = answerTimingWrites(async input => {
    if (input.source.channelId === slow.source.channelId) return pending.promise
    if (input.source.channelId === failed.source.channelId) throw new Error('Host refused this change')
    return input.continuous ? saved : { ...quick, revision: 'manual' }
  })
  client.mockClear()
  await click('Enable automatic')
  expect(client.mock.calls).toHaveLength(3)
  const toggle = (channelId: string) => dom.container.querySelector<HTMLInputElement>(
    `[data-personal-source="${channelId}"] [role=switch]`)!
  expect(toggle('SLOW').checked).toBe(false)
  expect(toggle('QUICK').checked).toBe(true)
  await act(async () => toggle('QUICK').click())
  expect(client.mock.calls.slice(3)).toEqual([timingWrite(saved, false)])
  await act(async () => pending.resolve({ ...slow, continuous: true, revision: 'later' }))
  expect(toggle('SLOW').checked).toBe(true)
  expect(toggle('QUICK').checked).toBe(false)
  expect(dom.container.textContent).toContain('Retry failed')
  await dom.click('[data-personal-source=FAILED] [role=checkbox]')
  const result = dom.container.querySelector('[data-timing-result]')?.textContent
  expect(result).toContain('FAILED')
  expect(result).toContain('Host refused this change')
  expect(dom.container.textContent).not.toContain('Retry failed')
  await dom.click('[data-personal-source=FAILED] [role=checkbox]')
  expect(dom.container.textContent).not.toContain('Retry failed')
  await click('Dismiss')
  expect(dom.container.querySelector('[data-timing-result]')).toBeNull()
  expect(client.mock.calls).toHaveLength(4)
})

it('bounds automatic collection writes, ignores duplicate actions and keeps the selection made while waiting', async () => {
  const selected = Array.from({ length: 6 }, (_, i) => timingRow('TARGET' + i))
  const other = timingRow('OTHER')
  items = [...selected, other]
  await render()
  await click('Select visible')
  await dom.click('[data-personal-source=OTHER] [role=checkbox]')
  const pending = pendingContext<'context.source'>()
  const client = answerTimingWrites(async input => {
    await pending.promise
    return row({ source: input.source, continuous: true, revision: 'saved' })
  })
  client.mockClear()
  await click('Enable automatic')
  expect(client.mock.calls).toHaveLength(4)
  await click('Enable automatic')
  await click('Turn off automatic')
  await dom.click('[data-personal-source=TARGET0] [role=switch]')
  expect(client.mock.calls).toHaveLength(4)
  expect(dom.container.querySelectorAll('[role=switch]:checked')).toHaveLength(0)
  await click('Clear selection')
  await dom.click('[data-personal-source=OTHER] [role=checkbox]')
  await act(async () => pending.resolve(row()))
  expect(client.mock.calls).toHaveLength(selected.length)
  expect(client.mock.calls).toEqual(expect.arrayContaining(selected.map(item => timingWrite(item, true))))
  expect(dom.container.querySelectorAll('[role=switch]:checked')).toHaveLength(selected.length)
  await click('Review access')
  expect(navigate).toHaveBeenCalledWith({ section: 'context-access', humanSource: { source: other.source, retention: other.retention } })
})

it('keeps the original timing after a rejected change and keeps policy drafts separate from quick changes', async () => {
  const sources = [{ ...row({ displayName: 'Work' }), capabilities: ['history', 'scheduled-history', 'on-demand'] as const },
    { ...row({ source: { ...source, channelId: 'paused' }, enabled: false }), capabilities: ['history'] as const },
    { ...row({ source: { ...source, channelId: 'manual' } }), capabilities: ['history', 'on-demand'] as const }]
  items = sources
  await render()
  expect(dom.container.querySelectorAll('[role=switch]')).toHaveLength(1)
  const toggle = dom.container.querySelector<HTMLInputElement>('[role=switch]')!
  vi.mocked(api.userContext.call).mockRejectedValueOnce(new Error('Older source revision'))
  await act(async () => toggle.click())
  expect(toggle.checked).toBe(false)
  expect(toggle.disabled).toBe(false)
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Older source revision')
  await dom.click('.context-source-state button')
  await dom.click('.source-policy [data-option=full]')
  expect(toggle.disabled).toBe(true)
  await click('Cancel')
  expect(toggle.disabled).toBe(false)
  expect(vi.mocked(api.userContext.call).mock.calls.map(([name]) => name)).toEqual(['context.sources', 'context.source', 'context.connectors'])
})

it('edits automatic checks on the original source without converting, granting or replacing its settings', async () => {
  const profile = { adapterId: 'feishu-cli', accountId: 'feishu:work:cli_demo:ou_person', channelId: 'oc_team' }
  const capabilities = ['history', 'on-demand', 'scheduled-history'] as const
  const original = { ...row({ source: profile, backgroundSource: { ...profile, adapterId: 'feishu' } }), capabilities }
  items = [original]
  await render()
  const client = vi.mocked(api.userContext.call)
  const connectors = [{ adapterId: profile.adapterId, identity: 'human' as const, capabilities: [...capabilities] }]
  client.mockResolvedValueOnce({ connectors })
  await dom.click('.context-source-state button')
  expect(dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('on')
  await change(dom.container.querySelector('.source-policy select')!, 'background')
  expect(client.mock.calls.map(([name]) => name)).toEqual(['context.sources', 'context.connectors'])
  const saved = { ...original, continuous: true, revision: 'scheduled' }
  client.mockResolvedValueOnce(saved)
  await click('Save changes')
  expect(client).toHaveBeenLastCalledWith('context.source', {
    source: profile, enabled: true, continuous: true, retention: 'metadata', expectedRevision: 'initial'
  })
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Automatic')
  client.mockResolvedValueOnce({ connectors })
  await click('Edit source')
  expect(dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('background')
  await change(dom.container.querySelector('.source-policy select')!, 'off')
  await click('Save changes')
  expect(client).toHaveBeenLastCalledWith('context.source', {
    source: profile, enabled: false, continuous: false, retention: 'metadata', expectedRevision: 'scheduled'
  })
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Paused')
  expect(client.mock.calls.every(([name]) => ['context.sources', 'context.connectors', 'context.source'].includes(name))).toBe(true)
})

it('keeps unconfirmed automatic checks visible for an older Host, even during selection', async () => {
  items = [row({ continuous: true, collectedAt: 900 })]
  await render()
  const status = () => dom.container.querySelector<HTMLElement>('[data-collection-status]')!
  expect(status().textContent).toContain('Automatic checks unconfirmed')
  await dom.click('[data-personal-source] input[type=checkbox]')
  expect(status().closest('[hidden]')).toBeNull()
  expect(status().textContent).toContain('Automatic checks unconfirmed')
  expect(calls).toEqual([listSources])
})

it('keeps the pending dates separate from a successful check without a scheduler projection', async () => {
  items = [row({ continuous: true, collectedAt: 900, coverage: 'partial', range, issue: 'Check account' })]
  await render()
  expect(dom.container.querySelector('[data-collection-status]')?.textContent).toContain('Last successful check')
  expect(dom.container.querySelector('[data-collection-status]')?.textContent).toContain('Date backfill pending')
  expect(dom.container.querySelector('.source-collect')?.textContent).toContain('Retry page')
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Check account')
  expect(calls).toEqual([listSources])
})

it('keeps automatic timing distinct from support, a first backfill page and a regular continuation', async () => {
  const supported = { capabilities: ['history', 'on-demand', 'scheduled-history'] as const }
  const scheduled = (channelId: string, patch: Partial<HumanSource> = {}) => ({
    ...row({ source: { ...source, channelId }, continuous: true, collectedAt: 900, ...patch }), ...supported
  })
  items = [
    scheduled('regular', { more: true, coverage: 'partial' }),
    scheduled('pending', { range, coverage: 'partial' }),
    scheduled('finished', { range }),
    scheduled('retry', { issue: 'Check the account', coverage: 'partial' }),
    row({ source: { ...source, channelId: 'unknown' }, continuous: true, collectedAt: 900 }),
    scheduled('manual', { continuous: false }),
    scheduled('off', { enabled: false, continuous: false })
  ]
  await render()
  function facts(id: string) {
    const row = dom.container.querySelector('[data-personal-source="' + id + '"]')!
    const timing = row.querySelector<HTMLElement>('.context-source-state')!
    return [timing.textContent, timing.dataset.enabled, row.textContent?.includes('Date backfill pending'),
      row.querySelector('.source-collect')?.textContent]
  }
  expect(facts('regular')).toEqual(['Automatic', 'true', false, 'Collect next page'])
  expect(facts('pending')).toEqual(['Automatic', 'false', true, 'Resume backfill'])
  expect(facts('finished')).toEqual(['Automatic', 'true', false, 'Collect now'])
  expect(facts('retry')).toEqual(['Automatic', 'false', false, 'Retry page'])
  expect(facts('unknown')).toEqual(['Automatic', 'false', false, 'Collect now'])
  expect(facts('manual')).toEqual(['On demand', 'false', false, 'Collect now'])
  expect(facts('off')).toEqual(['Paused', 'false', false, undefined])
  expect(calls).toEqual([listSources])
})

it('edits from the Host source projection if the connector catalog is unavailable', async () => {
  const original = { ...row(), capabilities: ['history', 'on-demand', 'scheduled-history'] as const }
  items = [original]
  await render()
  vi.mocked(api.userContext.call).mockRejectedValueOnce(new Error('Catalog unavailable'))
  await dom.click('.context-source-state button')
  expect(dom.container.querySelector('.source-policy [role=alert]')?.textContent).toContain('Catalog unavailable')
  await change(dom.container.querySelector('.source-policy select')!, 'background')
  await click('Save changes')
  expect(calls.at(-1)).toEqual(['context.source', { source, expectedRevision: 'initial', enabled: true, continuous: true, retention: 'metadata' }])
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
  expect(scope()).toContain('Motes can read saved history only for dates you share.')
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
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Paused')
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

const groupsAccount = { adapterId: 'feishu', accountId: 'ou_self' }
async function openGroupSearch() {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="feishu:file"]')
  await click('Check account')
  await click(directSearch ? 'Search chats' : 'Search groups')
  expect(searchBox().getAttribute('aria-label')).toBe(directSearch ? 'Search groups and direct chats' : 'Search joined groups')
  expect(dom.container.querySelector('.conversation-list')?.textContent).toContain('Lark OpenAPI')
  return vi.mocked(api.userContext.call)
}
const discoverCalls = () => vi.mocked(api.userContext.call).mock.calls.filter(([name]) => name === 'context.discover')

it('keeps confirmed chats usable and retries only the incomplete side of a search', async () => {
  directSearch = true
  const directory = await openGroupSearch()
  const group = { ...groupsAccount, conversations: [{ channelId: 'oc_team' }], next: null }
  const peer = { ...groupsAccount, conversations: [{ channelId: 'oc_peer' }], next: null }
  directory.mockResolvedValueOnce({ ...group, partial: true }).mockResolvedValueOnce({ ...peer, partial: true })
    .mockResolvedValueOnce(peer).mockResolvedValueOnce(group)
  await change(searchBox(), 'Chen')
  await key('Enter')
  expect(options()).toEqual(['Group · oc_team', 'Direct · oc_peer'])
  expect(dom.container.textContent).toContain('Some direct chats')
  await dom.click('[aria-label="Direct · oc_peer"]')
  await click('Retry direct chats')
  expect(dom.container.textContent).not.toContain('Some direct chats')
  expect(dom.container.textContent).toContain('Some group results')
  await click('Retry groups')
  expect(dom.container.textContent).not.toContain('Some group results')
  expect(dom.container.querySelector('.source-selection__items')?.textContent).toContain('oc_peer')
  expect(discoverCalls().map(([, input]) => input)).toEqual([
    { ...groupsAccount, groupQuery: 'Chen' }, { ...groupsAccount, directQuery: 'Chen' },
    { ...groupsAccount, directQuery: 'Chen' }, { ...groupsAccount, groupQuery: 'Chen' }
  ])
})

it('combines two native searches on submit, preserves both rankings and pages groups alone', async () => {
  directSearch = true
  const directory = await openGroupSearch()
  const chat = (channelId: string) => ({ name: '陈', channelId })
  directory.mockResolvedValueOnce({ ...groupsAccount, conversations: [chat('oc_g1'), chat('oc_g2')], next: 'more' })
    .mockResolvedValueOnce({ ...groupsAccount, conversations: [chat('oc_d1'), chat('oc_d2')], next: null, refine: true })
    .mockResolvedValueOnce({ ...groupsAccount, conversations: [chat('oc_g3')], next: null })
  await change(searchBox(), ' chen ')
  await key('Enter', true)
  expect(discoverCalls()).toHaveLength(0)
  await key('Enter')
  expect(options()).toEqual(['Group · 陈 · oc_g1', 'Direct · 陈 · oc_d1', 'Group · 陈 · oc_g2', 'Direct · 陈 · oc_d2'])
  expect(dom.container.textContent).toContain('more specific name')
  await click('More groups')
  expect(discoverCalls().map(([, input]) => input)).toEqual([
    { ...groupsAccount, groupQuery: 'chen' }, { ...groupsAccount, directQuery: 'chen' },
    { ...groupsAccount, groupQuery: 'chen', after: 'more' }
  ])
  expect(options().at(-1)).toBe('Group · 陈 · oc_g3')
  await dom.click('[aria-label="Direct · 陈 · oc_d2"]')
  expect(dom.container.querySelector('.source-selection__items')?.textContent).toContain('oc_d2')
  expect(directory.mock.calls.some(([method]) => ['context.source','context.collect','context.subscribe'].includes(method))).toBe(false)
  await click('Save source')
  expect(directory.mock.calls.find(([method]) => method === 'context.source')?.[1]).toMatchObject({
    source: { ...groupsAccount, channelId: 'oc_d2' }
  })
})

it('keeps and retries each search independently without blocking a healthy result', async () => {
  directSearch = true
  const directory = await openGroupSearch()
  const group = { ...groupsAccount, conversations: [{ channelId: 'oc_team' }], next: null }
  const peer = { ...groupsAccount, conversations: [{ channelId: 'oc_peer' }], next: null }
  directory.mockResolvedValueOnce(group).mockRejectedValueOnce(Error('Directory permission denied'))
    .mockResolvedValueOnce(peer).mockRejectedValueOnce(Error('Groups unavailable')).mockResolvedValueOnce(peer)
    .mockResolvedValueOnce(group).mockResolvedValueOnce(group)
  await change(searchBox(), 'x')
  await click('Search')
  expect(options()).toEqual(['Group · oc_team'])
  expect(dom.container.textContent).toContain('Directory permission denied')
  await click('Retry direct chats')
  expect(options()).toEqual(['Group · oc_team','Direct · oc_peer'])
  await change(searchBox(), 'y')
  await key('Enter')
  expect(options()).toEqual(['Direct · oc_peer'])
  await click('Retry groups')
  expect(options()).toEqual(['Group · oc_team','Direct · oc_peer'])
  await change(searchBox(), 'a'.repeat(51))
  await click('Search')
  expect(options()).toEqual(['Group · oc_team'])
  expect(dom.container.textContent).toContain('50 characters')
  expect(discoverCalls().map(([, input]) => input)).toEqual([
    { groupQuery:'x' }, { directQuery:'x' }, { directQuery:'x' }, { groupQuery:'y' }, { directQuery:'y' },
    { groupQuery:'y' }, { groupQuery: 'a'.repeat(51) }
  ].map(query => ({ ...groupsAccount, ...query })))
})

it('ignores late direct chat results across keywords, mismatched accounts and closing the picker', async () => {
  directSearch = true
  const directory = await openGroupSearch()
  const slow = pendingContext<'context.discover'>()
  const empty = { ...groupsAccount, conversations: [], next: null }
  const peer = { ...empty, conversations: [{ channelId: 'oc_unconfirmed' }] }
  directory.mockResolvedValueOnce(empty).mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce({ ...empty, conversations: [{ channelId: 'oc_new' }] })
    .mockResolvedValueOnce({ ...peer, accountId: 'another' })
  await change(searchBox(), 'early')
  await key('Enter')
  await change(searchBox(), 'new')
  await key('Enter')
  await act(async () => slow.resolve(peer))
  expect(options()).toEqual(['Group · oc_new'])
  expect(dom.container.textContent).toContain('Account changed')
  const closed = pendingContext<'context.discover'>()
  directory.mockResolvedValueOnce(empty).mockReturnValueOnce(closed.promise)
  await change(searchBox(), 'last')
  await click('Search')
  await key('Escape')
  await act(async () => closed.resolve(peer))
  await click('Search chats')
  expect(options()).toEqual([])
  expect(discoverCalls()).toHaveLength(6)
})

it('keeps Enter on the first visible chat when the second search arrives late', async () => {
  directSearch = true
  const directory = await openGroupSearch()
  const slow = pendingContext<'context.discover'>()
  directory.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({
    ...groupsAccount, conversations: [{ channelId: 'oc_peer' }], next: null
  })
  await change(searchBox(), 'lee')
  await key('Enter')
  expect(options()).toEqual(['Direct · oc_peer'])
  await act(async () => slow.resolve({ ...groupsAccount, conversations: [{ channelId: 'oc_team' }], next: null }))
  expect(options()).toEqual(['Group · oc_team','Direct · oc_peer'])
  await key('Enter')
  expect(dom.container.querySelector('.source-selection__items')?.textContent).toContain('oc_peer')
})

it('sends only an explicitly submitted group keyword, preserves native order and never auto-pages', async () => {
  const directory = await openGroupSearch()
  const first = { name: '设计', channelId: 'oc_b' }
  const second = { name: 'sheji', channelId: 'oc_a' }
  directory.mockResolvedValueOnce({ ...groupsAccount, conversations: [first, second], next: 'page-2' })
    .mockResolvedValueOnce({ ...groupsAccount, conversations: [], next: 'last' })
    .mockResolvedValueOnce({ ...groupsAccount, conversations: [first, { name: '设计', channelId: 'oc_c' }], next: null })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await change(searchBox(), 'x'.repeat(65))
    await key('Enter')
    expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('64')
    await change(searchBox(), ' sheji ')
    await key('Enter', true)
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(discoverCalls()).toEqual([])
    await key('Enter')
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(options()).toEqual(['设计 · oc_b', 'sheji · oc_a'])
    const request = { ...groupsAccount, groupQuery: 'sheji' }
    expect(discoverCalls()).toEqual([['context.discover', request]])
    await click('Load more')
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(discoverCalls()).toHaveLength(2)
    expect(options()).toEqual(['设计 · oc_b', 'sheji · oc_a'])
    await click('Load more')
    expect(discoverCalls().slice(1)).toEqual(['page-2','last'].map(after => ['context.discover', { ...request, after }]))
    expect(options()).toEqual(['设计 · oc_b', 'sheji · oc_a', '设计 · oc_c'])
    expect(document.activeElement).toBe(searchBox())
    await key('Enter')
    expect(dom.container.querySelector('.source-selection__items')?.textContent).toContain('oc_b')
    expect(document.activeElement).toBe(searchBox())
    await key('Escape')
    expect(document.activeElement?.textContent).toBe('Search groups')
    expect(calls.some(([method]) => ['context.collect','context.source','context.subscribe'].includes(method))).toBe(false)
  } finally { vi.useRealTimers() }
})

it('hides stale results while editing, retires a late page and clears without listing', async () => {
  const directory = await openGroupSearch()
  const late = pendingContext<'context.discover'>()
  const old = { ...groupsAccount, conversations: [{ name: 'Old', channelId: 'oc_old' }], next: 'old-token' }
  directory.mockResolvedValueOnce(old).mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ ...groupsAccount, conversations: [{ name: 'New', channelId: 'oc_new' }], next: null })
  await change(searchBox(), 'A')
  await click('Search')
  await change(searchBox(), 'B')
  expect(options()).toEqual([])
  await change(searchBox(), 'A')
  expect(options()).toEqual(['Old · oc_old'])
  expect(discoverCalls()).toHaveLength(1)
  await click('Load more')
  await change(searchBox(), 'B')
  await key('Enter')
  await act(async () => late.resolve(old))
  expect(options()).toEqual(['New · oc_new'])
  await dom.click('[aria-label="Clear search"]')
  expect(options()).toEqual([])
  expect(discoverCalls().map(([, input]) => input)).toEqual([
    { ...groupsAccount, groupQuery: 'A' }, { ...groupsAccount, groupQuery: 'A', after: 'old-token' },
    { ...groupsAccount, groupQuery: 'B' }
  ])
})

it('keeps native results after failure, retries the same page and stops a cursor cycle', async () => {
  const directory = await openGroupSearch()
  const row = { name: 'Project', channelId: 'oc_team' }
  directory.mockResolvedValueOnce({ ...groupsAccount, conversations: [row], next: 'first' })
    .mockRejectedValueOnce(Error('Search unavailable'))
    .mockResolvedValueOnce({ ...groupsAccount, conversations: [], next: 'second' })
    .mockResolvedValueOnce({ ...groupsAccount, conversations: [], next: 'first' })
  await change(searchBox(), 'team')
  await key('Enter')
  await click('Load more')
  expect(options()).toEqual(['Project · oc_team'])
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Search unavailable')
  await click('Retry')
  expect(discoverCalls().slice(-2)).toEqual(Array(2).fill(['context.discover', { ...groupsAccount, groupQuery: 'team', after: 'first' }]))
  await click('Load more')
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('previous page')
  expect(dom.container.textContent).not.toContain('Load more')
  expect(options()).toEqual(['Project · oc_team'])
  directory.mockResolvedValueOnce({ ...groupsAccount, conversations: [{ name: 'Peer', channelId: 'oc_peer' }], next: null })
  await click('Browse conversations')
  expect(discoverCalls().at(-1)).toEqual(['context.discover', groupsAccount])
  expect(options()).toEqual(['Peer · oc_peer'])
  await click('Enter ID')
  expect(dom.container.querySelector('[aria-label="Conversation ID"]')).not.toBeNull()
})

it('filters loaded names and IDs locally, retries the same page and preserves the exact selected conversation', async () => {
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
  expect(dom.container.textContent).not.toContain('Search groups')
  await change(searchBox(), '评审 123')
  expect(dom.container.textContent).toContain('No matches in loaded conversations')
  expect(discoverCalls()).toHaveLength(1)
  await click('Load more')
  expect(dom.container.textContent).toContain('Try later')
  await click('Retry')
  expect(discoverCalls().slice(-2)).toEqual(Array(2).fill(['context.discover', { ...directoryAccount, after: 'page-2' }]))
  expect(searchBox().value).toBe('评审 123')
  expect(options()).toEqual(['Design 评审 · CROOM123'])
  await change(searchBox(), 'DESign')
  expect(options()).toEqual(['Design 评审 · CROOM456', 'Design 评审 · CROOM123'])
  expect(dom.container.textContent).toContain('2 of 3 loaded')
  await key('Enter', true)
  expect(searchBox()).not.toBeNull()
  await key('ArrowDown')
  expect(document.getElementById(searchBox().getAttribute('aria-activedescendant')!)?.getAttribute('aria-label')).toBe('Design 评审 · CROOM123')
  await key('Enter')
  expect(document.activeElement).toBe(searchBox())
  expect(dom.container.querySelector('.source-selection__items')?.textContent).toContain('CROOM123')
  await dom.click('[data-option=full]')
  directory.mockResolvedValueOnce({ ...directoryAccount, conversations: [first, second], next: null })
  await click('Close list')
  await click('Browse conversations')
  expect(dom.container.textContent).toContain('Add sources')
  expect(dom.container.querySelector('.source-setup [role=listbox]')).not.toBeNull()
  expect(saveButton()?.disabled).toBe(false)
  expect(dom.container.querySelector('[aria-selected=true]')?.textContent).toContain('CROOM123')
  await key('ArrowUp')
  await key('Escape')
  expect(dom.container.textContent).toContain('Save source')
  expect(document.activeElement?.textContent).toBe('Browse conversations')
  expect(dom.container.querySelector('[data-option=full]')?.getAttribute('aria-checked')).toBe('true')
  await click('Save source')
  expect(calls.find(([method]) => method === 'context.source')).toEqual(['context.source',
    { source, displayName: 'Design 评审', enabled: true, continuous: true, retention: 'full', createOnly: true }])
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

  // A mismatched continuation must also retire the already loaded pages of this request.
  await click('Close list')
  vi.mocked(api.userContext.call)
    .mockResolvedValueOnce({ ...directoryAccount, conversations: [{ channelId: 'CONE' }], next: 'second' })
    .mockResolvedValueOnce({ ...directoryAccount, ...mismatch, conversations: [{ channelId: 'CTWO' }], next: null })
  await click('Browse conversations')
  expect(options()).toEqual(['CONE'])
  await click('Load more')
  expect(dom.container.textContent).toContain('Account changed')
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

it('rechecks only the pinned off-page source that changed and retires its late reply', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  await openPicker()
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
  const client = vi.mocked(api.userContext.call)
  const offPage = { sources: [], next: source }
  const read = pendingContext<'context.sources'>()
  let current = row()
  client.mockResolvedValueOnce(current).mockImplementation(async (method, input) => {
    if (method !== 'context.sources') throw new Error('Unexpected ' + method)
    if (!('source' in input)) return offPage
    return current.revision === 'pending' ? read.promise : { sources: [current], next: null }
  })
  await click('Save source')
  const lookup = () => client.mock.calls.filter(([method, input]) => method === 'context.sources' && 'source' in input)
  client.mockClear()
  const notify = watch.mock.calls[0]![0]
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(200) })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    notify({ kind: 'source', source: { ...source, accountId: 'other' } })
    await settle()
    expect(lookup()).toEqual([])
    current = row({ revision: 'pending' })
    notify({ kind: 'collection', source })
    notify({ kind: 'collection', source })
    await settle()
    expect(lookup()).toEqual([['context.sources', { ...listSources[1], source }]])
    current = row({ enabled: false, revision: 'paused', displayName: 'Design team' })
    notify({ kind: 'source', source })
    await act(async () => read.resolve({ sources: [row({ displayName: 'Old name' })], next: null }))
    expect(dom.container.textContent).not.toContain('Old name')
    await settle()
    expect(lookup()).toHaveLength(2)
    expect(dom.container.querySelector('[data-just-saved]')?.textContent).toContain('Design team')
    expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Paused')
  } finally { vi.useRealTimers() }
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
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Paused')
  await render(false)
  client.mockResolvedValueOnce(offPage)
  await render()
  expect(dom.container.querySelector('[data-personal-source]')).toBeNull()
  client.mockResolvedValueOnce({ sources: [updated], next: null })
  await click('Next page')
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Paused')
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
  expect(heading?.textContent).toBe('Add sources')
  expect(setup.textContent).toContain('for you, Motes and Hooks')
  expect(setup.querySelector('[aria-current=step]')).toBeNull()
  expect(setup.querySelector('[role=radiogroup] [data-option=full][aria-checked=true]')).not.toBeNull()
  const timing = setup.querySelector<HTMLSelectElement>('.source-policy select')!
  await change(timing, 'background')
  await dom.click('.source-policy [data-option=full]')
  expect(setup.textContent).toContain('Includes text and attachment references.')
  expect(saveButton()?.disabled).toBe(true)
  expect(calls.filter(([method]) => ['context.discover','context.collect','context.source'].includes(method))).toEqual([])
  await click('Browse conversations')
  await click('Load more')
  await dom.click('[role=listbox] [role=option]')
  expect(setup.querySelector('h3')).toBe(heading)
  expect(setup.querySelector('.source-policy [data-option=full][aria-checked=true]')).not.toBeNull()
  expect(setup.querySelector<HTMLSelectElement>('.source-policy select')?.value).toBe('background')
  expect(setup.textContent).toContain('Save source')
  await click('Close list')
  await click('Browse conversations')
  expect(saveButton()?.disabled).toBe(false)
  await change(setup.querySelector<HTMLSelectElement>('.source-policy select')!, 'on')
  await click('Close list')
  await click('Save source')
  expect(calls.filter(([method]) => method === 'context.source')).toEqual([['context.source',
    { source, displayName: 'Design review', enabled: true, continuous: false, retention: 'full', createOnly: true }]])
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
  expect(dom.container.querySelector('.source-policy [data-option=full][aria-checked=true]')).not.toBeNull()
  expect(saveButton()?.disabled).toBe(true)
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
  expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Paused')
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
  expect(dom.container.querySelector('.source-selection__items')?.textContent).toContain('CTEST199')
  expect(client.mock.calls.filter(([name]) => name === 'context.discover')).toHaveLength(4)
})

it('keeps same-name chats across pages and searches, removes only the chosen ID, saves each once and restores names on revisit', async () => {
  directSearch = true
  const client = await openGroupSearch()
  const group = { channelId: 'oc_group', name: '发布' }
  const other = { channelId: 'oc_other', name: '发布' }
  const peer = { channelId: 'oc_direct', name: '李明' }
  const answer = (conversations: typeof group[], next: string | null = null) => ({ ...groupsAccount, conversations, next })
  client.mockResolvedValueOnce(answer([group], 'second')).mockResolvedValueOnce(answer([]))
    .mockResolvedValueOnce(answer([other])).mockResolvedValueOnce(answer([group])).mockResolvedValueOnce(answer([peer]))
  await change(searchBox(), '发布')
  await key('Enter')
  await key('Enter')
  expect(document.activeElement).toBe(searchBox())
  await click('More groups')
  await dom.click('[aria-label="Group · 发布 · oc_other"]')
  await change(searchBox(), '李明')
  await key('Enter')
  expect(dom.container.querySelector('[aria-label="Group · 发布 · oc_group"]')?.getAttribute('aria-selected')).toBe('true')
  await dom.click('[aria-label="Direct · 李明 · oc_direct"]')
  expect(saveButton()?.textContent).toBe('Save 3 sources')
  await dom.click('[aria-label="Remove 发布 · oc_other"]')
  await dom.click('.source-policy [data-option=full]')
  await click('Save 2 sources')
  expect(client.mock.calls.filter(([name]) => name === 'context.source')).toEqual([group, peer].map(chat => ['context.source', {
    source: { ...groupsAccount, channelId: chat.channelId }, displayName: chat.name, createOnly: true,
    enabled: true, continuous: true, retention: 'full'
  }]))
  expect(dom.container.querySelectorAll('[data-just-saved]')).toHaveLength(2)
  await render(false)
  await render()
  const before = client.mock.calls.length
  const filter = dom.container.querySelector<HTMLInputElement>('[aria-label="Filter personal sources"]')!
  await change(filter, '发布')
  expect(dom.container.querySelectorAll('[data-personal-source]')).toHaveLength(1)
  await dom.click('[data-personal-source=oc_group] [role=checkbox]')
  await change(filter, 'oc_direct')
  await dom.click('[data-personal-source=oc_direct] [role=checkbox]')
  await click('Review access')
  expect(navigate).toHaveBeenCalledWith({ section: 'context-access', humanSources: [group, peer].map(chat => ({
    source: { ...groupsAccount, channelId: chat.channelId }, displayName: chat.name, retention: 'full'
  })) })
  expect(client.mock.calls).toHaveLength(before)
  expect(discoverCalls()).toHaveLength(5)
})

async function partiallySavePair() {
  await openPicker()
  await click('Enter ID')
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')!
  await change(input, source.channelId)
  await click('Add ID')
  await change(input, 'DSECOND')
  vi.mocked(api.userContext.call).mockResolvedValueOnce({ ...row({ displayName: 'Original' }), existing: true })
    .mockRejectedValueOnce(new Error('Host busy'))
  await click('Save 2 sources')
  expect(dom.container.textContent).toContain('Host busy')
}

it('recovers the whole saved batch after a detour and checks the off-page source without replaying its write', async () => {
  await partiallySavePair()
  await render(false)
  await render()
  const client = vi.mocked(api.userContext.call)
  const original = client.getMockImplementation()!
  client.mockImplementation(async (method, input) => {
    if (method === 'context.sources' && 'source' in input) {
      return { sources: [row({ revision: 'current', displayName: 'Renamed', retention: 'full' })], next: null }
    }
    return original(method, input)
  })
  await click('Retry failed')
  expect(client.mock.calls.filter(([name]) => name === 'context.source').map(([, input]) => 'source' in input && input.source))
    .toEqual([source, { ...source, channelId: 'DSECOND' }, { ...source, channelId: 'DSECOND' }])
  expect(client).toHaveBeenCalledWith('context.sources', { ...listSources[1], source })
  expect(dom.container.querySelectorAll('[data-just-saved]')).toHaveLength(2)
  const batch = dom.container.querySelector('[data-saved-batch]')!
  expect(batch.textContent).toContain('1 new · 1 already saved')
  expect(batch.textContent).toContain('No new access granted')
  expect(batch.querySelector('.primary-button')).toBeNull()
  await dom.click('[data-saved-batch] summary')
  expect(batch.querySelector('details')?.open).toBe(true)
  expect(batch.textContent).toContain('Renamed')
  expect(batch.textContent).toContain('DSECOND')
  await click('Review access for 2 sources')
  expect(navigate).toHaveBeenCalledWith({ section: 'context-access', humanSources: [
    { source, displayName: 'Renamed', retention: 'metadata' },
    { source: { ...source, channelId: 'DSECOND' }, retention: 'full' }
  ] })
})

it('checks the original batch only on return if a retry finished in the background', async () => {
  await partiallySavePair()
  const pending = pendingContext<'context.source'>()
  const client = vi.mocked(api.userContext.call).mockReturnValueOnce(pending.promise)
  await click('Retry failed')
  await render(false)
  const second = { ...source, channelId: 'DSECOND' }
  await act(async () => pending.resolve(row({ source: second, retention: 'full' })))
  expect(client).not.toHaveBeenCalledWith('context.sources', { ...listSources[1], source })
  items = [row({ displayName: 'Current' }), row({ source: second, retention: 'full' })]
  await render()
  expect(client).toHaveBeenCalledWith('context.sources', { ...listSources[1], source })
  expect(client).toHaveBeenCalledWith('context.sources', { ...listSources[1], source: second })
  expect(dom.container.querySelectorAll('[data-just-saved]')).toHaveLength(2)
  expect(dom.container.querySelector('[data-saved-batch]')?.textContent).toContain('Current')
})

it('never substitutes a same-channel different account when a prior confirmation cannot be reloaded', async () => {
  await partiallySavePair()
  await render(false)
  await render()
  const client = vi.mocked(api.userContext.call)
  const original = client.getMockImplementation()!
  client.mockImplementation(async (method, input) => {
    if (method === 'context.sources' && 'source' in input) return {
      sources: [row({ source: { ...source, accountId: 'other' }, displayName: 'Unrelated' })], next: null
    }
    return original(method, input)
  })
  await click('Retry failed')
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('Saved source unavailable')
  expect(dom.container.querySelector('[data-personal-source=CROOM123]')).toBeNull()
  expect(dom.container.querySelector('[data-saved-batch]')?.textContent).not.toContain('Unrelated')
  await click('Review access for 2 sources')
  expect(navigate).toHaveBeenCalledWith({ section: 'context-access', humanSources: [
    { source, displayName: 'Original', retention: 'metadata' },
    { source: { ...source, channelId: 'DSECOND' }, retention: 'full' }
  ] })
})

it('retires delayed source checks when the saved batch is dismissed', async () => {
  await partiallySavePair()
  await render(false)
  await render()
  const waiting = pendingContext<'context.sources'>()
  const client = vi.mocked(api.userContext.call)
  const original = client.getMockImplementation()!
  client.mockImplementation((method, input) => method === 'context.sources' && 'source' in input ?
    waiting.promise : original(method, input))
  await click('Retry failed')
  expect(client).toHaveBeenCalledWith('context.sources', { ...listSources[1], source })
  await click('Refresh')
  await act(async () => waiting.resolve({ sources: [row({ displayName: 'Too late' })], next: null }))
  expect(dom.container.querySelector('[data-saved-batch]')).toBeNull()
  expect(dom.container.querySelector('[data-just-saved]')).toBeNull()
  expect(dom.container.textContent).not.toContain('Too late')
})

it('shows confirmed names separately from pending sources and retires them when changing account', async () => {
  await partiallySavePair()
  const confirmed = dom.container.querySelector('.source-setup [aria-label="Confirmed sources"]')
  expect(confirmed?.textContent).toContain('Original')
  expect(confirmed?.textContent).toContain(source.channelId)
  expect(confirmed?.textContent).not.toContain('DSECOND')
  await click('Change account')
  await click('Cancel')
  expect(dom.container.querySelector('[data-just-saved]')).toBeNull()
  expect(dom.container.querySelector('[data-saved-batch]')).toBeNull()
})

it('preserves the policy and retries only the unresolved source after a partial save with a manual ID', async () => {
  await openPicker()
  await click('Browse conversations')
  await click('Load more')
  await key('Enter')
  await click('Enter ID')
  const id = dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')!
  await change(id, source.channelId)
  expect(saveButton()?.textContent).toBe('Save source')
  await change(id, 'DSECOND')
  await click('Add ID')
  await dom.click('.source-policy [data-option=full]')
  const client = vi.mocked(api.userContext.call)
  const first = pendingContext<'context.source'>()
  client.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('Host busy'))
  await click('Save 2 sources')
  expect(client.mock.calls.filter(([name]) => name === 'context.source')).toHaveLength(1)
  await act(async () => first.resolve({ ...row(), existing: true }))
  expect(dom.container.textContent).toContain('Host busy')
  expect(dom.container.querySelector('.source-selection__items')?.textContent).toBe('DSECOND')
  await checkpointSourceSetupDrafts()
  expect((await api.ui.readSourceSetupDraft())?.draft.adding?.chats).toEqual([{ channelId: 'DSECOND' }])
  await click('Retry failed')
  const writes = client.mock.calls.filter(([name]) => name === 'context.source')
  expect(writes).toHaveLength(3)
  expect(writes[2]).toEqual(writes[1])
  expect(writes[2]?.[1]).toMatchObject({ source: { ...source, channelId: 'DSECOND' }, retention: 'full', createOnly: true })
  expect(dom.container.querySelector('[data-personal-source=CROOM123]')?.textContent).toContain('Already saved')
  expect(dom.container.querySelector('[data-personal-source=DSECOND]')?.textContent).toContain('Full message')
})

it('offers only the newly saved batch for review without granting or replacing a separate selection', async () => {
  await render()
  await dom.click('[data-personal-source=CROOM123] [role=checkbox]')
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  await click('Enter ID')
  const id = dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')!
  await change(id, 'DNEWONE')
  await click('Add ID')
  await change(id, 'DNEWTWO')
  await click('Save 2 sources')
  expect(navigate).not.toHaveBeenCalled()
  await click('Review access for 2 sources')
  expect(navigate).toHaveBeenCalledWith({ section: 'context-access', humanSources: ['DNEWONE','DNEWTWO'].map(channelId =>
    ({ source: { ...source, channelId }, retention: 'full' })) })
  expect(calls.some(([method]) => method === 'context.subscribe')).toBe(false)
  await click('Review access')
  expect(navigate).toHaveBeenLastCalledWith({ section: 'context-access', humanSource: { source, retention: 'metadata' } })
  await click('Refresh')
  expect(dom.container.querySelector('[data-saved-batch]')).toBeNull()
})

it('allows a private label on an older source without changing its identity or reading the provider', async () => {
  await render()
  await click('Edit source')
  await change(dom.container.querySelector('[data-personal-source] .context-detail input')!, 'Release room')
  await click('Save changes')
  expect(calls).toContainEqual(['context.source', { source, expectedRevision: 'initial', displayName: 'Release room',
    enabled: true, continuous: false, retention: 'metadata' }])
  expect(discoverCalls()).toHaveLength(0)
  const search = dom.container.querySelector<HTMLInputElement>('[aria-label="Filter personal sources"]')!
  await change(search, 'unrelated')
  expect(dom.container.querySelector('.source-row-title')).toBeNull()
  await change(search, 'Release')
  expect(dom.container.querySelector('.source-row-title')?.textContent).toContain('Release room')
  await change(search, '')
  await click('Refresh')
  expect(dom.container.querySelector('.source-row-title')?.textContent).toContain('Release room')
  expect(dom.container.querySelector('.source-row-title')?.textContent).toContain(source.channelId)
})

it('continues adding from the same verified account on this visit without inheriting the previous metadata policy', async () => {
  await openPicker()
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
  await dom.click('.source-policy [data-option=metadata]')
  await click('Save source')
  const checks = calls.filter(([name]) => name === 'context.account').length
  await click('Add source')
  expect(dom.container.querySelector('.verified-account')?.textContent).toContain(source.accountId)
  expect(dom.container.querySelector('.source-policy [aria-checked=true]')?.textContent).toBe('Full message')
  expect(saveButton()?.disabled).toBe(true)
  expect(calls.filter(([name]) => name === 'context.account')).toHaveLength(checks)
  await click('Change account')
  expect(dom.container.querySelector('.verified-account')).toBeNull()
  expect(saveButton()).toBeNull()
})


it('reopens a mixed source draft and saved-row selection without trusting the previous account check', async () => {
  const chat = () => dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')
  await render()
  await dom.click('[data-personal-source] input[role="checkbox"]')
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  await click('Browse conversations')
  await click('Load more')
  await dom.click('[role=listbox] [role=option]')
  await click('Enter ID')
  await change(chat()!, ' DSECOND ')
  await change(dom.container.querySelector('.context-policy select')!, 'background')
  await dom.click('[data-option=full]')
  await checkpointSourceSetupDrafts()
  expect((await api.ui.readSourceSetupDraft())?.draft).toEqual({
    adding: { ...directoryAccount, fromFile: true, manual: ' DSECOND ', chats: [{ channelId: source.channelId, name: 'Design review' }],
      policy: { enabled: true, retention: 'full', continuous: true } },
    selected: [{ source, retention: 'metadata' }]
  })
  await dom.render(null)
  calls.length = 0
  await render()
  expect(dom.container.querySelector<HTMLInputElement>('[data-personal-source] input[role="checkbox"]')?.checked).toBe(true)
  await click('Resume adding sources')
  expect(chat()).toBeNull()
  expect(dom.container.textContent).not.toContain('Design review')
  expect(calls.every(([method]) => method === 'context.sources' || method === 'context.accounts')).toBe(true)
  const client = vi.mocked(api.userContext.call)
  client.mockResolvedValueOnce({ ...directoryAccount, accountId: 'another-account' })
  await click('Check account')
  expect(chat()).toBeNull()
  expect(dom.container.querySelector('.source-selection')).toBeNull()
  expect(saveButton()).toBeNull()
  await click('Check again')
  expect(chat()?.value).toBe(' DSECOND ')
  expect(dom.container.querySelector('.source-selection')?.textContent).toContain('Design review')
  expect(dom.container.querySelector<HTMLSelectElement>('.context-policy select')?.value).toBe('background')
  expect(dom.container.querySelector<HTMLElement>('.source-policy [aria-checked=true]')?.dataset.option).toBe('full')
  expect(calls.some(([method]) => ['context.source', 'context.discover', 'context.subscribe', 'context.collect'].includes(method))).toBe(false)
  await click('Save 2 sources')
  expect(calls.filter(([method]) => method === 'context.source')).toHaveLength(2)
  await checkpointSourceSetupDrafts()
  expect((await api.ui.readSourceSetupDraft())?.draft).toEqual({ adding: null, selected: [{ source, displayName: 'Design review', retention: 'metadata' }] })
  await click('Clear selection')
  await checkpointSourceSetupDrafts()
  expect(await api.ui.readSourceSetupDraft()).toBeNull()
})

it('keeps the latest input after a lost local write reply and clears only the acknowledged draft on cancel', async () => {
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  await click('Enter ID')
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')!
  const save = api.ui.writeSourceSetupDraft.bind(api.ui)
  const write = vi.spyOn(api.ui, 'writeSourceSetupDraft').mockImplementationOnce(async (expected, next) => {
    await save(expected, next)
    throw new Error('Reply lost')
  })
  await change(input, 'CFIRST')
  await act(async () => { await expect(checkpointSourceSetupDrafts()).rejects.toThrow('Reply lost') })
  expect(dom.container.textContent).toContain('Retry draft')
  expect(input.value).toBe('CFIRST')
  const original = await api.ui.readSourceSetupDraft()
  await change(input, 'CSECOND')
  await click('Retry draft')
  expect(write.mock.calls[1]?.[0]).toBe(original?.revision)
  expect((await api.ui.readSourceSetupDraft())?.draft.adding?.manual).toBe('CSECOND')
  await click('Cancel')
  await checkpointSourceSetupDrafts()
  await dom.render(null)
  await render()
  expect(dom.container.textContent).not.toContain('Resume adding sources')
  expect(await api.ui.readSourceSetupDraft()).toBeNull()
  expect(calls.some(([method]) => method === 'context.source')).toBe(false)
})

it('keeps document tokens separate from chat IDs, saves only edit details and offers no backfill', async () => {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="feishu:file"]')
  await click('Check account')
  await click('Documents')
  const token = () => dom.container.querySelector<HTMLInputElement>('[aria-label="Document token"]')!
  await change(token(),'https://invalid.example/docx/other')
  expect(saveButton()?.disabled).toBe(true)
  await change(token(),'DocFirst')
  await click('Add document')
  await change(token(),'DocSecond')
  await click('Documents')
  expect(token().value).toBe('DocSecond')
  expect(dom.container.textContent).not.toContain('Full message')
  await checkpointSourceSetupDrafts()
  await dom.render(null)
  await render()
  await click('Resume adding sources')
  expect(dom.container.textContent).not.toContain('DocFirst')
  await click('Check account')
  expect(token().value).toBe('DocSecond')
  await click('Save 2 sources')
  expect(calls.filter(([name]) => name === 'context.source')).toEqual(['DocFirst','DocSecond'].map(channelId =>
    ['context.source',{ source:{adapterId:'feishu-docx',accountId:groupsAccount.accountId,channelId},
      enabled:true,createOnly:true,continuous:true,retention:'metadata' }]))
  expect([...dom.container.querySelectorAll('button')].map(button => button.textContent)).not.toContain('Backfill dates')
  expect(dom.container.textContent).toContain('Latest edit only')
  expect(calls.some(([name])=> name === 'context.subscribe' || name === 'context.collect')).toBe(false)
})

it('reviews only the credential owner of a failed document source without replacing its identity', async () => {
  const original = { adapterId: 'feishu-docx', accountId: groupsAccount.accountId, channelId: 'DocOriginal' }
  items = [row({ source: original, issue: 'Check credentials' })]
  const configure = vi.spyOn(api.userContext, 'configureAccount').mockRejectedValue(new Error('Wrong owner'))
  await render()
  await click('Review account')
  expect(dom.container.querySelector('[data-account-editor]')?.getAttribute('data-account-editor')).toBe(groupsAccount.adapterId)
  dom.container.querySelector<HTMLInputElement>('input[type=password]')!.value = 'replacement-fixture'
  await click('Verify and connect')
  expect(configure).toHaveBeenCalledWith({ adapterId: groupsAccount.adapterId, expectedAccountId: original.accountId, token: 'replacement-fixture' })
  expect(dom.container.textContent).toContain('Wrong owner')
  await click('Check token file')
  expect(calls.filter(([method]) => method === 'context.account')).toEqual([['context.account', groupsAccount]])
  await click('Share with Mote…')
  expect(navigate).toHaveBeenCalledWith({ section: 'context-access', humanSource: { source: original, retention: 'metadata' } })
  expect(calls.some(([method]) => ['context.source', 'context.collect', 'context.subscribe'].includes(method))).toBe(false)
})

it.each(['missing connector', 'missing document capability'])('retains the exact failed document draft across a %s, then retries only the original source', async reason => {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="feishu:file"]')
  await click('Check account')
  await click('Documents')
  await change(dom.container.querySelector('[aria-label="Document token"]')!, 'oc_also_chat_shaped')
  vi.mocked(api.userContext.call).mockRejectedValueOnce(new Error('Save unavailable'))
  await click('Save source')
  await checkpointSourceSetupDrafts()
  await dom.render(null)
  await render()
  await click('Resume adding sources')
  const mock = vi.mocked(api.userContext.call)
  const original = mock.getMockImplementation()!
  mock.mockImplementation(async (method, input) => method === 'context.connectors' ? { connectors: [
    { adapterId: groupsAccount.adapterId, identity: 'human', capabilities: ['account', 'discover'] },
    { adapterId: 'unrelated-document', identity: 'human', capabilities: ['account', 'document'] },
    ...(reason === 'missing connector' ? [] : [{ adapterId: 'feishu-docx', identity: 'human' as const, capabilities: ['account' as const] }])
  ] } : original(method, input))
  await click('Check account')
  expect(dom.container.textContent).toContain('Document checks are unavailable')
  expect(dom.container.textContent).toContain('oc_also_chat_shaped')
  expect(dom.container.textContent).toContain('Latest edit only')
  expect(dom.container.textContent).not.toContain('Full message')
  expect(saveButton()?.disabled).toBe(true)
  expect((await api.ui.readSourceSetupDraft())?.draft.adding).toMatchObject({ ...groupsAccount, document: true, chats: [{ channelId: 'oc_also_chat_shaped' }] })
  mock.mockImplementation(original)
  await click('Retry connectors')
  expect(saveButton()?.disabled).toBe(false)
  await click('Save source')
  expect(calls.filter(([name]) => name === 'context.source')).toEqual([['context.source', {
    source: { adapterId: 'feishu-docx', accountId: groupsAccount.accountId, channelId: 'oc_also_chat_shaped' },
    enabled: true, continuous: true, createOnly: true, retention: 'metadata'
  }]])
})

it('creates a separate verified source only after reviewing the exact saved revision, retaining the original on failure', async () => {
  const origin = {adapterId:'feishu-cli',accountId:'feishu:work:cli_app:ou_self',channelId:'oc_team'}
  const target = {...groupsAccount,channelId:origin.channelId}
  items = [row({source:origin,backgroundSource:target,retention:'full'})]
  await render()
  await click('Create separate source…')
  expect(dom.container.textContent).toContain('Lark OpenAPI')
  expect(dom.container.textContent).toContain('Existing settings stay unchanged')
  const call = vi.mocked(api.userContext.call)
  expect(call.mock.calls.map(([method]) => method)).toEqual(['context.sources'])
  call.mockRejectedValueOnce(Error('Original account not confirmed'))
  await click('Verify and create source')
  expect(dom.container.textContent).toContain('Original account not confirmed')
  expect(dom.container.textContent).toContain(origin.accountId)
  call.mockResolvedValueOnce(row({source:target,continuous:true}))
  await click('Verify and create source')
  expect(call.mock.calls.filter(([method]) => method === 'context.background-source')).toEqual(
    Array(2).fill(['context.background-source',{source:origin,expectedRevision:'initial'}]))
  expect(dom.container.textContent).toContain('Automatic')
  expect(dom.container.querySelectorAll('[data-personal-source=oc_team]')).toHaveLength(2)
  expect(call.mock.calls.some(([method]) => method === 'context.subscribe' || method === 'context.delivery')).toBe(false)
})

it('keeps the original source draft when a fresh account editor opens before the first response', async () => {
  const original = { revision: 'held', draft: { adding: { ...groupsAccount, fromFile: true,
    chats: [{ channelId: 'oc_old', name: 'Old group' }], manual: 'oc_next',
    policy: { enabled: true, continuous: false, retention: 'metadata' as const } }, selected: [] } }
  await api.ui.writeSourceSetupDraft(null, original)
  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(api.ui, 'readSourceSetupDraft').mockImplementationOnce(async () => { await paused; return original })
  const writes = vi.spyOn(api.ui, 'writeSourceSetupDraft')
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  await act(async () => release())
  expect(dom.container.textContent).toContain('Another saved draft')
  expect(dom.container.textContent).not.toContain('Old group')
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, 'CFRESH')
  await click('Cancel')
  await checkpointSourceSetupDrafts()
  expect(writes).not.toHaveBeenCalled()
  expect(await api.ui.readSourceSetupDraft()).toEqual(original)
  await click('Resume adding sources')
  await click('Check account')
  expect(dom.container.querySelector('.source-selection')?.textContent).toContain('Old group')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')?.value).toBe('oc_next')
})

it.each([1, 50])('removes a filtered selection across pages without rereading %i unrelated sources', async count => {
  const list = vi.mocked(api.userContext.call)
  const nextSource = { ...source, channelId: 'COTHER' }
  const others = Array.from({ length: count }, (_, i) => row({ source: { ...source, channelId: 'CX' + i } }))
  list.mockResolvedValueOnce({ sources: [row({ displayName: 'Design' })], next: source })
  await render()
  await dom.click('[data-personal-source=CROOM123] [role=checkbox]')
  list.mockResolvedValueOnce({ sources: [row({ source: nextSource, displayName: 'Design' }), ...others], next: null })
  await click('Next page')
  await dom.click('[data-personal-source=COTHER] [role=checkbox]')
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Filter personal sources"]')!
  await change(input, 'none-visible')
  expect(dom.container.querySelectorAll('[data-personal-source]')).toHaveLength(0)
  await click('Selected sources (2)')
  const summary = dom.container.querySelector('[aria-label="Selected sources"]')!
  expect(summary.textContent).toContain(source.accountId)
  expect(summary.textContent).toContain('COTHER')
  await dom.click('[aria-label="Selected sources"] button')
  expect(input.value).toBe('none-visible')
  expect(dom.container.textContent).toContain('First page')
  expect(list).toHaveBeenCalledTimes(2)
  await click('Review access')
  expect(navigate).toHaveBeenCalledWith({ section: 'context-access',
    humanSource: { source: nextSource, retention: 'metadata', displayName: 'Design' } })
  await checkpointSourceSetupDrafts()
  expect((await api.ui.readSourceSetupDraft())?.draft.selected.map(item => item.source)).toEqual([nextSource])
})

it('suspends a source edit across dates, history and a successful backfill, then saves on its own revision', async () => {
  await render()
  await click('Edit source')
  const name = () => dom.container.querySelector<HTMLInputElement>('[data-personal-source] .context-detail input')!
  await change(name(), 'Blueberry')
  await dom.click('[data-option=full]')
  await click('Backfill dates')
  await dates()
  await click('Edit source')
  expect(name().value).toBe('Blueberry')
  expect(dom.container.querySelector('[data-option=full]')?.getAttribute('aria-checked')).toBe('true')
  await click('History')
  await click('Backfill dates')
  next = row({ revision: 'after-backfill', range, collectedAt: range.to })
  await click('Collect date range')
  expect(calls.filter(([method]) => method === 'context.collect')).toEqual([
    ['context.collect', { source, range, expectedRevision: 'initial' }]
  ])
  expect(calls.some(([method]) => method === 'context.source')).toBe(false)
  expect(name().value).toBe('Blueberry')
  await click('Save changes')
  expect(calls.at(-1)).toEqual(['context.source', { source, expectedRevision: 'after-backfill',
    enabled: true, continuous: false, retention: 'full', displayName: 'Blueberry' }])
})

it('reveals backfill on opening and returns keyboard focus to its trigger on cancel', async () => {
  await render()
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
  const button = (text: string) => [...dom.container.querySelectorAll('button')].find(node => node.textContent === text)!
  const trigger = button('Backfill dates')
  await act(async () => trigger.focus())
  await click('Backfill dates')
  expect(scroll.mock.instances).toContain(dom.container.querySelector('[data-personal-source] .context-detail'))
  expect(document.activeElement).toBe(trigger)
  await act(async () => button('Cancel').focus())
  await click('Cancel')
  expect(document.activeElement).toBe(trigger)
  expect(calls).toEqual([listSources])
})

it('keeps the name and policy draft while inspecting history, then discards it on explicit cancel', async () => {
  await render()
  await click('Edit source')
  const name = () => dom.container.querySelector<HTMLInputElement>('[data-personal-source] .context-detail input')!
  await change(name(), 'Still editing')
  await dom.click('[data-option=full]')
  await click('History')
  await click('Edit source')
  expect(name().value).toBe('Still editing')
  expect(dom.container.querySelector('[data-option=full]')?.getAttribute('aria-checked')).toBe('true')
  await click('Cancel')
  await click('Edit source')
  expect(name().value).not.toBe('Still editing')
  expect(calls.some(([method]) => method === 'context.source')).toBe(false)
})

it.each([
  ['feishu', 'ou_self', false], ['slack', 'T01:U02', false], ['feishu', 'ou_self', true], ['slack', 'T01:U02', true],
  ['feishu-cli', 'feishu:work:cli_demo:ou_person', false]
] as const)('opens the chosen %s identity %s without a second directory read (file %s)', async (adapterId, accountId, file) => {
  items = []
  const apiCall = vi.mocked(api.userContext.call)
  const original = apiCall.getMockImplementation()!
  const repeated = pendingContext<'context.accounts'>()
  let reads = 0
  const account = { adapterId, accountId }
  apiCall.mockImplementation(async (method, input) => {
    if (method === 'context.accounts' && 'adapterId' in input && input.adapterId === adapterId)
      return ++reads === 1 ? { adapterId, accountIds: [accountId], custom: false, hasDefault: file } : repeated.promise
    if (method === 'context.account') return account
    return original(method, input)
  })
  await dom.render(<SettingsPanel initialSection="context-sources" onClose={() => {}} />)
  await click('Add source')
  await dom.click('[data-connector-instance="' + adapterId + ':' + (file ? 'file' : accountId) + '"]')
  const pane = dom.container.querySelector('.source-setup')!
  const changeButtons = () => [...pane.querySelectorAll('button')].filter(button => button.textContent === 'Change account')
  expect(reads).toBe(1)
  expect(changeButtons()).toHaveLength(1)
  expect(pane.textContent).toContain('Check account')
  expect(apiCall.mock.calls.filter(([m]) => m === 'context.account')).toEqual([])
  await click('Check account')
  expect(pane.querySelector('.verified-account')?.textContent).toContain(accountId)
  expect(changeButtons()).toHaveLength(1)
  await click('Check again')
  expect(reads).toBe(1)
  expect(apiCall.mock.calls.filter(([m]) => m === 'context.account')).toEqual(
    Array(2).fill(['context.account', file ? { adapterId } : account]))
})

it('restores only the verified file draft while listing is stalled and ignores an abandoned identity check', async () => {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  await click('Check account')
  await click('Enter ID')
  await change(dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')!, 'CRESUME')
  await checkpointSourceSetupDrafts()
  await dom.render(null)
  const invocation = vi.mocked(api.userContext.call)
  const original = invocation.getMockImplementation()!
  const listing = pendingContext<'context.accounts'>()
  const abandoned = pendingContext<'context.account'>()
  let attempts = 0
  invocation.mockImplementation(async (method, input) => {
    if (method === 'context.accounts') return listing.promise
    if (method === 'context.account') {
      attempts++
      if (attempts === 1) return abandoned.promise
      if (attempts === 2) throw new Error('Account not confirmed')
    }
    return original(method, input)
  })
  await render()
  await click('Resume adding sources')
  expect(dom.container.textContent).toContain('Check account')
  expect(saveButton()).toBeNull()
  await click('Check account')
  await click('Stop waiting')
  await click('Check account')
  expect(dom.container.textContent).toContain('Account not confirmed')
  await act(async () => abandoned.resolve(directoryAccount))
  expect(saveButton()).toBeNull()
  expect(dom.container.textContent).toContain('Account not confirmed')
  await click('Check again')
  expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Conversation ID"]')?.value).toBe('CRESUME')
  await act(async () => listing.reject(new Error('Old directory error')))
  expect(dom.container.textContent).not.toContain('Old directory error')
  expect(saveButton()?.disabled).toBe(false)
  expect(calls.some(([name]) => ['context.collect', 'context.source', 'context.subscribe'].includes(name))).toBe(false)
})

it('explains both routes without collecting, granting or switching away from the selected source', async () => {
  await render()
  const guide = dom.container.querySelector('[aria-label="Source guide"]')!
  expect(guide.textContent).toContain('7 days')
  expect(guide.textContent).toContain('Backfill dates')
  expect(dom.container.querySelector('details.context-home')?.textContent).toContain('7 days')
  const selection = dom.container.querySelector<HTMLInputElement>('[data-personal-source] input[type=checkbox]')!
  await act(async () => selection.click())
  for (const [label, detail] of [
    ['Save', 'Full message'], ['Collect', 'Backfill dates'], ['Read history', 'saved'],
    ['Grant access', 'on-demand'], ['Receive', 'Access & Permissions'], ['Create Hook', 'Automation']
  ] as const) {
    const step = guide.querySelector<HTMLButtonElement>('[aria-label="About ' + label + '"]')!
    await act(async () => step.click())
    expect(step.getAttribute('aria-pressed')).toBe('true')
    expect(guide.querySelector('[role=status]')?.textContent).toContain(detail)
    if (label === 'Collect') expect(guide.querySelector('[role=status]')?.textContent).toContain('7 days')
  }
  expect(selection.checked).toBe(true)
  expect(calls).toEqual([listSources])
  expect(navigate).not.toHaveBeenCalled()
})

it('leads with the saved name and exposes exact coordinates in place without fetching a preview', async () => {
  const chat = { ...source, channelId: 'design-room-a-long-identifier', accountId: 'private-account-1234' }
  items = [row({ source: chat, displayName: 'Design review' })]
  await render()
  const title = dom.container.querySelector('.source-row-title')!
  expect(title.querySelector('h3')?.textContent).toBe('Design review')
  expect(title.querySelector('.hi-avatar')?.textContent).toBe('DR')
  const identity = title.querySelector('details')!
  expect(identity.open).toBe(false)
  const summary = identity.querySelector('summary')!
  expect(summary.textContent).toContain('Slack OpenAPI')
  expect(summary.textContent).not.toContain(chat.accountId)
  expect(summary.textContent).not.toContain(chat.channelId)
  await act(async () => summary.click())
  expect(identity.open).toBe(true)
  expect([...identity.querySelectorAll('code')].map(code => code.textContent)).toEqual([chat.channelId, chat.accountId])
  expect(calls).toEqual([listSources])
})

it('identifies unnamed sources by type and both ends of the ID, expanding ambiguous labels before selection', async () => {
  const document = { ...source, adapterId: 'files', channelId: 'project-notes-1234567' }
  const files = { ...row({ source: document }), capabilities: ['document'] as const }
  const ids = ['room-sprint-a-1111111', 'room-sprint-b-1111111']
  items = [files, row(), ...ids.map((channelId, i) => row({ source: { ...source, accountId: 'owner-' + i, channelId } }))]
  await render()
  const titles = dom.container.querySelectorAll('.source-row-title')
  expect(titles[0]?.querySelector('h3')?.textContent).toBe('Document proje…1234567')
  expect(titles[0]?.querySelector('code')?.textContent).toBe(document.channelId)
  expect(titles[1]?.querySelector('h3')?.textContent).toBe('Conversation ' + source.channelId)
  ids.forEach((id, i) => {
    const identity = titles[i + 2]?.closest('[data-personal-source]')?.querySelector('.source-coordinates')!
    expect(identity.closest('details, [hidden]')).toBeNull()
    expect(identity.textContent).toContain(id)
    expect(identity.textContent).toContain('owner-' + i)
  })
  expect(calls).toEqual([listSources])
})

it('disambiguates duplicate names before selection and gives the selected set a single primary action', async () => {
  const ids = ['CA0123456789012345', 'CB0123456789012345']
  items = ids.map(channelId => row({ source: { ...source, channelId }, displayName: 'Ops' }))
  await render()
  const list = dom.container.querySelector('.personal-sources')!
  const titles = list.querySelectorAll('.source-coordinates')
  ids.forEach((id, index) => {
    expect(titles[index]!.closest('details, [hidden]')).toBeNull()
    expect(titles[index]!.textContent).toContain(id)
    expect(titles[index]!.textContent).toContain(source.accountId)
  })
  const primary = () => [...list.querySelectorAll('button.primary-button')].map(node => node.textContent)
  expect(primary()).toEqual(['Add source'])
  await act(async () => list.querySelector<HTMLInputElement>('[role=checkbox]')!.click())
  expect(primary()).toEqual(['Review access'])
  await click('Manage')
  expect(list.querySelector('.source-extra')!.hasAttribute('hidden')).toBe(false)
  await click('Clear selection')
  expect(primary()).toEqual(['Add source'])
  expect(calls).toEqual([listSources])
})

async function hoverHint(trigger: HTMLElement) {
  vi.useFakeTimers()
  try {
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(350)
    })
  } finally { vi.useRealTimers() }
  const tooltip = document.querySelector('[role=tooltip]')!
  expect(trigger.getAttribute('aria-describedby')).toBe(tooltip.id)
  const actions = trigger.closest('[data-personal-source]')!.querySelector('.source-help')!
  expect(tooltip.parentElement).toBe(actions)
  expect(actions.lastElementChild).toBe(tooltip)
  const message = tooltip.textContent!
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(document.querySelector('[role=tooltip]')).toBeNull()
  return message
}

it('keeps mouse and keyboard help after the same row’s actions without opening a floating layer', async () => {
  items = [row(), row({ source: { ...source, channelId: 'DSECOND' }, displayName: 'Second' })]
  await render()
  const [first, second] = dom.container.querySelectorAll<HTMLElement>('[data-personal-source]')
  const trigger = second!.querySelector<HTMLButtonElement>('.source-collect')!
  const actions = second!.querySelector('.source-help')!
  const buttons = [...second!.querySelectorAll('button')]
  expect(buttons).toContain(trigger)
  const retention = second!.querySelector<HTMLElement>('p .source-hint')!
  expect(await hoverHint(retention)).toContain('Second')
  const matches = trigger.matches.bind(trigger)
  vi.spyOn(trigger, 'matches').mockImplementation(selector => selector === ':focus-visible' || matches(selector))
  await act(async () => trigger.focus())
  const help = actions.querySelector('[role=tooltip]')!
  expect(help?.textContent).toContain('Collect now · Second')
  expect(actions.lastElementChild).toBe(help)
  expect(first!.querySelector('[role=tooltip]')).toBeNull()
  expect([...second!.querySelectorAll('button')]).toEqual(buttons)
  expect(document.querySelectorAll('[role=tooltip]')).toHaveLength(1)
  expect(trigger.getAttribute('aria-describedby')).toBe(help.id)
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(document.querySelector('[role=tooltip]')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(trigger.hasAttribute('aria-describedby')).toBe(false)
  expect(calls).toEqual([listSources])
})

it('explains the regular chat window, retention and date backfill without fetching any messages', async () => {
  await render()
  const button = dom.container.querySelector<HTMLButtonElement>('[data-personal-source] .source-collect')!
  const check = await hoverHint(button)
  expect(check).toContain('Collect now · ' + source.channelId)
  expect(check).toContain('selected starting point')
  expect(check).toContain('resume')
  expect(await hoverHint(dom.container.querySelector('[data-personal-source] p .source-hint')!)).toContain('Full message')
  await click('More')
  const backfill = [...dom.container.querySelectorAll('button')].find(item => item.textContent === 'Backfill dates')!
  expect(await hoverHint(backfill)).toContain('Regular progress is unchanged')
  expect(calls).toEqual([listSources])
})

it('keeps document and dated checks distinct from the initial chat window', async () => {
  items = [row({ source: { ...source, adapterId: 'feishu-docx' } }), row({ range, coverage: 'partial' })]
  await render()
  const [doc, dated] = dom.container.querySelectorAll<HTMLButtonElement>('[data-personal-source] .source-collect')
  expect(await hoverHint(doc!)).toContain('most recent edit')
  expect(await hoverHint(dated!)).toContain('pending date range')
  expect(calls).toEqual([listSources])
})

it('keeps the seven-day start specific to live chat grants', async () => {
  const limits = (history: boolean, documents: boolean) => dom.render(
    <GrantLimits available read="full" history={history} documents={documents} />)
  await limits(false, false)
  expect(dom.container.textContent).toContain('7 days')
  expect(dom.container.textContent).toContain('resume')
  await limits(true, false)
  expect(dom.container.textContent).not.toContain('7 days')
  await limits(false, true)
  expect(dom.container.textContent).not.toContain('7 days')
  expect(calls).toEqual([])
})

it('distinguishes an unknown span, an empty archive and a single saved timestamp', async () => {
  const point = { earliestAt: range.from, latestAt: range.from }
  items = [row(), row({ source: { ...source, channelId: 'CEMPTY' }, savedSpan: null, collectedAt: range.to }),
    row({ source: { ...source, channelId: 'CONE' }, savedSpan: point })]
  await render()
  const [unknown, empty, one] = dom.container.querySelectorAll('[data-personal-source]')
  for (const entry of [unknown!, empty!, one!]) {
    expect(entry.querySelector('.source-facts')?.hasAttribute('hidden')).toBe(true)
    await act(async () => entry.querySelector<HTMLButtonElement>('.source-more')!.click())
    expect(entry.querySelector('.source-facts')?.closest('[hidden]')).toBeNull()
  }
  expect(unknown?.textContent).toContain('Saved span unavailable')
  expect(unknown?.textContent).not.toContain('No saved records')
  expect(empty?.textContent).toContain('No saved records')
  expect(empty?.textContent).toContain('Last successful check')
  expect(one?.textContent).toContain('Earliest and latest')
  expect(one?.querySelectorAll('time')).toHaveLength(1)
  expect(one?.querySelector('time')?.textContent).toBe(formatEndpoint(range.from))
  expect(savedSpanLabel(undefined)).toBe('Saved span unavailable')
  expect(savedSpanLabel(null)).toBe('No saved records')
  expect(savedSpanLabel(point)).toBe('One timestamp · ' + formatEndpoint(range.from))
  expect(calls).toEqual([listSources])
})

it('keeps source details and other rows usable when a saved endpoint is outside the calendar range', async () => {
  items = [
    row({ savedSpan: { earliestAt: range.from, latestAt: Number.MAX_SAFE_INTEGER } }),
    row({ source: { ...source, channelId: 'COTHER' }, displayName: 'Other room', savedSpan: null })
  ]
  await render()
  const [affected, other] = dom.container.querySelectorAll('[data-personal-source]')
  await click('More')
  const summary = affected!.querySelector('summary')!
  const coverage = affected!.querySelector<HTMLElement>('.saved-coverage summary')!
  expect(coverage.closest('[hidden]')).toBeNull()
  expect(coverage.textContent).toBe('Saved span unavailable')
  await act(async () => coverage.click())
  expect(affected!.querySelector('.source-saved-span time')?.textContent).toBe(formatEndpoint(range.from))
  await act(async () => summary.click())
  expect(affected!.querySelector('.source-coordinates')?.textContent).toContain(source.channelId)
  expect(other!.querySelector('h3')?.textContent).toBe('Other room')
  await act(async () => other!.querySelector<HTMLInputElement>('[role=checkbox]')!.click())
  expect(other!.querySelector<HTMLInputElement>('[role=checkbox]')?.checked).toBe(true)
  expect(calls).toEqual([listSources])
})

it('shows the observed saved endpoints independently of the backfill window and last check', async () => {
  const span = { earliestAt: range.from - 2 * 86400000, latestAt: range.to }
  items = [row({ range, collectedAt: range.to + 90000, savedSpan: span })]
  await render()
  const dates = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
  await click('More')
  await dom.click('.saved-coverage summary')
  expect(dom.container.querySelector('.saved-coverage[open]')?.closest('[hidden]')).toBeNull()
  const summary = () => dom.container.querySelector('.saved-coverage summary')?.textContent
  expect(summary()).toBe('Saved ' + dates.formatRange(span.earliestAt, span.latestAt))
  const saved = () => dom.container.querySelector('[aria-label="Saved records"]')!
  expect(saved().textContent).toContain('Saved span · 2d 1h')
  expect(saved().textContent).toContain('Gaps possible')
  expect([...saved().querySelectorAll('time')].map(t => t.textContent)).toEqual([
    formatEndpoint(span.earliestAt), formatEndpoint(span.latestAt)
  ])
  expect(savedSpanLabel(span)).toBe('2d 1h · Earliest ' + formatEndpoint(span.earliestAt))
  expect(dom.container.textContent).toContain('Last backfill')
  expect(dom.container.textContent).toContain('(exclusive)')
  expect(saved().textContent).not.toContain('exclusive')
  const updated = { earliestAt: range.from, latestAt: range.from + 250 }
  next = row({ savedSpan: updated, revision: 'new', collectedAt: range.to })
  await click('Collect now')
  expect(summary()).toBe('Saved ' + dates.format(updated.earliestAt))
  expect(saved().textContent).toContain('250ms')
  expect(saved().textContent).toContain(formatEndpoint(updated.latestAt))
  expect(calls).toEqual([listSources, ['context.collect', { source, expectedRevision: 'initial' }]])
})

it.each([7, 30])('prefills exactly the last %i days on demand, then continues without resending the dates', async days => {
  await render()
  await click('Backfill dates')
  const end = Date.UTC(new Date().getUTCFullYear(), 0, 31, 12, 34, 56, 789)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(end)
  try { await click('Last ' + days + ' days') } finally { clock.mockRestore() }
  const expected = { from: end - days * 86400000, to: end }
  const inputs = dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  expect([...inputs].map(input => Date.parse(input.value))).toEqual([expected.from, expected.to])
  expect(calls).toEqual([listSources])
  next = row({ range: expected, revision: 'pending', more: true, coverage: 'partial' })
  await click('Collect date range')
  expect(calls.at(-1)).toEqual(['context.collect', { source, range: expected, expectedRevision: 'initial' }])
  expect(dom.container.textContent).not.toContain('Last 30 days')
  await click('Collect next page')
  expect(calls.at(-1)).toEqual(['context.collect', { source, expectedRevision: 'pending' }])
})

it('uses both edited local endpoints down to the second instead of a previous preset', async () => {
  await render()
  await click('Backfill dates')
  await click('Last 30 days')
  const [from, to] = dom.container.querySelectorAll<HTMLInputElement>('input[type=datetime-local]')
  await change(from!, draft.from + ':17')
  await change(to!, draft.from + ':16')
  await click('Collect date range')
  expect(calls).toHaveLength(1)
  await change(to!, draft.to + ':43')
  await click('Collect date range')
  expect(calls.at(-1)).toEqual(['context.collect', { source, expectedRevision: 'initial',
    range: { from: range.from + 17000, to: range.to + 43000 } }])
})

it.each(['failed', 'late'])('keeps a remote pause when an older personal collection finishes %s', async outcome => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  await render()
  const read = Promise.withResolvers<UserContextResultMap['context.collect']>()
  vi.mocked(api.userContext.call).mockReturnValueOnce(read.promise)
  await click('Collect now')
  items = [row({ enabled: false, revision: 'paused' })]
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    watch.mock.calls[0]![0]({ kind: 'source', source })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    await act(async () => {
      if (outcome === 'failed') read.reject(new Error('Collector unavailable'))
      else read.resolve(row({ revision: 'prior' }))
    })
    expect(dom.container.querySelector('.context-source-state')?.textContent).toBe('Paused')
    expect(dom.container.textContent).not.toContain('Collect now')
  } finally { vi.useRealTimers() }
})

it('shows the source page despite off-page collection during the read', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const pending = pendingContext<'context.sources'>()
  const client = vi.mocked(api.userContext.call).mockReturnValueOnce(pending.promise)
  const other = { ...source, accountId: 'another' }
  await render()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const notify = watch.mock.calls[0]![0]
    notify({ kind: 'collection', source: other })
    await act(async () => pending.resolve({ sources: [row()], next: source }))
    expect(dom.container.textContent).toContain('Collect now')
    notify({ kind: 'collection', source: other })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(client).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it('keeps readable history on a transient refresh failure but retires it on an explicit refusal', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  const client = vi.mocked(api.userContext.call)
  const prior = client.getMockImplementation()!
  let code = ''
  client.mockImplementation((method, input) => method === 'context.history' && code
    ? Promise.reject(Object.assign(new Error('History unavailable'), { code })) : prior(method, input))
  await render()
  await click('History')
  expect(dom.container.textContent).toContain('Design notes')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const change = async (failure: string) => {
      code = failure
      watch.mock.calls[0]![0]({ kind: 'collection', source })
      await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    }
    await change('CONTROL_UNAVAILABLE')
    expect(dom.container.textContent).toContain('History unavailable')
    expect(dom.container.textContent).toContain('Design notes')
    code = 'CONTROL_TIMEOUT'
    await click('Refresh history')
    expect(dom.container.textContent).toContain('Design notes')
    code = ''
    await click('Refresh history')
    expect(dom.container.textContent).not.toContain('History unavailable')
    await change('CONTROL_PERMISSION_DENIED')
    expect(dom.container.textContent).toContain('History unavailable')
    expect(dom.container.textContent).not.toContain('Design notes')
  } finally { vi.useRealTimers() }
})

async function editBeforeCapabilities() {
  items = []
  await render()
  await click('Add source')
  await dom.click('[data-connector-instance="slack:file"]')
  const pending = pendingContext<'context.connectors'>()
  vi.mocked(api.userContext.call).mockResolvedValueOnce(directoryAccount).mockReturnValueOnce(pending.promise)
  await click('Check account')
  await click('Enter ID')
  await change(dom.container.querySelector('[aria-label="Conversation ID"]')!, source.channelId)
  return pending
}

it('resumes the defaults shown after a slow capability read without overwriting explicit choices', async () => {
  const pending = await editBeforeCapabilities()
  await dom.click('[data-option=metadata]')
  await checkpointSourceSetupDrafts()
  expect((await api.ui.readSourceSetupDraft())?.draft.adding?.policy).toEqual({ enabled: true, retention: 'metadata', continuous: false })
  await act(async () => pending.resolve(availableHistory))
  const timing = () => dom.container.querySelector<HTMLSelectElement>('.source-policy select')?.value
  expect(timing()).toBe('background')
  expect(dom.container.querySelector('[data-option=all]')?.getAttribute('aria-checked')).toBe('true')
  await checkpointSourceSetupDrafts()
  await dom.render(null)
  await render()
  await click('Resume adding sources')
  vi.mocked(api.userContext.call).mockResolvedValueOnce(directoryAccount).mockResolvedValueOnce(availableHistory)
  await click('Check account')
  expect(timing()).toBe('background')
  expect(dom.container.querySelector('[data-option=all]')?.getAttribute('aria-checked')).toBe('true')
  expect(calls.some(([name]) => name === 'context.source')).toBe(false)
  await click('Save source')
  expect(calls.filter(([name]) => name === 'context.source')).toEqual([['context.source', {
    source, enabled: true, continuous: true, initialHistory: 'all', retention: 'metadata', createOnly: true
  }]])
})

it('keeps manual creation explicit and usable while automatic checks are unconfirmed', async () => {
  const pending = await editBeforeCapabilities()
  expect(dom.container.querySelector('.source-policy__timing')?.textContent).toContain('Saving now uses On demand')
  expect(saveButton()?.disabled).toBe(false)
  await click('Save source')
  await act(async () => pending.resolve(availableHistory))
  await checkpointSourceSetupDrafts()
  expect((await api.ui.readSourceSetupDraft())?.draft.adding).toBeFalsy()
  expect(calls.filter(([name]) => name === 'context.source')).toEqual([['context.source', {
    source, enabled: true, continuous: false, retention: 'full', createOnly: true
  }]])
})

it('keeps an off-page timing switch through edits and rechecks it on a targeted refresh', async () => {
  const watch = vi.spyOn(api.userContext, 'onChange')
  await startSourceDraft()
  const client = vi.mocked(api.userContext.call)
  const saved = row({ continuous: true, retention: 'full' })
  client.mockClear()
  client.mockResolvedValueOnce(saved).mockResolvedValueOnce({ sources: [], next: source })
    .mockResolvedValueOnce({ sources: [{ ...saved, capabilities: ['history', 'on-demand', 'scheduled-history'] }], next: null })
  await click('Save source')
  const timing = () => dom.container.querySelector('[data-just-saved] .context-source-state')?.textContent
  const toggle = () => dom.container.querySelector<HTMLInputElement>('[data-just-saved] [role=switch]')!
  const lookup = ['context.sources', { ...listSources[1], source }]
  expect(timing()).toBe('Automatic')
  expect(toggle().checked).toBe(true)
  expect(client.mock.calls.slice(1)).toEqual([listSources, lookup])
  const manual = { ...saved, continuous: false, revision: 'manual' }
  client.mockResolvedValueOnce(manual)
  await act(async () => toggle().click())
  expect(client.mock.calls.slice(3)).toEqual([['context.source', {
    source, enabled: true, retention: 'full', continuous: false, expectedRevision: 'initial'
  }]])
  expect(timing()).toBe('On demand')
  expect(toggle().checked).toBe(false)
  client.mockResolvedValueOnce({ sources: [{ ...manual, capabilities: ['history', 'on-demand'] }], next: null })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    watch.mock.calls[0]![0]({ kind: 'collection', source })
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(client.mock.calls.slice(4)).toEqual([lookup])
    expect(timing()).toBe('On demand')
    expect(toggle()).toBeNull()
  } finally { vi.useRealTimers() }
})

it('retries an unsupported off-page projection with only the same source identity', async () => {
  await startSourceDraft()
  const client = vi.mocked(api.userContext.call)
  const saved = row({ continuous: true, retention: 'full' })
  client.mockClear()
  client.mockResolvedValueOnce(saved).mockResolvedValueOnce({ sources: [], next: source })
    .mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' })
    .mockRejectedValueOnce({ code: 'INVALID_CONTROL_REQUEST' }).mockResolvedValueOnce({ sources: [saved], next: null })
  await click('Save source')
  expect(client.mock.calls.slice(1)).toEqual([listSources, ['context.sources', { ...listSources[1], source }],
    ['context.sources', { source, includeCapabilities: true, acceptCapabilities: ['scheduled-history', 'media-archive'] }], ['context.sources', { source }]])
  expect(dom.container.querySelector('[data-just-saved]')?.textContent).toContain('Automatic checks unconfirmed')
})

it('skips an off-page fallback if the receipt was dismissed before the rejection', async () => {
  await startSourceDraft()
  const client = vi.mocked(api.userContext.call)
  const pending = pendingContext<'context.sources'>()
  client.mockResolvedValueOnce(row({ continuous: true, retention: 'full' }))
    .mockResolvedValueOnce({ sources: [], next: source }).mockReturnValueOnce(pending.promise)
  await click('Save source')
  expect(client).toHaveBeenLastCalledWith('context.sources', { ...listSources[1], source })
  await render(false)
  client.mockClear()
  await act(async () => pending.reject(Object.assign(new Error('Unsupported projection'), { code: 'INVALID_CONTROL_REQUEST' })))
  expect(client).not.toHaveBeenCalled()
})

const MiB = 1024 * 1024
type ArchiveStatus = UserContextResultMap['context.media-archive']
const archiveOff: ArchiveStatus = {
  source, enabled: false, state: 'off', usedBytes: 0, quotaBytes: 512 * MiB, count: 0, revision: 0
}
const archiveRunning: ArchiveStatus = {
  ...archiveOff, enabled: true, revision: 1, quotaBytes: 24 * MiB, count: 2, usedBytes: 6 * MiB, state: 'running'
}
const archivePanel = () => dom.container.querySelector<HTMLElement>('[data-media-archive]')!
const archiveInput = () => archivePanel().querySelector<HTMLInputElement>('[aria-label="Space limit (MiB)"]')!
const archiveSwitch = () => archivePanel().querySelector<HTMLInputElement>('[role=switch]')!
const archiveButton = (text: string) => [...archivePanel().querySelectorAll('button')].find(button => button.textContent === text)
async function openArchive(status: ArchiveStatus, patch: Partial<ListedSource> = {}) {
  const item: ListedSource = { ...row({ retention: 'full' }), capabilities: ['history', 'media-archive'], ...patch }
  items = [item]
  await render()
  const client = vi.mocked(api.userContext.call)
  expect(client.mock.calls).toEqual([listSources])
  client.mockClear().mockResolvedValueOnce(status)
  await click('Media archive')
  expect(client.mock.calls).toEqual([['context.media-archive', { source }]])
  return client
}

it('opts into original image and video archiving for an on-demand source, rescans, and stops without deleting files', async () => {
  const client = await openArchive(archiveOff, { continuous: false, savedSpan: null })
  expect(archiveSwitch().checked).toBe(false)
  expect(archiveInput().value).toBe('512')
  expect(archiveButton('Rescan history')).toBeUndefined()
  expect(archiveButton('Save archive settings')?.disabled).toBe(true)
  await act(async () => archiveSwitch().click())
  for (const value of ['', '0.5', '999999999999999']) {
    await change(archiveInput(), value)
    expect(archiveButton('Save archive settings')?.disabled).toBe(true)
    expect(archiveInput().getAttribute('aria-invalid')).toBe('true')
  }
  await change(archiveInput(), '24')
  expect(client).toHaveBeenCalledOnce()
  client.mockResolvedValueOnce(archiveRunning)
  await click('Save archive settings')
  expect(client).toHaveBeenLastCalledWith('context.media-archive', { source,
    update: { enabled: true, expectedRevision: 0, quotaBytes: 24 * MiB } })
  expect(archivePanel().textContent).toContain('Archiving…')
  expect(archivePanel().textContent).toContain('2 files · 6 MiB of 24 MiB used')
  expect(archiveButton('Rescan history')?.disabled).toBe(true)
  client.mockResolvedValueOnce({ ...archiveRunning, state: 'error', issue: 'Unreadable image' })
  await click('Refresh status')
  expect(archivePanel().querySelector('[role=alert]')?.textContent).toBe('Unreadable image')
  client.mockResolvedValueOnce({ ...archiveRunning, state: 'full' })
  await click('Rescan history')
  expect(client).toHaveBeenLastCalledWith('context.media-archive', { source, rescan: true })
  expect(archivePanel().textContent).toContain('Space limit reached')
  expect(archivePanel().textContent).not.toContain('Unreadable image')
  await change(archiveInput(), '1')
  expect(archivePanel().textContent).toContain('Existing files stay')
  await act(async () => archiveSwitch().click())
  client.mockResolvedValueOnce({ ...archiveRunning, revision: 2, quotaBytes: MiB, enabled: false, state: 'off' })
  await click('Save archive settings')
  expect(client).toHaveBeenLastCalledWith('context.media-archive', { source,
    update: { enabled: false, expectedRevision: 1, quotaBytes: MiB } })
  expect(archiveSwitch().checked).toBe(false)
  expect(archivePanel().textContent).toContain('2 files · 6 MiB')
  expect(client.mock.calls.map(([method]) => method)).toEqual(Array(5).fill('context.media-archive'))
})

it('refreshes visible archive usage without overwriting quota drafts or racing an accepted update', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const client = await openArchive(archiveRunning)
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    await change(archiveInput(), '32')
    client.mockResolvedValueOnce({ ...archiveRunning, count: 5, usedBytes: 23 * MiB })
    await tick()
    expect(archiveInput().value).toBe('32')
    expect(archivePanel().textContent).toContain('5 files · 23 MiB')
    const pending = pendingContext<'context.media-archive'>()
    client.mockReturnValueOnce(pending.promise)
    await tick()
    await tick()
    expect(client).toHaveBeenCalledTimes(3)
    const current = { ...archiveRunning, revision: 2, quotaBytes: 32 * MiB, state: 'idle' as const }
    client.mockResolvedValueOnce(current)
    await click('Save archive settings')
    await act(async () => pending.resolve(archiveRunning))
    expect(archiveInput().value).toBe('32')
    expect(archivePanel().textContent).toContain('Idle')
    await change(archiveInput(), '64')
    client.mockResolvedValueOnce({ ...current, revision: 3, quotaBytes: 128 * MiB })
    await tick()
    expect(archiveInput().value).toBe('64')
    expect(archiveButton('Save archive settings')?.disabled).toBe(true)
    await click('Use saved settings')
    expect(archiveInput().value).toBe('128')
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await tick()
    expect(client).toHaveBeenCalledTimes(5)
    client.mockResolvedValueOnce({ ...current, revision: 4, quotaBytes: 256 * MiB })
    visibility.mockReturnValue('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(archiveInput().value).toBe('256')
    await click('Close')
    await tick()
    expect(client).toHaveBeenCalledTimes(6)
  } finally { vi.useRealTimers() }
})

it.each([{ enabled: false }, { retention: 'metadata' as const }])('allows reading archived usage without enabling a restricted source %o', async patch => {
  const client = await openArchive(archiveOff, patch)
  expect(archiveSwitch().disabled).toBe(true)
  expect(archiveInput().disabled).toBe(true)
  expect(archiveButton('Save archive settings')).toBeUndefined()
  expect(archivePanel().textContent).toContain('keep full messages')
  expect(client).toHaveBeenCalledOnce()
})

it('withholds the archive editor and its reads until the Host confirms support', async () => {
  items = [timingRow('UNAVAILABLE', { retention: 'full', capabilities: ['history'] })]
  await render()
  await click('More')
  expect(dom.container.textContent).not.toContain('Media archive')
  expect(vi.mocked(api.userContext.call).mock.calls).toEqual([listSources])
})

it('warns before a source policy change affects archived originals and leaves the decision to Save', async () => {
  const item: ListedSource = { ...row({ retention: 'full' }), capabilities: ['history', 'media-archive'] }
  items = [item]
  await render()
  await click('Edit source')
  await change(dom.container.querySelector<HTMLSelectElement>('.context-policy select')!, 'off')
  expect(dom.container.textContent).toContain('Pausing also turns off media archiving')
  await dom.click('[data-option=metadata]')
  expect(dom.container.querySelector('[role=alert]')?.textContent).toContain('removes archived images and videos')
  await click('Cancel')
  expect(calls.map(([method]) => method)).toEqual(['context.sources', 'context.connectors'])
})

it('keeps the last confirmed usage on read failure and restores the status without mutating the archive', async () => {
  const client = await openArchive(archiveRunning)
  client.mockRejectedValueOnce(Error('Offline'))
  await click('Refresh status')
  expect(archivePanel().querySelector('[role=alert]')?.textContent).toContain('Offline')
  expect(archivePanel().textContent).toContain('Last known usage · 2 files')
  expect(archivePanel().textContent).not.toContain('Archiving…')
  client.mockResolvedValueOnce({ ...archiveRunning, state: 'idle' })
  await click('Refresh status')
  expect(archivePanel().textContent).toContain('Idle')
  expect(archivePanel().querySelector('[role=alert]')).toBeNull()
  expect(client.mock.calls).toEqual(Array(3).fill(['context.media-archive', { source }]))
})

it('uses the Host’s precise full-archive remedy without repeating the generic limit message', async () => {
  const issue = 'Not enough remaining space to archive the next video.'
  await openArchive({ ...archiveRunning, state: 'full', issue })
  expect(archivePanel().querySelector('[role=alert]')?.textContent).toBe(issue)
  expect(archivePanel().textContent).not.toContain('Raise the limit')
})

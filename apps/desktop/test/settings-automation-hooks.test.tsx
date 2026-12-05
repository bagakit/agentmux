// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { composerDOM } from './helpers/composer-dom-fixture'
import { moteConfig, moteTopics, scratchWorkspace } from './fixtures/mote-workface'

const dom = composerDOM()
const rule = { subscriptionId: 'first', source: { adapterId: 'fixture', accountId: 'user-a', channelId: 'room-a' }, enabled: false }
const page = { hooks: [rule], next: null }
async function open(count = 1) {
  useAppStore.setState({ config: moteConfig, refreshScratchTopics: vi.fn(), scratchTopicSnapshots: {
    [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), topics: moteTopics.slice(0, count),
      revision: 1, error: null, reading: false }
  } })
  await dom.render(<SettingsPanel visible initialSection="automation-hooks" onClose={() => {}} />)
}
const pane = () => dom.container.querySelector('[data-settings-pane="automation-hooks"]')!
async function select(index: number) {
  const el = pane().querySelector('select')!
  await act(async () => { el.selectedIndex = index; el.dispatchEvent(new Event('change', { bubbles: true })) })
}
async function click(text: string) {
  const button = [...pane().querySelectorAll('button')].find(node => node.textContent === text)!
  await act(async () => button.click())
}
const toggle = () => pane().querySelector<HTMLInputElement>('[role=switch]')!

it('changes the exact original rule, refreshes its receipt and never grants or collects on behalf of the user', async () => {
  const grants = vi.spyOn(api.userContext, 'call')
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...rule, enabled: true }).mockResolvedValueOnce({ hooks: [{ ...rule, enabled: true }], next: null })
  await open()
  expect(call).toHaveBeenCalledOnce()
  const { target } = call.mock.calls[0]![1]
  expect(target.expectedResource.hostId).toBe('local')
  expect(pane().textContent).toContain(rule.source.accountId)
  expect(toggle().checked).toBe(false)
  await act(async () => toggle().click())
  expect(call.mock.calls).toEqual([['automation.hooks', { target }],
    ['automation.hook', { target, subscriptionId: rule.subscriptionId, enabled: true }],
    ['automation.hooks', { target }]])
  expect(toggle().checked).toBe(true)
  expect(grants).not.toHaveBeenCalled()
})

it('discards a stale list after changing Home, passes the cursor only to its original owner, and surfaces uncertain writes', async () => {
  let late!: (value: typeof page) => void
  const original = new Promise<typeof page>(resolve => { late = resolve })
  const next = { ...rule, subscriptionId: 'second', source: { ...rule.source, channelId: 'room-b' } }
  const call = vi.spyOn(api.automation, 'call').mockReturnValueOnce(original)
    .mockResolvedValueOnce({ hooks: [next], next: 'cursor' }).mockResolvedValueOnce({ hooks: [next], next: null })
    .mockRejectedValueOnce(new Error('Unconfirmed change')).mockResolvedValueOnce({ hooks: [], next: null })
  await open(2)
  expect(call).not.toHaveBeenCalled()
  await select(1)
  await select(2)
  await act(async () => late(page))
  expect(pane().textContent).not.toContain('room-a')
  expect(pane().textContent).toContain('room-b')
  const { target } = call.mock.calls[1]![1]
  expect(call.mock.calls[0]![1].target).not.toEqual(target)
  await click('Next page')
  expect(call).toHaveBeenLastCalledWith('automation.hooks', { target, after: 'cursor' })
  await act(async () => toggle().click())
  expect(call).toHaveBeenLastCalledWith('automation.hook', { target, subscriptionId: 'second', enabled: true })
  expect(pane().querySelector('[role=alert]')?.textContent).toContain('Unconfirmed change')
  expect(toggle().checked).toBe(false)
  await click('First page')
  expect(call).toHaveBeenLastCalledWith('automation.hooks', { target })
  expect(pane().textContent).toContain('Share a chat')
})

it('keeps the latest refresh for the same Home when a previous read returns late', async () => {
  let late!: (value: typeof page) => void
  const original = new Promise<typeof page>(resolve => { late = resolve })
  const call = vi.spyOn(api.automation, 'call').mockReturnValueOnce(original)
    .mockResolvedValueOnce({ hooks: [{ ...rule, enabled: true }], next: null })
  await open()
  await click('Refresh')
  expect(call).toHaveBeenCalledTimes(2)
  await act(async () => late(page))
  expect(toggle().checked).toBe(true)
})

const source = { ...rule, executable: true, delegated: false, enabled: true }
const group = {
  event: 'group' as const, thread: 'shared' as const, prompt: 'Review outstanding questions.',
  debounceMs: 30000, maxWaitMs: 120000, revision: 0
}
const saved = { ...source, rules: [{ ...group, revision: 1, enabled: true }] }

async function field(name: string, value: string) {
  const input = pane().querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[aria-label="${name}"]`)!
  const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}
async function action(label: string) {
  const button = pane().querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
  await act(async () => button.click())
}

it('keeps automation delegation separate from Calendar recording and never broadens a subscription', async () => {
  const grants = vi.spyOn(api.userContext, 'call')
  const delegated = { ...source, delegated: true }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [source, { ...rule, subscriptionId: 'second' }], next: null })
    .mockResolvedValueOnce(delegated).mockResolvedValueOnce({ hooks: [delegated], next: null })
  await open()
  const { target } = call.mock.calls[0]![1]
  expect(pane().textContent).toContain('Event execution unavailable')
  expect(pane().querySelectorAll('[aria-label="Set up Group messages"]')).toHaveLength(1)
  expect(pane().textContent).toContain('subscription ID, account, chat and calendar setting')
  expect(pane().textContent).toContain('Managing hooks grants no message access')
  expect(pane().textContent).toContain('Turn this on to let this Mote’s current and future private Main')
  const manage = () => pane().querySelector<HTMLInputElement>('[aria-label^="Allow Main"]')!
  await act(async () => manage().click())
  expect(call.mock.calls[1]).toEqual(['automation.hook', { target, subscriptionId: source.subscriptionId, enabled: true, delegated: true }])
  expect(manage().checked && toggle().checked).toBe(true)
  expect(pane().textContent).toContain('Permission stays with this Mote when Main changes')
  expect(pane().textContent).toContain('pauses hooks last saved by Main')
  expect(grants).not.toHaveBeenCalled()
})

it('creates, pauses and edits a shared group hook without silently resuming or altering recorded activity', async () => {
  const paused = { ...saved, rules: [{ ...group, revision: 2, enabled: false }] }
  const updated = { ...paused, rules: [{ ...paused.rules[0]!, thread: 'reuse' as const, revision: 3, debounceMs: 1250 }] }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [source], next: null })
    .mockResolvedValueOnce(saved).mockResolvedValueOnce({ hooks: [saved], next: null })
    .mockResolvedValueOnce(paused).mockResolvedValueOnce({ hooks: [paused], next: null })
    .mockResolvedValueOnce(updated).mockResolvedValueOnce({ hooks: [updated], next: null })
  await open()
  const { target } = call.mock.calls[0]![1]
  const base = { target, subscriptionId: source.subscriptionId }
  await action('Set up Group messages')
  await field('Hook prompt', group.prompt)
  await field('Hook Thread', 'shared')
  expect(call).toHaveBeenCalledOnce()
  await click('Enable hook')
  expect(call.mock.calls[1]).toEqual(['automation.hook', { ...base, enabled: true, rule: group }])
  await action('Pause Group messages')
  expect(call.mock.calls[3]).toEqual(['automation.hook', { ...base, enabled: false, rule: { ...group, revision: 1 } }])
  await action('Edit Group messages')
  await click('Save paused rule')
  expect(call).toHaveBeenCalledTimes(5)
  await field('Hook Thread', 'reuse')
  await field('Quiet time (s)', '121')
  expect(pane().querySelector('[role=alert]')?.textContent).toContain('Max wait')
  await click('Save paused rule')
  expect(call).toHaveBeenCalledTimes(5)
  await field('Quiet time (s)', '1.25')
  await click('Save paused rule')
  expect(call.mock.calls[5]).toEqual(['automation.hook', { ...base, enabled: false, rule: { ...group, revision: 2, thread: 'reuse', debounceMs: 1250 } }])
  expect(toggle().checked).toBe(true)
  expect(pane().textContent).toContain('Paused · Dedicated Thread · v3')
})

it.each([['Group @mentions of me', 'mention'], ['Direct messages', 'direct']])('retains the %s draft across uncertain writes and rejects stale edits on refresh', async (title, event) => {
  const changed = { ...source, rules: [{ ...group, event: event as 'mention' | 'direct', revision: 1, enabled: true, issue: 'Source unavailable' }] }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [source], next: null })
    .mockRejectedValueOnce(new Error('Write unknown')).mockResolvedValueOnce({ hooks: [changed], next: null })
  await open()
  await action('Set up ' + title)
  await field('Hook prompt', 'Check the current source')
  await click('Enable hook')
  expect(call.mock.calls[1]?.[1]).toMatchObject({ enabled: true, rule: { event, revision: 0, thread: 'reuse', debounceMs: 1000, maxWaitMs: 10000 } })
  expect(pane().textContent).toContain('Write unknown')
  await click('Refresh')
  const value = () => pane().querySelector<HTMLTextAreaElement>('textarea')!.value
  expect(value()).toBe('Check the current source')
  expect(pane().textContent).toContain('Source unavailable')
  await click('Reload rule')
  expect(value()).toBe(group.prompt)
  expect(call).toHaveBeenCalledTimes(3)
})

it('keeps revocation and pausing available if the source loses event support', async () => {
  const unavailable = { ...saved, executable: false, delegated: true }
  const paused = { ...unavailable, rules: [{ ...group, revision: 2, enabled: false }] }
  const revoked = { ...paused, delegated: false }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [unavailable], next: null })
    .mockResolvedValueOnce(paused).mockResolvedValueOnce({ hooks: [paused], next: null })
    .mockResolvedValueOnce(revoked).mockResolvedValueOnce({ hooks: [revoked], next: null })
  await open()
  expect(pane().querySelector('[aria-label^="Set up "]')).toBeNull()
  await action('Pause Group messages')
  expect(call.mock.calls[1]?.[1]).toMatchObject({ enabled: false, rule: { ...group, revision: 1 } })
  expect(pane().querySelector<HTMLButtonElement>('[aria-label="Resume Group messages"]')!.disabled).toBe(true)
  await act(async () => pane().querySelector<HTMLInputElement>('[aria-label^="Allow Main"]')!.click())
  expect(call.mock.calls[3]?.[1]).toMatchObject({ enabled: true, delegated: false })
  expect(toggle().checked).toBe(true)
})

it.each(['hits', 'around'] as const)('requires an explicit %s choice on a dedicated Thread and preserves it across pause', async access => {
  const original = { ...group, enabled: true, thread: 'reuse' as const, revision: 1 }
  const updated = { ...source, rules: [{ ...original, access, revision: 2 }] }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [{ ...source, rules: [original] }], next: null })
    .mockResolvedValueOnce(updated).mockResolvedValueOnce({ hooks: [updated], next: null })
    .mockResolvedValueOnce(updated).mockResolvedValueOnce({ hooks: [updated], next: null })
  await open()
  await action('Edit Group messages')
  expect(pane().querySelector<HTMLSelectElement>('[aria-label="Hook message access"]')?.value).toBe('')
  await field('Hook message access', access)
  expect(call).toHaveBeenCalledOnce()
  await click('Save changes')
  expect(call.mock.calls[1]?.[1]).toMatchObject({ enabled: true, rule: { access, revision: 1, thread: 'reuse' } })
  await action('Pause Group messages')
  expect(call.mock.calls[3]?.[1]).toMatchObject({ enabled: false, rule: { access, revision: 2, thread: 'reuse' } })
})

it('clears message access on switching to a shared Thread and never silently restores it', async () => {
  const original = { ...group, enabled: true, thread: 'reuse' as const, revision: 1, access: 'around' as const }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ hooks: [{ ...source, rules: [original] }], next: null })
    .mockResolvedValueOnce(saved).mockResolvedValueOnce({ hooks: [saved], next: null })
  await open()
  await action('Edit Group messages')
  const access = () => pane().querySelector<HTMLSelectElement>('[aria-label="Hook message access"]')
  expect(access()?.value).toBe('around')
  await field('Hook Thread', 'shared')
  expect(access()).toBeNull()
  await field('Hook Thread', 'reuse')
  expect(access()?.value).toBe('')
  await field('Hook message access', 'hits')
  await field('Hook Thread', 'shared')
  await click('Save changes')
  expect(call.mock.calls[1]?.[1]).toMatchObject({ enabled: true, rule: { thread: 'shared', revision: 1 } })
  expect(call.mock.calls[1]?.[1]).not.toHaveProperty('rule.access')
})


it.each([
  ['agent', 'member-agent', {kind:'agent',agentId:'member-agent'}],
  ['thread', 'saved-thread', {kind:'thread',threadId:'saved-thread'}],
  ['mote', '', {kind:'mote'}]
] as const)('keeps the %s destination on pause and does not transfer message access', async (where,id,destination) => {
  const {thread:_, ...fields} = group
  const input = {...fields,revision:1,destination}
  const updated = {...source,rules:[{...input,revision:2,enabled:true}]}
  const call = vi.spyOn(api.automation,'call').mockResolvedValueOnce({hooks:[{...source,rules:[
    {...fields,thread:'reuse',access:'hits',revision:1,enabled:true}
  ]}],next:null}).mockResolvedValueOnce(updated).mockResolvedValueOnce({hooks:[updated],next:null})
    .mockResolvedValueOnce(updated).mockResolvedValueOnce({hooks:[updated],next:null})
  await open()
  await action('Edit Group messages')
  await field('Hook Thread',where)
  expect(pane().querySelector('[aria-label="Hook message access"]')).toBeNull()
  if (id) {
    await click('Save changes')
    expect(call).toHaveBeenCalledTimes(1)
    await field('Hook destination ID',id)
  }
  await click('Save changes')
  expect(call.mock.calls[1]?.[1]).toMatchObject({enabled:true})
  expect(call.mock.calls[1]?.[1]).toHaveProperty('rule',input)
  await action('Pause Group messages')
  expect(call.mock.calls[3]?.[1]).toHaveProperty('rule',{...input,revision:2})
})

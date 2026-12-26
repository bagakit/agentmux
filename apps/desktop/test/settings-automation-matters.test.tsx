// @vitest-environment happy-dom
import { fixtureEpoch, fixtureDay, fixtureClock } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { AutomationMatter, AutomationMatterPlan } from '@agentmux/core'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM } from './helpers/composer-dom-fixture'
import { moteConfig, moteTopics, scratchWorkspace } from './fixtures/mote-workface'

const dom = composerDOM()
const plan: AutomationMatterPlan = {
  title: 'Release notes', state: 'working', nextStep: 'Check the screenshots',
  commitments: [{ id: 'original', text: 'Review export', owner: 'me', state: 'open', dueAt: fixtureEpoch(20254, 54400, 123) }]
}
const row: AutomationMatter = {
  receiptId: 12, subscriptionId: 'design', latestReceiptId: 19, status: 'accepted', event: 'mention',
  at: 1000, latestAt: 3000, revision: 4, updatedAt: 3000, observingUntil: 7000,
  displayName: 'Design studio', source: { adapterId: 'sample', channelId: 'room-a', accountId: 'user-a' }, plan
}
const pending: AutomationMatter = {
  receiptId: 7, latestReceiptId: 7, subscriptionId: 'planning', status: 'completed', event: 'command',
  at: 4000, latestAt: 4000, revision: 1, updatedAt: 4000, proposal: { ...plan, title: 'Prepare demo' }
}
const page = (...items: AutomationMatter[]) => ({ items, next: null })

async function open(count = 1, archived = false) {
  useAppStore.setState({ config: moteConfig, refreshScratchTopics: vi.fn(), scratchTopicSnapshots: {
    [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), topics: moteTopics.slice(0, count).map(topic =>
      archived ? { ...topic, moteArchive: { state: 'archived' as const, version: 'v1' } } : topic),
      revision: 1, error: null, reading: false }
  } })
  await dom.render(<SettingsPanel visible initialSection="automation-matters" onClose={() => {}} />)
}
const pane = () => dom.container.querySelector('[data-settings-pane="automation-matters"]')!
const button = (text: string) => [...pane().querySelectorAll('button')].find(node => node.textContent === text)
async function click(text: string) {
  await act(async () => button(text)!.click())
}
async function selectHome(index: number) {
  if (!pane().querySelector('[aria-label="Local Motes"]')) await click('Change Mote')
  const item = pane().querySelectorAll<HTMLButtonElement>('[aria-label="Local Motes"] button')[index - 1]!
  await act(async () => item.click())
}
function field(name: string, index = 0) {
  if (name === 'filter') return pane().querySelector<HTMLSelectElement>('[aria-label="Show follow-ups"]')!
  return [...pane().querySelectorAll('label')].filter(label => label.textContent?.startsWith(name))[index]!
    .querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input,textarea,select')!
}
async function set(name: string, value: string, index = 0) {
  const control = field(name, index)
  const prototype = control instanceof HTMLInputElement ? HTMLInputElement.prototype :
    control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLTextAreaElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(control, value)
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

it('distinguishes next steps and overdue owners from accepted delivery and observation without fetching messages', async () => {
  const grants = vi.spyOn(api.userContext, 'call')
  const other = { ...row, receiptId: 10, plan: { ...plan, nextStep: 'Confirm with Lena', commitments: [] } }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce({ items: [row, other], next: 10 })
    .mockResolvedValueOnce(page(pending)).mockResolvedValueOnce(page()).mockResolvedValueOnce(page(row))
  await open()
  const { target } = call.mock.calls[0]![1]
  expect(call.mock.calls[0]).toEqual(['automation.matters', { target, filter: 'active' }])
  const entries = pane().querySelectorAll('.matter-entry')
  expect(entries[0]!.textContent).toContain('Check the screenshots')
  expect(entries[1]!.textContent).toContain('Confirm with Lena')
  expect(entries[0]!.textContent).toContain('Input accepted')
  expect(entries[0]!.textContent).toContain('Observation until')
  expect(entries[0]!.querySelector('summary')!.textContent).toContain('Design studio')
  expect(entries[0]!.textContent).toContain('room-a')
  expect(entries[0]!.textContent).toContain('user-a')
  expect(entries[0]!.textContent).toContain('YouReview exportOverdue')
  expect(entries[0]!.textContent).not.toContain('Closed')
  await click('Next page')
  expect(call).toHaveBeenLastCalledWith('automation.matters', { target, before: 10, filter: 'active' })
  expect(pane().textContent).toContain('Awaiting your review')
  await set('filter', 'overdue')
  expect(call).toHaveBeenLastCalledWith('automation.matters', { target, filter: 'overdue' })
  expect(pane().textContent).toContain('No matching')
  await set('filter', 'promises')
  expect(call).toHaveBeenLastCalledWith('automation.matters', { target, filter: 'promises' })
  expect(grants).not.toHaveBeenCalled()
})

it('saves several commitments under the root revision and requires kept or cancelled outcomes before closing', async () => {
  const wait = Promise.withResolvers<AutomationMatter>()
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page(row)).mockResolvedValueOnce(row)
    .mockReturnValueOnce(wait.promise).mockResolvedValueOnce(page())
  await open()
  const { target } = call.mock.calls[0]![1]
  await click('Edit plan')
  expect(call).toHaveBeenLastCalledWith('automation.matter', { target, receiptId: 12 })
  await set('Progress', 'closed')
  expect(button('Save plan')!.disabled).toBe(true)
  expect(button('Remove')).toBeUndefined()
  await set('Outcome', 'kept')
  await set('Next step', '')
  await click('Add commitment')
  await set('Owner', 'other', 1)
  await set('What will', 'Send invitations', 1)
  await set('Due', `${fixtureDay(22875)}T${fixtureClock(14, 15)}`, 1)
  await set('Outcome', 'cancelled', 1)
  const save = button('Save plan')!
  await act(async () => { save.click(); save.click() })
  const closed = { title: plan.title, state: 'closed' as const, commitments: [
    { ...plan.commitments[0]!, state: 'kept' as const },
    { id: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), text: 'Send invitations', owner: 'other' as const,
      state: 'cancelled' as const, dueAt: Date.parse(`${fixtureDay(22875)}T${fixtureClock(14, 15)}`) }
  ] }
  expect(call.mock.calls).toHaveLength(3)
  expect(call.mock.calls[2]).toEqual(['automation.matter', { target, receiptId: 12, change: { action: 'save', plan: closed, revision: 4 } }])
  await act(async () => wait.resolve({ ...row, plan: closed, revision: 5 }))
  expect(pane().textContent).toContain('Follow-up closed.')
  expect(pane().textContent).toContain('No message was sent or task scheduled')
  expect(call).toHaveBeenLastCalledWith('automation.matters', { target, filter: 'active' })
})

it.each(['accept', 'dismiss'] as const)('requires a specific %s action on Main’s proposal and refreshes the view', async action => {
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page(pending)).mockResolvedValueOnce(row)
    .mockResolvedValueOnce(page())
  await open()
  const { target } = call.mock.calls[0]![1]
  expect(call).toHaveBeenCalledOnce()
  await click(action === 'accept' ? 'Accept suggestion' : 'Dismiss')
  expect(call.mock.calls[1]).toEqual(['automation.matter', { target, receiptId: 7, change: { revision: 1, action } }])
  expect(call).toHaveBeenLastCalledWith('automation.matters', { target, filter: 'active' })
})

it('preserves existing commitments when Main omits them, checks stale edits and keeps drafts through uncertain writes', async () => {
  const suggested = { ...row, proposal: { ...plan, title: 'Revised notes', commitments: [] } }
  const latest = { ...row, revision: 6, plan: { ...plan, title: 'Newer title' } }
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page(suggested)).mockResolvedValueOnce(suggested)
    .mockRejectedValueOnce(new Error('Revision changed')).mockResolvedValueOnce(latest).mockResolvedValueOnce(row).mockResolvedValueOnce(page(row))
  await open()
  expect(button('Accept suggestion')).toBeUndefined()
  await click('Edit suggestion')
  expect(field('Title').value).toBe('Revised notes')
  expect(field('What will').value).toBe('Review export')
  await set('Title', 'My draft')
  await click('Save plan')
  expect(pane().textContent).toContain('Revision changed')
  expect(button('Save plan')!.disabled).toBe(true)
  await click('Read latest')
  expect(pane().textContent).toContain('Newer title')
  expect(field('Title').value).toBe('My draft')
  expect(button('Save plan')!.disabled).toBe(true)
  await click('Keep draft for review')
  await click('Save plan')
  expect(call.mock.calls[4]![1]).toMatchObject({ receiptId: 12, change: { revision: 6, action: 'save', plan: { ...plan, title: 'My draft' } } })
})

it('keeps the editor in the original Home even when two Homes share the same receipt number', async () => {
  const second = { ...row, plan: { ...plan, title: 'Different Home' } }
  const late = Promise.withResolvers<AutomationMatter>()
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page(row)).mockResolvedValueOnce(row)
    .mockReturnValueOnce(late.promise).mockResolvedValueOnce(page(second)).mockResolvedValueOnce(row)
  await open(2)
  await selectHome(1)
  await click('Edit plan')
  await set('Title', 'Home A draft')
  await click('Refresh')
  await selectHome(2)
  await act(async () => late.resolve(row))
  expect(pane().textContent).toContain('Different Home')
  expect(pane().querySelector('.matter-editor')).toBeNull()
  expect(call.mock.calls[3]![1].target).not.toEqual(call.mock.calls[0]![1].target)
  await selectHome(1)
  expect(field('Title').value).toBe('Home A draft')
  expect(call.mock.calls[4]![1].target).toEqual(call.mock.calls[0]![1].target)
})

it('reopens a closed plan for review and preserves a confirmed page after a transient read failure', async () => {
  const closed = { ...row, plan: { ...plan, state: 'closed' as const, commitments: [] } }
  vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page()).mockResolvedValueOnce(page(closed))
    .mockRejectedValueOnce(new Error('Read timeout')).mockResolvedValueOnce(page(closed)).mockResolvedValueOnce(closed)
  await open()
  await set('filter', 'closed')
  await click('Refresh')
  expect(pane().textContent).toContain('last confirmed version')
  expect(button('Reopen')!.disabled).toBe(true)
  await click('Read latest')
  await click('Reopen')
  expect(field('Progress').value).toBe('open')
})

it('keeps archived Homes read-only', async () => {
  vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page(pending, row))
  await open(1, true)
  expect(pane().textContent).toContain('Release notes')
  expect(button('Accept suggestion')).toBeUndefined()
  expect(button('Edit plan')).toBeUndefined()
})

it('refreshes at the next confirmed deadline, ignoring suggested and settled dates, and stops while editing', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const now = Date.now()
    const due = { ...row, plan: { ...plan, commitments: [
      { ...plan.commitments[0]!, dueAt: now + 100 },
      { ...plan.commitments[0]!, id: 'kept', state: 'kept' as const, dueAt: now + 10 },
      { ...plan.commitments[0]!, id: 'next', dueAt: now + 200 }
    ] }, proposal: { ...plan, commitments: [{ ...plan.commitments[0]!, dueAt: now + 20 }] } }
    const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page(due))
      .mockResolvedValueOnce(page(due)).mockResolvedValueOnce(due)
    await open()
    await act(async () => { await vi.advanceTimersByTimeAsync(99) })
    expect(call).toHaveBeenCalledOnce()
    expect(pane().querySelector('[data-overdue="true"]')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(call.mock.calls[1]).toEqual(call.mock.calls[0])
    expect(pane().querySelectorAll('[data-overdue="true"]')).toHaveLength(1)
    await click('Edit plan')
    await set('Title', 'Keep editing')
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(call).toHaveBeenCalledTimes(3)
    expect(field('Title').value).toBe('Keep editing')
  } finally { vi.useRealTimers() }
})

it('wakes an empty overdue view once, even when its refresh repeats an expired deadline', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const dueAt = Date.now() + 500
    const due = { ...row, plan: { ...plan, commitments: [{ ...plan.commitments[0]!, dueAt }] } }
    const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page())
      .mockResolvedValueOnce({ ...page(), nextDueAt: dueAt }).mockResolvedValueOnce({ ...page(due), nextDueAt: dueAt })
    await open()
    await set('filter', 'overdue')
    expect(pane().textContent).toContain('No matching')
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(call.mock.calls[2]).toEqual(call.mock.calls[1])
    expect(pane().textContent).toContain('Review export')
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(call).toHaveBeenCalledTimes(3)
  } finally { vi.useRealTimers() }
})

it('opens a private board and its exact source rules without transferring the plan or changing access', async () => {
  const grants = vi.spyOn(api.userContext, 'call')
  const call = vi.spyOn(api.automation, 'call').mockResolvedValueOnce(page({ ...row, status: 'completed' }))
    .mockResolvedValueOnce({ hooks: [], next: null })
  await open(2)
  expect(pane().querySelector('.mote-destination select')).toBeNull()
  expect(call).not.toHaveBeenCalled()
  await selectHome(2)
  const { target } = call.mock.calls[0]![1]
  expect(pane().querySelector('.mote-destination')?.textContent).toContain('Follow-ups for Analyst')
  const origin = pane().querySelector('details.matter-origin')!
  expect(origin.querySelector('summary')!.textContent).toContain('Run completed')
  expect(origin.querySelector('summary')!.textContent).toContain('Design studio')
  await act(async () => origin.querySelector('summary')!.click())
  await click('View source rules')
  expect(call.mock.calls).toEqual([
    ['automation.matters', { target, filter: 'active' }],
    ['automation.hooks', { target, subscriptionId: row.subscriptionId }]
  ])
  expect(grants).not.toHaveBeenCalled()
})

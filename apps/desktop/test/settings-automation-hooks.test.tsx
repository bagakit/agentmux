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

// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { applyConfigEdit } from '../src/shared/config-edit'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
vi.mock('../src/renderer/src/components/RecentFocusTimeline', () => ({ RecentFocusTimeline: () => null }))

afterEach(() => { vi.unstubAllGlobals() })
const dom = composerDOM()
const total = '.focus-project-lanes__title .focus-group-total'
const disclosure = '.focus-project-disclosure'
const card = (id: string) => `button[data-session-id="${id}"]`
const changed = (id: string) => dom.container.querySelector(`[data-focus-presentation-session="${id}"] .focus-context__group-change`)
const task = (id: string, state: 'working' | 'waiting' = 'working') => ({
  ...composerSession(id), status: { state, source: 'native-hook' as const, observedAt: Date.now() }
})

async function mount() {
  const open = vi.fn()
  vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => applyConfigEdit(useAppStore.getState().config!, expected!, next))
  useAppStore.setState({ mainSurface: 'agents', focusTaskLayout: 'cards', sessions: [task('alpha'), task('beta')],
    agentNames: { alpha: 'Review parser', beta: 'Check exports' } })
  await dom.render(<GlobalFocusSurface onSelectContext={open} />)
  return open
}

async function move(state: 'waiting' | 'working') {
  await act(async () => useAppStore.setState({ sessions: [task('alpha', state), task('beta')] }))
}

async function search(value: string) {
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function expectChanges(count: number) {
  const button = dom.container.querySelector(total)
  expect(button).not.toBeNull()
  expect(button!.getAttribute('data-changed-count')).toBe(count ? String(count) : null)
}

it('keeps a moved task marked through group inspection, folding, layout and search until that task opens', async () => {
  const open = await mount()
  expect(dom.container.querySelector(`[data-bucket="working"] ${card('alpha')}`)).not.toBeNull()
  expect(changed('alpha')).toBeNull()
  await move('waiting')
  expect(changed('alpha')).not.toBeNull()
  expect(changed('beta')).toBeNull()
  expectChanges(1)

  await dom.click(disclosure)
  expect(dom.container.querySelector(disclosure)?.getAttribute('aria-expanded')).toBe('false')
  expectChanges(1)
  expect(dom.container.querySelector('.focus-group-preview')?.textContent).toBe('Review parser')
  expect(dom.container.querySelector('.focus-group-total')?.textContent).toBe('2')
  await dom.click(total)
  const marked = document.querySelectorAll('[data-focus-group-details] [data-group-changed="true"]')
  expect(marked).toHaveLength(1)
  expect(marked[0]!.textContent).toContain('Review parser')
  await act(async () => document.querySelector<HTMLButtonElement>('[data-focus-group-details] button[aria-label="Close"]')!.click())
  expect(document.querySelector('[data-focus-group-details]')).toBeNull()
  expectChanges(1)
  expect(open).not.toHaveBeenCalled()

  await dom.click(disclosure)
  await dom.click('.focus-view-switch [aria-label="List"]')
  expect(dom.container.querySelector(`[data-focus-card-layout="list"] ${card('alpha')}`)).not.toBeNull()
  expectChanges(1)
  await search('exports')
  expect(dom.container.querySelector(card('alpha'))).toBeNull()
  expectChanges(0)
  await search('')
  expect(changed('alpha')).not.toBeNull()
  expectChanges(1)
  await dom.click(card('beta'))
  expectChanges(1)
  await dom.click(card('alpha'))
  expect(open.mock.calls.map(([id]) => id)).toEqual(['beta', 'alpha'])
  expect(changed('alpha')).toBeNull()
  expectChanges(0)
})

it('does not count a move that returns before the focused card can change groups', async () => {
  await mount()
  const held = dom.container.querySelector<HTMLButtonElement>(card('alpha'))!
  await act(async () => held.focus())
  await move('waiting')
  expect(dom.container.querySelector('[data-position-pending]')).not.toBeNull()
  expectChanges(0)
  await move('working')
  expect(document.activeElement).toBe(held)
  expect(dom.container.querySelector('[data-position-pending]')).toBeNull()
  expect(changed('alpha')).toBeNull()
  expectChanges(0)
})

it('counts tasks once even after repeated moves and clears the remaining markers on re-entry', async () => {
  await mount()
  await move('waiting')
  await move('working')
  await act(async () => useAppStore.setState({ sessions: [task('alpha'), task('beta', 'waiting')] }))
  expect(changed('alpha')).not.toBeNull()
  expect(changed('beta')).not.toBeNull()
  expectChanges(2)
  await dom.click(card('alpha'))
  expect(changed('alpha')).toBeNull()
  expect(changed('beta')).not.toBeNull()
  expectChanges(1)

  await act(async () => useAppStore.setState({ mainSurface: 'workbench' }))
  await act(async () => useAppStore.setState({ mainSurface: 'agents' }))
  expect(dom.container.querySelector(card('beta'))).not.toBeNull()
  expect(changed('beta')).toBeNull()
  expectChanges(0)
})

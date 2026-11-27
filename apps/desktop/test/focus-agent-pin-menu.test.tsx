// @vitest-environment happy-dom
import { act, useState } from 'react'
import { expect, it, vi } from 'vitest'
import { FocusContextMenu } from '../src/renderer/src/components/FocusContextMenu'
import { agentContextForSession, type FocusContext } from '../src/renderer/src/lib/focus-context'
import { focusAgentPinKey, resolveFocusAgentPins } from '../src/renderer/src/lib/focus-agent-pins'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
const dom = composerDOM()
const agent = composerSession()
const local = agentContextForSession(agent, undefined, 'Original Agent', composerConfig.workspaces[0], null)
const source: FocusContext = { ...local, access: {
  identity: { runtimeId: 'original-runtime', agentSessionId: agent.id }, observation: 'current', locations: [],
  open() {}, select() {}, refresh() {}
} }
const group = { scope: 'focus:agents:testing', originalPins: [] }
const otherGroup = 'focus:agents:elsewhere'
const names = ['Unpinned', 'Pinned and in list', 'Pinned only']

function Menu({ context }: { context: FocusContext }) {
  const [open, setOpen] = useState(false)
  return <FocusContextMenu context={context} pinGroup={group} open={open} onOpenChange={setOpen} onRename={() => {}} onRestoreFocus={() => {}}>
    <button>Original Agent</button>
  </FocusContextMenu>
}

async function press(element: HTMLElement, key: string, shiftKey = false) {
  await act(async () => { element.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })) })
}

async function open(checked: string) {
  const trigger = dom.container.querySelector('button')!
  await act(async () => trigger.focus())
  await press(trigger, 'F10', true)
  const menu = document.querySelector<HTMLElement>('.focus-context-menu')!
  const group = menu.querySelector('[role="group"][aria-label="Pin mode"]')!
  const radios = [...group.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  expect(radios.map(item => item.getAttribute('aria-label'))).toEqual(names)
  expect(radios.filter(item => item.getAttribute('aria-checked') === 'true').map(item => item.getAttribute('aria-label'))).toEqual([checked])
  expect(radios.every(item => item.closest('[role="menu"]') === menu && item.querySelector('svg'))).toBe(true)
  const all = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
  return { radios, before: all[all.indexOf(radios[0]!) - 1]!, after: all[all.indexOf(radios[2]!) + 1]! }
}

it.each([
  { origin: 'local', context: local, defaultMode: 'pinned-only' as const, defaultIndex: 2 },
  { origin: 'source', context: source, defaultMode: 'both' as const, defaultIndex: 1 }
])('edits the exact $origin Agent in its group through three direct menu choices', async ({ context, defaultMode, defaultIndex }) => {
  // happy-dom's selector parser accepts the equivalent CSS hex escape for quotes in the saved identity tuple.
  const escape = CSS.escape.bind(CSS)
  vi.spyOn(Object.getPrototypeOf(CSS) as typeof CSS, 'escape').mockImplementation(value => escape(value).replaceAll('\\"', '\\22 '))
  const key = focusAgentPinKey(context)!
  const foreign = focusAgentPinKey(context === local ? source : local)!
  useAppStore.setState({
    config: { ...composerConfig, focus: { recentActivityHours: 24, defaultAgentPinMode: defaultMode } },
    pinnedItems: { [group.scope]: [foreign], [otherGroup]: [key] }
  })
  await dom.render(<Menu context={context} />)
  const original = useAppStore.getState().pinnedItems
  const start = await open(names[0]!)
  expect(start.radios[defaultIndex]!.getAttribute('aria-description')).toContain('Default')
  await act(async () => start.before.focus())
  await press(start.before, 'ArrowDown')
  expect(document.activeElement).toBe(start.radios[defaultIndex])
  await press(document.activeElement as HTMLElement, 'ArrowDown')
  expect(document.activeElement).toBe(start.after)
  await press(start.after, 'ArrowUp')
  expect(document.activeElement).toBe(start.radios[defaultIndex])
  expect(useAppStore.getState().pinnedItems).toBe(original)
  await press(document.activeElement as HTMLElement, 'Enter')
  expect(document.querySelector('.focus-context-menu')).toBeNull()
  const pins = () => resolveFocusAgentPins(useAppStore.getState().pinnedItems[group.scope]!, [])
  expect(pins()).toEqual([{ key: foreign, mode: 'both' }, { key, mode: defaultMode }])

  const otherIndex = defaultIndex === 1 ? 2 : 1
  const otherMode = otherIndex === 1 ? 'both' : 'pinned-only'
  const pinned = await open(names[defaultIndex]!)
  await act(async () => pinned.after.focus())
  await press(pinned.after, 'ArrowUp')
  expect(document.activeElement).toBe(pinned.radios[defaultIndex])
  await press(document.activeElement as HTMLElement, otherIndex === 1 ? 'ArrowLeft' : 'ArrowRight')
  expect(document.activeElement).toBe(pinned.radios[otherIndex])
  expect(pinned.radios[defaultIndex]!.getAttribute('aria-checked')).toBe('true')
  await press(document.activeElement as HTMLElement, ' ')
  expect(document.querySelector('.focus-context-menu')).toBeNull()
  expect(pins()).toEqual([{ key: foreign, mode: 'both' }, { key, mode: otherMode }])

  const switched = await open(names[otherIndex]!)
  await act(async () => switched.radios[0]!.click())
  expect(document.querySelector('.focus-context-menu')).toBeNull()
  expect(pins()).toEqual([{ key: foreign, mode: 'both' }])
  const unpinned = await open('Unpinned')
  await act(async () => unpinned.radios[otherIndex]!.click())
  expect(pins()).toEqual([{ key: foreign, mode: 'both' }, { key, mode: otherMode }])
  expect(useAppStore.getState().pinnedItems[otherGroup]).toBe(original[otherGroup])
  await act(async () => { await new Promise(requestAnimationFrame) })
})

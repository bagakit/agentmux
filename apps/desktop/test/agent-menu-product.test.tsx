// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { composerDOM } from './helpers/composer-dom-fixture'
import * as Menu from '../src/renderer/src/components/HoverDropdownMenu'
import { AgentMenuContent } from '../src/renderer/src/components/AgentMenuContent'
import { AgentWorkfaceMenu } from '../src/renderer/src/components/AgentWorkfaceMenu'
import { WorkbenchMenuScope } from '../src/renderer/src/components/WorkbenchMenuScope'
import { RegionCopyLinkRow, RegionMenuEntryView, type RegionMenuEntry } from '../src/renderer/src/components/RegionContextMenu'

const dom = composerDOM()
function item(root: ParentNode, label: string) {
  const found = [...root.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => (node.getAttribute('aria-label') ?? node.textContent)?.trim() === label)
  expect(found, `Actual ${label} menu item`).toBeDefined()
  return found!
}
async function openSubmenu(root: ParentNode, label: string) {
  const trigger = item(root, label)
  await act(async () => {
    trigger.focus()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  })
  const menu = document.getElementById(trigger.getAttribute('aria-controls')!)
  expect(menu).not.toBeNull()
  return menu!
}
async function mount(entries: RegionMenuEntry[], closeWorkface?: () => void, refreshObservation?: () => void) {
  await dom.render(<Menu.Root open><Menu.Trigger>Actions</Menu.Trigger><Menu.Content data-product-menu="">
    <WorkbenchMenuScope.Provider value={Menu}><AgentMenuContent name="Original Agent" executorLabel="Executor" sessionId="canonical-agent"
      executionHost={{ id: 'execution-host', label: 'Build machine', kind: 'ssh', configured: true, cwd: '/original' }}
      links={entries.some(entry => entry.kind === 'action') ? <RegionCopyLinkRow entries={entries} Item={Menu.Item} Group={Menu.Group} Label={Menu.Label} labelPresentation="tooltip" /> : null}
      onTakeOver={() => {}} onHistory={() => {}} onRestart={entries.find(entry => entry.kind === 'restart')?.onSelect}
      onCloseWorkface={closeWorkface} onRefreshObservation={refreshObservation}
      extensions={{
        workface: entries.some(entry => entry.kind === 'layout' || entry.kind === 'swaps' || entry.kind === 'promote' || entry.kind === 'window')
          ? <AgentWorkfaceMenu entries={entries} /> : null,
        connections: entries.some(entry => entry.kind === 'connector-group') ? entries.filter(entry => entry.kind === 'connector-group').map((entry, index) => <RegionMenuEntryView key={index} entry={entry} index={index} nested Item={Menu.Item} Separator={Menu.Separator} Group={Menu.Group} Label={Menu.Label} Sub={Menu.Sub} SubTrigger={Menu.SubTrigger} SubContent={Menu.SubContent} Portal={Menu.Portal} />) : null
      }} />
    </WorkbenchMenuScope.Provider>
  </Menu.Content></Menu.Root>)
  return document.querySelector<HTMLElement>('[data-product-menu]')!
}
it('groups typed actions without implementation separators and exposes layout commands directly', async () => {
  const split = vi.fn(), swap = vi.fn(), promote = vi.fn(), openWindow = vi.fn(), restart = vi.fn(), close = vi.fn()
  const root = await mount([
    { kind: 'layout', entries: [{ kind: 'split', direction: 'right', label: 'Split Right', onSelect: split }] },
    { kind: 'separator' }, { kind: 'swaps', entries: [{ targetRegionId: 'peer', label: 'Swap with Peer', onSelect: swap }] },
    { kind: 'separator' }, { kind: 'promote', onSelect: promote }, { kind: 'window', onSelect: openWindow },
    { kind: 'restart', onSelect: restart }
  ], close)
  expect([...root.querySelectorAll('[role="menuitem"]')].map(node => (node.getAttribute('aria-label') ?? node.textContent)?.trim())).toEqual(['Conversation history', 'Session details', 'Take over', 'Restart Session…', 'Split Right', 'Move or open', 'Close workface…'])
  const groups = Array.from(root.querySelectorAll('.tab-context-menu__heading'))
  expect(groups.map(node => [node.textContent, node.querySelector('[aria-hidden="true"]')?.getAttribute('data-semantic-icon')])).toEqual([
    ['Derive', 'object.derived-actions'], ['Session', 'object.session'], ['Workface', 'object.workface']
  ])
  expect(groups.some(node => node.matches('[tabindex], [role="menuitem"], button'))).toBe(false)
  expect(root.querySelectorAll('[role="separator"]')).toHaveLength(0)
  expect(item(root, 'Split Right').getAttribute('aria-haspopup')).toBeNull()
  const moves = await openSubmenu(root, 'Move or open')
  expect([...moves.querySelectorAll('[role="menuitem"]')].map(node => node.textContent)).toEqual(['Swap with Peer', 'Move to New Tab', 'Open original Region in window'])
  expect(moves.querySelector('[aria-haspopup]')).toBeNull()
  await act(async () => item(moves, 'Swap with Peer').click())
  expect(swap).toHaveBeenCalledOnce(); expect(promote).not.toHaveBeenCalled(); expect(openWindow).not.toHaveBeenCalled()
  await act(async () => item(root, 'Split Right').click())
  expect(split).toHaveBeenCalledOnce(); expect(promote).not.toHaveBeenCalled(); expect(restart).not.toHaveBeenCalled()
  const workface = root.querySelector('[role="group"][aria-label="Workface"]')!
  const closeItem = item(workface, 'Close workface…')
  await act(async () => closeItem.click())
  expect(close).toHaveBeenCalledOnce(); expect(restart).not.toHaveBeenCalled()
})

it('offers a close-only Workface group without an empty Session group', async () => {
  const close = vi.fn()
  const root = await mount([], close)
  expect(root.querySelector('[role="group"][aria-label="Session lifecycle"]')).toBeNull()
  const workface = root.querySelector('[role="group"][aria-label="Workface"]')!
  expect(workface.querySelector('.tab-context-menu__heading')?.textContent).toBe('Workface')
  await act(async () => item(workface, 'Close workface…').click())
  expect(close).toHaveBeenCalledOnce()
})
it('refreshes the original observation from Session details', async () => {
  const refresh = vi.fn()
  const root = await mount([], undefined, refresh)
  expect(root.textContent).not.toContain('Refresh observation')
  const details = await openSubmenu(root, 'Session details')
  expect(details.textContent).toContain('Session: canonical-agent')
  expect(refresh).not.toHaveBeenCalled()
  await act(async () => item(details, 'Refresh observation').click())
  expect(refresh).toHaveBeenCalledOnce()
})
it('keeps compact exact link actions and connector recovery issues directly in the root', async () => {
  const agent = vi.fn(async () => {}), region = vi.fn(async () => {}), connect = vi.fn()
  const root = await mount([
    { kind: 'action', action: { label: 'Copy Agent Link', onSelect: agent } },
    { kind: 'action', action: { label: 'Copy Region Link', onSelect: region } },
    { kind: 'connector-group', group: { label: 'Team chat', entries: [{ label: 'Bind existing group chat', onSelect: connect }], issue: 'Connection observation unavailable. Retry from this group.' } }
  ])
  expect(root.textContent).not.toContain('Copy Agent Link')
  expect([...root.querySelectorAll('[role="menuitem"]')].slice(0, 2).map(node => node.getAttribute('aria-label'))).toEqual(['Copy Agent Link', 'Copy Region Link'])
  const links = root.querySelector('[role="group"][aria-label="Copy link"]')!
  expect([...links.querySelectorAll('[role="menuitem"]')].map(node => node.getAttribute('aria-label'))).toEqual(['Copy Agent Link', 'Copy Region Link'])
  expect(links.closest('.agent-region-menu__identity')).not.toBeNull()
  expect(links.querySelector('.workbench-menu-row__label')).toBeNull()
  expect(links.querySelector('[aria-haspopup]')).toBeNull()
  const disclosure = item(root, 'Connections')
  await act(async () => { disclosure.focus(); disclosure.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
  const connectionMenu = document.getElementById(disclosure.getAttribute('aria-controls')!)!
  const chat = connectionMenu.querySelector('[data-connector-menu-group]')!
  expect(chat.textContent).not.toContain('observation unavailable')
  const notice = item(chat, 'Team chat service notice')
  await act(async () => { notice.focus(); notice.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
  const details = document.getElementById(notice.getAttribute('aria-controls')!)!
  expect(details.querySelector('[role="status"]')?.textContent).toContain('observation unavailable')
  await act(async () => details.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })))
  await act(async () => item(chat, 'Bind existing group chat').click())
  expect(connect).toHaveBeenCalledOnce(); expect(agent).not.toHaveBeenCalled(); expect(region).not.toHaveBeenCalled()
})
it('copy shortcuts keep horizontal keyboard navigation and execute only the chosen object', async () => {
  const agent = vi.fn(async () => {}), region = vi.fn(async () => {})
  const root = await mount([
    { kind: 'action', action: { label: 'Copy Agent Link', onSelect: agent } },
    { kind: 'action', action: { label: 'Copy Region Link', onSelect: region } }
  ])
  await act(async () => {
    item(root, 'Copy Agent Link').focus()
    item(root, 'Copy Agent Link').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  })
  expect(document.activeElement).toBe(item(root, 'Copy Region Link'))
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Copy Region Link')
  await act(async () => item(root, 'Copy Region Link').click())
  expect(region).toHaveBeenCalledOnce(); expect(agent).not.toHaveBeenCalled()
})

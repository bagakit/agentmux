import { act } from 'react'
import { expect, vi } from 'vitest'

/** Follow the original Header disclosure to the Menu Portal in the same document. */
export async function openAgentMoreMenu(scope: ParentNode = document): Promise<HTMLElement> {
  const trigger = scope.querySelector<HTMLButtonElement>('.agent-region-header__more')
  expect(trigger, 'actual Agent More trigger').not.toBeNull()
  if (trigger!.dataset.state !== 'open') {
    await act(async () => {
      trigger!.focus()
      trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
  }
  let menu: HTMLElement | null = null
  await act(async () => vi.waitFor(() => {
    const menuId = trigger!.getAttribute('aria-controls')
    menu = menuId ? trigger!.ownerDocument.getElementById(menuId) : null
    expect(menu, 'actual menu of the original Header').not.toBeNull()
    expect(menu!.querySelectorAll('[role="menuitem"]').length, 'actual nonempty More menu').toBeGreaterThan(0)
  }))
  return menu!
}

export async function agentHistoryMenuEntry(scope: ParentNode = document): Promise<HTMLElement> {
  const menu = await openAgentMoreMenu(scope)
  let item: HTMLElement | undefined
  await act(async () => vi.waitFor(() => {
    const entries = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    item = entries.find(entry => entry.textContent?.trim() === 'Conversation history')
    expect(item, `History action in the original menu: ${entries.map(entry => entry.textContent?.trim()).join(' | ')}`).toBeDefined()
  }))
  return item!
}

export async function openAgentHistory(scope: ParentNode = document): Promise<void> {
  const item = await agentHistoryMenuEntry(scope)
  await act(async () => item.click())
}

export async function openAgentSessionDetails(scope: ParentNode = document): Promise<HTMLElement> {
  const menu = await openAgentMoreMenu(scope)
  const trigger = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent?.trim() === 'Session details')
  expect(trigger, 'Session details in the original menu').toBeDefined()
  await act(async () => {
    trigger!.focus()
    trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  })
  const details = trigger!.ownerDocument.getElementById(trigger!.getAttribute('aria-controls')!)
  expect(details, 'Session details in the invoking document').not.toBeNull()
  return details!
}

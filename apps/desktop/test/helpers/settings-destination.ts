import { act } from 'react'
import { expect } from 'vitest'

const destinationNames = { survey: 'Open Survey', mote: 'Open Motes', notes: 'Open Recall' }

export async function openSettingsDestination(container: HTMLElement, section: keyof typeof destinationNames) {
  const name = destinationNames[section]
  const buttons = [...container.querySelectorAll<HTMLButtonElement>(`[data-settings-pane="${section}"] button`)]
    .filter(button => button.textContent?.trim() === name)
  expect(buttons, name).toHaveLength(1)
  const button = buttons[0]!
  await act(async () => {
    const details = button.closest('details')
    if (details) details.open = true
    button.click()
  })
}

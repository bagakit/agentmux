import { act } from 'react'
import { expect } from 'vitest'

export const recordList = () => document.querySelector<HTMLElement>('.recent-focus__input-list')!
export const recordButtons = () => [...recordList().querySelectorAll<HTMLButtonElement>('[data-conversation-record-id]')]
export const recordTotal = () => Number(recordList()?.querySelector('[aria-setsize]')?.getAttribute('aria-setsize') ?? 0)

// happy-dom does not lay out the scrollport. Drive real scroll events against
// the list's rendered extent, including before its first positive measurement.
export async function scrollRecords(index: number) {
  const list = recordList()
  const extent = parseFloat((list.firstElementChild as HTMLElement).style.height)
  const top = index * extent / recordTotal()
  await act(async () => {
    list.scrollTop = top
    list.dispatchEvent(new Event('scroll'))
  })
  const buttons = recordButtons()
  expect(buttons.length).toBeGreaterThan(0)
  expect(buttons.length).toBeLessThanOrEqual(11)
  const row = list.querySelector<HTMLButtonElement>(`[aria-posinset="${index + 1}"] button`)
  expect(row, `reachable record ${index + 1}`).not.toBeNull()
  return row!
}

/** Walk every mounted span, checking actual order and reachability, not only the declared size. */
export async function scanRecords<T>(read: (button: HTMLButtonElement) => T) {
  const total = recordTotal()
  expect(total).toBeGreaterThan(0)
  const records: T[] = []
  while (records.length < total) {
    const first = await scrollRecords(records.length)
    const buttons = recordButtons()
    for (const button of buttons.slice(buttons.indexOf(first))) {
      const position = Number(button.parentElement!.getAttribute('aria-posinset'))
      if (position !== records.length + 1 && button === document.activeElement) break
      expect(position).toBe(records.length + 1)
      records.push(read(button))
    }
  }
  return records
}

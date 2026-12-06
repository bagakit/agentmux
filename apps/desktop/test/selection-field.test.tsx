// @vitest-environment happy-dom
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { resolveOverlayContainer } from '../src/renderer/src/components/WindowOverlayHost'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SelectionField, type SelectionOption } from '../src/renderer/src/components/SelectionField'
import { chooseField } from './helpers/selection-field'

let container: HTMLElement, root: Root
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
const key = async (node: HTMLElement, key: string) => { await act(async () => node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))); await settle() }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals() })
const choices: SelectionOption[] = [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Bravo' }, { value: 'c', label: 'Charlie' }, { value: 'd', label: 'Disabled', disabled: true }]
async function mount({ value = 'b', options = choices } = {}) {
  const changed = vi.fn(), submitted = vi.fn()
  function Scene() { const [selected, setSelected] = useState(value); return <form onSubmit={event => { event.preventDefault(); submitted() }}><SelectionField label="Original choice" value={selected} options={options} onValueChange={value => { changed(value); setSelected(value) }} /></form> }
  await act(async () => root.render(<Scene />)); await settle()
  return { trigger: container.querySelector<HTMLButtonElement>('button')!, changed, submitted }
}
it('keyboard typeahead and choice preserve explicit form submission and original focus', async () => {
  const { trigger, changed, submitted } = await mount()
  expect(trigger.textContent).toContain('Bravo'); expect(trigger.type).toBe('button')
  trigger.focus(); await key(trigger, 'ArrowDown')
  const menu = document.querySelector<HTMLElement>('.selection-field__menu')!
  expect(menu.closest('[data-overlay-host]')).not.toBeNull()
  expect(menu.querySelector('[aria-selected="true"]')?.textContent).toBe('Bravo')
  await key(menu, 'c')
  expect(document.activeElement?.textContent).toBe('Charlie')
  await key(document.activeElement as HTMLElement, 'Enter')
  expect(changed).toHaveBeenCalledExactlyOnceWith('c'); expect(submitted).not.toHaveBeenCalled()
  expect(trigger.textContent).toContain('Charlie'); expect(document.activeElement).toBe(trigger)
  await key(trigger, 'Enter'); expect(document.querySelector('.selection-field__menu')).not.toBeNull()
  await key(document.activeElement as HTMLElement, 'Escape')
  expect(document.querySelector('.selection-field__menu')).toBeNull(); expect(document.activeElement).toBe(trigger)
  expect(submitted).not.toHaveBeenCalled()
})
it('disabled options cannot alter the value or invoke the caller', async () => {
  const { trigger, changed, submitted } = await mount()
  await chooseField(trigger, 'd')
  expect(changed).not.toHaveBeenCalled(); expect(submitted).not.toHaveBeenCalled(); expect(trigger.textContent).toContain('Bravo')
  expect(document.querySelector('.selection-field__menu [data-value="d"]')?.getAttribute('aria-disabled')).toBe('true')
})
it('reads searchable options on navigation and keeps text editing independent of them', async () => {
  const changed = vi.fn()
  await act(async () => root.render(<SelectionField label="Original choice" value="b" options={choices} searchable onValueChange={changed} />))
  const trigger = container.querySelector<HTMLButtonElement>('button')!
  await key(trigger, 'ArrowDown')
  const menu = document.querySelector<HTMLElement>('.selection-field__menu')!
  const input = menu.querySelector('input')!
  const list = menu.querySelector('[role="listbox"]')!
  expect(list.querySelectorAll('[role="option"]')).toHaveLength(4)
  expect(document.activeElement).toBe(input)

  const lookup = vi.spyOn(list, 'querySelectorAll')
  const optionReads = () => lookup.mock.calls.filter(([selector]) => selector.startsWith('[role=option]'))
  for (const editing of ['a', ' ', 'Backspace', 'ArrowLeft', 'Home', 'End']) await key(input, editing)
  expect(optionReads()).toHaveLength(0)
  expect(document.activeElement).toBe(input)
  expect(changed).not.toHaveBeenCalled()

  await key(input, 'ArrowDown')
  expect(optionReads()).toHaveLength(1)
  expect(document.activeElement?.textContent).toBe('Alpha')
  expect(changed).not.toHaveBeenCalled()
  await key(document.activeElement as HTMLElement, 'Enter')
  expect(changed).toHaveBeenCalledExactlyOnceWith('a')
})
it('a compact change trigger keeps the original selected identity, keyboard choice and focus', async () => {
  const changed = vi.fn()
  await act(async () => root.render(<SelectionField label="Original choice" value="b" options={choices} triggerLabel="Change" onValueChange={changed} />)); await settle()
  const trigger = container.querySelector<HTMLButtonElement>('button')!
  expect(trigger.textContent).toContain('Change'); expect(trigger.title).toBe('Bravo')
  expect(document.getElementById(trigger.getAttribute('aria-describedby')!)?.textContent).toBe('Bravo')
  await key(trigger, 'ArrowDown')
  expect(document.querySelector('[aria-selected="true"]')?.textContent).toBe('Bravo')
  await chooseField(trigger, 'c')
  expect(changed).toHaveBeenCalledExactlyOnceWith('c'); expect(document.activeElement).toBe(trigger)
})
it('unknown current identity stays visible and never becomes the first choice', async () => {
  const { trigger, changed } = await mount({ value: 'original-unknown' })
  expect(document.getElementById(trigger.getAttribute('aria-describedby')!)?.textContent).toContain('original-unknown'); expect(trigger.title).toContain('original-unknown'); expect(trigger.textContent).toContain('Not in current options')
  await key(trigger, 'ArrowDown')
  expect(document.querySelector('[aria-selected="true"]')?.textContent).toContain('Not in current options')
  expect(changed).not.toHaveBeenCalled()
  await chooseField(trigger, 'a'); expect(changed).toHaveBeenCalledExactlyOnceWith('a')
})
it('a removed selected option preserves its raw identity and requires a fresh explicit choice', async () => {
  const changed = vi.fn()
  await act(async () => root.render(<SelectionField label="Original choice" value="b" options={choices} onValueChange={changed} />)); await settle()
  const trigger = container.querySelector<HTMLButtonElement>('button')!
  await key(trigger, 'ArrowDown')
  await act(async () => root.render(<SelectionField label="Original choice" value="b" options={[choices[0]!]} onValueChange={changed} />)); await settle()
  expect(document.querySelector('[data-value="b"]')?.textContent).toContain('Not in current options')
  expect(changed).not.toHaveBeenCalled()
  await key(document.activeElement as HTMLElement, 'Escape'); expect(trigger.dataset.value).toBe('b')
})

it('disabling an already open field refuses new selection without submitting the form', async () => {
  const changed = vi.fn()
  await act(async () => root.render(<SelectionField label="Original choice" value="b" options={choices} onValueChange={changed} />)); await settle()
  const trigger = container.querySelector<HTMLButtonElement>('button')!
  await key(trigger, 'ArrowDown')
  await act(async () => root.render(<SelectionField label="Original choice" value="b" options={choices} onValueChange={changed} disabled />)); await settle()
  await act(async () => document.querySelector<HTMLElement>('[role="option"][data-value="a"]')!.click()); await settle()
  expect(trigger.disabled).toBe(true); expect(changed).not.toHaveBeenCalled(); expect(trigger.dataset.value).toBe('b')
})

it('pointer disclosure and choice never submit the executing form', async () => {
  const { trigger, changed, submitted } = await mount()
  await act(async () => { trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', button: 0 })); trigger.click() }); await settle()
  expect(submitted).not.toHaveBeenCalled()
  await act(async () => document.querySelector<HTMLElement>('[role="option"][data-value="c"]')!.click()); await settle()
  expect(changed).toHaveBeenCalledExactlyOnceWith('c'); expect(submitted).not.toHaveBeenCalled()
})

it('a nested menu uses the original modal slot and one Escape preserves its parent and focus', async () => {
  const dismissed = vi.fn()
  await act(async () => root.render(<Dialog.Root defaultOpen onOpenChange={open => { if (!open) dismissed() }}>
    <Dialog.Portal container={resolveOverlayContainer()}><Dialog.Overlay />
      <Dialog.Content aria-describedby={undefined}><Dialog.Title>Original editor</Dialog.Title>
        <SelectionField label="Nested choice" value="b" options={choices} onValueChange={() => {}} />
      </Dialog.Content></Dialog.Portal>
  </Dialog.Root>)); await settle()
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Nested choice"]')!
  await key(trigger, 'ArrowDown')
  expect(document.querySelector('.selection-field__menu')?.closest('[data-overlay-modal-slot]')).not.toBeNull()
  expect(document.querySelector('.selection-field__menu')?.closest('[data-overlay-modal-scope]')).toBe(document.querySelector('[role="dialog"]')?.closest('[data-overlay-modal-scope]'))
  await key(document.activeElement as HTMLElement, 'Escape')
  expect(document.querySelector('.selection-field__menu')).toBeNull(); expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(dismissed).not.toHaveBeenCalled(); expect(document.activeElement).toBe(trigger)
})
it('uses caller-ranked options only for a non-empty search and keeps their original values', async () => {
  const changed = vi.fn(), filter = vi.fn(() => [choices[2]!, choices[0]!])
  await act(async () => root.render(<SelectionField label="Ranked" value="b" options={choices} searchable
    filterOptions={filter} onValueChange={changed} />))
  await key(container.querySelector('button')!, 'ArrowDown')
  const input = document.querySelector<HTMLInputElement>('[aria-label="Find ranked"]')!
  const rows = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(filter).not.toHaveBeenCalled()
  expect(rows().map(row => row.dataset.value)).toEqual(['a', 'b', 'c', 'd'])
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Alias')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(filter).toHaveBeenCalledWith('Alias')
  expect(rows().map(row => row.dataset.value)).toEqual(['c', 'a'])
  await act(async () => rows()[0]!.click())
  expect(changed).toHaveBeenCalledExactlyOnceWith('c')
})

it('confirms only a sole enabled search match on explicit opt-in and plain Enter', async () => {
  const changed = vi.fn()
  const render = (confirm: boolean) => root.render(<SelectionField label="Find a page" value={null} options={choices}
    searchable confirmSoleMatch={confirm} onValueChange={changed} />)
  await act(async () => render(false))
  await key(container.querySelector('button')!, 'ArrowDown')
  const input = document.querySelector<HTMLInputElement>('.selection-field__menu input')!
  const search = async (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await search('alpha')
  await key(input, 'Enter')
  expect(changed).not.toHaveBeenCalled()
  await act(async () => render(true))
  for (const text of ['a', 'disabled', 'missing', '']) {
    await search(text)
    await key(input, 'Enter')
    expect(changed).not.toHaveBeenCalled()
  }
  await search('char')
  for (const modifier of [{ isComposing: true }, { shiftKey: true }, { metaKey: true }]) {
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...modifier })) })
    expect(changed).not.toHaveBeenCalled()
  }
  await key(input, 'Enter')
  expect(changed).toHaveBeenCalledExactlyOnceWith('c')
  expect(document.querySelector('.selection-field__menu')).toBeNull()
  expect(document.activeElement).toBe(container.querySelector('button'))
})

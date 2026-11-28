// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { composerDOM } from './helpers/composer-dom-fixture'
import * as Menu from '../src/renderer/src/components/HoverDropdownMenu'
import { AgentMenuContent } from '../src/renderer/src/components/AgentMenuContent'
import { WorkbenchMenuScope } from '../src/renderer/src/components/WorkbenchMenuScope'
import { useAppStore } from '../src/renderer/src/store'

const dom = composerDOM()
const review = { id: 'review', label: 'Review this work', base: 'new-agent' as const, instruction: '  Review the changes.\n\nRead the complete diff.  ' }
const retry = { id: 'retry', label: 'Try another approach', base: 'fork' as const, instruction: 'Try a different design.' }
const groupReview = { ...review, id: 'review-group', label: 'Review these Agents', sourceCount: 'multiple' as const }
const labels = (root: ParentNode) => [...root.querySelectorAll('[role="menuitem"]')].map(node => node.textContent?.trim())
const nativePopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover')
afterEach(() => {
  if (nativePopover) Object.defineProperty(HTMLElement.prototype, 'showPopover', nativePopover)
  else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover')
})

function menuAt(left: number, viewportWidth: number) {
  Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value: vi.fn() })
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(viewportWidth)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(700)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.matches('.derive-panel__columns, [data-product-menu]')
      ? new DOMRect(left, 64, 288, 240)
      : new DOMRect()
  })
}

async function key(target: HTMLElement, key: string) {
  await act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
}

async function mount(props: Partial<Parameters<typeof AgentMenuContent>[0]> = {}) {
  await dom.render(<Menu.Root open><Menu.Trigger>Actions</Menu.Trigger><Menu.Content data-product-menu="">
    <WorkbenchMenuScope.Provider value={Menu}><AgentMenuContent name="Original Agent" executorLabel="Executor" sessionId="canonical-agent"
      executionHost={{ id: 'local', label: 'This Mac', kind: 'local', configured: true, cwd: '/original' }} links={null}
      onTakeOver={() => {}} onLearn={() => {}} onRestart={() => {}} onStop={() => {}}
      extensions={{ controls: { reason: null, control: <Menu.Item className="tab-context-menu__item" data-derive-trigger="">Fork current conversation…</Menu.Item> },
        forkAction: action => ({ reason: null, control: <Menu.Item className="tab-context-menu__item" data-derive-trigger="" data-derived-action={action.id}>{action.label}…</Menu.Item> }) }}
      {...props} /></WorkbenchMenuScope.Provider>
  </Menu.Content></Menu.Root>)
  return document.querySelector<HTMLElement>('[data-product-menu]')!
}

it('lists visible official actions, then the user actions in saved order, and keeps the lifecycle apart', async () => {
  useAppStore.setState({ config: { ...useAppStore.getState().config!, agentDerivedActions: { actions: [review, groupReview, retry], hidden: ['pass-on-experience'] } } })
  const onDerived = vi.fn(), onCustomize = vi.fn()
  const root = await mount({ onDerived, onCustomize })
  const heading = root.querySelector('.tab-context-menu__heading')!
  expect(heading.textContent).toBe('Derive')
  expect(heading.firstElementChild?.textContent).toBe('Derive')
  expect(heading.firstElementChild?.nextElementSibling?.getAttribute('data-semantic-icon')).toBe('object.derived-actions')
  expect(heading.matches('button,[role="menuitem"],[tabindex]')).toBe(false)
  expect(labels(root.querySelector('[role="group"][aria-label="Derived actions"]')!)).toEqual(['Take over', 'Fork current conversation…', 'Review this work…', 'Try another approach…', 'Customize…'])
  expect(labels(root.querySelector('[role="group"][aria-label="Session lifecycle"]')!)).toEqual(['Restart Session…', 'Stop Agent'])
  await act(async () => root.querySelector<HTMLElement>('[data-derived-action="review"]')!.click())
  expect(onDerived).toHaveBeenCalledExactlyOnceWith(review)
  const customize = root.querySelector<HTMLElement>('[data-derived-customize]')!
  expect(customize.querySelector('svg')?.getAttribute('data-semantic-icon')).toBe('object.settings')
  await act(async () => customize.click())
  expect(onCustomize).toHaveBeenCalledOnce()
})

it.each([['right', 32], ['left', 864]] as const)('keeps the action list in place and reads the exact instruction in a %s sidebar', async (side, left) => {
  menuAt(left, 1200)
  useAppStore.setState({ config: { ...useAppStore.getState().config!, agentDerivedActions: { actions: [review, retry] } } })
  const onDerived = vi.fn()
  const root = await mount({ onDerived })
  const action = root.querySelector<HTMLElement>('[data-derived-action="review"]')!
  const fork = root.querySelector<HTMLElement>('[data-derived-action="retry"]')!
  const preview = () => root.querySelector<HTMLElement>('[aria-label="Action preview"] [role="region"]')
  const actions = root.querySelector('.derive-panel__actions')!
  expect(preview()).toBeNull()
  await act(async () => action.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  expect(preview()?.textContent).toBe(review.instruction)
  expect(preview()?.closest('.derive-panel__preview')?.getAttribute('data-derive-presentation')).toBe(side)
  expect(root.querySelector('.derive-panel__actions')).toBe(actions)
  await act(async () => preview()!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', relatedTarget: action })))
  expect(preview()?.textContent).toBe(review.instruction)
  await act(async () => preview()!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: root })))
  expect(preview()).toBeNull()
  await act(async () => action.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  const selectedInstruction = preview()!
  await act(async () => selectedInstruction.focus())
  expect(preview()).toBe(selectedInstruction)
  expect(root.querySelector('.derive-panel__back')).toBeNull()
  await act(async () => selectedInstruction.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: root })))
  expect(document.activeElement).toBe(selectedInstruction)
  expect(preview()).toBe(selectedInstruction)
  await key(selectedInstruction, 'Escape')
  expect(document.activeElement).toBe(action)
  expect(preview()).toBeNull()
  await act(async () => fork.focus())
  expect(preview()?.textContent).toBe(retry.instruction)
  await key(fork, 'ArrowRight')
  expect(document.activeElement).toBe(preview())
  await key(preview()!, 'ArrowLeft')
  expect(document.activeElement).toBe(fork)
  expect(preview()).toBeNull()
  expect(onDerived).not.toHaveBeenCalled()
})

it('opens narrow reading only through explicit preview and preserves the original action and scroll', async () => {
  menuAt(40, 410)
  useAppStore.setState({ config: { ...useAppStore.getState().config!, agentDerivedActions: { actions: [review] } } })
  const onDerived = vi.fn()
  const root = await mount({ onDerived })
  const action = root.querySelector<HTMLElement>('[data-derived-action="review"]')!
  const preview = () => root.querySelector<HTMLElement>('[aria-label="Full instruction"]')!
  root.scrollTop = 48
  await act(async () => action.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })))
  await act(async () => action.focus())
  expect(preview()).toBeNull()
  await key(action, 'ArrowRight')
  expect(document.activeElement).toBe(preview())
  expect(preview().textContent).toBe(review.instruction)
  expect(preview().closest('.derive-panel__preview')?.getAttribute('data-derive-presentation')).toBe('compact')
  expect(root.scrollTop).toBe(48)
  const documentEscape = vi.fn()
  document.addEventListener('keydown', documentEscape, { capture: true, once: true })
  try {
    await key(preview(), 'Escape')
    expect(documentEscape).not.toHaveBeenCalled()
  } finally {
    document.removeEventListener('keydown', documentEscape, true)
  }
  expect(document.activeElement).toBe(action)
  expect(root.scrollTop).toBe(48)
  expect(preview()).toBeNull()

  const touchPreview = root.querySelector<HTMLButtonElement>('[aria-label="Preview · Review this work"]')!
  await act(async () => touchPreview.click())
  expect(document.activeElement).toBe(preview())
  expect(preview().textContent).toBe(review.instruction)
  expect(touchPreview.getAttribute('aria-expanded')).toBe('true')
  await key(preview(), 'ArrowLeft')
  expect(document.activeElement).toBe(touchPreview)
  expect(root.scrollTop).toBe(48)
  expect(preview()).toBeNull()
  expect(onDerived).not.toHaveBeenCalled()
})

it('keeps the exact Fork availability reason in its preview', async () => {
  useAppStore.setState({ config: { ...useAppStore.getState().config!, agentDerivedActions: {} } })
  const reason = 'The original native conversation has not been observed.'
  const root = await mount({ extensions: { controls: { reason, control: <Menu.Item aria-disabled="true" data-derive-trigger="">Fork current conversation…</Menu.Item> } } })
  const fork = root.querySelector<HTMLElement>('[aria-disabled="true"]')!
  expect(root.textContent).not.toContain(reason)
  await act(async () => fork.focus())
  await key(fork, 'ArrowRight')
  expect(root.querySelector('.derive-panel__actions')?.textContent).not.toContain(reason)
  expect(root.querySelector('[aria-label="Action preview"] [role="region"]')?.textContent).toBe(reason)
})

it('a read-only view shows no custom action and keeps official visibility', async () => {
  useAppStore.setState({ config: { ...useAppStore.getState().config!, agentDerivedActions: { actions: [review] } } })
  const root = await mount({ readOnly: true, onDerived: vi.fn(), onCustomize: vi.fn() })
  expect(root.querySelector('[data-derived-action="review"]')).toBeNull()
  expect(root.querySelector('[data-derived-customize]')).toBeNull()
  expect(root.querySelector('[role="group"][aria-label="Session lifecycle"]')).toBeNull()
})

it('replaces the reading pane with one editor and returns to the exact instruction without submitting', async () => {
  useAppStore.setState({ config: { ...useAppStore.getState().config!, agentDerivedActions: { actions: [review] } } })
  const onDerived = vi.fn()
  const root = await mount({ onDerived })
  const action = root.querySelector<HTMLElement>('[data-derived-action="review"]')!
  const reading = () => root.querySelector<HTMLElement>('[aria-label="Full instruction"]')
  const button = (label: string) => [...root.querySelectorAll('button')].find(element => element.textContent === label)!
  await act(async () => action.focus())
  await key(action, 'ArrowRight')
  for (const exit of ['Escape', 'Cancel', 'Use edits']) {
    await act(async () => button('Edit instruction').click())
    const editor = root.querySelector<HTMLTextAreaElement>('[aria-label="Instruction for this run"]')!
    expect(document.activeElement).toBe(editor)
    expect(editor.value).toBe(review.instruction)
    expect(reading()).toBeNull()
    expect(root.querySelector<HTMLButtonElement>('[aria-label="Preview · Take over"]')!.disabled).toBe(true)
    if (exit === 'Escape') {
      await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    } else {
      await act(async () => button(exit).click())
    }
    expect(document.activeElement).toBe(reading())
    expect(reading()!.textContent).toBe(review.instruction)
    expect(onDerived).not.toHaveBeenCalled()
  }
})

// @vitest-environment happy-dom
import { act, useLayoutEffect, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ComposerHost, ComposerSource, ComposerSurface, useComposerConnection } from '../src/components/ComposerHost'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform'

const actions = { disabled: false, placeholder: 'Write a message' }
const target = { ownerKey: 'draft', sourceKey: 'same exact source' }
const platform: ClientUiPlatform = { copyText: async () => true, overlayContainer: () => document.body,
  bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
let container: HTMLElement, root: Root

async function render(children: ReactNode) {
  await act(async () => root.render(<ClientUiProvider platform={platform}>{children}</ClientUiProvider>))
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('reflects edits from the owning Host above its existing editor without another publication', async () => {
  const onChange = vi.fn()
  const source = <ComposerSource {...target} {...actions} aboveInput={draft => <output>{draft}</output>} />
  const show = (value: string) => render(<ComposerHost {...target} value={value} onChange={onChange} active unbound={actions}>
    {source}<ComposerSurface />
  </ComposerHost>)
  await show('First')
  const editor = container.querySelector('[contenteditable=true]')
  expect(editor).toBeTruthy()
  expect(container.querySelector('output')?.textContent).toBe('First')
  await show('First\nSecond')
  expect(container.querySelector('output')?.textContent).toBe('First\nSecond')
  expect(container.querySelector('[contenteditable=true]')).toBe(editor)
  expect(onChange).not.toHaveBeenCalled()
})

it('selects capabilities within each exact Host and sees a replacement source become ready', async () => {
  const consumeA = vi.fn(), consumeB = vi.fn()
  const commandA = vi.fn(() => true), commandB = vi.fn(() => true)
  function renderHosts(readyA: boolean, activeB: boolean, sourceVersion: number) {
    return render(<>
      <ComposerHost {...target} value="" onChange={() => {}} active unbound={actions} consumeSelectedSubmit={consumeA}>
        <ComposerSource key={sourceVersion} {...target} {...actions} submitFrozen={readyA ? commandA : undefined} />
      </ComposerHost>
      <ComposerHost {...target} value="" onChange={() => {}} active={activeB} unbound={actions} consumeSelectedSubmit={consumeB}>
        <ComposerSource {...target} {...actions} submitFrozen={commandB} />
      </ComposerHost>
    </>)
  }

  await renderHosts(false, false, 1)
  expect(consumeA).not.toHaveBeenCalled()
  expect(consumeB).not.toHaveBeenCalled()

  await renderHosts(true, false, 1)
  expect(consumeA.mock.calls).toEqual([[commandA]])
  expect(consumeB).not.toHaveBeenCalled()

  await renderHosts(false, true, 2)
  expect(consumeA.mock.calls).toEqual([[commandA]])
  expect(consumeB.mock.calls).toEqual([[commandB]])
})

it('withdraws a ready command replaced on the same lease before the owner can consume it', async () => {
  const consume = vi.fn(), stale = vi.fn(() => true), fresh = vi.fn(() => true)

  function Publish() {
    const connection = useComposerConnection()!
    useLayoutEffect(() => {
      const lease = connection.claim(target.ownerKey, target.sourceKey, {})!
      function ReplaceBeforeConsumption() {
        useLayoutEffect(() => { connection.publish(lease, actions) }, [])
        return null
      }
      connection.publish(lease, { ...actions, aboveInput: <ReplaceBeforeConsumption /> }, stale)
      return () => connection.release(lease)
    }, [connection])
    return null
  }

  await render(<ComposerHost {...target} value="" onChange={() => {}} active unbound={actions} consumeSelectedSubmit={consume}>
    <Publish /><ComposerSurface />
  </ComposerHost>)
  expect(consume).not.toHaveBeenCalled()

  await render(<ComposerHost {...target} value="" onChange={() => {}} active unbound={actions} consumeSelectedSubmit={consume}>
    <ComposerSource {...target} {...actions} submitFrozen={fresh} /><ComposerSurface />
  </ComposerHost>)
  expect(consume.mock.calls).toEqual([[fresh]])
})

it('reconnects the visible exact Source after an overlapping presentation releases it', async () => {
  const consume = vi.fn(), original = vi.fn(() => true), replacement = vi.fn(() => true)
  const mount = (first: boolean, second: boolean) => render(<ComposerHost {...target} value="Original draft" onChange={() => {}} active
    unbound={{ ...actions, placeholder: 'Waiting for the original source' }} consumeSelectedSubmit={consume}>
    {first ? <ComposerSource key="original" {...target} {...actions} submitFrozen={original} /> : null}
    {second ? <ComposerSource key="replacement" {...target} {...actions} submitFrozen={replacement} /> : null}
    <ComposerSurface />
  </ComposerHost>)

  await mount(true, false)
  const editor = container.querySelector('[contenteditable]')
  expect(editor?.textContent).toBe('Original draft')
  await mount(true, true)
  expect(consume.mock.calls.some(([command]) => command === replacement)).toBe(false)
  consume.mockClear()

  await mount(false, true)
  expect(consume.mock.calls).toEqual([[replacement]])
  expect(container.querySelector('[contenteditable]')).toBe(editor)
  expect(editor?.textContent).toBe('Original draft')
})

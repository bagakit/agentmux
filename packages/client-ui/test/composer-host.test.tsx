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

// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { bindDesktopComposerFocus } from '../src/renderer/src/components/DesktopClientUiProvider'
import { createWorkbenchHostPlacement } from '../src/renderer/src/lib/workbench-host-placement'
import { observeTerminalAssociation } from '../src/renderer/src/lib/use-observed-app-store'
import * as store from '../src/renderer/src/store'

const { useAppStore } = store
const initial = useAppStore.getState()
const disposals: Array<() => void> = []
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose()
  document.body.replaceChildren()
  useAppStore.setState(initial, true)
  vi.restoreAllMocks()
})

function editor(regionId: string): { region: HTMLElement; input: HTMLInputElement } {
  const region = document.createElement('section')
  region.dataset.workbenchRegionId = regionId
  const input = document.createElement('input')
  region.append(input)
  document.body.append(region)
  vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 28))
  return { region, input }
}

it('retains an exact pending caret intent until its own visible editor accepts focus', async () => {
  useAppStore.setState({ regionCaretFocus: null })
  const { region, input } = editor('composer-region')
  const focus = vi.fn(() => { input.focus(); return document.activeElement === input })
  const dispose = bindDesktopComposerFocus(input, focus)
  disposals.push(dispose)
  useAppStore.setState({ regionCaretFocus: { regionId: 'another-region', nonce: 71 } })
  await Promise.resolve()
  expect(focus).not.toHaveBeenCalled()
  region.setAttribute('inert', '')
  useAppStore.setState({ regionCaretFocus: { regionId: 'composer-region', nonce: 72 } })
  await Promise.resolve()
  expect(focus).not.toHaveBeenCalled()
  expect(useAppStore.getState().regionCaretFocus).toEqual({ regionId: 'composer-region', nonce: 72 })
  region.removeAttribute('inert')
  await vi.waitFor(() => expect(document.activeElement).toBe(input))
  expect(focus).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().regionCaretFocus).toBeNull()
  useAppStore.setState({ error: 'Unrelated service notice' })
  expect(focus).toHaveBeenCalledTimes(1)
  dispose()
  useAppStore.setState({ regionCaretFocus: { regionId: 'composer-region', nonce: 73 } })
  await Promise.resolve()
  expect(focus).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().regionCaretFocus).toEqual({ regionId: 'composer-region', nonce: 73 })
})

it('keeps a Terminal input intent with its Terminal owner', async () => {
  const { region, input } = editor('terminal-region')
  region.dataset.inputSurface = 'terminal'
  useAppStore.setState({ regionCaretFocus: { regionId: 'terminal-region', nonce: 81 } })
  const focus = vi.fn(() => true)
  disposals.push(bindDesktopComposerFocus(input, focus))
  await Promise.resolve()
  expect(focus).not.toHaveBeenCalled()
  expect(useAppStore.getState().regionCaretFocus).toEqual({ regionId: 'terminal-region', nonce: 81 })
})

it('honors a pending intent when its retained host first receives a Region and later reattaches', async () => {
  const { region, input } = editor('delayed')
  const host = document.createElement('div')
  const commit = createWorkbenchHostPlacement(host)
  host.append(input)
  const focus = vi.fn(() => { input.focus(); return document.activeElement === input })
  useAppStore.setState({ regionCaretFocus: { regionId: 'delayed', nonce: 82 } })
  disposals.push(bindDesktopComposerFocus(input, focus))
  await Promise.resolve()
  expect(focus).not.toHaveBeenCalled()
  region.append(host)
  commit(region)
  await Promise.resolve()
  expect(focus).toHaveBeenCalledTimes(1)
  input.blur()
  host.remove()
  commit(null)
  useAppStore.setState({ regionCaretFocus: { regionId: 'delayed', nonce: 83 } })
  await Promise.resolve()
  expect(focus).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().regionCaretFocus?.nonce).toBe(83)
  region.append(host)
  commit(region)
  await Promise.resolve()
  expect(focus).toHaveBeenCalledTimes(2)
  expect(useAppStore.getState().regionCaretFocus).toBeNull()
})

it('reads the current Goal graph only during each association lifetime while an editor stays mounted', async () => {
  const graph = vi.spyOn(store, 'currentCoreSpatialGraph')
  const { input } = editor('retained')
  disposals.push(bindDesktopComposerFocus(input, () => false))
  await Promise.resolve()
  for (const nonce of [84, 85]) {
    useAppStore.setState({ regionCaretFocus: { regionId: 'outside', nonce } })
    expect(graph).not.toHaveBeenCalled()
    const release = observeTerminalAssociation('linked-session', () => {})
    try {
      expect(graph).toHaveBeenCalledTimes(1)
      graph.mockClear()
      useAppStore.setState({ regionCaretFocus: null })
      expect(graph).toHaveBeenCalledTimes(1)
      graph.mockClear()
    } finally { release() }
  }
})

it.each([1, 8])('keeps focus on the current Region after a move past %i unrelated hidden editors', async count => {
  const reads = vi.spyOn(useAppStore, 'getState')
  async function unrelatedIntent(nonce: number) {
    reads.mockClear()
    useAppStore.setState({ regionCaretFocus: { regionId: 'outside', nonce } })
    await Promise.resolve()
    return reads.mock.calls.length
  }
  const baseline = await unrelatedIntent(86)
  const hidden = Array.from({ length: count }, (_, index) => {
    const { region, input } = editor(`other-${index}`)
    region.setAttribute('inert', '')
    disposals.push(bindDesktopComposerFocus(input, () => { throw new Error('Unrelated editor took focus') }))
    return vi.spyOn(input, 'closest')
  })
  await Promise.resolve()
  expect(await unrelatedIntent(87)).toBe(baseline)
  const { region, input } = editor('moving')
  input.remove()
  const focus = vi.fn(() => { input.focus(); return document.activeElement === input })
  disposals.push(bindDesktopComposerFocus(input, focus))
  await Promise.resolve()
  region.setAttribute('inert', '')
  region.append(input)
  useAppStore.setState({ regionCaretFocus: { regionId: 'moving', nonce: 90 } })
  await Promise.resolve()
  expect(focus).not.toHaveBeenCalled()
  const destination = document.createElement('main')
  document.body.append(destination)
  destination.append(region)
  region.removeAttribute('inert')
  await vi.waitFor(() => expect(document.activeElement).toBe(input))
  expect(focus).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().regionCaretFocus).toBeNull()
  useAppStore.setState({ regionCaretFocus: { regionId: 'moving', nonce: 91 } })
  useAppStore.setState({ regionCaretFocus: { regionId: 'replaced', nonce: 92 } })
  await Promise.resolve()
  expect(focus).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().regionCaretFocus?.nonce).toBe(92)
  for (const lookup of hidden) expect(lookup).not.toHaveBeenCalled()
})

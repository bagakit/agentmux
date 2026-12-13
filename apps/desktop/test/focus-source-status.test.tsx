// @vitest-environment happy-dom
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FocusSourceStatus } from '../src/renderer/src/components/FocusSourceStatus'
import type { FocusSourceIssue } from '../src/renderer/src/lib/use-focus-sources'
import { meshSpaceSourceId } from '../src/shared/mesh-space-source'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'

let root: Root, container: HTMLDivElement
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

const runtimeId = 'device-runtime'
const hostId = meshSpaceSourceId({ domain: 'bagakit-farm', peerId: 'peer', runtimeId, serverId: 'server', daemonPublicKeyB64: 'daemon-key' })
const message = 'The original signed group endpoint is not yet confirmed.'
function issue(label: string, options: Partial<FocusSourceIssue> = {}): FocusSourceIssue {
  return { key: label, label, hostId, host: hostId, reference: { runtimeId, spaceId: 'id-' + label },
    message, reading: false, refresh: vi.fn(), ...options }
}
async function show(locationIssues: FocusSourceIssue[]) {
  await act(async () => root.render(createElement(FocusSourceStatus, {
    catalogue: { sources: [], loading: false, error: null, readError: null, warnings: [], completedReads: 1,
      refresh: vi.fn(), acceptDeletion: vi.fn(), available: true },
    laneErrors: [], laneReads: 0, onRetryLanes: vi.fn(), visible: true, locationIssues
  })))
  return Array.from(container.querySelectorAll<HTMLElement>('[aria-label="Agent locations"] .focus-source-status__entry'))
}

it('summarizes affected projects once and only checks the available readers on that device', async () => {
  const locations = [issue('Recall'), issue('studio', { reading: true }), issue('code'), issue('tools')]
  const rows = await show(locations)
  expect(rows).toHaveLength(1)
  const row = rows[0]!
  const details = row.querySelector('details')!
  expect(details.open).toBe(false)
  const preview = row.cloneNode(true) as HTMLElement
  preview.querySelector('details')!.remove()
  for (const word of ['Mesh device', 'Recall', 'studio', 'code', '+1 more']) expect(preview.textContent).toContain(word)
  for (const id of [message, hostId, 'mesh-space:', runtimeId, 'id-Recall']) expect(preview.textContent).not.toContain(id)
  expect(container.textContent).toContain('4 locations are unconfirmed')
  await act(async () => previewRetry(row).click())
  expect(locations.map(item => vi.mocked(item.refresh).mock.calls.length)).toEqual([1, 0, 1, 1])
  await act(async () => details.querySelector('summary')!.click())
  expect(details.open).toBe(true)
  expect(details.textContent?.split(message)).toHaveLength(2)
  for (const id of [hostId, runtimeId, 'id-tools']) expect(details.textContent).toContain(id)
  expect(details.querySelector<HTMLButtonElement>('[aria-label="Check studio"]')!.disabled).toBe(true)
  await act(async () => details.querySelector<HTMLButtonElement>('[aria-label="Check tools"]')!.click())
  expect(locations.map(item => vi.mocked(item.refresh).mock.calls.length)).toEqual([1, 0, 1, 2])
})

function previewRetry(row: HTMLElement) {
  return row.querySelector<HTMLButtonElement>('.focus-source-status__actions button')!
}

it('keeps namesakes isolated by route, Runtime, diagnostic and route-only lookup', async () => {
  const host = 'Studio Mac'
  const locations = [
    issue('one', { host }),
    issue('two', { host, hostId: 'distinct-route' }),
    issue('three', { host, reference: { runtimeId: 'distinct-runtime', spaceId: 'id-three' } }),
    issue('four', { host, message: 'The original read timed out.', reading: true }),
    issue('five', { host })
  ]
  delete locations[4]!.reference
  const rows = await show(locations)
  expect(rows).toHaveLength(5)
  for (const row of rows) expect(row.querySelector('strong')?.textContent).toBe(host)
  expect(previewRetry(rows[3]!).disabled).toBe(true)
  await act(async () => previewRetry(rows[0]!).click())
  expect(locations.map(item => vi.mocked(item.refresh).mock.calls.length)).toEqual([1, 0, 0, 0, 0])
})

it('keeps the notice open when its nested source details collapse', async () => {
  const [row] = await show([issue('Recall')])
  const panel = row!.closest('[popover]')!
  const trigger = container.querySelector('.service-disclosure__trigger')!
  const toggle = (element: Element, newState: 'open' | 'closed') => {
    const event = new Event('toggle')
    Object.defineProperty(event, 'newState', { value: newState })
    element.dispatchEvent(event)
  }
  await act(async () => toggle(panel, 'open'))
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  await act(async () => toggle(row!.querySelector('details')!, 'closed'))
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
})

// @vitest-environment happy-dom
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StorageGroup, StorageObservation, StorageSnapshot } from '../src/shared/storage-observation'
import { PerformanceOverview } from '../src/renderer/src/components/performance/PerformanceOverview'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const MiB = 1024 ** 2
const group = (id: string, size: number, logical: number, shared = 0): StorageGroup => ({
  id, label: id, bytes: size * MiB, allocatedBytes: (size + shared) * MiB, sharedBytes: shared * MiB,
  logicalBytes: logical * MiB, files: size > 0 ? 6 : 0, fallbackBytes: 0, complete: true
})
const latest: StorageSnapshot = {
  ...group('total', 896, 2560, 128), files: 12, fallbackBytes: MiB, observedAt: fixtureEpoch(20461, 43200),
  groups: [group('Cache', 128, 2048, 128), group('Sessions', 768, 512), group('Empty', 0, 0)]
}
const previous: StorageSnapshot = {
  ...group('total', 768, 2048, 128), files: 12, observedAt: latest.observedAt - 60000,
  groups: [group('Sessions', 512, 512), group('Cache', 256, 1536, 128)]
}
const idle: StorageObservation = { latest, previous, scanning: false, scannedFiles: 12, error: null }
const scanning = { ...idle, scanning: true, scannedFiles: 145 }
const original = api.performance.storage
const read = vi.fn<typeof api.performance.storage>()
const tab = (id: string) => dom.click(`[data-performance-section-tab="${id}"]`)
const refresh = '.performance-storage-heading button'
const panel = () => dom.container.querySelector<HTMLElement>('[data-performance-section=storage]')!
const cells = () => Array.from(panel().querySelectorAll('tbody tr'), row =>
  Array.from(row.children, cell => cell.textContent))
const render = () => dom.render(<PerformanceOverview snapshot={null} close={() => {}} onViewScript={() => {}} onConfigure={() => {}} />)
const tick = async (ms = 1000) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  vi.useFakeTimers()
  read.mockReset()
  api.performance.storage = read
})
afterEach(() => {
  vi.useRealTimers()
  api.performance.storage = original
})

it('reads only the visible storage tab, starts one missing scan and stops polling when hidden or finished', async () => {
  const empty = { ...idle, latest: null, previous: null, scannedFiles: 0 }
  read.mockResolvedValueOnce(empty).mockResolvedValueOnce({ ...empty, scanning: true, scannedFiles: 27 })
    .mockResolvedValueOnce({ ...empty, scanning: true, scannedFiles: 80 }).mockResolvedValue(idle)
  await render()
  await tick(2000)
  expect(read).not.toHaveBeenCalled()
  await tab('storage')
  expect(panel().hidden).toBe(false)
  expect(read.mock.calls).toEqual([['read'], ['refresh']])
  expect(panel().querySelector('[role=status]')?.textContent).toContain('27 files checked')
  expect(panel().querySelector<HTMLButtonElement>(refresh)?.disabled).toBe(true)
  expect(panel().querySelector('.performance-storage-total')).toBeNull()
  await tick()
  expect(panel().textContent).toContain('80 files checked')
  await tab('overview')
  await tick(3000)
  expect(read.mock.calls).toEqual([['read'], ['refresh'], ['read']])
  await tab('storage')
  await tick(3000)
  expect(read.mock.calls).toEqual([['read'], ['refresh'], ['read'], ['read']])
  expect(panel().querySelector('.performance-storage-total')?.textContent).toContain('896.0 MiB')
})

it('uses the measured total, orders by physical estimate, and compares matching groups only across complete snapshots', async () => {
  read.mockResolvedValueOnce(idle).mockResolvedValueOnce(scanning).mockResolvedValueOnce({ ...idle,
    latest: { ...latest, complete: false, groups: [...latest.groups, { ...group('Unread', 0, 0), complete: false }] }
  }).mockResolvedValueOnce({ ...idle, previous: { ...previous, complete: false } })
  await render()
  await tab('storage')
  expect(read.mock.calls).toEqual([['read']])
  expect(panel().querySelector('.performance-storage-total')?.textContent).toContain('+128.0 MiB')
  expect(panel().querySelector('.performance-storage-metadata time')?.getAttribute('datetime')).toBe(new Date(latest.observedAt).toISOString())
  expect(panel().querySelector('.performance-storage-totals')?.textContent).toContain('2.5 GiB')
  expect(panel().querySelector('.performance-storage-totals')?.textContent).toContain('128.0 MiB')
  expect(cells()).toEqual([
    ['Sessions', '768.0 MiB', 'Logical 512.0 MiB', 'Shared 0 B', 'Change +256.0 MiB'],
    ['Cache', '128.0 MiB', 'Logical 2.0 GiB', 'Shared 128.0 MiB', 'Change −128.0 MiB'],
    ['Empty', '0 B', 'Logical 0 B', 'Shared 0 B', 'Change —']
  ])
  await dom.click(refresh)
  expect(read.mock.calls.at(-1)).toEqual(['refresh'])
  expect(panel().textContent).toContain('145 files checked')
  expect(cells()[0]?.[1]).toBe('768.0 MiB')
  await tick()
  expect(panel().textContent).toContain('Partial coverage')
  expect(cells().at(-1)).toEqual(['UnreadUnknown', '—', 'Logical —', 'Shared —'])
  expect(panel().textContent).not.toContain('+128.0 MiB')
  expect(panel().textContent).not.toContain('Change')
  await dom.click(refresh)
  expect(panel().textContent).not.toContain('Partial coverage')
  expect(panel().textContent).not.toContain('+128.0 MiB')
  expect(panel().textContent).not.toContain('Change')
})

it('keeps the last measurement during a failed poll and retries only on explicit refresh', async () => {
  read.mockResolvedValueOnce(scanning).mockRejectedValueOnce(Error('Scanner disconnected'))
    .mockResolvedValueOnce({ ...idle, latest: null, previous: null, error: 'Location unavailable' }).mockResolvedValueOnce(idle)
  await render()
  await tab('storage')
  await tick(4000)
  expect(read.mock.calls).toEqual([['read'], ['read']])
  expect(panel().textContent).toContain('Scanner disconnected')
  expect(panel().textContent).toContain('896.0 MiB')
  expect(panel().querySelector<HTMLButtonElement>(refresh)?.disabled).toBe(false)
  await dom.click(refresh)
  expect(read.mock.calls.at(-1)).toEqual(['refresh'])
  expect(panel().textContent).not.toContain('Scanner disconnected')
  expect(panel().textContent).toContain('Location unavailable')
  expect(panel().textContent).toContain('896.0 MiB')
  await dom.click(refresh)
  expect(panel().textContent).not.toContain('Location unavailable')
})

it('ignores a late empty response after leaving and does not retry a prior scan error on entry', async () => {
  const empty = { ...idle, latest: null, previous: null }
  const pending = Promise.withResolvers<StorageObservation>()
  read.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ...empty, error: 'Unavailable' })
  await render()
  await tab('storage')
  await tab('overview')
  await tab('storage')
  await act(async () => pending.resolve(empty))
  await tick(3000)
  expect(read.mock.calls).toEqual([['read'], ['read']])
  expect(panel().textContent).toContain('Unavailable')
  expect(panel().querySelector('.performance-storage-total')).toBeNull()
})

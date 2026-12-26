import { beforeEach, expect, it, vi } from 'vitest'
import type { HumanSource } from '@agentmux/core'
import {
  applySourceTiming, type ListedSource, type TimingOutcome, type TimingTarget
} from '../src/renderer/src/components/settings/context/source-timing-batch'

const call = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/lib/api', () => ({ api: { userContext: { call } } }))
beforeEach(() => { call.mockReset() })

const source = { adapterId: 'chat', accountId: 'first', channelId: 'team' }
const other = { ...source, accountId: 'second' }
const initial: ListedSource = {
  source, displayName: 'Planning', enabled: true, retention: 'full', revision: 'seen',
  more: true, issue: null, collectedAt: null, coverage: 'partial', range: { from: 1, to: 2 },
  capabilities: ['history', 'on-demand', 'scheduled-history']
}
const lookup = { source, includeCheckStatus: true, includeCapabilities: true, acceptCapabilities: ['scheduled-history', 'media-archive'] }
const enable = { source, enabled: true, retention: 'full', continuous: true, expectedRevision: 'seen' }
const saved = { ...initial, revision: 'saved', continuous: true }

async function apply(entries: TimingTarget[], automatic = true) {
  const results: TimingOutcome[] = []
  const commits: [ListedSource, HumanSource][] = []
  await applySourceTiming(entries, automatic, (before, after) => commits.push([before, after]), result => results.push(result))
  return { results, commits }
}

it('uses the observed revision, omits name and progress changes, and isolates a conflict on the same channel in another account', async () => {
  const current = { ...initial, source: other, retention: 'metadata' as const, revision: 'earlier' }
  const conflict = { source: other, current }
  const healthy = { source, current: initial }
  call.mockRejectedValueOnce(new Error('Revision changed')).mockResolvedValueOnce(saved)
  const { commits, results } = await apply([conflict, healthy])
  expect(call.mock.calls).toEqual([
    ['context.source', { ...enable, source: other, expectedRevision: 'earlier', retention: 'metadata' }],
    ['context.source', enable]
  ])
  expect(commits).toEqual([[initial, saved]])
  expect(results).toHaveLength(2)
  expect(results).toContainEqual({ target: conflict, state: 'failed', detail: expect.stringContaining('Revision changed') })
  expect(results).toContainEqual({ target: healthy, state: 'changed' })
})

it('reads only the original object on explicit retry and reports an already-applied change without replaying it', async () => {
  const target = { source, displayName: 'Planning' }
  call.mockRejectedValueOnce(new Error('Receipt lost')).mockResolvedValueOnce({ sources: [saved] })
  const first = await apply([{ ...target, current: initial }])
  expect(first.commits).toEqual([])
  expect(first.results[0]).toMatchObject({ state: 'failed', detail: expect.stringContaining('Receipt lost') })
  const retry = await apply([target])
  expect(retry).toEqual({ commits: [], results: [{ target, state: 'unchanged', observed: saved }] })
  expect(call.mock.calls).toEqual([['context.source', enable], ['context.sources', lookup]])
})

it('allows turning off existing automatic checks after an old Host rejects capability discovery, without allowing opt-in', async () => {
  const old = { ...saved, capabilities: undefined }
  const manual = { ...old, continuous: undefined, revision: 'manual' }
  const unsupported = { code: 'INVALID_CONTROL_REQUEST' }
  call.mockRejectedValueOnce(unsupported).mockRejectedValueOnce(unsupported).mockResolvedValueOnce({ sources: [old] }).mockResolvedValueOnce(manual)
    .mockRejectedValueOnce(unsupported).mockRejectedValueOnce(unsupported).mockResolvedValueOnce({ sources: [manual] })
  const target = { source }
  const off = await apply([target], false)
  expect(off).toEqual({ commits: [[old, manual]], results: [{ target, state: 'changed' }] })
  const on = await apply([target])
  expect(on).toEqual({ commits: [], results: [{ target, state: 'skipped', observed: manual, detail: expect.stringMatching(/not confirmed/) }] })
  const { includeCheckStatus: _, ...previous } = lookup
  const reads = [['context.sources', lookup], ['context.sources', previous], ['context.sources', { source }]]
  expect(call.mock.calls).toEqual([...reads, ['context.source', { ...enable, continuous: false, expectedRevision: 'saved' }], ...reads])
})

it('does not write after a mismatched or missing observation, or repeat a failed read against the directory', async () => {
  const unknown = { source }
  const wrong = { source, current: { ...initial, source: other } }
  call.mockResolvedValueOnce({ sources: [{ ...initial, source: other }] })
    .mockResolvedValueOnce({ sources: [] }).mockRejectedValueOnce(new Error('Read failed'))
  for (const target of [wrong, unknown, unknown, unknown]) {
    const result = await apply([target])
    expect(result).toEqual({ commits: [], results: [{ target, state: 'failed', detail: expect.any(String) }] })
  }
  expect(call.mock.calls).toEqual(Array(3).fill(['context.sources', lookup]))
})

it.each([
  ['another account', { source: other }],
  ['another adapter', { source: { ...source, adapterId: 'alternate' } }],
  ['another conversation', { source: { ...source, channelId: 'unrelated' } }],
  ['a paused source', { enabled: false }],
  ['another retention policy', { retention: 'metadata' }],
  ['another timing', { continuous: false }]
])('does not confirm a receipt for %s', async (_, mismatch) => {
  const target = { source, current: initial }
  call.mockResolvedValueOnce({ ...saved, ...mismatch })
  const result = await apply([target])
  expect(result).toEqual({ commits: [], results: [{ target, state: 'failed', detail: expect.any(String) }] })
  expect(call.mock.calls).toEqual([['context.source', enable]])
})

it('skips paused, busy and on-demand only sources without reading or writing', async () => {
  const manual = { ...source, channelId: 'manual' }
  const targets: TimingTarget[] = [
    { source, current: { ...initial, enabled: false } },
    { source: other, busy: true },
    { source: manual, current: { ...initial, source: manual, capabilities: ['history', 'on-demand'] } }
  ]
  const { results, commits } = await apply(targets)
  expect(results).toHaveLength(3)
  for (const target of targets) expect(results).toContainEqual(expect.objectContaining({ target, state: 'skipped', detail: expect.any(String) }))
  expect(commits).toEqual([])
  expect(call.mock.calls).toEqual([])
})

it('checks a selection larger than a page once per missing source with bounded concurrency', async () => {
  const targets = Array.from({ length: 51 }, (_, index) => ({ source: { ...source, channelId: String(index) } }))
  let inFlight = 0
  let peak = 0
  call.mockImplementation(async (_, input: TimingTarget) => {
    peak = Math.max(peak, ++inFlight)
    await Promise.resolve()
    inFlight--
    return { sources: [{ ...saved, source: input.source }] }
  })
  const { results, commits } = await apply(targets)
  expect(peak).toBe(4)
  expect(commits).toEqual([])
  expect(call.mock.calls).toHaveLength(targets.length)
  expect(call.mock.calls).toEqual(expect.arrayContaining(targets.map(({ source }) => ['context.sources', { ...lookup, source }])))
  expect(results.map(result => result.state)).toEqual(Array(targets.length).fill('unchanged'))
})

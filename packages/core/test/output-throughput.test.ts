import { expect, it } from 'vitest'
import { AGENT_OBSERVATION_TOOL_ID, OUTPUT_WINDOW_MS, outputThroughput, parseMachineOutput } from '../src/output-throughput.js'
import { parseToolkitResult, parseToolkitSnapshot } from '../src/toolkit.js'

const now = OUTPUT_WINDOW_MS * 2
const at = (delay: number, source: string, outputTokens: number) => ({ source, at: now - delay, outputTokens })
const sample = outputThroughput([at(0, 'local', 400), at(10000, 'local', 200),
  at(OUTPUT_WINDOW_MS - 1, 'remote', 300), at(OUTPUT_WINDOW_MS, 'other', 50)], now, 3, ['codex'], false)
const snapshot = { schema: 'agentmux.toolkit.v1', kind: 'throughput', toolId: AGENT_OBSERVATION_TOOL_ID, observation: sample }

it('partitions the rolling output window once, including idle buckets and distinct active sources', () => {
  expect(sample).toMatchObject({ outputTokens: 900, activeSessions: 2, sources: 3, partial: false })
  expect(sample.samples).toHaveLength(30)
  expect(sample.samples.map(s => s.outputTokens).filter(Boolean)).toEqual([300, 200, 400])
  expect(sample.outputTokens * 1000 / sample.windowMs).toBe(3)
  expect(JSON.stringify(sample)).not.toContain('remote')
  expect(parseToolkitSnapshot(snapshot)).toEqual(snapshot)
})

it('isolates future timestamps and invalid counts and distinguishes missing evidence from observed zero', () => {
  const invalid = outputThroughput([at(-1, 'a', 100), at(2, 'a', -1), at(3, 'a', 3)], now, 1, [], false)
  expect(invalid).toMatchObject({ partial: true, outputTokens: 3 })
  expect(outputThroughput([], now, 0, [], true)).toMatchObject({ sources: 0, partial: true })
  expect(outputThroughput([at(1, 'a', 0)], now, 1, [], false)).toMatchObject({ sources: 1, activeSessions: 0, outputTokens: 0 })
})

it('rejects inconsistent windows, extra native details and attempts to report a read-only sample as a Run', () => {
  for (const change of [{ outputTokens: 901 }, { sources: 1 }, { transcript: 'body' },
    { samples: sample.samples.slice(1) }, { samples: sample.samples.toReversed() }]) {
    expect(() => parseMachineOutput({ ...sample, ...change })).toThrow()
  }
  expect(() => parseToolkitSnapshot({ ...snapshot, toolId: 'performance' })).toThrow()
  expect(() => parseToolkitResult('toolkit.run', { snapshot })).toThrow()
})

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

it('uses paired denominators for cache and server decode without sacrificing healthy counts', () => {
  const aggregate = outputThroughput([
    { ...at(0, 'a', 101), inputTokens: 40, cachedInputTokens: 40, generationMs: 2000 },
    { ...at(1, 'b', 301), inputTokens: 60, cachedInputTokens: 0, generationMs: 1000 },
    { ...at(2, 'c', 0), inputTokens: 900 },
    { ...at(3, 'd', 1), generationMs: 100, inputTokens: 20, cachedInputTokens: 21 },
    { ...at(4, 'e', 4), generationMs: Infinity, inputTokens: -1 }
  ], now, 5, ['codex', 'claude'], false)
  expect(parseMachineOutput(aggregate)).toMatchObject({
    reports: 5, outputTokens: 407, activeSessions: 5, partial: false,
    input: { tokens: 1020, reports: 4 }, cache: { readTokens: 40, inputTokens: 100, reports: 2 },
    decode: { intervals: 400, generationMs: 3000, reports: 2 }
  })
  for (const change of [
    { reports: 4 }, { input: { ...aggregate.input, reports: 6 } },
    { cache: { ...aggregate.cache, readTokens: 101 } }, { cache: { ...aggregate.cache, reports: 4 } },
    { decode: { ...aggregate.decode, responseId: 'private' } }, { decode: { ...aggregate.decode, intervals: 406 } },
    { decode: { ...aggregate.decode, generationMs: 0 } }
  ]) expect(() => parseMachineOutput({ ...aggregate, ...change })).toThrow()
})

it('keeps known zero inputs distinct from a missing denominator', () => {
  const idle = outputThroughput([{ ...at(0, 'only', 0), inputTokens: 0, cachedInputTokens: 0 }], now, 1, [], false)
  expect(parseMachineOutput(idle)).toMatchObject({ activeSessions: 0, input: { tokens: 0 }, cache: { inputTokens: 0 } })
  expect(idle.decode).toBeUndefined()
  expect(sample.input).toBeUndefined()
})

it('aligns measured input with output bins and rejects divergent totals and leaked fields', () => {
  const value = outputThroughput([
    { ...at(20000, 'a', 120), inputTokens: 0 }, at(10000, 'b', 70),
    { ...at(9999, 'a', 30), inputTokens: 40 }, { ...at(0, 'b', 10), inputTokens: 20 }
  ], now, 2, ['codex'], false)
  expect(parseMachineOutput(value).samples.slice(-3)).toEqual([
    { at: now - 20000, reports: 1, outputTokens: 120, input: { tokens: 0, reports: 1 } },
    { at: now - 10000, reports: 1, outputTokens: 70 },
    { at: now, reports: 2, outputTokens: 40, input: { tokens: 60, reports: 2 } }
  ])
  const swapped = value.samples.with(-2, { ...value.samples.at(-2)!, reports: 2 })
    .with(-1, { ...value.samples.at(-1)!, reports: 1 })
  expect(() => parseMachineOutput({ ...value, samples: swapped })).toThrow()
  for (const input of [{ tokens: 60, reports: 1 }, { tokens: 59, reports: 2 }, { tokens: 60, reports: 2, source: 'private' }]) {
    const samples = value.samples.with(-1, { ...value.samples.at(-1)!, input })
    expect(() => parseMachineOutput({ ...value, samples })).toThrow()
  }
})

it('keeps v1 aggregate coverage and intermediate bucket inputs without inventing report counts', () => {
  const full = outputThroughput([
    { ...at(10000, 'a', 10), inputTokens: 0 },
    { ...at(0, 'a', 20), inputTokens: 50, cachedInputTokens: 25, generationMs: 200 }
  ], now, 1, ['fixture'], false)
  const original = full.samples.map(({ at, outputTokens }) => ({ at, outputTokens }))
  const intermediate = full.samples.map(({ reports: _, ...point }) => point)
  for (const samples of [original, intermediate]) {
    const value = { ...snapshot, observation: { ...full, samples } }
    expect(parseToolkitSnapshot(value)).toStrictEqual(value)
    expect(parseMachineOutput(value.observation).samples.at(-1)).not.toHaveProperty('reports')
  }

  const last = original.at(-1)!
  const replaceLast = (change: object) => original.with(-1, { ...last, ...change })
  for (const samples of [
    replaceLast({ outputTokens: 19 }),
    replaceLast({ at: last.at - 1 }),
    replaceLast({ outputTokens: -1 }),
    replaceLast({ source: 'private' }),
    original.with(-1, full.samples.at(-1)!),
    full.samples.with(0, { ...full.samples[0]!, reports: 1 }),
    intermediate.with(-2, original.at(-2)!),
    intermediate.with(-1, { ...last, input: { tokens: 51, reports: 1 } }),
    intermediate.with(-1, { ...last, input: { tokens: 50, reports: 1, ...{ source: 'private' } } }),
    replaceLast({ input: { tokens: 50, reports: 2 } }),
    full.samples.map(({ input: _, ...point }) => point)
  ]) {
    expect(() => parseToolkitSnapshot({ ...snapshot, observation: { ...full, samples } }))
      .toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
  expect(() => parseMachineOutput({ ...full, samples: original, reports: 1, input: { tokens: 50, reports: 1 } })).toThrow()
})

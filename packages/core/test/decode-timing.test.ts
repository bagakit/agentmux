import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decodeTimings, reportDecodeTiming } from '../src/decode-timing.js'
import { OUTPUT_WINDOW_MS } from '../src/output-throughput.js'
import { fixtureEpoch } from './helpers/fixture-values.js'

const first = 'a'.repeat(64), second = 'b'.repeat(64)
let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'decode-'))
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', root)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { force: true, recursive: true })
})

it('keeps lookup read-only and takes no dependency on an available writer or database', async () => {
  using absent = decodeTimings()
  expect(absent.get(first)).toBeUndefined()
  reportDecodeTiming(first, -1)
  reportDecodeTiming('raw', 23)
  expect(await readdir(root)).toEqual([])
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', join(root, 'missing'))
  reportDecodeTiming(first, 10)
  using reader = decodeTimings()
  expect(reader.get(first)).toBeUndefined()
})

it('rejects conflicting evidence without poisoning a different response and expires at the window edge', async () => {
  const now = fixtureEpoch(20000)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  reportDecodeTiming(first, 25)
  reportDecodeTiming(first, 25)
  reportDecodeTiming(second, 12.5)
  using reader = decodeTimings()
  expect(reader.get(first)).toBe(25)
  reportDecodeTiming(first, 26)
  reportDecodeTiming(first, 25)
  expect(reader.get(first)).toBeUndefined()
  expect(reader.get(second)).toBe(12.5)
  vi.mocked(Date.now).mockReturnValue(now + OUTPUT_WINDOW_MS)
  using expired = decodeTimings()
  expect(expired.get(second)).toBeUndefined()
  const files = await readdir(root)
  expect(files).toHaveLength(1)
  expect((await stat(join(root, files[0]!))).size).toBeLessThan(64 * 1024)
})

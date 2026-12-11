import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { parseMetricsObservation, type MetricsObservation, type MetricsSubscription } from '@agentmux/core/control'
import { fixturePath, fixturePsBirth, fixtureTime } from '../scripts/lib/fixture-values.mjs'
import { ProcessResourceSampler } from '../src/main/process-resource-sampler.js'
import { createResourceMetricsPort } from '../src/main/resource-usage-control.js'
import { parseProcessTable, rollUpSubtrees, USAGE_SAMPLE_INTERVAL_MS } from '../src/shared/process-usage.js'
import { RunToolSample } from '../src/shared/run-tools.js'

// Scene capture loads the unrelated provider registry. Fail if sampling ever starts a capture.
vi.mock('../src/main/performance-scene.js', () => ({
  readSceneResources() { throw new Error('Unexpected scene capture') }
}))
vi.mock('electron', () => ({ app: { getAppMetrics: () => [] } }))

const birth = fixturePsBirth()
const root = `100 1 10 1 ${birth} agent`
const row = (pid: number, ppid: number, rss: number, comm = 'node', start = birth) =>
  `${pid} ${ppid} ${rss} 0.5 ${start}    ${comm}`
const pack = 'npm exec @private-scope/probe-tool@1.2.3 --token hidden-value'
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0)) close()
  vi.useRealTimers()
})

function fixture() {
  vi.useFakeTimers()
  let now = fixtureTime(20_000)
  let table: string | Error = ''
  const read = vi.fn(async () => {
    if (table instanceof Error) throw table
    return table
  })
  const sampler = new ProcessResourceSampler(read, () => now, () => [], () => now)
  const port = createResourceMetricsPort({ sampler, currentWindow: () => null, now: () => now })
  cleanup.push(() => { port.dispose(); sampler.dispose() })
  let watch: MetricsSubscription | undefined
  const subscribe = (receive: (frame: MetricsObservation) => void) =>
    port.subscribe(receive, () => {}, new AbortController().signal)
  return {
    sampler, read,
    stop() { watch?.dispose(); watch = undefined },
    async sample(...lines: string[] | [Error]) {
      table = lines[0] instanceof Error ? lines[0] : lines.join('\n')
      if (!watch) {
        watch = await subscribe(() => {})
        await vi.advanceTimersByTimeAsync(0)
      } else {
        now += USAGE_SAMPLE_INTERVAL_MS
        await vi.advanceTimersByTimeAsync(USAGE_SAMPLE_INTERVAL_MS)
      }
      // The process read updates the shared cache without publishing another App frame.
      // A second real consumer sees this exact batch immediately, without a new ps.
      let latest!: MetricsObservation
      const peer = await subscribe(frame => { latest = frame })
      peer.dispose()
      return parseMetricsObservation(JSON.parse(JSON.stringify(latest)))
    }
  }
}

const groups = (frame: MetricsObservation) => frame.process.data![0]!.tools!.groups
const detached = (frame: MetricsObservation) => frame.runTotals!.detachedTools!.items

it('claims each descendant once, inherits npm through wrappers and emits only public labels', async () => {
  const f = fixture()
  f.sampler.trackRun('outer', 100, 'local')
  f.sampler.trackRun('inner', 102, 'local')
  const rows = [root, row(101, 100, 10, pack), row(102, 101, 5, 'sh'), row(103, 102, 40),
    row(104, 100, 15, pack, fixturePsBirth(5000)),
    row(105, 100, 25, fixturePath('secret/node')), row(106, 100, 35, 'esbuild'),
    row(107, 100, 2, fixturePath('sensitive-name')), row(108, 100, 3, 'npm exec --option private-value'),
    row(109, 100, 5, 'npm exec ' + 'x'.repeat(65)), row(110, 100, 8, 'npm exec file:private'),
    row(111, 100, 7, 'npm exec @private-scope/probe-tool@1/secret')]
  const sample = await f.sample(...rows)
  expect(sample.runTotals).toMatchObject({ processCount: 12, rssKib: 165, cpuPercent: 6.5 })
  expect(sample.process.data![1]!.processCount).toBeNull()
  expect(sample.process.data![1]!.tools).toBeUndefined()
  expect(sample.process.data![0]?.tools?.groups).toEqual([
    { name: 'probe-tool', instances: 2, processCount: 4, rssKib: 70, cpuPercent: 2, repeatParentPid: 100, oldestAgeSeconds: 20, growth: null },
    { name: 'esbuild', instances: 1, processCount: 1, rssKib: 35, cpuPercent: 0.5, repeatParentPid: null, oldestAgeSeconds: 20, growth: null },
    { name: 'node', instances: 1, processCount: 1, rssKib: 25, cpuPercent: 0.5, repeatParentPid: null, oldestAgeSeconds: 20, growth: null },
    { name: 'other', instances: 5, processCount: 5, rssKib: 25, cpuPercent: 2.5, repeatParentPid: null, oldestAgeSeconds: 20, growth: null }
  ])
  expect(JSON.stringify([parseProcessTable(rows.join('\n')), sample.process])).not.toMatch(/private|hidden-value|argument|secret|sensitive|1\.2\.3|--token/u)
  expect(sample.runTotals?.detachedTools).toBeUndefined()

  f.sampler.forgetRun('outer')
  f.sampler.trackRun('outer', 100, 'local')
  const reversed = await f.sample(...rows.reverse())
  expect(reversed.runTotals).toEqual({ ...sample.runTotals, detachedTools: { items: [], omitted: 0 } })
  expect(groups(reversed)).toMatchObject([{ name: 'node', processCount: 1, rssKib: 40 }])
  expect(reversed.process.data![1]!.tools!.groups.find(g => g.name === 'probe-tool')).toMatchObject({ processCount: 2, rssKib: 25 })
})

it('keeps shell arguments and private paths out of every group and retained member', async () => {
  const f = fixture()
  f.sampler.trackRun('run', 100, 'local')
  const privateName = fixturePath('private folder/node')
  const lines = [root, row(101, 100, 10, privateName), row(102, 100, 10, 'bash -c secret-command'),
    row(103, 100, 10, 'npm exec -- ' + privateName), row(104, 100, 10, 'npm exec long-public-name -- ' + privateName)]
  const frame = await f.sample(...lines)
  expect(groups(frame)).toMatchObject([{ name: 'other', instances: 3 }, { name: 'long-public-name', instances: 1 }])
  const tools = new RunToolSample(fixtureTime(20_000))
  rollUpSubtrees(parseProcessTable(lines.join('\n')), [{ key: 'run', hostId: 'local', pid: 100 }], tools)
  expect(tools.members!.size).toBe(4)
  expect(JSON.stringify([...tools.members!])).not.toMatch(/private|secret|--/u)
})

it('recognizes a leading node title without searching shell arguments, paths or npm descendants', async () => {
  const f = fixture()
  f.sampler.trackRun('run', 100, 'local')
  const path = fixturePath('secret/node')
  const frame = await f.sample(root, row(101, 100, 50, 'node (worker)'),
    row(102, 100, 20, `node --config ${path}`), row(103, 100, 10, pack), row(104, 103, 25, 'node worker'),
    row(105, 100, 1, 'bash -c node worker'), row(106, 100, 2, `sh -c ${path}`),
    row(107, 100, 4, 'node-worker'), row(108, 100, 8, fixturePath('private/node/helper')))
  expect(groups(frame)).toMatchObject([
    { name: 'node', instances: 2, processCount: 2, rssKib: 70, repeatParentPid: null },
    { name: 'probe-tool', instances: 1, processCount: 2, rssKib: 35, repeatParentPid: null },
    { name: 'other', instances: 4, processCount: 4, rssKib: 15 }
  ])
  expect(JSON.stringify(frame.process)).not.toMatch(/secret|worker|config|private|helper/u)
})

it('requires the same parent and exact launcher title, never a shared executable or display name', async () => {
  const f = fixture()
  f.sampler.trackRun('run', 100, 'local')
  const sample = await f.sample(root, row(101, 100, 10, pack), row(102, 100, 10, pack.replace('private-scope', 'different')),
    row(103, 100, 10, pack.replace('1.2.3', 'next')), row(104, 100, 5), row(105, 100, 5), row(106, 104, 10, pack),
    row(107, 100, 10, pack.replace('hidden-value', 'another-argument')), row(108, 100, 10, 'npm exec @private-scope/probe-tool@1.2.3 serve'))
  expect(groups(sample)).toMatchObject([
    { name: 'probe-tool', instances: 6, repeatParentPid: null }, { name: 'node', instances: 2, repeatParentPid: null }
  ])
})

it('keeps the top RSS group and makes room for evidence from smaller groups before truncation', async () => {
  const f = fixture()
  f.sampler.trackRun('run', 100, 'local')
  const large = Array.from({ length: 9 }, (_, i) => row(110 + i, 100, 100 - i, `npm exec tool-${i}`))
  const repeated = Array.from({ length: 2 }, (_, i) => row(150 + i, 100, 1, pack))
  const sample = await f.sample(root, ...large, ...repeated)
  expect(groups(sample).map(g => g.rssKib)).toEqual([100, 99, 98, 97, 96, 95, 94, 2])
  expect(groups(sample).at(-1)?.repeatParentPid).toBe(100)
  expect(sample.process.data![0]!.tools!.omittedGroups).toBe(2)
  expect(sample.runTotals).toMatchObject({ processCount: 12, rssKib: 876 })
  const crowded = await f.sample(root, ...large, ...large.map((_, i) => row(120 + i, 100, 1, `npm exec tiny-${i}`)),
    ...large.map((_, i) => row(140 + i, 100, 1, `npm exec tiny-${i}`)))
  expect(groups(crowded)[0]).toMatchObject({ rssKib: 100, name: 'tool-0' })
  expect(groups(crowded).slice(1).map(g => g.repeatParentPid)).toEqual(Array(7).fill(100))
})

it('preserves root totals with partial data, distinguishes an empty tree from unsupported observations', async () => {
  const f = fixture()
  f.sampler.trackRun('run', 100, 'local')
  const plain = await f.sample('100 1 10 1', '101 100 20 2')
  expect(plain.process.data![0]!.tools).toBeUndefined()
  expect(plain.runTotals?.detachedTools).toBeUndefined()
  expect(plain.runTotals?.rssKib).toBe(30)
  const mixed = await f.sample(root, '101 100 20 2', row(102, 100, 7, 'node', 'invalid birth'), row(103, 100, 3))
  expect(groups(mixed)).toMatchObject([
    { name: 'other', rssKib: 27, processCount: 2, oldestAgeSeconds: null },
    { name: 'node', rssKib: 3, oldestAgeSeconds: 21 }
  ])
  expect((await f.sample(root)).process.data![0]!.tools).toEqual({ groups: [], omittedGroups: 0 })
})

it('counts only strictly rising RSS for unchanged Run and member identities, independent of row order', async () => {
  const f = fixture()
  f.sampler.trackRun('run', 100, 'local')
  const read = async (rss: number, extra = row(102, 100, 2), base = root) => {
    const rows = [base, row(101, 100, rss * 1024), extra]
    const frame = await f.sample(...(rss % 2 ? rows.reverse() : rows))
    return groups(frame)[0]?.growth
  }
  expect(await read(10)).toBeNull()
  expect(await read(11)).toBeNull()
  expect(await read(14)).toEqual({ rssKib: 4096, samples: 3 })
  expect(await read(20)).toEqual({ rssKib: 10240, samples: 4 })
  expect(await read(20)).toBeNull()
  expect(await read(22)).toBeNull()
  expect(await read(25, row(102, 100, 2, 'node', fixturePsBirth(1000)))).toBeNull()
  expect(await read(30)).toBeNull()
  expect(await read(40)).toBeNull()
  const nextRoot = row(100, 1, 10, 'agent', fixturePsBirth(-1000))
  expect(await read(50, undefined, nextRoot)).toBeNull()
  expect(await read(60, undefined, nextRoot)).toBeNull()
  expect(await read(70, '', nextRoot)).toBeNull()
  expect(await read(80, '', nextRoot)).toBeNull()
  expect(await read(90, undefined, nextRoot)).toBeNull()
  expect(await read(100, undefined, nextRoot)).toBeNull()
  f.sampler.trackRun('run', 100, 'new-host')
  expect(await read(110, undefined, nextRoot)).toBeNull()
})

it('retains page-level increases and only flags a cumulative MiB', async () => {
  const f = fixture()
  f.sampler.trackRun('run', 100, 'local')
  for (const rss of [100, 104, 108, 1123]) {
    const frame = await f.sample(root, row(101, 100, rss))
    expect(groups(frame)[0]).toMatchObject({ rssKib: rss, growth: null })
  }
  expect(groups(await f.sample(root, row(101, 100, 1124)))[0]?.growth).toEqual({ rssKib: 1024, samples: 5 })
})

it('requires matching birth and init adoption outside every current Run, including after the former Run exits', async () => {
  const f = fixture()
  f.sampler.trackRun('run', 100, 'local')
  const initial = await f.sample(root, row(101, 100, 5, pack), row(102, 101, 10), row(103, 100, 4),
    row(104, 100, 5), row(105, 100, 5), row(106, 100, 5), '107 100 9 1')
  expect(initial.runTotals?.detachedTools).toBeUndefined()
  f.sampler.forgetRun('run')
  f.sampler.trackRun('replacement', 104, 'local')
  const sample = await f.sample(row(102, 1, 15), row(103, 1, 5, 'node', fixturePsBirth(1000)),
    row(104, 1, 7), row(105, 999, 2), '106 1 5 0', row(107, 1, 9), row(108, 1, 3))
  expect(detached(sample)).toEqual([{ pid: 102, runId: 'run', hostId: 'local', name: 'probe-tool', rssKib: 15 }])
  expect(sample.runTotals).toMatchObject({ processCount: 1, rssKib: 7 })
  f.sampler.forgetRun('replacement')
  const next = await f.sample(row(102, 1, 20), row(105, 1, 2))
  expect(detached(next)).toMatchObject([{ pid: 102, rssKib: 20 }])
  expect(next.runTotals).toMatchObject({ processCount: 0, rssKib: 0 })
  expect(detached(await f.sample(root))).toEqual([])
  expect(detached(await f.sample(row(102, 1, 20)))).toEqual([])
})

it('reports truncated init adoptions separately even with an unobserved root', async () => {
  const f = fixture()
  f.sampler.trackRun('run', 100, 'local')
  const batch = (ppid: number) => Array.from({ length: 12 }, (_, i) => row(110 + i, ppid, i + 1))
  await f.sample(root, ...batch(100))
  const sample = await f.sample(...batch(1))
  expect(sample.runTotals).toMatchObject({ coverage: { missingRoots: 1 }, rssKib: null, detachedTools: { omitted: 4 } })
  expect(detached(sample).map(item => item.rssKib)).toEqual([12, 11, 10, 9, 8, 7, 6, 5])
})

it.each(['failure', 'missing', 'unsupported', 'reopen'])('breaks adoption and growth continuity across %s', async mode => {
  const f = fixture()
  f.sampler.trackRun('run', 100, 'local')
  await f.sample(root, row(101, 100, 10), row(102, 100, 7, 'git'))
  const last = await f.sample(root, row(101, 100, 2048), row(102, 100, 7, 'git'))
  if (mode === 'failure') {
    const stale = await f.sample(new Error('unavailable table'))
    expect(stale.process).toMatchObject({ state: 'stale', observedAt: last.process.observedAt, data: last.process.data })
  } else if (mode === 'missing') {
    await f.sample(root)
  } else if (mode === 'unsupported') {
    await f.sample('100 1 10 1', '101 100 15 0', '102 100 7 0')
  } else f.stop()
  const fresh = await f.sample(root, row(101, 100, 4096), row(102, 1, 9, 'git'))
  if (mode === 'missing') expect(detached(fresh)).toEqual([])
  else expect(fresh.runTotals?.detachedTools).toBeUndefined()
  expect(groups(fresh)[0]?.growth).toBeNull()
})

it.for([1, 64])('one shared scan and one attribution per child with %i unrelated Runs', async (idle, { task }) => {
  const width = 1024
  const f = fixture()
  const roots = [{ key: 'run', pid: 100, hostId: 'local' },
    ...Array.from({ length: idle }, (_, i) => ({ key: `idle-${i}`, pid: 2000 + i, hostId: 'local' }))]
  for (const { key, pid, hostId } of roots) f.sampler.trackRun(key, pid, hostId)
  const baseline = roots.map(({ pid }) => row(pid, 1, 10))
  const children = Array.from({ length: width }, (_, i) => row(i + 101, 100, 2, pack))
  const rows = parseProcessTable([...baseline, ...children].join('\n'))
  let pidReads = 0
  for (const entry of rows) {
    const pid = entry.pid
    Object.defineProperty(entry, 'pid', { get() { pidReads++; return pid } })
  }
  const first = new RunToolSample(fixtureTime(20_000))
  const usage = rollUpSubtrees(rows, roots, first)
  expect(usage.get('run')!.tools!.groups).toMatchObject([{ instances: width, rssKib: 2 * width }])
  expect(pidReads).toBeLessThanOrEqual(rows.length * 6)
  expect(first.members!.size).toBe(width)
  const released = new RunToolSample(fixtureTime(21_000), first.members)
  rollUpSubtrees(parseProcessTable(baseline.join('\n')), roots, released)
  expect(released.members!.size).toBe(0)

  await vi.advanceTimersByTimeAsync(5000)
  expect(f.read).not.toHaveBeenCalled()
  const original = await f.sample(...baseline)
  const busy = await f.sample(...baseline, ...children)
  expect(groups(busy)).toMatchObject([{ name: 'probe-tool', instances: width, processCount: width, rssKib: width * 2 }])
  const updated = await f.sample(...baseline, ...children.slice(1), row(101, 100, 9, pack))
  expect(groups(updated)[0]?.rssKib).toBe(2 * width + 7)
  const final = await f.sample(...baseline)
  // Run CPU keeps its original ten-second peak after the workers leave.
  expect(final.process.data![0]).toEqual({ ...original.process.data![0], cpuPercent: (width + 1) * 0.5 })
  expect(final.process.data!.slice(1)).toEqual(original.process.data!.slice(1))
  expect(detached(final)).toEqual([])
  f.stop()
  await vi.advanceTimersByTimeAsync(5000)
  const reads = f.read.mock.calls.length
  expect(reads).toBe(4)
  Object.assign(task.meta, { benchmark: { [`tools-${idle}`]: {
    idle, width, reads, pidReads, retained: first.members!.size, afterExit: released.members!.size,
    groups: groups(updated).length, changedRssKib: groups(updated)[0]!.rssKib
  } } })
})

const childTitles = [['npm exec probe', 'probe'], ['node (worker)', 'node']] as const
it.each(childTitles)('reads a real child titled %s through the public metrics port', async (title, name) => {
  const child = spawn(process.execPath, ['-e', 'process.title=process.argv[1];process.stdout.write("ready");process.stdin.resume()', title], { env: {} })
  const exited = once(child, 'exit')
  const sampler = new ProcessResourceSampler()
  const port = createResourceMetricsPort({ sampler, currentWindow: () => null })
  try {
    await once(child.stdout, 'data')
    sampler.trackRun('isolated', process.pid, 'local')
    let latest: MetricsObservation | undefined
    await port.subscribe(frame => { latest = frame }, () => {}, new AbortController().signal)
    await vi.waitFor(() => {
      expect(latest?.process.state).toBe('available')
      const sample = parseMetricsObservation(latest)
      const tool = groups(sample).find(group => group.name === name)
      expect(tool?.instances).toBe(1)
      expect(tool?.oldestAgeSeconds).toBeGreaterThanOrEqual(0)
      expect(tool?.rssKib).toBeGreaterThan(0)
    }, { timeout: 8000, interval: 100 })
  } finally {
    port.dispose()
    sampler.dispose()
    child.stdin.end()
    expect(await exited).toEqual([0, null])
  }
}, 12_000)

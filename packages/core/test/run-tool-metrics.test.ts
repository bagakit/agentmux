import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc } from '../src/control-host.js'
import { parseMetricsObservation, type RunToolGroup, type RunUsage, type RunUsageTotals } from '../src/control.js'
import { parseToolkitSnapshot } from '../src/toolkit.js'
import { deepMetricsSnapshot } from './helpers/toolkit-metrics.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

function sample(size = 1) {
  const toolkit = deepMetricsSnapshot(), observation = toolkit.observation!
  const groups = Array.from({ length: size }, (_, i): RunToolGroup => ({
    name: 'tool-A_1.' + i, instances: 2, processCount: 3, rssKib: 2048, cpuPercent: 12.5,
    oldestAgeSeconds: 60, repeatParentPid: 10, growth: { rssKib: 1024, samples: 3 }
  }))
  const items = groups.map(({ name }, i) => ({ name, runId: 'previous', hostId: 'local', pid: 100 + i, rssKib: 1024 }))
  const omittedGroups = size === 8 ? 2 : 0
  const tools = { groups, omittedGroups }, detachedTools = { items, omitted: size === 8 ? 5 : 0 }
  const descendantProcessCount = 3 * (size + omittedGroups), descendantsRssKib = 2048 * (size + omittedGroups)
  const usage = { processCount: 1 + descendantProcessCount, rssKib: 16 + descendantsRssKib, cpuPercent: 145 }
  const run: RunUsage = { runId: 'run', hostId: 'local', rootPid: 10, rootRssKib: 16,
    ...usage, descendantProcessCount, descendantsRssKib, tools }
  const totals: RunUsageTotals = { coverage: { trackedRuns: 1, observedRoots: 1, missingRoots: 0 },
    ...usage, detachedTools }
  observation.process = { state: 'available', observedAt: 900, lastSuccessAt: 900, reason: null, data: [run] }
  observation.runTotals = totals
  return { toolkit, observation, run, totals, tools, detachedTools }
}

function reject(change: (value: ReturnType<typeof sample>) => void) {
  const value = sample(8)
  change(value)
  expect(() => parseMetricsObservation(value.observation)).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
}

it('distinguishes absent details, observed empty lists and bounded partial tool coverage', () => {
  const { observation, run, totals } = sample(0)
  expect(parseMetricsObservation(observation).process.data![0]!.tools).toEqual({ groups: [], omittedGroups: 0 })
  delete run.tools
  delete totals.detachedTools
  const legacy = parseMetricsObservation(observation)
  expect(legacy.process.data![0]).not.toHaveProperty('tools')
  expect(legacy.runTotals).not.toHaveProperty('detachedTools')
  const full = sample(8)
  Object.assign(full.tools.groups[0]!, { name: 'a'.repeat(64), oldestAgeSeconds: null, repeatParentPid: null, growth: null })
  expect(parseToolkitSnapshot(full.toolkit)).toEqual(full.toolkit)
})

it('rejects paths, arguments, extra fields and invalid tool evidence before exposing it', () => {
  for (const name of ['', 'bin/tool', 'tool --arg', 'a'.repeat(65)]) {
    reject(({ tools }) => { tools.groups[0]!.name = name })
    reject(({ detachedTools }) => { detachedTools.items[0]!.name = name })
  }
  const getter = vi.fn(() => 'private')
  reject(({ tools }) => { Object.defineProperty(tools.groups[0]!, 'name', { enumerable: true, get: getter }) })
  expect(getter).not.toHaveBeenCalled()
  reject(({ detachedTools }) => { Object.assign(detachedTools.items[0]!, { argv: ['private'] }) })
  reject(({ detachedTools }) => { detachedTools.items[0]!.pid = 0 })
  reject(({ detachedTools }) => { detachedTools.omitted = -1 })
  reject(({ tools }) => { tools.omittedGroups = 1.5 })
  for (const invalid of [{ args: [] }, { instances: 4 }, { instances: 1 }, { repeatParentPid: 0 },
    { growth: { samples: 0, rssKib: 3 } }, { growth: { samples: 3, rssKib: 0 } },
    { oldestAgeSeconds: -1 }, { cpuPercent: Infinity }, { processCount: 3.5 }, { rssKib: -1 }]) {
    reject(({ tools }) => { Object.assign(tools.groups[0]!, invalid) })
  }
})

it('bounds both lists independently and keeps disjoint groups within observed descendants', () => {
  reject(({ tools }) => { tools.groups.push({ ...tools.groups[0]!, name: 'extra' }) })
  reject(({ detachedTools }) => { detachedTools.items.push({ ...detachedTools.items[0]!, pid: 999 }) })
  reject(({ tools }) => { tools.groups[1]!.name = tools.groups[0]!.name })
  reject(({ detachedTools }) => { detachedTools.items[1]!.pid = detachedTools.items[0]!.pid })
  reject(({ run }) => { run.descendantProcessCount = null })
  reject(({ run }) => { run.descendantProcessCount = 23 })
  reject(({ run }) => { run.descendantsRssKib = 8 * 2048 - 1 })
})

it('delivers tool groups and separate detached PIDs through Unix get and watch and rejects malformed frames', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tools-')), path = join(directory, 'control.sock')
  const first = sample(8).observation
  const next = sample(2).observation
  next.process.observedAt = next.process.lastSuccessAt = 950
  const bad = sample()
  bad.detachedTools.items[0]!.name = 'bin/private'
  const dispose = vi.fn(), execute = vi.fn()
  let opening = first, update = next
  const server = new AgentMuxControlServer({ execute, metrics: { async subscribe(push, end) {
    push(opening)
    push(update)
    end()
    return { dispose }
  } } }, path)
  try {
    await server.start()
    const cli = (verb: string) => runCompiledObjectCli(['--endpoint', 'unix://' + path, 'system', 'metrics', verb], objectCliEnvironment(directory))
    const get = await cli('get')
    expect(get).toMatchObject({ code: 0, stderr: '' })
    expect(JSON.parse(get.stdout).result.observation).toEqual(first)
    const watch = await cli('watch')
    expect(watch).toMatchObject({ code: 0, stderr: '' })
    const frames = watch.stdout.trim().split('\n').map(line => JSON.parse(line))
    expect(frames[0].result.initial.observation).toEqual(first)
    expect(frames[1].params.event).toEqual({ type: 'snapshot', data: next })
    expect(frames[2].params.event.type).toBe('end')
    update = bad.observation
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path } })
    try {
      const onInitial = vi.fn(), onEvent = vi.fn(), onEnd = vi.fn()
      const sub = await client.subscribe('system.metrics.watch', {}, { onInitial, onEvent, onEnd })
      await vi.waitFor(() => expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' })))
      expect(onInitial).toHaveBeenCalledWith({ observation: first })
      expect(onEvent).not.toHaveBeenCalled()
      await sub.dispose()
      opening = bad.observation
      await expect(client.call('system.metrics.get', {})).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
      await expect(client.subscribe('system.metrics.watch', {}, { onInitial, onEvent })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
      expect(onInitial).toHaveBeenCalledOnce()
      opening = first
      expect((await client.call('system.metrics.get', {})).observation).toEqual(first)
    } finally { await client.dispose() }
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(6))
    expect(execute).not.toHaveBeenCalled()
  } finally {
    await server.stop()
    await rm(directory, { recursive: true, force: true })
  }
})

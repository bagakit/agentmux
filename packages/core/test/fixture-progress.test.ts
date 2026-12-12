import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { runFixtureWorker, withFixtureProgress } from './helpers/fixture-progress.js'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('warns once while distinct checks keep completing beyond the estimate', async () => {
  vi.useFakeTimers()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const run = withFixtureProgress(100, async progress => {
    for (const name of ['packed', 'installed', 'recovered']) {
      await vi.advanceTimersByTimeAsync(80)
      progress.signal.throwIfAborted()
      progress.completed(name)
    }
  })
  await run({ signal: new AbortController().signal })
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('packed'))
  await vi.advanceTimersByTimeAsync(100)
  expect(warn).toHaveBeenCalledTimes(1)
})

it('repeated checkpoints cannot renew a stalled verification and teardown is awaited', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const events: string[] = []
  const run = withFixtureProgress(100, async progress => {
    progress.completed('installed')
    try {
      await vi.advanceTimersByTimeAsync(80)
      progress.completed('installed')
      await vi.advanceTimersByTimeAsync(20)
      expect(progress.signal.aborted).toBe(true)
    } finally {
      await Promise.resolve()
      events.push('cleaned')
    }
  })
  await expect(run({ signal: new AbortController().signal })).rejects.toThrow(/no progress.*installed/)
  expect(events).toEqual(['cleaned'])
})

it('keeps real child failures and cancels a live worker before returning', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'fixture-progress-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const worker = join(cwd, 'worker.mjs')
  const options = { cwd, env: {}, maxBuffer: 512 }
  const controller = new AbortController()
  await writeFile(worker, 'process.exitCode = 7')
  await expect(runFixtureWorker(worker, options, { signal: controller.signal, completed() {} })).rejects.toThrow('code=7')
  await writeFile(worker, 'process.send({completed:String(process.pid)});setInterval(() => {}, 1000)')
  let pid = 0
  await expect(runFixtureWorker(worker, options, {
    signal: controller.signal,
    completed(value) { pid = Number(value); controller.abort(new Error('cancelled by suite')) }
  })).rejects.toThrow('cancelled by suite')
  expect(pid).toBeGreaterThan(0)
  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
})

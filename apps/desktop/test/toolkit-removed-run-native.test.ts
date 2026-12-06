import { expect, it, vi } from 'vitest'
import { AgentMuxError } from '@agentmux/core'
import { parseToolkitSnapshot } from '@agentmux/core/toolkit'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { compileRendererProfileCli } from '../../../packages/core/test/helpers/renderer-profile-cli.js'
import { ToolkitReceiptStore } from '../src/main/toolkit-receipt-store.js'
import { nativeMain, oneCli, until } from './toolkit-main.fixture.js'

it('resumes official metrics after the original Native removes a published Performance Run', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amx-removed-perf-'))
  const priorCli = process.env.AGENTMUX_TOOLKIT_CLI
  let main: Awaited<ReturnType<typeof nativeMain>> | undefined
  try {
    const cli = await compileRendererProfileCli(resolve(import.meta.dirname, '../../..'), directory, {})
    process.env.AGENTMUX_TOOLKIT_CLI = cli
    main = await nativeMain({ fileSessionStore: true })
    const product = main
    const instance = await product.sdk.daemonInstance()
    const executionId = 'retained-performance-admission'
    const workspacePath = join(product.directory, 'work')
    const run = await product.core.createTerminal({ createOperationId: executionId, workspacePath,
      command: process.execPath, args: ['-e', 'process.exit(0)'] })
    await until(async () => expect((await product.sdk.status(run.runId)).state.type).toBe('exited'))
    await product.core.removeTerminal(run)
    await expect(product.core.runtimeSubject({ kind: 'terminal-run', runId: run.runId })).rejects.toMatchObject({ code: 'CTXMUX_run_not_found' })
    const healthy = await product.core.createTerminal({ createOperationId: 'unrelated-running-terminal', workspacePath,
      command: process.execPath, args: ['-e', 'setInterval(() => {}, 10_000)'] })

    const path = join(product.directory, 'toolkit-receipts.json')
    const store = () => new ToolkitReceiptStore(path, () => ['performance'])
    const persist = (id: string) => store().save('performance', {
      schema: 'agentmux.performance.receipt.v1',
      admission: { executionId: id, run: { hostId: 'local', runId: run.runId }, startedAt: 100, reason: 'Previous cleanup unconfirmed.' }
    })
    await persist('unrelated-running-terminal')
    await product.restart()
    await product.invoke('toolkit:observe', 'performance', 'wrong-creation')
    expect((await oneCli('toolkit', 'inspect', 'performance')).result.snapshot).toMatchObject({
      executionId: 'unrelated-running-terminal', state: 'unknown', run: { runId: run.runId }, observation: null
    })
    expect((await product.sdk.list()).map(value => value.id)).toEqual([healthy.runId])
    await product.invoke('toolkit:release', 'wrong-creation')

    await persist(executionId)
    await product.restart()
    expect((await oneCli('toolkit', 'inspect', 'performance')).result.snapshot).toMatchObject({ executionId, state: 'unknown' })
    expect((await oneCli('toolkit', 'stop', 'performance')).result.snapshot).toMatchObject({ state: 'paused', run: null, reason: null })
    expect(await store().read('performance')).toMatchObject({ admission: null })

    await persist(executionId)
    await product.restart()
    await product.invoke('toolkit:observe', 'performance', 'reopened')
    const replacement = (await oneCli('toolkit', 'inspect', 'performance')).result.snapshot
    expect(replacement.state, replacement.reason).toBe('observing')
    expect(replacement.executionId).not.toBe(executionId)
    expect(replacement.run.runId).not.toBe(run.runId)
    await until(async () => {
      const current = (await oneCli('toolkit', 'inspect', 'performance')).result.snapshot
      expect(current.executionId).toBe(replacement.executionId)
      expect(current.sequence).toBeGreaterThan(0)
      expect(current.observation.scope.mainPid).toBe(process.pid)
    }, 12_000)
    expect(await store().read('performance')).toMatchObject({ admission: { executionId: replacement.executionId, run: replacement.run } })
    expect((await product.sdk.list()).map(value => value.id).sort()).toEqual([healthy.runId, replacement.run.runId].sort())
    expect((await product.sdk.status(healthy.runId)).state.type).toBe('running')
    // Native removes the exact record between the successful stop and the cleanup reply.
    // The second call surfaces the same native absence error as another remover winning.
    const remove = product.core.removeTerminal.bind(product.core)
    let nativeRemovalCode: unknown
    const removeRace = vi.spyOn(product.core, 'removeTerminal').mockImplementationOnce(async (ref) => {
      await remove(ref)
      await remove(ref).catch(error => {
        nativeRemovalCode = error.code
        throw error
      })
    })
    await product.invoke('toolkit:release', 'reopened')
    await until(async () => {
      const current = (await oneCli('toolkit', 'inspect', 'performance')).result.snapshot
      expect(current.state, JSON.stringify({ reason: current.reason, consumers: current.consumerCount, cleanup: current.diagnostics.cleanupIssue })).toBe('paused')
      expect(current).toMatchObject({ run: null, reason: null })
      expect(removeRace).toHaveBeenCalledWith({ runId: replacement.run.runId })
    })
    expect(nativeRemovalCode).toBe('CTXMUX_run_not_found')
    expect(await store().read('performance')).toMatchObject({ admission: null })
    expect((await product.sdk.status(healthy.runId)).state.type).toBe('running')
    // The first port observation fails before dispatch. Reconnect through
    // Core and the registered Main listener, without another panel invocation.
    removeRace.mockRestore()
    product.core.disconnect()
    const open = vi.spyOn(product.runtime, 'toolkitRunPort')
      .mockRejectedValueOnce(new AgentMuxError('Runtime not ready', 'CTXMUX_UNAVAILABLE'))
    await product.invoke('toolkit:observe', 'performance', 'cold-reader')
    const read = async () => {
      const result = await product.invoke('toolkit:get', 'performance')
      if (!result || typeof result !== 'object' || !('snapshot' in result)) throw new Error('Missing Performance result')
      const value = parseToolkitSnapshot(result.snapshot)
      if (value.kind !== 'metrics') throw new Error('Expected a metrics snapshot')
      return value
    }
    const pending = await read()
    expect(pending).toMatchObject({ state: 'starting', consumerCount: 1, run: null })
    expect(await store().read('performance')).toMatchObject({ admission: null })
    await product.core.connectRuntime()
    await until(async () => {
      const current = await read()
      expect(current).toMatchObject({ executionId: pending.executionId, state: 'observing', consumerCount: 1 })
      expect(current.sequence).toBeGreaterThan(0)
      expect(current.observation?.scope.mainPid).toBe(process.pid)
    }, 12_000)
    expect(open).toHaveBeenCalledTimes(2)
    await product.invoke('toolkit:release', 'cold-reader')
    await until(async () => expect((await read()).state).toBe('paused'))
    expect((await product.sdk.status(healthy.runId)).state.type).toBe('running')
    expect(await product.sdk.daemonInstance()).toBe(instance)
  } finally {
    try { await main?.close() }
    finally {
      if (priorCli === undefined) delete process.env.AGENTMUX_TOOLKIT_CLI
      else process.env.AGENTMUX_TOOLKIT_CLI = priorCli
      await rm(directory, { recursive: true, force: true })
    }
  }
}, 75_000)

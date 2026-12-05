import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BrowserOperationFileStore, BrowserOperationJournal } from '../src/browser-operation-journal.js'
import { BrowserProgramOwner } from '../src/browser-program-owner.js'
import type { BrowserProgramTarget } from '../src/browser-program-port.js'
import { BrowserLocalRecoveryFailure } from '../src/browser-recovery-failure.js'
import { BrowserResultArtifactStore } from '../src/browser-result-artifact.js'
import { runBrowserScript } from '../src/browser-script-runner.js'
import { BrowserStepEvidenceStore } from '../src/browser-step-evidence.js'

// Record the actual child process's requests at the same boundary both hosts use.
function recordingHost(reply: (method: string, args: unknown[]) => unknown) {
  const calls: unknown[][] = []
  return {
    calls,
    async onPageCall(method: string, args: unknown[]) {
      calls.push([method, ...args])
      return reply(method, args)
    }
  }
}

describe('snapshot.after', () => {
  it('adds exactly one ordinary snapshot to the opted-in action and keeps a void receipt in JSON', async () => {
    const observation = { navigationId: 'n1', nodes: [{ ref: '@e4' }], missingFrames: [{ frameId: 'f1', reason: 'unavailable' }] }
    const host = recordingHost(method => method === 'snapshot' ? observation : undefined)
    const run = await runBrowserScript({
      code: 'await hover("@e1"); await fillInput("@e2", "value"); return snapshot.after(click("@e3"))',
      onPageCall: host.onPageCall
    })
    expect(host.calls).toEqual([['hover', '@e1'], ['fillInput', '@e2', 'value'], ['click', '@e3'], ['snapshot', { changes: true }]])
    expect(run).toMatchObject({ completed: true, value: { result: null, observation } })
  })

  it('waits for the supplied promise before sending its explicit query unmodified', async () => {
    const host = recordingHost(method => method === 'snapshot' ? { nodes: [] } : false)
    const run = await runBrowserScript({
      code: `const query = { maxNodes: 2 }
        const action = js("false").then(value => { query.scope = "viewport"; return value })
        return snapshot.after(action, query)`,
      onPageCall: host.onPageCall
    })
    expect(host.calls).toEqual([['js', 'false'], ['snapshot', { maxNodes: 2, scope: 'viewport' }]])
    expect(run.completed && run.value).toEqual({ result: false, observation: { nodes: [] } })
  })

  it('uses the action deadline for a missing observation and keeps the action receipt', async () => {
    let remaining: (() => number) | undefined
    let readings: number[] = []
    const run = await runBrowserScript({
      code: 'return snapshot.after(js("7"))',
      onPageCall: async (method, _args, budget) => {
        if (method === 'js') { remaining = budget.remainingMillis; return 7 }
        if (method === 'snapshot' && remaining) readings = [remaining(), budget.remainingMillis(), remaining()]
        return undefined
      }
    })
    expect(run).toMatchObject({ completed: true, value: { result: 7, observation: null, observationError: expect.any(String) } })
    // Read the action clock on either side of the snapshot clock, without assuming how long IPC takes.
    expect(readings).toHaveLength(3)
    expect(readings[1]).toBeLessThanOrEqual(readings[0]!)
    expect(readings[1]).toBeGreaterThanOrEqual(readings[2]!)
  })

  it.each(['not-dispatched', 'unknown'] as const)('propagates the original %s rejection without observation or replay', async effects => {
    const host = recordingHost(() => { throw new BrowserLocalRecoveryFailure('original error', 'locator-changed', effects) })
    const run = await runBrowserScript({
      code: `const action = click("@e1")
        try { return await snapshot.after(action) }
        catch (error) {
          const original = await action.catch(e => e)
          return { same: error === original, message: error.message, kind: error.kind, effects: error.effects }
        }`,
      onPageCall: host.onPageCall
    })
    expect(host.calls).toEqual([['click', '@e1']])
    expect(run.completed && run.value).toEqual({ same: true, message: 'original error', kind: 'locator-changed', effects })
  })

  it('retains the receipt on a failed read and allows a separate fresh read without leaking the error', async () => {
    const host = recordingHost((method, args) => {
      if (method === 'snapshot' && args.length) throw new Error('private page data')
      return method === 'snapshot' ? { navigationId: 'n2' } : { uploaded: 1 }
    })
    const run = await runBrowserScript({
      code: 'const first = await snapshot.after(uploadFiles("@e1", ["file"])); return { first, fresh: await snapshot() }',
      onPageCall: host.onPageCall
    })
    expect(host.calls).toEqual([['uploadFiles', '@e1', ['file']], ['snapshot', { changes: true }], ['snapshot']])
    expect(run.completed && run.value).toEqual({
      first: { result: { uploaded: 1 }, observation: null, observationError: expect.stringContaining('snapshot()') },
      fresh: { navigationId: 'n2' }
    })
    expect(JSON.stringify(run)).not.toContain('private page data')
  })

  it('rejects callbacks and thenables without invoking them or reading the page', async () => {
    const host = recordingHost(() => null)
    const run = await runBrowserScript({
      code: `const invoke = () => click("@e1")
        const errors = []
        for (const invalid of [invoke, { then(resolve) { resolve(invoke()) } }]) {
          try { await snapshot.after(invalid) } catch (error) { errors.push(error.name) }
        }
        return errors`,
      onPageCall: host.onPageCall
    })
    expect(run.completed && run.value).toEqual(['TypeError', 'TypeError'])
    expect(host.calls).toEqual([])
  })

  it('preserves the action refusal when no page is attached', async () => {
    const run = await runBrowserScript({ code: 'return snapshot.after(click("@e1"))' })
    expect(run).toMatchObject({ completed: false, failure: { kind: 'script-error', message: expect.stringContaining('no page access: click()') } })
  })
})

it('persists separate action and failed observation steps through the shared Browser program owner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amux-snapshot-after-'))
  const target: BrowserProgramTarget = { id: 'b1', navigationId: 'n1', workspaceId: null, url: 'https://example.invalid/',
    title: '', status: 'ready', connection: { id: 'original' } }
  const journalPath = join(root, 'journal.json')
  const evaluations: unknown[] = []
  const owner = new BrowserProgramOwner({
    require: () => target, has: () => true, stopOperation() {}, recordLedger() {}, async dispose() {},
    observe: () => () => {}, observeAvailability: () => () => {},
    async attach() {
      return { frames: new Map(), endedReason: null, frameDiscoveryFailure: null, observe: () => () => {},
        async detach() { return undefined },
        async sendCommand(method, params) {
          if (method !== 'Runtime.evaluate') return {}
          evaluations.push(params?.expression)
          return { result: { value: 42 } }
        } }
    }
  }, {
    journal: new BrowserOperationJournal(new BrowserOperationFileStore(journalPath)),
    refs: { async read() { return null }, async write() {} },
    results: new BrowserResultArtifactStore(join(root, 'results')),
    evidence: new BrowserStepEvidenceStore(join(root, 'evidence')), validateScreenshot() {}
  })
  try {
    const report = await owner.runScript(target.id, 'return snapshot.after(js("6 * 7"), { maxNodes: 0 })')
    expect(evaluations, JSON.stringify(report)).toEqual(['6 * 7'])
    expect(report.result).toMatchObject({ result: 42, observation: null, observationError: expect.any(String) })
    const journal = new BrowserOperationJournal(new BrowserOperationFileStore(journalPath))
    const recorded = await journal.get(report.runOperation.id)
    expect(recorded?.steps).toMatchObject([
      { method: 'js', status: 'completed', sequence: 1 },
      { method: 'snapshot', status: 'failed', sequence: 2, summary: expect.stringContaining('maxNodes') }
    ])
  } finally {
    await owner.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

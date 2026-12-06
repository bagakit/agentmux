import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { BrowserOperationFileStore, BrowserOperationJournal } from '../src/browser-operation-journal.js'
import { BrowserProgramOwner } from '../src/browser-program-owner.js'
import type { BrowserProgramPort, BrowserProgramSession, BrowserProgramTarget } from '../src/browser-program-port.js'
import { BrowserResultArtifactStore } from '../src/browser-result-artifact.js'
import { BrowserStepEvidenceStore } from '../src/browser-step-evidence.js'

async function program(sendCommand: BrowserProgramSession['sendCommand'] = async () => ({})) {
  const root = await mkdtemp(join(tmpdir(), 'amux-program-owner-'))
  const target: BrowserProgramTarget = { id: 'b1', navigationId: 'n1', workspaceId: null, url: 'https://example.invalid/',
    title: '', status: 'ready', connection: { id: 'original-connection' } }
  const detach = vi.fn(async (): Promise<void> => {})
  const port: BrowserProgramPort = {
    require: () => target, has: () => true, stopOperation() {}, recordLedger() {}, async dispose() {},
    async attach() {
      return { sendCommand, frames: new Map(), endedReason: null, frameDiscoveryFailure: null,
        observe: () => () => {}, async detach() { await detach(); return undefined } }
    },
    observe: () => () => {}, observeAvailability: () => () => {}
  }
  const journal = new BrowserOperationJournal(new BrowserOperationFileStore(join(root, 'journal.json')))
  const owner = new BrowserProgramOwner(port, { journal, refs: { async read() { return null }, async write() {} },
    results: new BrowserResultArtifactStore(join(root, 'results')), evidence: new BrowserStepEvidenceStore(join(root, 'evidence')), validateScreenshot() {} })
  const cleanup = async () => {
    await owner.dispose()
    await rm(root, { recursive: true, force: true })
  }
  return { target, owner, detach, journal, cleanup }
}

it('retains the result and history when an original debugger release rejects', async () => {
  const { target, owner, detach, journal, cleanup } = await program()
  detach.mockRejectedValueOnce(new Error('Release failed'))
  try {
    const first = await owner.runScript(target.id, 'return 11', undefined, 'first-operation')
    expect(first).toMatchObject({ result: 11, outcome: { kind: 'completed' }, runOperation: { id: 'first-operation' } })
    const warning = 'debugger detach could not be confirmed'
    expect(first.runOperation.warning).toContain(warning)
    expect(await journal.get('first-operation')).toMatchObject({ phase: 'completed', warning: expect.stringContaining(warning) })
    await expect(owner.runScript(target.id, 'return 12', undefined, 'next-operation')).resolves.toMatchObject({ result: 12, outcome: { kind: 'completed' } })
    expect(detach).toHaveBeenCalledTimes(2)
  } finally { await cleanup() }
}, 30_000)

it('keeps waiting through an overlapping short wait and a read until the last wait finishes', async () => {
  const operationId = 'overlapping-waits'
  const load = Promise.withResolvers<void>()
  const { target, owner, journal, cleanup } = await program(async (method, params) => {
    if (method === 'Runtime.evaluate' && params?.expression === 'document.readyState') {
      await load.promise
      return { result: { value: 'complete' } }
    }
    return {}
  })
  const observations: ReturnType<typeof journal.get>[] = []
  const transitions: string[] = []
  const subscription = await journal.subscribe(operationId, undefined, ({ event }) => {
    if (event.type === 'phase-changed') transitions.push(event.phase)
    if (event.type !== 'step-finished') return
    transitions.push(event.step.method)
    if (event.step.method !== 'pageInfo') return
    // Only the first completed read allows the pending document to finish.
    // Sample the live journal before its next status change, independent of wall time.
    const observed = journal.get(operationId)
    observations.push(observed)
    if (observations.length === 1) void observed.then(() => load.resolve())
  })
  try {
    const report = await owner.runScript(target.id, `
      const long = waitForLoad()
      const short = await waitForUrl('https://example.invalid/')
      const during = await pageInfo()
      const loaded = await long
      const after = await pageInfo()
      return [short, during, loaded, after].map(page => page.navigationId)
    `, undefined, operationId)
    expect(report).toMatchObject({ outcome: { kind: 'completed' }, result: ['n1', 'n1', 'n1', 'n1'] })
    const [during, after] = await Promise.all(observations)
    expect(during).toMatchObject({ phase: 'waiting', steps: [
      { method: 'waitForLoad', status: 'running' }, { method: 'waitForUrl', status: 'completed' },
      { method: 'pageInfo', status: 'completed' }
    ] })
    expect(after).toMatchObject({ phase: 'running' })
    const waiting = transitions.indexOf('waiting')
    const shortFinished = transitions.indexOf('waitForUrl')
    const longFinished = transitions.indexOf('waitForLoad')
    expect(waiting).toBeGreaterThanOrEqual(0)
    expect(shortFinished).toBeGreaterThan(waiting)
    expect(longFinished).toBeGreaterThan(shortFinished)
    expect(transitions.slice(waiting, longFinished)).not.toContain('running')
    expect(transitions.slice(longFinished)).toContain('running')
    expect(await journal.get(operationId)).toMatchObject({ phase: 'completed' })
  } finally {
    load.resolve()
    subscription.dispose()
    await cleanup()
  }
}, 30_000)

it('retains the acknowledged result once if its step history cannot be confirmed', async () => {
  const sent: string[] = []
  const { target, owner, journal, cleanup } = await program(async method => {
    if (method === 'Input.insertText') sent.push(method)
    return {}
  })
  const finish = vi.spyOn(journal, 'finishStep').mockRejectedValueOnce(new Error('History unavailable'))
  try {
    const report = await owner.runScript(target.id, "await cdp('Input.insertText', {text:'local fixture'}); return 7")
    expect(sent).toEqual(['Input.insertText'])
    expect(report).toMatchObject({
      result: 7, outcome: { kind: 'completed' },
      runOperation: { warning: expect.stringContaining('step history write'), steps: [{ method: 'cdp', status: 'completed' }] }
    })
    expect(finish).toHaveBeenCalledTimes(1)
    expect(finish.mock.calls[0]?.[2]).toMatchObject({ status: 'completed' })
    const history = await journal.get(report.runOperation.id)
    expect(history?.warning).toContain('step history write')
    expect(JSON.stringify(history)).not.toContain('local fixture')
  } finally { await cleanup() }
}, 30_000)

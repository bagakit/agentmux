import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { TerminalLiveDelivery } from '../src/renderer/src/lib/terminal-live-delivery'
import { TerminalOscFraming } from '../src/renderer/src/lib/terminal-osc-framing'
import type { AgentMuxRunAttachment } from '@agentmux/core'
import { terminalCheckpointHistoryPolicy, terminalContinuationSteps } from '@agentmux/core/terminal-continuation'
import { applyTerminalCheckpoint, terminalGridMatches } from '@agentmux/terminal-semantics'
import { TerminalLiveOutputQueue, composeTerminalLiveOutputWrite } from '../../../packages/client-ui/src/terminal/live-output'
import { TERMINAL_REPLAY_BATCH_BYTES, TERMINAL_REPLAY_RESIZES_PER_TASK, batchTerminalReplay, hydrateTerminalReplay, restoreTerminalCheckpoint, yieldTerminalWork } from '../../../packages/client-ui/src/terminal/replay'

declare const __AGENTMUX_TERMINAL_VIEW_SOURCE__: string | undefined
const source = typeof __AGENTMUX_TERMINAL_VIEW_SOURCE__ === 'string' ? __AGENTMUX_TERMINAL_VIEW_SOURCE__ : readFileSync(resolve('apps/desktop/src/renderer/src/components/TerminalView.tsx'), 'utf8')
const syntax = ts.createSourceFile('TerminalView.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
function arrow(name: string): string {
  let found: ts.ArrowFunction | undefined
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer && ts.isArrowFunction(node.initializer)) found = node.initializer
    ts.forEachChild(node, visit)
  }
  visit(syntax)
  expect(found, `actual production declaration ${name}`).toBeDefined()
  return ts.transpileModule('const callback = ' + found!.getText(syntax), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.replace('const callback = ', '').trim().replace(/;$/, '')
}
function owner(onYield?: (count: number) => void) {
  const writes: Uint8Array[] = [], sizes: number[] = [], yields: number[] = []
  const delivery = new TerminalLiveDelivery()
  const yieldWork = async () => { yields.push(sizes.length); onYield?.(sizes.length); await yieldTerminalWork() }
  const terminal = {
    cols: 80, rows: 24,
    options: { scrollback: 5000 },
    buffer: { normal: { length: 24 }, active: { type: 'normal', baseY: 0 } },
    resize(cols: number, rows: number) {
      this.cols = cols
      this.rows = rows
      sizes.push(cols)
    }
  }
  const bindings = {
    oscHandlers: new TerminalOscFraming(),
    incidents: null, // Diagnostics are outside this parser/work-order fixture.
    terminalCheckpointHistoryPolicy, terminalContinuationSteps, TERMINAL_REPLAY_RESIZES_PER_TASK, batchTerminalReplay, composeTerminalLiveOutputWrite,
    applyTerminalCheckpoint, terminalGridMatches, unicodeMatches: true,
    hydrateTerminalReplay, restoreTerminalCheckpoint, observationLifetime: new AbortController(),
    yieldTerminalWork: yieldWork,
    visibleRef: { current: true }, yieldReplay: yieldWork,
    viewport: { acceptOwnerSize: (size: { cols: number; rows: number }) => terminal.resize(size.cols, size.rows) },
    terminal,
    writeTerminal: async (bytes: Uint8Array) => { writes.push(bytes.slice()) },
    writeOutput: async (bytes: Uint8Array) => { writes.push(bytes.slice()) },
    delivery, liveOutputQueue: delivery.queue,
    backfillRetainedOutput: async () => { throw new Error('unexpected backfill') },
    setContinuationAbsence: () => {}, setHistoryPolicyFailure: () => {}, setParserIssue: () => {},
    canControlRunRef: { current: false }
  }
  const create = new Function(...Object.keys(bindings), `
    let cursor = 0, resizeRevision = 0, latestObservedOutputBytes = 0;
    let parserAppliedBytes, readingSeedId, continuationObservation, readingCutKnown = false;
    let disposed = false, continuationKnown = true, replayingContinuation = false, historyPolicyPending = false;
    const readyForLiveOutput = true;
    let droppedPendingThrough = 0, liveGapRedrawPending = false;
    let historyMarker, historicalSelection, liveDrainBoundary = null, pendingLiveRepair = null;
    const guardLiveReplies = ${arrow('guardLiveReplies')};
    const liveDrainAtBoundary = ${arrow('liveDrainAtBoundary')};
    const liveOutputCanDrain = ${arrow('liveOutputCanDrain')};
    const acceptUncontinuedSnapshot = () => { throw new Error('unexpected discontinuity') };
    const skipUnparsedOutput = ${arrow('skipUnparsedOutput')};
    const applyContinuation = ${arrow('applyContinuation')};
    const yieldLiveBatch = ${arrow('yieldLiveBatch')};
    const drainLiveOutput = ${arrow('drainLiveOutput')};
    return { applyContinuation, drainLiveOutput, dispose: () => { disposed = true; observationLifetime.abort() }, state: () => ({ cursor, resizeRevision }) };
  `)
  return { ...create(...Object.values(bindings)) as { applyContinuation(snapshot: unknown, preserve?: boolean): Promise<void>; drainLiveOutput(): Promise<void>; dispose(): void; state(): { cursor: number; resizeRevision: number } }, writes, sizes, yields, delivery }
}
const enc = new TextEncoder()
function attachment(data: Uint8Array, resizes: Array<{ throughByte: number; resizeRevision: number; size: { cols: number; rows: number } }> = []) {
  return { run: { runId: 'original', latestOutputBytes: data.length }, resizeRevision: resizes.length,
    terminal: { type: 'basic-vt', checkpoint: { runId: 'original', throughByte: 0, resizeRevision: 0, size: { cols: 80, rows: 24 }, restoreSize: { cols: 80, rows: 24 }, historyPolicy: { status: 'observed' as const, scrollbackRows: 10_000 }, restoreScrollbackRows: null, resizeAfterRestoreBytes: 1 }, restoreBytes: enc.encode('R'), resizes },
    replay: data.length ? [{ startByte: 0, endByte: data.length, dataBytes: data }] : [] }
}

describe('Terminal protocol and production work bounds', () => {
  it('splits an oversized first live event within the byte bound and keeps exact cursor through snapshot admission', () => {
    const data = enc.encode('A'.repeat(65534) + '中\x1b[31m' + 'B'.repeat(131072))
    const queue = new TerminalLiveOutputQueue()
    queue.admit({ startByte: 17, endByte: 17 + data.length, dataBytes: data })
    const outputs: Uint8Array[] = []; let cursor = 17
    while (queue.length) {
      const taken = queue.take()
      const composed = composeTerminalLiveOutputWrite(taken.batch, cursor)
      expect(composed.dataBytes.length).toBeLessThanOrEqual(65536)
      expect(composed.gap).toBe(false)
      outputs.push(composed.dataBytes); cursor = composed.cursor
      expect(queue.byteLength).toBe(17 + data.length - cursor)
    }
    expect(Buffer.concat(outputs)).toEqual(Buffer.from(data))
    expect(cursor).toBe(17 + data.length)
    queue.admit({ startByte: 0, endByte: data.length, dataBytes: data })
    queue.take(100)
    const pending = [...queue][0] as { startByte: number; endByte: number; dataBytes: Uint8Array }
    expect(pending.startByte).toBe(100)
    queue.admitSnapshot({ run: { latestOutputBytes: 100 }, resizeRevision: 0, terminal: { type: 'unknown', reason: 'origin_unknown' }, replay: [] } as unknown as AgentMuxRunAttachment)
    expect([...queue][0]).toEqual(pending)
    expect(queue.take(23).batch[0]!.startByte).toBe(100)
  })

  it('drains one oversized live event in bounded writes and accounts for its wait and both batches', async () => {
    const view = owner()
    const dataBytes = enc.encode('x'.repeat(65535) + '中')
    view.delivery.admit({ startByte: 0, endByte: dataBytes.length, dataBytes }, false)
    await view.drainLiveOutput()
    expect(view.writes.map(bytes => bytes.length)).toEqual([65536, 2])
    expect(Buffer.concat(view.writes).equals(dataBytes)).toBe(true)
    expect(view.state().cursor).toBe(dataBytes.length)
    expect(view.delivery.queue.byteLength).toBe(0)
    expect(view.delivery.snapshot()).toMatchObject({
      events: 1, bytes: dataBytes.length, queueWait: { count: 1 }, compose: { count: 2 }
    })
  })

  it('actual continuation coalesces only contiguous data while keeping resize barriers and raw cursors', async () => {
    const view = owner()
    const raw = enc.encode('abcd')
    const snapshot = attachment(raw, [{ throughByte: 2, resizeRevision: 1, size: { cols: 91, rows: 24 } }])
    snapshot.replay = Array.from(raw, (_, i) => ({ startByte: i, endByte: i + 1, dataBytes: raw.subarray(i, i + 1) }))
    await view.applyContinuation(snapshot)
    expect(view.writes.map(bytes => new TextDecoder().decode(bytes))).toEqual(['R', 'ab', 'cd'])
    expect(view.sizes).toEqual([80, 91])
    expect(view.state()).toEqual({ cursor: 4, resizeRevision: 1 })
    const many = owner(), bytes = enc.encode('x'.repeat(100))
    const small = attachment(bytes)
    small.replay = Array.from(bytes, (_, i) => ({ startByte: i, endByte: i + 1, dataBytes: bytes.subarray(i, i + 1) }))
    await many.applyContinuation(small)
    expect(many.writes).toHaveLength(2)
    expect(many.writes[1]).toEqual(bytes)
  })

  it('actual continuation does not aggregate across raw gaps and stops after disposal at a yield', async () => {
    const gap = owner()
    await gap.applyContinuation({ run: { runId: 'original', latestOutputBytes: 4 }, resizeRevision: 0,
      terminal: { type: 'unknown', reason: 'origin_unknown' },
      replay: [{ startByte: 0, endByte: 1, dataBytes: enc.encode('a') }, { startByte: 3, endByte: 4, dataBytes: enc.encode('b') }] })
    expect(gap.writes.map(data => new TextDecoder().decode(data))).toEqual(['a', 'b'])
    expect(gap.state().cursor).toBe(4)
    let disposed: ReturnType<typeof owner>
    disposed = owner(count => { if (count > 1) disposed.dispose() })
    const resizes = Array.from({ length: 40 }, (_, i) => ({ throughByte: 0, resizeRevision: i + 1, size: { cols: 90 + i, rows: 24 } }))
    await disposed.applyContinuation(attachment(new Uint8Array(), resizes))
    expect(disposed.sizes.length).toBe(17)
    expect(disposed.state().resizeRevision).toBe(16)
  })

  it.each([false, true])('a retired observation cannot acknowledge an unfinished raw replay (preserve %s)', async preserve => {
    let view: ReturnType<typeof owner>
    view = owner(() => { if (view.yields.length === (preserve ? 1 : 2)) view.dispose() })
    await view.applyContinuation(attachment(new Uint8Array(TERMINAL_REPLAY_BATCH_BYTES + 1)), preserve)
    expect(view.writes.map(bytes => bytes.length)).toEqual(preserve ? [TERMINAL_REPLAY_BATCH_BYTES] : [1, TERMINAL_REPLAY_BATCH_BYTES])
    expect(view.state().cursor).toBe(0)
  })

  it('actual continuation and live geometry drains yield before all changed grids finish', async () => {
    const resizes = Array.from({ length: 40 }, (_, i) => ({ throughByte: 0, resizeRevision: i + 1, size: { cols: 90 + i, rows: 24 } }))
    const view = owner(); await view.applyContinuation(attachment(new Uint8Array(), resizes))
    expect(view.yields.some(count => count > 1 && count < 41)).toBe(true)
    expect(view.sizes).toEqual([80, ...resizes.map(resize => resize.size.cols)])
    const live = owner(); resizes.forEach(resize => live.delivery.admit(resize, false))
    await live.drainLiveOutput()
    expect(live.yields.some(count => count > 0 && count < 40)).toBe(true)
    expect(live.sizes).toEqual(resizes.map(resize => resize.size.cols))
    expect(live.state().resizeRevision).toBe(40)
    expect(live.delivery.queue.length).toBe(0)
  })
})

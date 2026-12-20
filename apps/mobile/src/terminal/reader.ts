import { applyTerminalCheckpoint, terminalGridMatches } from '@agentmux/terminal-semantics'
import type { AgentMuxClientEvent, AgentMuxRunAttachment, AgentMuxRunRef } from '@agentmux/core'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { terminalCheckpointHistoryPolicy, terminalContinuationSteps } from '@agentmux/core/terminal-continuation'
import { TerminalLiveOutputQueue, composeTerminalLiveOutputWrite, terminalLiveOutputChunk, type TerminalByteSnapshot } from '@agentmux/client-ui/terminal/live-output'
import { TERMINAL_REPLAY_RESIZES_PER_TASK, batchTerminalReplay, hydrateTerminalReplay, restoreTerminalCheckpoint, terminalHistoryBoundary, yieldTerminalWork } from '@agentmux/client-ui/terminal/replay'

export type MobileTerminalCanvas = {
  options: { scrollback?: number }
  write(data: Uint8Array, callback: () => void): void
  reset(): void
  resize(cols: number, rows: number): void
  scrollToLine(line: number): void
  readonly cols: number
  readonly rows: number
  readonly buffer: { active: { type: 'normal' | 'alternate'; length: number; baseY: number; viewportY: number }; normal: { length: number } }
}
export type MobileTerminalReading = { phase: 'pending' | 'reading' | 'paused' | 'unavailable'; message: string; notice: string | null; historyBoundary: string | null }
type ReaderClient = Pick<AgentMuxHostedClient, 'onEvent' | 'reattachAgent' | 'releaseRunAttachment'> &
  Partial<Pick<AgentMuxHostedClient, 'agentSession' | 'readAgentSession' | 'readRunReplay'>>
const DEADLINE_MS = 6_000
const sameRun = (left: AgentMuxRunRef, right: AgentMuxRunRef) => left.runId === right.runId

/** One passive parser and one consumer's observation. No process, Input or PTY-size methods exist on this port. */
export function createMobileTerminalReader({ client, agentSessionId, canvas, report, sameSource = () => true, scrollback = 10_000 }: {
  client: ReaderClient; agentSessionId: string; canvas: MobileTerminalCanvas
  report(reading: MobileTerminalReading): void; sameSource?(): boolean; scrollback?: number
}) {
  let queue = new TerminalLiveOutputQueue()
  let visible = false, closed = false, ready = false
  let visibilityRevision = 0, freshParser = true
  let cancelLookup: (() => void) | undefined
  let cursor = 0, resizeRevision = 0
  let expected: AgentMuxRunRef | null = null, acquired: AgentMuxRunRef | null = null
  let noticeRun: AgentMuxRunRef | null = null
  let transition: Promise<void> | null = null, pendingRead: Promise<AgentMuxRunAttachment> | null = null
  let activeDrain: Promise<void> | null = null
  let omitted = false, geometryKnown = false
  let scheduled: ReturnType<typeof setTimeout> | null = null
  const writes = new Set<() => void>()
  let reading: MobileTerminalReading = { phase: 'pending', message: '正在读取终端输出…', notice: null, historyBoundary: null }
  const publish = (change: Partial<MobileTerminalReading>) => {
    if (closed) return
    const next = { ...reading, ...change }
    if (next.phase !== reading.phase || next.message !== reading.message || next.notice !== reading.notice || next.historyBoundary !== reading.historyBoundary) { reading = next; report(reading) }
  }
  const boundary = () => publish({ historyBoundary: terminalHistoryBoundary(canvas.buffer.active, canvas.rows, canvas.options.scrollback ?? scrollback) })
  const write = (bytes: Uint8Array) => new Promise<void>(resolve => {
    if (closed || bytes.byteLength === 0) return resolve()
    // If an unavailable checkpoint kept the old screen intact, clear it only
    // once there are verified live bytes for the new parser.
    if (freshParser) { canvas.reset(); freshParser = false }
    const settled = () => { writes.delete(settled); resolve() }
    writes.add(settled)
    canvas.write(bytes, settled)
  })
  const problem = (step: string, error: unknown) => {
    const message = `${step}未完成，当前画面保留。这不代表终端已退出。${error instanceof Error ? error.message : String(error)}`
    publish({ phase: ready ? 'reading' : 'unavailable', message, notice: message })
  }

  async function applySnapshot(snapshot: TerminalByteSnapshot) {
    if (!expected || !sameRun(snapshot.run, expected) || snapshot.run.agentSessionId !== agentSessionId) throw new Error('返回的输出不属于这个终端。')
    if (snapshot.run.latestOutputBytes < cursor || snapshot.resizeRevision < resizeRevision) return
    // Exhaust validation before touching the canvas. A synthetic seed never acknowledges its encoded length.
    const steps = [...batchTerminalReplay(terminalContinuationSteps(snapshot))]
    const historyPolicy = snapshot.terminal.type === 'basic-vt' ? terminalCheckpointHistoryPolicy(snapshot.terminal.checkpoint) : null
    const preserve = historyPolicy?.status === 'unavailable' && geometryKnown && snapshot.terminal.type === 'basic-vt' &&
      snapshot.terminal.checkpoint.throughByte <= cursor && !steps.some(step => step.type === 'resized' &&
        step.resizeRevision > resizeRevision && step.throughByte < cursor)
    // A new SDK can reuse this canvas but starts its parser cursor at zero.
    // Keep the retained screen through validation. Raw replay has no restore
    // step of its own to replace the previous parser.
    if (historyPolicy?.status === 'unavailable' && !preserve) {
      cursor = Math.max(cursor, snapshot.run.latestOutputBytes)
      resizeRevision = snapshot.resizeRevision
      ready = true
      problem('终端历史读取', new Error(historyPolicy.message))
      return
    }
    const distance = canvas.buffer.active.baseY - canvas.buffer.active.viewportY
    const known = snapshot.terminal.type === 'basic-vt'
    if (freshParser && !known) canvas.reset()
    freshParser = false
    if (!known) geometryKnown = false
    if (!known && snapshot.gap) {
      omitted = true
      cursor = Math.max(cursor, snapshot.gap.firstAvailableByte)
    }
    let geometrySteps = 0
    for (const step of steps) {
      if (closed) return
      if (step.type === 'read-position') continue
      if (step.type === 'restore') {
        if (preserve) continue
        const checkpoint = step.checkpoint
        if (historyPolicy?.status !== 'observed') return
        canvas.reset()
        const gridMatches = await applyTerminalCheckpoint(canvas, checkpoint, step.restoreBytes, {
          scrollbackRows: historyPolicy.scrollbackRows,
          write: bytes => restoreTerminalCheckpoint(bytes, write),
          isCancelled: () => closed
        })
        if (closed) return
        cursor = step.checkpoint.throughByte
        resizeRevision = step.checkpoint.resizeRevision
        geometryKnown = gridMatches
        omitted = false
      } else if (step.type === 'resized') {
        if (preserve && step.resizeRevision <= resizeRevision) continue
        canvas.resize(step.size.cols, step.size.rows)
        geometryKnown &&= terminalGridMatches(canvas, step.size)
        resizeRevision = step.resizeRevision
        if (++geometrySteps >= TERMINAL_REPLAY_RESIZES_PER_TASK) {
          geometrySteps = 0
          await yieldTerminalWork()
        }
      } else {
        geometrySteps = 0
        const composed = composeTerminalLiveOutputWrite(step.chunks, cursor)
        omitted ||= composed.gap
        if (composed.dataBytes.byteLength) {
          await hydrateTerminalReplay([{ dataBytes: composed.dataBytes, endByte: composed.cursor }], write)
          if (closed) return
        }
        cursor = composed.cursor
      }
    }
    if (closed) return
    if (geometryKnown && distance > 0) canvas.scrollToLine(Math.max(0, canvas.buffer.active.baseY - distance))
    ready = true
    if (historyPolicy?.status === 'unavailable') {
      problem('终端历史读取', new Error(historyPolicy.message))
      boundary()
      return
    }
    const message = omitted ? '部分原始输出未能恢复。当前画面继续阅读；可重新核实输出，Mac 上的输入与运行不受影响。'
      : !geometryKnown ? '正在阅读原始输出；历史终端尺寸尚未核实，画面采用本机阅读网格。Mac 的运行与尺寸保持不变。'
        : '已读取终端输出。'
    // A valid old-Run snapshot cannot resolve the Core-confirmed replacement Run's notice.
    const awaitingRun = noticeRun !== null && !sameRun(snapshot.run, noticeRun)
    if (!awaitingRun) noticeRun = null
    publish({ phase: 'reading', message, notice: awaitingRun ? reading.notice : omitted || !geometryKnown ? message : null })
    boundary()
  }

  async function recover(throughByte: number): Promise<boolean> {
    if (!expected || pendingRead) return false
    if (!client.readRunReplay) {
      problem('保留输出读取', new Error('原连接尚未提供历史回放，当前输出仍可继续阅读。'))
      return false
    }
    const run = { ...expected }
    const operation = client.readRunReplay(run, cursor, 'terminal')
    pendingRead = operation
    void operation.finally(() => { if (pendingRead === operation) pendingRead = null }).catch(() => {})
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const snapshot = await Promise.race([operation, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('保留输出读取仍未返回；当前观察不因此停止。')), DEADLINE_MS)
      })])
      if (closed) return false
      await applySnapshot(snapshot)
      return cursor >= throughByte
    } catch (error) { if (!closed) { omitted = true; problem('保留输出读取', error) }; return false }
    finally { clearTimeout(timer) }
  }

  function schedule() {
    if (closed || !visible || !ready || activeDrain || scheduled !== null || !queue.length) return
    scheduled = setTimeout(() => {
      scheduled = null
      void runDrain()
    }, 0)
  }

  function runDrain(refresh = false): Promise<void> {
    activeDrain ??= drain(refresh).finally(() => { activeDrain = null; schedule() })
    return activeDrain
  }

  async function drain(refresh: boolean) {
    if (closed || !visible) return
    try {
      if (refresh) await recover(cursor)
      while (!closed && visible && ready && queue.length) {
        const item = queue.take()
        if (item.snapshot) {
          const snapshot = item.snapshot.snapshot
          if (snapshot.terminal.type !== 'basic-vt' && snapshot.run.latestOutputBytes > cursor) {
            // The shared queue keeps unknown continuation metadata only. Read missing original
            // bytes from our parser cursor, never the SDK's observed/publication cursor.
            if (!await recover(snapshot.run.latestOutputBytes)) problem('输出恢复核实', new Error('部分输出还没补全，当前画面保留。'))
          } else await applySnapshot(snapshot)
          continue
        }
        if (item.resize) {
          const resize = item.resize
          if (resize.resizeRevision <= resizeRevision) continue
          if (resize.throughByte > cursor) await recover(resize.throughByte)
          if (closed) return
          if (resize.resizeRevision <= resizeRevision) continue
          if (resize.resizeRevision !== resizeRevision + 1 || resize.throughByte !== cursor) {
            omitted = true; geometryKnown = false
            problem('终端尺寸顺序核实', new Error('历史字节或尺寸发生缺口；本机画面只反映已收到的输出。'))
          }
          canvas.resize(resize.size.cols, resize.size.rows)
          if (!terminalGridMatches(canvas, resize.size)) {
            geometryKnown = false
            problem('终端尺寸核实', new Error('阅读画布无法使用原终端尺寸，格子位置待确认。'))
          }
          resizeRevision = resize.resizeRevision
        } else {
          let composed = composeTerminalLiveOutputWrite(item.batch, cursor)
          if (composed.gap) { await recover(composed.cursor); composed = composeTerminalLiveOutputWrite(item.batch, cursor) }
          if (closed) return
          if (composed.gap) { omitted = true; problem('输出连续性核实', new Error('原始字节存在未恢复区间，当前新输出仍可阅读。')) }
          await write(composed.dataBytes)
          if (closed) return
          cursor = composed.cursor
        }
        boundary()
        await yieldTerminalWork()
      }
    } catch (error) { problem('终端画面恢复', error) }
  }
  function accept(event: AgentMuxClientEvent) {
    if (closed || !visible || !expected) return
    if (event.type === 'connection-state') {
      if (event.state !== 'restored') {
        const message = 'Mac 输出连接还没恢复，当前画面保留，终端状态未知。可以重新读取输出。'
        publish({ message, notice: message })
      }
      return
    }
    if (event.type === 'agent-session' && event.session.agentSessionId === agentSessionId && !sameRun(event.session.run, expected)) {
      noticeRun = { ...event.session.run }
      const message = '这个对话的终端已重新启动，当前画面来自上一次运行。可以重新读取输出。'
      publish({ message, notice: message })
      return
    }
    if (!('run' in event) || !event.run || !sameRun(event.run, expected) || 'agentSessionId' in event && event.agentSessionId && event.agentSessionId !== agentSessionId) return
    if (event.type === 'terminal-output') queue.admit(terminalLiveOutputChunk(event))
    else if (event.type === 'terminal-resized') queue.admit({ size: { cols: event.cols, rows: event.rows }, throughByte: event.throughByte, resizeRevision: event.resizeRevision })
    else if (event.type === 'terminal-snapshot') queue.admitSnapshot(event)
    else return
    schedule()
  }
  const unlisten = client.onEvent(accept)

  async function currentRun() {
    let session
    try { session = client.agentSession?.(agentSessionId) }
    catch (error) {
      // The Hosted directory can still be opening while exact reads are available.
      if (!client.readAgentSession) throw error
    }
    if (!session && client.readAgentSession) {
      // A point read holds no watch to release. The SDK has no cancellation
      // parameter here. End our wait when hidden, without touching an open watch.
      const lookupRevision = visibilityRevision
      const cancelled = new Promise<null>(resolve => { cancelLookup = () => resolve(null) })
      try { session = await Promise.race([client.readAgentSession(agentSessionId), cancelled]) }
      finally { cancelLookup = undefined }
      if (closed || lookupRevision !== visibilityRevision) return null
    }
    if (!session || session.agentSessionId !== agentSessionId) throw new Error('还没确认原对话的运行，请重新读取输出。')
    return { ...session.run }
  }

  function releaseOriginal(run: AgentMuxRunRef) {
    // This SDK can only release by Run ID. A rebound Runtime may already own
    // another observation with the same spelling.
    if (sameSource()) return client.releaseRunAttachment(run)
  }

  function reconcile(replace = false): Promise<void> {
    if (transition) return transition
    const revision = visibilityRevision
    const operation = (async () => {
      if (acquired && (!visible || closed || replace)) {
        const release = acquired; acquired = null; ready = false
        await releaseOriginal(release)
      }
      if (closed || !visible || acquired) return
      await activeDrain
      if (closed || !visible) return
      publish({ phase: 'pending', message: '正在读取终端输出…' })
      const timer = setTimeout(() => {
        const message = '终端输出还没返回，当前画面保留，终端状态未知。'
        publish({ message, notice: message })
      }, DEADLINE_MS)
      try {
        const next = await currentRun()
        if (!next || closed || !visible || !sameSource()) return
        if (expected && !sameRun(expected, next)) {
          // Core confirmed a different Run on this same Session. Finish the sole in-flight
          // parser write before resetting; queued bytes and cursors belong only to the old Run.
          ready = false
          queue = new TerminalLiveOutputQueue()
          pendingRead = null
          cursor = resizeRevision = 0; geometryKnown = omitted = false
          freshParser = true
        }
        expected = next
        const result = await client.reattachAgent(agentSessionId, cursor, 'terminal')
        if (!sameSource()) return
        const returned = result.attachment.run
        if (result.session.agentSessionId !== agentSessionId || returned.agentSessionId !== agentSessionId || !sameRun(returned, result.session.run)) {
          throw new Error('返回的输出与原对话不匹配。')
        }
        if (!sameRun(returned, expected)) {
          // The SDK acquired the current Run for this Session. Its bytes cannot
          // continue our old cursor, but its exact watch is still ours to close.
          await releaseOriginal({ runId: returned.runId })
          throw new Error('终端已切换运行，请重新读取输出。')
        }
        acquired = { ...expected }
        if (!visible || closed) {
          const release = acquired; acquired = null
          await releaseOriginal(release)
          return
        }
        await applySnapshot(result.attachment)
      } finally { clearTimeout(timer) }
    })().catch(error => { problem('终端观察握手', error) }).finally(() => {
      if (transition === operation) transition = null
      if (acquired && (!visible || closed) || !closed && visible && !acquired && revision !== visibilityRevision) void reconcile()
      else schedule()
    })
    transition = operation
    return operation
  }
  report(reading)
  return {
    setVisible(value: boolean) {
      if (visible === value) return
      visibilityRevision += 1
      visible = value
      if (!value) {
        cancelLookup?.()
        publish({ phase: 'paused', message: '终端阅读已暂停。' })
      }
      void reconcile()
    },
    async retry() {
      if (closed || !visible) return
      try {
        const previous = acquired
        if (cancelLookup) return
        const next = !transition && previous ? await currentRun() : previous
        if (closed || !visible || previous !== acquired || previous && !next) return
        const replacing = previous && next && !sameRun(next, previous)
        if (transition || pendingRead && !replacing) {
          const message = '仍在等待原终端的输出回执，当前画面保留。'
          publish({ message, notice: message })
          return
        }
        await activeDrain
        if (closed || transition || !visible || previous !== acquired) return
        if (!acquired || replacing) await reconcile(Boolean(replacing))
        else await runDrain(true)
      } catch (error) { problem('重新读取输出', error) }
    },
    facts: () => ({ cursor, resizeRevision, queuedItems: queue.length, acquired: acquired ? { ...acquired } : null }),
    async dispose() {
      if (closed) { await transition; return }
      closed = true; visible = false; cancelLookup?.(); unlisten(); clearTimeout(scheduled ?? undefined)
      for (const settle of writes) settle()
      await transition
      await reconcile()
    }
  }
}

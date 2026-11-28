import {
  AgentProviderRegistry
} from './agent-provider.js'
import {
  AgentTerminalScreen,
  AgentTerminalScreenEvidence,
  type AgentTerminalScreenEvidenceEvent
} from './agent-terminal-screen.js'
import type { CtxmuxAdapterAttachment, CtxmuxRunAdapter } from './ctxmux-run-adapter.js'
import { AgentMuxError, agentMuxCancellationError } from './errors.js'
import type { AgentMuxAgentSession, AgentMuxTerminalCheckpoint } from './types.js'
import { terminalContinuationSteps } from './terminal-continuation.js'

// One-time frame metadata lookback, in bytes, independent of retained history.
// It reuses the existing 64 KiB initial observation budget; a missing complete
// pair stays unknown until a real later frame, never a guessed frame or a Run cap.
const FRAME_OBSERVATION_LOOKBACK_BYTES = 64 * 1024

type ScreenInvalidation = {
  runId: string | null
  source: 'resize' | 'rebuild' | 'run-replaced' | 'discard' | 'disconnect'
  beforeGeneration: number
  generation: number
  // Only a continuous chain of owner-confirmed same-Run invalidations can continue a read.
  recoverableFromGeneration: number | null
}

class ScreenObservationInvalidated extends AgentMuxError {
  constructor(readonly invalidation: ScreenInvalidation, phase: 'handshake' | 'registered-wait') {
    super('Terminal screen observation was invalidated.', 'AGENT_PROMPT_READINESS_CANCELLED',
      JSON.stringify({ ...invalidation, phase }))
  }
}

type ScreenEvidenceDeps = {
  kernel: CtxmuxRunAdapter
  providers: AgentProviderRegistry
}
type FrameCheckpoint = Pick<AgentMuxTerminalCheckpoint, 'throughByte' | 'resizeRevision'>

/**
 * 有界屏幕证据 owner（f-23q8faabh / T-002）：每个活跃 Session 只保留一份长命增量 xterm 屏幕
 * 和一条持久 Attachment。提交与 readiness 观察共享 Runtime 的保真 checkpoint 与有序续读，
 * 首次与失效重建都消费公开 terminal continuation，此后只在已消费游标之后增量续读；
 * 不为屏幕授权重放整段会话历史。ctxmux 仍是唯一字节权威：这里只有屏幕状态与帧游标，没有第二份
 * Run 字节史。失效（gap / Run 退出 / 观察错误 / resize / Run 更换）是粘性的，下一次观察
 * 丢弃重建。
 */
export class AgentScreenEvidenceStore {
  private readonly evidence = new Map<string, {
    runId: string
    frameFence?: { outputByte: number; resizeRevision: number }
    frameCheckpoint?: FrameCheckpoint
    evidence: AgentTerminalScreenEvidence
    close: () => void
  }>()

  private readonly builds = new Map<string, Promise<AgentTerminalScreenEvidence>>()
  private readonly frameReads = new Set<string>()

  /**
   * 每个 Session 的屏幕授权世代（作废或已观测 resize）。单调递增，只比相等：`build()` 在握手前记下世代，登记前再比一次。
   *
   * 为什么不能只靠 `evidence` / `builds` 两张表：作废（`discard` / `discardAll`）只能撤回**已登记**
   * 的证据，而一次 `build()` 从 `observeOutput` 发出到拿到 Attachment 之间是异步的。掉线正好落在
   * 这段窗口里时，作废看到的两张表里还没有这个 entry，随后握手返回、`build()` 把一具挂在**已死连线**
   * 上的证据登记进去——`failed` 是 false（掉线只会走 adapter 那个全局 errorListener，不会经由本次
   * 观察的 listener 置位它），于是 `ensure()` 的复用闸认为它可用，此后每一次观察都复用这具尸体、
   * 永远等不到字节。而「半死 daemon」恰恰就是让握手悬在途中的那种故障，所以这不是理论缝隙。
   *
   * 不随 `discard` 删除表项：删掉等于把世代重置回 0，会让一次**合法**的在途 build 误判成已作废。
   * 计数器按 Session 各一个整数，生命周期与会话相同。
   */
  private readonly generations = new Map<string, number>()
  private readonly invalidations = new Map<string, ScreenInvalidation>()

  constructor(private readonly deps: ScreenEvidenceDeps) {}

  async wait(
    session: AgentMuxAgentSession,
    outputBoundaryByte: number,
    requireOutputAfterBoundary: boolean,
    predicate: (screen: AgentTerminalScreen) => boolean,
    options: {
      timeoutMs?: number
      timeoutMessage: string
      terminalMessage: string
      signal?: AbortSignal
      requireFrameAfterBoundary?: boolean
      requireCompleteFrame?: boolean
      checkpointFrameFence?: { outputByte: number; resizeRevision: number }
    }
  ): Promise<number> {
    const observation = new AbortController()
    const deadline = options.timeoutMs === undefined ? undefined : Date.now() + options.timeoutMs
    const abort = (): void => observation.abort(agentMuxCancellationError(
      'Terminal screen observation was cancelled.', 'AGENT_PROMPT_READINESS_CANCELLED', options.signal?.reason
    ))
    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.signal?.aborted) abort()
    const timeout = options.timeoutMs === undefined ? undefined : setTimeout(() => {
      observation.abort(new AgentMuxError(options.timeoutMessage, 'AGENT_PROMPT_RENDER_TIMEOUT'))
    }, options.timeoutMs)
    const checkObservation = (): void => {
      if (options.signal?.aborted) abort()
      if (!observation.signal.aborted && deadline !== undefined && Date.now() >= deadline) {
        observation.abort(new AgentMuxError(options.timeoutMessage, 'AGENT_PROMPT_RENDER_TIMEOUT'))
      }
      observation.signal.throwIfAborted()
    }
    let cancel!: () => void
    const cancelled = new Promise<never>((_resolve, reject) => {
      cancel = () => reject(observation.signal.reason)
      observation.signal.addEventListener('abort', cancel, { once: true })
      if (observation.signal.aborted) cancel()
    })
    const read = async (): Promise<number> => {
      for (;;) {
        checkObservation()
        try {
          const evidence = await this.ensure(
            session,
            Math.max(0, outputBoundaryByte - FRAME_OBSERVATION_LOOKBACK_BYTES),
            options.checkpointFrameFence
          )
          // A cancelled handshake may finish later; it must not install an orphan waiter.
          checkObservation()
          return await evidence.wait({
            boundaryByte: outputBoundaryByte,
            requireOutputAfterBoundary,
            predicate,
            ...(options.requireCompleteFrame ? { requireCompleteFrame: true } : {}),
            timeoutMessage: options.timeoutMessage,
            terminalMessage: options.terminalMessage,
            signal: observation.signal,
            ...(options.requireFrameAfterBoundary === undefined
              ? {}
              : { requireFrameAfterBoundary: options.requireFrameAfterBoundary })
          })
        } catch (error) {
          checkObservation()
          const latest = this.invalidations.get(session.agentSessionId)
          if (!(error instanceof ScreenObservationInvalidated) ||
            error.invalidation.runId !== session.run.runId ||
            latest?.runId !== session.run.runId || latest.recoverableFromGeneration === null ||
            latest.recoverableFromGeneration > error.invalidation.beforeGeneration) throw error
          // Yield to cancellation and the one original deadline, even during a rapid rebuild storm.
          await new Promise<void>(resolve => setImmediate(resolve))
          checkObservation()
          const afterYield = this.invalidations.get(session.agentSessionId)
          if (afterYield?.runId !== session.run.runId || afterYield.recoverableFromGeneration === null ||
            afterYield.recoverableFromGeneration > error.invalidation.beforeGeneration) {
            throw this.invalidationError(session.agentSessionId, error.invalidation.beforeGeneration, 'registered-wait')
          }
        }
      }
    }
    try {
      // One budget includes attachment creation and the actual screen observation.
      return await Promise.race([read(), cancelled])
    } finally {
      if (timeout !== undefined) clearTimeout(timeout)
      options.signal?.removeEventListener('abort', abort)
      observation.signal.removeEventListener('abort', cancel)
    }
  }

  private async ensure(
    session: AgentMuxAgentSession,
    startByte: number,
    frameFence?: { outputByte: number; resizeRevision: number }
  ): Promise<AgentTerminalScreenEvidence> {
    for (;;) {
      const existing = this.evidence.get(session.agentSessionId)
      if (existing && existing.runId === session.run.runId && !existing.evidence.failed &&
        (!frameFence || existing.frameFence?.outputByte === frameFence.outputByte && existing.frameFence.resizeRevision === frameFence.resizeRevision)) {
        return existing.evidence
      }
      const building = this.builds.get(session.agentSessionId)
      if (!building) break
      await building
    }
    const build = this.build(session, startByte, frameFence)
    this.builds.set(session.agentSessionId, build)
    try {
      return await build
    } finally {
      if (this.builds.get(session.agentSessionId) === build) {
        this.builds.delete(session.agentSessionId)
      }
    }
  }

  private async build(
    session: AgentMuxAgentSession,
    startByte: number,
    frameFence?: { outputByte: number; resizeRevision: number }
  ): Promise<AgentTerminalScreenEvidence> {
    const previous = this.evidence.get(session.agentSessionId)
    this.discard(session.agentSessionId, {
      source: previous && previous.runId !== session.run.runId ? 'run-replaced' : 'rebuild',
      runId: session.run.runId
    })
    const generation = this.generations.get(session.agentSessionId) ?? 0
    const matcher = this.deps.providers.get(session.providerId).terminalPromptRender
    let evidence: AgentTerminalScreenEvidence | null = null
    const pending: AgentTerminalScreenEvidenceEvent[] = []
    const forward = (event: AgentTerminalScreenEvidenceEvent): void => {
      if (evidence) evidence.accept(event)
      else pending.push(event)
    }
    const invalidationError = (): Error => {
      // A real terminal failure queued during a superseded handshake must
      // not disappear when the same-Run geometry invalidation is continued.
      const failure = pending.find(event => event.type === 'gap' || event.type === 'error' || event.type === 'exit')
      if (failure?.type === 'error') return failure.error
      if (failure?.type === 'gap') return new AgentMuxError('Terminal screen evidence was evicted from CtxMux replay.', 'OUTPUT_GAP')
      if (failure?.type === 'exit') return new AgentMuxError('The observed Agent Run exited.', 'AGENT_PROMPT_RENDER_FAILED')
      return this.invalidationError(session.agentSessionId, generation, 'handshake')
    }
    const observation = await this.deps.kernel.observeOutput(session.run.runId, startByte, (event) => {
      if (event.type === 'data') {
        forward(event)
      } else if (event.type === 'gap') {
        forward({ type: 'gap' })
      } else if (event.type === 'resized') {
        // External Runtime clients can resize this Run without Core's discard.
        // Fence an already-read authorization synchronously; ordered resize
        // still updates this one incremental screen and clears its old frame.
        if (evidence && !evidence.failed) this.generations.set(session.agentSessionId,
          (this.generations.get(session.agentSessionId) ?? 0) + 1)
        forward({ type: 'resized', cols: event.cols, rows: event.rows,
          throughByte: event.throughByte, resizeRevision: event.resizeRevision })
      } else if (event.type === 'error') {
        forward({ type: 'error', error: event.error })
      } else if (event.type === 'exit') {
        forward({ type: 'exit' })
      }
    }, 'terminal')
    // 握手期间被作废了（掉线 / Run 更换）：这条 Attachment 挂在已经死掉的连线上，登记它就是留一具
    // `failed === false` 的尸体给 `ensure()` 复用。关掉它并抛，让调用方走与「观察被取消」相同的出口。
    if ((this.generations.get(session.agentSessionId) ?? 0) !== generation) {
      const error = invalidationError()
      await observation.close().catch(() => {})
      throw error
    }
    const checkpoint = observation.terminal.type === 'basic-vt' ? observation.terminal.checkpoint : undefined
    const size = checkpoint?.size ?? (observation.run.cols === null || observation.run.rows === null ? null
      : { cols: observation.run.cols, rows: observation.run.rows })
    if (size === null) {
      await observation.close().catch(() => {})
      throw new AgentMuxError(
        'Terminal screen evidence has no owner-confirmed size.',
        'TERMINAL_SIZE_UNKNOWN'
      )
    }
    const built = new AgentTerminalScreenEvidence(
      size.cols,
      size.rows,
      matcher ? { start: matcher.frameStart, end: matcher.frameEnd } : null,
      checkpoint?.throughByte ?? observation.gap?.firstAvailableByte ?? startByte,
      startByte === 0 && observation.gap === null && observation.resizeRevision === 0,
      checkpoint?.resizeRevision ?? observation.resizeRevision
    )
    try {
      for (const step of terminalContinuationSteps(observation)) {
        if (step.type === 'read-position') continue
        if (step.type === 'resized') built.accept({ ...step, cols: step.size.cols, rows: step.size.rows })
        else built.accept(step)
      }
    } catch (error) {
      built.dispose()
      await observation.close().catch(() => {})
      throw error
    }
    evidence = built
    for (const event of pending.splice(0)) built.accept(event)
    // 失效时立刻关掉 Attachment，别让一条死观察挂着资源等下一次 ensure 才回收。
    const unsubscribe = built.subscribe(() => {
      if (!built.failed) return
      unsubscribe()
      void observation.close().catch(() => {})
    })
    const runId = session.run.runId
    const frameCheckpoint = matcher && checkpoint && checkpoint.throughByte > 0
      ? { throughByte: checkpoint.throughByte, resizeRevision: checkpoint.resizeRevision } : undefined
    this.evidence.set(session.agentSessionId, {
      runId,
      ...(frameFence ? { frameFence: { ...frameFence } } : {}),
      ...(frameCheckpoint ? { frameCheckpoint } : {}),
      evidence: built,
      close: () => {
        unsubscribe()
        void observation.close().catch(() => {})
      }
    })
    if (frameCheckpoint) void this.readFrameHistory(session.agentSessionId, runId, frameCheckpoint)
    return built
  }

  private async readFrameHistory(agentSessionId: string, runId: string, { throughByte, resizeRevision }: FrameCheckpoint): Promise<void> {
    if (this.frameReads.has(runId)) return
    this.frameReads.add(runId)
    let frames: CtxmuxAdapterAttachment
    try {
      frames = await this.deps.kernel.replay(runId, Math.max(0, throughByte - FRAME_OBSERVATION_LOOKBACK_BYTES), 'raw')
    } catch {
      // The ordered attachment can still observe the next complete frame.
      return
    } finally {
      // Release and resolve the recipient in the same turn. A handshake that
      // has yet to register can then start its own read after this one settles.
      this.frameReads.delete(runId)
    }
    if (frames.gap !== null || frames.run.runId !== runId || frames.run.latestOutputBytes < throughByte) return
    const current = this.evidence.get(agentSessionId)
    if (current?.runId !== runId || !current.frameCheckpoint ||
      current.frameCheckpoint.throughByte !== throughByte || current.frameCheckpoint.resizeRevision !== resizeRevision) return
    const frameFence = current.frameFence
    const geometryBoundary = resizeRevision === 0 ? 0
      : frameFence?.resizeRevision === resizeRevision ? frameFence.outputByte : undefined
    current.evidence.accept({ type: 'frame-history', chunks: frames.replay, resizeRevision, geometryBoundaryByte: geometryBoundary })
  }

  /**
   * 当前 session 的屏幕授权世代。每次 `discard(sessionId)` 或在线 resize +1（也包括 `build()` 首行的
   * 隐式 discard）。**这是 admission 用来判「本轮读屏期间是否发生过 discard / resize」的唯一稳定标识**：
   *
   *   const g = store.generation(sid)
   *   await store.wait(...)                     // predicate 或 timeout
   *   if (store.generation(sid) !== g) → **本次观察作废**（当 degraded 处理，别当 ready/busy）
   *
   * 这条 accessor 存在的唯一理由是解「顺序吞噬」（docs/reviews/prompt-admission-cutover-plan.md
   * §顺序吞噬 candidate d）：admission 先跑，若因 upstream discard 拿到 CANCELLED 就消化掉、
   * 后跑的 confirmRenderOrDegrade 就再也拿不到该信号，只能等 10s 完整 TERMINAL_PROMPT_RENDER_TIMEOUT
   * 完整超时。用 generation 让**两个消费者都能独立观测到 discard 发生过**、各自走自己的降级路径。
   *
   * Read-only：调用者不得写它。故意不返 `readonly`——number 是值类型，没有可变面。
   */
  generation(agentSessionId: string): number {
    return this.generations.get(agentSessionId) ?? 0
  }

  private invalidationError(agentSessionId: string, generation: number,
    phase: 'handshake' | 'registered-wait'): ScreenObservationInvalidated {
    const invalidation = this.invalidations.get(agentSessionId)
    return new ScreenObservationInvalidated({
      runId: invalidation?.runId ?? null, source: invalidation?.source ?? 'discard',
      beforeGeneration: generation, generation: this.generation(agentSessionId),
      recoverableFromGeneration: invalidation?.recoverableFromGeneration ?? null
    }, phase)
  }

  discard(agentSessionId: string, cause?: {
    source: ScreenInvalidation['source']; runId: string
  }): void {
    // 世代**无条件**递增，且排在早退之前：在途的 build 此刻还没有 entry，只有让它的世代过期才拦得住
    // 它事后登记（见 `generations` 的说明）。写成「有 entry 才递增」会让那条路径原封不动地留着。
    const beforeGeneration = this.generation(agentSessionId)
    const generation = beforeGeneration + 1
    const previous = this.invalidations.get(agentSessionId)
    const recoverable = cause?.source === 'resize' || cause?.source === 'rebuild'
    this.invalidations.set(agentSessionId, {
      runId: cause?.runId ?? this.evidence.get(agentSessionId)?.runId ?? previous?.runId ?? null,
      source: cause?.source ?? 'discard', beforeGeneration, generation,
      recoverableFromGeneration: recoverable
        ? previous?.runId === cause.runId && previous.generation === beforeGeneration &&
          previous.recoverableFromGeneration !== null ? previous.recoverableFromGeneration : beforeGeneration
        : null
    })
    this.generations.set(agentSessionId, generation)
    const entry = this.evidence.get(agentSessionId)
    if (!entry) return
    this.evidence.delete(agentSessionId)
    entry.close()
    entry.evidence.dispose(this.invalidationError(agentSessionId, beforeGeneration, 'registered-wait'))
  }

  discardAll(): void {
    // 两张表都要遍历：`evidence` 是已登记的（要关 Attachment、要 dispose），`builds` 是握手在途的
    // ——它一个 entry 都还没有，作废它的唯一手段就是让世代过期。只扫前者会漏掉整条在途路径。
    for (const agentSessionId of new Set([
      ...this.evidence.keys(),
      ...this.builds.keys()
    ])) {
      this.discard(agentSessionId, { source: 'disconnect', runId: this.evidence.get(agentSessionId)?.runId ?? '' })
    }
    this.builds.clear()
  }
}

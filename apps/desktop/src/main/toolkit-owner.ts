import { AGENT_OBSERVATION_TOOL_ID } from '@agentmux/core/output-throughput'
import { MachineOutputObservation } from './machine-output-observation.js'
import { parseToolkitSnapshot, parseToolkitPerformanceRecoveryInput, type ToolkitPerformanceRecoveryInput } from '@agentmux/core/toolkit'
import { parseToolkitResultDocument } from '@agentmux/core/toolkit-result-document'
import { openToolkitResultChannel } from '@agentmux/core/toolkit-result-channel'
import { mintObjectId } from '@agentmux/core/object-id'
import { dirname, join } from 'node:path'
import { AgentMuxError, createMachineOutputReader, DurableWriteError, type AgentMuxClientEvent, type AgentMuxPreparedTerminal, type AgentMuxRunRef, type TerminalCreationInspection } from '@agentmux/core'
import { AGENTMUX_CONTROL_MAX_MESSAGE_BYTES, parseMetricsObservation, AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS, type AgentMuxToolkitPort,
  type AgentMuxNameContext, type ToolkitRequest, type ToolkitResult, type ToolkitSnapshot, type ToolkitMetricsSnapshot,
} from '@agentmux/core/control'
import { ToolkitFailureCapture, toolkitFailureError, parseToolkitPerformanceFailure, parseToolkitPerformanceFailureDetails,
  type ToolkitPerformanceIssue, type ToolkitPerformanceFailure, type ToolkitPerformanceFailureDetails, type ToolkitPerformanceFailureStage } from '@agentmux/core/toolkit-performance-failure'
import { readPerformanceScript, type PerformanceLaunch } from './toolkit-asset.js'
import { bundledToolkitIds, bundledToolkitTool, bundledToolkitTools, bundledToolkitScript } from './toolkit-bundled.js'
import type { ToolkitCreationTarget, ToolkitRunPort } from './toolkit-run-port.js'
import { CustomToolkitOwner } from './toolkit-custom-owner.js'
import { executeToolkitConfig, prepareToolkitConfig, toolkitTools } from './toolkit-config.js'
import type { ConfigOwner } from './config-owner.js'
import type { AppConfig } from '../shared/contracts.js'
import { USAGE_SAMPLE_INTERVAL_MS } from '../shared/process-usage.js'
import { ToolkitReceiptStore } from './toolkit-receipt-store.js'
import { PerformanceFailureStore } from './toolkit-performance-failure-store.js'
import { readToolkitPackageMetadata } from './toolkit-package.js'

type CleanupIntent = 'idle' | 'stop' | 'observe'
type Lease = { includeFailureEvidence: boolean; snapshot(value: ToolkitSnapshot): void; end(error?: Error): void; release(): void }
type Execution = { id: string; ref: AgentMuxRunRef | null; port: ToolkitRunPort | null; ended: boolean
  creationPending: boolean; admissionSaved: boolean; receiptUnconfirmed: boolean; cleanupConfirmed: boolean; terminalConfirmed: boolean
  captureFailure: boolean; stage: ToolkitPerformanceFailureStage; frame: ToolkitFailureCapture | null
  failureDetails: ToolkitPerformanceFailureDetails | null; frameStart: number
  channel: Awaited<ReturnType<typeof openToolkitResultChannel>> | null; runReady: Promise<void>; ready(): void
  drainTimer: ReturnType<typeof setTimeout> | null
  exit: { code: number | null; signal: string | null } | null
  terminalCursor: number; terminalCapture: ToolkitFailureCapture | null
  lastAppObservedAt: number | null; cursor: number; buffer: string; decoder: TextDecoder; sequence: number }
type PerformanceAdmission = Pick<ToolkitMetricsSnapshot, 'executionId' | 'run' | 'reason' | 'startedAt'>
type Recovery = { invocationId: string; admission: PerformanceAdmission; failure: ToolkitPerformanceFailure | null }
type PerformanceReceipt = { schema: 'agentmux.performance.receipt.v1'; admission: PerformanceAdmission | null; recoveries?: Recovery[] }
/** Observation state only. Core/ctxmux remains the sole Run and process owner. */
export class PerformanceToolkitOwner implements AgentMuxToolkitPort {
  private readonly leases = new Set<Lease>()
  private manual = false
  private closed = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectDelay = USAGE_SAMPLE_INTERVAL_MS
  private starting: Promise<void> | null = null
  private stopping: { intent: CleanupIntent; done: Promise<void> } | null = null
  private loaded: Promise<void> | null = null
  private execution: Execution | null = null
  private failure: ToolkitPerformanceFailure | null = null
  private recoveries: Recovery[] = []
  private value: ToolkitMetricsSnapshot = { schema: 'agentmux.toolkit.v1', kind: 'metrics', toolId: 'performance', executionId: null,
    run: null, state: 'idle', reason: null, startedAt: null, observedAt: null, observation: null,
    document: null, diagnostics: { captureEnabled: false, failureEvidence: 'none', droppedWrites: 0, lastFailure: null, persistence: 'not-requested', issue: null, cleanupIssue: null }, manual: false, consumerCount: 0, sequence: 0, trend: [] }
  constructor(private readonly args: { openRunPort(): Promise<ToolkitRunPort>; launch(): PerformanceLaunch
    enabled(): boolean; failures?: Pick<PerformanceFailureStore, 'read' | 'save'>; receipts: Pick<ToolkitReceiptStore, 'read' | 'save'>; mainPid?: number; now?: () => number }) {}
  get current(): ToolkitMetricsSnapshot { return this.snapshot() }
  private snapshot(includeFailureEvidence = false, value = this.value, failure = this.failure): ToolkitMetricsSnapshot {
    const retained = failure !== null && this.hasFailureEvidence(failure) ||
      value.diagnostics.issue?.message != null || value.diagnostics.cleanupIssue?.message != null ||
      value.diagnostics.output?.terminal != null || value.diagnostics.output?.stderr != null
    const safeIssue = (issue: ToolkitPerformanceIssue | null) => issue === null ? null : { ...issue, message: null }
    const diagnostics = { ...value.diagnostics,
      lastFailure: includeFailureEvidence ? failure : failure ? this.safeFailure(failure) : null,
      issue: includeFailureEvidence ? value.diagnostics.issue : safeIssue(value.diagnostics.issue),
      cleanupIssue: includeFailureEvidence ? value.diagnostics.cleanupIssue : safeIssue(value.diagnostics.cleanupIssue),
      ...(value.diagnostics.output ? { output: includeFailureEvidence ? value.diagnostics.output :
        { ...value.diagnostics.output, terminal: null, stderr: null } } : {}),
      failureEvidence: retained ? (includeFailureEvidence ? 'included' as const : 'retained' as const) : 'none' as const }
    return structuredClone({ ...value, diagnostics, ...(value === this.value ? {
      manual: this.manual, consumerCount: this.leases.size,
      ...(this.reconnectTimer ? { reason: 'Metrics collection ended. Reconnecting automatically.' } : {}),
      ...(this.recoveries.length ? { previousUnknownExecutionId: this.recoveries.at(-1)!.admission.executionId! } : {}) } : {}) })
  }
  private hasFailureEvidence(failure: ToolkitPerformanceFailure) {
    return failure.details.bytes !== null || failure.details.error.stack !== null || failure.details.error.message !== null || (failure.details.diagnosticOutput?.length ?? 0) > 0
  }
  private safeFailure(failure: ToolkitPerformanceFailure): ToolkitPerformanceFailure {
    return { ...failure, details: { ...failure.details, bytes: null, ...(failure.details.diagnosticOutput ? { diagnosticOutput: [] } : {}), error: { ...failure.details.error, message: null, stack: null } } }
  }
  private publish() {
    let safe: ToolkitMetricsSnapshot | undefined, evidence: ToolkitMetricsSnapshot | undefined
    for (const lease of [...this.leases]) {
      try { lease.snapshot(lease.includeFailureEvidence ? (evidence ??= this.snapshot(true)) : (safe ??= this.current)) }
      catch { lease.release() }
    }
  }
  private issue(operation: ToolkitPerformanceIssue['operation'], error: unknown): ToolkitPerformanceIssue {
    const { message, code } = toolkitFailureError(error)
    return { operation, message, code, phase: error instanceof DurableWriteError ? error.phase : null }
  }
  private wanted() { return !this.closed && (this.manual || this.leases.size > 0) }
  private hasUnconfirmedAdmission() {
    return this.value.state === 'unknown' && this.execution?.id === this.value.executionId &&
      (this.execution.admissionSaved || this.execution.receiptUnconfirmed)
  }
  private newExecution(id: string): Execution {
    let ready!: () => void
    const runReady = new Promise<void>(resolve => { ready = resolve })
    return { id, ref: null, port: null, ended: false, creationPending: false, admissionSaved: false,
      receiptUnconfirmed: false, cleanupConfirmed: false, terminalConfirmed: false, captureFailure: false, stage: 'launch', frame: null,
      channel: null, runReady, ready, drainTimer: null, exit: null, terminalCursor: 0, terminalCapture: null,
      failureDetails: null, frameStart: 0, lastAppObservedAt: null,
      cursor: 0, buffer: '', decoder: new TextDecoder('utf-8', { fatal: true }), sequence: 0 }
  }
  private async load(): Promise<void> {
    if (!this.loaded) this.loaded = (async () => {
      void this.loadFailure()
      try {
        const receipt = await this.args.receipts.read('performance') as PerformanceReceipt | null
        if (receipt !== null && (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
          receipt.schema !== 'agentmux.performance.receipt.v1' || !Object.hasOwn(receipt, 'admission') ||
          Object.keys(receipt).some(key => !['schema', 'admission', 'recoveries'].includes(key)))) {
          throw new AgentMuxError('Performance receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
        }
        if (receipt?.recoveries !== undefined) {
          if (!Array.isArray(receipt.recoveries)) throw new AgentMuxError('Performance recovery records are invalid.', 'CONTROL_PROTOCOL_ERROR')
          const ids = new Set<string>(), invocations = new Set<string>()
          for (const entry of receipt.recoveries) {
            if (!entry || Object.keys(entry).sort().join() !== 'admission,failure,invocationId') throw new AgentMuxError('Performance recovery record is invalid.', 'CONTROL_PROTOCOL_ERROR')
            this.parseAdmission(entry.admission)
            parseToolkitPerformanceRecoveryInput({ invocationId: entry.invocationId, expectedExecutionId: entry.admission.executionId }, 'CONTROL_PROTOCOL_ERROR')
            if (entry.failure !== null) parseToolkitPerformanceFailure(entry.failure)
            if (ids.has(entry.admission.executionId!) || invocations.has(entry.invocationId)) throw new AgentMuxError('Performance recovery identity is ambiguous.', 'CONTROL_PROTOCOL_ERROR')
            ids.add(entry.admission.executionId!); invocations.add(entry.invocationId)
          }
        }
        const value = receipt && receipt.admission !== null ? this.parseAdmission(receipt.admission) : null
        this.recoveries = receipt?.recoveries ?? []
        if (value === null) {
          if (this.value.state === 'unknown' && !this.execution) {
            this.value = { ...this.value, state: 'idle', reason: null }
            this.publish()
          }
          return
        }
        const execution = this.newExecution(value.executionId)
        execution.ref = value.run === null ? null : { runId: value.run.runId }
        execution.creationPending = execution.ref === null
        execution.admissionSaved = true; execution.ended = true
        this.execution = execution
        this.value = { ...value, reason: value.reason ?? 'Previous Performance execution outcome needs confirmation.' }
        this.publish()
      } catch (error) {
        this.value.state = 'unknown'
        this.value.reason = 'Performance admission is unconfirmed: ' + String(error instanceof Error ? error.message : error).slice(0,4000)
        this.loaded = null
      }
    })()
    return await this.loaded
  }
  private parseAdmission(admission: PerformanceAdmission): ToolkitMetricsSnapshot & { executionId: string; startedAt: number } {
    if (!admission || typeof admission !== 'object' || Array.isArray(admission) ||
      Object.keys(admission).sort().join() !== 'executionId,reason,run,startedAt') throw new AgentMuxError('Performance admission is invalid.', 'CONTROL_PROTOCOL_ERROR')
    const value = parseToolkitSnapshot({ ...this.value, ...admission, state: 'unknown' })
    if (value.kind !== 'metrics' || value.executionId === null || value.startedAt === null ||
      value.run !== null && value.run.hostId !== 'local') throw new AgentMuxError('Performance admission identity is invalid.', 'CONTROL_PROTOCOL_ERROR')
    return value as ToolkitMetricsSnapshot & { executionId: string; startedAt: number }
  }
  private failureLoaded: Promise<void> | null = null
  private loadFailure(): Promise<void> {
    if (!this.failureLoaded) this.failureLoaded = (async () => {
      if (!this.args.failures) return
      try {
        const failure = await this.args.failures.read()
        // A late disk read cannot replace this process's new original failure.
        if (failure && this.failure === null) {
          this.failure = failure
          this.value.diagnostics = { ...this.value.diagnostics, lastFailure: this.safeFailure(failure),
            failureEvidence: this.hasFailureEvidence(failure) ? 'retained' : 'none', persistence: 'observed-on-disk' }
        }
        if (this.value.diagnostics.issue?.operation === 'read-failure') this.value.diagnostics.issue = null
      } catch (error) {
        this.failureLoaded = null
        if (this.failure === null) this.value.diagnostics.issue = this.issue('read-failure', error)
      }
      this.publish()
    })()
    return this.failureLoaded
  }
  private async save(execution: Execution): Promise<void> {
    execution.receiptUnconfirmed = true
    const receipt: PerformanceReceipt = { schema: 'agentmux.performance.receipt.v1', admission: {
      executionId: execution.id, run: execution.ref === null ? null : { hostId: 'local', runId: execution.ref.runId },
      startedAt: this.value.startedAt, reason: this.value.reason },
      ...(this.recoveries.length ? { recoveries: this.recoveries } : {}) }
    await this.args.receipts.save('performance', receipt)
    execution.admissionSaved = true; execution.receiptUnconfirmed = false
  }
  private allowed(signal: AbortSignal) {
    if (signal.aborted) throw new AgentMuxError('Toolkit consumer cancelled.', 'CONTROL_CANCELLED')
    if (this.closed) throw new AgentMuxError('Toolkit owner closed.', 'CONTROL_UNAVAILABLE')
    if (!this.args.enabled()) throw new AgentMuxError('Performance is disabled.', 'CONTROL_UNAVAILABLE')
  }
  async execute(request: ToolkitRequest, signal: AbortSignal): Promise<ToolkitResult> {
    if (request.operation !== 'toolkit.list' && request.toolId !== 'performance') throw new AgentMuxError('Toolkit tool is unknown.', 'INVALID_CONTROL_REQUEST')
    if (request.operation === 'toolkit.list') return { operation: request.operation, tools: [{ kind: 'metrics', toolId: 'performance', name: 'Performance', readonly: true }] }
    if (request.operation === 'toolkit.script') return { operation: request.operation, script: await readPerformanceScript(this.args.launch()) }
    await this.load()
    if (request.operation === 'toolkit.get') {
      await this.loadFailure()
      if (request.executionId !== undefined && request.executionId !== this.value.executionId) {
        const index = this.recoveries.findIndex(entry => entry.admission.executionId === request.executionId)
        const record = this.recoveries[index]
        if (!record) throw new AgentMuxError('The requested Performance execution is not retained.', 'CONTROL_TARGET_UNAVAILABLE')
        const historical = { ...this.parseAdmission(record.admission), manual: false, consumerCount: 0,
          observation: null, document: null, observedAt: null, sequence: 0, trend: [],
          diagnostics: { captureEnabled: false, failureEvidence: 'none' as const, droppedWrites: 0,
            lastFailure: null, persistence: record.failure ? 'observed-on-disk' as const : 'not-requested' as const, issue: null, cleanupIssue: null },
          ...(index > 0 ? { previousUnknownExecutionId: this.recoveries[index - 1]!.admission.executionId! } : {}) }
        return { operation: request.operation, snapshot: this.snapshot(request.includeFailureEvidence === true, historical, record.failure) }
      }
      return { operation: request.operation, snapshot: this.snapshot(request.includeFailureEvidence === true) }
    }
    if (request.operation === 'toolkit.run') {
      this.allowed(signal)
      if (request.input !== undefined) {
        const input = parseToolkitPerformanceRecoveryInput(request.input)
        await this.loadFailure()
        await this.ensure(false, input, signal)
        return { operation: request.operation, snapshot: this.current }
      }
      await this.quiesce('observe')
      if (this.value.state === 'unknown') throw new AgentMuxError('Previous tool outcome is unconfirmed: ' + this.value.reason, 'CONTROL_UNAVAILABLE')
      // Admission is the explicit write. A lost receipt is unknown, not an implicit undo.
      this.cancelReconnect()
      this.manual = true
      await this.ensure()
      return { operation: request.operation, snapshot: this.current }
    }
    if (request.operation === 'toolkit.stop') {
      this.manual = false
      for (const lease of [...this.leases]) { lease.release(); lease.end() }
      await this.quiesce('stop')
      return { operation: request.operation, snapshot: this.current }
    }
    throw new AgentMuxError('Watch requires the Toolkit subscription port.', 'INVALID_CONTROL_REQUEST')
  }
  async subscribe(_toolId: 'performance', snapshot: Lease['snapshot'], end: Lease['end'], signal: AbortSignal, options?: { captureFailure?: true; includeFailureEvidence?: true }) {
    await this.load()
    this.allowed(signal)
    let released = false
    const lease: Lease = { includeFailureEvidence: options?.includeFailureEvidence === true, snapshot, end, release: () => {
      if (released) return
      released = true; signal.removeEventListener('abort', lease.release); this.leases.delete(lease)
      if (!this.leases.size) this.cancelReconnect()
      this.publish(); void this.quiesce()
    } }
    this.leases.add(lease); signal.addEventListener('abort', lease.release, { once: true })
    if (signal.aborted) lease.release()
    try {
      await this.observe(options?.captureFailure === true, lease)
      if (this.hasUnconfirmedAdmission()) {
        this.allowed(signal)
        if (released) throw new AgentMuxError('Toolkit observation ended before establishment.', 'CONTROL_UNAVAILABLE')
      }
      if (!released && !signal.aborted) snapshot(this.snapshot(lease.includeFailureEvidence))
      else lease.release()
      return { dispose: lease.release }
    } catch (error) { lease.release(); throw error }
  }
  private async observe(captureFailure: boolean, reader?: Lease) {
    await this.quiesce('observe')
    if (this.hasUnconfirmedAdmission() || this.reconnectTimer) return
    try { await this.ensure(captureFailure) }
    catch (error) {
      // A recorded creation failure is observable, never permission to retry.
      if ((reader && !this.leases.has(reader)) || !this.hasUnconfirmedAdmission() || !this.execution?.ended ||
        this.failure?.executionId !== this.execution.id) throw error
    }
  }
  private pendingPort() {
    const execution = this.execution
    return execution?.stage === 'run-port' && !execution.ended && !execution.admissionSaved &&
      !execution.receiptUnconfirmed && !execution.port ? execution : null
  }
  async runtimeRestored(): Promise<void> {
    const original = this.execution
    if (!original || !this.leases.size || this.closed) return
    // A restoration can race the rejected port promise. Let that attempt publish
    // first, then resume only the same reader's unfinished connection check.
    if (this.starting && this.pendingPort()) await this.starting.catch(() => {})
    if (this.stopping?.intent === 'observe') await this.stopping.done
    if (this.execution !== original || this.starting || !this.leases.size || !this.args.enabled()) return
    if (this.pendingPort() || (original.ref && this.value.diagnostics.cleanupIssue?.operation === 'open-run-port'))
      await this.observe(original.captureFailure)
  }
  private beginObservation(captureFailure: boolean, invocationId?: string) {
    let id: string
    if (invocationId) id = invocationId
    else do { id = mintObjectId() } while (id === this.value.executionId || this.recoveries.some(entry => entry.invocationId === id || entry.admission.executionId === id))
    const execution = this.newExecution(id)
    execution.captureFailure = captureFailure
    this.execution = execution
    this.value = { ...this.value, executionId: id, run: null, state: 'starting', reason: null,
      startedAt: (this.args.now ?? Date.now)(), observation: null, document: null, observedAt: null, sequence: 0, trend: [],
      diagnostics: { ...this.value.diagnostics, captureEnabled: captureFailure, cleanupIssue: null,
        output: { executionId: id, run: null, terminalBytes: 0, stderrBytes: 0, terminalGap: false, terminal: null, stderr: null } } }
    return execution
  }
  private async ensure(captureFailure = false, recovery?: ToolkitPerformanceRecoveryInput, signal?: AbortSignal): Promise<void> {
    if (this.stopping) await this.stopping.done
    if (!this.wanted() && !recovery) return
    if (this.starting) {
      if (!recovery) return await this.starting
      try { await this.starting } catch { /* Reconcile this invocation against the retained handoff below. */ }
      return await this.ensure(captureFailure, recovery, signal)
    }
    if (recovery) {
      this.allowed(signal!)
      const retained = this.recoveries.find(entry => entry.invocationId === recovery.invocationId)
      if (retained) {
        if (retained.admission.executionId !== recovery.expectedExecutionId || this.value.executionId !== recovery.invocationId)
          throw new AgentMuxError('This recovery already belongs to its original execution. Inspect that execution without resending.', 'TOOLKIT_RECOVERY_CONFLICT')
        return
      }
      if (!this.hasUnconfirmedAdmission() || this.execution?.ref || !this.execution?.ended ||
          this.value.executionId !== recovery.expectedExecutionId ||
          this.recoveries.some(entry => entry.admission.executionId === recovery.invocationId) || this.value.executionId === recovery.invocationId)
        throw new AgentMuxError('The expected unknown Performance execution changed. Inspect the current observation.', 'TOOLKIT_RECOVERY_CONFLICT')
      this.recoveries = [...this.recoveries, { invocationId: recovery.invocationId,
        admission: { executionId: this.value.executionId, run: this.value.run, reason: this.value.reason, startedAt: this.value.startedAt },
        failure: this.failure === null ? null : structuredClone(this.failure) }]
      this.manual = true
    } else if (this.value.state === 'unknown') throw new AgentMuxError('Previous tool cleanup is unconfirmed: ' + this.value.reason, 'CONTROL_UNAVAILABLE')
    if (this.execution?.ref && !this.execution.ended) return
    const execution = this.pendingPort() ?? this.beginObservation(captureFailure, recovery?.invocationId)
    this.value.reason = null
    this.publish()
    const work = async () => {
      if (recovery) { execution.stage = 'admission'; await this.save(execution); this.allowed(signal!) }
      const launch = this.args.launch()
      execution.stage = 'launch'
      await readPerformanceScript(launch)
      if (!this.wanted() || execution.ended) return
      // Opening the port only observes the transport. Do not persist a possible
      // creation until we have a port, and never replay a dispatched operation.
      execution.stage = 'run-port'
      let port: ToolkitRunPort
      try { port = await this.args.openRunPort() }
      catch (error) {
        if (recovery || this.manual || execution.ended || !this.leases.size) throw error
        this.recordFailure(execution, error)
        this.value.reason = 'Waiting for the local Runtime. Sampling will start when it reconnects.'
        this.publish()
        return
      }
      execution.port = port
      if (!this.wanted() || execution.ended) return
      execution.stage = 'admission'
      if (!execution.admissionSaved) await this.save(execution)
      if (!this.wanted() || execution.ended) return
      execution.stage = 'result-channel'
      execution.channel = await openToolkitResultChannel({
        onBytes: async bytes => {
          // Kernel socket buffers provide backpressure until Core confirms the original Run.
          await execution.runReady
          if (!execution.ended && this.execution === execution) {
            try { this.bytes(execution, execution.cursor, execution.cursor + bytes.length, bytes) }
            catch (error) { this.fail(execution, error) }
          }
        },
        onEnd: async () => { await execution.runReady; this.outputEnded(execution) },
        onError: error => { if (!execution.ended) { execution.stage = 'result-channel'; this.fail(execution, error) } }
      })
      if (!this.wanted() || execution.ended) return
      if (recovery) this.allowed(signal!)
      execution.creationPending = true
      execution.stage = 'create'
      let run: Awaited<ReturnType<ToolkitRunPort['create']>>
      try { run = await port.create({ createOperationId: execution.id, workspacePath: launch.cwd,
        command: launch.runner, args: [launch.script, launch.cli], env: { ...launch.env, ...execution.channel.env, AGENTMUX_PERFORMANCE_CAPTURE_FAILURE: execution.captureFailure ? '1' : '0' }, cols: 80, rows: 24 },
      event => this.accept(execution, event)) }
      catch (error) {
        if (error instanceof AgentMuxError && error.creationFailure?.operationId === execution.id &&
            error.creationFailure.disposition === 'not_applied') execution.creationPending = false
        throw error
      }
      execution.ref = { runId: run.runId }
      execution.creationPending = false
      this.value.run = { hostId: 'local', runId: run.runId }
      this.value.diagnostics.output!.run = this.value.run
      execution.stage = 'admission'
      await this.save(execution)
      execution.ready()
      if (!this.wanted() || execution.ended) return
      execution.stage = 'attach'
      const attached = await port.attach(execution.ref, 0)
      if (attached.gap) this.value.diagnostics.output!.terminalGap = true
      for (const chunk of attached.replay) this.terminalBytes(execution, chunk.startByte, chunk.endByte, chunk.dataBytes)
      if (!execution.ended) {
        this.value.state = execution.exit ? 'unknown' : 'observing'
        this.publish()
      }
    }
    this.starting = work().catch(async error => {
      execution.ready()
      this.recordFailure(execution, error)
      this.manual = false; execution.ended = true
      this.value.state = execution.creationPending || execution.receiptUnconfirmed ? 'unknown' : 'failed'
      this.value.reason = String(error instanceof Error ? error.message : error).slice(0,4096)
      if (execution.admissionSaved && !execution.receiptUnconfirmed) {
        try { await this.save(execution) }
        catch (saveError) {
          this.value.state = 'unknown'
          this.value.reason = (this.value.reason + '; Performance receipt save is unconfirmed: ' +
            String(saveError instanceof Error ? saveError.message : saveError)).slice(0,4096)
        }
      }
      this.publish(); throw error
    }).finally(() => {
      this.starting = null
      if (!this.wanted() || execution.ended) void this.quiesce()
    })
    return await this.starting
  }
  private accept(execution: Execution, event: AgentMuxClientEvent) {
    if (this.execution !== execution || execution.ended) return
    try {
      if (event.type === 'terminal-output') {
        const range = event.evidence.outputByteRange
        this.terminalBytes(execution, range.startByte, range.endByte, event.dataBytes)
      } else if (event.type === 'terminal-snapshot') {
        execution.stage = 'run-output-order'
        if (event.gap) this.value.diagnostics.output!.terminalGap = true
        for (const chunk of event.replay) this.terminalBytes(execution, chunk.startByte, chunk.endByte, chunk.dataBytes)
      } else if (event.type === 'agent-error') {
        execution.stage = 'run-event'
        const error = new AgentMuxError(event.message, event.code)
        execution.failureDetails = { stage: execution.stage, error: toolkitFailureError(error, execution.captureFailure), bytes: null, exit: null,
          eventOrigin: { source: event.evidence.source, observedAt: event.evidence.observedAt, run: event.evidence.run ?? null } }
        throw error
      } else if (event.type === 'process-state' && event.state !== 'running') {
        execution.exit = { code: event.exitCode ?? null, signal: event.exitSignal ?? null }
        // An exit event may precede the socket's final bytes. Drain that actual
        // stream before deciding its outcome; exit never invents a result frame.
        if (!execution.channel?.connected) this.outputEnded(execution)
        else {
          this.value.state = 'unknown'; this.value.reason = 'Run exited; final Toolkit result-channel bytes are still draining.'; this.publish()
          // A dead producer cannot keep readers observing forever. Use the existing
          // ordinary observation wait budget; expiry reports incomplete/unknown EOF,
          // never a complete result or a new Run. Already received evidence is retained.
          execution.drainTimer ??= setTimeout(() => {
            execution.stage = 'result-channel'
            execution.failureDetails = { stage: execution.stage, error: toolkitFailureError(new AgentMuxError('Run exited but Toolkit result-channel EOF is unconfirmed; final output may be incomplete.', 'CONTROL_TIMEOUT'), execution.captureFailure), bytes: execution.frame?.value ?? null, exit: execution.exit }
            this.fail(execution, new AgentMuxError('Toolkit final output is unconfirmed after Run exit.', 'CONTROL_TIMEOUT'))
          }, AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS)
          execution.drainTimer.unref()
        }
      }
    } catch (error) { this.fail(execution, error) }
  }
  private outputEnded(execution: Execution) {
    if (execution.ended || this.execution !== execution) return
    if (execution.drainTimer) { clearTimeout(execution.drainTimer); execution.drainTimer = null }
    try {
      execution.stage = 'run-output-decode'
      execution.buffer += execution.decoder.decode()
      execution.stage = 'run-output-lf'
      if (execution.buffer.length) throw new AgentMuxError('Tool result channel ended without a complete LF frame.', 'CONTROL_PROTOCOL_ERROR')
      execution.stage = execution.exit ? 'process-exit' : 'result-channel'
      const error = new AgentMuxError(execution.exit ? 'Performance script exited.' : 'Toolkit result channel ended.', 'CONTROL_FAILED')
      execution.failureDetails = { stage: execution.stage, error: toolkitFailureError(error, execution.captureFailure), bytes: null, exit: execution.exit }
      throw error
    } catch (error) { this.fail(execution, error) }
  }
  private terminalBytes(execution: Execution, start: number, end: number, bytes: Uint8Array) {
    if (execution.ended || this.execution !== execution || end <= execution.terminalCursor) return
    const output = this.value.diagnostics.output!
    if (end - start !== bytes.length || start > execution.terminalCursor) { output.terminalGap = true; execution.terminalCapture = null }
    const fresh = bytes.subarray(Math.max(0, execution.terminalCursor - start))
    output.terminalBytes += fresh.length
    if (execution.captureFailure && fresh.length) {
      execution.terminalCapture ??= new ToolkitFailureCapture('toolkit-terminal', Math.max(start, execution.terminalCursor))
      execution.terminalCapture.append(fresh)
      output.terminal = execution.terminalCapture.value
    }
    execution.terminalCursor = end
    this.publish()
  }
  private bytes(execution: Execution, start: number, end: number, bytes: Uint8Array) {
    if (execution.ended || this.execution !== execution || end <= execution.cursor) return
    execution.stage = 'run-output-order'
    if (start > execution.cursor || end - start !== bytes.byteLength) throw new AgentMuxError('Tool output is not continuous ordered bytes.', 'CONTROL_PROTOCOL_ERROR')
    let offset = Math.max(0, execution.cursor - start)
    while (!execution.ended && offset < bytes.length) {
      const lf = bytes.indexOf(10, offset), next = lf < 0 ? bytes.length : lf + 1
      const part = bytes.subarray(offset, next)
      if (execution.captureFailure) {
        execution.frame ??= new ToolkitFailureCapture('toolkit-output', execution.frameStart)
        execution.frame.append(part)
      }
      execution.stage = 'run-output-decode'
      execution.buffer += execution.decoder.decode(part, { stream: true })
      execution.cursor = start + next
      offset = next
      execution.stage = 'run-output-lf'
      if (lf < 0) {
        if (Buffer.byteLength(execution.buffer) > AGENTMUX_CONTROL_MAX_MESSAGE_BYTES) throw new AgentMuxError('Incomplete Toolkit result exceeds budget.', 'CONTROL_PROTOCOL_ERROR')
        continue
      }
      const line = execution.buffer.slice(0, -1).replace(/\r$/u, '')
      execution.buffer = ''
      execution.stage = 'toolkit-json'
      if (Buffer.byteLength(line) > AGENTMUX_CONTROL_MAX_MESSAGE_BYTES) throw new AgentMuxError('Toolkit result exceeds budget.', 'CONTROL_PROTOCOL_ERROR')
      const frame = JSON.parse(line)
      execution.stage = 'toolkit-envelope'
      if (!frame || typeof frame !== 'object' || Array.isArray(frame) || frame.schema !== 'agentmux.toolkit.result.v1') throw new AgentMuxError('Toolkit result schema is invalid.', 'CONTROL_PROTOCOL_ERROR')
      if (frame.event === 'error') {
        if (Object.keys(frame).sort().join() !== 'event,failure,reason,schema') {
          throw new AgentMuxError('Toolkit error envelope is invalid.', 'CONTROL_PROTOCOL_ERROR')
        }
        const details = parseToolkitPerformanceFailureDetails(frame.failure)
        if (typeof frame.reason !== 'string' || frame.reason !== details.error.message ||
          !details.stage.startsWith('cli-') || (!execution.captureFailure && (details.bytes !== null || details.error.stack !== null || (details.diagnosticOutput?.length ?? 0) > 0))) {
          throw new AgentMuxError('Toolkit error origin is invalid.', 'CONTROL_PROTOCOL_ERROR')
        }
        execution.failureDetails = details
        throw new AgentMuxError(frame.reason, 'CONTROL_FAILED')
      }
      if (frame.event !== 'result' || Object.keys(frame).sort().join() !== 'diagnostics,document,event,payload,schema,sequence' ||
        frame.sequence !== execution.sequence + 1) throw new AgentMuxError('Toolkit result sequence or framing is invalid.', 'CONTROL_PROTOCOL_ERROR')
      const diagnostic = frame.diagnostics
      if (!diagnostic || typeof diagnostic !== 'object' || Array.isArray(diagnostic) ||
        Object.keys(diagnostic).sort().join() !== 'stderr,stderrBytes' || !Number.isSafeInteger(diagnostic.stderrBytes) || diagnostic.stderrBytes < 0) {
        throw new AgentMuxError('Toolkit diagnostic output is invalid.', 'CONTROL_PROTOCOL_ERROR')
      }
      if (diagnostic.stderr !== null) {
        const checked = parseToolkitPerformanceFailureDetails({ stage: 'cli-stderr', error: toolkitFailureError('diagnostic', false), bytes: diagnostic.stderr, exit: null })
        if (!execution.captureFailure || checked.bytes!.source !== 'metrics-rpc-stderr' || checked.bytes!.startByte !== 0 || checked.bytes!.endByte !== diagnostic.stderrBytes) {
          throw new AgentMuxError('Toolkit diagnostic source is invalid.', 'CONTROL_PROTOCOL_ERROR')
        }
      }
      this.value.diagnostics.output!.stderrBytes = diagnostic.stderrBytes
      this.value.diagnostics.output!.stderr = diagnostic.stderr
      execution.stage = 'metrics-payload'
      const observation = parseMetricsObservation(frame.payload)
      execution.stage = 'toolkit-document'
      const document = parseToolkitResultDocument(frame.document)
      execution.stage = 'metrics-scope'
      if (observation.scope.mainPid !== (this.args.mainPid ?? process.pid)) throw new AgentMuxError('Tool observation belongs to another Main owner.', 'CONTROL_PROTOCOL_ERROR')
      execution.sequence = frame.sequence
      this.reconnectDelay = USAGE_SAMPLE_INTERVAL_MS
      this.value.observation = observation; this.value.observedAt = observation.observedAt
      this.value.document = document
      this.value.sequence = frame.sequence
      this.value.state = execution.exit ? 'unknown' : 'observing'
      this.value.reason = execution.exit ? 'Run exited; final Toolkit result-channel bytes are still draining.' : null
      const app = observation.app
      if (app.state === 'available' && app.data && app.observedAt !== null &&
        (execution.lastAppObservedAt === null || app.observedAt > execution.lastAppObservedAt)) {
        execution.lastAppObservedAt = app.observedAt
        this.value.trend = [...this.value.trend, { observedAt: app.observedAt,
          appCpuPercent: app.data.cpuPercent, appRssKib: app.data.rssKib }].slice(-60)
      } else if (app.state !== 'available' && this.value.trend.length &&
        (this.value.trend.at(-1)!.appCpuPercent !== null || this.value.trend.at(-1)!.appRssKib !== null)) {
        // A real observation of unavailable source separates segments; it is not a sample.
        this.value.trend = [...this.value.trend, { observedAt: observation.observedAt,
          appCpuPercent: null, appRssKib: null }].slice(-60)
      }
      execution.frame = null; execution.frameStart = execution.cursor
      this.publish()
    }
    if (Buffer.byteLength(execution.buffer) > AGENTMUX_CONTROL_MAX_MESSAGE_BYTES) throw new AgentMuxError('Incomplete Toolkit result exceeds budget.', 'CONTROL_PROTOCOL_ERROR')
  }
  private recordFailure(execution: Execution, error: unknown) {
    if (this.failure?.executionId === execution.id) return
    // Creation callbacks may fail before their receipt. Keep null rather than borrow a nearby Run.
    const failure = { schema: 'agentmux.performance.failure.v1' as const, executionId: execution.id,
      run: execution.ref ? { hostId: 'local', runId: execution.ref.runId } : null, recordedAt: (this.args.now ?? Date.now)(),
      details: execution.failureDetails ?? { stage: execution.stage, error: toolkitFailureError(error, execution.captureFailure),
        bytes: execution.frame?.value ?? null, exit: null } }
    const supplemental = [this.value.diagnostics.output?.terminal, this.value.diagnostics.output?.stderr].filter(value => value != null)
    if (supplemental.length) failure.details = { ...failure.details, diagnosticOutput: [...(failure.details.diagnosticOutput ?? []), ...supplemental].filter((value, index, all) => all.findIndex(other => other.source === value.source) === index).slice(0, 2) }
    this.failure = failure
    this.value.diagnostics = { ...(this.value.diagnostics.output ? { output: this.value.diagnostics.output } : {}), captureEnabled: execution.captureFailure, failureEvidence: this.hasFailureEvidence(failure) ? 'retained' : 'none',
      droppedWrites: this.value.diagnostics.droppedWrites, lastFailure: this.safeFailure(failure),
      persistence: execution.captureFailure && this.args.failures ? 'pending' : 'not-requested', issue: null, cleanupIssue: null }
    if (execution.captureFailure && this.args.failures) {
      const failures = this.args.failures
      void Promise.resolve().then(() => failures.save(failure)).then(() => {
        if (this.failure !== failure) return
        this.value.diagnostics.persistence = 'confirmed'; this.publish()
      }, diagnosticError => {
        if (diagnosticError instanceof AgentMuxError && diagnosticError.code === 'TOOLKIT_DIAGNOSTIC_SUPERSEDED') {
          this.value.diagnostics.droppedWrites++; this.publish()
        }
        if (this.failure !== failure) return
        this.value.diagnostics.persistence = 'unconfirmed'; this.value.diagnostics.issue = this.issue('write-failure', diagnosticError)
        this.publish()
      })
    }
  }
  private cancelReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.reconnectDelay = USAGE_SAMPLE_INTERVAL_MS
  }
  private async reconnectAfterCleanup(execution: Execution) {
    // A reader outlives its read-only producer. Never repeat a create or overlap the original Run.
    await this.quiesce()
    if (this.execution || this.value.executionId !== execution.id || !this.leases.size || this.closed || !this.args.enabled()) return
    const delay = this.reconnectDelay
    this.reconnectDelay = Math.min(30_000, delay * 2)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.leases.size || this.closed || !this.args.enabled() || this.value.executionId !== execution.id) return
      // Failure capture is scoped to its original execution. A new sample uses ordinary diagnostics.
      void this.observe(false).catch(error => {
        if (!this.hasUnconfirmedAdmission()) this.endReaders(error)
      })
    }, delay)
    this.reconnectTimer.unref()
    this.publish()
  }
  private endReaders(error: unknown) {
    const reason = error instanceof Error ? error : new AgentMuxError(String(error), 'CONTROL_FAILED')
    for (const lease of [...this.leases]) { lease.release(); lease.end(reason) }
  }
  private fail(execution: Execution, error: unknown) {
    if (execution.ended || this.execution !== execution) return
    this.recordFailure(execution, error)
    if (execution.drainTimer) { clearTimeout(execution.drainTimer); execution.drainTimer = null }
    execution.ended = true; this.manual = false
    this.value.state = 'failed'; this.value.reason = toolkitFailureError(error).message
    this.publish()
    const details = execution.failureDetails
    // Only a complete exit report or a clean result EOF ends a producer. Protocol,
    // admission and incomplete-output failures stay on their original inspection paths.
    const producerEnded = (details?.stage === 'cli-eof' && details.exit !== null) ||
      details?.stage === 'process-exit' || (details?.stage === 'result-channel' && details.error.code === 'CONTROL_FAILED')
    if (producerEnded && execution.ref && this.leases.size) {
      void this.reconnectAfterCleanup(execution)
      return
    }
    this.endReaders(new AgentMuxError(this.value.reason, 'CONTROL_FAILED'))
    void this.quiesce()
  }
  private async quiesce(intent: CleanupIntent = 'idle'): Promise<void> {
    if (intent !== 'observe' && this.starting) {
      try { await this.starting } catch { /* Clean up the exact partial creation below. */ }
    }
    const execution = this.execution
    const pending = this.stopping
    if (pending) {
      await pending.done
      if (intent === 'stop' && pending.intent === 'observe' && this.execution === execution) await this.quiesce(intent)
      return
    }
    if (!execution || (this.wanted() && !execution.ended)) return
    const wasUnknown = this.value.state === 'unknown'
    if (intent === 'observe' && (!wasUnknown || !execution.ended || !execution.ref || execution.creationPending)) return
    if ((!execution.ref && execution.creationPending) ||
      (intent === 'idle' && (execution.receiptUnconfirmed || wasUnknown))) {
      execution.ready()
      const channel = execution.channel
      execution.channel = null
      this.value.state = 'unknown'
      this.publish()
      await channel?.close()
      return
    }
    if (!execution.ref && !execution.admissionSaved && !execution.receiptUnconfirmed) {
      execution.ended = true; this.execution = null; this.value.run = null; this.value.diagnostics.captureEnabled = false
      if (this.value.state !== 'failed' && this.value.state !== 'unknown') this.value.state = 'paused'
      this.publish(); return
    }
    execution.ended = true
    if (execution.drainTimer) { clearTimeout(execution.drainTimer); execution.drainTimer = null }
    execution.ready()
    const failed = this.value.state === 'failed'
    const done = Promise.resolve().then(async () => {
      if (intent !== 'observe') { this.value.state = 'stopping'; this.publish() }
      let operation: ToolkitPerformanceIssue['operation'] = 'open-run-port'
      try {
        const ref = execution.ref
        if (ref && !execution.cleanupConfirmed) {
          const port = execution.port ??= await this.args.openRunPort()
          try {
            if (execution.exit === null && !execution.terminalConfirmed) {
              operation = 'stop'
              if (wasUnknown) {
                const run = await port.status(ref)
                execution.terminalConfirmed = run?.state === 'exited' || run?.state === 'interrupted'
                if (intent === 'observe' && !execution.terminalConfirmed) {
                  this.value.diagnostics.cleanupIssue = null
                  this.value.reason = run?.state === 'running'
                    ? 'The previous sampling Run is still running.' : 'The previous sampling Run is unconfirmed.'
                  return
                }
              }
              if (!execution.terminalConfirmed) {
                try { await port.stop(ref) }
                catch (error) {
                  if (error instanceof AgentMuxError && error.code === 'CTXMUX_run_not_found') throw error
                  const run = await port.status(ref).catch(statusError => {
                    if (statusError instanceof AgentMuxError && statusError.code === 'CTXMUX_run_not_found') throw statusError
                    throw error
                  })
                  if (run?.state !== 'exited' && run?.state !== 'interrupted') throw error
                }
                execution.terminalConfirmed = true
              }
            }
            operation = 'release'
            await port.release(ref)
            operation = 'remove'
            await port.remove(ref)
          } catch (error) {
            if (!await port.confirmRemoved?.(ref, execution.id, error)) throw error
          }
          execution.cleanupConfirmed = true
        }
        // Closing the result channel also tells the producer to exit. The
        // original Native lifecycle operation must own that transition.
        operation = 'close-result-channel'
        await execution.channel?.close()
        execution.channel = null
        execution.receiptUnconfirmed = true
        operation = 'clear-admission'
        await this.args.receipts.save('performance', { schema: 'agentmux.performance.receipt.v1', admission: null,
          ...(this.recoveries.length ? { recoveries: this.recoveries } : {}) } satisfies PerformanceReceipt)
        execution.receiptUnconfirmed = false
        this.execution = null
        this.value.run = null
        this.value.diagnostics.captureEnabled = false
        this.value.diagnostics.cleanupIssue = null
        if (!failed) this.value.reason = null
        this.value.state = failed ? 'failed' : 'paused'
      } catch (error) {
        this.value.diagnostics.cleanupIssue = this.issue(operation, error)
        this.value.state = 'unknown'; this.value.reason = 'Tool cleanup is unconfirmed: ' + String(error instanceof Error ? error.message : error).slice(0,4000)
        if (intent !== 'observe' && !execution.receiptUnconfirmed) {
          try { await this.save(execution) }
          catch (saveError) { this.value.reason = (this.value.reason + '; receipt save is unconfirmed: ' +
            String(saveError instanceof Error ? saveError.message : saveError)).slice(0,4096) }
        }
      } finally { this.stopping = null; this.publish() }
    })
    this.stopping = { intent, done }
    await done
  }
  async dispose(): Promise<void> {
    this.closed = true; this.manual = false
    for (const lease of [...this.leases]) { lease.release(); lease.end() }
    await this.quiesce()
  }
}


/** Read-only observations and executable tools share the public Toolkit port. */
export class ToolkitOwner implements AgentMuxToolkitPort {
  private readonly output: MachineOutputObservation
  private readonly performance: PerformanceToolkitOwner
  private readonly custom: CustomToolkitOwner
  constructor(private readonly args: { openRunPort(): Promise<ToolkitRunPort>; launch(): PerformanceLaunch
    inspectCreation?(prepared: ToolkitCreationTarget, includeRetirementBlocker?: true): Promise<TerminalCreationInspection>
    retireTuiCreation?(prepared: AgentMuxPreparedTerminal, runtimeId: string): Promise<TerminalCreationInspection>
    enabled(): boolean; config: ConfigOwner; receiptPath: string; mainPid?: number; now?: () => number }) {
    this.output = new MachineOutputObservation(createMachineOutputReader(() => Object.values(args.config.current.executors)))
    const receipts = new ToolkitReceiptStore(args.receiptPath, () => ['performance', ...bundledToolkitIds, ...toolkitTools(args.config.current).map(tool => tool.id)])
    this.performance = new PerformanceToolkitOwner({ ...args, receipts, failures: new PerformanceFailureStore(join(dirname(args.receiptPath), 'toolkit-performance-failure.json')) })
    const launch = args.launch()
    this.custom = new CustomToolkitOwner({ config: args.config, openRunPort: args.openRunPort,
      ...(args.inspectCreation ? { inspectCreation: args.inspectCreation } : {}),
      ...(args.retireTuiCreation ? { retireTuiCreation: args.retireTuiCreation } : {}),
      runner: launch.runner, env: launch.env, snapshotRoot: join(dirname(args.receiptPath), 'toolkit-snapshots'), bundled: { ids: bundledToolkitIds, get: (current, id) => bundledToolkitTool(args.launch(), current, id) }, ...(args.now ? { now: args.now } : {}),
      receipts })
  }
  prepareConfig(current: AppConfig, next: AppConfig): Promise<AppConfig> {
    return prepareToolkitConfig(current, next, id => this.custom.guardDelete(id))
  }
  configurationChanged() { this.custom.configurationChanged() }
  /** Load enabled tools once; passive list/get/watch remain observations. */
  async load(): Promise<void> { await this.custom.loadConfigured() }
  async runtimeRestored(): Promise<void> {
    await Promise.all([this.performance.runtimeRestored(), this.custom.runtimeRestored()])
  }
  async execute(request: ToolkitRequest, signal: AbortSignal, context?: AgentMuxNameContext): Promise<ToolkitResult> {
    if (request.operation === 'toolkit.list') return { operation: request.operation, tools: [
      { kind: 'metrics', toolId: 'performance', name: 'Performance', readonly: true },
      { kind: 'throughput', toolId: AGENT_OBSERVATION_TOOL_ID, name: 'Agent observation', readonly: true },
      ...bundledToolkitTools(this.args.launch(), this.args.config.current).map(tool => ({ kind: 'script' as const, toolId: tool.id, name: tool.name, readonly: true, revision: tool.revision, icon: tool.icon, enabled: tool.enabled, statusBar: tool.statusBar, ...(tool.mode ? { mode: tool.mode } : {}), ...(tool.display ? { display: true } : {}) })),
      ...await Promise.all(toolkitTools(this.args.config.current).map(async tool => {
        if (!('kind' in tool)) return { kind: 'script' as const, toolId: tool.id, name: tool.name, readonly: false as const,
          revision: tool.revision, icon: tool.icon, enabled: tool.enabled, autoStart: tool.autoStart !== false, statusBar: tool.statusBar, ...(tool.showStatusMetric !== undefined ? { showStatusMetric: tool.showStatusMetric } : {}), ...(tool.mode ? { mode: tool.mode } : {}), ...(tool.display ? { display: true } : {}) }
        const base = { kind: 'package' as const, toolId: tool.id, readonly: false as const, configRevision: tool.revision,
          path: tool.packagePath, enabled: tool.enabled, autoStart: tool.autoStart !== false, statusBar: tool.statusBar,
          ...(tool.showStatusMetric !== undefined ? { showStatusMetric: tool.showStatusMetric } : {}) }
        try {
          const metadata = await readToolkitPackageMetadata(tool)
          return { ...base, availability: 'available' as const, name: metadata.manifest.name, icon: metadata.icon, reason: metadata.warning,
            ...(metadata.manifest.display ? { display: true } : {}) }
        } catch (error) {
          return { ...base, availability: 'unavailable' as const, name: null, icon: null,
            reason: String(error instanceof Error ? error.message : error).slice(0, 512) || 'Package metadata is unavailable.' }
        }
      }))
    ] }
    if (request.operation === 'toolkit.add' || request.operation === 'toolkit.update' || request.operation === 'toolkit.remove') {
      const result = await executeToolkitConfig(request, this.args.config)
      await this.load()
      return result
    }
    if (request.toolId === AGENT_OBSERVATION_TOOL_ID) {
      if (request.operation === 'toolkit.get') return { operation: request.operation, snapshot: await this.output.inspect(signal) }
      throw new AgentMuxError('Agent observation is read-only.', 'INVALID_CONTROL_REQUEST')
    }
    if (request.operation === 'toolkit.stop' && (request.cancelPendingLaunch || request.releasePendingLaunch)) {
      if (!request.executionId || request.toolId === 'performance') throw new AgentMuxError('Use the exact pending TUI execution.', 'INVALID_CONTROL_REQUEST')
      if (!context?.actor.verified || context.actor.kind !== 'device' || context.actor.id !== `local-user:${process.getuid?.() ?? 'current'}` ||
          context.location.callerSessionId || (context.transport !== 'unix' && context.transport !== 'electron-ipc')) {
        throw new AgentMuxError('Changing a pending launch requires a verified local user action.', 'CONTROL_PERMISSION_DENIED')
      }
      return { operation: request.operation, snapshot: await this.custom.changePendingLaunch(request.toolId, request.executionId,
        request.cancelPendingLaunch ? 'cancel' : 'release', signal) }
    }
    if (request.toolId === 'performance') return await this.performance.execute(request, signal)
    if (request.operation === 'toolkit.get') return { operation: request.operation, snapshot: await this.custom.get(request.toolId) }
    if (request.operation === 'toolkit.script') return { operation: request.operation, script: bundledToolkitScript(this.args.launch(), request.toolId) ?? await this.custom.script(request.toolId) }
    if (request.operation === 'toolkit.run') return { operation: request.operation, snapshot: await this.custom.run(request.toolId, request.input, signal) }
    if (request.operation === 'toolkit.evaluate') return { operation: request.operation, snapshot: await this.custom.evaluate(request.toolId, request.input, signal) }
    if (request.operation === 'toolkit.action') return { operation: request.operation, snapshot: await this.custom.action(request.toolId, request.actionId, request.input, signal) }
    if (request.operation === 'toolkit.stop') {
      if (request.executionId === undefined) throw new AgentMuxError('Stop requires a captured execution identity.', 'INVALID_CONTROL_REQUEST')
      return { operation: request.operation, snapshot: await this.custom.stop(request.toolId, request.executionId) }
    }
    throw new AgentMuxError('Watch requires the subscription port.', 'INVALID_CONTROL_REQUEST')
  }
  async subscribe(toolId: string, snapshot: (value: ToolkitSnapshot) => void, end: (error?: Error) => void, signal: AbortSignal, options?: { captureFailure?: true; includeFailureEvidence?: true; evaluateOnDisplay?: boolean }) {
    if (toolId === AGENT_OBSERVATION_TOOL_ID) return this.output.subscribe(snapshot, end, signal)
    return toolId === 'performance' ? await this.performance.subscribe('performance', snapshot, end, signal, options)
      : await this.custom.subscribe(toolId, snapshot, end, signal, options)
  }
  async dispose(): Promise<void> { this.output.dispose(); await Promise.all([this.performance.dispose(), this.custom.dispose()]) }
}

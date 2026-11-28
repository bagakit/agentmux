import { mintObjectId } from '@agentmux/core/object-id'
import { createHash } from 'node:crypto'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { AgentMuxError, parsePreparedTerminal, type AgentMuxPreparedTerminal, type AgentMuxClientEvent, type AgentMuxRun, type AgentMuxRunAttachment, type AgentMuxTerminalCreateInput, type TerminalCreationInspection } from '@agentmux/core'
import { openToolkitResultChannel } from '@agentmux/core/toolkit-result-channel'
import { parseToolkitResultDocument, TOOLKIT_RESULT_DOCUMENT_MAX_BYTES, type ToolkitResultDocument } from '@agentmux/core/toolkit-result-document'
import { AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS } from '@agentmux/core/control'
import { parseToolkitSnapshot, parseToolkitRunInput, parseToolkitActionInput, TOOLKIT_TEXT_MAX_BYTES, TOOLKIT_TEXT_MAX_JSON_BYTES,
  type ToolkitAdmission, type ToolkitConfirmedResult, type ToolkitRunInput,
  type ToolkitExecution, type ToolkitScriptSnapshot, type ToolkitDisplaySnapshot, type ToolkitToolDefinition, type ToolkitToolConfiguration, type ToolkitSnapshot } from '@agentmux/core/control'
import type { AppConfig } from '../shared/contracts.js'
import type { ConfigOwner } from './config-owner.js'
import { findToolkitTool, toolkitTools } from './toolkit-config.js'
import type { ToolkitCreationTarget, ToolkitRunPort } from './toolkit-run-port.js'
import type { ToolkitReceiptStore } from './toolkit-receipt-store.js'
import { captureToolkitPackage, readToolkitPackageSnapshot, writeToolkitPackageSnapshot, removeToolkitPackageSnapshot, type CapturedToolkitPackage } from './toolkit-package.js'

type Lease = { snapshot(value: ToolkitSnapshot): void; end(error?: Error): void; release(): void }
type Tool = { id: string; loading: Promise<void> | null; latest: ToolkitConfirmedResult | null; admission: ToolkitAdmission | null
  error: string | null; sourceError: string | null; definition: ToolkitToolDefinition | null; sequence: number; leases: Set<Lease>; live: Execution | null
  parent: Tool | null; display: Tool | null; displayReaders: number; saving: Promise<void>; successful: ToolkitConfirmedResult | null
  evaluationRequest: Promise<ToolkitSnapshot> | null; createIntent: unknown; loadError: string | null; launchSaveError: string | null
  pendingLaunch?: ToolkitScriptSnapshot['pendingLaunch']; preparationPending: boolean; releasedLaunches: ToolkitAdmission[]; manualStartRequired: boolean }
type Execution = { capture: CapturedToolkitPackage | null; snapshotRoot: string | null; tool: Tool; admission: ToolkitAdmission; port: ToolkitRunPort | null; cursor: number; rawBytes: number
  decoder: TextDecoder; replayText: string | null; failure: string | null; creating: boolean; attaching: boolean; ended: boolean; stopRequested: boolean
  terminalHint: boolean; uncertain: boolean; done: Promise<void>; complete(): void
  channel: Awaited<ReturnType<typeof openToolkitResultChannel>> | null; resultBytes: number; resultBuffer: string; resultDecoder: TextDecoder
  document: ToolkitResultDocument | null | undefined; resultError: string | null; resultEnded: boolean; resultReady: Promise<void>; endResult(): void
  drainTimer: ReturnType<typeof setTimeout> | null
  finishing: Promise<'running' | void> | null; starting: Promise<void> | null; stopSubmission: Promise<void> | null
  releaseLifecycle: (() => void) | null; statusAgain: boolean }
type LaneReceipt = { latestConfirmed: ToolkitConfirmedResult | null; admission: ToolkitAdmission | null; lastSucceeded?: ToolkitConfirmedResult; createIntent?: unknown
  preparationPending?: true; releasedLaunches?: ToolkitAdmission[]; manualStartRequired?: boolean }
type Receipt = LaneReceipt & { display?: LaneReceipt }
type PendingLaunchAction = { kind: 'cancel' | 'release'; signal: AbortSignal }
type Startup = { revision: string; running: boolean; again: boolean; observeOnly: boolean }
// A code unit may cost six JSON bytes; leave room for the fixed owner explanation.
const message = (error: unknown) => String(error instanceof Error ? error.message : error).slice(0, 512)
const ref = (execution: Execution) => {
  if (!execution.admission.run) throw new AgentMuxError('Tool Run identity is unconfirmed.', 'CONTROL_UNAVAILABLE')
  return { runId: execution.admission.run.runId }
}

/** User scripts share the existing RawRun port; closing a reader never changes execution admission. */
export class CustomToolkitOwner {
  private readonly tools = new Map<string, Tool>()
  private autoStartingTools = new Set<string>()
  private readonly unfinishedLoads = new Map<string, Startup>()
  private loadWork: Promise<void> = Promise.resolve()
  private closed = false
  constructor(private readonly args: { config: ConfigOwner; receipts: Pick<ToolkitReceiptStore, 'read' | 'save'>
    inspectCreation?(prepared: ToolkitCreationTarget, includeRetirementBlocker?: true): Promise<TerminalCreationInspection>
    retireTuiCreation?(prepared: AgentMuxPreparedTerminal, runtimeId: string): Promise<TerminalCreationInspection>
    openRunPort(): Promise<ToolkitRunPort>; runner: string; env: Record<string, string>; snapshotRoot?: string; bundled?: { ids: readonly string[]; get(current: AppConfig, id: string): ToolkitToolDefinition | undefined }; now?: () => number }) {}
  private now() { return (this.args.now ?? Date.now)() }
  private configuredIds() { return new Set([...(this.args.bundled?.ids ?? []), ...toolkitTools(this.args.config.current).map(tool => tool.id)]) }
  private configuration(id: string) { return this.configurationFrom(this.args.config.current, id) }
  private configurationFrom(current: AppConfig, id: string) {
    return this.args.bundled?.get(current, id) ?? findToolkitTool(current, id)
  }
  private newTool(id: string, parent: Tool | null = null): Tool {
    return { id, parent, display: null, displayReaders: 0, saving: Promise.resolve(), successful: null, evaluationRequest: null, loading: null,
      latest: null, admission: null, error: null, sourceError: null, definition: null, sequence: 0, leases: new Set(), live: null, createIntent: undefined, loadError: null, launchSaveError: null,
      preparationPending: false, releasedLaunches: [], manualStartRequired: false }
  }
  private displayTool(tool: Tool): Tool { return tool.display ??= this.newTool(tool.id, tool) }
  private state(tool: Tool, definition: ToolkitToolDefinition) {
    return tool.error || tool.parent && tool.sourceError ? 'unknown' as const : tool.admission?.state ?? (!definition.enabled ? 'disabled' as const
      : tool.manualStartRequired ? 'idle' as const : tool.latest?.state ?? 'idle' as const)
  }
  private displaySnapshot(tool: Tool, definition: ToolkitToolDefinition): ToolkitDisplaySnapshot {
    return { state: this.state(tool, definition), reason: tool.error ?? tool.sourceError ?? (tool.admission ?? tool.latest)?.reason ?? null,
      admission: tool.admission, latestConfirmed: tool.latest, sequence: tool.sequence,
      ...(tool.successful && tool.latest?.executionId !== tool.successful.executionId ? { lastSucceeded: tool.successful } : {}) }
  }
  private scriptSnapshot(tool: Tool, definition: ToolkitToolDefinition): ToolkitScriptSnapshot {
    const display = definition.display || tool.display?.admission || tool.display?.latest || tool.display?.error
      ? this.displaySnapshot(this.displayTool(tool), definition) : undefined
    const releasedLaunch = !tool.admission && tool.manualStartRequired ? tool.releasedLaunches.at(-1) : undefined
    const reason = tool.error ?? tool.loadError ?? (tool.admission ?? releasedLaunch ?? tool.latest)?.reason ?? null
    const pendingLaunch = tool.preparationPending && tool.createIntent === undefined ? 'not-observed' : tool.pendingLaunch
    return structuredClone({ schema: 'agentmux.toolkit.v1', kind: 'script', toolId: tool.id, definition,
      state: this.state(tool, definition),
      reason: tool.launchSaveError ? [reason, tool.launchSaveError].filter(Boolean).join(' ') : reason, admission: tool.admission,
      latestConfirmed: tool.latest, consumerCount: tool.leases.size, sequence: tool.sequence,
      ...(tool.admission?.state === 'unknown' && !tool.admission.run && pendingLaunch ? { pendingLaunch } : {}),
      ...(releasedLaunch ? { releasedLaunch } : {}),
      ...(display ? { display } : {}) })
  }
  /** Output publication consumes captured facts, never the live filesystem. */
  private current(tool: Tool): ToolkitSnapshot {
    tool = tool.parent ?? tool
    const record = this.configuration(tool.id)
    if (!('kind' in record)) return this.scriptSnapshot(tool, record)
    if (!tool.sourceError && tool.definition?.package?.configRevision === record.revision) return this.scriptSnapshot(tool, tool.definition)
    const retained = tool.admission?.definition ?? tool.latest?.definition ?? tool.releasedLaunches.at(-1)?.definition ?? tool.display?.admission?.definition ??
      tool.display?.latest?.definition ?? tool.display?.successful?.definition
    return structuredClone({ schema: 'agentmux.toolkit.v1', kind: 'package-unavailable', toolId: tool.id,
      configuration: record, reason: tool.sourceError ?? 'Package source has not been inspected.',
      retained: retained ? this.scriptSnapshot(tool, retained) : null })
  }
  private async resolve(tool: Tool): Promise<{ record: ToolkitToolConfiguration | ToolkitToolDefinition; definition: ToolkitToolDefinition; capture: CapturedToolkitPackage | null }> {
    const record = this.configuration(tool.id)
    if (!('kind' in record)) return { record, definition: record, capture: null }
    try {
      const capture = await captureToolkitPackage(record)
      if (this.configuration(tool.id).revision !== record.revision) throw new AgentMuxError('Tool configuration changed while reading its package.', 'CONFIG_CONFLICT')
      tool.definition = capture.definition; tool.sourceError = null
      return { record, definition: capture.definition, capture }
    } catch (error) {
      tool.sourceError = message(error)
      if (error instanceof AgentMuxError && ['CONFIG_CONFLICT', 'SETTING_RESOURCE_NOT_FOUND'].includes(error.code)) throw error
      throw new AgentMuxError('Package source is unavailable: ' + tool.sourceError, 'TOOLKIT_PACKAGE_UNAVAILABLE')
    }
  }
  private publish(tool: Tool) {
    tool.sequence++
    if (tool.parent) { this.publish(tool.parent); return }
    if (!tool.leases.size) return
    const value = this.current(tool)
    for (const lease of [...tool.leases]) try { lease.snapshot(value) } catch { lease.release() }
  }
  configurationChanged() {
    const ids = this.configuredIds()
    for (const [id, tool] of this.tools) {
      if (ids.has(id)) { if (tool.leases.size) this.publish(tool); continue }
      if (tool.admission) continue
      for (const lease of [...tool.leases]) {
        lease.release()
        try { lease.end(new AgentMuxError('Tool was removed.', 'SETTING_RESOURCE_NOT_FOUND')) } catch {}
      }
      this.tools.delete(id)
    }
    void this.loadConfigured()
  }
  /** Each owner load and inactive-to-active transition admits at most one configured intent. */
  loadConfigured(): Promise<void> {
    if (this.closed) return this.loadWork
    const revisions = new Map(toolkitTools(this.args.config.current).filter(tool => tool.enabled && tool.autoStart !== false).map(tool => [tool.id, tool.revision]))
    const enabled = new Set(revisions.keys())
    const added = [...enabled].filter(id => !this.autoStartingTools.has(id))
    this.autoStartingTools = enabled
    for (const [id, load] of this.unfinishedLoads) {
      if (revisions.get(id) !== load.revision) this.unfinishedLoads.delete(id)
    }
    for (const id of added) this.unfinishedLoads.set(id, {
      revision: revisions.get(id)!, running: false, again: false, observeOnly: false })
    return this.resumeLoads(added)
  }
  /** Restoration advances only incomplete startup checks. It never creates a load cycle. */
  runtimeRestored(): Promise<void> {
    return this.resumeLoads([...this.unfinishedLoads.keys()])
  }
  private resumeLoads(ids: string[]): Promise<void> {
    if (this.closed || !ids.length) return this.loadWork
    const work = ids.map(async id => {
      const load = this.unfinishedLoads.get(id)!
      if (load.running) { load.again = true; return }
      load.running = true
      try {
        do {
          load.again = false
          const waiting = await this.loadTool(id, load)
          if (this.unfinishedLoads.get(id) !== load) return
          if (!waiting) { this.unfinishedLoads.delete(id); return }
        } while (load.again && !this.closed)
      } finally { load.running = false }
    })
    this.loadWork = Promise.all([this.loadWork, ...work]).then(() => {})
    return this.loadWork
  }
  private async loadTool(id: string, load: Startup): Promise<'waiting' | void> {
    const current = () => !this.closed && this.unfinishedLoads.get(id) === load
    let tool: Tool | undefined
    let connecting = false
    try {
      tool = await this.load(id)
      if (tool.error || !current()) return
      tool.loadError = null
      if (tool.admission) {
        if (!tool.admission.run && tool.admission.definition.mode === 'tui') load.observeOnly = true
        await this.observeOriginalExecution(tool)
        if (tool.admission?.state === 'unknown' && (!tool.live || !tool.admission.run || tool.live.uncertain)) return 'waiting'
        if (tool.admission) return
      }
      if (load.observeOnly || !current()) return
      const resolved = await this.resolve(tool), { definition } = resolved
      if (!definition.enabled || definition.autoStart === false || tool.manualStartRequired || tool.latest?.cancelledPendingLaunch || !current()) return
      // Resolve the connection before admitting a new automatic request. No command
      // has been submitted if the local Runtime is unavailable at this step.
      connecting = true
      const port = await this.args.openRunPort()
      connecting = false
      if (!current()) return
      load.observeOnly = true
      const result = await this.admit(id, { invocationId: mintObjectId(), expectedRevision: definition.revision,
        expectedLatestExecutionId: tool.latest?.executionId ?? null }, null, new AbortController().signal, false, { load, port, resolved })
      if (result.kind === 'script' && result.admission?.state === 'unknown' && !result.admission.run) return 'waiting'
    } catch (error) {
      if (tool && current() && !tool.admission) {
        tool.loadError = 'Tool startup is unconfirmed: ' + message(error)
        this.publish(tool)
        if (connecting) return 'waiting'
      }
    }
  }
  /** Private launch intent is never part of the public Toolkit execution DTO. */
  private packageEntry(admission: ToolkitAdmission, display: boolean): string | undefined {
    const captured = admission.definition.package
    return display ? captured?.displayEntry : admission.action
      ? captured?.actionEntries.find(entry => entry.id === admission.action!.id)?.entry : captured?.entry
  }
  private parseCreateIntent(value: unknown, admission: ToolkitAdmission | null, display: boolean): AgentMuxTerminalCreateInput | null {
    if (value === undefined) return null
    const invalid = (): never => { throw new AgentMuxError('Original Toolkit creation intent is invalid; the receipt is retained.', 'CONTROL_PROTOCOL_ERROR') }
    const object = (value: unknown): Record<string, unknown> => {
      if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid()
      for (const key of Reflect.ownKeys(value as object)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if (typeof key !== 'string' || !descriptor?.enumerable || !('value' in descriptor)) invalid()
      }
      return value as Record<string, unknown>
    }
    const source = object(value), fields = ['createOperationId', 'workspacePath', 'command', 'args', 'env', 'cols', 'rows']
    if (!admission) return invalid()
    if (fields.some(key => !Object.hasOwn(source, key)) || Object.keys(source).some(key => !fields.includes(key)) ||
        source.createOperationId !== admission.executionId || source.workspacePath !== admission.target.workspacePath ||
        typeof source.command !== 'string' || !isAbsolute(source.command) || source.command.includes('\0') || source.cols !== 80 || source.rows !== 24) invalid()
    const definition = admission.definition, program = display ? definition.display! : admission.action ? this.savedAction(definition, admission.action.id) : definition
    if (!program) invalid()
    const args = source.args
    if (!Array.isArray(args) || Object.getPrototypeOf(args) !== Array.prototype ||
        Reflect.ownKeys(args).length !== args.length + 1) return invalid()
    const first = Object.getOwnPropertyDescriptor(args, '0'), entry = this.packageEntry(admission, display)
    if (definition.package && (!entry || !first?.enumerable || !('value' in first) || typeof first.value !== 'string' ||
        !isAbsolute(first.value) || first.value.includes('\0') || resolve(first.value) !== first.value || !first.value.endsWith(sep + join(admission.executionId, 'files', entry)))) invalid()
    const expectedArgs = definition.package ? [first!.value, ...program.args] : ['--input-type=module', '--eval', program.script, '--', ...program.args]
    if (args.length !== expectedArgs.length) invalid()
    for (let index = 0; index < expectedArgs.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(args, String(index))
      if (!descriptor?.enumerable || !('value' in descriptor) || descriptor.value !== expectedArgs[index]) invalid()
    }
    const env = object(source.env)
    if (Object.entries(env).some(([key, item]) => !key || /[=\0]/u.test(key) || typeof item !== 'string' || item.includes('\0'))) invalid()
    return structuredClone(source) as AgentMuxTerminalCreateInput
  }
  private async load(id: string): Promise<Tool> {
    this.configuration(id)
    let tool = this.tools.get(id)
    if (!tool) {
      tool = this.newTool(id)
      this.tools.set(id, tool)
    }
    const value = tool
    if (!value.loading) value.loading = (async () => {
      const previousError = value.error
      try {
        const receipt = await this.args.receipts.read(id)
        value.error = null
        if (receipt === null) return
        if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
            !Object.hasOwn(receipt, 'admission') || !Object.hasOwn(receipt, 'latestConfirmed') ||
            Object.keys(receipt).some(key => !['admission', 'latestConfirmed', 'display', 'createIntent', 'preparationPending', 'releasedLaunches', 'manualStartRequired'].includes(key))) {
          throw new AgentMuxError('Tool receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
        }
        const saved = receipt as Receipt
        const { createIntent: displayIntent, ...displayReceipt } = saved.display ?? {}
        const record = this.configuration(id)
        const definition = saved.admission?.definition ?? saved.latestConfirmed?.definition ??
          (Array.isArray(saved.releasedLaunches) ? saved.releasedLaunches.at(-1)?.definition : undefined) ??
          saved.display?.admission?.definition ?? saved.display?.latestConfirmed?.definition ?? (!('kind' in record) ? record : null)
        if (!definition) throw new AgentMuxError('Tool receipt has no captured definition.', 'CONTROL_PROTOCOL_ERROR')
        const parsed = parseToolkitSnapshot({ ...this.scriptSnapshot(value, definition), admission: saved.admission,
          latestConfirmed: saved.latestConfirmed, state: saved.admission?.state ?? saved.latestConfirmed?.state ?? 'idle',
          ...(saved.display ? { display: { ...displayReceipt, state: saved.display.admission?.state ?? saved.display.latestConfirmed?.state ?? 'idle',
            reason: saved.display.admission?.reason ?? saved.display.latestConfirmed?.reason ?? null, sequence: 0 } } : {}) })
        if (parsed.kind !== 'script') throw new AgentMuxError('Tool receipt has another kind.', 'CONTROL_PROTOCOL_ERROR')
        if (Object.hasOwn(saved, 'preparationPending') && (saved.preparationPending !== true ||
            parsed.admission?.definition.mode !== 'tui' || parsed.admission.run !== null ||
            parsed.admission.state !== 'pending' && parsed.admission.state !== 'unknown' || Object.hasOwn(saved, 'createIntent')))
          throw new AgentMuxError('The original TUI preparation stage is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
        if (saved.releasedLaunches !== undefined && !Array.isArray(saved.releasedLaunches) ||
            saved.manualStartRequired !== undefined && (saved.manualStartRequired !== true || !saved.releasedLaunches?.length || saved.admission !== null))
          throw new AgentMuxError('The original released Tool launch receipt is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
        const seen = new Set<string>()
        value.releasedLaunches = (saved.releasedLaunches ?? []).map(releasedLaunch => {
          const old = parseToolkitSnapshot({ ...this.scriptSnapshot(value, definition), admission: null, latestConfirmed: null, state: 'idle', releasedLaunch })
          if (old.kind !== 'script' || !old.releasedLaunch || seen.has(old.releasedLaunch.executionId))
            throw new AgentMuxError('The original released Tool launch identity changed.', 'CONTROL_PROTOCOL_ERROR')
          seen.add(old.releasedLaunch.executionId)
          return old.releasedLaunch
        })
        value.manualStartRequired = saved.manualStartRequired === true
        value.preparationPending = saved.preparationPending === true
        value.latest = parsed.latestConfirmed; value.admission = parsed.admission
        // Read-only reconciliation and explicit continuation share the original private intent.
        value.createIntent = saved.createIntent
        if (value.admission) value.admission = { ...value.admission, state: 'unknown', reason: value.admission.definition.mode === 'tui' && value.admission.state === 'unknown' && value.admission.reason
          ? value.admission.reason : value.admission.document === null
          ? value.admission.reason ?? 'Original machine document is unavailable; exact Run outcome needs confirmation.' : 'Execution restored; exact Run outcome needs confirmation.' }
        if (parsed.display) {
          const display = this.displayTool(value)
          display.latest = parsed.display.latestConfirmed; display.admission = parsed.display.admission
          display.createIntent = displayIntent
          display.successful = parsed.display.latestConfirmed?.state === 'succeeded' && parsed.display.latestConfirmed.document
            ? parsed.display.latestConfirmed : parsed.display.lastSucceeded ??
              (parsed.display.latestConfirmed?.state === 'succeeded' && parsed.display.latestConfirmed.document !== null ? parsed.display.latestConfirmed : null)
          if (display.admission) display.admission = { ...display.admission, state: 'unknown', reason: display.admission.document === null
            ? display.admission.reason ?? 'Original display document is unavailable; exact Run outcome needs confirmation.' : 'Display evaluation restored; exact Run outcome needs confirmation.' }
        }
      } catch (error) {
        value.error = 'Tool receipt is unconfirmed: ' + message(error)
        value.loading = null
      } finally {
        if (value.error !== previousError) this.publish(value)
      }
    })()
    await value.loading
    this.configuration(id)
    return value
  }
  async guardDelete(id: string): Promise<void> {
    const tool = await this.load(id)
    if (tool.error || tool.admission || tool.display?.admission || tool.display?.error) throw new AgentMuxError(`Tool “${id}” has an in-use or unconfirmed execution.`, 'SETTING_RESOURCE_IN_USE')
  }
  async get(id: string): Promise<ToolkitSnapshot> {
    const tool = await this.load(id)
    await this.observeOriginalExecution(tool)
    if (tool.display?.admission) await this.observeOriginalExecution(tool.display)
    await this.resolve(tool).catch(() => {})
    return this.current(tool)
  }
  async script(id: string) {
    const tool = await this.load(id)
    const { definition } = await this.resolve(tool)
    return { toolId: id, path: definition.package ? join(definition.package.path, definition.package.entry) : null, sha256: createHash('sha256').update(definition.script).digest('hex'), text: definition.script }
  }
  private execution(tool: Tool, admission: ToolkitAdmission): Execution {
    let complete!: () => void
    const done = new Promise<void>(resolve => { complete = resolve })
    let endResult!: () => void
    const resultReady = new Promise<void>(resolve => { endResult = resolve })
    return { capture: null, snapshotRoot: null, tool, admission, port: null, cursor: 0, rawBytes: 0, decoder: new TextDecoder('utf-8', { fatal: true }), replayText: null,
      failure: null, creating: false, attaching: false, ended: false, stopRequested: false, terminalHint: false, uncertain: false,
      channel: null, resultBytes: 0, resultBuffer: '', resultDecoder: new TextDecoder('utf-8', { fatal: true }), document: undefined,
      resultError: admission.document === null ? admission.reason ?? 'Original machine document is unavailable.' : null,
      resultEnded: false, resultReady, endResult, drainTimer: null,
      done, complete, finishing: null, starting: null, stopSubmission: null, releaseLifecycle: null, statusAgain: false }
  }
  private receipt(tool: Tool, replacement?: { lane: Tool; value: LaneReceipt }): Receipt {
    const facts = (lane: Tool): LaneReceipt => {
      const { releasedLaunches = lane.releasedLaunches, manualStartRequired = lane.manualStartRequired, ...value } = replacement?.lane === lane
        ? replacement.value : { latestConfirmed: lane.latest, admission: lane.admission }
      return { ...value, ...(value.admission && lane.createIntent !== undefined ? { createIntent: lane.createIntent } : {}),
        ...(value.admission && lane.preparationPending && lane.createIntent === undefined ? { preparationPending: true } : {}),
        ...(releasedLaunches.length ? { releasedLaunches } : {}), ...(manualStartRequired ? { manualStartRequired: true } : {}),
        ...(lane.parent && lane.successful && value.latestConfirmed?.executionId !== lane.successful.executionId ? { lastSucceeded: lane.successful } : {}) }
    }
    return structuredClone({ ...facts(tool), ...(tool.display ? { display: facts(tool.display) } : {}) })
  }
  /** Both lanes share one durable commit queue; one confirmation cannot overwrite the other. */
  private async save(tool: Tool, value?: LaneReceipt, committed?: () => void): Promise<void> {
    const root = tool.parent ?? tool
    const write = root.saving.then(async () => {
      await this.args.receipts.save(root.id, this.receipt(root, value ? { lane: tool, value } : undefined))
      committed?.()
    })
    root.saving = write.catch(() => {})
    await write
  }
  private saveAdmission(execution: Execution): Promise<void> {
    const tool = execution.tool
    return this.save(tool, { latestConfirmed: tool.latest, admission: execution.admission, manualStartRequired: false },
      () => { tool.manualStartRequired = false })
  }
  private unknown(execution: Execution, error: unknown) {
    if (execution.tool.live !== execution) return
    execution.uncertain = true
    execution.complete()
    execution.admission.state = 'unknown'; execution.admission.reason = message(error)
    this.publish(execution.tool)
  }
  private async closeChannel(execution: Execution): Promise<void> {
    if (execution.drainTimer) { clearTimeout(execution.drainTimer); execution.drainTimer = null }
    const channel = execution.channel
    await channel?.close()
    if (execution.channel === channel) execution.channel = null
  }
  /** Early frames stay private until Core confirms this creation's exact Run. */
  private applyDocument(execution: Execution): boolean {
    if (execution.tool.live !== execution || execution.ended || !execution.admission.run || execution.document === undefined) return false
    execution.admission.document = execution.document
    if (execution.resultError) {
      execution.admission.state = 'unknown'; execution.admission.reason = execution.resultError
    }
    return true
  }
  private publishDocument(execution: Execution) {
    if (!this.applyDocument(execution)) return
    void this.save(execution.tool).then(() => {
      if (execution.tool.live === execution && !execution.ended) this.publish(execution.tool)
    }, error => this.unknown(execution, 'Tool document persistence is unconfirmed: ' + message(error)))
  }
  private unavailableDocument(execution: Execution, error: unknown) {
    if (execution.tool.live !== execution || execution.ended || execution.resultEnded) return
    execution.document = null; execution.resultError = 'Tool machine document is unavailable: ' + message(error)
    execution.resultEnded = true; execution.resultBuffer = ''; execution.endResult()
    this.publishDocument(execution)
    // Losing an observation capability never authorizes stopping its healthy Run.
    void this.closeChannel(execution).catch(failure => this.unknown(execution, execution.resultError + '; result channel cleanup is unconfirmed: ' + message(failure)))
  }
  private documentBytes(execution: Execution, bytes: Uint8Array) {
    if (execution.tool.live !== execution || execution.ended || execution.resultEnded) return
    try {
      execution.resultBytes += bytes.byteLength
      if (execution.resultBytes > TOOLKIT_RESULT_DOCUMENT_MAX_BYTES + 1) throw new AgentMuxError('Tool machine document exceeds its byte budget.', 'CONTROL_PROTOCOL_ERROR')
      execution.resultBuffer += execution.resultDecoder.decode(bytes, { stream: true })
    } catch (error) { this.unavailableDocument(execution, error) }
  }
  private documentEnded(execution: Execution) {
    if (execution.tool.live !== execution || execution.ended || execution.resultEnded) return
    try {
      const text = execution.resultBuffer + execution.resultDecoder.decode()
      if (!text.endsWith('\n') || text.indexOf('\n') !== text.length - 1) throw new AgentMuxError('Tool machine result requires exactly one complete LF document and EOF.', 'CONTROL_PROTOCOL_ERROR')
      execution.document = parseToolkitResultDocument(JSON.parse(text.slice(0, -1)))
      execution.resultEnded = true; execution.resultBuffer = ''; execution.endResult()
      this.publishDocument(execution)
    } catch (error) { this.unavailableDocument(execution, error) }
  }
  private async drainDocument(execution: Execution): Promise<void> {
    if (!execution.channel?.connected || execution.resultEnded) return
    execution.admission.state = 'unknown'; execution.admission.reason = 'Run exited; the original machine document is awaiting EOF.'
    this.publish(execution.tool)
    // Only the completed Run's observation waits; expiry cannot change its terminal fact.
    execution.drainTimer ??= setTimeout(() => {
      this.unavailableDocument(execution, new AgentMuxError('Original result-channel EOF is unconfirmed after Run exit.', 'CONTROL_TIMEOUT'))
    }, AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS)
    execution.drainTimer.unref()
    await execution.resultReady
    if (execution.drainTimer) { clearTimeout(execution.drainTimer); execution.drainTimer = null }
  }
  private savedAction(definition: ToolkitToolDefinition, id: string) {
    const action = definition.actions?.find(action => action.id === id)
    if (!action) throw new AgentMuxError('Action does not exist in the saved tool configuration.', 'SETTING_RESOURCE_NOT_FOUND')
    return action
  }
  private repeat(tool: Tool, input: ToolkitRunInput, action: NonNullable<ToolkitExecution['action']> | null): boolean {
    const fact = tool.admission?.invocationId === input.invocationId ? tool.admission
      : tool.latest?.invocationId === input.invocationId ? tool.latest : null
    if (!fact) return false
    const sameAction = action === null ? fact.action == null : fact.action != null && fact.action.id === action.id &&
      fact.action.sourceExecutionId === action.sourceExecutionId && fact.action.expectedAdmissionExecutionId === action.expectedAdmissionExecutionId
    if (fact.definition.revision !== input.expectedRevision || fact.expectedLatestExecutionId !== input.expectedLatestExecutionId ||
        !sameAction || (action !== null && tool.admission !== null && fact !== tool.admission)) {
      throw new AgentMuxError('Invocation belongs to another captured request.', 'CONFIG_CONFLICT')
    }
    return true
  }
  async run(id: string, rawInput: unknown, signal: AbortSignal): Promise<ToolkitSnapshot> {
    return await this.admit(id, parseToolkitRunInput(rawInput), null, signal)
  }
  async evaluate(id: string, rawInput: unknown, signal: AbortSignal): Promise<ToolkitSnapshot> {
    const root = await this.load(id), tool = this.displayTool(root)
    if (signal.aborted) throw new AgentMuxError('Display reader cancelled before evaluation.', 'CONTROL_CANCELLED')
    if (rawInput !== undefined) return await this.evaluateLane(root, tool, rawInput, signal)
    if (tool.evaluationRequest) return await tool.evaluationRequest
    // Coalesce before source capture or the admission queue; independent
    // consumers cannot accidentally turn one display intent into two requests.
    const request = Promise.resolve().then(() => this.evaluateLane(root, tool, undefined, new AbortController().signal))
    tool.evaluationRequest = request
    try { return await request } finally { if (tool.evaluationRequest === request) tool.evaluationRequest = null }
  }
  private async evaluateLane(root: Tool, tool: Tool, rawInput: unknown, signal: AbortSignal): Promise<ToolkitSnapshot> {
    const id = root.id
    if (root.error) throw new AgentMuxError(root.error + '; the original receipt is retained unchanged.', 'CONTROL_UNAVAILABLE')
    const pinned = rawInput === undefined ? undefined : parseToolkitRunInput(rawInput)
    if (pinned && tool.admission && !this.repeat(tool, pinned, null)) throw new AgentMuxError('Display evaluation targets another in-use request.', 'CONFIG_CONFLICT')
    if (tool.live?.starting) { await tool.live.starting; return this.current(root) }
    if (tool.admission?.run) {
      if (!tool.live && !this.closed) await this.recover(tool)
      // One evaluation request observes the original admitted Run, even if it
      // finishes while being reattached. It never starts a replacement then.
      return this.current(root)
    }
    if (tool.admission) {
      // Original captured files remain the authority even when the editable
      // package is missing or changed. Do not gate this on a fresh source read.
      return await this.admit(id, pinned ?? { invocationId: tool.admission.invocationId,
        expectedRevision: tool.admission.definition.revision, expectedLatestExecutionId: tool.admission.expectedLatestExecutionId }, null, signal, true)
    }
    const resolved = await this.resolve(root)
    if (tool.live?.starting) { await tool.live.starting; return this.current(root) }
    if (!tool.admission && !resolved.definition.display) throw new AgentMuxError('Tool has no display evaluation entry.', 'SETTING_RESOURCE_NOT_FOUND')
    tool.sourceError = null
    const input = pinned ?? { invocationId: mintObjectId(), expectedRevision: resolved.definition.revision, expectedLatestExecutionId: tool.latest?.executionId ?? null }
    return await this.admit(id, input, null, signal, true)
  }
  async action(id: string, actionId: string, rawInput: unknown, signal: AbortSignal): Promise<ToolkitSnapshot> {
    const input = parseToolkitActionInput(rawInput)
    return await this.admit(id, { invocationId: input.invocationId, expectedRevision: input.expectedRevision,
      expectedLatestExecutionId: input.sourceExecutionId }, { id: actionId, sourceExecutionId: input.sourceExecutionId,
      expectedAdmissionExecutionId: input.expectedAdmissionExecutionId }, signal)
  }
  private async admit(id: string, input: ToolkitRunInput, action: NonNullable<ToolkitExecution['action']> | null, signal: AbortSignal,
    display = false, startup?: { load: Startup; port: ToolkitRunPort; resolved: Awaited<ReturnType<CustomToolkitOwner['resolve']>> }): Promise<ToolkitSnapshot> {
    const root = await this.load(id), tool = display ? this.displayTool(root) : root
    const repeated = await this.args.config.inspect(current => {
      const record = this.configurationFrom(current, id)
      if (tool.releasedLaunches.some(old => old.invocationId === input.invocationId))
        throw new AgentMuxError('The original launch is retained as unconfirmed. A fresh manual Run needs a new invocation.', 'CONFIG_CONFLICT')
      const fact = tool.admission?.invocationId === input.invocationId ? tool.admission : tool.latest?.invocationId === input.invocationId ? tool.latest : null
      if (fact && fact !== tool.admission && ('kind' in record ? fact.definition.package?.configRevision : fact.definition.revision) !== record.revision) {
        throw new AgentMuxError('Invocation belongs to a previous tool configuration.', 'CONFIG_CONFLICT')
      }
      return this.repeat(tool, input, action)
    })
    if (repeated) {
      // Only an explicit repeat of the complete original request can continue a
      // creation whose reply was lost. Passive get/watch never dispatch create.
      if (!tool.error && tool.admission?.invocationId === input.invocationId && tool.admission.run === null && !this.closed) {
        if (tool.live?.starting) await tool.live.starting
        else if (tool.pendingLaunch && tool.pendingLaunch !== 'not-observed') await this.observeOriginalExecution(tool)
        else if (tool.admission.definition.mode !== 'tui' && tool.createIntent !== undefined && this.args.inspectCreation) {
          await this.recover(tool, undefined, signal)
        } else if (tool.admission.state === 'unknown') {
          signal.throwIfAborted()
          const needsPreparation = tool.preparationPending && tool.createIntent === undefined
          const retained = this.execution(tool, tool.admission)
          tool.live = retained; retained.replayText = ''
          retained.admission.state = 'pending'; retained.admission.reason = 'Continuing the original request.'
          retained.starting = Promise.resolve().then(async () => {
            try {
              await this.saveAdmission(retained)
              await this.start(retained, !needsPreparation)
            }
            catch (error) { this.unknown(retained, error) }
          }).finally(() => { retained.starting = null })
          this.publish(tool)
          await retained.starting
        }
      }
      return this.current(tool)
    }
    // Filesystem work is outside the configuration commit queue.
    const resolved = startup?.resolved ?? await this.resolve(root)
    let execution: Execution | null = null
    await this.args.config.inspect(current => {
      if (signal.aborted) throw new AgentMuxError('Tool admission cancelled.', 'CONTROL_CANCELLED')
      if (this.closed) throw new AgentMuxError('Toolkit owner is closed.', 'CONTROL_UNAVAILABLE')
      if (startup && this.unfinishedLoads.get(id) !== startup.load) return
      const record = this.configurationFrom(current, id), definition = resolved.definition
      if (record.revision !== resolved.record.revision) throw new AgentMuxError('Tool configuration changed during package capture.', 'CONFIG_CONFLICT')
      if (definition.revision !== input.expectedRevision) throw new AgentMuxError('Tool configuration changed; inspect it before running.', 'CONFIG_CONFLICT')
      if (this.repeat(tool, input, action)) return
      if (action && (!tool.latest || tool.latest.definition.revision !== definition.revision ||
          tool.latest.target.workspacePath !== definition.workspacePath || tool.latest.executionId !== action.sourceExecutionId ||
          (tool.admission?.executionId ?? null) !== action.expectedAdmissionExecutionId)) {
        throw new AgentMuxError('Action result, configuration or target changed; inspect it before acting.', 'CONFIG_CONFLICT')
      }
      if (tool.error || tool.admission) throw new AgentMuxError('Tool has an in-use or unconfirmed execution.', 'SETTING_RESOURCE_IN_USE')
      const latest = (tool.manualStartRequired ? tool.releasedLaunches.at(-1)?.executionId : tool.latest?.executionId) ?? null
      if (latest !== input.expectedLatestExecutionId) throw new AgentMuxError('Tool result changed; inspect it before running.', 'CONFIG_CONFLICT')
      if (!definition.enabled) throw new AgentMuxError('Tool is disabled.', 'CONTROL_UNAVAILABLE')
      if (display && !definition.display) throw new AgentMuxError('Tool has no display evaluation entry.', 'SETTING_RESOURCE_NOT_FOUND')
      if (action) this.savedAction(definition, action.id)
      let executionId: string
      do { executionId = mintObjectId() } while ([...this.tools.values()].flatMap(known => [known, ...(known.display ? [known.display] : [])])
        .some(known => known.latest?.executionId === executionId || known.admission?.executionId === executionId))
      const admission: ToolkitAdmission = { executionId, invocationId: input.invocationId,
        definition: structuredClone(definition), expectedLatestExecutionId: input.expectedLatestExecutionId, action,
        target: { workspacePath: definition.workspacePath }, run: null, startedAt: this.now(), text: '', state: 'pending', reason: null }
      tool.admission = admission
      tool.preparationPending = definition.mode === 'tui'
      tool.loadError = null
      tool.pendingLaunch = undefined
      execution = this.execution(tool, admission); execution.capture = resolved.capture; tool.live = execution
      if (startup) execution.port = startup.port
      else if (!display) this.unfinishedLoads.delete(id)
      const admitted = execution
      // Register the entire admitted work before any durable wait, so disposal cannot return ahead of a late create.
      admitted.starting = Promise.resolve().then(async () => {
        try {
          await this.saveAdmission(admitted)
        }
        catch (error) { this.unknown(admitted, 'Tool admission save is unconfirmed: ' + message(error)); throw error }
        if (this.closed) await this.confirm(admitted, 'stopped', 'Owner closed before the script started.', null)
        else await this.start(admitted)
      }).finally(() => { admitted.starting = null })
      void admitted.starting.catch(() => {}) // The original caller still receives the rejection below.
      this.publish(tool)
    })
    if (!execution) return this.current(tool)
    const admitted = execution as Execution
    await admitted.starting
    return this.current(tool)
  }
  private async start(execution: Execution, retained = false): Promise<void> {
    if (execution.admission.definition.mode === 'tui') return await this.startTui(execution, retained)
    try {
      execution.port ??= await this.args.openRunPort()
      if (this.closed) {
        if (retained) this.unknown(execution, 'Owner closed before the original request could be confirmed.')
        else await this.confirm(execution, 'stopped', 'Owner closed before the script started.', null)
        return
      }
      const definition = execution.admission.definition
      const program = execution.tool.parent ? definition.display! : execution.admission.action ? this.savedAction(definition, execution.admission.action.id) : definition
      const retainedIntent = retained ? this.parseCreateIntent(execution.tool.createIntent, execution.admission, Boolean(execution.tool.parent)) : null
      let args = ['--input-type=module', '--eval', program.script, '--', ...program.args]
      if (definition.package) {
        const entry = this.packageEntry(execution.admission, Boolean(execution.tool.parent))!
        const snapshotRoot = retainedIntent ? resolve(retainedIntent.args![0]!.slice(0, -join(execution.admission.executionId, 'files', entry).length)) : this.args.snapshotRoot
        if (!snapshotRoot) throw new AgentMuxError('Package snapshot owner is unavailable.', 'TOOLKIT_PACKAGE_UNAVAILABLE')
        const directory = retained
          ? await readToolkitPackageSnapshot(snapshotRoot, execution.admission.executionId, definition)
          : await writeToolkitPackageSnapshot(snapshotRoot, execution.admission.executionId, execution.capture!)
        execution.snapshotRoot = snapshotRoot
        args = [join(directory, entry), ...program.args]
        execution.capture = null
      }
      if (this.closed) {
        if (retained) this.unknown(execution, 'Owner closed before the original request could be confirmed.')
        else await this.confirm(execution, 'stopped', 'Owner closed before the script started.', null)
        return
      }
      if (!retained) {
        const env = { ...this.args.env }
        delete env.AGENTMUX_TOOLKIT_RESULT_PATH; delete env.AGENTMUX_TOOLKIT_RESULT_TOKEN
        try {
          execution.channel = await openToolkitResultChannel({ onBytes: bytes => this.documentBytes(execution, bytes),
            onEnd: () => this.documentEnded(execution), onError: error => this.unavailableDocument(execution, error) })
          Object.assign(env, execution.channel.env)
        } catch (error) { this.unavailableDocument(execution, error) }
        execution.tool.createIntent = { createOperationId: execution.admission.executionId,
          workspacePath: definition.workspacePath, command: this.args.runner, args, env, cols: 80, rows: 24 }
        // Persist the complete original request before Core can admit its operation key.
        await this.save(execution.tool)
      }
      if (this.closed) {
        await this.closeChannel(execution)
        if (retained) this.unknown(execution, 'Owner closed before the original request could be confirmed.')
        else await this.confirm(execution, 'stopped', 'Owner closed before the script started.', null)
        return
      }
      // Old text-only admissions without a captured intent keep their original recipe.
      // A retained modern intent reuses its exact input without reopening its ephemeral socket.
      const createIntent = retainedIntent ?? this.parseCreateIntent(execution.tool.createIntent, execution.admission, Boolean(execution.tool.parent)) ?? { createOperationId: execution.admission.executionId,
        workspacePath: definition.workspacePath, command: this.args.runner, args, env: this.args.env, cols: 80, rows: 24 }
      // A failed create may still have admitted a Run; only confirmed outcomes permit cleanup.
      execution.creating = true
      const run = await execution.port.create(structuredClone(createIntent),
        event => this.accept(execution, event))
      execution.admission.run = { hostId: 'local', runId: run.runId }; execution.creating = false
      this.applyDocument(execution)
      await this.save(execution.tool)
      const attached = await this.attach(execution)
      if (execution.ended || execution.tool.live !== execution || execution.uncertain) return
      if (attached.run.state !== 'running') await this.finish(execution, attached)
      else if (this.closed || execution.stopRequested || execution.failure) await this.stopLane(execution.tool, execution.admission.executionId)
      else { execution.admission.state = execution.resultError ? 'unknown' : 'running'; this.publish(execution.tool) }
    } catch (error) {
      if (retained || execution.creating || execution.admission.run) this.unknown(execution, error)
      else await this.confirm(execution, 'failed', 'Tool preparation failed: ' + message(error), null)
      await this.closeChannel(execution).catch(failure => this.unknown(execution, 'Tool channel cleanup is unconfirmed: ' + message(failure)))
    }
  }
  private tuiPreparation(execution: Execution): AgentMuxPreparedTerminal {
    const saved = execution.tool.createIntent as { hostId?: unknown; prepared?: unknown } | undefined
    if (!saved || saved.hostId !== 'local' || Object.keys(saved).some(key => !['hostId', 'prepared'].includes(key))) {
      throw new AgentMuxError('Original TUI preparation is missing. The original request and outcome remain unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
    }
    const prepared = parsePreparedTerminal(saved.prepared)
    if (prepared.createOperationId !== execution.admission.executionId || prepared.workspacePath !== execution.admission.target.workspacePath) {
      throw new AgentMuxError('Original TUI preparation belongs to another operation or directory; the receipt is retained.', 'CONTROL_PROTOCOL_ERROR')
    }
    return prepared
  }
  private async saveTuiLaunchFailure(execution: Execution): Promise<void> {
    const tool = execution.tool
    let issue: string | null = null
    try { await this.save(tool) }
    catch (error) { issue = 'Saving the original launch failure is unconfirmed: ' + message(error) }
    if (tool.live === execution && tool.launchSaveError !== issue) {
      tool.launchSaveError = issue
      this.publish(tool)
    }
  }
  private async startTui(execution: Execution, retained: boolean): Promise<void> {
    try {
      execution.port ??= await this.args.openRunPort()
      if (this.closed) {
        this.unknown(execution, 'Owner closed before this TUI creation could be confirmed.')
        return
      }
      const definition = execution.admission.definition
      const env = { ...this.args.env }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.AGENTMUX_TOOLKIT_RESULT_PATH; delete env.AGENTMUX_TOOLKIT_RESULT_TOKEN
      const prepared = retained ? this.tuiPreparation(execution) : await execution.port.prepare({ createOperationId: execution.admission.executionId,
          workspacePath: definition.workspacePath,
          ...(definition.script.trim()
            ? { command: '/bin/sh', args: ['-lc', definition.script, 'agentmux-toolkit', ...definition.args] }
            : { args: definition.args }),
          env, cols: 80, rows: 24 })
      if (prepared.createOperationId !== execution.admission.executionId || prepared.workspacePath !== execution.admission.target.workspacePath) {
        throw new AgentMuxError('Original TUI preparation belongs to another operation or directory; the receipt is retained.', 'CONTROL_PROTOCOL_ERROR')
      }
      execution.tool.createIntent = { hostId: 'local', prepared }
      await this.save(execution.tool)
      execution.tool.preparationPending = false
      if (this.closed) { this.unknown(execution, 'Owner closed before this TUI creation could be confirmed.'); return }
      execution.creating = true
      const run = await execution.port.createPrepared(structuredClone(prepared))
      execution.admission.run = { hostId: 'local', runId: run.runId }; execution.creating = false
      await this.save(execution.tool)
      if (this.closed) return
      this.observeTui(execution)
      await this.checkTui(execution)
    } catch (error) {
      if (retained || execution.creating || execution.admission.run) {
        this.unknown(execution, error)
        if (!execution.admission.run) await this.saveTuiLaunchFailure(execution)
      } else await this.confirm(execution, 'failed', 'TUI preparation failed: ' + message(error), null)
    }
  }
  /** Lifecycle facts are sufficient here; terminal bytes belong to the original Attachment owner. */
  private observeTui(execution: Execution): void {
    if (execution.releaseLifecycle || !execution.port || !execution.admission.run || this.closed) return
    execution.releaseLifecycle = execution.port.observe(ref(execution), event => {
      if (this.closed || execution.ended || execution.tool.live !== execution) return
      if ('run' in event && event.run?.runId !== execution.admission.run?.runId) return
      if (event.type === 'run-removed') {
        this.unknown(execution, 'The original TUI Run was removed. Its execution record is retained.')
      } else if (event.type === 'connection-state' && event.state !== 'restored') {
        this.unknown(execution, 'The original TUI Runtime observation is unavailable. The Run outcome is unconfirmed.')
      } else if (event.type === 'process-state' || event.type === 'connection-state') {
        void this.checkTui(execution)
      }
    })
  }
  private async checkTui(execution: Execution): Promise<'running' | void> {
    if (execution.ended || execution.tool.live !== execution || !execution.port) return
    if (execution.finishing) { execution.statusAgain = true; return await execution.finishing }
    execution.finishing = (async () => {
      try {
        do {
          execution.statusAgain = false
          const run = await execution.port!.status(ref(execution))
          if (execution.ended || execution.tool.live !== execution || this.closed) return
          if (!run) { this.unknown(execution, 'The original TUI Run is unavailable; its outcome remains unconfirmed.'); return }
          if (run.runId !== ref(execution).runId || run.kind !== 'terminal') throw new AgentMuxError('TUI status belongs to another Run.', 'CONTROL_PROTOCOL_ERROR')
          if (run.state !== 'running') { await this.confirmTuiRun(execution, run); return }
          const state = execution.stopRequested ? 'stopping' : 'running'
          const reason = execution.stopRequested ? 'Stop confirmation pending.' : null
          if (execution.admission.state !== state || execution.admission.reason !== reason || execution.uncertain || execution.tool.loadError) {
            execution.admission.state = state; execution.admission.reason = reason
            await this.save(execution.tool)
            execution.uncertain = false; execution.tool.loadError = null; execution.tool.launchSaveError = null
            this.publish(execution.tool)
          }
          // A manual inspection can also finish the startup check before the next restoration.
          const load = this.unfinishedLoads.get(execution.tool.id)
          if (load && !load.running) this.unfinishedLoads.delete(execution.tool.id)
        } while (execution.statusAgain && !this.closed)
        return 'running' as const
      } catch (error) { this.unknown(execution, error) }
    })().finally(() => { execution.finishing = null })
    return await execution.finishing
  }
  private async confirmTuiRun(execution: Execution, run: AgentMuxRun): Promise<void> {
    try {
      await execution.stopSubmission
    } catch { /* A rejected Stop cannot replace the native terminal fact. */ }
    if (execution.ended || execution.tool.live !== execution) return
    const stopped = execution.stopRequested || run.exitReason === 'user-stopped'
    const state = stopped ? 'stopped' : run.state === 'exited' && run.exitCode === 0 ? 'succeeded' : 'failed'
    const reason = state === 'stopped' ? 'Stopped explicitly.' : state === 'succeeded' ? null : 'The TUI Run ended without a successful exit.'
    await this.confirm(execution, state, reason, run.exitCode ?? null)
  }
  private async observeOriginalExecution(tool: Tool): Promise<void> {
    if (this.closed || tool.error || !tool.admission) return
    const tui = tool.admission.definition.mode === 'tui'
    if (tool.live?.starting) {
      if (tui || tool.admission.state === 'unknown' && !tool.admission.run) await tool.live.starting
      return
    }
    if (!tool.admission.run) {
      if (tool.launchSaveError || tool.createIntent !== undefined && this.args.inspectCreation) await this.recover(tool)
      return
    }
    if (!tool.live) await this.recover(tool)
    else if (tui) { this.observeTui(tool.live); await this.checkTui(tool.live) }
  }
  private reportTuiLaunch(tool: Tool, pending: Tool['pendingLaunch'], issue?: string) {
    const reason = issue ? [tool.admission?.reason?.slice(0, 256), issue.slice(0, 255)].filter(Boolean).join(' ') : null
    if (tool.pendingLaunch !== pending || tool.loadError !== reason) {
      tool.pendingLaunch = pending; tool.loadError = reason; this.publish(tool)
    }
  }
  private async readLaunch(target: ToolkitCreationTarget, checkBlocker?: true) {
    const inspect = this.args.inspectCreation!
    const receipt = checkBlocker ? await inspect(target, checkBlocker) : await inspect(target)
    const original = receipt.admission
    if (receipt.hostId !== 'local' || receipt.operationId !== target.createOperationId || receipt.known !== Boolean(original) ||
        original && (original.workspacePath !== target.workspacePath || original.startFailure && original.startFailure.operationId !== receipt.operationId ||
          original.observation.runtime && original.observation.runtime.runtimeId !== original.runtime.runtimeId ||
          original.run && (original.run.kind !== 'terminal' || original.run.workspacePath !== target.workspacePath))) {
      throw new AgentMuxError('The launch observation belongs to another Tool Run.', 'CONTROL_PROTOCOL_ERROR')
    }
    return receipt
  }
  private async reconcileScriptLaunch(execution: Execution, continuation?: AbortSignal): Promise<boolean> {
    const { tool, admission } = execution
    const intent = this.parseCreateIntent(tool.createIntent, admission, Boolean(tool.parent))
    if (!intent) return false
    const { admission: original } = await this.readLaunch({ createOperationId: admission.executionId, workspacePath: intent.workspacePath })
    if (this.closed || tool.live !== execution) return false
    if (!original && continuation) {
      // Only an explicit, exact repeat can finish a request Core has not admitted.
      continuation.throwIfAborted()
      admission.state = 'pending'; admission.reason = 'Continuing the original request.'
      this.publish(tool)
      await this.saveAdmission(execution)
      await this.start(execution, true)
      return false
    }
    if (original?.observation.availability === 'retained' && original.observation.runtime && original.run) {
      const load = !tool.parent && this.unfinishedLoads.get(tool.id)
      if (load) load.observeOnly = true
      admission.run = { hostId: 'local', runId: original.run.runId }
      await this.save(tool)
      return true
    }
    // A missing Run alone says nothing about whether the script executed.
    if (original?.phase === 'dispatched' && original.run === null && !original.retirement &&
        original.observation.availability === 'not-observed' && original.observation.runtime &&
        original.startFailure?.disposition === 'not_applied') {
      await this.confirm(execution, 'failed', `Core confirmed Start was not applied (${original.startFailure.code}).`, null)
    } else if (original) {
      this.unknown(execution, original.issue ?? (original.startFailure
        ? `The original Start outcome is unconfirmed (${original.startFailure.code}).`
        : 'The original Start has no confirmed Run. Check its receipt again.'))
    }
    return false
  }
  private async reconcileTuiLaunch(execution: Execution, action?: PendingLaunchAction) {
    const tool = execution.tool
    if (tool.launchSaveError) await this.saveTuiLaunchFailure(execution)
    if (this.closed || tool.live !== execution) return false
    if (tool.createIntent === undefined || !this.args.inspectCreation) {
      if (action) throw new AgentMuxError('The exact original launch receipt is unavailable.', 'CONTROL_UNAVAILABLE')
      return false
    }
    const prepared = this.tuiPreparation(execution)
    const readOriginal = (checkBlocker?: true) => this.readLaunch(prepared, checkBlocker)
    let receipt = await readOriginal(action?.kind === 'release' || tool.pendingLaunch === 'retirement-unavailable' ? true : undefined)
    if (this.closed || tool.live !== execution) return false
    let original = receipt.admission
    let cancellationIssue: string | undefined
    if (action?.kind === 'cancel' && original?.phase === 'dispatched' && original.run === null && !original.retirement) {
      this.reportTuiLaunch(tool, 'dispatched')
      action.signal.throwIfAborted()
      if (!this.args.retireTuiCreation) throw new AgentMuxError('The original launch cancellation owner is unavailable.', 'CONTROL_UNAVAILABLE')
      // Native arbitrates the same persistent Runtime/operation against a late Start.
      try { receipt = await this.args.retireTuiCreation(prepared, original.runtime.runtimeId) }
      catch (error) {
        cancellationIssue = 'Cancellation receipt check: ' + message(error)
        try { receipt = await readOriginal(true) }
        catch (readError) { cancellationIssue += '; receipt observation failed: ' + message(readError) }
      }
      if (this.closed || tool.live !== execution) return false
      original = receipt.admission
    }
    const retirement = original?.retirement?.native
    if (retirement?.outcome === 'retired') {
      // Native's durable fence is authoritative even if Core's receipt write lost its acknowledgement.
      // Toolkit must still save its own finished execution before it releases admission.
      await this.confirm(execution, 'stopped', execution.admission.reason, null, true)
      return false
    }
    const run = original?.observation.availability === 'retained' ? original.run : retirement?.outcome === 'retained' ? retirement.run : null
    if (!run) {
      const canRelease = original?.phase === 'dispatched' && original.run === null &&
        original.observation.availability === 'not-observed' && original.observation.runtime?.runtimeId === original.runtime.runtimeId &&
        (original.retirement?.native === null || original.retirementBlocker === 'agent-role-unconfirmed')
      if (action?.kind === 'release' && canRelease) {
        action.signal.throwIfAborted()
        await this.releaseOriginalTuiLaunch(execution)
        return false
      }
      const pending = canRelease ? 'retirement-unavailable' : original?.retirement ? 'retirement-unconfirmed'
        : original?.phase === 'dispatched' && original.run === null ? 'dispatched' : !receipt.known ? 'not-observed' : undefined
      const issue = cancellationIssue ?? (action?.kind === 'release' ? 'The original Native no-Run observation and retirement blocker were not both confirmed.' : undefined)
        ?? original?.issue ?? (original?.startFailure ? `Core retained the original Start failure (${original.startFailure.code}).`
          : action && !original ? 'No original Core launch admission has been observed. The original outcome remains unconfirmed.' : undefined)
      if (action || issue || pending !== tool.pendingLaunch) this.reportTuiLaunch(tool, pending, issue)
      return false
    }
    if (run.kind !== 'terminal' || run.workspacePath !== execution.admission.target.workspacePath) {
      throw new AgentMuxError('The launch observation belongs to another Tool Run.', 'CONTROL_PROTOCOL_ERROR')
    }
    execution.admission.run = { hostId: 'local', runId: run.runId }
    tool.pendingLaunch = undefined
    tool.loadError = null
    if (run.state !== 'running') { await this.confirmTuiRun(execution, run); return false }
    await this.save(tool)
    tool.launchSaveError = null
    return true
  }
  private async recover(tool: Tool, action?: PendingLaunchAction, continuation?: AbortSignal): Promise<void> {
    const execution = this.execution(tool, tool.admission!); tool.live = execution
    if (execution.admission.definition.mode === 'tui') {
      execution.starting = Promise.resolve().then(async () => {
        try {
          if (!execution.admission.run && !await this.reconcileTuiLaunch(execution, action)) return
          if (this.closed || tool.live !== execution) return
          // Only a confirmed original Run may use the existing connection and lifecycle path.
          execution.port = await this.args.openRunPort()
          this.observeTui(execution)
          await this.checkTui(execution)
        } catch (error) {
          if (this.closed || tool.live !== execution) return
          if (execution.admission.run) this.unknown(execution, error)
          else this.reportTuiLaunch(tool, undefined, 'Receipt check: ' + message(error))
        } finally {
          // A failed or empty observation remains eligible for the next exact read.
          if (!execution.port && tool.live === execution) tool.live = null
        }
      }).finally(() => { execution.starting = null })
      await execution.starting
      return
    }
    execution.replayText = ''
    // The entire attachment attempt belongs to this owner, including failed-attempt release.
    execution.starting = Promise.resolve().then(async () => {
      try {
        if (!execution.admission.run && !await this.reconcileScriptLaunch(execution, continuation)) return
        execution.port = await this.args.openRunPort()
        const attached = await this.attach(execution)
        if (execution.ended || tool.live !== execution || execution.uncertain) return
        if (attached.run.state !== 'running') await this.finish(execution, attached)
        else if (this.closed || execution.failure || execution.stopRequested) await this.stopLane(tool, execution.admission.executionId)
        else { execution.admission.state = execution.resultError ? 'unknown' : 'running'; execution.admission.reason = execution.resultError; this.publish(tool) }
      } catch (error) {
        this.unknown(execution, error)
        if (execution.port && execution.admission.run) {
          try { await execution.port.release(ref(execution)) }
          catch (releaseError) { this.unknown(execution, message(error) + '; recovery attachment release is unconfirmed: ' + message(releaseError)) }
        }
        if (tool.live === execution) tool.live = null
      } finally {
        if (!execution.admission.run) {
          if (tool.live === execution) tool.live = null
          execution.complete()
        }
      }
    }).finally(() => { execution.starting = null })
    await execution.starting
  }
  private async requireObservationOwner(execution: Execution): Promise<void> {
    if (execution.tool.live === execution && !execution.ended && !this.closed) return
    // A replacement execution owns its own observation. Only this still
    // current, closing owner may release the attachment it just acquired.
    if (this.closed && execution.tool.live === execution && !execution.ended) await execution.port!.release(ref(execution))
    throw new AgentMuxError('Tool observation owner changed during attachment.', 'CONTROL_CANCELLED')
  }
  private async attach(execution: Execution, requireCurrentObserver = false): Promise<AgentMuxRunAttachment> {
    execution.attaching = true
    try {
      let attached = await execution.port!.attach(ref(execution), 0, event => this.accept(execution, event))
      if (requireCurrentObserver) await this.requireObservationOwner(execution)
      this.snapshot(execution, attached)
      if (execution.terminalHint && attached.run.state === 'running') {
        execution.terminalHint = false
        attached = await execution.port!.replay(ref(execution), execution.cursor)
        if (requireCurrentObserver) await this.requireObservationOwner(execution)
        this.snapshot(execution, attached)
      }
      execution.terminalHint = false
      this.restoreText(execution, attached)
      return attached
    } finally { execution.attaching = false }
  }
  private restoreText(execution: Execution, attached: AgentMuxRunAttachment) {
    if (execution.replayText === null) return
    if (execution.cursor < attached.run.latestOutputBytes || !execution.replayText.startsWith(execution.admission.text)) {
      throw new AgentMuxError('Recovered output does not confirm the persisted partial text.', 'CONTROL_PROTOCOL_ERROR')
    }
    execution.admission.text = execution.replayText; execution.replayText = null
  }
  private snapshot(execution: Execution, attached: AgentMuxRunAttachment) {
    if (attached.run.runId !== ref(execution).runId || attached.run.kind !== 'terminal') throw new AgentMuxError('Tool attachment returned another Run.', 'CONTROL_PROTOCOL_ERROR')
    if (attached.gap) throw new AgentMuxError('Tool output replay has a Gap.', 'CONTROL_PROTOCOL_ERROR')
    for (const chunk of attached.replay) {
      const failure = execution.failure
      try { this.bytes(execution, chunk.startByte, chunk.endByte, chunk.dataBytes) }
      catch (error) { if (failure || !execution.failure) throw error }
    }
  }
  private accept(execution: Execution, event: AgentMuxClientEvent) {
    if (execution.tool.live !== execution || execution.ended) return
    // The authoritative first attachment replays bytes emitted before create returns its exact identity.
    if (!execution.admission.run) return
    if ('run' in event && event.run?.runId && execution.admission.run && event.run.runId !== execution.admission.run.runId) return
    try {
      if (event.type === 'terminal-output') {
        const range = event.evidence.outputByteRange
        this.bytes(execution, range.startByte, range.endByte, event.dataBytes)
      } else if (event.type === 'terminal-snapshot') {
        if (event.gap) throw new AgentMuxError('Tool output snapshot has a Gap.', 'CONTROL_PROTOCOL_ERROR')
        for (const chunk of event.replay) this.bytes(execution, chunk.startByte, chunk.endByte, chunk.dataBytes)
      } else if (event.type === 'agent-error') throw new AgentMuxError(event.message, 'CONTROL_UNAVAILABLE')
      else if (event.type === 'process-state' && event.state !== 'running' && execution.admission.run) {
        if (execution.creating || execution.attaching) execution.terminalHint = true
        else void this.finish(execution)
      }
    } catch (error) {
      execution.failure = message(error)
      if (execution.port && execution.admission.run) void this.stopLane(execution.tool, execution.admission.executionId).catch(stopError => this.unknown(execution, stopError))
      else this.unknown(execution, error)
    }
  }
  private append(execution: Execution, text: string) {
    const previous = execution.replayText ?? execution.admission.text, combined = previous + text
    if (Buffer.byteLength(combined) > TOOLKIT_TEXT_MAX_BYTES || Buffer.byteLength(JSON.stringify(combined)) > TOOLKIT_TEXT_MAX_JSON_BYTES) {
      const characters = Array.from(text)
      let low = 0, high = characters.length
      while (low < high) {
        const middle = Math.ceil((low + high) / 2), next = previous + characters.slice(0, middle).join('')
        if (Buffer.byteLength(next) <= TOOLKIT_TEXT_MAX_BYTES && Buffer.byteLength(JSON.stringify(next)) <= TOOLKIT_TEXT_MAX_JSON_BYTES) low = middle
        else high = middle - 1
      }
      this.setText(execution, previous + characters.slice(0, low).join(''))
      throw new AgentMuxError('Tool output exceeds its text budget.', 'CONTROL_PROTOCOL_ERROR')
    }
    this.setText(execution, combined)
  }
  private setText(execution: Execution, text: string) {
    if (execution.replayText !== null) execution.replayText = text
    else execution.admission.text = text
  }
  private bytes(execution: Execution, start: number, end: number, bytes: Uint8Array) {
    if (execution.ended || end <= execution.cursor) return
    if (start > execution.cursor || end - start !== bytes.byteLength) throw new AgentMuxError('Tool output is not continuous ordered bytes.', 'CONTROL_PROTOCOL_ERROR')
    const fresh = bytes.subarray(Math.max(0, execution.cursor - start))
    execution.cursor = end; execution.rawBytes += fresh.byteLength
    if (execution.failure) return
    try {
      this.append(execution, execution.decoder.decode(fresh, { stream: true }))
      if (execution.rawBytes > TOOLKIT_TEXT_MAX_BYTES) throw new AgentMuxError('Tool raw output exceeds its byte budget.', 'CONTROL_PROTOCOL_ERROR')
    } catch (error) { execution.failure = message(error); throw error }
    this.publish(execution.tool)
  }
  private async finish(execution: Execution, initial?: AgentMuxRunAttachment): Promise<'running' | void> {
    if (execution.admission.definition.mode === 'tui') return await this.checkTui(execution)
    if (execution.ended || execution.tool.live !== execution) return
    if (execution.finishing) return await execution.finishing
    execution.finishing = (async () => {
      try {
        const final = initial ?? await execution.port!.replay(ref(execution), execution.cursor)
        if (execution.tool.live !== execution || execution.ended) return
        this.snapshot(execution, final)
        if (final.run.state === 'running') return 'running' as const
        if (execution.cursor !== final.run.latestOutputBytes) throw new AgentMuxError('Tool terminal output is incomplete.', 'CONTROL_PROTOCOL_ERROR')
        if (!execution.failure) {
          try { this.append(execution, execution.decoder.decode()) }
          catch (error) { execution.failure = message(error) }
        }
        this.restoreText(execution, final)
        await this.drainDocument(execution)
        // An exit event can arrive inside Core Stop, before its acceptance is known.
        // Wait only for that submission, never for Stop's later call back into finish.
        try { await execution.stopSubmission } catch { /* Rejected Stop leaves the natural terminal fact authoritative. */ }
        if (execution.tool.live !== execution || execution.ended) return
        const state = execution.failure ? 'failed' : execution.stopRequested ? 'stopped' : final.run.exitCode === 0 ? 'succeeded' : 'failed'
        const terminalReason = execution.failure ?? (state === 'succeeded' ? null : state === 'stopped' ? 'Stopped explicitly.' : 'Script exited unsuccessfully.')
        const reason = [terminalReason, execution.resultError].filter(Boolean).join('; ') || null
        await this.confirm(execution, state, reason, final.run.exitCode ?? null)
      } catch (error) { this.unknown(execution, error) }
    })().finally(() => { execution.finishing = null })
    return await execution.finishing
  }
  private async confirm(execution: Execution, state: ToolkitConfirmedResult['state'], reason: string | null, exitCode: number | null, cancelledPendingLaunch?: true) {
    const tool = execution.tool, { state: _state, reason: _reason, ...captured } = execution.admission
    const confirmed: ToolkitConfirmedResult = tool.latest?.executionId === execution.admission.executionId ? tool.latest
      : { ...captured, state, reason, endedAt: this.now(), exitCode, ...(cancelledPendingLaunch ? { cancelledPendingLaunch } : {}) }
    if (execution.admission.definition.mode === 'tui') {
      try {
        await this.save(tool, { latestConfirmed: confirmed, admission: null }, () => {
          tool.latest = confirmed; tool.admission = null; tool.live = null; tool.createIntent = undefined; tool.loadError = null
          tool.launchSaveError = null; tool.pendingLaunch = undefined; tool.preparationPending = false
          execution.ended = true; execution.complete()
        })
        execution.releaseLifecycle?.(); execution.releaseLifecycle = null
        this.publish(tool)
      } catch (error) {
        if (cancelledPendingLaunch) this.reportTuiLaunch(tool, 'retirement-unconfirmed', 'Saving the confirmed launch cancellation is unconfirmed: ' + message(error))
        else this.unknown(execution, 'TUI result persistence is unconfirmed: ' + message(error))
      }
      return
    }
    // Publishing success before durable acknowledgement would discard the old confirmed fact on save failure.
    try {
      await this.save(tool, { latestConfirmed: confirmed, admission: execution.admission }, () => {
        tool.latest = confirmed; execution.ended = true
        if (tool.parent && confirmed.state === 'succeeded' && confirmed.document !== null &&
            (confirmed.document !== undefined || !tool.successful?.document)) tool.successful = confirmed
        execution.admission.state = 'stopping'; execution.admission.reason = 'Result confirmed; exact Run cleanup pending.'
      })
      this.publish(tool)
      await this.closeChannel(execution)
      if (execution.port && execution.admission.run) {
        await execution.port.release(ref(execution))
        await execution.port.remove(ref(execution))
      }
      await this.save(tool, { latestConfirmed: confirmed, admission: null }, () => {
        tool.admission = null; tool.live = null; tool.createIntent = undefined; execution.capture = null; execution.complete()
      })
      this.publish(tool)
      // Cleanup failure retains only an owned cache; it cannot turn a confirmed result into an unknown Run.
      const snapshotRoot = execution.snapshotRoot ?? this.args.snapshotRoot
      if (execution.admission.definition.package && snapshotRoot) {
        await removeToolkitPackageSnapshot(snapshotRoot, execution.admission.executionId, execution.admission.definition.package.contentSHA256).catch(error => {
          console.warn("Confirmed Toolkit execution cache cleanup failed:", message(error))
        })
      }
    } catch (error) { execution.ended = false; this.unknown(execution, 'Tool result or cleanup is unconfirmed: ' + message(error)) }
  }
  async stop(id: string, executionId: string | null): Promise<ToolkitSnapshot> {
    const root = await this.load(id)
    const tool = root.display?.admission?.executionId === executionId ? root.display : root
    return await this.stopLane(tool, executionId)
  }
  private async releaseOriginalTuiLaunch(execution: Execution) {
    const tool = execution.tool
    const releasedLaunches = [...tool.releasedLaunches, execution.admission]
    try {
      await this.save(tool, { latestConfirmed: tool.latest, admission: null, releasedLaunches, manualStartRequired: true }, () => {
        tool.releasedLaunches = releasedLaunches; tool.manualStartRequired = true
        tool.admission = null; tool.live = null; tool.createIntent = undefined; tool.loadError = null
        tool.launchSaveError = null; tool.pendingLaunch = undefined; tool.preparationPending = false
        execution.complete()
      })
      this.publish(tool)
    } catch (error) {
      this.reportTuiLaunch(tool, 'retirement-unavailable', 'Saving the original launch release is unconfirmed: ' + message(error))
    }
  }
  async changePendingLaunch(id: string, executionId: string, kind: PendingLaunchAction['kind'], signal: AbortSignal): Promise<ToolkitSnapshot> {
    const tool = await this.load(id)
    // Wait for the original local Start/read lease to finish, then compare the same captured execution.
    while (tool.live?.starting) await tool.live.starting
    signal.throwIfAborted()
    if (this.closed || tool.error) throw new AgentMuxError(tool.error ?? 'Toolkit owner is closed.', 'CONTROL_UNAVAILABLE')
    const released = tool.manualStartRequired ? tool.releasedLaunches.at(-1) : undefined
    const original = tool.admission ?? released ?? tool.latest
    if (original?.executionId !== executionId || original.definition.mode !== 'tui' ||
        !tool.admission && !released && !tool.latest?.cancelledPendingLaunch && !original.run) {
      throw new AgentMuxError('The original pending TUI launch changed; check the Tool before acting.', 'CONFIG_CONFLICT')
    }
    if (tool.admission) {
      if (original.run) await this.observeOriginalExecution(tool)
      else await this.recover(tool, { kind, signal })
    }
    return this.current(tool)
  }
  private async stopLane(tool: Tool, executionId: string | null): Promise<ToolkitSnapshot> {
    if (tool.admission?.executionId !== executionId && !(tool.admission === null && executionId === null)) {
      throw new AgentMuxError('Tool execution changed; stop targets one captured execution.', 'CONFIG_CONFLICT')
    }
    if (!tool.admission) return this.current(tool)
    if (tool.admission.run && !tool.live && !this.closed) {
      await this.recover(tool)
      if (!tool.admission && tool.latest?.executionId === executionId) return this.current(tool)
      if (tool.admission?.executionId !== executionId) throw new AgentMuxError('Tool execution changed during recovery.', 'CONFIG_CONFLICT')
    }
    const execution = tool.live
    if (execution?.ended) {
      if (execution.finishing) await execution.finishing
      return this.current(tool)
    }
    if (!execution?.port || !tool.admission.run) throw new AgentMuxError('Tool Run identity is unconfirmed.', 'CONTROL_UNAVAILABLE')
    if (!execution.stopRequested) {
      // Register before invoking the port: it may synchronously publish an exit.
      execution.stopSubmission ??= Promise.resolve().then(async () => {
        await execution.port!.stop(ref(execution))
        execution.stopRequested = true
      })
      const submission = execution.stopSubmission
      execution.admission.state = 'stopping'; execution.admission.reason = 'Stop confirmation pending.'; this.publish(tool)
      try { await submission }
      catch (error) {
        const observedState = await this.finish(execution)
        if (execution.ended && tool.admission === null && tool.latest?.executionId === execution.admission.executionId) return this.current(tool)
        if (tool.live !== execution) throw error
        const observed = this.current(tool)
        const observedScript = observed.kind === 'package-unavailable' ? observed.retained : observed.kind === 'script' ? observed : null
        const outcome = observedScript?.state === 'unknown' ? observedScript.reason : null
        const reason = 'Stop unconfirmed: ' + message(error) + (outcome ? '; ' + outcome : '')
        this.unknown(execution, reason)
        // Core Stop detaches before submission, including a rejected one.
        // Restore only the same confirmed live Run's observation, once; the
        // original Stop remains rejected and no new execution is admitted.
        if (observedState === 'running' && !this.closed && execution.admission.definition.mode !== 'tui') {
          try {
            const attached = await this.attach(execution, true)
            if (tool.live === execution && !execution.ended && !this.closed && attached.run.state !== 'running') await this.finish(execution, attached)
          } catch (observationError) { this.unknown(execution, reason + '; observation unconfirmed: ' + message(observationError)) }
        }
        throw error
      } finally { if (execution.stopSubmission === submission) execution.stopSubmission = null }
    }
    await this.finish(execution)
    // Core Stop releases the old attachment. Its receipt may precede terminal metadata;
    // retain observation of this same Run rather than losing the later authoritative exit.
    if (tool.live === execution && !execution.ended && execution.admission.state === 'stopping' && execution.admission.definition.mode !== 'tui') {
      const attached = await this.attach(execution)
      if (attached.run.state !== 'running') await this.finish(execution, attached)
    }
    return this.current(tool)
  }
  async subscribe(id: string, snapshot: Lease['snapshot'], end: Lease['end'], signal: AbortSignal, options?: { evaluateOnDisplay?: boolean }) {
    if (signal.aborted || this.closed) throw new AgentMuxError('Tool reader cancelled or closed.', 'CONTROL_CANCELLED')
    const tool = await this.load(id)
    await this.observeOriginalExecution(tool)
    const resolved = await this.resolve(tool).catch(() => null)
    if (signal.aborted || this.closed) throw new AgentMuxError('Tool reader cancelled or closed during establishment.', 'CONTROL_CANCELLED')
    let released = false
    const evaluates = options?.evaluateOnDisplay === true && Boolean(resolved?.definition.display || tool.display?.admission?.definition.display)
    const firstDisplayReader = evaluates && tool.displayReaders++ === 0
    const lease: Lease = { snapshot, end, release: () => {
      if (released) return
      released = true; tool.leases.delete(lease); signal.removeEventListener('abort', lease.release)
      if (evaluates) --tool.displayReaders
    } }
    tool.leases.add(lease); signal.addEventListener('abort', lease.release, { once: true })
    if (signal.aborted) lease.release()
    if (!released) {
      try { snapshot(this.current(tool)) } catch (error) { lease.release(); throw error }
      if (firstDisplayReader) void this.evaluate(id, undefined, new AbortController().signal).catch(error => {
        // Keep the reader and the original ordinary execution available.
        const display = this.displayTool(tool)
        if (!display.admission) { display.sourceError = 'Display evaluation unavailable: ' + message(error); this.publish(display) }
      })
    }
    return { dispose: lease.release }
  }
  async dispose(): Promise<void> {
    this.closed = true
    await this.loadWork
    for (const tool of [...this.tools.values()].flatMap(value => [value, ...(value.display ? [value.display] : [])])) {
      for (const lease of [...tool.leases]) { lease.release(); try { lease.end() } catch {} }
      const execution = tool.live
      if (!execution) continue
      if (execution.admission.definition.mode === 'tui') {
        if (execution.starting) await execution.starting.catch(error => this.unknown(execution, error))
        if (execution.finishing) await execution.finishing
        execution.releaseLifecycle?.(); execution.releaseLifecycle = null
        // The durable Run outlives this host owner; closing its observer is not Stop.
        execution.complete()
        continue
      }
      if (execution.channel?.connected && !execution.resultEnded) this.unavailableDocument(execution, 'Owner closed before the original machine stream reached EOF.')
      await this.closeChannel(execution).catch(error => this.unknown(execution, 'Tool channel cleanup is unconfirmed: ' + message(error)))
      if (execution.starting) {
        try { await execution.starting } catch (error) { this.unknown(execution, error) }
      }
      if (execution && !execution.ended && execution.admission.run && execution.port) {
        try { await this.stopLane(tool, execution.admission.executionId) }
        catch (error) { this.unknown(execution, error) }
      }
      if (execution.finishing) await execution.finishing
      if (!execution.uncertain) await execution.done
    }
  }
}

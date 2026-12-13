import { describeError } from './error-presentation.js'
import type { ClientDeliveryLog } from './delivery-diagnostics.js'
import { agentPromptInputId } from '@agentmux/core/prompt-condition'
import { readAgentPromptPreparationWait } from '@agentmux/core/prompt-preparation'
import type { AgentInputSubmissionReceipt, AgentInputWaitStopReceipt, AgentSessionUserMessage } from '@agentmux/core'
import type { AgentInputMailboxItem } from '@agentmux/core/agent-input-mailbox'
import { originalInputAcceptance, originalInputIsInspectionOnly, originalInputUnavailableImage } from '@agentmux/core/input-receipt-projection'
import { deliveryFailure } from '@agentmux/core/delivery-attempt'

export type MessageDeliveryDiagnostic = {
  error: unknown
  errorCode?: string | undefined
  logId?: string | undefined
  log?: ClientDeliveryLog | undefined
  preparationReason?: 'context-compaction' | 'native-busy' | undefined
  /** Facts about the original operation take precedence over this attempt's zero-byte refusal. */
  inputUnconfirmed?: boolean | undefined
  originalDeliveryRunChanged?: boolean | undefined
  /** Original Core receipts; an error or a waiting phase cannot stand in for these facts. */
  /** Recovery refusal has no ordinary wait key or admission. Avoid including the launch body in diagnostics. */
  unappliedRecovery?: { submissionId: string; lifecycleOperationId: string } | undefined
  inputReceipt?: AgentInputSubmissionReceipt | undefined
  /** Core's typed conversation projection; it does not invent the omitted operation or waiting phase. */
  inputSubmission?: AgentSessionUserMessage['inputSubmission'] | undefined
  /** Core's unique native adoption of this original input, independent of its transport receipt. */
  nativeAdmitted?: boolean | undefined
  inputStopReceipt?: AgentInputWaitStopReceipt | undefined
  /** A mailbox read's current failure can accompany a previously confirmed receipt. */
  originalReadFailure?: { item: AgentInputMailboxItem; retained: boolean } | undefined
  context?: 'delivery' | 'tool' | undefined
}

function fields(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

/** An exact stop covers one original input and waiting generation. */
export function isOriginalInputWaitStopped(input: AgentInputSubmissionReceipt | undefined, stop: AgentInputWaitStopReceipt | undefined): boolean {
  if (!input || stop?.outcome !== 'stopped-before-dispatch' || stop.ref.waitGeneration !== input.ref.waitGeneration ||
      input.admission !== null || input.control.state === 'dispatch-authorized') return false
  const key = input.ref.key, stopped = stop.ref.key
  return stopped.kind === key.kind && stopped.agentSessionId === key.agentSessionId &&
    stopped.expectedRun.runId === key.expectedRun.runId && agentPromptInputId(stopped) === agentPromptInputId(key)
}

/** Presentation only: no input admission, error-string protocol interpretation or replay decision. */
export function presentMessageDeliveryFailure(input: MessageDeliveryDiagnostic) {
  const reading = input.originalReadFailure
  if (reading && !input.inputReceipt && !input.inputSubmission && !input.nativeAdmitted) return {
    kind: 'unknown', title: '原输入观察未确认', state: '本次没有读到原回执，原记录保留。', action: '可刷新核对原记录。'
  }
  const outcome = presentDeliveryOutcome(input)
  if (!reading) return outcome
  const prior = reading.retained ? '此前已读 · ' : ''
  return { ...outcome, title: prior + outcome.title, state: prior + outcome.state, action: '可刷新核对原记录。' }
}

function presentDeliveryOutcome(input: MessageDeliveryDiagnostic) {
  const presented = describeError(input.error)
  const failure = input.log?.record.error ?? fields(input.error)
  const code = input.errorCode ?? (typeof failure?.code === 'string' ? failure.code : presented.code)
  const capacity = deliveryFailure(failure).storageCapacity ?? deliveryFailure({ code }).storageCapacity
  const knownCause = capacity === 'disk-full' ? '目标 Host 磁盘空间不足'
    : capacity === 'quota' ? '目标 Host 存储配额耗尽' : capacity === 'capacity' ? '目标 Host 存储容量不足'
    : code === 'CONTROL_PROTOCOL_ERROR' ? '投递接口返回了无效的响应' : undefined
  const originalMessage = failure || input.error != null ? describeError(failure ?? input.error).message : ''
  const readableCause = originalMessage.length <= 180 && !/[\n\r{}]/u.test(originalMessage) && !/^\s*\[/u.test(originalMessage) ? originalMessage : ''
  const cause = knownCause ?? readableCause
  const control = fields(failure?.controlFailure)
  const receipt = input.inputReceipt
  const status = receipt?.status ?? input.inputSubmission?.status
  const accepted = originalInputAcceptance(receipt ?? input.inputSubmission, input.nativeAdmitted)
  if (accepted === 'native-admitted') {
    const prior = !input.nativeAdmitted && receipt?.nativeAdoption?.state === 'observed' && receipt.nativeAdoption.refresh === 'unavailable'
    const transport = status === 'terminal-confirmed' ? '终端已确认写入原消息。'
      : status === 'launch-carried' ? '原消息随恢复启动提交。'
      : status === 'stopped' || isOriginalInputWaitStopped(receipt, input.inputStopReceipt) ? '原等待已停止。'
      : status === 'waiting' ? '原传输回执仍为等待确认。' : '原传输回执仍待核实。'
    return { kind: 'native-admitted', title: prior ? '上次已确认接收' : '原对话已接收',
      state: (prior ? '上次已在原对话找到这条输入。本次未能重新读取记录。' : '已在原对话找到这条输入。') + transport,
      action: '可在原对话查看后续回复。' }
  }
  if (receipt?.persistence === 'observed') return { kind: 'unknown', title: '已读到原输入 · 保存未确认',
    state: 'Core 读到了原记录，尚未确认它的耐久性。原消息和投递记录会保留。',
    action: '可以再次核对原输入。' }
  // A terminal original-owner receipt resolves prior uncertainty. The old error remains in the report.
  if (status === 'launch-carried') return { kind: 'launch-carried', title: '恢复启动已携带消息',
    state: '恢复启动已携带原消息；Agent 是否接收尚未确认。', action: '可检查原输入与 Agent 回复；不会重新发送这条消息。' }
  if (status === 'terminal-confirmed') return { kind: 'terminal-confirmed', title: '已写入终端',
    state: '终端已确认写入原消息。Agent 是否接收、何时处理仍待确认。', action: '可查看原对话或终端，避免重复发送。' }
  if (accepted === 'admitted') return { kind: 'admitted', title: '输入已确认',
    state: '原消息已接收；Agent 后续处理尚未确认。', action: '可在原对话查看 Agent 回复。' }
  if (status === 'not-applied') return { kind: 'not-applied', title: '尚未送出',
    state: '这次输入尚未送达，原消息已保留。', action: '可在原条目查看重新发送或移回草稿的可用操作。' }
  if (isOriginalInputWaitStopped(receipt, input.inputStopReceipt)) return { kind: 'stopped', title: '已停止等待',
    state: 'Core 已确认停止这一代等待，原消息保留。', action: '再次发送会重新确认这条原消息。' }
  if (receipt?.continuation === 'continue-handoff') return { kind: 'saved-waiting', title: '可继续原投递',
    state: 'Core 保留了原投递记录。继续时会重新核对原输入的接纳状态。',
    action: '可明确继续同一次投递。' }
  const unknown = input.inputUnconfirmed || control?.disposition === 'unknown' ||
    typeof control?.confirmedInputBytes === 'number' && control.confirmedInputBytes > 0 ||
    status === 'unknown' || receipt && (receipt.admission !== null || receipt.control.state === 'dispatch-authorized')
  const noInput = !unknown && control?.disposition === 'not_applied' && control.confirmedInputBytes === 0
  if (noInput && (capacity || code === 'AGENT_INPUT_INTAKE_RETRYABLE')) return {
    kind: 'not-applied', title: knownCause ?? '无法保存原消息',
    state: `${cause ? cause + '。' : ''}本次尝试未写入输入。`,
    action: '原消息已保留。可在待发详情查看接续状态。'
  }
  const reason = input.preparationReason ?? readAgentPromptPreparationWait(failure)?.reason
  if (input.unappliedRecovery && !receipt && !input.inputSubmission && !unknown) return {
    kind: 'condition-changed', title: '恢复对话时消息未发出',
    state: '恢复对话时，这条消息没有发出。原文已保留。',
    action: '选择“移至草稿”可把原文追加到已有草稿并归档原记录。检查后再发送。'
  }
  if (code === 'AGENT_PROMPT_CONDITION_CHANGED') return { kind: 'condition-changed', title: '发送条件已变化',
    state: '本次尝试未写入输入；原消息此前的投递结果仍需核对。',
    action: '请先查看 Agent 回复。可将原文移至草稿，核对后作为新消息发送；原记录会保留。' }
  if (status === 'unknown' && receipt?.nativeAdoption && receipt.nativeAdoption.state !== 'observed') {
    const checked = receipt.nativeAdoption.state
    const title = { ambiguous: '找到多条候选记录', unavailable: '原生记录暂不可读',
      unconfirmed: '已核对，接收仍待确认' }[checked]
    const state = { ambiguous: '原对话有多条匹配记录，无法唯一确认这次投递。',
      unavailable: '本次未能读取原投递的原生证据，原传输回执仍待核实。',
      unconfirmed: '本次未找到能确认这条原输入的记录，原传输回执仍待核实。' }[checked]
    return { kind: 'unknown', title, state, action: '可在原对话查看后续回复。' }
  }
  if (unknown) return { kind: 'unknown', title: '发送结果待核实',
    compactCause: knownCause,
    state: [cause, input.originalDeliveryRunChanged
      ? '终端已切换，还不能确认 Agent 是否收到这条消息。后续消息单独确认。'
      : '这条消息此前是否已输入仍待核实，原消息和操作会保留。'].filter(Boolean).join('\n'),
    action: originalInputIsInspectionOnly(receipt)
      ? '先核对原投递。查询不会重发消息。'
      : '先查看原对话与投递记录，避免重复发送。' }
  const unavailable = receipt ? originalInputUnavailableImage(receipt)
    : input.inputSubmission?.status === 'waiting' ? input.inputSubmission.unavailableImage : undefined
  if (unavailable !== undefined) return { kind: 'saved-waiting', title: `第 ${unavailable} 张图片不可用`,
    state: `第 ${unavailable} 张图片不可用，原消息已保存，尚未派发。`, action: '可接回原等待，或停止等待后更换图片。' }
  if (receipt) {
    if (receipt.status === 'stopped') return { kind: 'stopped', title: '已停止等待',
      state: 'Core 已确认停止这一代等待，原消息保留。', action: '再次发送会重新确认这条原消息。' }
    if (receipt.status === 'waiting' && receipt.control.state === 'enabled' && receipt.admission === null) {
      const wait = receipt.control.waiting
      const owned = receipt.observation === 'owned'
      // First save may precede all observations. Ownership alone provides
      // no failure reason and does not imply that a diagnostic exists.
      if (!wait && owned) return { kind: 'saved-waiting', title: '已保存 · 等待确认',
        state: '原消息已保存，正在等待投递回执。', action: '可核对原消息的最新状态，或停止这一代等待。' }
      if (wait?.phase === 'service' && wait.wake === 'session-restored' && owned) return {
        kind: 'saved-waiting', title: '已保存 · 等待确认',
        state: '暂时无法核对原消息的投递条件。连接或会话恢复后，Core 会继续核对。',
        action: '可核对原消息的最新状态，或停止这一代等待。' }
      const starting = wait?.reason === 'native-session-starting'
      return { kind: 'saved-waiting', title: !owned && (wait?.phase === 'runtime' || wait?.phase === 'session') ? '已保存 · 等待确认' : wait?.phase === 'runtime' ? '已保存 · 等待连接' : starting ? '已保存 · 等待启动' : wait?.phase === 'session' ? '已保存 · 等待恢复' : '已保存 · 等待确认',
        state: !owned && (wait?.phase === 'runtime' || wait?.phase === 'session') ? '原消息由 Core 保存；当前等待尚未接回，需要继续确认原输入。'
          : wait?.phase === 'observer' ? '本次观察已结束，原消息仍由 Core 保存。'
          : wait?.phase === 'authorization' ? '原消息已保存；需要原作者的当前授权才能继续确认。'
          : wait?.phase === 'runtime' ? '原消息已保存；原 Runtime 连接恢复后继续确认这条消息。'
          : starting ? '原消息由 Core 保存；Agent 完成启动后自动继续首次投递。'
          : wait?.phase === 'session' ? '原消息由 Core 保存；原 Session 语义恢复后自动继续首次投递。'
          : cause ? `原消息已保存。输入环境尚未确认：${cause}` : '原消息已保存，输入环境尚未确认。完整原因保留在详情中。',
        action: owned && (wait?.wake === 'runtime-restored' || wait?.wake === 'session-restored') ? '可停止这一代等待。' : '可继续确认原环境，或停止这一代等待。' }
    }
  }
  if (!receipt && input.inputSubmission?.status === 'waiting') return { kind: 'saved-waiting', title: '已保存 · 等待确认',
    state: '原消息已保存，正在等待输入条件确认。', action: '可查看原输入记录。' }
  if (!receipt && input.inputSubmission?.status === 'stopped') return { kind: 'stopped', title: '已停止等待',
    state: '原输入已停止等待，原消息保留。', action: '可查看原输入记录。' }
  if (code === 'AGENT_NATIVE_IDENTITY_UNCONFIRMED' && noInput) return { kind: 'recovery-required', title: '消息未送出',
    compactCause: '尚未确认原会话的续接标识。', state: '尚未确认原会话的续接标识，本次消息未送出。',
    action: '原文已保留。请到原对话查看接续选项。' }
  if (reason && noInput) return { kind: 'waiting',
    title: reason === 'context-compaction' ? '正在整理上下文' : 'Agent 暂时忙碌',
    state: '本次尝试尚未写入输入，原消息已保留。', action: '稍后重试这条原消息。' }
  if (code === 'AGENT_PROMPT_PREPARATION_FAILED') return { kind: 'preparation', title: '本次准备未完成',
    state: noInput ? '本次尝试尚未写入输入，原消息已保留。' : '准备步骤没有确认完成；输入结果仍待核实。',
    action: noInput ? '可以重试这条原消息，或查看原终端。' : '先查看原对话与投递记录，再决定是否重试。' }
  // Short authored messages remain useful. A serialized diagnostic stays in full in the report.
  return { kind: noInput ? 'failed' : 'unknown', title: input.context === 'tool' ? '操作未完成' : '发送未完成',
    compactCause: cause || undefined,
    state: cause || '未能确认这次操作的结果，完整原因保留在技术详情中。',
    action: input.context === 'tool' ? '草稿已保留，请查看具体原因与可用动作。' : noInput ? '原消息已保留，可以重试。' : '输入结果未知，请先核对原对话与投递记录。' }
}

function diagnosticJSON(value: unknown, space = 2): string {
  const ancestors: object[] = [], errors = new WeakMap<object, Record<string, unknown>>()
  return JSON.stringify(value, function (_key, item: unknown) {
    if (typeof item !== 'object' || item === null) return typeof item === 'bigint' ? String(item) : item
    if (item instanceof Error || typeof DOMException !== 'undefined' && item instanceof DOMException) {
      let view = errors.get(item)
      if (!view) { view = Object.fromEntries([...new Set(['name', 'message', ...Object.getOwnPropertyNames(item)])].map(key => [key, (item as unknown as Record<string, unknown>)[key]])); errors.set(item, view) }
      item = view
    }
    while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop()
    if (ancestors.includes(item as object)) return '[circular reference]'
    ancestors.push(item as object)
    return item
  }, space) ?? String(value)
}

/** A readable projection of received facts, never an admission or retry decision. */
export function messageDeliveryDiagnosticReport(input: MessageDeliveryDiagnostic): string {
  const summary = presentMessageDeliveryFailure(input), receipt = input.inputReceipt
  const error = fields(input.error), wait = receipt?.control.waiting
  const brief = (value: unknown, limit = 180) => {
    const text = typeof value === 'string' ? value : diagnosticJSON(value, 0)
    return text.length > limit ? `${text.slice(0, limit)}…（其余见完整资料）` : text
  }
  const recovery = !receipt && !input.inputSubmission && !input.nativeAdmitted ? input.unappliedRecovery : undefined
  const lines = ['AgentMux Message Tool 诊断', `${summary.title} · ${summary.state}`, summary.action,
    `原输入: ${receipt ? JSON.stringify(receipt.ref.key) : recovery ? '原恢复输入 ' + JSON.stringify(recovery) : '未知（未收到 Core 输入回执）'}`,
    `等待代次: ${receipt?.ref.waitGeneration ?? (recovery ? '不适用' : '未知')}`,
    `Core: ${receipt ? `status=${receipt.status}; persistence=${receipt.persistence}; control=${receipt.control.state}; observation=${receipt.observation}` : recovery ? 'launchInput.state=not-applied' : '未知'}`,
    `admission: ${receipt ? receipt.admission === null ? 'null（本回执无输入记录，不代签此前未输入）' : '收到原输入记录（实际层次见 status，完整字段见资料）' : recovery ? '不适用' : '未知'}`]
  const currentRead = input.originalReadFailure?.item
  const currentReceipt = currentRead?.kind === 'controlled' ? currentRead.receipt : null
  if (currentRead?.failure) lines.push(`本次原回执读取: ${brief(currentRead.failure.message)}`)
  else if (currentReceipt?.admissionFailure) {
    lines.push(`本次接纳读取（等待代次 ${currentReceipt.ref.waitGeneration}）: ${brief(currentReceipt.admissionFailure.message)}`)
  }
  if (receipt?.control.deliveryKey) lines.push(`实际投递: ${JSON.stringify(receipt.control.deliveryKey)}`)
  if (receipt?.continuation) lines.push(`可用的原操作续接: ${receipt.continuation}`)
  const dispatch = receipt?.admission?.admission
  if (dispatch) lines.push(`admission.admission: ${JSON.stringify({ transport: dispatch.transport,
    nativeOutcome: dispatch.native?.outcome, acknowledged: dispatch.acknowledged, notApplied: dispatch.notApplied,
    uncertainTurn: dispatch.uncertainTurn, startByte: dispatch.startByte, endByte: dispatch.endByte })}`)

  if (wait) lines.push(`等待（inputReceipt.control.waiting）: phase=${wait.phase}; reason=${wait.reason}; wake=${wait.wake}${'mechanism' in wait && wait.mechanism ? `; mechanism=${wait.mechanism}` : ''}${'observation' in wait && wait.observation?.phase ? `; observation.phase=${wait.observation.phase}（观察位置）` : ''}`)
  if (input.inputStopReceipt) lines.push(`停止回执: ${JSON.stringify(input.inputStopReceipt)}`)
  if (input.inputUnconfirmed) lines.push('此前客户端输入标记: 待核实；当前结论见上述 Core 回执。')
  if (input.errorCode && !error?.code) lines.push(`errorCode: ${input.errorCode}`)
  if (error?.controlFailure) lines.push(`本次 error.controlFailure: ${JSON.stringify(error.controlFailure)}`)
  const seen = new Set<object>()
  let cause: unknown = input.error, source = 'error'
  for (let depth = 0; depth < 3 && cause !== undefined; depth++) {
    const record = fields(cause)
    if (record && seen.has(record)) { lines.push(`${source}: [circular reference]`); break }
    if (record) seen.add(record)
    lines.push(`${source}: ${brief(record ? { name: record.name, code: depth === 0 ? input.errorCode ?? record.code : record.code, message: record.message, truncated: record.truncated } : cause, 360)}`)
    // Opaque detail is evidence, not a parsed protocol or an inferred root cause.
    if (record?.detail !== undefined) lines.push(`${source}.detail（收到的原因字段）: ${brief(record.detail, 800)}`)
    cause = record?.cause; source += '.cause'
    if (depth === 2 && cause !== undefined) lines.push('更深原因链见完整资料。')
  }
  const waitingFailure = wait?.phase === 'native-environment' ? wait.observation?.failure : wait?.failure
  if (waitingFailure && waitingFailure !== input.error) {
    const source = wait?.phase === 'native-environment' ? 'inputReceipt.control.waiting.observation.failure' : 'inputReceipt.control.waiting.failure'
    lines.push(`${source}: ${brief({ name: waitingFailure.name, code: waitingFailure.code, message: waitingFailure.message, truncated: waitingFailure.truncated }, 360)}`)
    if (waitingFailure.detail) lines.push(`${source}.detail（收到的原因字段）: ${brief(waitingFailure.detail, 800)}`)
    if (waitingFailure.controlFailure) lines.push(`${source}.controlFailure: ${JSON.stringify(waitingFailure.controlFailure)}`)
  }
  if (input.log) lines.push(`日志来源: ${JSON.stringify({ owner: input.log.owner, localSaved: input.log.localSaved,
    hostId: input.log.record.hostId, agentSessionId: input.log.record.agentSessionId, expectedRunId: input.log.record.expectedRunId,
    operationId: input.log.record.operationId, afterSubmissionId: input.log.record.afterSubmissionId,
    stage: input.log.record.stage, startedAt: input.log.record.startedAt, failedAt: input.log.record.failedAt,
    durationMs: input.log.record.failedAt >= input.log.record.startedAt ? input.log.record.failedAt - input.log.record.startedAt : null,
    remoteAvailability: input.log.remote?.availability, remotePersistence: input.log.remote?.persistence })}`)
  if (input.log?.record.error) {
    lines.push(`log.record.error（日志来源）: ${brief({ name: input.log.record.error.name, code: input.log.record.error.code, message: input.log.record.error.message, truncated: input.log.record.error.truncated }, 360)}`)
    if (input.log.record.error.detail) lines.push(`log.record.error.detail（收到的原因字段）: ${brief(input.log.record.error.detail, 800)}`)
    if (input.log.record.error.controlFailure) lines.push(`log.record.error.controlFailure: ${JSON.stringify(input.log.record.error.controlFailure)}`)
  }
  const ids = [...new Set([input.logId, typeof error?.logId === 'string' ? error.logId : undefined,
    input.log?.record.logId, input.log?.record.coreLogId].filter(Boolean))]
  if (ids.length) lines.push(`logid: ${ids.join(', ')}`)
  return lines.join('\n')
}

/** One received snapshot. Upstream truncation remains visible; omitted bytes cannot be recreated. */
export function messageDeliveryDiagnosticExport(input: MessageDeliveryDiagnostic): string {
  const wait = input.inputReceipt?.control.waiting
  const original = wait?.phase === 'native-environment' ? wait.observation?.failure : wait?.failure
  // Only the exact same object has a source reference. Equal text/code never merges sources.
  const error = original !== undefined && input.error === original ? { sourceRef: wait?.phase === 'native-environment'
    ? 'inputReceipt.control.waiting.observation.failure' : 'inputReceipt.control.waiting.failure' } : input.error
  return diagnosticJSON({ scope: '实际收到的诊断资料；上游 truncated 标记保留，不代表恢复被上游省略的原文。',
    ...input, error })
}

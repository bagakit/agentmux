import { canWakeOwnedInput } from './owned-input-wait'
import type { PromptPreparationRetryProgress } from './prompt-preparation-retry'
import type { AgentInputSubmissionReceipt, AgentInputWaitStopReceipt } from '@agentmux/core'
import { isOriginalInputWaitStopped, presentMessageDeliveryFailure, type MessageDeliveryDiagnostic } from '@agentmux/client-ui/message-delivery-presentation'
import { originalInputAcceptance, originalInputCanRejoin, originalInputIsInspectionOnly } from '@agentmux/core/input-receipt-projection'

export type ComposerQueuedMessage = {
  id: string
  /** Exact original intent scope, never inferred from its body or the current Run. */
  inputOrigin?: { hostId: string; key: import('@agentmux/core/prompt-condition').AgentPromptInputKey }
  text: string
  inputImages?: readonly import('@agentmux/core').AgentInputImageReference[]
  localPastedImages?: true
  enqueuedAt?: number
  status: 'queued' | 'restoring' | 'deferred' | 'failed'
  storageWait?: 'waiting' | 'stopped'
  deliverable: boolean
  cancellable?: boolean
  editable?: boolean
  immediateSend?: boolean
  /** This send targets the current terminal, where the CLI may queue the message. */
  terminalSend?: true
  preparationWait?: PromptPreparationRetryProgress
  /** The original control binding, including before its first typed receipt arrives. */
  inputControlled?: boolean
  /** Core observation for reading this queue entry in the original mailbox. */
  nativeAdmitted?: true
  inputReceipt?: AgentInputSubmissionReceipt
  resumeInputReceipt?: NonNullable<NonNullable<import('@agentmux/core').AgentMuxAgentSession['continuity']>['launchInput']>
  inputStopReceipt?: AgentInputWaitStopReceipt
  imageWait?: AgentInputSubmissionReceipt['ref']
  preparing?: boolean
  sending?: boolean
  unconfirmed?: boolean
  originalDeliveryRunChanged?: boolean
  recoveryNotSent?: boolean
  errorCode?: string
  error?: string
  logId?: string
  awaitingExplicitSend?: true
  /** The queue itself will deliver this entry once nothing blocks it; false or absent needs an explicit Send. */
  wakesItself?: boolean
  archived?: true
  confirmed?: boolean
}

export function queuedInputAccepted(entry: ComposerQueuedMessage): boolean {
  return originalInputAcceptance(entry.inputReceipt, entry.nativeAdmitted) !== undefined
}

export function queuedInputContinuationLabel(entry: ComposerQueuedMessage): string | undefined {
  if (entry.recoveryNotSent) return '核对原对话的接续'
  if (originalInputIsInspectionOnly(entry.inputReceipt)) return '核对原投递'
  if (!entry.inputReceipt || !originalInputCanRejoin(entry.inputReceipt) && !canWakeOwnedInput(entry.inputReceipt)) return undefined
  if (entry.inputReceipt.status === 'not-applied') return '重试原消息'
  if (entry.inputReceipt.continuation === 'continue-handoff') return '继续原投递'
  return '接回原等待'
}

export function queuedSendDetail(entry: ComposerQueuedMessage): string {
  return entry.terminalSend ? '立即提交到原终端，由 Agent 决定何时接收' : '只发送这条原消息'
}

/** Labels describe the queue owner's facts, not native CLI rendering or model progress. */
export function queuedMessageState(entry: ComposerQueuedMessage, pendingInteraction = false) {
  if (queuedInputAccepted(entry)) {
    const outcome = presentMessageDeliveryFailure({ error: null, inputReceipt: entry.inputReceipt,
      nativeAdmitted: entry.nativeAdmitted, inputStopReceipt: entry.inputStopReceipt })
    return { label: entry.archived ? '已归档 · ' + outcome.title : outcome.title, detail: outcome.state, busy: false }
  }
  if (entry.inputReceipt?.persistence === 'observed') return { label: '已读到原输入 · 保存未确认',
    detail: '原记录仍可核对。保存确认和投递结果分别记录。', busy: Boolean(entry.preparing || entry.sending) }
  if (!entry.archived && entry.inputReceipt?.continuation === 'continue-handoff') return { label: '可继续原投递',
    detail: '继续时 Core 会核对原投递记录和接纳状态。', busy: Boolean(entry.preparing || entry.sending) }
  if (entry.inputReceipt?.status === 'launch-carried') return { label: entry.archived ? '已归档 · 恢复启动已携带消息' : '恢复启动已携带消息',
    detail: '恢复启动已携带原消息；Agent 是否接收尚未确认。归档不会撤回输入，不能恢复为待发重投。', busy: false }
  if (entry.resumeInputReceipt?.state === 'launch-carried') return { label: entry.archived ? '已归档 · 随恢复启动提交' : '随恢复启动提交',
    detail: 'Runtime 已确认恢复启动携带这条原消息；CLI 是否采用、Agent 是否完成另行核对。不会再通过终端重发；归档不会撤回启动输入。', busy: false }
  if (entry.resumeInputReceipt?.state === 'not-applied') {
    const { input, lifecycleOperationId } = entry.resumeInputReceipt
    const { title, state } = presentMessageDeliveryFailure({ error: null,
      unappliedRecovery: { submissionId: input.submissionId, lifecycleOperationId } })
    return { label: title, detail: state, busy: false }
  }
  if (entry.resumeInputReceipt?.state === 'terminal-confirmed') return { label: entry.archived ? '已归档 · 终端输入已确认' : '终端输入已确认',
    detail: '原终端已确认恢复后的输入字节；Native 是否采用与任务完成另行核对。不会重新派发这条原输入。', busy: false }
  if (entry.inputReceipt?.status === 'terminal-confirmed') {
    const { title, state } = presentMessageDeliveryFailure({ inputReceipt: entry.inputReceipt, error: null })
    return { label: entry.archived ? '已归档 · ' + title : title, detail: state, busy: false }
  }
  if (entry.inputReceipt && !entry.archived) {
    const input = entry.inputReceipt
    if (isOriginalInputWaitStopped(input, entry.inputStopReceipt)) {
      return { label: '已停止等待', detail: 'Core 已确认停止这一代等待，原消息保留。刷新观察失败不会撤销这条停止回执；再次发送会重新确认原消息。', busy: false }
    }
    if (input.status === 'waiting') {
      const wait = input.control.waiting
      if (input.observation === 'owned' && (!wait || wait.phase === 'service' && wait.wake === 'session-restored')) {
        const { title, state } = presentMessageDeliveryFailure({ inputReceipt: input, error: null })
        return { label: title, detail: state, busy: Boolean(entry.preparing || entry.sending) }
      }
      return { label: wait?.phase === 'runtime' ? '已保存 · 等待连接' : '已保存 · 等待确认',
        detail: wait?.wake === 'runtime-restored' ? '原消息已由 Core 保存；原 Runtime 连接恢复后继续确认这条消息。可停止等待。'
          : wait?.phase === 'authorization' ? '原消息已保存；需要原作者的当前授权才能继续确认。不会自动派发，可停止等待。'
          : wait?.phase === 'observer' ? '本次观察已结束，原消息保留。可重新确认原环境，或停止这一代等待；这不是撤回输入的回执。'
          : wait?.phase === 'service' ? '原消息已保存；输入观察服务未完成，原原因保留在详情中。不会自动重试，可继续确认或停止等待。'
          : wait?.phase === 'native-environment' && wait.mechanism === 'unavailable' ? '原消息已保存；当前 Provider 未提供本次输入的机器接口。等待不会新建通道；可继续核实原环境，原终端仍可用。'
          : '原消息已保存；原生输入环境尚未确认。不会自动重试或新建通道；可查看原原因后继续确认，或停止等待。', busy: Boolean(entry.preparing || entry.sending) }
    }
    if (input.status === 'stopped') return { label: '已停止等待', detail: 'Core 已停止这一代等待，原消息保留。点击发送可重新确认这条消息；不会投递到其他 Run。', busy: false }
    if (input.status === 'not-applied') return { label: '原输入未接纳', detail: '这次投递未生效。可重试原消息，之前的回执会保留。', busy: false }
    return { label: '已保存 · 结果待核实', detail: '原消息已保存，派发或回执仍未确认。这条原操作不会自动重放；可检查原终端与回执。', busy: false }
  }
  if (entry.archived) return { label: entry.confirmed ? '已归档 · 输入已确认' : '已归档', detail: entry.confirmed ? '原输入已由 Core 确认；归档不会撤回输入。可读取原记录，不能恢复为待发。' : `这条原消息已退出待发队列，不会自动发送。${entry.unconfirmed ? '\n此前是否已输入仍待核实；归档保留原操作，恢复也不会重建或重发。' : ''}${entry.error ? `\n此前记录：${entry.error}` : ''}`, busy: false }
  if (entry.errorCode === 'AGENT_PROMPT_CONDITION_CHANGED' && !entry.preparing && !entry.sending) return { label: '发送条件已变化', detail: '本次尝试未写入输入；原消息此前的投递结果仍需核对。查看对话后，可移至草稿，作为新消息编辑。', busy: false }
  if (entry.preparationWait) {
    const wait = entry.preparationWait, reason = wait.reason === 'context-compaction' ? '正在整理上下文' : 'Agent 正在准备输入'
    if (wait.state === 'waiting') return { label: `${reason} · 等待重试 ${wait.attempt}/${wait.maxAttempts}`, detail: `${reason}，原消息已保留。${wait.nextAttemptAt ? `${new Date(wait.nextAttemptAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })} 自动重试（${wait.attempt}/${wait.maxAttempts}）；可停止本条等待。` : ''}`, busy: true }
    if (wait.state === 'preparing') return { label: `正在重试 ${wait.attempt}/${wait.maxAttempts}`, detail: `${reason}；正在重新确认原输入位置，只发送这条原消息。`, busy: true }
    if (wait.state === 'stopped') return { label: '自动等待已停止', detail: '这条原消息已保留；不会继续自动重试。可检查原对话后手动发送。', busy: false }
    if (wait.state === 'exhausted') return { label: '等待已结束 · 可稍后重试', detail: `${reason}；已完成 ${wait.maxAttempts} 次退避重试。原消息已保留，可稍后手动发送。`, busy: false }
  }
  if (entry.preparing) return { label: entry.status === 'restoring' ? '恢复中' : '准备发送', detail: '正在准备本次发送；原消息和已有投递记录会保留。', busy: true }
  if (entry.sending) return { label: '发送中', detail: '正在提交原消息，等待投递确认。', busy: true }
  if (entry.storageWait === 'waiting') return { label: '等待保存原消息', detail: 'Core 尚未确认保存。存储恢复并核对原目标后继续，可停止等待。', busy: false }
  if (entry.storageWait === 'stopped') return { label: '已停止等待', detail: '这次等待已停止。原消息仍在待发列表，可明确重新发送。', busy: false }
  if (entry.recoveryNotSent) return { label: '待接续', detail: '消息未送出，原文已保留。请查看主对话的接续选项。', busy: false }
  if (!entry.unconfirmed && entry.errorCode === 'AGENT_PROMPT_PREPARATION_FAILED') return { label: '本次准备未完成', detail: `${entry.error ?? '本次发送的准备步骤未完成。'}${entry.unconfirmed ? '\n这条消息此前是否已提交仍待核实；会保留原操作，不会自动重发。' : ''}${entry.awaitingExplicitSend ? '\n重启后等待你明确发送这条原消息。' : ''}`, busy: false }
  if (entry.unconfirmed) return { label: '发送结果待核实', detail: `${entry.error ?? '可能已经输入，但尚未拿到完整确认；请检查原对话和操作，不会自动重发。'}${entry.awaitingExplicitSend ? '\n重启后等待你明确发送这条原消息。' : ''}`, busy: false }
  if (!entry.deliverable) return { label: '原 Run 不可投递', detail: entry.error ?? '绑定的 Run 不可用或已改变，不会投递到其他 Run。', busy: false }
  if (entry.awaitingExplicitSend) return { label: '待手动发送', detail: `这条原消息已保留，需你明确发送。${entry.error ? `\n此前记录：${entry.error}` : ''}`, busy: false }
  // Only an entry the queue will wake by itself may promise delivery after the request ends. The copy holds
  // whether the request is still unanswered or already answered awaiting native confirmation, so it never
  // asks the user to answer again. An earlier delivery fact (below) keeps its own label instead.
  if (pendingInteraction && entry.wakesItself && !entry.errorCode && !entry.error && entry.status !== 'failed') return { label: '请求结束后发送', detail: 'Agent 当前请求结束后按原意图发送；请求在它自己的卡片或原终端处理。原文保留，可编辑、复制或归档。', busy: false }
  if (entry.errorCode === 'AGENT_TURN_END_UNCONFIRMED') return { label: '等待当轮确认', detail: entry.error ?? '上一轮尚未确认结束；消息已保留，可明确发送这条消息。', busy: false }
  if (entry.errorCode === 'AGENT_PROMPT_SUBMISSION_BUSY') return { label: '等待前条提交', detail: entry.error ?? '原 Run 的前条提交尚未完成，消息已保留。', busy: false }
  if (entry.error || entry.status === 'failed') return { label: '待处理', detail: entry.error ?? '投递失败，原文已保留。', busy: false }
  return { label: '排队中', detail: '尚未发送。点击发送只提交这条消息；其他消息继续保留。', busy: false }
}

export type MoveQueuedMessageToDraft = (id: string, expectedText: string, imageWait?: AgentInputSubmissionReceipt['ref']) => Promise<void>

export type ArchiveQueuedMessage = (id: string, expectedText: string, archive: boolean | 'cancel') => Promise<void>

export function canCancelQueuedSend(entry: ComposerQueuedMessage): boolean {
  return !entry.archived && entry.cancellable === true && !entry.confirmed && !entry.unconfirmed && !queuedInputAccepted(entry)
}

export function queuedInputFailure(entry: ComposerQueuedMessage) {
  const waiting = entry.inputReceipt?.control.waiting
  return (waiting?.phase === 'native-environment' ? waiting.observation?.failure : waiting?.failure) ?? entry.inputReceipt?.admissionFailure
}

export function queuedMessageDiagnostic(entry: ComposerQueuedMessage): MessageDeliveryDiagnostic | undefined {
  if (!entry.inputReceipt && entry.resumeInputReceipt?.state !== 'not-applied' && !entry.nativeAdmitted && !entry.error && !entry.errorCode && !entry.logId && !entry.unconfirmed) return undefined
  const original = queuedInputFailure(entry)
  const recovery = entry.resumeInputReceipt
  return { ...(recovery?.state === 'not-applied' && recovery.input.submissionId === entry.id && !entry.archived
      ? { unappliedRecovery: { submissionId: entry.id, lifecycleOperationId: recovery.lifecycleOperationId } } : {}),
    error: original ?? entry.error, errorCode: original?.code ?? entry.errorCode,
    logId: original?.logId ?? entry.logId, inputUnconfirmed: entry.unconfirmed, inputReceipt: entry.inputReceipt,
    nativeAdmitted: entry.nativeAdmitted, originalDeliveryRunChanged: entry.originalDeliveryRunChanged,
    inputStopReceipt: entry.inputStopReceipt, preparationReason: entry.preparationWait?.reason }
}


/** Both the floating card and Mail operate on this same original. Only the
 * queue owner can grant edits. A separate draft never changes its delivery. */
export function queuedMessageActions(entry: ComposerQueuedMessage) {
  const accepted = queuedInputAccepted(entry)
  const changed = entry.errorCode === 'AGENT_PROMPT_CONDITION_CHANGED'
  const move = !entry.archived && !accepted && !entry.confirmed && (changed || Boolean(entry.imageWait))
  const stop = !accepted && !isOriginalInputWaitStopped(entry.inputReceipt, entry.inputStopReceipt) &&
    (entry.storageWait === 'waiting' || entry.preparationWait?.state === 'waiting' || entry.inputReceipt?.status === 'waiting')
  const send = !entry.archived && !accepted && !changed && !entry.confirmed &&
    !(entry.inputReceipt?.persistence === 'confirmed' && entry.inputReceipt.status === 'launch-carried')
  return { accepted, move, stop, send, cancel: canCancelQueuedSend(entry), edit: !!entry.editable && !entry.archived }
}

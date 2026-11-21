import type { NativeHistoryItem } from '../jsonl-history-services.js'

type RecordValue = Readonly<Record<string, unknown>>
type ClaudeBackgroundTaskOutcome = NonNullable<NativeHistoryItem<never>['backgroundTask']>

function claudeBackgroundTaskSettlement(record: RecordValue): ClaudeBackgroundTaskOutcome | undefined {
  const origin = object(record.origin), message = object(record.message)
  if (record.type !== 'user' || record.promptSource !== 'system' || record.turnOrigin !== 'task_notification' ||
    record.isCompactSummary === true || record.isSynthetic === true || record.promptRewritten === true ||
    origin?.kind !== 'task-notification' || origin.producer !== 'session-task' || origin.subkind !== undefined ||
    typeof origin.runId !== 'string' || !/^[a-z0-9]{9}-[a-f0-9]{8}$/u.test(origin.runId) ||
    message?.role !== 'user' || typeof message.content !== 'string') return

  // Claude Code serializes an engine-owned envelope for its model input and transcript. Read only
  // the fixed fields before the summary. Shell output, human prompts and display text never qualify.
  const fields = /^<task-notification>\n<task-id>(b[a-z0-9]+)<\/task-id>\n<tool-use-id>([a-zA-Z0-9_-]+)<\/tool-use-id>\n<output-file>[^\r\n<>]+<\/output-file>\n<status>(completed|failed)<\/status>\n<summary>/u.exec(message.content)
  if (!fields || !message.content.endsWith('</task-notification>')) return
  const [, taskId, nativeToolCallId, status] = fields
  return { taskId: taskId!, nativeTaskRunId: origin.runId, nativeToolCallId: nativeToolCallId!, status: status === 'completed' ? status : 'failed' }
}

function claudeBackgroundTaskStop(record: RecordValue) {
  const receipt = toolResult(record), taskId = receipt?.result.task_id
  if (receipt?.result.task_type !== 'local_bash' || typeof taskId !== 'string' || !/^b[a-z0-9]+$/u.test(taskId)) return
  return { taskId, stopToolCallId: receipt.toolCallId, assistantId: receipt.assistantId }
}

function claudeBackgroundTaskLaunch(record: RecordValue, taskId: string) {
  const receipt = toolResult(record)
  if (receipt?.result.backgroundTaskId !== taskId || receipt.result.interrupted !== false) return
  return receipt
}

function claudeBackgroundTaskTool(record: RecordValue, assistantId: string, toolCallId: string,
  tool: 'Bash' | 'TaskStop', taskId?: string): boolean {
  const message = object(record.message)
  return record.type === 'assistant' && record.uuid === assistantId && message?.role === 'assistant' &&
    Array.isArray(message.content) && message.content.some(value => {
      const block = object(value)
      return block?.type === 'tool_use' && block.id === toolCallId && block.name === tool &&
        (tool === 'Bash' || object(block.input)?.task_id === taskId)
    })
}

function toolResult(record: RecordValue) {
  const message = object(record.message), result = object(record.toolUseResult)
  if (record.type !== 'user' || record.isCompactSummary === true || record.isSynthetic === true ||
    message?.role !== 'user' || !Array.isArray(message.content) || !result ||
    typeof record.sourceToolAssistantUUID !== 'string' || record.parentUuid !== record.sourceToolAssistantUUID) return
  const [only] = message.content
  const block = object(only)
  if (message.content.length !== 1 || block?.type !== 'tool_result' || block.is_error !== undefined && block.is_error !== false ||
    typeof block.tool_use_id !== 'string' || !block.tool_use_id) return
  return { assistantId: record.sourceToolAssistantUUID, toolCallId: block.tool_use_id, result }
}

function object(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined
}

/** Only qualified terminal rows need a lookup in their original transcript. The original tool
 * result and assistant call are distinct from the background result and can predate this page. */
export async function readClaudeBackgroundTaskOutcome(record: RecordValue, start: number, nativeSessionId: string,
  readBefore: (position: number) => Promise<{ value: RecordValue; start: number } | null>): Promise<ClaudeBackgroundTaskOutcome | undefined> {
  const notification = claudeBackgroundTaskSettlement(record), stop = claudeBackgroundTaskStop(record)
  const taskId = notification?.taskId ?? stop?.taskId
  if (!taskId) return

  let launch: ReturnType<typeof claudeBackgroundTaskLaunch>
  let stopConfirmed = !stop, earlierStopConfirmed = false
  const earlierStopCalls = new Map<string, string>(), earlierNoticeCalls = new Set<string>()
  for (let entry = await readBefore(start); entry; entry = await readBefore(entry.start)) {
    const original = entry.value
    if (original.sessionId !== nativeSessionId || original.isSidechain === true) continue
    if (launch && claudeBackgroundTaskTool(original, launch.assistantId, launch.toolCallId, 'Bash')) {
      if (!stopConfirmed || earlierStopConfirmed || earlierNoticeCalls.has(launch.toolCallId) ||
        notification && notification.nativeToolCallId !== launch.toolCallId) return
      return notification ?? { taskId, nativeToolCallId: launch.toolCallId, status: 'stopped' }
    }
    if (stop && claudeBackgroundTaskTool(original, stop.assistantId, stop.stopToolCallId, 'TaskStop', taskId)) stopConfirmed = true
    if (typeof original.uuid === 'string') {
      const earlierStopId = earlierStopCalls.get(original.uuid)
      if (earlierStopId && claudeBackgroundTaskTool(original, original.uuid, earlierStopId, 'TaskStop', taskId)) earlierStopConfirmed = true
    }
    const earlierStop = claudeBackgroundTaskStop(original), earlierNotice = claudeBackgroundTaskSettlement(original)
    if (earlierStop?.taskId === taskId) earlierStopCalls.set(earlierStop.assistantId, earlierStop.stopToolCallId)
    if (earlierNotice?.taskId === taskId) earlierNoticeCalls.add(earlierNotice.nativeToolCallId)
    launch ??= claudeBackgroundTaskLaunch(original, taskId)
  }
}

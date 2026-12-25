import type { SurveyDeriveRecord } from '../../../shared/survey-derive-history'
import { useAppStore } from '../store'
import { readQueryReply, type QueryReplyWindows } from './focus-replies'
import { originalDelivery, originalSurveyAgent, projectSurveyDelivery, surveyQueuedInput } from './survey-derive-delivery'
import { restoreSurveyInput } from './survey-derive-record'
import type { SurveyDeriveReceiptInput } from './survey-derive'
import { findRequest, hit, type TaskHit } from './survey-task-text'

// The task index never contains material or replies. Keep only a short excerpt
// for the current search, not the verified input or a second conversation.
export type SearchTask = { id: string; record: SurveyDeriveRecord | undefined; submission: SurveyDeriveReceiptInput | undefined }
export type TaskResults = { checked: number; hits: Map<string, TaskHit>; missingInputs: number; missingReplies: number }

export function taskQueueRow({ record, submission }: SearchTask, state = useAppStore.getState()) {
  const item = record ?? submission
  return item && surveyQueuedInput(state, item.target, record?.operationId ?? submission?.delivery?.operationId)
}

type Outcome = TaskHit | 'missingInputs' | 'missingReplies' | undefined

async function searchOne(task: SearchTask, phrase: string, signal: AbortSignal, windows: QueryReplyWindows): Promise<Outcome> {
  const row = taskQueueRow(task)
  const input = task.submission ?? (task.record && await restoreSurveyInput(task.record, row, signal))
  signal.throwIfAborted()
  if (!input) return 'missingInputs'
  const request = findRequest(input, phrase)
  if (request) return request

  const delivery = originalDelivery(input)
  if (!delivery) return
  if (row === null || !originalSurveyAgent(useAppStore.getState(), input.target)) return 'missingReplies'
  try {
    // A live task may have had its original queue row archived since submission.
    const original = !input.restored && !row && task.record ? await restoreSurveyInput(task.record, row, signal) : input
    signal.throwIfAborted()
    const saved = original?.restored
    const status = projectSurveyDelivery(input, row ?? saved?.entry, saved?.receipt)
    if (!status || status.state === 'unconfirmed') return 'missingReplies'
    if (!status.recipient) return
    const answer = await readQueryReply(status.recipient, [], signal, windows)
    if (!originalSurveyAgent(useAppStore.getState(), input.target)) return 'missingReplies'
    if (answer.state === 'reply') return hit('Reply', answer.text, phrase)
    if (['unknown', 'ambiguous', 'unavailable', 'edited'].includes(answer.state)) return 'missingReplies'
  } catch {
    signal.throwIfAborted()
    return 'missingReplies'
  }
}

// Each candidate is visited at most once per query. A slow or missing original
// cannot block other matches. New queries stop the old workers at the next await.
export async function searchTaskText(tasks: readonly SearchTask[], phrase: string, signal: AbortSignal,
  progress?: (results: TaskResults) => void) {
  const windows: QueryReplyWindows = new Map()
  const result: TaskResults = { checked: 0, hits: new Map(), missingInputs: 0, missingReplies: 0 }
  const items = tasks.values()
  async function worker() {
    for (const task of items) {
      signal.throwIfAborted()
      const found = await searchOne(task, phrase, signal, windows).catch(() => 'missingInputs' as const)
      signal.throwIfAborted()
      if (typeof found === 'string') result[found]++
      else if (found) result.hits.set(task.id, found)
      result.checked++
      progress?.(result)
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, tasks.length) }, worker))
  return result
}

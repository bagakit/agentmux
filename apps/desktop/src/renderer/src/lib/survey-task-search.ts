import type { SurveyDeriveRecord } from '../../../shared/survey-derive-history'
import { useAppStore } from '../store'
import { readQueryReply } from './focus-replies'
import { originalDelivery, projectSurveyDelivery, surveyQueuedInput } from './survey-derive-delivery'
import { restoreSurveyInput } from './survey-derive-record'
import type { SurveyDeriveReceiptInput } from './survey-derive'
import { displayText } from './survey-task-text'

// The task index never contains material or replies. Keep only a short excerpt
// for the current search, not the verified input or a second conversation.
export type TaskHit = { field: string; before: string; match: string; after: string }
export type SearchTask = { id: string; record: SurveyDeriveRecord | undefined; submission: SurveyDeriveReceiptInput | undefined }
export type TaskResults = { hits: Map<string, TaskHit>; missingInputs: number; missingReplies: number }

function hit(field: string, value: string | undefined, phrase: string): TaskHit | undefined {
  if (!value) return
  const text = displayText(value)
  const lower = text.toLowerCase()
  const start = lower.indexOf(phrase)
  if (start < 0) return
  // Some case mappings expand a code point. Slice in the matched coordinate system.
  const line = lower.length === text.length ? text : lower
  const end = start + phrase.length
  const before = Array.from(line.slice(Math.max(0, start - 42), start)).slice(-20).join('')
  const after = Array.from(line.slice(end, end + 90)).slice(0, 44).join('')
  const found = line.slice(start, end)
  return { field, before: (start > before.length ? '…' : '') + before,
    match: found.length > 80 ? Array.from(found.slice(0, 80)).slice(0, 40).join('') + '…' : found,
    after: after + (end + after.length < line.length ? '…' : '') }
}

function findRequest(input: SurveyDeriveReceiptInput, phrase: string) {
  const question = hit('Request', input.question, phrase)
  if (question) return question
  for (const { material } of input.sources) {
    const name = 'Page ' + material.index
    const result = hit(name, material.title, phrase) ?? hit(name, material.url, phrase) ?? hit(name, material.excerpt, phrase)
    if (result) return result
  }
}

export function taskQueueRow({ record, submission }: SearchTask, state = useAppStore.getState()) {
  const item = record ?? submission
  return item && surveyQueuedInput(state, item.target, record?.operationId ?? submission?.delivery?.operationId)
}

type Outcome = TaskHit | 'missingInputs' | 'missingReplies' | undefined

async function searchOne(task: SearchTask, phrase: string, signal: AbortSignal): Promise<Outcome> {
  const row = taskQueueRow(task)
  const input = task.submission ?? (task.record && await restoreSurveyInput(task.record, row))
  signal.throwIfAborted()
  if (!input) return 'missingInputs'
  const request = findRequest(input, phrase)
  if (request) return request

  const delivery = originalDelivery(input)
  if (!delivery) return
  if (row === null) return 'missingReplies'
  try {
    // A live task may have had its original queue row archived since submission.
    const original = !input.restored && !row && task.record ? await restoreSurveyInput(task.record, row) : input
    signal.throwIfAborted()
    const saved = original?.restored
    const status = projectSurveyDelivery(input, row ?? saved?.entry, saved?.receipt)
    if (!status || status.state === 'unconfirmed') return 'missingReplies'
    if (!status.recipient) return
    const answer = await readQueryReply(status.recipient, [], signal)
    if (answer.state === 'reply') return hit('Reply', answer.text, phrase)
    if (['unknown', 'ambiguous', 'unavailable', 'edited'].includes(answer.state)) return 'missingReplies'
  } catch {
    signal.throwIfAborted()
    return 'missingReplies'
  }
}

// Each candidate is visited at most once per query. A slow or missing original
// cannot block other matches. New queries stop the old workers at the next await.
export async function searchTaskText(tasks: readonly SearchTask[], phrase: string, signal: AbortSignal) {
  const result: TaskResults = { hits: new Map(), missingInputs: 0, missingReplies: 0 }
  const items = tasks.values()
  async function worker() {
    for (const task of items) {
      signal.throwIfAborted()
      const found = await searchOne(task, phrase, signal).catch(() => 'missingInputs' as const)
      signal.throwIfAborted()
      if (typeof found === 'string') result[found]++
      else if (found) result.hits.set(task.id, found)
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, tasks.length) }, worker))
  return result
}

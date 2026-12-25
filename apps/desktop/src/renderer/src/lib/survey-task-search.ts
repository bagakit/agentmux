import { conversationRecordId } from '@agentmux/core/conversation'
import type { SurveyDeriveRecord } from '../../../shared/survey-derive-history'
import { useAppStore } from '../store'
import { readEarlierReplies, readQueryReply, type EarlierQuery, type QueryReplyWindows, type Reading } from './focus-replies'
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

function answerHit(answer: Reading, phrase: string, runId?: string): Outcome {
  if (answer.state === 'reply') {
    const excerpt = hit('Reply', answer.text, phrase)
    if (!excerpt || !runId) return excerpt
    // Normalization may have changed the length. Only mark a literal occurrence in the original.
    const start = answer.text.indexOf(excerpt.match)
    return { ...excerpt, location: { ...answer.location, runId, start, end: start + excerpt.match.length } }
  }
  if (['unknown', 'ambiguous', 'unavailable', 'edited'].includes(answer.state)) return 'missingReplies'
}

async function searchOne(task: SearchTask, phrase: string, signal: AbortSignal, windows: QueryReplyWindows): Promise<Outcome | EarlierQuery> {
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
    if (answer.state !== 'reply' && answer.earlier) return answer.earlier
    return answerHit(answer, phrase, status.recipient.input?.runId)
  } catch {
    signal.throwIfAborted()
    return 'missingReplies'
  }
}

async function each<T>(items: readonly T[], signal: AbortSignal, visit: (item: T) => Promise<void>) {
  const queue = items.values()
  async function worker() {
    for (const item of queue) {
      signal.throwIfAborted()
      await visit(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker))
}

// Publish request and recent matches first. Keep only original prompt keys for
// the second pass, sharing one older traversal per Agent and native thread.
export async function searchTaskText(tasks: readonly SearchTask[], phrase: string, signal: AbortSignal,
  progress?: (results: TaskResults) => void) {
  const windows: QueryReplyWindows = new Map()
  const result: TaskResults = { checked: 0, hits: new Map(), missingInputs: 0, missingReplies: 0 }
  const groups = new Map<string, Map<EarlierQuery, SearchTask>>()
  const owners = new Map<string, string>()
  function finish(task: SearchTask, found: Outcome) {
    signal.throwIfAborted()
    if (typeof found === 'object' && found.location) {
      // A page with no retained input can match two separate terminal receipts.
      // Withdraw both claims if they identify the same original reply.
      const { record } = found.location
      const target = (task.record ?? task.submission)!.target
      const id = JSON.stringify([target.runtimeId ?? target.hostId, conversationRecordId(record)])
      const owner = owners.get(id)
      if (owner === undefined) owners.set(id, task.id)
      else if (owner !== task.id) {
        if (result.hits.delete(owner)) result.missingReplies++
        found = 'missingReplies'
      }
    }
    if (typeof found === 'string') result[found]++
    else if (found) result.hits.set(task.id, found)
    result.checked++
    progress?.(result)
  }
  await each(tasks, signal, async task => {
    const found = await searchOne(task, phrase, signal, windows).catch(() => 'missingInputs' as const)
    signal.throwIfAborted()
    if (!found || typeof found === 'string' || !('key' in found)) return finish(task, found)
    const id = found.group
    let group = groups.get(id)
    if (!group) groups.set(id, group = new Map())
    group.set(found, task)
  })
  windows.clear()
  await each([...groups.values()], signal, group => readEarlierReplies([...group.keys()], signal, (query, answer) => {
    const task = group.get(query)!
    const target = (task.record ?? task.submission)!.target
    finish(task, originalSurveyAgent(useAppStore.getState(), target) ? answerHit(answer, phrase, query.key.expectedRun.runId) : 'missingReplies')
  }))
  return result
}

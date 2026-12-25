import { useEffect, useState } from 'react'
import { sameSurveyDeriveInput, type SurveyDeriveRecord } from '../../../shared/survey-derive-history'
import { useAppStore, type AgentSteerQueueEntry } from '../store'
import { browserMaterialJSON, type BrowserMaterial } from './survey-batch'
import type { SurveyDeriveReceiptInput, SurveyDeriveSubmission } from './survey-derive'
import { inspectSurveyInput, originalDelivery, originalSurveyRow, projectSurveyDelivery, surveyQueuedInput } from './survey-derive-delivery'
import { readWorkbenchInputArchive } from './workbench-input-archive'

async function promptHash(prompt: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(prompt))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Only the original reviewed Profile may retain this pointer. Never serialize a Browser or a task body. */
export async function surveyDeriveRecord(profileId: string, submission: SurveyDeriveSubmission,
  createdAt: number): Promise<SurveyDeriveRecord | undefined> {
  const { target, agentName, label, citations, question, prompt, sources } = submission
  const delivery = originalDelivery(submission)
  if (!delivery || !profileId || !sources.length || sources.some(({ page: { page } }) =>
    page.mode !== 'normal' || page.profileId !== profileId || page.capsuleId !== undefined ||
    page.capsuleOrigin !== undefined || page.capsuleRemote !== undefined || page.capsuleObjectLink !== undefined)) return
  // Both AMUX Browser templates end with the exact serialized review. Do not search inside instructions.
  const material = browserMaterialJSON(sources.map(item => item.material), question)
  if (!prompt.endsWith(material)) return
  const { hostId, sessionId, presentationSessionId, runtimeId } = target
  return { target: { hostId, sessionId, presentationSessionId, runtimeId }, operationId: delivery.operationId, runId: delivery.runId,
    createdAt, agentName, label, citations, pageCount: sources.length, promptHash: await promptHash(prompt),
    materialStart: prompt.length - material.length, materialLength: material.length }
}

function isPage(value: unknown, offset: number): value is BrowserMaterial {
  if (!value || typeof value !== 'object') return false
  const page = value as Partial<BrowserMaterial>
  return page.index === offset + 1 && typeof page.title === 'string' && typeof page.url === 'string' && !!page.url &&
    (page.excerpt === undefined || typeof page.excerpt === 'string')
}

function materials(prompt: string, { materialStart, materialLength, pageCount }: SurveyDeriveRecord) {
  if (materialStart < 1 || materialLength < 1 || materialStart + materialLength !== prompt.length) return
  const text = prompt.slice(materialStart)
  const value: unknown = JSON.parse(text)
  const pages: unknown = Array.isArray(value) ? value : value && typeof value === 'object' && 'pages' in value && value.pages
  const question = Array.isArray(value) ? '' : value && typeof value === 'object' && 'question' in value && value.question
  if (typeof question !== 'string' || !Array.isArray(pages) || !pages.length || pages.length !== pageCount ||
      !pages.every(isPage) || browserMaterialJSON(pages, question) !== text) return
  return { question, sources: pages.map(material => ({ material })) }
}

export async function restoreSurveyInput(record: SurveyDeriveRecord, hot: AgentSteerQueueEntry | null | undefined, signal?: AbortSignal) {
  if (hot === null) return // Ambiguous original operation.
  const { target, operationId, runId, agentName, label, citations } = record
  let entry = hot
  if (!entry) {
    const page = await readWorkbenchInputArchive({ ownerKey: target.presentationSessionId, operationId, limit: 2 })
    signal?.throwIfAborted()
    if (page.entries.length > 1 || page.nextCursor !== null) return
    entry = page.entries[0]?.entry
  }
  if (entry && (!originalSurveyRow(record, entry) || entry.inputImages?.length)) return
  // A missing row can be recovered only from the original Core admission, never a later conversation message.
  const receipt = !entry && runId ? await inspectSurveyInput(target, operationId, runId) : undefined
  signal?.throwIfAborted()
  const prompt = entry?.text ?? receipt?.admission?.admission?.intent?.message?.userContent
  if (!prompt || await promptHash(prompt) !== record.promptHash) return
  signal?.throwIfAborted()
  const review = materials(prompt, record)
  if (!review) return
  const submission: SurveyDeriveReceiptInput = { ...review, target, agentName, label, citations, prompt,
    delivery: { reference: target, operationId, ...(runId ? { runId } : {}) },
    restored: entry ? { entry } : receipt ? { receipt } : {} }
  // An unconfirmed delivery cannot revoke a verified original queue body.
  if (entry || receipt && projectSurveyDelivery(submission, undefined, receipt)) return submission
}

type RestoreResult = { state: 'loading' | 'unavailable' | 'ready'; submission?: SurveyDeriveReceiptInput | undefined }

/** The preview and receipt share the same verifier as full-text search. Queue edits invalidate outstanding archive and digest reads. */
export function useSurveyDeriveRestore(item: SurveyDeriveRecord): RestoreResult & { retry(): void } {
  // Renaming the index entry does not invalidate a verified original input.
  const [original, keep] = useState(item)
  const record = sameSurveyDeriveInput(original, item) ? original : item
  if (record !== original) keep(record)
  const hot = useAppStore(state => surveyQueuedInput(state, record.target, record.operationId))
  const [attempt, retry] = useState(0)
  const [checked, setChecked] = useState<{ record: SurveyDeriveRecord; hot: typeof hot; attempt: number; result: RestoreResult }>()
  useEffect(() => {
    const controller = new AbortController()
    void restoreSurveyInput(record, hot, controller.signal).catch(() => undefined).then(submission => {
      if (!controller.signal.aborted) setChecked({ record, hot, attempt, result: submission ? { state: 'ready', submission } : { state: 'unavailable' } })
    })
    return () => controller.abort()
  }, [record, hot, attempt])
  const result = checked?.record === record && checked.hot === hot && checked.attempt === attempt ? checked.result : undefined
  return { state: result?.state ?? 'loading', submission: result?.submission, retry: () => retry(n => n + 1) }
}

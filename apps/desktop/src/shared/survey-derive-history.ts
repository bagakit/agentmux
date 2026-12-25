import { z } from 'zod'

const limit = 50
export const surveyTaskTitleLimit = 100
const title = z.string().regex(/^[^\0\r\n\u2028\u2029]*$/u).trim().max(surveyTaskTitleLimit)

export function surveyTaskTitle(text: string): string | undefined {
  const result = title.safeParse(text)
  return result.success ? result.data : undefined
}

const id = z.string().refine(value => !!value.trim() && !value.includes('\0'))
const record = z.strictObject({
  target: z.strictObject({ hostId: id, sessionId: id, presentationSessionId: id, runtimeId: id.optional() }),
  operationId: id,
  runId: id.optional(),
  createdAt: z.int().nonnegative().refine(at => Number.isFinite(new Date(at).getTime())),
  agentName: id,
  label: id,
  title: z.string().min(1).refine(value => value.trim() === value).pipe(title).optional(),
  citations: z.boolean(),
  pageCount: z.int().positive(),
  promptHash: z.string().regex(/^[a-f0-9]{64}$/),
  // UTF-16 coordinates in the original, hash-verified prompt.
  materialStart: z.int().positive(),
  materialLength: z.int().positive()
}).refine(value => Number.isSafeInteger(value.materialStart + value.materialLength))

/** A pointer to a reviewed input. The original queue and conversation own all text. */
export type SurveyDeriveRecord = z.infer<typeof record>

export function surveyDeriveRecordKey({ target, operationId }: Pick<SurveyDeriveRecord, 'target' | 'operationId'>): string {
  return JSON.stringify([target.hostId, target.runtimeId ?? null, target.sessionId, target.presentationSessionId, operationId])
}

// A user title is presentation only. It cannot authorize rereading a different input.
export function sameSurveyDeriveInput(a: SurveyDeriveRecord, b: SurveyDeriveRecord): boolean {
  return a === b || surveyDeriveRecordKey(a) === surveyDeriveRecordKey(b) && a.runId === b.runId &&
    a.createdAt === b.createdAt && a.agentName === b.agentName && a.label === b.label && a.citations === b.citations &&
    a.pageCount === b.pageCount && a.promptHash === b.promptHash && a.materialStart === b.materialStart && a.materialLength === b.materialLength
}

function titled({ title: _old, ...input }: SurveyDeriveRecord, value: string | undefined) {
  // Match the persisted schema's field order so an idempotent retry also leaves the SQLite bytes intact.
  return value ? record.parse({ ...input, title: value }) : input
}

const address = z.tuple([id, id.nullable(), id, id, id])
const change = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('add'), record: record.safeExtend({ title: title.optional() }) }),
  z.strictObject({ kind: z.literal('rename'), expected: record, title }),
  z.strictObject({ kind: z.literal('remove'), key: id.refine(key => {
    try { return JSON.stringify(address.parse(JSON.parse(key))) === key } catch { return false }
  }) })
])
export type SurveyDeriveHistoryChange = z.infer<typeof change>

export function surveyDeriveChange(value: unknown) {
  const result = change.safeParse(value)
  if (!result.success) throw new Error('Invalid Derive history change. The saved tasks are retained.')
  return result.data
}

const history = z.strictObject({ profileId: id, records: z.array(record).min(1).max(limit) })

export function readSurveyDeriveHistory(profileId: string, value: unknown): SurveyDeriveRecord[] {
  if (value === undefined) return []
  const result = history.safeParse(value)
  if (result.success && result.data.profileId === profileId) {
    const { records } = result.data
    if (new Set(records.map(surveyDeriveRecordKey)).size === records.length &&
        records.every((entry, index) => !index || entry.createdAt <= records[index - 1]!.createdAt)) return records
  }
  throw new Error('The original Derive history could not be verified. Its saved data is retained.')
}

/** Retry a lost receipt without replacing the first review or changing its position. */
export function updateSurveyDeriveHistory(records: SurveyDeriveRecord[], edit: SurveyDeriveHistoryChange) {
  if (edit.kind === 'remove') return records.filter(item => surveyDeriveRecordKey(item) !== edit.key)
  if (edit.kind === 'rename') {
    // Return the current snapshot on conflict. A retry may already have committed this exact name.
    const saved = records.find(item => sameSurveyDeriveInput(item, edit.expected))
    if (!saved || saved.title !== edit.expected.title || saved.title === (edit.title || undefined)) return records
    return records.map(item => item === saved ? titled(saved, edit.title) : item)
  }
  const key = surveyDeriveRecordKey(edit.record)
  const saved = records.find(item => surveyDeriveRecordKey(item) === key)
  if (saved) {
    if (saved.promptHash !== edit.record.promptHash || saved.runId && edit.record.runId && saved.runId !== edit.record.runId)
      throw new Error('This operation refers to a different input. Its original Derive history is retained.')
    return records
  }
  return [titled(edit.record, edit.record.title), ...records].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
}

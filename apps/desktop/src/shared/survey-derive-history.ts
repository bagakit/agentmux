import { z } from 'zod'

const recentLimit = 50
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
  materialLength: z.int().positive(),
  organization: z.enum(['pinned', 'archived']).optional()
}).refine(value => Number.isSafeInteger(value.materialStart + value.materialLength))

/** A pointer to a reviewed input. The original queue and conversation own all text. */
export type SurveyDeriveRecord = z.infer<typeof record>
const action = z.enum(['pin', 'unpin', 'archive', 'restore', 'remove'])
export type SurveyTaskAction = z.infer<typeof action>

export function surveyDeriveRecordKey({ target, operationId }: Pick<SurveyDeriveRecord, 'target' | 'operationId'>): string {
  return JSON.stringify([target.hostId, target.runtimeId ?? null, target.sessionId, target.presentationSessionId, operationId])
}

// User naming and organization cannot authorize rereading a different input.
export function sameSurveyDeriveInput(a: SurveyDeriveRecord, b: SurveyDeriveRecord): boolean {
  return a === b || surveyDeriveRecordKey(a) === surveyDeriveRecordKey(b) && a.runId === b.runId &&
    a.createdAt === b.createdAt && a.agentName === b.agentName && a.label === b.label && a.citations === b.citations &&
    a.pageCount === b.pageCount && a.promptHash === b.promptHash && a.materialStart === b.materialStart && a.materialLength === b.materialLength
}

export function sameSurveyTask(a: SurveyDeriveRecord, b: SurveyDeriveRecord): boolean {
  return a.organization === b.organization && a.title === b.title && sameSurveyDeriveInput(a, b)
}

export function canManageSurveyTasks(expected: readonly SurveyDeriveRecord[], action: SurveyTaskAction): boolean {
  return !!expected.length && new Set(expected.map(surveyDeriveRecordKey)).size === expected.length &&
    (action === 'remove' || expected.every(item => (item.organization === 'archived') === (action === 'restore')))
}

export function surveyTaskOrganization(action: SurveyTaskAction) {
  return action === 'pin' ? 'pinned' : action === 'archive' ? 'archived' : undefined
}

function titled({ title: _old, ...input }: SurveyDeriveRecord, value: string | undefined) {
  // Match the persisted schema's field order so an idempotent retry also leaves the SQLite bytes intact.
  return value ? record.parse({ ...input, title: value }) : input
}

const address = z.tuple([id, id.nullable(), id, id, id])
const change = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('add'), record: record.safeExtend({ title: title.optional() }) })
    .refine(edit => edit.record.organization === undefined),
  z.strictObject({ kind: z.literal('manage'), action, expected: z.array(record) })
    .refine(edit => canManageSurveyTasks(edit.expected, edit.action)),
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

const history = z.strictObject({ profileId: id, records: z.array(record).min(1) })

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
  if (edit.kind === 'manage') {
    // Compare the entire selection inside the Profile transaction before committing any change.
    const wanted = new Map(edit.expected.map(item => [surveyDeriveRecordKey(item), item]))
    const organization = surveyTaskOrganization(edit.action)
    const next: SurveyDeriveRecord[] = []
    for (const item of records) {
      const key = surveyDeriveRecordKey(item)
      const prior = wanted.get(key)
      if (!prior) { next.push(item); continue }
      if (!sameSurveyTask(item, prior)) return records
      wanted.delete(key)
      if (edit.action === 'remove') continue
      if (item.organization === organization) { next.push(item); continue }
      const { organization: _old, ...plain } = item
      next.push(organization ? { ...plain, organization } : plain)
    }
    return wanted.size ? records : next
  }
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
  // Only new entries rotate recent history. Restoring even a large selection keeps it intact.
  const added = titled(edit.record, edit.record.title)
  let recent = 0
  const next = [added, ...records].sort((a, b) => b.createdAt - a.createdAt)
    .filter(item => item.organization || ++recent <= recentLimit)
  return next.includes(added) ? next : records
}

import { z } from 'zod'

/** One preview can cover at most one inventory page. Further pages require explicit selections. */
export const AUTOMATION_PAGE_LIMIT = 100

const key = z.string().min(1).max(4096).regex(/^[^\0\r\n]+$/u).refine(value => value.trim() !== '')
const text = z.string().max(4096)
// Restrict wire times to instants that Date and Intl can actually format.
const maxTime = 8_640_000_000_000_000
const timestamp = z.int().nonnegative().max(maxTime)
export function isAutomationTime(at: number): boolean {
  return Number.isSafeInteger(at) && at >= 0 && at <= maxTime
}
/** Public label, deliberately independent of the private scheduled instruction. */
export function normalizeAutomationTitle(value: unknown): string | undefined {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value)) return undefined
  const title = value.trim()
  return /^.{1,80}$/u.test(title) ? title : undefined
}

const hostId = key
const ref = z.discriminatedUnion('kind', [
  z.strictObject({ hostId, kind: z.literal('schedule'), scheduleId: key }),
  z.strictObject({ hostId, kind: z.literal('progress'), agentId: key, loopId: key }),
  z.strictObject({ hostId, kind: z.literal('recording'), homeRef: key, subscriptionId: key }),
  z.strictObject({ hostId, kind: z.literal('event'), homeRef: key, subscriptionId: key, event: key }),
  z.strictObject({ hostId, kind: z.literal('legacy'), scopeRef: key, sourceRef: key }),
])
export type RuleRef = z.infer<typeof ref>

/** Comparison only. The original typed reference is required for an operation. */
export function automationRuleKey(value: RuleRef): string {
  const identity = [value.hostId, value.kind]
  switch (value.kind) {
    case 'schedule': return JSON.stringify([...identity, value.scheduleId])
    case 'progress': return JSON.stringify([...identity, value.agentId, value.loopId])
    case 'recording': return JSON.stringify([...identity, value.homeRef, value.subscriptionId])
    case 'event': return JSON.stringify([...identity, value.homeRef, value.subscriptionId, value.event])
    case 'legacy': return JSON.stringify([...identity, value.scopeRef, value.sourceRef])
  }
}

// Accommodate a six-week month grid across UTC offset changes.
const occurrenceWindow = z.strictObject({ from: timestamp, to: timestamp })
  .refine(({ from, to }) => from < to && to - from <= 50 * 86_400_000)
const occurrence = z.strictObject({
  scheduleId: key, revision: z.int().nonnegative().exactOptional(),
  at: timestamp, kind: z.enum(['next-due', 'projected', 'last-accepted', 'skipped']),
  originalAt: timestamp.exactOptional(),
  repeat: z.strictObject({ everyMs: z.int().positive(), count: z.int().positive() }).exactOptional(),
})

const query = z.strictObject({
  scope: z.union([
    z.strictObject({ kind: z.literal('authorized') }),
    z.strictObject({ kind: z.enum(['agent', 'mote', 'thread']), id: key }),
  ]),
  view: z.enum(['all', 'attention', 'upcoming', 'latest']),
  kind: z.enum(['schedule', 'progress', 'recording', 'event', 'legacy']).optional(),
  query: text.optional(),
  window: occurrenceWindow.optional(),
  includeCheckPause: z.literal(true).exactOptional(),
  limit: z.int().min(1).max(AUTOMATION_PAGE_LIMIT).optional(),
  cursor: key.optional(),
})
const row = z.strictObject({
  ref,
  target: z.strictObject({ kind: z.enum(['agent', 'mote', 'thread', 'legacy']), id: key, label: text }),
  title: text, ruleLabel: text,
  origin: z.enum(['manual', 'goal', 'heartbeat', 'subscription', 'other']),
  agentSessionId: key.optional(), currentAgentSessionId: key.optional(),
  targetHostId: key.optional(), goalId: key.optional(), homeRef: key.optional(),
  basis: key,
  state: z.enum(['active', 'paused', 'stopped', 'unknown']),
  issue: z.enum(['preparation-unconfirmed', 'invalid-time']).optional(),
  nextEligibleAt: timestamp.optional(),
  occurrences: z.array(occurrence).optional(),
  forecastBlocked: z.boolean().optional(),
  inputUnconfirmed: z.literal(true).optional(),
  checkPause: z.enum(['manual', 'source-disabled', 'source-changed', 'goal-wait', 'execution-ended',
    'preparation', 'input-unconfirmed', 'persistence-unconfirmed', 'timing-unrepresentable']).exactOptional(),
  assignment: z.strictObject({ kind: z.enum(['direct', 'group']), publishedAt: timestamp.optional() }).optional(),
  last: z.strictObject({ at: timestamp, kind: key, reasonCode: key.optional(), occurrenceRef: key.optional() }).optional(),
  actions: z.array(key),
}).refine(({ ref, target, homeRef, currentAgentSessionId, targetHostId }) => {
  if (currentAgentSessionId && (target.kind !== 'agent' || targetHostId !== ref.hostId ||
      ref.kind !== 'schedule' && ref.kind !== 'progress')) return false
  if (target.kind === 'mote' && target.id !== homeRef) return false
  if (ref.kind === 'event' || ref.kind === 'recording') return ref.homeRef === homeRef
  if (ref.kind === 'progress') return target.kind === 'agent' && ref.agentId === target.id
  return true
}, 'The Automation reference and destination disagree.')
const page = z.strictObject({
  rows: z.array(row).max(AUTOMATION_PAGE_LIMIT),
  asOf: timestamp,
  coverage: z.array(z.strictObject({
    source: key, state: z.enum(['complete', 'partial', 'unavailable']), issue: text.optional(),
  })),
  nextCursor: key.optional(),
})
export type Query = z.infer<typeof query>
export type Row = z.infer<typeof row>
export type Page = z.infer<typeof page>

function matchesWindow({ ref, occurrences, forecastBlocked, inputUnconfirmed, assignment, target, state, nextEligibleAt }: Row, window: Query['window']): boolean {
  if (assignment && (!window || ref.kind !== 'schedule' || target.kind !== 'mote' ||
      assignment.publishedAt !== undefined && !occurrences?.some(item =>
        item.kind === 'last-accepted' && item.at === assignment.publishedAt))) return false
  if (inputUnconfirmed && ref.kind === 'schedule' && (state !== 'paused' || !forecastBlocked)) return false
  if (occurrences === undefined && forecastBlocked === undefined) return true
  if (!window || ref.kind !== 'schedule') return false
  if (!occurrences) return forecastBlocked === true
  if (forecastBlocked === undefined || state !== 'active' && !forecastBlocked) return false
  const instants = new Set<number>()
  let due = false, accepted = false
  for (const { scheduleId, at, kind, repeat } of occurrences) {
    if (scheduleId !== ref.scheduleId || at < window.from || at >= window.to || instants.has(at)) return false
    instants.add(at)
    if (kind === 'projected' && forecastBlocked) return false
    if (repeat && (kind !== 'projected' || (repeat.count - 1) * repeat.everyMs >= window.to - at)) return false
    if (kind === 'next-due') {
      if (due || state === 'active' && at !== nextEligibleAt) return false
      due = true
    }
    if (kind === 'last-accepted') {
      if (accepted) return false
      accepted = true
    }
  }
  return true
}

function matchesCheckPause(row: Row, query: Query): boolean {
  const initial = row.inputUnconfirmed && row.ref.kind !== 'schedule'
  if (!initial && !row.checkPause) return true
  return query.includeCheckPause === true && row.state === 'paused' &&
    (row.ref.kind === 'progress' || row.ref.kind === 'legacy') &&
    (!initial || row.origin === 'goal' && !!row.goalId)
}

export function isAutomationAttention(row: Row): boolean {
  if (row.checkPause && ['input-unconfirmed', 'persistence-unconfirmed', 'source-changed', 'execution-ended'].includes(row.checkPause))
    return true
  return !!row.inputUnconfirmed || row.issue !== undefined || row.state === 'unknown' ||
    !!row.last && ['failed', 'unknown', 'blocked'].includes(row.last.kind)
}

/** The same predicate selects source rows and validates results before rendering. */
export function matchesAutomationQuery(query: Query, row: Row): boolean {
  const { scope, view } = query
  if (scope.kind !== 'authorized' && (scope.kind !== row.target.kind || scope.id !== row.target.id) &&
      !(scope.kind === 'mote' && scope.id === row.homeRef)) return false
  if (query.kind && row.ref.kind !== query.kind) return false
  if (view === 'attention' && !isAutomationAttention(row) ||
      view === 'upcoming' && (row.state !== 'active' || row.nextEligibleAt === undefined) || view === 'latest' && !row.last) return false
  const filter = query.query?.trim().toLowerCase()
  return !filter || [row.title, row.target.label, row.ruleLabel].some(value => value.toLowerCase().includes(filter))
}

const batchId = key, itemId = key, operationId = key, planId = key
const reasonCode = key.optional()
const items = <T extends z.ZodType<{ itemId: string }>>(item: T) =>
  z.array(item).min(1).max(AUTOMATION_PAGE_LIMIT)
    .refine(values => new Set(values.map(value => value.itemId)).size === values.length)
const preview = z.strictObject({
  batchId, action: z.enum(['pause', 'resume-schedule']),
  items: items(z.strictObject({ itemId, ref, basis: key }))
    .refine(values => new Set(values.map(value => automationRuleKey(value.ref))).size === values.length)
    .refine(values => new Set(values.map(value => value.ref.hostId)).size === 1),
})
const plan = z.strictObject({
  hostId, batchId, planId, expiresAt: timestamp,
  items: items(z.strictObject({
    itemId, eligibility: z.enum(['ready', 'unchanged', 'managed', 'denied', 'unknown', 'conflict']),
    effect: z.enum(['pause-future', 'resume-schedule']).optional(), reasonCode,
  })),
})
const operationKeys = items(z.strictObject({ itemId, operationId }))
  .refine(values => new Set(values.map(value => value.operationId)).size === values.length)
export function parseAutomationOperationKeys(value: unknown) {
  return operationKeys.parse(value)
}
const apply = z.strictObject({ batchId, planId, items: operationKeys })
const receipt = z.strictObject({
  hostId, batchId,
  items: items(z.strictObject({
    itemId, operationId, status: z.enum(['pending', 'confirmed', 'unchanged', 'denied', 'conflict', 'failed', 'unknown', 'unsubmitted']),
    reasonCode,
  })).refine(values => new Set(values.map(value => value.operationId)).size === values.length),
})
// An operation confirms the whole rule, never a particular calendar occurrence.
// Normalize only the requested name. A receipt must already match the canonical value.
const publicTitle = text.refine(value => normalizeAutomationTitle(value) === value)
const requestedTitle = text.transform(value => normalizeAutomationTitle(value)).pipe(z.string())
const renameReceipt = z.strictObject({ ref, basis: key, operationId, title: publicTitle })
const nameTarget = z.strictObject({ ref, basis: key, expectedTitle: text })
const rename = nameTarget.extend({ operationId, title: requestedTitle })

// A naming selection follows the original owner, not calendar occurrences.
// Keep results in input order so a partial response cannot shift suggestions.
const naming = <T extends z.ZodType<z.infer<typeof nameTarget>>>(schema: T) => z.strictObject({
  items: z.array(schema).min(1).max(AUTOMATION_PAGE_LIMIT)
    .refine(rows => rows.every(row => row.ref.hostId === rows[0]?.ref.hostId))
    .refine(rows => new Set(rows.map(row => automationRuleKey(row.ref))).size === rows.length)
    .refine(rows => {
      const ids = rows.flatMap(row => 'operationId' in row ? [row.operationId] : [])
      return new Set(ids).size === ids.length
    }),
})
const undoTarget = nameTarget.extend({ appliedOperationId: operationId, defaultTitle: text })
const namePreview = naming(z.discriminatedUnion('status', [
  nameTarget.extend({ status: z.literal('ready'), reason: z.enum(['target-time', 'target-kind', 'needs-purpose']),
    suggestedTitle: publicTitle.exactOptional() }),
  undoTarget.extend({ status: z.literal('undoable') }),
  nameTarget.extend({ status: z.enum(['protected', 'conflict', 'unavailable']) }),
]))
const nameReceipt = naming(nameTarget.extend({
  operationId, status: z.enum(['confirmed', 'unchanged', 'denied', 'conflict', 'unknown']),
}))
const params = {
  'automation.list': query, 'automation.rename': rename, 'automation.batch.preview': preview, 'automation.batch.apply': apply,
  'automation.naming.preview': naming(nameTarget),
  'automation.naming.apply': naming(rename),
  'automation.naming.undo': naming(undoTarget.extend({ operationId })),
  'automation.batch.inspect': z.strictObject({ batchId }),
}
const results = {
  'automation.list': page, 'automation.rename': renameReceipt, 'automation.batch.preview': plan, 'automation.batch.apply': receipt,
  'automation.naming.preview': namePreview,
  'automation.naming.apply': nameReceipt,
  'automation.naming.undo': nameReceipt,
  'automation.batch.inspect': receipt.nullable(),
}
export type BatchPreview = z.infer<typeof preview>
export type BatchPlan = z.infer<typeof plan>
export type BatchApply = z.infer<typeof apply>
export type BatchReceipt = z.infer<typeof receipt>
export type AutomationMethod = keyof typeof params
export type AutomationParamsMap = { [K in AutomationMethod]: z.infer<(typeof params)[K]> }
export type AutomationResultMap = { [K in AutomationMethod]: z.infer<(typeof results)[K]> }

export const isAutomationMethod = (value: unknown): value is AutomationMethod =>
  typeof value === 'string' && Object.hasOwn(params, value)

export function parseAutomationParams<M extends AutomationMethod>(method: M, value: unknown): AutomationParamsMap[M] {
  return params[method].parse(value) as AutomationParamsMap[M]
}

export function parseAutomationResult<M extends AutomationMethod>(method: M, value: unknown, input: AutomationParamsMap[M],
  ownerHostId?: string): AutomationResultMap[M] {
  const result = results[method].parse(value)
  // The owning connection and the execution destination can be different.
  if (result && 'ref' in result) {
    if (!('expectedTitle' in input) || (ownerHostId !== undefined && result.ref.hostId !== ownerHostId) ||
        automationRuleKey(result.ref) !== automationRuleKey(input.ref) || result.basis !== input.basis ||
        result.operationId !== input.operationId || result.title !== input.title) mismatch()
  } else if (result && 'rows' in result) {
    if (!('scope' in input) || (ownerHostId !== undefined && result.rows.some(row => row.ref.hostId !== ownerHostId))) mismatch()
    if (result.rows.length > (input.limit ?? AUTOMATION_PAGE_LIMIT) ||
        new Set(result.rows.map(row => automationRuleKey(row.ref))).size !== result.rows.length ||
        result.rows.some(row => !matchesAutomationQuery(input, row) || !matchesWindow(row, input.window) ||
          !matchesCheckPause(row, input))) mismatch()
  } else if (result && !('batchId' in result)) {
    if (!('items' in input) || 'batchId' in input || input.items.length !== result.items.length) mismatch()
    for (const [index, row] of result.items.entries()) {
      const original = input.items[index]
      if (!original || (ownerHostId !== undefined && row.ref.hostId !== ownerHostId) ||
          automationRuleKey(row.ref) !== automationRuleKey(original.ref) ||
          row.basis !== original.basis || row.expectedTitle !== original.expectedTitle ||
          ('operationId' in original && (!('operationId' in row) || row.operationId !== original.operationId))) mismatch()
    }
  } else if (result && 'batchId' in result) {
    if (!('batchId' in input) || (ownerHostId !== undefined && result.hostId !== ownerHostId) || input.batchId !== result.batchId) mismatch()
    if ('action' in input && 'planId' in result) {
      const ids = new Set(input.items.map(item => item.itemId))
      if (input.items[0]?.ref.hostId !== result.hostId || ids.size !== result.items.length ||
          result.items.some(item => !ids.has(item.itemId) || (item.eligibility === 'ready'
            ? item.effect !== (input.action === 'pause' ? 'pause-future' : 'resume-schedule')
            : item.effect !== undefined))) mismatch()
    } else if ('planId' in input && !('planId' in result)) {
      const ops = new Map(input.items.map(item => [item.itemId, item.operationId]))
      if (ops.size !== result.items.length || result.items.some(item => ops.get(item.itemId) !== item.operationId)) mismatch()
    }
  }
  return result as AutomationResultMap[M]
}

function mismatch(): never {
  throw new TypeError('The Automation result does not match the request.')
}

import { fixtureClock } from '../../../test/fixture-values.mjs'
import { expect, it } from 'vitest'
import {
  automationRuleKey, isAutomationAttention, isAutomationMethod, parseAutomationParams, parseAutomationResult,
  type BatchApply, type BatchPlan, type BatchPreview, type BatchReceipt, type Page, type Query, type Row, type RuleRef,
} from '../src/index.js'

const query: Query = { scope: { kind: 'authorized' }, view: 'all' }
const hostId = 'original'
const event = { kind: 'event', hostId, homeRef: 'home', subscriptionId: 'shared', event: 'mention' } as const
const row: Row = {
  ref: event, target: { kind: 'thread', id: 'thread', label: 'Review' }, homeRef: 'home',
  title: 'Review mentions', ruleLabel: 'Mentions', origin: 'subscription', state: 'active',
  basis: 'r1', actions: ['inspect'], last: { kind: 'submitted', at: 0 },
}
const page: Page = { asOf: 0, rows: [row], coverage: [
  { source: 'timing', state: 'unavailable' }, { source: 'subscriptions', state: 'partial', issue: 'unconfirmed' },
] }
const list = (value: unknown, input: Query = query) => parseAutomationResult('automation.list', value, input)

it('recognizes inventory operations and rejects malformed requests without coercing them', () => {
  for (const method of ['automation.list', 'automation.rename', 'automation.naming.preview', 'automation.naming.apply',
    'automation.naming.undo', 'automation.batch.preview', 'automation.batch.apply', 'automation.batch.inspect'])
    expect(isAutomationMethod(method)).toBe(true)
  for (const other of ['automation.hooks', 'automation.batch', 'constructor', '__proto__', null, ['automation.list']])
    expect(isAutomationMethod(other)).toBe(false)
  const input = { ...query, view: 'latest', cursor: 'next:1', query: '周报', limit: 100 }
  expect(parseAutomationParams('automation.list', input)).toEqual(input)
  for (const patch of [
    { caller: 'local-user' }, { view: 'recent' }, { scope: { kind: 'authorized', id: 'other' } },
    { scope: { kind: 'thread' } }, { scope: { kind: 'agent', id: '  ' } }, { kind: 'thread' },
    { cursor: '' }, { cursor: 'a\nb' }, { query: 'x'.repeat(4097) },
    { limit: false }, { limit: '1' }, { limit: 0 }, { limit: 1.5 }, { limit: 101 },
  ]) expect(() => parseAutomationParams('automation.list', { ...input, ...patch })).toThrow()
  expect(() => parseAutomationParams('automation.batch.inspect', { batchId: 'batch', planId: 'plan' })).toThrow()
})

it('accepts a 50-day calendar window and rejects malformed or larger windows', () => {
  const maximum = 50 * 86_400_000
  const parse = (window: unknown) => parseAutomationParams('automation.list', { ...query, window })
  expect(parse({ from: 0, to: maximum }).window).toEqual({ from: 0, to: maximum })
  for (const window of [
    null, { from: 1 }, { from: -1, to: 1 }, { from: 1, to: 1 }, { from: 2, to: 1 },
    { from: '0', to: 1 }, { from: 0, to: 1.5 }, { from: 0, to: maximum + 1 },
    { from: 0, to: 1, timezone: 'UTC' }, { from: 8_640_000_000_000_000, to: 8_640_000_000_000_001 },
  ]) expect(() => parse(window)).toThrow()
})

it('binds compact occurrence references to the requested schedule and half-open window', () => {
  const input = { ...query, window: { from: 10, to: 130010 } }
  const ref = { hostId, kind: 'schedule', scheduleId: 's' } as const
  const occurrence = { scheduleId: 's', at: 10, revision: 1, kind: 'projected' }
  const repeat = { everyMs: 60_000, count: 3 }
  const read = (value: unknown, request: Query = input) => list({ ...page, rows: [value] }, request)
  const valid = { ...row, ref, forecastBlocked: false, occurrences: [{ ...occurrence, repeat }] }
  expect(read(valid).rows).toEqual([valid])
  expect(read({ ...valid, occurrences: [{ ...occurrence, originalAt: 150000 }] }).rows[0]?.occurrences?.[0]?.originalAt).toBe(150000)
  const due = { ...occurrence, kind: 'next-due' }
  expect(() => read({ ...valid, forecastBlocked: undefined })).toThrow()
  expect(() => read({ ...valid, nextEligibleAt: 10, occurrences: [due, due] })).toThrow()
  expect(() => read({ ...valid, nextEligibleAt: 11, occurrences: [due] })).toThrow()
  expect(() => read({ ...valid, inputUnconfirmed: true })).toThrow()
  expect(() => read({ ...valid, assignment: { kind: 'direct', publishedAt: 10 } })).toThrow()
  expect(() => read(valid, query)).toThrow()
  expect(() => read({ ...valid, ref: event })).toThrow()
  expect(() => read({ ...valid, state: 'paused' })).toThrow()
  expect(() => read({ ...valid, forecastBlocked: true })).toThrow()
  for (const invalid of [
    { scheduleId: 'another' }, { at: 9 }, { at: input.window.to }, { revision: -1 },
    { kind: 'sent' }, { repeat, kind: 'next-due' }, { repeat: { ...repeat, everyMs: 0 } },
    { repeat: { ...repeat, count: 0 } }, { repeat: { ...repeat, everyMs: 65000 } },
    { prompt: 'private' }, { calendar: {} }, { repeat: { ...repeat, instruction: 'private' } },
  ]) expect(() => read({ ...valid, occurrences: [{ ...occurrence, ...invalid }] })).toThrow()
})

it('keeps the original Host and every identity component distinct across all five rule kinds', () => {
  const refs: RuleRef[] = [
    { kind: 'schedule', hostId, scheduleId: 'shared' },
    { kind: 'progress', hostId, agentId: 'a:b', loopId: 'c' },
    { kind: 'progress', hostId, agentId: 'a', loopId: 'b:c' },
    { kind: 'recording', hostId, homeRef: 'home', subscriptionId: 'shared' },
    event, { ...event, event: 'direct' }, { ...event, hostId: 'other' }, { ...event, homeRef: 'another' },
    { kind: 'legacy', hostId, scopeRef: 'scope', sourceRef: 'one' },
    { kind: 'legacy', hostId, scopeRef: 'scope', sourceRef: 'two' },
  ]
  const rows = refs.map((ref): Row => {
    if (ref.kind === 'event') return { ...row, ref, homeRef: ref.homeRef }
    if (ref.kind === 'recording') return { ...row, ref, homeRef: ref.homeRef, target: { kind: 'mote', id: ref.homeRef, label: 'Home' } }
    if (ref.kind === 'legacy') return { ...row, ref, target: { kind: 'legacy', id: ref.scopeRef, label: 'Saved' } }
    return { ...row, ref, target: { kind: 'agent', id: ref.kind === 'progress' ? ref.agentId : 'a', label: 'Agent' } }
  })
  expect(list({ ...page, rows }).rows.map(entry => entry.ref)).toEqual(refs)
  const reordered = { event: 'mention', subscriptionId: 'shared', homeRef: 'home', hostId, kind: 'event' } as const
  expect(automationRuleKey(reordered)).toBe(automationRuleKey(event))
  expect(() => list({ ...page, rows: [row, { ...row, ref: reordered }] })).toThrow()
  expect(() => list({ ...page, rows }, { ...query, limit: 9 })).toThrow()
})

it('distinguishes a subscription Home from its Thread destination and rejects other scopes or filters', () => {
  for (const scope of [{ kind: 'mote', id: 'home' }, { kind: 'thread', id: 'thread' }] as const)
    expect(list(page, { scope, view: 'latest', kind: 'event' })).toEqual(page)
  for (const scope of [
    { kind: 'mote', id: 'thread' }, { kind: 'thread', id: 'home' },
    { kind: 'agent', id: 'thread' }, { kind: 'mote', id: 'another' },
  ] as const) expect(() => list(page, { scope, view: 'all' })).toThrow()
  for (const filter of [{ kind: 'recording' }, { view: 'upcoming' }, { query: 'unrelated' }] as const)
    expect(() => list(page, { ...query, ...filter })).toThrow()
  expect(list({ ...page, rows: [] }).coverage).toEqual(page.coverage)
})

it.each(['event', 'recording'] as const)('rejects %s rules owned by a different subscription Home', kind => {
  const ref: RuleRef = kind === 'event' ? { ...event, homeRef: 'other' }
    : { kind, hostId, homeRef: 'other', subscriptionId: 'shared' }
  const target: Row['target'] = kind === 'event' ? row.target : { kind: 'mote', id: 'home', label: 'Home' }
  const input: Query = { scope: { kind: 'mote', id: 'home' }, view: 'all' }
  expect(() => list({ ...page, rows: [{ ...row, target, ref }] }, input)).toThrow()
})

it('keeps the saved Session separate from the current binding on the original execution Host', () => {
  const progress: Row = { ...row, target: { kind: 'agent', id: 'a', label: 'Agent' },
    ref: { kind: 'progress', hostId, agentId: 'a', loopId: 'loop' }, targetHostId: hostId,
    agentSessionId: 'saved', currentAgentSessionId: 'successor' }
  expect(list({ ...page, rows: [progress] }).rows).toEqual([progress])
  for (const patch of [{ targetHostId: 'other' }, { currentAgentSessionId: '' }, { ref: event }])
    expect(() => list({ ...page, rows: [{ ...progress, ...patch }] })).toThrow()
})

it('rejects an Agent progress reference belonging to another Agent', () => {
  const input: Query = { scope: { kind: 'agent', id: 'a' }, view: 'all' }
  const progress: Row = { ...row, target: { kind: 'agent', id: 'a', label: 'Agent' },
    ref: { kind: 'progress', hostId, agentId: 'b', loopId: 'loop' } }
  expect(() => list({ ...page, rows: [progress] }, input)).toThrow()
})

it('rejects a Mote destination contradicting the original Home even without an event reference', () => {
  const input: Query = { scope: { kind: 'mote', id: 'home' }, view: 'all' }
  const scheduled: Row = { ...row, target: { kind: 'mote', id: 'other', label: 'Mote' },
    ref: { kind: 'schedule', hostId, scheduleId: 'daily' } }
  expect(() => list({ ...page, rows: [scheduled] }, input)).toThrow()
})

it('rejects a paused arrangement in an upcoming response even with a stale timestamp', () => {
  const input: Query = { ...query, view: 'upcoming' }
  const paused: Row = { ...row, ref: { kind: 'schedule', hostId, scheduleId: 'daily' },
    state: 'paused', nextEligibleAt: 100 }
  expect(() => list({ ...page, rows: [paused] }, input)).toThrow()
})

it('keeps attention consistent across rendering and wire validation, independent of submission', () => {
  const input: Query = { ...query, view: 'attention' }
  for (const kind of ['unknown', 'blocked', 'failed']) {
    const candidate = { ...row, last: { kind, at: 1 } }
    expect(isAutomationAttention(candidate)).toBe(true)
    expect(list({ ...page, rows: [candidate] }, input).rows).toEqual([candidate])
  }
  expect(isAutomationAttention({ ...row, state: 'unknown' })).toBe(true)
  expect(isAutomationAttention(row)).toBe(false)
  expect(() => list(page, input)).toThrow()
})

it('validates a held input independently of the last receipt without relaxing the calendar contract', () => {
  const input: Query = { ...query, view: 'attention', window: { from: 10, to: 20 } }
  const pending: Row = { ...row, ref: { kind: 'schedule', hostId, scheduleId: 'held' },
    state: 'paused', forecastBlocked: true, inputUnconfirmed: true }
  const read = (candidate: Row, request = input) => list({ ...page, rows: [candidate] }, request)
  expect(read(pending).rows).toEqual([pending])
  const { inputUnconfirmed, ...pause } = pending
  expect(read(pause, { ...input, view: 'all' }).rows).toEqual([pause])
  expect(() => read(pause)).toThrow()
  expect(() => read(pending, { ...query, view: 'attention' })).toThrow()
  expect(() => read({ ...pending, state: 'active' })).toThrow()
  expect(() => read({ ...pending, forecastBlocked: false })).toThrow()
  expect(() => read({ ...pending, ref: event })).toThrow()
})

it('rejects extra source content, ambiguous identities and unrenderable dates', () => {
  const latest = 8_640_000_000_000_000
  expect(list({ ...page, asOf: latest }).asOf).toBe(latest)
  for (const patch of [
    { prompt: 'private' }, { target: { ...row.target, workspacePath: '/private' } },
    { ref: { ...event, loopId: 'extra' } }, { ref: { ...event, event: '' } },
    { basis: '\0' }, { state: 'done' }, { last: { kind: 'submitted', at: -1 } }, { nextEligibleAt: latest + 1 },
  ]) expect(() => list({ ...page, rows: [{ ...row, ...patch }] })).toThrow()
  expect(() => list({ ...page, coverage: [{ source: 'timing', state: 'ok' }] })).toThrow()
  expect(() => list({ ...page, nextCursor: ' ' })).toThrow()
})

const selection = (i: number) => ({
  itemId: 'item-' + i, basis: 'r1', ref: { kind: 'schedule' as const, hostId, scheduleId: 's-' + i },
})
const batchId = 'batch', planId = 'preview'
const preview: BatchPreview = { batchId, action: 'pause', items: [selection(0), selection(1)] }

it('limits a preview to distinct original items on one Host and an explicit supported effect', () => {
  const items = Array.from({ length: 100 }, (_, i) => selection(i))
  const parse = (patch: unknown) => parseAutomationParams('automation.batch.preview', { ...preview, items: patch })
  expect(parse(items).items).toEqual(items)
  const first = selection(0), second = selection(1)
  for (const invalid of [
    [], [...items, selection(100)], [{ ...first, basis: '' }],
    [first, { ...second, itemId: first.itemId }], [first, { ...second, ref: first.ref }],
    [first, { ...second, ref: { ...second.ref, hostId: 'other' } }],
  ]) expect(() => parse(invalid)).toThrow()
  expect(() => parseAutomationParams('automation.batch.preview', { ...preview, action: 'resume' })).toThrow()
})

it('binds preview results to every item and permits effects only on eligible selections', () => {
  const ready = { itemId: 'item-0', eligibility: 'ready', effect: 'pause-future' } as const
  const denied = { itemId: 'item-1', eligibility: 'denied', reasonCode: 'managed' } as const
  const plan: BatchPlan = { hostId, batchId, planId, expiresAt: 500, items: [denied, ready] }
  const parse = (value: unknown) => parseAutomationResult('automation.batch.preview', value, preview)
  expect(parse(plan)).toEqual(plan)
  for (const change of [
    { hostId: 'other' }, { batchId: 'other' }, { items: [ready] }, { items: [ready, ready] },
    { items: [denied, { ...ready, itemId: 'other' }] }, { items: [denied, { ...ready, effect: 'resume-schedule' }] },
    { items: [ready, { ...denied, effect: 'pause-future' }] }, { items: [denied, { itemId: ready.itemId, eligibility: 'ready' }] },
  ]) expect(() => parse({ ...plan, ...change })).toThrow()
  const resume = { ...plan, items: [denied, { ...ready, effect: 'resume-schedule' }] }
  expect(parseAutomationResult('automation.batch.preview', resume, { ...preview, action: 'resume-schedule' })).toEqual(resume)
})

it('pairs each item with exactly its original operation and preserves unconfirmed outcomes on inspection', () => {
  const a = { itemId: 'item-0', operationId: 'op-0' }, b = { itemId: 'item-1', operationId: 'op-1' }
  const apply: BatchApply = { batchId, planId, items: [a, b] }
  expect(parseAutomationParams('automation.batch.apply', apply)).toEqual(apply)
  for (const items of [[a, a], [a, { ...b, operationId: a.operationId }], [{ ...a, ref: event }]])
    expect(() => parseAutomationParams('automation.batch.apply', { ...apply, items })).toThrow()
  const confirmed = { ...a, status: 'confirmed' } as const
  const unknown = { ...b, status: 'unknown', reasonCode: 'interrupted' } as const
  const receipt: BatchReceipt = { hostId, batchId, items: [unknown, confirmed] }
  const parse = (value: unknown) => parseAutomationResult('automation.batch.apply', value, apply)
  expect(parse(receipt)).toEqual(receipt)
  for (const items of [
    [confirmed], [confirmed, { ...unknown, status: 'sent' }], [confirmed, { ...unknown, itemId: 'other' }],
    [{ ...confirmed, operationId: b.operationId }, { ...unknown, operationId: a.operationId }],
  ]) expect(() => parse({ ...receipt, items })).toThrow()
  expect(() => parse(null)).toThrow()
  const inspect = (value: unknown) => parseAutomationResult('automation.batch.inspect', value, { batchId })
  expect(inspect(null)).toBeNull()
  expect(inspect(receipt)).toEqual(receipt)
  expect(() => inspect({ ...receipt, batchId: 'other' })).toThrow()
  expect(() => inspect({ ...receipt, items: [confirmed, { ...unknown, operationId: a.operationId }] })).toThrow()
})

it('checks the connected owner without rewriting the execution Host or accepting a foreign receipt', () => {
  const routed = { ...page, rows: [{ ...row, targetHostId: 'elsewhere' }] }
  expect(parseAutomationResult('automation.list', routed, query, hostId)).toEqual(routed)
  expect(() => parseAutomationResult('automation.list', routed, query, 'elsewhere')).toThrow()
  const input = { batchId: 'batch', planId: 'plan', items: [{ itemId: 'item', operationId: 'op' }] }
  const result = { hostId, batchId: input.batchId, items: [{ ...input.items[0], status: 'confirmed' }] }
  expect(parseAutomationResult('automation.batch.apply', result, input, hostId)).toEqual(result)
  expect(() => parseAutomationResult('automation.batch.apply', result, input, 'elsewhere')).toThrow()
  expect(() => parseAutomationResult('automation.batch.inspect', result, { batchId: input.batchId }, 'elsewhere')).toThrow()
  expect(parseAutomationResult('automation.batch.inspect', null, { batchId: input.batchId }, hostId)).toBeNull()
})

it('represents a preparation issue separately from the last occurrence', () => {
  const { last, ...unticked } = row
  const input = { ...page, rows: [{ ...unticked, ref: { kind: 'schedule', scheduleId: 'x', hostId },
    state: 'paused', issue: 'preparation-unconfirmed' }] }
  expect(list(input, { ...query, view: 'attention' })).toEqual(input)
  expect(() => list(input, { ...query, view: 'latest' })).toThrow()
  expect(() => list({ ...page, rows: [{ ...unticked, issue: 'private details' }] })).toThrow()
})

it('binds ordered naming suggestions to each exact rule, basis and current title', () => {
  const selection = Array.from({ length: 100 }, (_, i) => ({
    ref: { hostId, kind: 'schedule' as const, scheduleId: String(i) }, basis: 'v1', expectedTitle: 'Daily',
  }))
  const first = selection[0]!, next = selection[1]!
  const preview = (items: unknown[]) => parseAutomationParams('automation.naming.preview', { items })
  expect(preview(selection).items).toEqual(selection)
  for (const items of [[], [first, first], [...selection, first], [first, { ...next, ref: { ...next.ref, hostId: 'other' } }],
    [{ ...first, prompt: 'private' }], [{ ...first, basis: '' }]]) expect(() => preview(items)).toThrow()
  const ready = { ...first, status: 'ready', reason: 'target-time', suggestedTitle: `发布检查 · 每天 ${fixtureClock(10, 0)}` }
  const reversible = { ...next, status: 'undoable', appliedOperationId: 'op1', defaultTitle: '发布助手的 LOOP 任务-01' }
  const check = (items: unknown[], host = hostId) => parseAutomationResult('automation.naming.preview',
    { items }, preview([first, next]), host)
  expect(check([ready, reversible]).items).toEqual([ready, reversible])
  expect(() => check([ready, reversible], 'other')).toThrow()
  for (const rows of [[ready], [reversible, ready], [ready, { ...reversible, appliedOperationId: '' }],
    [ready, { ...reversible, expectedTitle: 'changed' }], [{ ...ready, basis: 'v2' }, reversible],
    [{ ...ready, suggestedTitle: 'a\nb' }, reversible], [{ ...ready, prompt: 'private' }, reversible]])
    expect(() => check(rows)).toThrow()
})

it('binds each write to its own operation, including retries that remove only the selected override', () => {
  const target = { ref: event, basis: 'v2', expectedTitle: 'Watch', operationId: 'op' }
  const write = { ...target, title: '  检查回复  ' }
  const apply = (items: unknown[]) => parseAutomationParams('automation.naming.apply', { items })
  expect(apply([write]).items[0]?.title).toBe('检查回复')
  expect(() => apply([write, { ...write, ref: { ...event, event: 'reply' } }])).toThrow()
  for (const title of ['', 'two\nlines', '🪐'.repeat(81)]) expect(() => apply([{ ...write, title }])).toThrow()
  const undo = (items: unknown[]) => parseAutomationParams('automation.naming.undo', { items })
  const selected = { ...target, appliedOperationId: 'before', defaultTitle: 'Daily' }
  expect(() => undo([target])).toThrow()
  expect(() => undo([{ ...selected, title: 'override' }])).toThrow()
  for (const method of ['automation.naming.apply', 'automation.naming.undo'] as const) {
    const input = method === 'automation.naming.apply' ? apply([write]) : undo([selected])
    const check = (item: unknown) => parseAutomationResult(method, { items: [item] }, input, hostId)
    const receipt = { ...target, status: 'confirmed' }
    expect(check(receipt).items).toEqual([receipt])
    for (const patch of [{ operationId: 'other' }, { expectedTitle: 'y' }, { status: 'ok' }, { reason: 'private' }])
      expect(() => check({ ...receipt, ...patch })).toThrow()
  }
})

it('accepts a saved check pause only for requested paused progress, independent of a first tick', () => {
  const input = { ...query, includeCheckPause: true as const }
  const paused: Row = { ...row, ref: { kind: 'progress', hostId, agentId: 'a', loopId: '1' },
    target: { kind: 'agent', id: 'a', label: 'Editor' }, origin: 'manual', state: 'paused', last: undefined }
  for (const checkPause of ['input-unconfirmed', 'persistence-unconfirmed', 'source-changed', 'execution-ended'] as const) {
    const projected = { ...paused, checkPause }
    expect(list({ ...page, rows: [projected] }, { ...input, view: 'attention' }).rows).toEqual([projected])
    expect(() => list({ ...page, rows: [projected] })).toThrow()
    for (const invalid of [{ ...projected, state: 'active' }, { ...row, state: 'paused', checkPause }])
      expect(() => list({ ...page, rows: [invalid] }, input)).toThrow()
  }
  for (const checkPause of ['goal-wait', 'manual', 'source-disabled'] as const)
    expect(isAutomationAttention({ ...paused, checkPause })).toBe(false)
})

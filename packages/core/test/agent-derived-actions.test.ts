import { parseAgentMuxMessagePrefix } from '../src/agent-message-render.js'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { agentTakeoverInput, type AgentTakeoverContextSource } from '../src/agent-takeover-context.js'
import {
  acceptsBrowserPages, AGENT_MATERIAL_PRESETS, evaluateAgentDeriveCounts, evaluateAgentDeriveInputs, prepareAgentDeriveInputs, type AgentDeriveInput,
  composeAgentDerivedAction, parseAgentDerivedActionFields, parseAgentDerivedActionId, parseAgentDerivedActionsConfig,
  agentDeriveDefinition, agentDeriveRoutes, agentDeriveHandoffChoices, resolveAgentDeriveCatalog, AGENT_TASK_PRESETS,
  agentDeriveTargets, resolveAgentDerivedActions, supportsAgentDerivedActionSources, AGENT_BUILT_IN_DERIVED_ACTIONS
} from '../src/agent-derived-actions.js'

const source: AgentTakeoverContextSource = { hostId: 'remote', agentSessionId: 'original', executorId: 'codex', diagnostic: 'Original context unavailable.' }
const native = { nativeHandle: { kind: 'provider' as const, providerId: 'claude', sessionId: 'native-1' }, workspacePath: '/fixture/repo', revision: 'r1' }

it('keeps a custom authored instruction byte for byte and attaches only the qualified source reference', () => {
  const instruction = '  Review the changes and list concrete bugs.\n'
  const result = parseAgentMuxMessagePrefix(composeAgentDerivedAction({ instruction }, source))
  expect(result?.body).toBe('\n\n' + instruction)
  expect(result?.declaredContexts?.[0]?.raw).toBe('<amux:ref kind="agent-context" read-via="agent context --help">\nRead Host: local\nOriginal Agent Session: original\n</amux:ref>')
})

it('keeps independent Provider material and observes a bounded page at its original owner', () => {
  const dual = { ...source, nativeSource: native }
  const derived = composeAgentDerivedAction({ instruction: 'Try a different design.' }, dual)
  const takeover = agentTakeoverInput(dual)
  expect(parseAgentMuxMessagePrefix(derived)?.declaredContexts?.[0]?.raw).toBe(takeover.agentMuxNote)
  expect(takeover.agentMuxNote).toContain('agent native history --help')
  expect(takeover.agentMuxNote).toContain(native.revision)
  const remote = agentTakeoverInput(source, null, { nextCursor: 'original-cursor' })
  expect(remote.agentMuxNote).toContain('Original Host: remote. Original source: original.')
  expect(remote.agentMuxNote).toContain('original-cursor')
  expect(remote.agentMuxNote).not.toContain('Read Host: local')
})

it('reads one action order: visible official actions, then the user list in its saved order', () => {
  const actions = [{ id: 'review', label: 'Review', base: 'new-agent' as const, instruction: 'Review.' }, { id: 'retry', label: 'Retry', base: 'fork' as const, instruction: 'Retry.' }]
  expect(resolveAgentDerivedActions(undefined).map(item => item.kind === 'built-in' ? item.id : item.action.id)).toEqual(['take-over', 'fork', 'pass-on-experience'])
  expect(resolveAgentDerivedActions({ actions, hidden: ['fork'] }).map(item => item.kind === 'built-in' ? item.id : item.action.id)).toEqual(['take-over', 'pass-on-experience', 'review', 'retry'])
  expect(resolveAgentDerivedActions({ actions: [] }).every(item => item.kind === 'built-in')).toBe(true)
})

it('validates one user action exactly and keeps official identities read-only', () => {
  expect(parseAgentDerivedActionFields({ label: ' Review ', base: 'new-agent', instruction: 'Review.', executorId: 'codex' })).toEqual({ label: 'Review', base: 'new-agent', instruction: 'Review.', executorId: 'codex' })
  for (const value of [{ label: '', base: 'new-agent', instruction: 'x' }, { label: 'a\nb', base: 'new-agent', instruction: 'x' },
    { label: 'a', base: 'learning', instruction: 'x' }, { label: 'a', base: 'fork', instruction: '   ' },
    { label: 'a', base: 'fork', instruction: 'x', executorId: 'codex' }, { label: 'a', base: 'new-agent', instruction: 'x', prompt: 'y' }]) {
    expect(() => parseAgentDerivedActionFields(value)).toThrow(expect.objectContaining({ code: 'INVALID_DERIVED_ACTION' }))
  }
  for (const id of AGENT_BUILT_IN_DERIVED_ACTIONS.map(action => action.id)) expect(() => parseAgentDerivedActionId(id)).toThrow(expect.objectContaining({ code: 'SETTING_IDENTITY_IMMUTABLE' }))
  expect(() => parseAgentDerivedActionId('Review')).toThrow(expect.objectContaining({ code: 'INVALID_DERIVED_ACTION' }))
  expect(() => parseAgentDerivedActionsConfig({ actions: [{ id: 'a', label: 'A', base: 'fork', instruction: 'x' }, { id: 'a', label: 'B', base: 'fork', instruction: 'y' }] })).toThrow(/appears twice/)
  expect(() => parseAgentDerivedActionsConfig({ hidden: ['review'] })).toThrow(/Only official/)
  expect(() => parseAgentDerivedActionsConfig({ hidden: ['fork', 'fork'] })).toThrow(/Only official/)
  expect(parseAgentDerivedActionsConfig({ actions: [] })).toEqual({ actions: [] })
})

it('retains omitted scopes and applies the saved source count before fan-in', () => {
  const action = { label: 'Combine results', base: 'new-agent', instruction: 'Combine the results.' } as const
  const supported = (input: unknown) => {
    const parsed = parseAgentDerivedActionFields(input)
    return [0, 1, 2, 3].filter(count => supportsAgentDerivedActionSources(parsed, count))
  }
  expect(parseAgentDerivedActionFields(action)).toEqual(action)
  expect(supported(action)).toEqual([1])
  expect(supported({ ...action, sourceCount: 'single' })).toEqual([1])
  expect(supported({ ...action, sourceCount: 'multiple' })).toEqual([2, 3])
  expect(supported({ ...action, sourceCount: 'both' })).toEqual([1, 2, 3])
  expect(supported({ ...action, base: 'fork', sourceCount: 'single' })).toEqual([1])
  for (const sourceCount of ['multiple', 'both', 'everything', null, undefined]) {
    expect(() => parseAgentDerivedActionFields({ ...action, base: 'fork', sourceCount })).toThrow(expect.objectContaining({ code: 'INVALID_DERIVED_ACTION' }))
  }
  expect(AGENT_BUILT_IN_DERIVED_ACTIONS.map(action => action.sourceCount)).toEqual(['single', 'single', 'single'])
})

it('is published as a Core subpath export', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { exports: Record<string, { import: string }> }
  expect(pkg.exports['./agent-derived-actions']?.import).toBe('./dist/agent-derived-actions.js')
})

it('validates exact Executor ranges and requires an allowed default to skip the page', () => {
  const action = { label: 'Review', base: 'new-agent', instruction: 'Review the changes.' }
  const scope = { allowedExecutorIds: ['primary', 'secondary'], executorId: 'primary', skipDerivePage: true }
  expect(parseAgentDerivedActionFields({ ...action, ...scope })).toEqual({ ...action, ...scope })
  expect(parseAgentDerivedActionFields({ ...action, skipDerivePage: false })).toEqual(action)
  for (const fields of [{ allowedExecutorIds: [] }, { allowedExecutorIds: ['primary', 'primary'] },
    { allowedExecutorIds: ['other'], executorId: 'primary' }, { skipDerivePage: true },
    { ...scope, base: 'fork' }]) {
    expect(() => parseAgentDerivedActionFields({ ...action, ...fields })).toThrow(expect.objectContaining({ code: 'INVALID_DERIVED_ACTION' }))
  }
})

it('resolves Derive recipients by action and source count independently of the presentation', () => {
  const task = { base: 'new-agent', sourceCount: 'both' } as const
  expect(agentDeriveTargets(task, 1)).toEqual(agentDeriveTargets(task, 9))
  expect(agentDeriveTargets(task, 1)).toEqual(['new-agent', 'existing-agent', 'mote'])
  expect(agentDeriveTargets('take-over', 1)).toEqual(['new-agent', 'existing-agent'])
  expect(agentDeriveTargets('take-over', 2)).toEqual([])
  expect(agentDeriveTargets({ base: 'fork' }, 1)).toEqual([])
  expect(agentDeriveTargets('pass-on-experience', 1)).toEqual([])
  expect(agentDeriveTargets('task', 0)).toEqual([])
  expect(agentDeriveTargets({ base: 'new-agent', sourceCount: 'multiple' }, 1)).toEqual([])
})

it('keeps hidden capabilities and distinguishes a preset from a draft with the same ID without saving or validating drafts', () => {
  const draft = { id: 'organize', label: '', instruction: '', base: 'new-agent' as const, allowedExecutorIds: [] as string[] }
  const retry = { id: 'retry', label: 'Retry', instruction: 'Try again.', base: 'fork' as const }
  const config = { hidden: ['take-over' as const], actions: [retry, draft] }
  const before = structuredClone(config)
  const catalog = resolveAgentDeriveCatalog(config)
  expect(catalog.map(item => [item.kind, item.id])).toEqual([
    ['built-in', 'take-over'], ['built-in', 'fork'], ['built-in', 'pass-on-experience'],
    ['preset', 'organize'], ['preset', 'analyze'], ['preset', 'learn'], ['custom', 'retry'], ['custom', 'organize']
  ])
  expect(catalog[0]).toEqual({ ...agentDeriveDefinition('take-over'), hidden: true })
  expect(catalog.slice(1).every(item => !item.hidden)).toBe(true)
  expect(catalog.at(-1)).toEqual(agentDeriveDefinition(draft))
  expect(catalog.at(-2)).toMatchObject({ flow: 'fork', configurableSources: false, configurableExecutors: false, action: retry })
  expect(resolveAgentDerivedActions(config)).toHaveLength(4)
  expect(config).toEqual(before)
  draft.allowedExecutorIds.push('another')
  draft.label = 'Ready'
  expect(catalog.at(-1)).toMatchObject({ label: '', action: { label: '', allowedExecutorIds: [] } })
  expect(resolveAgentDeriveCatalog(config).at(-1)).toMatchObject({ label: 'Ready', action: { allowedExecutorIds: ['another'] } })
})

it('distinguishes handoff, native fork and experience review from task delivery for every official entry', () => {
  const [takeover, fork, experience] = resolveAgentDeriveCatalog(undefined)
  expect(takeover).toMatchObject({ flow: 'takeover', single: [
    { target: 'new-agent', trigger: 'choose-executor' }, { target: 'existing-agent', trigger: 'confirm-handoff' }
  ], handoffChoices: [{ id: 'transfer-automation' }, { id: 'close-original' }] })
  expect(agentDeriveHandoffChoices('take-over')).toEqual(takeover!.handoffChoices)
  expect(fork).toMatchObject({ flow: 'fork', single: [{ target: 'native-fork', trigger: 'review-fork' }], handoffChoices: [] })
  expect(experience).toMatchObject({ flow: 'learning', single: [
    { target: 'experience-mote', trigger: 'review-experience' }, { target: 'topic', trigger: 'review-experience' }
  ], handoffChoices: [] })
  for (const official of [takeover!, fork!, experience!]) {
    expect(official).toMatchObject({ configurableSources: false, configurableExecutors: false })
    expect(agentDeriveRoutes(official, 2)).toEqual([])
  }
  const custom = agentDeriveDefinition({ id: 'retry', label: 'Retry', instruction: 'Try again.', base: 'fork' })
  expect(custom.single).toEqual(fork!.single)
  expect(custom.multiple).toEqual([])
  expect(custom.handoffChoices).toEqual([])
})

it('keeps automatic launch scoped to a single custom source with a default, and confirms every preset or multiple-source launch', () => {
  const launcher = [
    { target: 'new-agent', trigger: 'confirm-launcher' }, { target: 'existing-agent', trigger: 'send-task' }, { target: 'mote', trigger: 'send-task' }
  ]
  const presets = resolveAgentDeriveCatalog(undefined).filter(entry => entry.kind === 'preset')
  expect(presets.map(({ id, label, description }) => ({ id, label, description }))).toEqual(AGENT_TASK_PRESETS)
  for (const preset of [...presets, agentDeriveDefinition('task')]) {
    expect(preset).toMatchObject({ flow: 'task', configurableSources: false, configurableExecutors: false, handoffChoices: [] })
    expect(agentDeriveRoutes(preset, 1)).toEqual(launcher)
    expect(agentDeriveRoutes(preset, 9)).toEqual(launcher)
    for (const count of [-1, 0, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(agentDeriveRoutes(preset, count)).toEqual([])
  }
  const action = { id: 'review', label: 'Review', instruction: 'Inspect.', base: 'new-agent' as const }
  for (const fields of [{}, { skipDerivePage: true }, { executorId: 'configured' }]) {
    expect(agentDeriveDefinition({ ...action, ...fields })).toMatchObject({
      flow: 'task', configurableSources: true, configurableExecutors: true, handoffChoices: [],
      single: [{ target: 'new-agent', trigger: 'choose-executor' }, ...launcher.slice(1)], multiple: []
    })
  }
  const both = { ...action, sourceCount: 'both' as const, skipDerivePage: true, executorId: 'configured' }
  const definition = agentDeriveDefinition(both)
  expect(definition.single).toEqual([{ target: 'new-agent', trigger: 'launch-if-ready', materialTrigger: 'confirm-launcher' }, ...launcher.slice(1)])
  for (const task of [definition, agentDeriveDefinition(action)]) expect(agentDeriveRoutes(task, 1, 'material')).toEqual(launcher)
  for (const source of ['take-over', 'fork', 'pass-on-experience'] as const) {
    expect(agentDeriveRoutes(agentDeriveDefinition(source), 1, 'material')).toEqual([])
  }
  expect(definition.multiple).toEqual(launcher)
  expect(agentDeriveDefinition({ ...both, sourceCount: 'multiple' })).toMatchObject({ single: [], multiple: launcher })
  for (const count of [1, 2]) expect(agentDeriveTargets(both, count)).toEqual(agentDeriveRoutes(definition, count).map(route => route.target))
})

it('protects shared routes and handoff choices from JavaScript callers editing a previous definition', () => {
  const takeover = agentDeriveDefinition('take-over')
  expect(Reflect.set(takeover.single[1]!, 'trigger', 'send-task')).toBe(false)
  expect(Reflect.set(takeover.handoffChoices[0]!, 'id', 'close-original')).toBe(false)
  expect(Reflect.set(takeover.multiple, 0, takeover.single[0])).toBe(false)
  expect(Reflect.set(agentDeriveDefinition('task').single, 0, takeover.single[0])).toBe(false)
  expect(resolveAgentDeriveCatalog(undefined)[0]!.single[1]!.trigger).toBe('confirm-handoff')
  expect(agentDeriveHandoffChoices('take-over')[0]!.id).toBe('transfer-automation')
})

it('addresses the source relative to the recipient and never exports a local alias to another Host', () => {
  const task = { instruction: 'Review only the original.' }
  const same = composeAgentDerivedAction(task, source, 'remote')
  const atOwner = composeAgentDerivedAction(task, source, 'local')
  expect(same).toContain('Read Host: local')
  expect(atOwner).toContain('Read Host: remote')
  for (const hostId of ['local', 'remote']) {
    const other = composeAgentDerivedAction(task, { ...source, hostId }, 'other-host')
    expect(other).not.toContain('Read Host:')
    expect(other).toContain('Original Host: ' + hostId + '. Original source: original.')
    expect(other).toContain(task.instruction)
  }
})

const excerpt: AgentDeriveInput = { id: 'answer', kind: 'excerpt', revision: 'r1', source: { hostId: 'local', agentSessionId: 'one', runtimeId: 'runtime' } }
const updated = { ...excerpt, revision: 'r2' }
const other = { ...excerpt, source: { ...excerpt.source, runtimeId: 'second' } }
const reference = { ...excerpt, kind: 'reference' as const }
const evidenceTask = { label: 'Read evidence', base: 'new-agent', instruction: 'Report conflicts.', sourceCount: 'both' } as const

it('requires explicit Browser support and applies input bounds to pages independently of Agent count', () => {
  const inputConditions = { scope: 'excerpts' as const, browser: true, minItems: 2, maxItems: 3 }
  const action = parseAgentDerivedActionFields({ ...evidenceTask, sourceCount: 'single', inputConditions })
  expect(action.inputConditions).toEqual(inputConditions)
  expect([1, 2, 3, 4].map(count => acceptsBrowserPages(action, count))).toEqual([false, true, true, false])
  expect(acceptsBrowserPages(evidenceTask, 2)).toBe(false)
  expect(acceptsBrowserPages({ ...action, base: 'fork' }, 2)).toBe(false)
  expect(() => parseAgentDerivedActionFields({ ...evidenceTask, inputConditions: { ...inputConditions, browser: 'true' } })).toThrow()
})

it('checks conditions on write and explains invalid draft counts without treating them as unrestricted', () => {
  const inputConditions = { scope: 'excerpts' as const, minItems: 2, maxItems: 4, citations: true }
  const action = { ...evidenceTask, id: 'evidence', inputConditions }
  const parsed = parseAgentDerivedActionsConfig({ actions: [action] })
  const catalog = agentDeriveDefinition(action)
  expect(parsed.actions).toEqual([action])
  inputConditions.minItems = 1
  expect(parsed.actions![0]!.inputConditions?.minItems).toBe(2)
  expect(catalog).toMatchObject({ inputConditions: { minItems: 2 }, action: { inputConditions: { minItems: 2 } } })
  const invalid = expect.objectContaining({ code: 'INVALID_DERIVED_ACTION' })
  for (const conditions of [undefined, null, [], {}, { scope: 'all' }, { scope: 'excerpts', extra: 1 }, { scope: 'mixed', citations: true },
    { scope: 'references', citations: false }, { scope: 'excerpts', citations: 'true' }, { scope: 'mixed', minItems: '2' },
    { scope: 'mixed', maxItems: undefined }, { scope: 'mixed', maxItems: null }]) {
    expect(() => parseAgentDerivedActionFields({ ...evidenceTask, inputConditions: conditions })).toThrow(invalid)
  }
  expect(() => parseAgentDerivedActionFields({ ...evidenceTask, sourceCount: 'single', base: 'fork', inputConditions })).toThrow(invalid)
  expect(() => parseAgentDerivedActionFields({ ...evidenceTask, sourceCount: 'multiple', inputConditions: { scope: 'mixed', maxItems: 1 } })).toThrow(invalid)
  for (const range of [{ minItems: 0 }, { minItems: 1.2 }, { maxItems: -1 }, { maxItems: NaN }, { maxItems: Infinity },
    { maxItems: Number.MAX_SAFE_INTEGER + 1 }, { minItems: 2, maxItems: 1 }]) {
    const draft = { ...evidenceTask, inputConditions: { scope: 'mixed' as const, ...range } }
    expect(() => parseAgentDerivedActionFields(draft)).toThrow(invalid)
    expect(evaluateAgentDeriveCounts(draft, { sourceCount: 1, itemCount: 2, kind: 'excerpt' }))
      .toMatchObject({ eligible: false, routes: [], reason: expect.any(String) })
  }
})

it('allows one reference per source, independently of excerpt and source counts', () => {
  const inputConditions = { scope: 'references' as const, minItems: 2 }
  const single = { base: 'new-agent' as const, label: 'Review', instruction: 'Read both sources.', inputConditions }
  for (const task of [single, { ...single, sourceCount: 'single' as const }]) {
    expect(() => parseAgentDerivedActionFields(task)).toThrow(/only one conversation reference/)
    expect(evaluateAgentDeriveCounts(task, { kind: 'reference', itemCount: 1, sourceCount: 1 }))
      .toMatchObject({ eligible: false, reason: expect.stringContaining('only one conversation reference') })
  }
  const both = { ...evidenceTask, inputConditions }
  expect(parseAgentDerivedActionFields(both)).toEqual(both)
  expect(evaluateAgentDeriveInputs(both, [reference, { ...reference, source: other.source }])).toMatchObject({ eligible: true, sourceCount: 2 })
  const repeated = { ...reference, revision: 'r2' }
  expect(evaluateAgentDeriveCounts(both, { kind: 'reference', itemCount: 2, sourceCount: 1 })).toMatchObject({ eligible: false, routes: [] })
  expect(evaluateAgentDeriveInputs(both, [reference, repeated])).toMatchObject({ eligible: false, routes: [] })
  const mixed = { ...single, inputConditions: { scope: 'mixed' as const, minItems: 2 } }
  expect(parseAgentDerivedActionFields(mixed)).toEqual(mixed)
  expect(evaluateAgentDeriveInputs(mixed, [reference, reference, excerpt])).toMatchObject({ eligible: true, itemCount: 2, sourceCount: 1 })
  expect(evaluateAgentDeriveInputs(mixed, [reference, excerpt, repeated])).toMatchObject({ eligible: false, routes: [] })
})

it('deduplicates exact originals, retaining versions, records, kinds, source authority and first occurrence order', () => {
  const alias = { ...excerpt, source: { ...excerpt.source, hostId: 'alias' } }
  const record = { ...excerpt, id: 'answer-2' }
  const fallback = { ...excerpt, source: { hostId: 'runtime', agentSessionId: 'one' } }
  const more = { ...fallback, source: { hostId: 'other-host', agentSessionId: 'one' } }
  const authored = { ...excerpt, source: { ...excerpt.source, agentSessionId: 'another' } }
  const selection = [excerpt, updated, reference, other, record, fallback, more, authored]
  const inputs = prepareAgentDeriveInputs([excerpt, alias, ...selection, updated, alias])
  expect(inputs).toEqual({ items: selection, sources: [excerpt.source, other.source, fallback.source, more.source, authored.source],
    sourceCount: 5, itemCount: 8 })
  expect(inputs.items[0]!.source).not.toBe(excerpt.source)
  for (const invalid of [{ id: '' }, { revision: '  ' }, { source: { ...excerpt.source, runtimeId: '' } }, { source: { hostId: '', agentSessionId: 'one' } }]) {
    expect(() => prepareAgentDeriveInputs([{ ...excerpt, ...invalid }])).toThrow(expect.objectContaining({ code: 'INVALID_DERIVED_ACTION' }))
  }
})

it('returns results to the requester using only a receipt-bearing route and separates one source from two versions', () => {
  const [summary, compare, review] = AGENT_MATERIAL_PRESETS
  const reply = [{ target: 'existing-agent', trigger: 'send-task' }]
  expect(evaluateAgentDeriveInputs(summary, [])).toMatchObject({ eligible: false, routes: [] })
  expect(evaluateAgentDeriveInputs(summary, [excerpt])).toEqual({ eligible: true, sourceCount: 1, itemCount: 1, routes: reply })
  expect(evaluateAgentDeriveInputs(compare, [excerpt, excerpt])).toMatchObject({ eligible: false, itemCount: 1 })
  expect(evaluateAgentDeriveInputs(compare, [excerpt, updated])).toEqual({ eligible: true, sourceCount: 1, itemCount: 2, routes: reply })
  expect(evaluateAgentDeriveInputs(compare, [excerpt, updated, { ...updated, revision: 'r3' }])).toMatchObject({ eligible: false, routes: [] })
  expect(evaluateAgentDeriveInputs(compare, [excerpt, other])).toMatchObject({ eligible: false, routes: [] })
  expect(evaluateAgentDeriveInputs(review, [excerpt, updated])).toMatchObject({ eligible: false, routes: [] })
  expect(evaluateAgentDeriveInputs(review, [excerpt, other])).toEqual({ eligible: true, sourceCount: 2, itemCount: 2, routes: reply })
  expect(evaluateAgentDeriveInputs(review, [excerpt, other, reference])).toMatchObject({ eligible: false, routes: [] })
  expect(evaluateAgentDeriveInputs({ base: 'fork' }, [excerpt])).toMatchObject({ eligible: false, routes: [] })
  expect(evaluateAgentDeriveInputs(evidenceTask, [excerpt])).toMatchObject({ eligible: false, routes: [] })
  expect(evaluateAgentDeriveInputs(evidenceTask, [reference])).toMatchObject({ eligible: true, routes: reply })
  expect(evaluateAgentDeriveInputs({ ...evidenceTask, inputConditions: { scope: 'mixed' } }, [excerpt, other, reference]))
    .toEqual({ eligible: true, sourceCount: 2, itemCount: 3, routes: reply })
})

it('never exposes an incompatible Agent route, including direct launches, task menus and group entries', () => {
  const action = { ...evidenceTask, id: 'evidence', executorId: 'ready', skipDerivePage: true }
  const excerpts = { ...action, inputConditions: { scope: 'excerpts' as const } }
  const definition = agentDeriveDefinition(excerpts)
  expect(definition).toMatchObject({ single: [], multiple: [] })
  for (const count of [1, 2, 3]) {
    expect(agentDeriveTargets(excerpts, count)).toEqual([])
    expect(supportsAgentDerivedActionSources(excerpts, count)).toBe(false)
    expect(agentDeriveRoutes(definition, count, 'material')).toEqual([])
  }
  const bounded = { ...action, inputConditions: { scope: 'mixed' as const, minItems: 3, maxItems: 4 } }
  expect(agentDeriveDefinition(bounded).single).toEqual([])
  expect([1, 2, 3, 4, 5].filter(count => supportsAgentDerivedActionSources(bounded, count))).toEqual([3, 4])
  expect(agentDeriveTargets(bounded, 3)).toEqual(['new-agent', 'existing-agent', 'mote'])
  const one = { ...action, inputConditions: { scope: 'references' as const, maxItems: 1 } }
  expect(agentDeriveDefinition(one).multiple).toEqual([])
  expect(agentDeriveRoutes(agentDeriveDefinition(one), 1)[0]?.trigger).toBe('launch-if-ready')
})

import { parseAgentMuxMessagePrefix } from '../src/agent-message-render.js'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { agentTakeoverInput, type AgentTakeoverContextSource } from '../src/agent-takeover-context.js'
import {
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

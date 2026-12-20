import { composeAgentPrompt } from './agent-outbound-message.js'
import { AgentMuxError } from './errors.js'
import { agentSourceContextNote, type AgentTakeoverContextSource } from './agent-takeover-context.js'
import { agentRelationKey } from './agent-creation-index.js'
export { agentCreationIndex, agentRelationKey, type AgentCreationIndex, type AgentCreationPath, type AgentCreationEdge,
  type AgentRelationSubject, type AgentCreationSource } from './agent-creation-index.js'
export { agentCreationParent, type AgentMuxAgentParent, type AgentMuxAgentDerivation } from './agent-child-relation.js'

/**
 * A derived action gives one recipient work from the selected original Agents.
 * `new-agent` asks the recipient to read that context; `fork` continues one Provider conversation.
 * Pass on experience is a fixed review flow with its own owner.
 */
export type AgentDerivedActionBase = 'new-agent' | 'fork'
export type AgentDerivedActionSourceCount = 'single' | 'multiple' | 'both'
/** Public route and label lists are shared by many projections, including JavaScript clients. */
function immutableRows<const T extends readonly object[]>(rows: T): T {
  for (const row of rows) Object.freeze(row)
  Object.freeze(rows)
  return rows
}

export const AGENT_BUILT_IN_DERIVED_ACTIONS = immutableRows([
  { id: 'take-over', label: 'Take over', base: 'takeover', sourceCount: 'single', description: 'Choose a new or existing Agent to read the original work and continue it.' },
  { id: 'fork', label: 'Fork current conversation', base: 'fork', sourceCount: 'single', description: 'The same Provider continues a copy of the current conversation.' },
  { id: 'pass-on-experience', label: 'Pass on experience', base: 'learning', sourceCount: 'single', description: 'Review what this work taught, then hand it to a Mote or Topic.' }
])
export type AgentBuiltInDerivedActionId = typeof AGENT_BUILT_IN_DERIVED_ACTIONS[number]['id']

/** Presentation order and settings eligibility. Execution remains with the owner of each effect. */
export const AGENT_DERIVE_HANDOFF_CHOICES = immutableRows([
  { id: 'transfer-automation', label: 'Transfer Automation' },
  { id: 'close-original', label: 'Close original session after handoff' }
])
export type AgentDeriveHandoffChoiceId = typeof AGENT_DERIVE_HANDOFF_CHOICES[number]['id']
export const AGENT_TASK_PRESETS = immutableRows([
  { id: 'organize', label: '找出可合并或收尾的任务', description: '按跟进收益和清理风险，提出有依据的整理建议' },
  { id: 'analyze', label: '分析问题原因，给出改进建议', description: '判断哪里值得介入，给出依据和最小改动' },
  { id: 'learn', label: '把可复用的做法写成草稿', description: '提炼下次可用的判断方法和适用条件' }
])
export type AgentTaskPresetId = typeof AGENT_TASK_PRESETS[number]['id']

/** Author count and the number of selected pieces of evidence are independent. */
export type AgentDeriveInputConditions = {
  scope: 'references' | 'excerpts' | 'mixed'
  minItems?: number
  maxItems?: number
  citations?: boolean
  /** Also accept Browser pages. Item limits apply per page, independently of Agent count. */
  browser?: boolean
}

/** These tasks need their own addressable reply. Their IDs are in the preset namespace. */
export const AGENT_MATERIAL_PRESETS = immutableRows([
  { id: 'reply-summary', base: 'new-agent', label: 'Summarize with citations', description: 'Summarize selected evidence and cite the originals.',
    sourceCount: 'both', inputConditions: Object.freeze({ scope: 'excerpts', minItems: 1, citations: true, browser: true }) },
  { id: 'compare-versions', base: 'new-agent', label: 'Compare versions', description: 'Compare a baseline and a revision from the same Agent.',
    sourceCount: 'single', inputConditions: Object.freeze({ scope: 'excerpts', minItems: 2, maxItems: 2, citations: true }) },
  { id: 'cross-review', base: 'new-agent', label: 'Cross-review', description: 'Check agreement and evidence from different Agents.',
    sourceCount: 'multiple', inputConditions: Object.freeze({ scope: 'excerpts', minItems: 2, citations: true }) }
])
export type AgentMaterialPreset = typeof AGENT_MATERIAL_PRESETS[number]
export type AgentMaterialPresetId = AgentMaterialPreset['id']

export function agentDeriveHandoffChoices(actionId: AgentBuiltInDerivedActionId) {
  return isAgentBuiltInDerivedActionId(actionId) ? [...agentDeriveDefinition(actionId).handoffChoices] : []
}

export function parseAgentDeriveHandoffDefaults(actionId: AgentBuiltInDerivedActionId, value: unknown): AgentDeriveHandoffChoiceId[] {
  const choices = agentDeriveHandoffChoices(actionId).map(choice => choice.id)
  if (!Array.isArray(value) || value.some(id => !choices.includes(id)) || new Set(value).size !== value.length)
    invalid('Choose only the handoff options supported by this action, each once.')
  return choices.filter(id => value.includes(id))
}

/** A user-authored action. Its instruction belongs to the action, not to the composer Prompt library. */
export type AgentDerivedAction = { id: string; label: string; base: AgentDerivedActionBase; instruction: string; sourceCount?: AgentDerivedActionSourceCount
  inputConditions?: AgentDeriveInputConditions
  executorId?: string | undefined; allowedExecutorIds?: string[] | undefined; skipDerivePage?: boolean | undefined }
/** Saved preferences. Built-ins are never copied into the user list; hiding is not deleting. */
export type AgentDerivedActionsConfig = { actions?: AgentDerivedAction[]; hidden?: AgentBuiltInDerivedActionId[];
  handoffDefaults?: Partial<Record<AgentBuiltInDerivedActionId, AgentDeriveHandoffChoiceId[]>> }

export const AGENT_DERIVED_ACTION_LIMITS = { actions: 32, label: 80, instruction: 8000 } as const
const BUILT_IN_IDS = new Set<string>(AGENT_BUILT_IN_DERIVED_ACTIONS.map(action => action.id))
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/

export function isAgentBuiltInDerivedActionId(value: unknown): value is AgentBuiltInDerivedActionId {
  return typeof value === 'string' && BUILT_IN_IDS.has(value)
}

function invalid(message: string): never { throw new AgentMuxError(message, 'INVALID_DERIVED_ACTION') }

/** A source is an execution identity. Presentation and selection belong to the caller. */
export type AgentDeriveSource = { hostId: string; agentSessionId: string; runtimeId?: string | undefined }
/** id names the exact original record/range or read scope, never the rendered row or text. */
export type AgentDeriveInput = {
  id: string
  source: AgentDeriveSource
  kind: 'excerpt' | 'reference'
  revision: string
}
export type AgentDeriveTargetKind = 'new-agent' | 'existing-agent' | 'mote'
export type AgentDeriveRoute = {
  /** A context packet alone cannot authorize a launch from the original Agent. */
  materialTrigger?: 'confirm-launcher'
  target: AgentDeriveTargetKind | 'native-fork' | 'experience-mote' | 'topic'
  trigger: 'choose-executor' | 'launch-if-ready' | 'confirm-launcher' | 'send-task' | 'confirm-handoff' | 'review-fork' | 'review-experience'
}

type AgentDeriveCapabilities = {
  flow: 'task' | 'takeover' | 'fork' | 'learning'
  inputConditions?: AgentDeriveInputConditions
  single: readonly AgentDeriveRoute[]
  multiple: readonly AgentDeriveRoute[]
  handoffChoices: readonly (typeof AGENT_DERIVE_HANDOFF_CHOICES[number])[]
  configurableSources: boolean
  configurableExecutors: boolean
}

type Definition = AgentDeriveCapabilities & { label: string; description: string; hidden: boolean }
export type AgentDeriveCatalogEntry = Definition & (
  | { kind: 'built-in'; id: AgentBuiltInDerivedActionId }
  | { kind: 'preset'; id: AgentTaskPresetId }
  | { kind: 'custom'; id: string; action: AgentDerivedAction }
)
export type AgentDeriveDefinition = AgentDeriveCatalogEntry | (Definition & { kind: 'preset'; id: 'task' })

const NONE = Object.freeze([])
const FIXED = { configurableSources: false, configurableExecutors: false, handoffChoices: NONE, multiple: NONE } as const
const BUILT_IN = {
  takeover: {
    ...FIXED, handoffChoices: AGENT_DERIVE_HANDOFF_CHOICES,
    single: immutableRows([{ target: 'new-agent', trigger: 'choose-executor' }, { target: 'existing-agent', trigger: 'confirm-handoff' }])
  },
  fork: {
    ...FIXED, single: immutableRows([{ target: 'native-fork', trigger: 'review-fork' }])
  },
  learning: {
    ...FIXED,
    single: immutableRows([{ target: 'experience-mote', trigger: 'review-experience' }, { target: 'topic', trigger: 'review-experience' }])
  }
} as const satisfies Record<typeof AGENT_BUILT_IN_DERIVED_ACTIONS[number]['base'], Omit<AgentDeriveCapabilities, 'flow'>>

function taskRoutes(trigger: 'confirm-launcher' | 'choose-executor' | 'launch-if-ready'): readonly AgentDeriveRoute[] {
  const launch = trigger === 'confirm-launcher'
    ? { target: 'new-agent', trigger } as const
    : { target: 'new-agent', trigger, materialTrigger: 'confirm-launcher' } as const
  return immutableRows([launch, { target: 'existing-agent', trigger: 'send-task' }, { target: 'mote', trigger: 'send-task' }])
}

const launcherRoutes = taskRoutes('confirm-launcher')
const replyRoutes = Object.freeze(launcherRoutes.filter(route => route.target === 'existing-agent' && route.trigger === 'send-task'))
const chooseExecutorRoutes = taskRoutes('choose-executor')
const directLaunchRoutes = taskRoutes('launch-if-ready')
const PRESET = { ...FIXED, kind: 'preset', flow: 'task', hidden: false, single: launcherRoutes, multiple: launcherRoutes } as const

type DeriveTask = Pick<AgentDerivedAction, 'base' | 'sourceCount' | 'inputConditions' | 'executorId' | 'skipDerivePage'>
function customCapabilities(action: DeriveTask): AgentDeriveCapabilities {
  if (action.base === 'fork') return { flow: 'fork', ...BUILT_IN.fork }
  const scope = action.sourceCount ?? 'single'
  // Ordinary Agent menus supply exactly one reference per selected Agent.
  const references = action.inputConditions?.scope !== 'excerpts'
  const single = action.skipDerivePage && action.executorId ? directLaunchRoutes : chooseExecutorRoutes
  return {
    flow: 'task', configurableSources: true, configurableExecutors: true, handoffChoices: NONE,
    ...(action.inputConditions ? { inputConditions: { ...action.inputConditions } } : {}),
    single: references && (scope === 'single' || scope === 'both') && (action.inputConditions?.minItems ?? 1) <= 1 ? single : NONE,
    multiple: references && (scope === 'multiple' || scope === 'both') && (action.inputConditions?.maxItems ?? 2) >= 2 ? launcherRoutes : NONE
  }
}

function builtInDefinition({ id, label, description, base }: typeof AGENT_BUILT_IN_DERIVED_ACTIONS[number], hidden: boolean): AgentDeriveCatalogEntry {
  return { kind: 'built-in', id, label, description, hidden, flow: base, ...BUILT_IN[base] }
}

function customDefinition(action: AgentDerivedAction): AgentDeriveCatalogEntry {
  const snapshot = { ...action }
  if (action.inputConditions) snapshot.inputConditions = { ...action.inputConditions }
  if (action.allowedExecutorIds) snapshot.allowedExecutorIds = [...action.allowedExecutorIds]
  return { kind: 'custom', id: action.id, label: action.label, description: action.instruction, hidden: false, action: snapshot, ...customCapabilities(action) }
}

/** Pure projections also accept unsaved drafts. The settings owner validates on save and each effect checks its own authorization. */
export function resolveAgentDeriveCatalog(config: AgentDerivedActionsConfig | undefined): AgentDeriveCatalogEntry[] {
  return [
    ...AGENT_BUILT_IN_DERIVED_ACTIONS.map(action => builtInDefinition(action, config?.hidden?.includes(action.id) ?? false)),
    ...AGENT_TASK_PRESETS.map(preset => ({ ...PRESET, ...preset })),
    ...(config?.actions ?? []).map(customDefinition)
  ]
}

/** Generic task composition shares the preset routes without adding another named preset to the catalog. */
export function agentDeriveDefinition(input: AgentBuiltInDerivedActionId | 'task' | AgentDerivedAction): AgentDeriveDefinition {
  if (typeof input !== 'string') return customDefinition(input)
  if (input === 'task') return { ...PRESET, id: 'task', label: 'Task', description: 'Run a task with the selected Agent context.' }
  const action = AGENT_BUILT_IN_DERIVED_ACTIONS.find(action => action.id === input)
  if (!action) invalid('Unknown official derived action.')
  return builtInDefinition(action, false)
}

export function agentDeriveRoutes(definition: Pick<AgentDeriveDefinition, 'flow' | 'single' | 'multiple' | 'inputConditions'>, count: number,
  context: 'agent' | 'material' = 'agent'): readonly AgentDeriveRoute[] {
  if (!Number.isSafeInteger(count) || count < 1) return NONE
  if (definition.inputConditions && inputIssue(definition.inputConditions, count, 'reference')) return NONE
  const routes = count === 1 ? definition.single : definition.multiple
  if (context === 'agent') return routes
  if (definition.flow !== 'task') return NONE
  return routes.map(route => route.materialTrigger ? { target: route.target, trigger: route.materialTrigger } : route)
}

export function supportsAgentDerivedActionSources(action: DeriveTask, count: number): boolean {
  return agentDeriveRoutes(customCapabilities(action), count).length > 0
}

/** Ordinary Agent recipients only. Fork and experience review have dedicated destinations. */
export function agentDeriveTargets(action: AgentBuiltInDerivedActionId | 'task' | DeriveTask,
  sourceCount: number): readonly AgentDeriveTargetKind[] {
  if (typeof action === 'string' && action !== 'task' && !isAgentBuiltInDerivedActionId(action)) return []
  const definition = typeof action === 'string' ? agentDeriveDefinition(action) : customCapabilities(action)
  return agentDeriveRoutes(definition, sourceCount).map(route => route.target)
    .filter((target): target is AgentDeriveTargetKind => target === 'new-agent' || target === 'existing-agent' || target === 'mote')
}

function parseInputConditions(value: unknown, sourceCount: AgentDerivedActionSourceCount = 'single'): AgentDeriveInputConditions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Choose the kinds of input for this action.')
  const fields = value as Record<string, unknown>
  if (Object.keys(fields).some(key => !['scope', 'minItems', 'maxItems', 'citations', 'browser'].includes(key)))
    invalid('Input conditions accept scope, minItems, maxItems, citations and browser.')
  const { scope } = fields
  if (scope !== 'references' && scope !== 'excerpts' && scope !== 'mixed')
    invalid('Choose references, excerpts or mixed for the input scope.')
  const result: AgentDeriveInputConditions = { scope }
  for (const key of ['minItems', 'maxItems'] as const) {
    if (!Object.hasOwn(fields, key)) continue
    const limit = fields[key]
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) invalid('Input limits must be positive whole numbers.')
    result[key] = limit
  }
  if (result.maxItems !== undefined && result.minItems !== undefined && result.maxItems < result.minItems)
    invalid('The maximum number of inputs must be at least the minimum.')
  if (scope === 'references' && sourceCount === 'single' && (result.minItems ?? 1) > 1)
    invalid('One Agent supplies only one conversation reference. Allow multiple Agents or accept excerpts.')
  if (sourceCount === 'multiple' && result.maxItems === 1) invalid('Multiple Agents require at least two inputs.')
  if (Object.hasOwn(fields, 'browser')) {
    if (typeof fields.browser !== 'boolean') invalid('Set browser to true or false.')
    result.browser = fields.browser
  }
  if (Object.hasOwn(fields, 'citations')) {
    if (scope !== 'excerpts' || typeof fields.citations !== 'boolean') invalid('Only excerpts can set citations to true or false.')
    result.citations = fields.citations
  }
  return result
}

function inputIdentity(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[\0\r\n]/u.test(value)
}

/** Keep the first occurrence in user order. Neither equal prose nor matching local names establish identity. */
export function prepareAgentDeriveInputs<T extends AgentDeriveInput>(inputs: readonly T[]) {
  if (!Array.isArray(inputs)) invalid('Choose an ordered list of original inputs.')
  const authors = new Map<string, AgentDeriveSource>(), seen = new Set<string>()
  const items: T[] = []
  for (const item of inputs) {
    const source = item?.source
    if (!source || !inputIdentity(source.agentSessionId) || !inputIdentity(source.hostId) ||
        source.runtimeId !== undefined && !inputIdentity(source.runtimeId) ||
        !inputIdentity(item.id) || !inputIdentity(item.revision) ||
        item.kind !== 'excerpt' && item.kind !== 'reference') invalid('Check each original input, Agent and version.')
    const owner = agentRelationKey(source, source.runtimeId)
    const key = JSON.stringify([owner, item.kind, item.id, item.revision])
    if (seen.has(key)) continue
    seen.add(key)
    if (!authors.has(owner)) authors.set(owner, { ...source })
    items.push({ ...item, source: { ...source } })
  }
  return { items, sources: [...authors.values()], sourceCount: authors.size, itemCount: items.length }
}

const REPEATED_REFERENCE = 'Choose at most one conversation reference per Agent.'
type DeriveCounts = { sourceCount: number; itemCount: number; kind: AgentDeriveInput['kind'] | 'mixed' }
export type AgentDeriveInputEvaluation = {
  eligible: boolean; reason?: string; routes: readonly AgentDeriveRoute[]; sourceCount: number; itemCount: number
}
function inputIssue(conditions: AgentDeriveInputConditions | undefined, count: number, kind: DeriveCounts['kind']) {
  const scope = conditions?.scope ?? 'references'
  if (scope === 'references' && kind !== 'reference') return 'This action requires conversation references.'
  if (scope === 'excerpts' && kind !== 'excerpt') return 'Choose only original excerpts for this action.'
  const { minItems, maxItems } = conditions ?? {}
  if (minItems !== undefined && count < minItems) return 'Choose at least ' + minItems + ' inputs.'
  if (maxItems !== undefined && count > maxItems) return 'Choose at most ' + maxItems + (maxItems === 1 ? ' input.' : ' inputs.')
}

export function acceptsBrowserPages(action: DeriveTask, count: number): boolean {
  const conditions = action.inputConditions
  return action.base === 'new-agent' && conditions?.browser === true && Number.isSafeInteger(count) && count > 0 &&
    !inputIssue(conditions, count, conditions.scope === 'references' ? 'reference' : 'excerpt')
}

/** Pure Settings preview only. Delivery requires the original ordered inputs and an authorized target. */
export function evaluateAgentDeriveCounts(action: DeriveTask, { sourceCount, itemCount, kind }: DeriveCounts): AgentDeriveInputEvaluation {
  const refuse = (reason: string) => ({ eligible: false, reason, routes: NONE, sourceCount, itemCount })
  if (action.base !== 'new-agent') return refuse('This action needs a single original Agent.')
  if (!Number.isSafeInteger(sourceCount) || !Number.isSafeInteger(itemCount) || sourceCount < 1 || itemCount < sourceCount ||
      kind !== 'reference' && kind !== 'excerpt' && (kind !== 'mixed' || itemCount < 2)) return refuse('Choose original inputs from at least one Agent.')
  if (kind === 'reference' && itemCount !== sourceCount) return refuse(REPEATED_REFERENCE)
  const scope = action.sourceCount ?? 'single'
  if (scope !== 'single' && scope !== 'multiple' && scope !== 'both') return refuse('Choose a valid source Agent count.')
  if (action.inputConditions !== undefined) {
    try { parseInputConditions(action.inputConditions, scope) }
    catch (error) {
      if (error instanceof AgentMuxError) return refuse(error.message)
      throw error
    }
  }
  if (scope === 'single' && sourceCount > 1) return refuse('Choose inputs from one Agent.')
  if (scope === 'multiple' && sourceCount < 2) return refuse('Choose inputs from at least two different Agents.')
  const reason = inputIssue(action.inputConditions, itemCount, kind)
  if (reason) return refuse(reason)
  // Returning a result to the requesting workface requires an exact, immediate input receipt.
  return { eligible: true, routes: replyRoutes, sourceCount, itemCount }
}

export function evaluateAgentDeriveInputs(action: DeriveTask, inputs: readonly AgentDeriveInput[]): AgentDeriveInputEvaluation {
  const { items, sourceCount, itemCount } = prepareAgentDeriveInputs(inputs)
  const kind = items[0]?.kind ?? 'reference'
  const mixed = items.some(item => item.kind !== kind)
  if (mixed) {
    const references = new Set<string>()
    for (const item of items) {
      if (item.kind !== 'reference') continue
      const key = agentRelationKey(item.source, item.source.runtimeId)
      if (references.has(key)) return { eligible: false, reason: REPEATED_REFERENCE, routes: NONE, sourceCount, itemCount }
      references.add(key)
    }
  }
  return evaluateAgentDeriveCounts(action, { sourceCount, itemCount, kind: mixed ? 'mixed' : kind })
}

export function allowsAgentDerivedExecutor(action: Pick<AgentDerivedAction, 'allowedExecutorIds'>, executorId: string): boolean {
  return action.allowedExecutorIds === undefined || Array.isArray(action.allowedExecutorIds) && action.allowedExecutorIds.includes(executorId)
}

export function requireAgentDerivedExecutor(action: Pick<AgentDerivedAction, 'allowedExecutorIds'>, executorId: string): void {
  if (!allowsAgentDerivedExecutor(action, executorId)) invalid('This derived action does not allow the selected Executor.')
}

function isExecutorId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\0\r\n]/u.test(value)
}

/** Fields of one user action, without its identity. Shared by Desktop persistence, the resource owner and the CLI. */
export function parseAgentDerivedActionFields(value: unknown): Omit<AgentDerivedAction, 'id'> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('A derived action needs label, base and instruction.')
  const fields = value as Record<string, unknown>
  if (Object.keys(fields).some(key => !['label', 'base', 'instruction', 'executorId', 'sourceCount', 'inputConditions', 'allowedExecutorIds', 'skipDerivePage'].includes(key)))
    invalid('A derived action accepts label, base, instruction, executorId, sourceCount, inputConditions, allowedExecutorIds and skipDerivePage.')
  const label = typeof fields.label === 'string' ? fields.label.trim() : ''
  if (!label || label.length > AGENT_DERIVED_ACTION_LIMITS.label || /[\0\r\n]/u.test(label)) invalid(`A derived action needs a one-line name of up to ${AGENT_DERIVED_ACTION_LIMITS.label} characters.`)
  if (fields.base !== 'new-agent' && fields.base !== 'fork') invalid('A derived action base is new-agent or fork.')
  const instruction = typeof fields.instruction === 'string' ? fields.instruction : ''
  if (!instruction.trim() || instruction.length > AGENT_DERIVED_ACTION_LIMITS.instruction || instruction.includes('\0')) invalid(`A derived action needs an instruction of up to ${AGENT_DERIVED_ACTION_LIMITS.instruction} characters.`)
  const { executorId, allowedExecutorIds, skipDerivePage } = fields
  const capabilities = customCapabilities({ base: fields.base })
  if (!capabilities.configurableExecutors && [executorId, allowedExecutorIds, skipDerivePage].some(value => value !== undefined))
    invalid('A fork continues the same Provider and requires an explicit destination.')
  if (Object.hasOwn(fields, 'executorId') && !isExecutorId(executorId)) invalid('The default Agent must be an exact configured Executor ID.')
  if (Object.hasOwn(fields, 'allowedExecutorIds') &&
    (!Array.isArray(allowedExecutorIds) || !allowedExecutorIds.length || !allowedExecutorIds.every(isExecutorId) || new Set(allowedExecutorIds).size !== allowedExecutorIds.length))
    invalid('Select at least one exact Executor ID, each once, or allow all Executors.')
  if (typeof executorId === 'string' && Array.isArray(allowedExecutorIds)) requireAgentDerivedExecutor({ allowedExecutorIds }, executorId)
  if (Object.hasOwn(fields, 'skipDerivePage') && typeof skipDerivePage !== 'boolean') invalid('Skip Derive page must be a boolean.')
  if (skipDerivePage && executorId === undefined) invalid('Choose a default Executor before skipping the Derive page.')
  let sourceCount: AgentDerivedActionSourceCount | undefined
  if (Object.hasOwn(fields, 'sourceCount')) {
    const requested = fields.sourceCount
    if (requested !== 'single' && requested !== 'multiple' && requested !== 'both') invalid('Choose single, multiple or both for the source Agent count.')
    if (!capabilities.configurableSources && requested !== 'single') invalid('A fork needs exactly one source Agent.')
    sourceCount = requested
  }
  let inputConditions: AgentDeriveInputConditions | undefined
  if (Object.hasOwn(fields, 'inputConditions')) {
    if (!capabilities.configurableSources) invalid('A fork uses the original conversation and cannot set input conditions.')
    inputConditions = parseInputConditions(fields.inputConditions, sourceCount)
  }
  return { label, base: fields.base, instruction, ...(typeof executorId === 'string' ? { executorId } : {}),
    ...(Array.isArray(allowedExecutorIds) ? { allowedExecutorIds: [...allowedExecutorIds] } : {}), ...(skipDerivePage ? { skipDerivePage: true } : {}),
    ...(sourceCount === undefined ? {} : { sourceCount }), ...(inputConditions ? { inputConditions } : {}) }
}

export function parseAgentDerivedActionId(value: unknown): string {
  if (typeof value !== 'string' || !ID.test(value)) invalid('A derived action ID uses up to 64 lowercase letters, digits or hyphens.')
  if (BUILT_IN_IDS.has(value)) throw new AgentMuxError(`“${value}” is an official derived action and is read-only.`, 'SETTING_IDENTITY_IMMUTABLE')
  return value
}

export function parseAgentDerivedActionsConfig(value: unknown): AgentDerivedActionsConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Derived actions settings are invalid.')
  const config = value as Record<string, unknown>
  if (Object.keys(config).some(key => key !== 'actions' && key !== 'hidden' && key !== 'handoffDefaults'))
    invalid('Derived actions settings accept only actions, hidden and handoffDefaults.')
  const result: AgentDerivedActionsConfig = {}
  if (Object.hasOwn(config, 'actions')) {
    if (!Array.isArray(config.actions) || config.actions.length > AGENT_DERIVED_ACTION_LIMITS.actions) invalid(`Keep up to ${AGENT_DERIVED_ACTION_LIMITS.actions} derived actions.`)
    const seen = new Set<string>()
    result.actions = config.actions.map(entry => {
      const record = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : invalid('A derived action is invalid.')
      const { id: rawId, ...fields } = record
      const id = parseAgentDerivedActionId(rawId)
      if (seen.has(id)) invalid(`Derived action “${id}” appears twice.`)
      seen.add(id)
      return { id, ...parseAgentDerivedActionFields(fields) }
    })
  }
  if (Object.hasOwn(config, 'hidden')) {
    if (!Array.isArray(config.hidden) || config.hidden.some(id => !isAgentBuiltInDerivedActionId(id)) || new Set(config.hidden).size !== config.hidden.length) invalid('Only official derived actions can be hidden, each once.')
    result.hidden = config.hidden as AgentBuiltInDerivedActionId[]
  }
  if (Object.hasOwn(config, 'handoffDefaults')) {
    if (!config.handoffDefaults || typeof config.handoffDefaults !== 'object' || Array.isArray(config.handoffDefaults))
      invalid('Derived action handoff defaults must be keyed by the action ID.')
    const defaults: NonNullable<AgentDerivedActionsConfig['handoffDefaults']> = {}
    for (const [id, value] of Object.entries(config.handoffDefaults)) {
      if (!isAgentBuiltInDerivedActionId(id) || !agentDeriveHandoffChoices(id).length)
        invalid('Only actions that offer handoff options can save handoff defaults.')
      const choices = parseAgentDeriveHandoffDefaults(id, value)
      if (choices.length) defaults[id] = choices
    }
    if (Object.keys(defaults).length) result.handoffDefaults = defaults
  }
  return result
}

export type AgentResolvedDerivedAction =
  | { kind: 'built-in'; id: AgentBuiltInDerivedActionId; label: string; description: string; sourceCount: 'single' }
  | { kind: 'custom'; action: AgentDerivedAction }

/** The saved-action list omits presets and hidden actions. */
export function resolveAgentDerivedActions(config: AgentDerivedActionsConfig | undefined): AgentResolvedDerivedAction[] {
  return resolveAgentDeriveCatalog(config).flatMap((item): AgentResolvedDerivedAction[] => {
    if (item.hidden || item.kind === 'preset') return []
    if (item.kind === 'custom') return [{ kind: item.kind, action: item.action }]
    return [{ kind: item.kind, id: item.id, label: item.label, description: item.description, sourceCount: 'single' }]
  })
}

/** Host names belong to the initiating Core. A remote recipient only shares its own local namespace. */
export function composeAgentDerivedAction(action: Pick<AgentDerivedAction, 'instruction'>, source: AgentTakeoverContextSource,
  recipientHostId = source.hostId): string {
  const readHost = source.hostId && source.hostId === recipientHostId ? 'local'
    : recipientHostId === 'local' ? source.hostId ?? null : null
  return composeAgentPrompt(action.instruction, agentSourceContextNote(source, readHost)).text
}

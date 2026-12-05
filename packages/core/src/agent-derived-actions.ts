import { composeAgentPrompt } from './agent-outbound-message.js'
import { AgentMuxError } from './errors.js'
import { agentSourceContextNote, type AgentTakeoverContextSource } from './agent-takeover-context.js'
export { agentCreationParent, type AgentMuxAgentParent, type AgentMuxAgentDerivation } from './agent-child-relation.js'

/**
 * A derived action gives one recipient work from the selected original Agents.
 * `new-agent` asks the recipient to read that context; `fork` continues one Provider conversation.
 * Pass on experience is a fixed review flow with its own owner.
 */
export type AgentDerivedActionBase = 'new-agent' | 'fork'
export type AgentDerivedActionSourceCount = 'single' | 'multiple' | 'both'
export const AGENT_BUILT_IN_DERIVED_ACTIONS = [
  { id: 'take-over', label: 'Take over', base: 'takeover', sourceCount: 'single', description: 'Choose a new or existing Agent to read the original work and continue it.' },
  { id: 'fork', label: 'Fork current conversation', base: 'fork', sourceCount: 'single', description: 'The same Provider continues a copy of the current conversation.' },
  { id: 'pass-on-experience', label: 'Pass on experience', base: 'learning', sourceCount: 'single', description: 'Review what this work taught, then hand it to a Mote or Topic.' }
] as const
export type AgentBuiltInDerivedActionId = typeof AGENT_BUILT_IN_DERIVED_ACTIONS[number]['id']

/** Presentation order and settings eligibility. Execution remains with the owner of each effect. */
export const AGENT_DERIVE_HANDOFF_CHOICES = [
  { id: 'transfer-automation', label: 'Transfer Automation' },
  { id: 'close-original', label: 'Close original session after handoff' }
] as const
export type AgentDeriveHandoffChoiceId = typeof AGENT_DERIVE_HANDOFF_CHOICES[number]['id']
const HANDOFF_CHOICES: Partial<Record<AgentBuiltInDerivedActionId, readonly AgentDeriveHandoffChoiceId[]>> = {
  'take-over': ['transfer-automation', 'close-original']
}
export function agentDeriveHandoffChoices(actionId: AgentBuiltInDerivedActionId) {
  const supported = HANDOFF_CHOICES[actionId]
  return AGENT_DERIVE_HANDOFF_CHOICES.filter(choice => supported?.includes(choice.id))
}

export function parseAgentDeriveHandoffDefaults(actionId: AgentBuiltInDerivedActionId, value: unknown): AgentDeriveHandoffChoiceId[] {
  const choices = agentDeriveHandoffChoices(actionId).map(choice => choice.id)
  if (!Array.isArray(value) || value.some(id => !choices.includes(id)) || new Set(value).size !== value.length)
    invalid('Choose only the handoff options supported by this action, each once.')
  return choices.filter(id => value.includes(id))
}

/** A user-authored action. Its instruction belongs to the action, not to the composer Prompt library. */
export type AgentDerivedAction = { id: string; label: string; base: AgentDerivedActionBase; instruction: string; sourceCount?: AgentDerivedActionSourceCount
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

/** Existing actions with no saved scope apply to a single original Agent. */
export function supportsAgentDerivedActionSources(action: Pick<AgentDerivedAction, 'base' | 'sourceCount'>, count: number): boolean {
  if (!Number.isSafeInteger(count) || count < 1) return false
  if (action.base === 'fork') return count === 1
  const scope = action.sourceCount ?? 'single'
  return scope === 'both' || (count === 1 ? scope === 'single' : scope === 'multiple')
}

/** A source is an execution identity. Presentation and selection belong to the caller. */
export type AgentDeriveSource = { hostId: string; agentSessionId: string }
export type AgentDeriveTargetKind = 'new-agent' | 'existing-agent' | 'mote'

/** The saved base controls how to create a conversation, independently of the recipient.
 * Native forks and experience review own their own selection and confirmation flows. */
export function agentDeriveTargets(action: AgentBuiltInDerivedActionId | 'task' | Pick<AgentDerivedAction, 'base' | 'sourceCount'>,
  sourceCount: number): readonly AgentDeriveTargetKind[] {
  if (!Number.isSafeInteger(sourceCount) || sourceCount < 1) return []
  if (action === 'take-over') return sourceCount === 1 ? ['new-agent', 'existing-agent'] : []
  if (action !== 'task' && (typeof action === 'string' || action.base === 'fork' || !supportsAgentDerivedActionSources(action, sourceCount))) return []
  return ['new-agent', 'existing-agent', 'mote']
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
  if (Object.keys(fields).some(key => !['label', 'base', 'instruction', 'executorId', 'sourceCount', 'allowedExecutorIds', 'skipDerivePage'].includes(key)))
    invalid('A derived action accepts label, base, instruction, executorId, sourceCount, allowedExecutorIds and skipDerivePage.')
  const label = typeof fields.label === 'string' ? fields.label.trim() : ''
  if (!label || label.length > AGENT_DERIVED_ACTION_LIMITS.label || /[\0\r\n]/u.test(label)) invalid(`A derived action needs a one-line name of up to ${AGENT_DERIVED_ACTION_LIMITS.label} characters.`)
  if (fields.base !== 'new-agent' && fields.base !== 'fork') invalid('A derived action base is new-agent or fork.')
  const instruction = typeof fields.instruction === 'string' ? fields.instruction : ''
  if (!instruction.trim() || instruction.length > AGENT_DERIVED_ACTION_LIMITS.instruction || instruction.includes('\0')) invalid(`A derived action needs an instruction of up to ${AGENT_DERIVED_ACTION_LIMITS.instruction} characters.`)
  const { executorId, allowedExecutorIds, skipDerivePage } = fields
  if (fields.base === 'fork' && [executorId, allowedExecutorIds, skipDerivePage].some(value => value !== undefined))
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
    if (fields.base === 'fork' && requested !== 'single') invalid('A fork needs exactly one source Agent.')
    sourceCount = requested
  }
  return { label, base: fields.base, instruction, ...(typeof executorId === 'string' ? { executorId } : {}),
    ...(Array.isArray(allowedExecutorIds) ? { allowedExecutorIds: [...allowedExecutorIds] } : {}), ...(skipDerivePage ? { skipDerivePage: true } : {}),
    ...(sourceCount === undefined ? {} : { sourceCount }) }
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

/** Menus, Settings and the CLI read this one order: visible official actions, then the user's own. */
export function resolveAgentDerivedActions(config: AgentDerivedActionsConfig | undefined): AgentResolvedDerivedAction[] {
  const hidden = new Set<string>(config?.hidden ?? [])
  return [
    ...AGENT_BUILT_IN_DERIVED_ACTIONS.filter(action => !hidden.has(action.id)).map(({ id, label, description, sourceCount }) => ({ kind: 'built-in' as const, id, label, description, sourceCount })),
    ...(config?.actions ?? []).map(action => ({ kind: 'custom' as const, action }))
  ]
}

export function composeAgentDerivedAction(action: Pick<AgentDerivedAction, 'instruction'>, source: AgentTakeoverContextSource): string {
  return composeAgentPrompt(action.instruction, agentSourceContextNote(source, 'local')).text
}

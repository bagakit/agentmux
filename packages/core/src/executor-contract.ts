import type { AgentExecutorConfig, AgentProviderId } from './types.js'
import type { LaunchOption } from './agent-launch-option.js'
import { parseProviderLaunchOptions } from './public-rpc-provider-catalog.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { parseAgentExecutorRotationSummary, type AgentExecutorRotationSummary } from './executor-configuration.js'

/** Executable observation only, not Provider or split-execution qualification.
 * Unknown/failed checks never mean missing; missing does not mean every path is absent. */
const AGENTMUX_EXECUTOR_AVAILABILITIES = ['unknown', 'check-failed', 'missing', 'available'] as const
export type AgentMuxExecutorAvailability = typeof AGENTMUX_EXECUTOR_AVAILABILITIES[number]
export function isAgentMuxExecutorAvailability(value: unknown): value is AgentMuxExecutorAvailability {
  return (AGENTMUX_EXECUTOR_AVAILABILITIES as readonly unknown[]).includes(value)
}

/** Outpost discovery reads the registered Provider's frontend adapter declaration. */
export function outpostInventoryView(value: unknown): { view?: 'outpost' } {
  if (value === undefined) return {}
  if (value !== 'outpost') throw new AgentMuxError('Unknown Executor inventory view.', 'INVALID_CONTROL_REQUEST')
  return { view: value }
}

/** Safe launch metadata. Executor environment and arguments stay with the executing Host. */
export type AgentMuxHostExecutorDescriptor = {
  executorId: string
  label: string
  providerId: AgentProviderId
  command: string
  source: 'provider-default' | 'configured' | 'registered'
  /** Configuration digest used by original Session creation/recovery. */
  configRevision: string
  /** Exact registered publication witness; absent for defaults or unavailable metadata. */
  registrationRevision?: string
  terminalOnly?: true
  rotation?: AgentExecutorRotationSummary
  /** Present for an explicitly selected Executor, from its own Provider. Absence is unconfirmed. */
  launchOptions?: LaunchOption[]
  /** Actual target creation handler contract, not executable/Provider qualification. */
  creationContract?: { ordinaryLaunch: 1 }
  /** Declared frontend adapter only. Native qualification and permission belong to Launch. */
  outpostAgent?: boolean
  availability: AgentMuxExecutorAvailability
  /** Absolute executable selected on this Host, present only after a successful check. */
  executable?: string
  cause?: { code: string; message: string }
}

export type AgentMuxHostExecutorInventory = {
  runtimeId: string
  executors: AgentMuxHostExecutorDescriptor[]
}

function invalidInventory(): never { throw new AgentMuxError('Executor metadata does not match its original owner.', 'CONTROL_PROTOCOL_ERROR') }
/** The same safe descriptor codec serves Settings and route readers. */
export function parseHostExecutorDescriptor(value: unknown): AgentMuxHostExecutorDescriptor {
  const d = rpcRecord(value, ['executorId', 'label', 'providerId', 'command', 'source', 'configRevision', 'registrationRevision', 'terminalOnly', 'rotation', 'launchOptions', 'creationContract', 'outpostAgent', 'availability', 'executable', 'cause'], 'CONTROL_PROTOCOL_ERROR')
  if (d.outpostAgent !== undefined && typeof d.outpostAgent !== 'boolean') invalidInventory()
  if (d.terminalOnly !== undefined && d.terminalOnly !== true) invalidInventory()
  if (Object.hasOwn(d, 'rotation')) {
    try { parseAgentExecutorRotationSummary(d.rotation) } catch { invalidInventory() }
  }
  for (const key of ['executorId', 'label', 'providerId', 'command', 'configRevision']) if (typeof d[key] !== 'string' || !d[key] || /[\0\r\n]/u.test(d[key])) invalidInventory()
  if (!['registered', 'configured', 'provider-default'].includes(d.source as string) || !isAgentMuxExecutorAvailability(d.availability)) invalidInventory()
  if (d.registrationRevision !== undefined && (d.source !== 'registered' || typeof d.registrationRevision !== 'string' || !d.registrationRevision || /[\0\r\n]/u.test(d.registrationRevision))) invalidInventory()
  if (d.executable !== undefined && (typeof d.executable !== 'string' || !d.executable.startsWith('/') || /[\0\r\n]/u.test(d.executable))) invalidInventory()
  if (d.availability === 'available' && (!d.executable || d.cause !== undefined) || d.availability === 'check-failed' && d.cause === undefined) invalidInventory()
  if (d.cause !== undefined) {
    const cause = rpcRecord(d.cause, ['code', 'message'], 'CONTROL_PROTOCOL_ERROR')
    if (typeof cause.code !== 'string' || !cause.code || typeof cause.message !== 'string') invalidInventory()
  }
  if (d.launchOptions !== undefined) parseProviderLaunchOptions(d.launchOptions)
  if (d.creationContract !== undefined && rpcRecord(d.creationContract, ['ordinaryLaunch'], 'CONTROL_PROTOCOL_ERROR').ordinaryLaunch !== 1) invalidInventory()
  return d as AgentMuxHostExecutorDescriptor
}

export function executorLaunchOptions(options: readonly LaunchOption[], terminalOnly?: true): LaunchOption[] {
  if (!terminalOnly) return [...options]
  return options.flatMap(option => {
    if (option.id !== 'interaction') return [option]
    const choices = option.choices.filter(choice => isTerminalInteraction(choice.id))
    return choices.some(choice => choice.id !== 'terminal') ? [{ ...option, choices }] : []
  })
}

/** Reserved Interaction IDs for Terminal variants in the original launch choice wire. */
function isTerminalInteraction(id: string): boolean {
  return id === 'terminal' || id.startsWith('terminal-')
}

export function executorAllowsInteraction(options: readonly LaunchOption[], interaction?: string, terminalOnly?: true): boolean {
  return !terminalOnly || interaction === undefined || interaction === 'terminal' ||
    isTerminalInteraction(interaction) && options.some(option => option.id === 'interaction' && option.choices.some(choice => choice.id === interaction))
}
export function parseHostExecutorInventory(value: unknown): AgentMuxHostExecutorInventory {
  const p = rpcRecord(value, ['runtimeId', 'executors'], 'CONTROL_PROTOCOL_ERROR')
  if (typeof p.runtimeId !== 'string' || !p.runtimeId || /[\0\r\n]/u.test(p.runtimeId) || !Array.isArray(p.executors)) invalidInventory()
  const executors = p.executors.map(parseHostExecutorDescriptor)
  if (new Set(executors.map(item => item.executorId)).size !== executors.length) invalidInventory()
  return { runtimeId: p.runtimeId, executors }
}

export type AgentMuxHostExecutorConfigureInput = {
  executorId: string
  config: AgentExecutorConfig
  expectedRevision?: string
}

export type AgentMuxHostExecutorConfiguration = {
  runtimeId: string
  executor: AgentMuxHostExecutorDescriptor
}

/** Host-internal resolved invocation. Never project this configuration to a client. */
export type AgentMuxResolvedHostExecutor = {
  config: AgentExecutorConfig
  descriptor: AgentMuxHostExecutorDescriptor
}

export type AgentMuxHostExecutorRemoveInput = { executorId: string; expectedRegistrationRevision: string }
export type AgentMuxHostExecutorRemoval = {
  runtimeId: string
  executorId: string
  removedRegistration: true
  registrationRevision: string
  /** A removed override can expose the original Provider default with the same ID. */
  effectiveExecutor: AgentMuxHostExecutorDescriptor | null
}

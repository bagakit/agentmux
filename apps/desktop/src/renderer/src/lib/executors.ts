import type { AgentMuxHostExecutorDescriptor } from '@agentmux/core/executor-contract'
import { split } from 'shlex'
import type { AppConfig } from '../../../shared/contracts'
import type { ExecutorDetectionState, HostExecutorInventoryState } from '../store'
import { currentExecutorDetection, executorDetectionKey, launchDetection, type ExecutorDetectionPresentation } from './executor-detection'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'

export type ConfiguredExecutor = AppConfig['executors'][string] & { id: string }
export type ExecutorChoice = Pick<ConfiguredExecutor, 'id' | 'label' | 'providerId' | 'command'> & {
  source?: import('@agentmux/core/executor-contract').AgentMuxHostExecutorDescriptor['source']
  terminalOnly?: true
  executorRevision?: string
  checkAtLaunch?: true
  detection?: ExecutorDetectionPresentation | undefined
}
export function hostExecutorInventoryMatches(inventory: HostExecutorInventoryState | undefined, host: AppConfig['hosts'][number] | undefined): inventory is HostExecutorInventoryState {
  return Boolean(inventory && sameHostConnectionConfiguration(inventory.input, host))
}

/** The Host resolves command and PATH overrides after selecting a profile at launch. */
export function hostChecksExecutorAtLaunch(item: AgentMuxHostExecutorDescriptor): boolean {
  return !!item.rotation && item.availability === 'unknown' && !item.cause
}

export function hostExecutorChoice(item: AgentMuxHostExecutorDescriptor): ExecutorChoice {
  const { executorId: id, label, providerId, command, configRevision: executorRevision, source, terminalOnly, availability, cause } = item
  return { id, label, providerId, command, source, executorRevision, ...(terminalOnly ? { terminalOnly } : {}),
    ...(hostChecksExecutorAtLaunch(item) ? { checkAtLaunch: true as const } : {}),
    detection: launchDetection({ state: availability === 'available' ? 'ready' : availability === 'missing' ? 'missing' : availability === 'check-failed' ? 'error' : 'idle',
      ...(cause ? { cause, detail: `${cause.code}: ${cause.message}` } : {}) }, !!item.rotation) }
}

export function executorNeedsAvailabilityRetry(executor: ExecutorChoice): boolean {
  const state = executor.detection?.state
  if (state === 'idle' && executor.checkAtLaunch) return false
  return state !== 'ready' && state !== 'missing' && state !== 'base-missing'
}

/** One choice projection. Remote launch metadata always belongs to that target Host. */
export function executorsForHost(config: AppConfig | null | undefined, hostId: string | undefined,
  detections: Record<string, ExecutorDetectionState>, inventory: HostExecutorInventoryState | undefined, source?: 'host'): ExecutorChoice[] {
  const host = config?.hosts.find(item => item.id === hostId)
  if (!host) return []
  if (host.kind === 'local' && source !== 'host') return configuredExecutors(config).map(({ id, label, providerId, command, env, terminalOnly, rotation }) => ({ id, label, providerId, command,
    ...(terminalOnly ? { terminalOnly } : {}),
    detection: launchDetection(currentExecutorDetection(detections[executorDetectionKey(host.id, id)], id, { providerId, command, env }, host), !!rotation) }))
  if (!hostExecutorInventoryMatches(inventory, host)) return []
  return (inventory.result?.executors ?? []).map(item => {
    const choice = hostExecutorChoice(item)
    return { ...choice, detection: {
      ...choice.detection,
      state: inventory.state === 'error' ? 'error' : inventory.state === 'checking' ? 'checking' : choice.detection!.state,
      input: { executorId: item.executorId, providerId: item.providerId, command: item.command, host },
      ...(item.availability === 'missing' ? { result: {
        input: { executorId: item.executorId, providerId: item.providerId, command: item.command, host },
        executable: item.command, availability: 'missing' as const, ...(item.cause ? { cause: item.cause } : {})
      } } : {}),
      ...(inventory.detail || item.cause ? { detail: inventory.detail ?? `${item.cause!.code}: ${item.cause!.message}` } : {}),
      ...(inventory.observedAt === undefined ? {} : { observedAt: inventory.observedAt })
    } }
  })
}

/** One default for every new-Agent picker: the remembered choice while usable, then ready, then unconfirmed, in configured order. */
export function defaultExecutorChoice<T extends Pick<ExecutorChoice, 'id' | 'detection'>>(choices: readonly T[], preferredId?: string): T | undefined {
  const usable = (item: T) => item.detection?.state !== 'missing'
  return choices.find(item => item.id === preferredId && usable(item)) ??
    choices.find(item => item.detection?.state === 'ready') ?? choices.find(usable)
}

export function configuredExecutors(config: AppConfig | null | undefined): ConfiguredExecutor[] {
  return Object.entries(config?.executors ?? {}).map(([id, executor]) => ({ id, ...executor }))
}

export function parseExecutorArgs(text: string): string[] { return split(text) }

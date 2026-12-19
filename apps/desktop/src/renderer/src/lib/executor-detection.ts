import { executorEnvironmentRevision } from '../../../shared/executor-probe-context'
import type { AgentExecutorConfig, ExecutorDetectionInput, HostConfig } from '../../../shared/contracts'
import type { ExecutorDetectionState } from '../store'

type ExecutableInput = Pick<AgentExecutorConfig, 'providerId' | 'command'> & Partial<Pick<AgentExecutorConfig, 'env'>>
/** Safe original Host observations also arrive without a viewer-owned probe input. */
export type ExecutorDetectionPresentation = Omit<ExecutorDetectionState, 'state'> & {
  state: ExecutorDetectionState['state'] | 'base-missing'
  cause?: { code: string; message: string }
}

/** A base executable check cannot rule out launch profiles. Qualification belongs to Core. */
export function launchDetection(check: ExecutorDetectionPresentation | undefined, hasProfiles: boolean): ExecutorDetectionPresentation | undefined {
  return hasProfiles && check?.state === 'missing' ? { ...check, state: 'base-missing' } : check
}
export function executorDetectionKey(hostId: string, executorId: string): string {
  return `${hostId}\0${executorId}`
}

/** Only fields used by this executable check participate; launch options and labels do not. */
export function executorDetectionMatches(
  input: ExecutorDetectionInput | undefined,
  executorId: string,
  executor: ExecutableInput | undefined,
  host: HostConfig | undefined
): boolean {
  if (!input || !executor || !host || input.executorId !== executorId || input.providerId !== executor.providerId ||
    input.command !== executor.command || (input.environmentRevision ?? executorEnvironmentRevision()) !== executorEnvironmentRevision(executor.env) || input.host.id !== host.id || input.host.kind !== host.kind) return false
  if (input.host.kind === 'local' && host.kind === 'local') return true
  return input.host.kind === 'ssh' && host.kind === 'ssh' && input.host.hostname === host.hostname &&
    input.host.user === host.user && input.host.port === host.port && input.host.identityFile === host.identityFile
}

/** A previous check cannot decorate another command or connection just because its ID survived. */
export function currentExecutorDetection(
  check: ExecutorDetectionState | undefined,
  executorId: string,
  executor: ExecutableInput | undefined,
  host: HostConfig | undefined
): ExecutorDetectionState | undefined {
  return executorDetectionMatches(check?.input, executorId, executor, host) ? check : undefined
}

export function missingExecutableLabel(cause?: { code: string }): string {
  return cause && cause.code !== 'EXECUTABLE_NOT_FOUND' ? 'Not available' : 'Not found'
}

export function executorDetectionLabel(check: ExecutorDetectionPresentation | undefined): string {
  switch (check?.state) {
    case 'ready': return 'Available'
    case 'checking': return 'Checking'
    case 'error': return 'Check failed'
    case 'base-missing': return 'Base executable unavailable'
    case 'missing': return missingExecutableLabel(check.cause ?? (check.result?.availability === 'missing' ? check.result.cause : undefined))
    default: return 'Not checked'
  }
}

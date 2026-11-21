import type { HostConfig } from '../../../shared/contracts'
import type { ConnectionFailure } from '@agentmux/core/remote-transport-observation'

export function hostTransportLabel(host: HostConfig): string {
  return host.kind === 'local' ? 'Local' : host.transport === 'tailcat' ? 'Tailcat' : host.transport === 'ssh-tailcat' ? 'SSH + Tailcat' : 'SSH'
}

/** Tailcat addresses carry credentials and never belong in a route summary. */
export function hostConnectionSummary(host: HostConfig): string {
  if (host.kind === 'local') return 'Local machine'
  if (host.transport === 'tailcat') return 'Tailcat · private address'
  return `${host.user ? `${host.user}@` : ''}${host.hostname || 'Hostname required'}${host.port ? `:${host.port}` : ''}${host.transport === 'ssh-tailcat' ? ' · Tailcat backup' : ''}`
}
const connectionPhaseLabels = {
  transport: 'Connection',
  identity: 'Runtime identity',
  'workface-access': 'Workface access',
  subscription: 'Workface subscription',
  'initial-state': 'Initial workface state',
} satisfies Record<ConnectionFailure<number>['phase'], string>

export function connectionFailureLabel(failure: ConnectionFailure<number | string>) {
  return connectionPhaseLabels[failure.phase] + (failure.outcome === 'failed' ? ' failed' : ' unconfirmed')
}

import type { RuntimeEndpointWarning } from '../../../shared/contracts'
import type { TerminalSessionSnapshot } from '../../../shared/contracts'
import type { AgentMuxEvidence, AgentMuxNativeService } from '@agentmux/core'
import type { ServiceNoticeItem } from './use-service-notices'

export const RUNTIME_ENDPOINT_INBOX = 'global:runtime-endpoints'
type Endpoint = Pick<RuntimeEndpointWarning, 'hostId' | 'step'>
const endpointId = ({ hostId, step }: Endpoint) => JSON.stringify([hostId, step])

export function sameEndpointCause(left: RuntimeEndpointWarning, right: RuntimeEndpointWarning): boolean {
  return left.step === right.step && left.code === right.code && left.evidence?.run?.runId === right.evidence?.run?.runId
}

type EndpointProjection = {
  runtimeEndpointWarnings: RuntimeEndpointWarning[] | undefined
  noticeReadReceipts: Record<string, Record<string, string>>
}

/** A successful scoped read settles its original issue even if React never renders the intermediate clear. */
export function endpointProjection(state: EndpointProjection, runtimeEndpointWarnings: RuntimeEndpointWarning[] | undefined,
  confirmed: readonly Endpoint[] = [], observedHost?: (hostId: string) => boolean): EndpointProjection {
  const { noticeReadReceipts } = state
  const prior = noticeReadReceipts[RUNTIME_ENDPOINT_INBOX]
  if (!prior) return { runtimeEndpointWarnings, noticeReadReceipts }
  let retained = prior
  function settle(key: string) {
    if (!Object.hasOwn(retained, key)) return
    if (retained === prior) retained = { ...prior }
    delete retained[key]
  }
  for (const endpoint of confirmed) settle(endpointId(endpoint))
  // Only previously visible owners can be removed by a replacement. Absence after an unknown cut proves nothing.
  const previous = state.runtimeEndpointWarnings
  if (previous?.length && runtimeEndpointWarnings && previous !== runtimeEndpointWarnings) {
    const current = new Map(runtimeEndpointWarnings.map(warning => [endpointId(warning), warning]))
    for (const issue of previous) {
      if (observedHost && !observedHost(issue.hostId)) continue
      const key = endpointId(issue), next = current.get(key)
      if (!next || !sameEndpointCause(issue, next)) settle(key)
    }
  }
  if (retained === prior) return { runtimeEndpointWarnings, noticeReadReceipts }
  const next = { ...noticeReadReceipts }
  if (Object.keys(retained).length) next[RUNTIME_ENDPOINT_INBOX] = retained
  else delete next[RUNTIME_ENDPOINT_INBOX]
  return { runtimeEndpointWarnings, noticeReadReceipts: next }
}

/** Copy follows the endpoint's original facts; a failed handshake cannot declare an Agent dead. */
export function runtimeEndpointNotice(warning: RuntimeEndpointWarning, label: string,
  openHost: (hostId: string) => void): ServiceNoticeItem {
  const upgrade = warning.code === 'REMOTE_CORE_UPGRADE_REQUIRED'
  const connected = warning.availability === 'connected'
  const observation = warning.scope === 'observation'
  const connection = warning.observationOrigin !== undefined
  const observed = warning.evidence ? ` Observed ${new Date(warning.evidence.observedAt).toLocaleTimeString()} by ${warning.evidence.source}.` : ''
  return {
    id: endpointId(warning),
    ...(warning.evidence?.run ? { occurrence: warning.evidence.run.runId } : {}),
    cause: JSON.stringify([warning.step, warning.code]),
    notice: { kind: 'indeterminate', notice: {
      step: `${label}: ${warning.step}`,
      mode: `${warning.code}: ${warning.message}${observed}`,
      restore: warning.recovery
    } },
    summary: {
      step: observation ? warning.step : upgrade ? 'Remote service needs an update' : connected ? 'Connection settings need attention' : 'Connection could not be verified',
      mode: connection ? `${warning.message} This connection observation does not confirm Run availability or pending operation receipts.${observed}` :
        observation ? 'This observation could not be completed. It does not determine whether this Host’s Agents are running.' :
        upgrade ? 'This service uses an older Core interface. The connection has not been restored.' :
        connected ? 'The Runtime is connected. A settings step could not be completed.' :
          'AgentMux could not verify this connection. Its Agents’ running state is unconfirmed.',
      restore: observation ? warning.recovery : upgrade ? 'Open this connection’s settings to check whether the service can be safely upgraded.' :
        'Review this connection’s settings and test it again.'
    },
    action: { label: 'Connection settings', run: () => openHost(warning.hostId) }
  }
}

/** The Region consumes its original Host's observation, not a second health detector. */
export function terminalConnectionNotices(session: TerminalSessionSnapshot, warnings: readonly RuntimeEndpointWarning[],
  service: AgentMuxNativeService | null, evidence: AgentMuxEvidence | null): ServiceNoticeItem[] {
  return warnings.filter(warning => warning.hostId === session.control.hostId && warning.observationOrigin !== undefined)
    .map(warning => ({
      id: JSON.stringify(['connection', warning.hostId, warning.observationOrigin?.boundary ?? null]),
      cause: JSON.stringify([warning.observationOrigin, warning.code, warning.availability]),
      notice: { kind: 'indeterminate', notice: {
        step: warning.step,
        mode: `${warning.code}: ${warning.message} Host ${session.control.hostId}, Run ${session.control.run.runId}. The Run was last observed ${session.processState}; current availability and input delivery are unconfirmed. ${service ? `Last Native service: owner ${service.owner.type}, output ${service.output.type}, input ${service.input.phase.type}, revision ${service.revision}.` : 'Last Native service is unknown.'} ${evidence ? `Confirmed ${new Date(evidence.observedAt).toLocaleTimeString()} by ${evidence.source}.` : 'Native service confirmation time is unknown.'} ${warning.evidence ? `Connection observation ${new Date(warning.evidence.observedAt).toLocaleTimeString()} by ${warning.evidence.source}.` : ''}`,
        restore: warning.recovery
      } }
    }))
}

import type { AgentMuxMessageTarget } from './control.js'
import type { AgentMuxRuntimeFence } from './hosted-client-contract.js'
import type { AgentMuxRpcClient } from './public-rpc-client.js'
import { hostedInvocationRequest, decodeHostedValue } from './hosted-value.js'
import { parseHostRouteIdentity } from './host-route.js'
import { AgentMuxError } from './errors.js'

export type AgentMessageSpatialTarget = Extract<AgentMuxMessageTarget, { kind: 'region' | 'tab' }>

/** An observed display binding. Only the original Space can confirm these members. */
export type AgentMessageProjection = {
  hostId: string
  fence: AgentMuxRuntimeFence
  spaceId: string
  zoneId: string
  workspaceId: string
  tabId: string
  regions: { regionId: string; displayRegionId: string; agentSessionId: string | null; runId: string | null }[]
}

export type AgentMessageProjectionPort = {
  /** Undefined selects ordinary local presentation. An unavailable projection must fail closed. */
  read(target: AgentMessageSpatialTarget, signal?: AbortSignal): Promise<AgentMessageProjection | undefined>
  connect(hostId: string, runtimeId: string, signal?: AbortSignal): Promise<{
    rpc: Pick<AgentMuxRpcClient, 'call'>; fence: AgentMuxRuntimeFence
  }>
}

function stale(): never {
  throw new AgentMuxError('The mounted member or its original Run changed. Refresh the original Space and check the exact Tab or Region before sending.', 'MESSAGE_RECIPIENT_MISMATCH')
}

/** The original Space, not its client projection, confirms the exact occurrences. */
export async function resolveProjectionMembership(port: AgentMessageProjectionPort, kind: AgentMessageSpatialTarget['kind'],
  projection: AgentMessageProjection, signal?: AbortSignal) {
  const { hostId, fence, spaceId, zoneId, workspaceId, tabId, regions } = projection
  if (!regions.length || kind === 'region' && regions.length !== 1) stale()
  const connection = await port.connect(hostId, fence.runtimeId, signal)
  if (connection.fence.runtimeId !== fence.runtimeId || connection.fence.ownerInstanceId !== fence.ownerInstanceId) stale()
  const options = { runtimeFence: fence, ...(signal ? { signal } : {}) }
  const { catalog } = await connection.rpc.call('space.inspect', { target: { spaceId, zoneId, tabId,
    ...(kind === 'region' ? { regionId: regions[0]!.regionId } : {}) } }, options)
  const tab = catalog.tabs[0]
  if (catalog.tabs.length !== 1 || !tab || tab.tabId !== tabId || tab.zoneId !== zoneId || tab.workspaceId !== workspaceId ||
      !catalog.bindings.some(binding => binding.zoneId === zoneId && binding.spaceId === spaceId) ||
      !catalog.zones.some(zone => zone.zoneId === zoneId && zone.workspaceId === workspaceId) ||
      catalog.regions.length !== regions.length || kind === 'tab' && tab.regionIds.length !== regions.length) stale()
  const expected = new Map(regions.map(region => [region.regionId, region]))
  const members = new Set(tab.regionIds)
  for (const region of catalog.regions) {
    const observed = expected.get(region.regionId)
    if (!observed || !members.has(region.regionId) || region.tabId !== tabId || observed.agentSessionId !== region.agentSessionId ||
        observed.runId !== region.runId) stale()
    expected.delete(region.regionId)
  }
  if (expected.size) stale()
  return { connection, catalog }
}

export async function resolveProjectedMessage(port: AgentMessageProjectionPort, kind: AgentMessageSpatialTarget['kind'],
  projection: AgentMessageProjection, signal?: AbortSignal) {
  const { hostId, fence, regions } = projection
  const { connection, catalog } = await resolveProjectionMembership(port, kind, projection, signal)
  const displays = new Map(regions.map(region => [region.regionId, region.displayRegionId]))
  const candidates = new Map<string, { runId: string; regionIds: string[] }>()
  for (const region of catalog.regions) {
    if (region.kind !== 'agent') continue
    const { agentSessionId, runId, execution } = region
    if (!agentSessionId || !runId || !execution || region.association || execution.hostId !== 'local' ||
        execution.runtimeId !== undefined && execution.runtimeId !== fence.runtimeId) throw new AgentMuxError(
      'This member has no confirmed Source-local execution. Select its original execution Host and exact Session instead.', 'MESSAGE_RECIPIENT_MISMATCH')
    const candidate = candidates.get(agentSessionId) ?? { runId, regionIds: [] }
    if (candidate.runId !== runId) stale()
    candidate.regionIds.push(displays.get(region.regionId)!)
    candidates.set(agentSessionId, candidate)
  }
  if (!candidates.size) throw new AgentMuxError('Select an Agent Region on the mounted Space.', 'MESSAGE_TARGET_NOT_AGENT')
  if (candidates.size !== 1) throw Object.assign(new AgentMuxError('Select one mounted Agent with --to-region.', 'MESSAGE_TARGET_NOT_UNIQUE'),
    { candidates: Array.from(candidates, ([agentSessionId, { regionIds }]) => ({ agentSessionId, regionIds })) })
  const [agentSessionId, { runId }] = [...candidates][0]!
  return { hostId, runtimeId: fence.runtimeId, agentSessionId, expectedRun: { runId }, connection }
}

export async function projectedMessageAuthority(connection: Awaited<ReturnType<AgentMessageProjectionPort['connect']>>, signal?: AbortSignal) {
  const request = hostedInvocationRequest(connection.fence, { method: 'agentMessageAuthority', args: [] })
  const { value } = await connection.rpc.call('runtime.invoke', request,
    { runtimeFence: connection.fence, ...(signal ? { signal } : {}) })
  const authority = parseHostRouteIdentity(decodeHostedValue(value))
  if (authority.runtimeId !== connection.fence.runtimeId) stale()
  return authority
}

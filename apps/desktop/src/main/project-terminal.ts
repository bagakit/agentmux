import { AgentMuxError, readSpaceSnapshot, type AgentMuxRpcClient, type SpaceSnapshot } from '@agentmux/core'
import { connectHostedAgentMux, type AgentMuxHostedRpcPort } from '@agentmux/core/hosted'
import type { ProjectTerminalIntent, ProjectTerminalMember } from '../shared/project-terminal.js'

type Carrier = Pick<AgentMuxRpcClient, 'call' | 'subscribe'>

export async function projectTerminalClient(rpc: Carrier, runtimeId: string) {
  const port: AgentMuxHostedRpcPort = { call: rpc.call.bind(rpc), subscribe: rpc.subscribe.bind(rpc) }
  return await connectHostedAgentMux({ rpc: port, connectOnDemand: true, waitForReady: false,
    expectedRuntimeId: runtimeId, agentSessionIds: [] })
}

type Project = ProjectTerminalMember['target'] | ProjectTerminalIntent
export function terminalProject(snapshot: SpaceSnapshot, target: Project) {
  const { scope, reference } = snapshot
  const zone = scope.zones.find(row => row.zoneId === target.zoneId && row.workspaceId === target.workspaceId)
  if (reference.runtimeId !== target.reference.runtimeId || reference.spaceId !== target.reference.spaceId ||
      !zone || !scope.bindings.some(binding => binding.spaceId === reference.spaceId && binding.zoneId === zone.zoneId) ||
      !zone.directoryPath || zone.hostId !== 'local' || 'workspacePath' in target && zone.directoryPath !== target.workspacePath)
    throw new AgentMuxError('Reopen the project on its original device to confirm the Terminal directory. Your draft is kept.', 'SPACE_PARENT_MISMATCH')
  return zone.directoryPath
}

export function terminalMember(snapshot: SpaceSnapshot, target: Project) {
  const path = terminalProject(snapshot, target)
  const tab = snapshot.scope.tabs.find(t => t.tabId === target.tabId)
  const region = snapshot.scope.regions.find(r => r.regionId === target.regionId)
  if (!tab && !region && 'operationId' in target) return
  if (!tab || tab.zoneId !== target.zoneId || tab.workspaceId !== target.workspaceId || !tab.regionIds.includes(target.regionId) ||
      !region || region.kind !== 'terminal' || region.tabId !== tab.tabId || region.agentSessionId || !region.runId ||
      region.execution?.hostId !== 'local' || region.execution.cwd !== path ||
      region.execution.runtimeId && region.execution.runtimeId !== target.reference.runtimeId ||
      ('operationId' in target ? region.creationOperationId !== target.operationId : region.runId !== target.runId))
    throw new AgentMuxError('The original Terminal placement changed. Check that project and Run before opening it again.', 'SPACE_MEMBER_TARGET_MISMATCH')
  return { runId: region.runId, path }
}

/** Resume a lost acknowledgement by the same admission and placement. An unrelated
 * edit can conflict with the CAS but never launches a replacement shell. */
export async function openProjectTerminal(rpc: Carrier, intent: ProjectTerminalIntent, signal: AbortSignal) {
  const { reference, operationId, workspaceId, workspacePath, zoneId, tabId, regionId } = intent
  const snapshot = await readSpaceSnapshot(rpc, reference, { signal })
  const existing = terminalMember(snapshot, intent)
  if (existing) return { operationId, runId: existing.runId }
  const client = await projectTerminalClient(rpc, reference.runtimeId)
  try {
    signal.throwIfAborted()
    const run = await client.createTerminal({ workspacePath, createOperationId: operationId })
    if (run.kind !== 'terminal' || run.agentSessionId || !run.runId || run.workspacePath !== workspacePath)
      throw new AgentMuxError('The Shell response did not confirm its project. Keep the original request and check its result.', 'LAUNCH_RESULT_MISMATCH')
    await rpc.call('space.apply', { reference, expectedRevision: snapshot.revision, changes: {
      tabs: [{ tabId, zoneId, workspaceId, name: null, regionIds: [regionId] }],
      regions: [{ regionId, tabId, kind: 'terminal', agentSessionId: null, creationOperationId: operationId,
        runId: run.runId, execution: { hostId: 'local', runtimeId: reference.runtimeId, cwd: workspacePath } }]
    } }, { runtimeFence: { runtimeId: reference.runtimeId, ownerInstanceId: snapshot.source.ownerInstanceId } })
    return { operationId, runId: run.runId }
  } finally { await client.dispose() }
}

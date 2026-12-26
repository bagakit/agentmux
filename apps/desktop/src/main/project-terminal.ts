import { AgentMuxError, readSpaceSnapshot, type AgentMuxRuntimeFence, type MountedTerminalProposal, type SpaceSnapshot } from '@agentmux/core'
import { connectHostedAgentMux, type AgentMuxHostedClient, type AgentMuxHostedRpcPort } from '@agentmux/core/hosted'
import type { ProjectTerminalIntent, ProjectTerminalMember } from '../shared/project-terminal.js'
import type { MemberReadingTransport } from './space-member-conversation.js'

type Project = ProjectTerminalMember['target'] | ProjectTerminalIntent
type Anchor = Pick<MountedTerminalProposal['target'], 'regionId' | 'tabId' | 'runId' | 'agentSessionId'>
type Review = { program: string; expectedOwnerInstanceId: string; anchor: Anchor }

function confirmAnchor(snapshot: SpaceSnapshot, intent: ProjectTerminalIntent, anchor: Anchor) {
  const tab = snapshot.scope.tabs.find(t => t.tabId === anchor.tabId)
  const region = snapshot.scope.regions.find(r => r.regionId === anchor.regionId)
  if (!tab || tab.zoneId !== intent.zoneId || tab.workspaceId !== intent.workspaceId || !tab.regionIds.includes(anchor.regionId) ||
      !region || region.tabId !== anchor.tabId || region.agentSessionId !== anchor.agentSessionId || region.runId !== anchor.runId ||
      tab.tabId === intent.tabId || region.regionId === intent.regionId)
    throw new AgentMuxError('The approved project member changed. Check the original Terminal request.', 'SPACE_MEMBER_TARGET_MISMATCH')
}

function terminalProject(snapshot: SpaceSnapshot, target: Project) {
  const { scope, reference } = snapshot
  const zone = scope.zones.find(row => row.zoneId === target.zoneId && row.workspaceId === target.workspaceId)
  if (reference.runtimeId !== target.reference.runtimeId || reference.spaceId !== target.reference.spaceId ||
      !zone || !scope.bindings.some(binding => binding.spaceId === reference.spaceId && binding.zoneId === zone.zoneId) ||
      !zone.directoryPath || zone.hostId !== 'local' || 'workspacePath' in target && zone.directoryPath !== target.workspacePath)
    throw new AgentMuxError('Reopen the project on its original device to confirm the Terminal directory. Your draft is kept.', 'SPACE_PARENT_MISMATCH')
  return zone.directoryPath
}

function terminalMember(snapshot: SpaceSnapshot, target: Project, reviewed: boolean) {
  const path = terminalProject(snapshot, target)
  const tab = snapshot.scope.tabs.find(t => t.tabId === target.tabId)
  const region = snapshot.scope.regions.find(r => r.regionId === target.regionId)
  if (reviewed && 'operationId' in target && snapshot.scope.regions.some(r =>
      r.creationOperationId === target.operationId && r.regionId !== target.regionId))
    throw new AgentMuxError('This Terminal request already has another placement.', 'SPACE_MEMBER_TARGET_MISMATCH')
  if (!tab && !region && 'operationId' in target) return
  if (!tab || tab.zoneId !== target.zoneId || tab.workspaceId !== target.workspaceId || !tab.regionIds.includes(target.regionId) ||
      !region || region.kind !== 'terminal' || region.tabId !== tab.tabId || region.agentSessionId || !region.runId ||
      region.execution?.hostId !== 'local' || region.execution.cwd !== path ||
      (reviewed || region.execution.runtimeId) && region.execution.runtimeId !== target.reference.runtimeId ||
      ('operationId' in target ? region.creationOperationId !== target.operationId : region.runId !== target.runId))
    throw new AgentMuxError('The original Terminal placement changed. Check that project and Run before opening it again.', 'SPACE_MEMBER_TARGET_MISMATCH')
  return { runId: region.runId, path }
}

// Keep the selected device connection for the operation or visible reader.
// Acquiring a Mesh fence borrows the transport without creating a Session.
export async function projectTerminalConnection(ports: MemberReadingTransport, target: Project, signal: AbortSignal,
  reviewed?: AgentMuxRuntimeFence) {
  const { rpc } = ports
  let acquired: AgentMuxRuntimeFence | undefined
  function checkOwner(owner?: AgentMuxRuntimeFence): AgentMuxRuntimeFence {
    if (!reviewed || !owner || owner.runtimeId !== reviewed.runtimeId || owner.ownerInstanceId !== reviewed.ownerInstanceId)
      throw new AgentMuxError('The approved project owner changed. Check the original Terminal request.', 'RUNTIME_OWNER_MISMATCH')
    return owner
  }
  function currentFence() {
    signal.throwIfAborted()
    ports.assertCurrent()
    return checkOwner(ports.readingFence ? ports.readingFence() : acquired)
  }
  // A hosted client may reconnect after the snapshot. Keep the exact reviewed
  // owner on the transport as well as on the eventual placement.
  const call: MemberReadingTransport['rpc']['call'] = reviewed
    ? (method, params, options) => rpc.call(method, params, { ...options, runtimeFence: currentFence() })
    : rpc.call.bind(rpc)
  const port: AgentMuxHostedRpcPort = { call, subscribe: rpc.subscribe.bind(rpc) }
  const client = await connectHostedAgentMux({ rpc: port, connectOnDemand: true, waitForReady: false,
    expectedRuntimeId: target.reference.runtimeId, agentSessionIds: [] })
  let release: (() => void) | undefined, closing: Promise<void> | undefined
  const dispose = () => closing ??= client.dispose().finally(() => release?.())
  try {
    release = ports.retainReader?.(dispose)
    acquired = await ports.acquireReadingFence?.(signal)
    if (reviewed && ports.acquireReadingFence) checkOwner(acquired)
    const snapshot = await readSpaceSnapshot(rpc, target.reference, { signal })
    if (reviewed) {
      currentFence()
      checkOwner(snapshot.source)
    }
    return { snapshot, member: terminalMember(snapshot, target, !!reviewed), client, dispose }
  } catch (cause) { await dispose(); throw cause }
}

/** Resume a lost acknowledgement by the same admission and placement. An unrelated
 * edit can conflict with the CAS but never launches a replacement shell. */
export function openProjectTerminal(ports: MemberReadingTransport, intent: ProjectTerminalIntent, signal: AbortSignal) {
  return openTerminal(ports, intent, signal)
}

/** Only the human review owner calls this with its frozen operation and program. */
export async function openReviewedProjectTerminal(ports: MemberReadingTransport, intent: ProjectTerminalIntent,
  program: string, signal: AbortSignal, expectedOwnerInstanceId: string, anchor: Anchor) {
  if (typeof program !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(program))
    throw new AgentMuxError('Choose a single program name without a path or arguments.', 'INVALID_CONTROL_REQUEST')
  if (!expectedOwnerInstanceId) throw new AgentMuxError('The approved project owner is missing.', 'RUNTIME_OWNER_MISMATCH')
  return openTerminal(ports, intent, signal, { program, expectedOwnerInstanceId, anchor })
}

async function confirmedTerminal(client: AgentMuxHostedClient, intent: ProjectTerminalIntent, runId: string) {
  const { operationId, workspacePath } = intent
  const receipt = await client.inspectTerminalCreation({ hostId: 'local', operationId })
  const saved = receipt.admission
  if (receipt.hostId === 'local' && receipt.operationId === operationId && receipt.known &&
      saved?.phase === 'published' && saved.workspacePath === workspacePath && saved.run?.runId === runId &&
      saved.run.kind === 'terminal' && saved.run.agentSessionId === null && saved.run.workspacePath === workspacePath)
    return { operationId, runId }
}

/** Inspect an existing placement only. Its original launcher may already have closed. */
export async function inspectReviewedProjectTerminal(ports: MemberReadingTransport, intent: ProjectTerminalIntent,
  signal: AbortSignal, expectedOwnerInstanceId: string) {
  const fence = { runtimeId: intent.reference.runtimeId, ownerInstanceId: expectedOwnerInstanceId }
  const { member, client, dispose } = await projectTerminalConnection(ports, intent, signal, fence)
  try {
    if (member) return await confirmedTerminal(client, intent, member.runId)
  } finally { await dispose() }
}

async function openTerminal(ports: MemberReadingTransport, intent: ProjectTerminalIntent, signal: AbortSignal,
  review?: Review) {
  const { reference, operationId, workspaceId, workspacePath, zoneId, tabId, regionId } = intent
  const fence = review && { runtimeId: reference.runtimeId, ownerInstanceId: review.expectedOwnerInstanceId }
  const { snapshot, member, client, dispose } = await projectTerminalConnection(ports, intent, signal, fence)
  try {
    if (review) confirmAnchor(snapshot, intent, review.anchor)
    if (member) {
      if (review && !await confirmedTerminal(client, intent, member.runId))
        throw new AgentMuxError('The original Terminal creation does not confirm this placement.', 'LAUNCH_RESULT_MISMATCH')
      return { operationId, runId: member.runId }
    }
    signal.throwIfAborted()
    const run = await client.createTerminal({ workspacePath, createOperationId: operationId,
      ...(review ? { command: review.program } : {}) })
    if (run.kind !== 'terminal' || run.agentSessionId !== null || !run.runId || run.workspacePath !== workspacePath)
      throw new AgentMuxError('The Shell response did not confirm its project. Keep the original request and check its result.', 'LAUNCH_RESULT_MISMATCH')
    await ports.rpc.call('space.apply', { reference, expectedRevision: snapshot.revision, changes: {
      tabs: [{ tabId, zoneId, workspaceId, name: null, regionIds: [regionId] }],
      regions: [{ regionId, tabId, kind: 'terminal', agentSessionId: null, creationOperationId: operationId,
        runId: run.runId, execution: { hostId: 'local', runtimeId: reference.runtimeId, cwd: workspacePath } }]
    } }, { runtimeFence: { runtimeId: reference.runtimeId, ownerInstanceId: snapshot.source.ownerInstanceId } })
    return { operationId, runId: run.runId }
  } finally { await dispose() }
}

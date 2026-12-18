import { api } from './api'
import { checkpointMountedSpaceInputs, fileNavigationSelection, useAppStore } from '../store'
import { mountedAgentOpenInput, mountedAgentOpenKey, mountedOperationKey, retainedOperationKey, type MountedAgentOpenInput } from './space-mount-launch'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { acceptsMountedSnapshot, mountedSpaceInputs, type MountedSpaceRegion } from './space-mount-view'
import { applyOriginalLaunchNames } from './original-launch-names'
import { warmLauncherId } from './warm-terminal-preview'
import { originalSpaceResource, originalSourceLauncherTabId, originalSourceLauncherRegionId, originalSourceRegionProjectionId } from './original-space-navigation'
import { workspaceZoneId } from '../../../shared/space-addresses'
import { workspaceProjectId } from './workspace-projects'
import type { WorkspaceRecord } from '../../../shared/contracts'
import type { LauncherSourceExecution } from './launcher-source'

export async function sourceLauncherDestination(source: LauncherSourceExecution, workspace: WorkspaceRecord,
  zoneId: string | undefined, topicId: string | undefined) {
  if (!zoneId || zoneId === workspaceZoneId(workspaceProjectId(workspace), workspace.id)) return source
  const { hostId, reference, workspaceId } = source.target
  const snapshot = await api.spaceMounts.call('snapshot', { hostId, reference })
  const zone = snapshot.scope.zones.find(item => item.zoneId === zoneId)
  if (!acceptsMountedSnapshot(source.target, snapshot) || !zone || zone.issue ||
    (zone.kind !== 'directory' && zone.kind !== 'worktree') || zone.hostId !== snapshot.scope.space?.hostId ||
    zone.workspaceId !== workspaceId || zone.directoryPath !== workspace.path || zone.projectTopic?.topicId !== topicId ||
    !snapshot.scope.bindings.some(item => item.zoneId === zoneId && item.spaceId === reference.spaceId)) {
    throw Error('The original project device cannot confirm this Zone and directory. Your draft is kept. Check the original location and retry.')
  }
  return { ...source, target: { ...source.target, zoneId } }
}

// Mounted input edits replace the snapshot. Index only addresses so each Launcher
// validates its own requests, and an old snapshot can be collected with its index.
const requestsBySnapshot = new WeakMap<object, Map<string, string[]>>()

function launcherRequestKeys(entries: Record<string, unknown>) {
  const known = requestsBySnapshot.get(entries)
  if (known) return known
  const keys = new Map<string, string[]>()
  for (const key of Object.keys(entries)) {
    const raw = entries[key]
    if (!raw || typeof raw !== 'object' || !('kind' in raw) || raw.kind !== 'agent-open' || !('origin' in raw)) continue
    const origin = raw.origin
    if (!origin || typeof origin !== 'object' || !('launcherId' in origin) || typeof origin.launcherId !== 'string') continue
    const group = keys.get(origin.launcherId)
    if (group) group.push(key)
    else keys.set(origin.launcherId, [key])
  }
  requestsBySnapshot.set(entries, keys)
  return keys
}

/** A changed Source carrier/selection never hides this original ordinary slot's request. */
export function ordinarySourceLauncherRequests(value: unknown, launcherId: string): MountedAgentOpenInput[] {
  const entries = mountedSpaceInputs(value), result: MountedAgentOpenInput[] = []
  for (const key of launcherRequestKeys(entries).get(launcherId) ?? []) {
    const input = mountedAgentOpenInput(entries, key)
    if (input) result.push(input)
  }
  return result
}

export function originalCommandFailure(input: MountedAgentOpenInput) {
  const { request, receipt } = input
  if (!receipt || request.content.kind !== 'new-agent' || receipt.operationId !== request.operationId || receipt.agent ||
      receipt.outcome === 'opened' || receipt.outcome === 'retired' ||
      (receipt.execution && receipt.execution.coordinatorRuntimeId !== input.target.reference.runtimeId)) return
  return receipt.issues.find(item => item.step === 'creation' && item.code === 'AGENT_NOT_FOUND')
}

// Resolve by operation without enumerating drafts. Also check the original addresses
// of retained inputs written before launch requests had their own storage key.
export function projectedLaunchFailure(value: unknown, source: MountedAgentOpenInput['target'], member: MountedSpaceRegion) {
  const { region, tab } = member
  if (!region.creationOperationId || region.runId || region.tabId !== tab.tabId ||
      member.reference.runtimeId !== source.reference.runtimeId || member.reference.spaceId !== source.reference.spaceId) return
  const slot = { kind: 'region' as const, tabId: originalSourceLauncherTabId(source),
    regionId: originalSourceRegionProjectionId(source, originalSourceLauncherRegionId) }
  try {
    const alternate = { kind: 'new-work' as const, zoneId: source.zoneId, launcherId: warmLauncherId({ tabGroupId: '', regionId: slot.regionId }) }
    for (const key of [mountedOperationKey(source, region.creationOperationId), mountedAgentOpenKey(source, slot), mountedAgentOpenKey(source, alternate)]) {
      const saved = mountedAgentOpenInput(value, key)
      const to = saved?.receipt?.to
      if (saved && saved.target.hostId === source.hostId && saved.target.workspaceId === source.workspaceId &&
          saved.target.zoneId === source.zoneId && saved.request.operationId === region.creationOperationId &&
          to?.spaceId === source.reference.spaceId && to.zoneId === source.zoneId && to.workspaceId === source.workspaceId &&
          to.tabId === tab.tabId && to.regionId === region.regionId) {
        const issue = originalCommandFailure(saved)
        if (issue) return { issue, slot: saved.slot }
      }
    }
  } catch {
    // Unreadable private input has its own recovery on the Launcher. Keep the Session recovery here.
  }
}

/** Same original Space admission owner as mounted work, with a private ordinary-slot origin. */
export async function sendSourceLauncherRequest(input: MountedAgentOpenInput, continueOriginal = false, assertLocation?: () => void) {
  const store = useAppStore.getState(), key = retainedOperationKey(store.mountedSpaceInputs, input)
  if (input.submitted && !continueOriginal) throw Error('Check this original request before explicitly continuing it. It has not been sent again.')
  const before = mountedAgentOpenInput(store.mountedSpaceInputs, key)
  if (before && before.request !== input.request) throw Error('This operation already has a different request. Its complete input is retained.')
  let dispatched = false
  store.retainSpaceMountAgentOpen(key, current => {
    if (current && current.request !== input.request) return current
    const retained = { ...(current ?? input), submitted: true }; if (input.submitted) delete retained.issue
    return retained
  })
  try {
    await checkpointMountedSpaceInputs()
    if (mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)?.request !== input.request) throw Error('The original request changed before dispatch. No substitute was sent.')
    assertLocation?.()
    dispatched = true
    const receipt = await api.spaceMounts.call('open', { hostId: input.target.hostId, reference: input.target.reference, request: input.request })
    if (receipt.operationId !== input.request.operationId) throw Error('This receipt belongs to another original operation. Keep the original request and check its owner.')
    store.retainSpaceMountAgentOpen(key, current => {
      if (current?.request !== input.request) return current
      const confirmed = { ...current, receipt }
      if (receipt.agent && (receipt.outcome === 'opened' || receipt.outcome === 'partial')) delete confirmed.issue
      return confirmed
    })
    const retained = mountedAgentOpenInput(useAppStore.getState().mountedSpaceInputs, key)
    if (retained?.request === input.request) void applyOriginalLaunchNames({ kind: 'source', input: retained })
    return receipt
  } catch (cause) {
    store.retainSpaceMountAgentOpen(key, current => current?.request === input.request ? { ...current, submitted: input.submitted || dispatched,
      issue: `${dispatched ? 'The original Source task result is unknown.' : input.submitted ? 'The original task was not continued; its earlier result remains unknown.' : 'This task was not sent.'} ${presentError(cause)}` } : current)
    throw cause
  }
}

/** Explicit presentation handoff. The ACK and current Source occurrence must agree;
 * this does not copy business graph or Sessions into the observer's local workbench. */
export async function openSourceLauncherWork(input: MountedAgentOpenInput, report: NonNullable<MountedAgentOpenInput['receipt']>,
  current: () => boolean = () => true) {
  const address = report.to
  if (report.operationId !== input.request.operationId || !address || address.spaceId !== input.target.reference.spaceId || address.zoneId !== input.target.zoneId)
    throw Error('The original Source location is unconfirmed. Keep this request and check its original result.')
  const navigation = fileNavigationSelection(useAppStore.getState())
  const snapshot = await api.spaceMounts.call('snapshot', { hostId: input.target.hostId, reference: input.target.reference })
  if (!acceptsMountedSnapshot(input.target, snapshot) || !snapshot.scope.tabs.some(tab => tab.tabId === address.tabId && tab.regionIds.includes(address.regionId)) ||
    !snapshot.scope.regions.some(region => region.regionId === address.regionId && region.creationOperationId === input.request.operationId))
    throw Error('The original Source occurrence is not currently confirmed. Its request and your Launcher remain available.')
  if (!current() || fileNavigationSelection(useAppStore.getState()) !== navigation) return
  const store = useAppStore.getState()
  store.mountSpace(input.target, false)
  store.observeSpaceMount(input.target, { snapshot, reading: false })
  const resource = originalSpaceResource(useAppStore.getState(), input.target)
  store.openOriginalSpaceLocation({ target: input.target, resource,
    occurrence: { tabId: address.tabId, regionId: address.regionId, displayWorkspaceId: address.displayWorkspaceId, groupId: address.groupId } })
}

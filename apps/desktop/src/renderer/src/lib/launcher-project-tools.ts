import { mintObjectId } from '@agentmux/core/object-id'
import type { AppConfig, WorkspaceRecord } from '../../../shared/contracts'
import type { ProjectTerminalIntent } from '../../../shared/project-terminal'
import type { SpaceMountRecord } from '../../../shared/space-mount'
import { launcherSourceMatches, type LauncherSourceExecution } from './launcher-source'
import { fileNavigationSelection, useAppStore } from '../store'
import { checkpointLauncherState, initializeLauncherState, useLauncherState } from './launcher-state'
import { originalSpaceResource } from './original-space-navigation'
import { api } from './api'

export type LauncherProjectTools = {
  warmTerminal: boolean
  mote: boolean
  browser: boolean
  note: boolean
  terminal?: SpaceMountRecord
}

/** The registered Workspace owns ordinary utilities regardless of where the
 * Agent runs. A display-only Workspace needs an original project operation. */
export function launcherProjectTools(workspace: WorkspaceRecord | undefined, config: AppConfig | null | undefined,
  sourceRequired: boolean, source: LauncherSourceExecution | undefined): LauncherProjectTools {
  const registered = workspace && config?.workspaces.some(w => w.id === workspace.id && w.hostId === workspace.hostId &&
    w.path === workspace.path && w.repoPath === workspace.repoPath)
  const target = source && launcherSourceMatches(source, workspace) ? source.target : undefined
  const host = config?.hosts.find(item => item.id === workspace?.hostId)
  const direct = Boolean(registered && (!sourceRequired || target && host?.kind === 'ssh' && host.runtimeId === target.reference.runtimeId))
  return { warmTerminal: direct, mote: direct, browser: direct, note: direct, ...(!direct && target ? { terminal: target } : {}) }
}

function sameProject(input: ProjectTerminalIntent, target: SpaceMountRecord, path: string) {
  return input.hostId === target.hostId && input.reference.runtimeId === target.reference.runtimeId &&
    input.reference.spaceId === target.reference.spaceId && input.zoneId === target.zoneId &&
    input.workspaceId === target.workspaceId && input.workspacePath === path
}

export async function openLauncherTerminal(launcherId: string, target: SpaceMountRecord, path: string) {
  const navigation = fileNavigationSelection(useAppStore.getState())
  // Read the durable request before minting an ID. An unread overlay could
  // otherwise replace an original, already-dispatched Shell on hydration.
  await initializeLauncherState()
  const state = useLauncherState.getState()
  const held = state.drafts[launcherId]?.projectTerminal
  if (held && !sameProject(held, target, path)) throw Error('Return to the original project to check the pending Terminal. Its request is kept.')
  const intent = held ?? { ...target, workspacePath: path, operationId: mintObjectId(), tabId: mintObjectId(), regionId: mintObjectId() }
  if (!held) state.setProjectTerminal(launcherId, intent)
  await checkpointLauncherState()
  const current = () => useLauncherState.getState().drafts[launcherId]?.projectTerminal?.operationId === intent.operationId
  if (!current()) throw Error('The saved Terminal request changed. Check the original Launcher before opening it again.')
  const result = await api.spaceMounts.call('projectTerminal', intent)
  const snapshot = await api.spaceMounts.call('snapshot', { hostId: target.hostId, reference: target.reference })
  if (result.operationId !== intent.operationId || snapshot.reference.runtimeId !== target.reference.runtimeId ||
      snapshot.reference.spaceId !== target.reference.spaceId || !snapshot.scope.tabs.some(tab => tab.tabId === intent.tabId &&
        tab.zoneId === target.zoneId && tab.workspaceId === target.workspaceId && tab.regionIds.includes(intent.regionId)) ||
      !snapshot.scope.regions.some(region => region.tabId === intent.tabId && region.regionId === intent.regionId &&
        region.kind === 'terminal' && region.runId === result.runId && region.creationOperationId === result.operationId))
    throw Error('The original Shell may already be running. Check the same request to locate its tab.')
  if (!current()) return
  const store = useAppStore.getState()
  state.setProjectTerminal(launcherId, undefined)
  if (fileNavigationSelection(store) !== navigation) return
  store.mountSpace(target, false)
  store.observeSpaceMount(target, { snapshot, reading: false })
  store.openOriginalSpaceLocation({ target, resource: originalSpaceResource(useAppStore.getState(), target),
    occurrence: { tabId: intent.tabId, regionId: intent.regionId } })
}

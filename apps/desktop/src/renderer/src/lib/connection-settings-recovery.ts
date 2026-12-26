import { sameConnectionApplication } from '@agentmux/core/connections'
import type { ConnectionHostingTarget } from '../../../shared/contracts'
import type { SettingsNavigationRequest } from '../components/SettingsNavigation'
import { botTaskSelectionKey, readBotTaskLocator, restoredManagementTask, type BotTaskSelections } from './bot-task-selection'
import { manualConnectionScope, type ManualConnectionDraft, type ManualConnectionIntent } from './manual-connection-intent'

type Target = ConnectionHostingTarget | null
type Workbench = {
  botTaskSelections: BotTaskSelections
  manualConnectionSelections: Partial<Record<string, Target>>
  manualConnectionIntents: Record<string, ManualConnectionIntent>
}

export function sameBotHost(a: Target | undefined, b: Target | undefined) {
  return !!a && !!b && a.hostId === b.hostId && a.runtimeId === b.runtimeId
}

export function connectionOrigin(request?: SettingsNavigationRequest) {
  return request?.botOrigin ?? request?.channelOrigin ?? request?.moteConnectionOrigin
}

// A missing Host may identify a retained request for display only. It never authorizes a read.
function originalTask(channel: string, selections: BotTaskSelections, target?: Target) {
  if (channel !== 'lark') return null
  const matches = (owner: Target) => target === undefined || target === null && owner === null || sameBotHost(target, owner)
  const management = restoredManagementTask(selections)
  if (management && matches(management.hostingTarget)) return management
  const enrollment = readBotTaskLocator(selections[botTaskSelectionKey({ kind: 'enrollment' })])
  return enrollment && matches(enrollment.hostingTarget) ? { ...enrollment, scope: null } : null
}

function hasUnfinishedSave(intent?: ManualConnectionIntent) {
  return !!intent?.pending || intent?.draft.view === 'new' || intent?.draft.view === 'edit'
}

/** undefined requests discovery. null retains an unconfirmed original owner. */
export function initialConnectionHost(channel: string, state: Workbench, request?: SettingsNavigationRequest): Target | undefined {
  const origin = connectionOrigin(request)
  if (origin) return origin.hostingTarget ?? null
  if (request?.hostId) return undefined
  const last = state.manualConnectionSelections[channel]
  if (last !== undefined && hasUnfinishedSave(state.manualConnectionIntents[manualConnectionScope(channel, last)])) return last
  const task = originalTask(channel, state.botTaskSelections)
  return task ? task.hostingTarget : last
}

type InitialPage = {
  view: ManualConnectionDraft['view'] | 'loading' | 'management' | 'enrollment'
  draft: ManualConnectionDraft | undefined
  management: ReturnType<typeof restoredManagementTask>
  unconfirmed: { kind: 'setup' | 'enrollment'; operationId: string } | null
}

/** Decide the first view once per mounted Host. Subsequent edits belong to the live page. */
export function initialConnectionPage(channel: string, target: Target, state: Workbench, request?: SettingsNavigationRequest): InitialPage {
  const intent = state.manualConnectionIntents[manualConnectionScope(channel, target)]
  const draft = intent?.draft
  const task = originalTask(channel, state.botTaskSelections, target)
  const management = task?.scope ? task : null
  const setup = management?.scope
  const origin = connectionOrigin(request)
  const routed = request?.moteConnectionOrigin || sameBotHost(origin?.hostingTarget, target)
  const sameDetail = setup && draft?.view === 'saved' && draft.selectedConnectionId === setup.connectionId &&
    draft.selectedAdapterId === setup.adapterId && sameConnectionApplication(draft, setup)
  const resume = task && !routed && !hasUnfinishedSave(intent) && (!draft || draft.view === 'library' || sameDetail)
  return {
    view: resume ? management ? 'management' : 'enrollment' : draft?.view ?? 'loading',
    draft: resume ? undefined : draft,
    management: resume ? management : null,
    unconfirmed: !target && task ? { kind: management ? 'setup' : 'enrollment', operationId: task.operationId } : null
  }
}

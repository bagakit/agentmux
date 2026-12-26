import type { MoteDefaultConversation, MotePreferencesTarget } from './preferences.js'
import type { FileReadResource } from '../public-rpc-files.js'
import type { ContinuousProgressLoop } from '../continuous-progress-scheduler.js'

/** These pauses hold automatic input, while the saved Main can still recover without input. */
export function moteHeartbeatFaultPause(schedule: Pick<ContinuousProgressLoop, 'status' | 'pause'> | null | undefined): boolean {
  return schedule?.status === 'paused' &&
    (schedule.pause?.reason === 'input-unconfirmed' || schedule.pause?.reason === 'persistence-unconfirmed')
}

/** The original durable Mote content identity, never a display occurrence or an Agent SID. */
export type MoteDialogueIdentity = { hostId: string; moteId: string }

/** Read through the original Files owner. A saved reference survives missing presentation. */
export type MoteMainSnapshot = {
  target: MotePreferencesTarget
  identity: MoteDialogueIdentity | null
  status: 'ready' | 'unconfirmed'
  resource: FileReadResource | null
  documentRevision: string | null
  /** Original current-role generation; unrelated preference edits do not replace this role. */
  roleRevision: string | null
  current: MoteDefaultConversation | null
  issue: string | null
  transition?: import('./preferences.js').MoteMainTransitionMarker
}

/** Legacy reads remain read-only. The first original CAS can retain this exact baseline generation; a confirmed absent MOTE.md has no revision yet. */
export function moteMainRoleRevision(defaults: { conversationRevision?: string; conversation?: MoteDefaultConversation }, documentRevision: string | null): string {
  return defaults.conversationRevision ?? `legacy:${documentRevision ?? 'missing'}`
}

/** A bound Session needs no launch selection when there is no requested
 * replacement or it already runs the first choice. This grants no input authority. */
export function moteMainNeedsExecutorSelection(defaults: Pick<import('./preferences.js').MoteQuickDefaults, 'executorId'>, executorId: string): boolean {
  return !!defaults.executorId && defaults.executorId !== executorId
}

export type MoteMainReader = {
  /** Original Host role writes and logical input intake share this scoped linearization point. */
  withRole?<T>(target:MotePreferencesTarget, work:()=>Promise<T>):Promise<T>
  /** Same original Files observation. Keep launch defaults and document content off the public role snapshot. */
  readMainWithBaseline?(target: MotePreferencesTarget, signal?: AbortSignal): Promise<{
    main: MoteMainSnapshot; baseline: import('./preferences.js').MoteQuickBaseline | null
  }>
  readCurrentMoteMain(target: MotePreferencesTarget, signal?: AbortSignal): Promise<MoteMainSnapshot>
  assertCurrent(snapshot: MoteMainSnapshot, signal?: AbortSignal): Promise<void>
}

export * from './dialogue-contract.js'
export * from './handson.js'
export { observeMoteWorkSource } from './supervision.js'
export { MOTE_SUPERVISION_GUIDANCE } from './guidance.js'
export { agentPromptSubmissionOutcome, type AgentPromptSubmissionOutcome } from '../agent-input-wait.js'

export { agentTakeoverInput, type AgentTakeoverContextSource } from '../agent-takeover-context.js'
export * from './main-period.js'

export { retainedMoteMainStarts, pendingMoteMainStarts, moteMainHandoverInputId, type MoteMainDeferredInput } from '../spatial-agent-open-contract.js'

export { spatialAgentOpenDocument, spatialAgentOpenRecord } from '../spatial-agent-open-contract.js'
export type { ConversationCheckpoint } from '../conversation-changes.js'

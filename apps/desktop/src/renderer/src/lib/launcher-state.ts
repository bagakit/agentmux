import { dequal } from 'dequal'
import { editLauncherDraft, recoveredLauncherInputId } from './focus-launch-input'
import type { NoteCreationReceipt } from './note-creation'
import type { WorkbenchProjectionSelection } from './workbench-projection'
import { useSyncExternalStore } from 'react'
import { patchScheduleDraft, type ScheduleDraft } from './schedule-draft'
import type { ProgressRequest, ProgressUpdateRequest } from '../../../shared/continuous-progress'
import type { ContinuousProgressLoop } from '@agentmux/core'
import type { MoteIdeaSchedulePreparation } from './mote-idea-request'
import { EMPTY_LAUNCHER_NAMES, type LauncherNames, type LauncherNameField } from './launcher-name-draft'
import { EMPTY_LAUNCHER_OPTIONS, updateLauncherOption, type LauncherProviderOptions } from './launcher-option-draft'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { desktopUserFragments } from './desktop-user-state'
import type { SplitDirection } from '@agentmux/layout'
import { launcherSourceExecution } from './launcher-source'
import { restoredMoteQuickDraft, type MoteQuickDraft } from './mote-quick-draft'
import { moteChatDraftKey, restoredMoteChatDraft, type MoteChatDraft } from './mote-chat-draft'
import { prepareAgentTask, type AgentTaskPacket, type PreparedAgentTask } from './agent-task-packet'
import type { MaterialDraft } from './material-review'
import type { MoteHandsonDraft } from './mote-handson'

export type LauncherSection = 'agents' | 'terminal' | 'browser' | 'note'
export type LauncherSectionMode = 'expanded' | 'collapsed' | 'hidden'
export const DEFAULT_LAUNCHER_SECTIONS: Record<LauncherSection, LauncherSectionMode> = {
  agents: 'expanded', terminal: 'expanded', browser: 'collapsed', note: 'collapsed'
}
export type MoteIdeaDraft = { direction: string; includeDiscussion: boolean; feedback: Record<string, { vote: '' | 'useful' | 'less-useful'; comment: string }>; arrangement?: MoteIdeaSchedulePreparation }
export type MoteProfileDraft = { source: import('@agentmux/core').FileDocument; name: string; body: string }
export type QueuedDraftMove = {
  operationId: string; sessionId: string; runId: string; text: string; body: string
  inputEpoch?: string; afterSubmissionId?: string; lifecycleOperationId?: string; waitGeneration?: number
}
export type ProgressDraft = {
  interval?: string
  prompt?: string
  source?: { enabled?: boolean; root?: string; id?: string; readerPath?: string }
  expectedLoop?: ContinuousProgressLoop | undefined
}
function unsubmittedProgressSource(draft: ProgressDraft | undefined): ProgressDraft | undefined {
  return draft?.source ? { source: draft.source } : undefined
}

type ProgressReceiptListener = (kind: ProgressRequest['kind'] | 'update', loop: ContinuousProgressLoop) => void
const progressListeners = new Map<string, Set<ProgressReceiptListener>>()
const progressChanges = new Set<() => void>()

export function observeLocalProgressChanges(listener: () => void) {
  progressChanges.add(listener)
  return () => { progressChanges.delete(listener) }
}

function publishProgress(launcherId: string, kind: ProgressRequest['kind'] | 'update',
  target: ProgressRequest['input']['target'], saved?: ContinuousProgressLoop) {
  if (saved) progressListeners.get(launcherId)?.forEach(listener => listener(kind, saved))
  if (progressChanges.size && launcherId === 'progress-update:' + JSON.stringify([target.hostId, target.agentSessionId, target.providerId, target.workspacePath]))
    for (const changed of progressChanges) changed()
}

export function observeProgressReceipts(launcherId: string, listener: ProgressReceiptListener) {
  const listeners = progressListeners.get(launcherId) ?? new Set<ProgressReceiptListener>()
  listeners.add(listener)
  progressListeners.set(launcherId, listeners)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) progressListeners.delete(launcherId)
  }
}

export type LauncherDraft = { topicRequest?: string | undefined; browser: string; note: string; noteCreation?: NoteCreationReceipt; moteIdea?: MoteIdeaDraft; schedule?: ScheduleDraft;
  /** Only the original unedited Note body may be consumed by this intent. */
  noteDraftIntent?: string | undefined
  materials?: MaterialDraft | undefined;
  moteProfile?: MoteProfileDraft | undefined;
  moteQuick?: MoteQuickDraft | undefined;
  moteChat?: MoteChatDraft | undefined;
  moteHandson?: MoteHandsonDraft | undefined;
  progressUpdate?: ProgressUpdateRequest | undefined;
  progressRequest?: ProgressRequest | undefined;
  unconfirmedProgressRequests?: ProgressRequest[];
  progressDraftOperationId?: string | undefined;
  progressDraft?: ProgressDraft | undefined;
  unconfirmedProgressUpdates?: (ProgressUpdateRequest & { notDispatched?: true })[];
  /** Cross-owner custody until this exact queue archive and destination draft both have storage ACKs. */
  queuedInputMoves?: Record<string, QueuedDraftMove> | undefined
  /** Last local first-message handoff for this draft. A lost storage ACK must not prepend it twice. */
  firstInputMove?: string
  prompt?: string; focusTask?: PreparedAgentTask['focusTask']; names?: LauncherNames; optionsByProvider?: LauncherProviderOptions
  /** Exact Source selection shares this original private draft; future values remain opaque. */
  sourceExecution?: unknown
  projectTerminal?: import('../../../shared/project-terminal').ProjectTerminalIntent | undefined
  focusProject?: {
    agentWorkspaceId?: string | null
    executorId?: string
    placement?: WorkbenchProjectionSelection
    claimed?: Partial<Record<'prompt' | 'names' | 'optionsByProvider', true>>
  }
  /** Browser-owned unsent creation options share this existing utility-draft persistence owner. */
  browserAgent?: { executorId?: string; split?: SplitDirection; hostId?: string }
  /** A Mote message sent while its Main was read. It stays on this device until delivered; a reopened view returns it to the prompt. */
  heldPrompt?: (PreparedAgentTask & { operationId: string; holder: string }) | undefined }
export const EMPTY_LAUNCHER_DRAFT: LauncherDraft = { browser: '', note: '' }

export function hasProjectDraft(draft: LauncherDraft | undefined): boolean {
  return Boolean(draft && (draft.prompt || draft.names?.agentName || draft.names?.tabName ||
    draft.focusProject?.executorId || Object.keys(draft.optionsByProvider ?? {}).length))
}

type LauncherInput = Pick<LauncherDraft, 'prompt' | 'focusTask' | 'names' | 'optionsByProvider'>

function editingInput(draft: LauncherDraft, field: 'prompt' | 'names' | 'optionsByProvider' | 'browser' | 'note') {
  if (field === 'note') return draft.noteDraftIntent ? { ...draft, noteDraftIntent: undefined } : draft
  const project = draft.focusProject
  if (field === 'browser' || !project?.claimed?.[field]) return draft
  const { [field]: _edited, ...claimed } = project.claimed
  return { ...draft, focusProject: { ...project, claimed } }
}

// A late reply may only retire the exact placement observed by this launch.
// A newer placement, task and execution preferences belong to the next request.
function afterProjectPlacement(draft: LauncherDraft, consumed: WorkbenchProjectionSelection, submitted?: LauncherInput): LauncherDraft {
  if (draft.focusProject?.placement !== consumed) return draft
  const { focusProject, ...remaining } = draft
  const { placement: _, claimed, ...preferences } = focusProject
  if (claimed && submitted) {
    if (claimed.prompt && !remaining.focusTask && remaining.prompt === submitted.prompt) delete remaining.prompt
    if (claimed.names && dequal(remaining.names, submitted.names)) delete remaining.names
    if (claimed.optionsByProvider && dequal(remaining.optionsByProvider, submitted.optionsByProvider)) delete remaining.optionsByProvider
  }
  return Object.keys(preferences).length ? { ...remaining, focusProject: preferences } : remaining
}

type MaterialDraftTransfer = { key: string; field: 'materials' | 'prompt'; expected: LauncherDraft }

function clearMaterialField(drafts: Record<string, LauncherDraft>, key: string, field: MaterialDraftTransfer['field']) {
  const remaining = { ...drafts[key]! }
  delete remaining[field]
  if (dequal(remaining, EMPTY_LAUNCHER_DRAFT)) delete drafts[key]
  else drafts[key] = remaining
}

type LauncherState = {
  persistenceIssue: string | null
  sections: Record<string, Partial<Record<LauncherSection, LauncherSectionMode>>>
  drafts: Record<string, LauncherDraft>
  executors: Record<string, string>
  moteTopicId: string | null
  setSection(workspaceId: string, section: LauncherSection, mode: LauncherSectionMode): boolean
  setDraft(launcherId: string, field: 'browser' | 'note' | 'prompt', value: string): boolean
  setMaterialDraft(launcherId: string, value: MaterialDraft | undefined, expected?: MaterialDraft, transfer?: MaterialDraftTransfer): boolean
  setTaskDraft(launcherId: string, task: AgentTaskPacket, expected?: { draft: LauncherDraft | undefined; firstInputMove?: string }): boolean
  retainQueuedInputInDraft(launcherId: string, source: QueuedDraftMove): boolean
  clearQueuedInputMove(launcherId: string, source: QueuedDraftMove): boolean
  setBrowserAgentDraft(launcherId: string, patch: { prompt?: string; executorId?: string; split?: SplitDirection; hostId?: string }): boolean
  /** Move the prompt into a held Mote message in one saved write. */
  holdPrompt(launcherId: string, operationId: string, holder: string): boolean
  /** End this exact held message: a delivered one is dropped; an undelivered one returns before any newer typing. */
  settleHeldPrompt(launcherId: string, operationId: string, delivered: boolean): boolean
  setMoteIdeaDraft(launcherId: string, value: MoteIdeaDraft): boolean
  setMoteProfileDraft(launcherId: string, value: MoteProfileDraft | undefined): boolean
  setMoteQuickDraft(launcherId: string, value: MoteQuickDraft | undefined): boolean
  stageUnreadMoteQuickEdits(launcherId: string, value: Omit<MoteQuickDraft, 'pending' | 'resume'>): void
  setMoteChatDraft(launcherId: string, value: MoteChatDraft | undefined, expectedVersion?: string): boolean
  setMoteHandsonDraft(launcherId: string, value: MoteHandsonDraft | undefined, expected: MoteHandsonDraft | undefined): boolean
  setScheduleDraft(launcherId: string, patch: Partial<ScheduleDraft> | ((draft: ScheduleDraft | undefined) => Partial<ScheduleDraft>), entryKey?: string): boolean
  setProgressUpdate(launcherId: string, request: ProgressUpdateRequest, submitted?: LauncherDraft['progressDraft'], retryOf?: ProgressUpdateRequest): boolean
  finishProgressUpdate(launcherId: string, attempt: ProgressUpdateRequest, saved?: ContinuousProgressLoop): boolean
  setProgressRequest(launcherId: string, request: ProgressRequest, submitted?: LauncherDraft['progressDraft']): boolean
  setProgressRequestDispatch(launcherId: string, operationId: string, dispatch: 'prepared' | 'started'): boolean
  clearProgressRequest(launcherId: string, request: ProgressRequest, saved?: ContinuousProgressLoop): 'current' | 'retained' | undefined
  retainProgressRequest(launcherId: string, operationId: string): boolean
  setProgressDraft(launcherId: string, patch: ProgressDraft, basis?: ContinuousProgressLoop): boolean
  retainProgressUpdate(launcherId: string, request: ProgressUpdateRequest, notDispatched?: boolean): boolean
  setAgentName(launcherId: string, field: LauncherNameField, value: string): boolean
  setProjectTerminal(launcherId: string, value: LauncherDraft['projectTerminal']): void
  setSourceExecution(launcherId: string, value: import('./launcher-source').LauncherSourceExecution | undefined): boolean
  setFocusProject(launcherId: string, value: NonNullable<LauncherDraft['focusProject']>): boolean
  setAgentOption(launcherId: string, providerId: string, optionId: string, choiceId: string | null): boolean
  setTopicRequest(launcherId: string, topicId: string | undefined): void
  releaseProjectPlacement(launcherId: string, consumed: WorkbenchProjectionSelection, submitted?: LauncherInput): void
  placeProjectDraft(from: string, to: string, consumedPlacement?: WorkbenchProjectionSelection): 'placed' | 'empty' | 'occupied' | 'unread'
  copyUtilityDraft(fromLauncherId: string, toLauncherId: string): boolean
  clearAgentInputsIfUnchanged(launcherId: string, submitted: LauncherInput, owner?: { tabId: string; regionId: string }): boolean
  setNoteCreation(launcherId: string, receipt: NoteCreationReceipt, submitted?: LauncherDraft): boolean
  selectExecutor(workspaceId: string, executorId: string): boolean
  selectMote(topicId: string): boolean
}

// Presentation, unmaterialized Group inputs and unsent utility drafts. Runtime, Session, Tab and warm PTY ownership stay in
// their existing stores. A failed storage write preserves the in-memory input and is reported by the UI.
let storageReadConfirmed = false
let reportStorageIssue: (message: string) => void = () => {}
const unreadUpdates: ((state: LauncherState) => Partial<LauncherState>)[] = []
// Compare the original with the final replay once. Only owners edited before
// readback can conflict. Keep text in the existing local Drafts reader, without
// copying any placement, pending receipt or execution authority to that reader.
function retainUnreadInputs(original: LauncherState['drafts'], edited: LauncherState['drafts'], replayed: LauncherState['drafts']) {
  let retained: LauncherState['drafts'] | undefined
  for (const key in edited) {
    const before = original[key], after = replayed[key]
    if (!before || !after || before === after) continue
    function retain(prompt: string, ...field: string[]) {
      retained ??= { ...replayed }
      retained[recoveredLauncherInputId(key, ...field)] = { ...EMPTY_LAUNCHER_DRAFT, prompt,
        ...(field[0] === 'prompt' && before?.focusTask && { focusTask: before.focusTask }) }
      return retained
    }
    // A hold from a previous open can occupy the slot during replay. The
    // displaced local send has no delivery authority. Keep its body apart from
    // both the previous hold and any text typed after this send.
    const local = edited[key]
    if (local?.heldPrompt && after.heldPrompt && local.heldPrompt.operationId !== after.heldPrompt.operationId) {
      const drafts = retain(local.heldPrompt.prompt, 'heldPrompt')
      drafts[key] = { ...after, prompt: local.prompt ?? '', focusTask: local.focusTask }
    }
    if (before.prompt && (before.prompt !== after.prompt || !dequal(before.focusTask, after.focusTask))) retain(before.prompt, 'prompt')
    for (const field of ['browser', 'note'] as const) {
      if (before[field] && before[field] !== after[field]) retain(before[field], field)
    }
    for (const field of ['agentName', 'tabName'] as const) {
      const text = before.names?.[field]
      if (text && text !== after.names?.[field]) retain(text, field)
    }
    if (before.optionsByProvider !== after.optionsByProvider) {
      for (const [provider, options] of Object.entries(before.optionsByProvider ?? {})) {
        for (const [option, choice] of Object.entries(options)) {
          if (choice && choice !== after.optionsByProvider?.[provider]?.[option]) retain(choice, 'option', provider, option)
        }
      }
    }
  }
  return retained ?? replayed
}

export const useLauncherState = create<LauncherState>()(persist((save, get) => {
  const set: typeof save = (update, replace) => {
    if (!storageReadConfirmed) unreadUpdates.push(typeof update === 'function' ? update : () => update)
    return save(update, replace as false)
  }
  reportStorageIssue = message => { try { save({ persistenceIssue: storageReadConfirmed ? message : 'Saved Launcher preferences could not be read. Current input remains available; existing storage was not cleared.' }) } catch { /* The in-memory warning is already retained. */ } }
  return {
  persistenceIssue: null, sections: {}, drafts: {}, executors: {}, moteTopicId: null,
  setFocusProject(launcherId, focusProject) {
    try {
      set(state => ({ persistenceIssue: null, drafts: { ...state.drafts,
        [launcherId]: { ...(state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT), focusProject } } }))
      return true
    } catch {
      reportStorageIssue('The project Launcher could not be saved. Current input remains available.')
      return false
    }
  },
  setProjectTerminal(launcherId, projectTerminal) {
    set(state => ({ drafts: { ...state.drafts, [launcherId]: { ...(state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT), projectTerminal } } }))
  },
  setSourceExecution(launcherId, value) {
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      launcherSourceExecution(draft.sourceExecution)
      return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...draft, sourceExecution: value } } }
    }); return true }
    catch { reportStorageIssue('The original project and Agent selection could not be saved. Your current draft is retained.'); return false }
  },
  setMoteProfileDraft(launcherId, value) {
    try { set(state => ({ persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...(state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT), moteProfile: value } } })); return true }
    catch { reportStorageIssue('Your profile draft could not be saved on this device. Current input remains available.'); return false }
  },
  setMoteQuickDraft(launcherId, value) {
    const parsed = value === undefined ? undefined : restoredMoteQuickDraft(value)
    if (value && !parsed) return false
    try { set(state => ({ persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...(state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT), moteQuick: parsed } } })); return true }
    catch { reportStorageIssue('Your original Mote settings request could not be saved on this device. Current input remains available.'); return false }
  },
  stageUnreadMoteQuickEdits(launcherId, value) {
    const parsed = restoredMoteQuickDraft(value)
    if (storageReadConfirmed || !parsed) return
    // An edit made during readback can update the form fields, never the unread request or resume.
    unreadUpdates.push(state => {
      const previous = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      const original = restoredMoteQuickDraft(previous.moteQuick)
      if (previous.moteQuick && !original) return {}
      return { drafts: { ...state.drafts, [launcherId]: { ...previous, moteQuick: { ...original, ...parsed } } } }
    })
  },
  setMoteChatDraft(launcherId, value, expectedVersion) {
    const parsed = value === undefined ? undefined : restoredMoteChatDraft(value, launcherId)
    if (value && (!parsed || moteChatDraftKey(parsed) !== launcherId)) return false
    let matched = false
    try { set(state => {
      if (expectedVersion !== undefined && restoredMoteChatDraft(state.drafts[launcherId]?.moteChat, launcherId)?.version !== expectedVersion) return state
      matched = true
      return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...(state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT), moteChat: parsed } } }
    }); return matched }
    catch { reportStorageIssue('Your private-chat draft could not be saved on this device. Current input and original requests are kept.'); return false }
  },
  setMoteHandsonDraft(launcherId, value, expected) {
    let matched = false
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      if (draft.moteHandson !== expected) return state
      matched = true
      return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...draft, moteHandson: value } } }
    }); return matched }
    catch { reportStorageIssue('The Handson draft could not be saved. Original input remains available.'); return false }
  },
  setProgressRequest(launcherId, request, submitted) {
    let retained = false
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      if (draft.progressRequest || (request.kind === 'create' && draft.progressUpdate)) return state
      retained = true
      const claim = request.kind === 'create' && submitted && draft.progressDraft === submitted
      return { drafts: { ...state.drafts, [launcherId]: { ...draft, progressRequest: request,
        ...(claim && { progressDraftOperationId: request.input.operationId }) } } }
    }); return retained }
    catch { reportStorageIssue('The original progress request could not be saved. Your input is kept.'); return false }
  },
  setProgressRequestDispatch(launcherId, operationId, dispatch) {
    let matched = false
    try { set(state => {
      const draft = state.drafts[launcherId], request = draft?.progressRequest
      if (!draft || !request || request.input.operationId !== operationId) return state
      matched = true
      return { drafts: { ...state.drafts, [launcherId]: { ...draft, progressRequest: { ...request, dispatch } } } }
    }); return matched }
    catch { reportStorageIssue('The original progress dispatch could not be retained. Its request is kept.'); return false }
  },
  clearProgressRequest(launcherId, request, saved) {
    const draft = get().drafts[launcherId]
    if (!draft) return
    const { operationId } = request.input
    const matches = (candidate: ProgressRequest) => candidate.dispatch !== 'prepared' && candidate.kind === request.kind &&
      candidate.input.operationId === operationId && dequal(candidate.input, request.input)
    const current = draft.progressRequest && matches(draft.progressRequest)
    const retained = !current && draft.unconfirmedProgressRequests?.find(matches)
    if (!current && !retained) return
    const next = retained
      ? { ...draft, unconfirmedProgressRequests: draft.unconfirmedProgressRequests!.filter(item => item !== retained) }
      : { ...draft, progressRequest: undefined,
          ...(request.kind === 'create' && draft.progressDraftOperationId === operationId &&
            { progressDraft: request.input.taskSource ? undefined : unsubmittedProgressSource(draft.progressDraft),
              progressDraftOperationId: undefined }) }
    try { set(state => ({ drafts: { ...state.drafts, [launcherId]: next } })) }
    catch { reportStorageIssue('The original progress result could not be saved on this device.') }
    publishProgress(launcherId, request.kind, request.input.target, current ? saved : undefined)
    return current ? 'current' : 'retained'
  },
  retainProgressRequest(launcherId, operationId) {
    try { set(state => {
      const draft = state.drafts[launcherId], request = draft?.progressRequest
      if (!draft || !request || request.input.operationId !== operationId) return state
      return { drafts: { ...state.drafts, [launcherId]: { ...draft, progressRequest: undefined,
        ...(request.kind === 'create' && { progressDraftOperationId: undefined }),
        unconfirmedProgressRequests: [...(draft.unconfirmedProgressRequests ?? []), request] } } }
    }); return true }
    catch { reportStorageIssue('The original progress request remains unconfirmed. Its input is kept.'); return false }
  },
  setProgressUpdate(launcherId, request, submitted, retryOf) {
    let matched = false
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      if (draft.progressRequest?.kind === 'create' || draft.progressUpdate !== retryOf) return state
      matched = true
      const claim = !retryOf && submitted && draft.progressDraft === submitted
      return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...draft, progressUpdate: request,
        ...(claim && { progressDraftOperationId: request.operationId }) } } }
    }); return matched }
    catch { reportStorageIssue('The original configuration request could not be saved. Your current input is kept.'); return false }
  },
  finishProgressUpdate(launcherId, attempt, saved) {
    const pending = get().drafts[launcherId]?.progressUpdate
    if (pending?.operationId !== attempt.operationId || (!saved && pending !== attempt)) return false
    try { set(state => {
      const draft = state.drafts[launcherId]
      if (draft?.progressUpdate?.operationId !== attempt.operationId || (!saved && draft.progressUpdate !== attempt)) return state
      let progressDraft = draft.progressDraft
      if (saved && draft.progressDraftOperationId === attempt.operationId) progressDraft = unsubmittedProgressSource(progressDraft)
      else if (saved && progressDraft?.expectedLoop?.loopId === attempt.loopId && progressDraft.expectedLoop.revision === attempt.expectedLoop.revision) {
        progressDraft = { ...progressDraft, expectedLoop: saved }
      }
      return { drafts: { ...state.drafts, [launcherId]: { ...draft, progressUpdate: undefined, progressDraft, progressDraftOperationId: undefined } } }
    }) } catch { reportStorageIssue('The original configuration result could not be saved on this device.') }
    if (saved) publishProgress(launcherId, 'update', attempt.target, saved)
    return true
  },
  setProgressDraft(launcherId, patch, basis) {
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      const previous = draft.progressDraft
      const expectedLoop = previous?.expectedLoop ?? draft.progressUpdate?.expectedLoop ?? basis
      const progressDraft = { ...previous, ...(expectedLoop && { expectedLoop }), ...patch,
        ...(patch.source && { source: { ...previous?.source, ...patch.source } }) }
      return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...draft, progressDraft, progressDraftOperationId: undefined } } }
    }); return true }
    catch { reportStorageIssue('Your configuration draft could not be saved on this device. Current input remains available.'); return false }
  },
  retainProgressUpdate(launcherId, request, notDispatched) {
    let matched = false
    try { set(state => {
      const draft = state.drafts[launcherId]
      if (draft?.progressUpdate !== request) return state
      matched = true
      return { drafts: { ...state.drafts, [launcherId]: { ...draft, progressUpdate: undefined, progressDraftOperationId: undefined,
        unconfirmedProgressUpdates: [...(draft.unconfirmedProgressUpdates ?? []), { ...request, ...(notDispatched ? { notDispatched: true as const } : {}) }] } } }
    }); return matched }
    catch { reportStorageIssue('The original unconfirmed save remains available; its local persistence is unconfirmed.'); return false }
  },
  setScheduleDraft(launcherId, patch, entryKey) {
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      const changes = typeof patch === 'function' ? patch(draft.schedule) : patch
      const schedule = patchScheduleDraft(draft.schedule, changes, entryKey)
      return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...draft, schedule } } }
    }); return true }
    catch { reportStorageIssue('Arrangement input could not be saved. Current input and original request remain available.'); return false }
  },
  setSection(workspaceId, section, mode) {
    try { set(state => ({ persistenceIssue: null, sections: { ...state.sections, [workspaceId]: { ...state.sections[workspaceId], [section]: mode } } })); return true }
    catch { reportStorageIssue('Launcher changes could not be saved. Current input remains available.'); return false }
  },
  setDraft(launcherId, field, value) {
    try {
      // A reference discovered later belongs only to the original prompt.
      const focusTask = field === 'prompt' && value.trim() ? get().drafts[launcherId]?.focusTask : undefined
      set(state => ({ persistenceIssue: null, drafts: editLauncherDraft(state.drafts, launcherId, {
        ...editingInput(state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT, field), [field]: value,
        ...(field === 'prompt' && { focusTask })
      }) }))
      return true
    }
    catch { reportStorageIssue('Launcher changes could not be saved. Current input remains available.'); return false }
  },
  setMaterialDraft(launcherId, value, expected, transfer) {
    let matched = false
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      if (draft.materials !== expected) return state
      const drafts = { ...state.drafts }
      if (transfer && transfer.key !== launcherId) {
        // A late Runtime can move only the exact unbound draft into an empty slot.
        // A newer legacy prompt is independent and survives this submission.
        if (drafts[transfer.key] === transfer.expected) clearMaterialField(drafts, transfer.key, transfer.field)
        else if (transfer.field === 'materials') return state
      }
      if (value) drafts[launcherId] = { ...draft, materials: value }
      else if (draft.materials) clearMaterialField(drafts, launcherId, 'materials')
      matched = true
      return { persistenceIssue: null, drafts }
    }); return matched }
    catch { reportStorageIssue('Your material draft could not be saved. Current input remains available.'); return false }
  },
  setTaskDraft(launcherId, value, expected) {
    try {
      const task = prepareAgentTask(value)
      let retained = false
      set(state => {
        const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
        if (draft.heldPrompt || (expected ? state.drafts[launcherId] !== expected.draft : draft.prompt?.trim())) return state
        retained = true
        return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...draft, ...task,
          ...(expected?.firstInputMove ? { firstInputMove: expected.firstInputMove } : {}) } } }
      })
      return retained
    } catch { reportStorageIssue('The original task reference and prompt could not be saved. Existing drafts are kept.'); return false }
  },
  retainQueuedInputInDraft(launcherId, source) {
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT, previous = draft.queuedInputMoves?.[source.operationId]
      if (previous) {
        if (!dequal(previous, source)) throw new Error('The original queued input changed. Both original bodies are kept.')
        return state
      }
      return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...draft,
        prompt: `${draft.prompt ?? ''}${draft.prompt ? '\n\n' : ''}${source.body}`,
        queuedInputMoves: { ...draft.queuedInputMoves, [source.operationId]: source } } } }
    }); return true }
    catch { reportStorageIssue('The original queued input and draft are kept; saving this move is unconfirmed.'); return false }
  },
  clearQueuedInputMove(launcherId, source) {
    try { set(state => {
      const draft = state.drafts[launcherId]
      if (!draft || !dequal(draft.queuedInputMoves?.[source.operationId], source)) return state
      const { [source.operationId]: _confirmed, ...remaining } = draft.queuedInputMoves!
      return { drafts: { ...state.drafts, [launcherId]: { ...draft, queuedInputMoves: Object.keys(remaining).length ? remaining : undefined } } }
    }); return true }
    catch { reportStorageIssue('The original move is confirmed; its local custody receipt is kept until saving is confirmed.'); return false }
  },
  setBrowserAgentDraft(launcherId, { prompt, ...options }) {
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...draft, ...(prompt === undefined ? {} : { prompt }),
        browserAgent: { ...draft.browserAgent, ...options } } } }
    }); return true }
    catch { reportStorageIssue('Launcher changes could not be saved. Current input remains available.'); return false }
  },
  holdPrompt(launcherId, operationId, holder) {
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      if (draft.heldPrompt || !draft.prompt?.trim()) return state
      return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...draft, prompt: '', focusTask: undefined,
        heldPrompt: { operationId, prompt: draft.prompt, holder, ...(draft.focusTask ? { focusTask: draft.focusTask } : {}) } } } }
    }); return true }
    catch { reportStorageIssue('Launcher changes could not be saved. Current input remains available.'); return false }
  },
  settleHeldPrompt(launcherId, operationId, delivered) {
    try { set(state => {
      const draft = state.drafts[launcherId], held = draft?.heldPrompt
      if (!held || held.operationId !== operationId) return state
      const prompt = delivered ? draft.prompt ?? '' : [held.prompt, draft.prompt ?? ''].filter(value => value.trim()).join('\n\n')
      if (!delivered && draft.focusTask && JSON.stringify(draft.focusTask) !== JSON.stringify(held.focusTask)) throw Error('A newer task reference is retained separately from the original held task.')
      return { persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...draft, prompt,
        ...(!delivered && held.focusTask ? { focusTask: held.focusTask } : {}), heldPrompt: undefined } } }
    }); return true }
    catch { reportStorageIssue('Launcher changes could not be saved. Current input remains available.'); return false }
  },
  setMoteIdeaDraft(launcherId, value) {
    try { set(state => ({ persistenceIssue: null, drafts: { ...state.drafts, [launcherId]: { ...(state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT), moteIdea: value } } })); return true }
    catch { reportStorageIssue('Idea inputs could not be saved. Current input remains available.'); return false }
  },
  setNoteCreation(launcherId, receipt, submitted) {
    try { set(state => {
      function applyReceipt(draft: LauncherDraft) {
        const next = { ...draft, noteCreation: receipt }
        if (submitted === draft && draft.note === receipt.draft && receipt.status === 'pending') next.noteDraftIntent = receipt.intentId
        // Settle each copy with its own current claim in the same write as
        // the receipt. Editing either copy releases only that claim.
        if (receipt.status === 'written' && receipt.revealed && draft.noteDraftIntent === receipt.intentId && draft.note === receipt.draft) {
          next.note = ''
          delete next.noteDraftIntent
        }
        return next
      }
      const drafts = { ...state.drafts, [launcherId]: applyReceipt(state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT) }
      // A Group's in-flight Note keeps its captured target after its Launcher obtains a Region.
      // Every retained view of this exact intent observes its late receipt and same-Note retry.
      for (const [id, draft] of Object.entries(state.drafts)) {
        if (id !== launcherId && draft.noteCreation?.intentId === receipt.intentId) drafts[id] = applyReceipt(draft)
      }
      return { drafts }
    }); return true }
    catch { reportStorageIssue('The Note creation receipt could not be saved. Its exact target and current draft remain in memory.'); return false }
  },
  setAgentName(launcherId, field, value) {
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      const names = draft.names ?? EMPTY_LAUNCHER_NAMES
      return names[field] === value ? state : { persistenceIssue: null, drafts: { ...state.drafts,
        [launcherId]: { ...editingInput(draft, 'names'), names: { ...names, [field]: value } } } }
    }); return true }
    catch { reportStorageIssue('Launcher changes could not be saved. Current input remains available.'); return false }
  },
  setAgentOption(launcherId, providerId, optionId, choiceId) {
    try { set(state => {
      const draft = state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT
      const current = draft.optionsByProvider ?? EMPTY_LAUNCHER_OPTIONS
      const next = updateLauncherOption(current, providerId, optionId, choiceId)
      return next === current ? state : { persistenceIssue: null, drafts: { ...state.drafts,
        [launcherId]: { ...editingInput(draft, 'optionsByProvider'), optionsByProvider: next } } }
    }); return true }
    catch { reportStorageIssue('Launcher changes could not be saved. Current input remains available.'); return false }
  },
  setTopicRequest(launcherId, topicRequest) {
    set(state => ({ drafts: { ...state.drafts, [launcherId]: {
      ...(state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT), topicRequest
    } } }))
  },
  releaseProjectPlacement(launcherId, consumed, submitted) {
    const { drafts } = get(), original = drafts[launcherId]
    if (!storageReadConfirmed || !original) return
    const next = afterProjectPlacement(original, consumed, submitted)
    if (next === original) return
    try { set({ drafts: { ...drafts, [launcherId]: next } }) }
    catch { reportStorageIssue('The Agent started, but the saved Launcher placement is unconfirmed.') }
  },
  placeProjectDraft(from, to, consumedPlacement) {
    // Neither side is known to be empty until the original document was read.
    if (!storageReadConfirmed) return 'unread'
    const { drafts } = get()
    const draft = drafts[from], original = drafts[to]
    if (!draft || !hasProjectDraft(draft)) return 'empty'
    const target = original && consumedPlacement ? afterProjectPlacement(original, consumedPlacement) : original
    if (hasProjectDraft(target) || target?.focusProject || target?.focusTask || target?.sourceExecution !== undefined) return 'occupied'
    // A location-free draft only owns Agent fields. Carry no routing, tool or
    // execution state into the chosen Zone, and preserve its utility drafts.
    const { prompt, names, optionsByProvider, focusProject } = draft
    const next = { ...drafts, [to]: { ...(target ?? EMPTY_LAUNCHER_DRAFT),
      ...(prompt && { prompt }), ...(names && { names }), ...(optionsByProvider && { optionsByProvider }),
      ...(focusProject?.executorId && { focusProject: { executorId: focusProject.executorId } }) } }
    if (draft.topicRequest) next[from] = { ...EMPTY_LAUNCHER_DRAFT, topicRequest: draft.topicRequest }
    else delete next[from]
    try { set({ drafts: next, persistenceIssue: null }) }
    catch { reportStorageIssue('The project draft moved in memory. Its saved location is unconfirmed.') }
    return 'placed'
  },
  copyUtilityDraft(fromLauncherId, toLauncherId) {
    try { set(state => {
      const draft = state.drafts[fromLauncherId]
      return !draft || fromLauncherId === toLauncherId ? state : { drafts: { ...state.drafts,
        [toLauncherId]: { browser: draft.browser, note: draft.note, ...(draft.noteCreation ? { noteCreation: draft.noteCreation, noteDraftIntent: draft.noteDraftIntent } : {}),
          ...(draft.sourceExecution === undefined ? {} : { sourceExecution: draft.sourceExecution }) } } }
    }); return true }
    catch { reportStorageIssue('Launcher changes could not be saved. Current input remains available.'); return false }
  },
  clearAgentInputsIfUnchanged(launcherId, submitted, owner) {
    try { set(state => {
      const original = state.drafts[launcherId]
      if (!original) return state
      const placement = original.focusProject?.placement
      if (owner && (placement?.tabId !== owner.tabId || placement.regionId !== owner.regionId)) return state
      const claimed = original.focusProject?.claimed
      const draft = { ...original }
      if ((!owner || claimed?.prompt) && (original.prompt ?? '') === submitted.prompt && dequal(original.focusTask, submitted.focusTask)) { delete draft.prompt; delete draft.focusTask }
      if ((!owner || claimed?.names) && (original.names ?? EMPTY_LAUNCHER_NAMES) === submitted.names) delete draft.names
      if ((!owner || claimed?.optionsByProvider) && (original.optionsByProvider ?? EMPTY_LAUNCHER_OPTIONS) === submitted.optionsByProvider) delete draft.optionsByProvider
      return { drafts: { ...state.drafts, [launcherId]: draft } }
    }); return true }
    catch { reportStorageIssue('Launcher changes could not be saved. Current input remains available.'); return false }
  },
  selectExecutor(workspaceId, executorId) {
    try { set(state => ({ persistenceIssue: null, executors: { ...state.executors, [workspaceId]: executorId } })); return true }
    catch { reportStorageIssue('Launcher changes could not be saved. Current input remains available.'); return false }
  },
  selectMote(topicId) {
    try { set({ persistenceIssue: null, moteTopicId: topicId }); return true }
    catch { reportStorageIssue('The selected Mote could not be saved. This Launcher keeps your choice.'); return false }
  }
}
}, {
  name: 'agentmux-launcher',
  skipHydration: !__AGENTMUX_WEB_PREVIEW__,
  storage: createJSONStorage(() => ({
    getItem: () => desktopUserFragments.read('launcher'),
    setItem: (_key, value) => {
      if (!storageReadConfirmed) throw new Error('Saved Launcher state has not been read successfully')
      desktopUserFragments.write('launcher', value)
    },
    removeItem: () => desktopUserFragments.write('launcher', null)
  })),
  merge: (persisted, current) => {
    let restored: LauncherState = { ...current, ...persisted as Partial<LauncherState>, persistenceIssue: null }
    const original = restored.drafts
    for (const update of unreadUpdates) restored = { ...restored, ...update(restored) }
    if (unreadUpdates.length && restored.drafts !== original) restored.drafts = retainUnreadInputs(original, current.drafts, restored.drafts)
    return restored
  },
  onRehydrateStorage: () => { storageReadConfirmed = false; return (_state, error) => {
    if (error) reportStorageIssue('Saved Launcher preferences could not be read. Current input remains available; existing storage was not cleared.')
    else {
      // Replayed input must reach the same document cache before its unread
      // overlay is released; a root-only checkpoint must include these edits.
      if (unreadUpdates.length && _state) desktopUserFragments.write('launcher', JSON.stringify({ state: {
        sections: _state.sections, drafts: _state.drafts, executors: _state.executors, moteTopicId: _state.moteTopicId
      }, version: 0 }))
      storageReadConfirmed = true
      unreadUpdates.length = 0
    }
  } },
  partialize: state => ({ sections: state.sections, drafts: state.drafts, executors: state.executors, moteTopicId: state.moteTopicId })
}))


/** Root hydration and explicit retries preserve edits made while original bytes were unknown. */
let launcherHydration: Promise<void> | null = null
export async function initializeLauncherState(): Promise<void> {
  if (storageReadConfirmed) return
  if (launcherHydration) return await launcherHydration
  const work = (async () => { try {
    await desktopUserFragments.load('launcher', raw => {
      if (raw === null) return
      const value = JSON.parse(raw)
      if (!value || typeof value !== 'object' || !value.state || typeof value.state !== 'object' || Array.isArray(value.state) ||
        typeof value.version !== 'number') throw new Error('Saved Launcher input is invalid. Original bytes are retained.')
    })
    await useLauncherState.persist.rehydrate()
    if (!storageReadConfirmed) throw new Error('Saved Launcher input could not be restored.')
  } catch (error) { reportStorageIssue('Saved Launcher input is unconfirmed. Current input and original requests remain available.'); throw error } })()
  launcherHydration = work
  try { await work } finally { if (launcherHydration === work) launcherHydration = null }
}

/** Memory setters do not acknowledge disk. Call this before their dependent business action. */
export async function checkpointLauncherState(): Promise<void> {
  await initializeLauncherState()
  const state = useLauncherState.getState()
  desktopUserFragments.write('launcher', JSON.stringify({ state: { sections: state.sections, drafts: state.drafts,
    executors: state.executors, moteTopicId: state.moteTopicId }, version: 0 }))
  await desktopUserFragments.checkpoint('launcher')
}

export const launcherUnreadEditsPending = () => unreadUpdates.length > 0

export function useLauncherInputReady(): boolean {
  return useSyncExternalStore(useLauncherState.persist.onFinishHydration, useLauncherState.persist.hasHydrated)
}

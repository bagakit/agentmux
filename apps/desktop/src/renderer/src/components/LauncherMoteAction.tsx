import { moteExecutorPriority, type MoteDefaultConversation } from '@agentmux/core/mote-preferences'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ScratchTopicSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { sameMoteDefaultConversation, moteArchiveIssue, PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { moteHasAgent, newMoteExecutorChoice } from '../lib/primary-mote-executor'
import { moteDefaultConversation, moteConversationReference } from '../lib/mote-quick-preferences'
import { scratchTopicsForConfig, scratchMoteTopics } from '../lib/scratch-topic-snapshots'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { requestPmoTeamsTopicFloatingOpen, pmoTeamsTopicFloatingTargetTabId, createPmoTeamsTopicTargetSelector } from '../lib/pmo-teams-topic-floating'
import { useLauncherState } from '../lib/launcher-state'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { tabGroupForTab } from '../lib/workbench-tabs'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import { MoteArchiveNotice, useMoteArchiveAction } from './MoteArchiveNotice'
import { MoteActionChooser } from './MoteActionChooser'

const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeStatusAcceptedIcon = semanticIconComponent('status.accepted')

type Submission = {
  scope: string
  prompt: string
  status: 'queued' | 'submitted'
  target: { targetTopicId: string; targetTabId: string; reference?: ReturnType<typeof moteConversationReference> }
  conversation: MoteDefaultConversation | undefined
}

function role(topic: ScratchTopicSnapshot | undefined) {
  return topic?.quickMode?.status === 'saved' ? topic.quickMode.defaults : undefined
}

function checkRole(previous: ScratchTopicSnapshot | undefined, current: ScratchTopicSnapshot) {
  if (current.quickMode?.status === 'unconfirmed') throw new Error(current.quickMode.message)
  if (!previous || previous.quickMode?.status === 'unconfirmed') return
  const before = role(previous), after = role(current)
  if (!sameMoteDefaultConversation(before?.conversation, after?.conversation) ||
      before?.conversationRevision !== after?.conversationRevision ||
      !after?.conversation && JSON.stringify(moteExecutorPriority(before ?? {})) !== JSON.stringify(moteExecutorPriority(after ?? {}))) {
    throw new Error('The main conversation or launch preference changed. Review the Mote profile before submitting again.')
  }
}

/** An explicit creation request uses the selected Mote's existing input owner. */
export function LauncherMoteAction({ workspace, prompt, sourceTabId, sourceRegionId, assertSource, disabled = false }: {
  assertSource?(): void
  workspace: WorkspaceRecord | undefined; prompt: string; sourceTabId?: string | undefined; sourceRegionId?: string | undefined; disabled?: boolean
}) {
  const topicId = useLauncherState(state => state.moteTopicId ?? PMO_TEAMS_TOPIC_ID)
  const selectMote = useLauncherState(state => state.selectMote)
  const selectTab = useMemo(() => createPmoTeamsTopicTargetSelector({ open: false, preview: false, targetTopicId: topicId }), [topicId])
  const tabId = useAppStore(selectTab)
  const sourceIsTarget = useAppStore(state => {
    const tab = tabId ? state.tabs[tabId] : undefined
    return Boolean(tab && tab.workspaceId === SCRATCH_WORKSPACE_ID && tab.topicId === topicId && tab.id === sourceTabId && tab.layout.activeRegionId === sourceRegionId)
  })
  const { topics, error: directoryError } = useScratchTopics(SCRATCH_WORKSPACE_ID)
  const motes = scratchMoteTopics(topics)
  const selectedMote = motes.find(mote => mote.id === topicId)
  const scratch = useAppStore(state => state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID))
  const archive = useMoteArchiveAction(scratch)
  const moteName = selectedMote?.title ?? 'Saved Mote'
  const directoryIssue = directoryError ?? (topics !== null && !selectedMote ? 'The selected Mote was not found in the current directory read.' : null)
  const archiveIssue = moteArchiveIssue(selectedMote)
  const [pending, setPending] = useState(false)
  const [issue, setIssue] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<Submission>()
  const inFlight = useRef(false)
  const scope = JSON.stringify([workspace?.id, workspace?.hostId, workspace?.path, sourceTabId, sourceRegionId, topicId])
  const currentScope = useRef(scope); currentScope.current = scope
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  useEffect(() => { setIssue(null) }, [scope, prompt])
  const main = role(selectedMote)?.conversation
  const submitted = receipt?.scope === scope && receipt.prompt === prompt &&
    (!selectedMote || sameMoteDefaultConversation(receipt.conversation, main)) ? receipt : undefined
  const hasDraft = Boolean(prompt.trim())
  const action = hasDraft ? 'Create Agent via' : 'Open'
  async function createWithMote() {
    if (inFlight.current || disabled) return
    const capturedScope = scope
    const requestedTabId = main?.tabId ?? tabId
    if (!hasDraft || submitted) {
      requestPmoTeamsTopicFloatingOpen(submitted?.target ?? { targetTopicId: topicId })
      return
    }
    const originalTab = requestedTabId ? useAppStore.getState().tabs[requestedTabId] : undefined
    const originalLauncher = originalTab?.regions[originalTab.layout.activeRegionId]
    const sourceStillOwned = () => {
      if (!active.current || currentScope.current !== capturedScope) return false
      if (!sourceTabId || !sourceRegionId) return true
      const source = useAppStore.getState().tabs[sourceTabId]?.regions[sourceRegionId]
      return source?.kind === 'launcher' && source.workspaceId === workspace?.id
    }
    inFlight.current = true
    setPending(true); setIssue(null)
    try {
      assertSource?.()
      const prepared = await api.scratch.ensureMote(SCRATCH_WORKSPACE_ID, topicId)
      if (!sourceStillOwned()) return
      assertSource?.()
      if (prepared.id !== topicId) throw new Error('The selected Mote could not be confirmed.')
      checkRole(selectedMote, prepared)
      const defaults = role(prepared)
      const targetTabId = defaults?.conversation?.tabId ?? requestedTabId
      await useAppStore.getState().openScratchTopic(topicId, SCRATCH_WORKSPACE_ID, { reveal: false, ...(targetTabId ? { tabId: targetTabId } : {}) })
      if (!sourceStillOwned()) return
      assertSource?.()
      const state = useAppStore.getState()
      const current = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)?.find(topic => topic.id === topicId)
      if (current && current !== selectedMote) checkRole(prepared, current)
      const { conversation, issue } = moteDefaultConversation(state, prepared, SCRATCH_WORKSPACE_ID)
      if (issue || defaults?.conversation && !conversation) throw new Error(issue ?? 'Check the saved main Agent in the Mote profile.')
      const id = conversation?.tabId ?? targetTabId ?? pmoTeamsTopicFloatingTargetTabId({ open: false, preview: false, targetTopicId: topicId },
        state.tabs, state.layouts[SCRATCH_WORKSPACE_ID], state.agentFocus.pmo.sessionId)
      const tab = id ? state.tabs[id] : undefined
      const region = tab?.regions[conversation?.regionId ?? tab.layout.activeRegionId]
      if (!tab || tab.workspaceId !== SCRATCH_WORKSPACE_ID || tab.topicId !== topicId ||
          (conversation ? region?.kind !== 'agent' : region?.kind !== 'launcher')) {
        throw new Error('Choose the main Agent in the Mote profile. Your request remains in the Launcher.')
      }
      const context = renderAmuxProtocol('launcher-mote', 'create', {
        project: workspace?.name ?? 'Unselected', host: workspace?.hostId ?? 'Unknown',
        directory: workspace?.path ?? 'Unknown', request: prompt
      })
      if (region?.kind === 'agent') {
        if (!state.send(region.sessionId, context, error => {
          if (sourceStillOwned()) setIssue(presentError(error))
        }, 'manual')) throw new Error('The selected Mote could not queue the creation request.')
      } else if (region?.kind === 'launcher') {
        if (originalTab && (originalLauncher?.kind !== 'launcher' || region.regionId !== originalLauncher.regionId ||
            originalLauncher.executorId !== region.executorId) ||
            moteHasAgent(state, topicId)) {
          throw new Error('Review the original Mote input and choose its main Agent before creating another conversation.')
        }
        const { executorId, issue } = newMoteExecutorChoice(state, defaults, region.executorId)
        if (issue) throw new Error(issue)
        const layout = state.layouts[SCRATCH_WORKSPACE_ID]
        const groupId = layout ? tabGroupForTab(layout, tab.id) : null
        if (!executorId || !groupId) throw new Error('Configure an Agent Executor to start the selected Mote. Both drafts are kept.')
        await state.launchAgent(executorId, context, groupId, { tabId: tab.id, regionId: region.regionId })
        const currentTarget = useAppStore.getState().tabs[tab.id]
        if (!sourceStillOwned() || currentTarget?.topicId !== topicId || currentTarget.layout.activeRegionId !== region.regionId) return
      }
      // Queue admission / initial prompt submission is not proof that a new Agent was created.
      // Neither Composer draft participates in this request, so both remain independently editable.
      const target = { targetTopicId: topicId, targetTabId: tab.id,
        ...(conversation ? { reference: moteConversationReference(conversation) } : {}) }
      setReceipt({ scope, prompt, status: conversation ? 'queued' : 'submitted', target, conversation })
      requestPmoTeamsTopicFloatingOpen(target)
    } catch (error) {
      if (active.current && currentScope.current === capturedScope) {
        setIssue(presentError(error))
      }
    } finally { inFlight.current = false; if (active.current) setPending(false) }
  }
  // The coordinator already owns this input. Sending it into itself would recursively duplicate
  // the request; the original floating chooser remains the way to select another Mote.
  if (sourceIsTarget) return null
  return <div className="launcher-mote">
    <div className="launcher-mote__actions"><button type="button" className="launcher-mote__create" disabled={disabled || pending} aria-label={pending ? `Submitting to ${moteName}` : submitted ? `Open ${moteName}: request ${submitted.status}` : `${action} ${moteName}`} title={`${hasDraft && !submitted ? 'Delegate Agent creation to' : 'Open'} ${moteName}`} onClick={() => { void createWithMote() }}>
      {pending ? <ThemeStatusLoadingIcon animation="spin" size={13} /> : submitted ? <ThemeStatusAcceptedIcon size={13} /> : null}<span>{pending ? 'Submitting…' : submitted ? `Request ${submitted.status}` : action}</span>
    </button>
    <MoteActionChooser motes={motes} topicId={topicId} pending={pending} onSelect={selectMote} /></div>
    {selectedMote?.moteArchive?.state === 'archived' ? <div className="launcher-mote__archive" role="status">
      <span>Archived · You can still create with this Mote.</span>
      <Button type="button" disabled={archive.pending === topicId} onClick={() => void archive.change(selectedMote, false)}>Restore Mote</Button>
    </div> : null}
    {directoryIssue ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: {
      step: directoryError ? 'Mote directory read needs attention' : 'Selected Mote directory is unconfirmed', mode: `${directoryIssue}${archiveIssue ? ` Mote archive state is unconfirmed: ${archiveIssue}` : ''}${archive.failure ? ` ${archive.failure.action} for ${archive.failure.title} was not confirmed: ${archive.failure.message}` : ''} Your saved selection is kept; you can still open this Mote or choose another.`,
      restore: archive.failure ? `Refresh the directory, then retry ${archive.failure.action.toLowerCase()} for ${archive.failure.title}.` : 'Refresh the directory to confirm the same Mote.'
    } }} actions={<Button type="button" onClick={() => void useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID, true)}>Retry directory</Button>} /> : null}
    {!directoryIssue ? <MoteArchiveNotice workspaceId={SCRATCH_WORKSPACE_ID} issue={archive.issue} failure={archive.failure} /> : null}
    {!directoryIssue ? <MoteArchiveNotice workspaceId={SCRATCH_WORKSPACE_ID} issue={archiveIssue} targetName={moteName} /> : null}
    {issue ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: { step: `Creation handoff to ${moteName} is unconfirmed`, mode: `${issue} Both original drafts and the current project are kept.`, restore: 'Open the selected Mote to inspect its request queue and launch status before retrying.' } }} /> : null}
  </div>
}

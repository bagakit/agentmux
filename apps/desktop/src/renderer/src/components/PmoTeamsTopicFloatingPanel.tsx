import { Button } from '@agentmux/client-ui/components/Button'
import '../styles/mote-primary-agent.css'
import { mintObjectId } from '@agentmux/core/object-id'
import { parseAgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import { useConversationView } from '@agentmux/client-ui/use-conversation-view'
import { isNeedsYouState } from '@agentmux/client-ui/attention-vocabulary'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import type { ScratchTopicSnapshot } from '../../../shared/contracts'
import { MOTE_SOUL_PATH, PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, isMoteNewTarget, moteArchiveIssue, moteDirectoryTopics, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { homeZoneId, originalTopicAddress, spatialSources } from '../../../shared/space-addresses'
import { api } from '../lib/api'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { scratchMoteTopics, scratchTopicKind, scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { keepPmoTeamsTopicFloatingPreview, leavePmoTeamsTopicFloatingPreview, pinPmoTeamsTopicFloating,
  createPmoTeamsTopicTargetSelector, requestPmoTeamsTopicFloatingClose, requestPmoTeamsTopicFloatingOpen, PMO_FLOATING_TAB_SLOT_PREFIX,
  readPmoTeamsTopicFloatingState, subscribePmoTeamsTopicFloatingState, pmoTeamsTopicFloatingTargetTopicId,
  requestAgentConversationFloatingOpen, initializeMoteFloatingPreferences, moteFloatingPreferencesReady,
  pmoTeamsTopicFloatingAgentIssue, DEFAULT_MOTE_FLOATING_SIZE, resolvePmoTeamsTopicFloatingSize, editMoteInboxGroups, type PmoTeamsTopicFloatingSize,
  type PmoTeamsTopicFloatingState } from '../lib/pmo-teams-topic-floating'
import { moteTargetStatusFact, usePmoTeamsTopicTarget } from '../lib/pmo-teams-topic-target'
import { pmoFocusSessionId } from '../lib/agent-focus'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { agentSessionPresentationIndex, sessionPresentationById } from '../lib/session-presentation'
import { useAppStore } from '../store'
import { WorkspaceWorkbench } from './WorkspaceWorkbench'
import { MoteWorkface } from './MoteWorkface'
import { DesktopMoteGroup, DesktopMoteGroupRow, MoteRailTime, useDesktopGroupMotes } from './DesktopMoteGroup'
import type { MoteGroupSummary } from '@agentmux/core/mote/group'
import { useMoteGroups, type MoteGroupReadingPositions } from '@agentmux/client-ui/components/MoteGroupConversation'
import { MoteProfilePopover } from './MoteProfilePopover'
import { WorkbenchPresentationContext } from '../lib/workbench-presentation'
import { StatusDot } from './StatusDot'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { topicSpaceIconTarget, type SpaceIconTarget } from '../lib/space-object-appearance'
import { useMoteWorkfaceScope, type MoteWorkfaceScope } from '../lib/mote-workface'
import { confirmedMoteDestination, openMoteMaterial } from '../lib/mote-materials-actions'
import { fileExplorerContains } from '../lib/file-explorer-scope'
import { SpaceIconPicker } from './SpaceIconPicker'
import { MoteRenameDialog } from './MoteRenameDialog'
import { SpaceObjectContextMenu } from './SpaceObjectContextMenu'
import { MoteInboxMenuActions, MoteInboxGroupActions, MoteInboxGroupEditor, type MoteInboxGroupEditorIntent } from './MoteInboxOrganizer'
import { emptyMoteInboxGroups, groupMoteInbox, MOTE_INBOX_PIN_SCOPE, moteInboxKey, moveMoteInboxItem, type MoteInboxGroup, type MoteInboxGroups } from '../lib/mote-inbox-organization'
import { linkedMoteKey, type LinkedMote } from '../lib/linked-mote-contract'
import { DesktopLinkedMoteRow, LinkMoteAction } from './DesktopLinkedMote'
import { MoteArchiveNotice, useMoteArchiveAction } from './MoteArchiveNotice'
import { primaryMoteHasBot } from '../lib/primary-mote-executor'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { workbenchProjectionSlotId, workbenchZoneUnplacedGroupId, workbenchProjectionLocationsMatchOwner, type WorkbenchProjectionSelection } from '../lib/workbench-projection'
import type { MoteWorkbenchProjectionResult } from '../lib/mote-workbench-projection'
import { workbenchDisplayReferenceMatches } from '../lib/workbench-resource-display'
import { spatialCatalog } from '../lib/space-agent-control'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { contextOperationKey, type MoteContextFailure, type MoteContextOperation, type MoteContextTarget } from '../../../shared/mote-context-observation'
import { MoteContextStatus } from './MoteContextStatus'
import { formatSessionAddress } from '@agentmux/core/sharing'
import type { PmoTeamsTopicTarget } from '../lib/pmo-teams-topic-target'

const ThemeMoteGroupNewIcon = semanticIconComponent('action.add-item')
const ThemeStatusNeutralIcon = semanticIconComponent('status.neutral')
const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')
const ThemeNeedsInputIcon = semanticIconComponent('status.needs-input')
const ThemeConversationIcon = semanticIconComponent('object.conversation')
const ThemeProfileIcon = semanticIconComponent('object.contact')
const ThemeActionArchiveIcon = semanticIconComponent('action.archive')
const ThemeLayoutCloseLeftIcon = semanticIconComponent('layout.close-left')
const ThemeLayoutOpenLeftIcon = semanticIconComponent('layout.open-left')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeNavigationSpaceIcon = semanticIconComponent('navigation.space')
const ThemeInboxFolderIcon = semanticIconComponent('object.folder')
const ThemeInboxPinIcon = semanticIconComponent('action.pin')
const ThemeInboxChevronIcon = semanticIconComponent('navigation.down')
const noLinkedMotes: readonly LinkedMote[] = []

/** The shared workbench presents the exact original Agent, including Project Agents. */
function OriginalAgentConversation({ floating, target, projectionState, visible, onSelect }: {
  floating: PmoTeamsTopicFloatingState; target: PmoTeamsTopicTarget; projectionState?: MoteWorkbenchProjectionResult | undefined
  visible: boolean; onSelect(reference: WorkbenchProjectionSelection): void
}) {
  const agent = floating.agentTarget!
  const session = useAppStore(state => agent.agentSessionId ? agentSessionPresentationIndex(state.sessions).get(agent.agentSessionId)?.find(item =>
    item.control.agentSessionId === agent.agentSessionId && (!agent.hostId || item.control.hostId === agent.hostId)) : undefined)
  const tabs = useAppStore(state => state.tabs)
  const choices = useMemo(() => {
    const catalog = projectionState?.catalog
    if (!catalog || !session) return []
    return catalog.locations.filter(location => {
      const region = tabs[location.tabId]?.regions[location.regionId]
      return region?.kind === 'agent' && region.sessionId === session.id && workbenchProjectionLocationsMatchOwner(catalog, location.tabId, [location])
    })
  }, [projectionState?.catalog, session?.id, tabs])
  const issue = target.identityIssue ?? projectionState?.issue
  return <>
    <div className="workbench-restore-notice mote-context-notice original-agent-conversation" data-original-agent={agent.agentSessionId ?? ''}>
      <strong>{target.label}</strong><span>{target.statusText} · {agent.agentSessionId ?? 'Supervisor 未确认'}</span>
      {floating.entryMessage ? <span role="status">{floating.entryMessage}</span> : null}
      {issue ? <span role="status">{issue}</span> : null}
      {issue ? <>
        <Button type="button" onClick={() => requestAgentConversationFloatingOpen(agent.agentSessionId, agent.hostId, floating.entryMessage, floating.reference ?? undefined, floating.entryContext)}>重新读取原对话</Button>
        {agent.agentSessionId ? <Button type="button" onClick={() => void api.ui.openObjectLink(formatSessionAddress(agent.agentSessionId!))}>读取原 Session</Button> : null}
        {choices.map((reference, index) => <Button type="button" key={JSON.stringify(reference)} onClick={() => onSelect(reference)}>原对话位置 {index + 1}</Button>)}
      </> : null}
    </div>
    {!target.identityIssue && target.tab ? <WorkspaceWorkbench workspaceId={projectionState?.projection?.displayWorkspaceId ?? target.tab.workspaceId}
      {...(target.tab.topicId ? { topicId: target.tab.topicId } : {})} topicIsolation="bound-only" viewOwnership="projection"
      projection={projectionState?.projection ?? undefined} viewHostPrefix={PMO_FLOATING_TAB_SLOT_PREFIX}
      retainedTabId={target.tab.id} visible={visible} interactiveResize={false} /> : null}
  </>
}

function capturedContextReference(reference: WorkbenchProjectionSelection | null | undefined): WorkbenchProjectionSelection | null {
  return reference ? { displayWorkspaceId: reference.displayWorkspaceId, groupId: reference.groupId,
    tabId: reference.tabId, regionId: reference.regionId } : null
}
function startContextOperation(target: MoteContextTarget, action: MoteContextOperation['action']) {
  const key = contextOperationKey(target, action)
  const operation: MoteContextOperation = { target, action, state: 'pending', startedAt: Date.now(), settledAt: null,
    failure: useAppStore.getState().moteContextOperations[key]?.failure ?? null }
  useAppStore.setState(state => ({ moteContextOperations: { ...state.moteContextOperations, [key]: operation } }))
  return operation
}
function settleContextOperation(operation: MoteContextOperation, state: MoteContextOperation['state'], failure?: MoteContextFailure | null) {
  const key = contextOperationKey(operation.target, operation.action)
  useAppStore.setState(current => current.moteContextOperations[key] !== operation ? current : ({
    moteContextOperations: { ...current.moteContextOperations, [key]: { ...operation, state, settledAt: Date.now(),
      failure: failure === undefined ? operation.failure : failure } }
  }))
}

function moteRailSession(primary: { hostId: string; sessionId: string } | undefined) {
  return primary ? JSON.stringify([primary.hostId, primary.sessionId]) : null
}

type MoteSpaceFile = { scope: MoteWorkfaceScope; path: string }
type MoteSpaceAction = 'space' | 'persona' | MoteSpaceFile
type OpenMoteSpace = (topicId?: string, tabId?: string, action?: MoteSpaceAction) => Promise<WorkbenchProjectionSelection | undefined>

function MoteConversationPreview({ id, name, primary, emptyLabel, needsInput, onLatest }: {
  onLatest(key: string, at: number): void
  id: string; name: string; primary: { hostId: string; sessionId: string } | undefined; emptyLabel: string; needsInput: boolean
}) {
  const node = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const hostId = primary?.hostId, agentSessionId = primary?.sessionId
  const reference = useMemo(() => hostId && agentSessionId ? { hostId, agentSessionId } : undefined, [hostId, agentSessionId])
  useEffect(() => {
    if (!reference || !node.current) return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting === true),
      { root: node.current.closest('.mote-chooser__choices') })
    observer.observe(node.current)
    return () => observer.disconnect()
  }, [reference])
  const view = useConversationView(api.conversation, reference, visible, { limit: 24 })
  const message = useMemo(() => {
    const records = view.reading?.records ?? []
    for (let index = records.length - 1; index >= 0; index--) {
      const record = records[index]!
      const recordedReply = record.role === 'observation' && record.kind === 'assistant-message'
      if ((!recordedReply && record.role !== 'message') || record.author?.kind === 'system') continue
      const body = parseAgentMuxMessagePrefix(record.content)?.body ?? record.content
      const text = body.trim().slice(0, 240).replace(/\s+/gu, ' ')
      if (text) return { text, recordedAt: record.recordedAt }
    }
    return null
  }, [view.reading])
  const unknown = !!(view.error || view.observationError)
  const complete = !view.hasMore && view.snapshot?.coverage.length && view.snapshot.coverage.every(source =>
    source.current === 'complete-through-cut' && source.earlier === 'complete')
  const label = !primary ? emptyLabel : unknown ? '状态待确认' : complete ? '暂无消息' : view.snapshot ? '近期无文字消息' : '读取中…'
  const date = message?.recordedAt === undefined ? null : new Date(message.recordedAt)
  const time = date && Number.isFinite(date.getTime()) ? date : null
  const recordedAt = time?.getTime()
  useEffect(() => {
    const session = moteRailSession(primary)
    if (session && recordedAt !== undefined) onLatest(session, recordedAt)
  }, [onLatest, recordedAt, primary])
  return <>
    <span className="mote-chooser__headline">
      <span className="mote-chooser__name"><strong>{name}</strong></span>
      {needsInput && <span className="mote-chooser__attention" title="Needs your input" aria-hidden="true"><ThemeNeedsInputIcon size={13} /></span>}
      {recordedAt !== undefined ? <MoteRailTime at={recordedAt} id={id + '-time'} /> : <span id={id + '-time'} hidden />}
    </span>
    <span className="mote-chooser__summary">
      <span id={id} ref={node} className="mote-chooser__preview" data-mote-message-preview={message ? 'message' : undefined}
        title={message && unknown ? '最近确认消息 · ' + message.text : message?.text ?? label}>{message?.text ?? label}</span>
      <span className="mote-chooser__profile-hint" aria-hidden="true"><ThemeProfileIcon size={12} />Profile</span>
    </span>
  </>
}

const MoteChoice = memo(function MoteChoice({ topic, selected, savedTabId, onSelect, onIdentity, onArchive, pending, container, currentTopicId, onRename, onAvatar, onOpenSpace, catalog, reference, targetAgent, onReferenceSelect, railMode, onLatest, inboxPinned, inboxGroups, groupId, pinnedInGroup, onMove, onCreateGroup, onPin, onGroupPin }: {
  onLatest(key: string, at: number): void
  inboxPinned: boolean; inboxGroups: readonly MoteInboxGroup[]; groupId?: string | undefined; pinnedInGroup: boolean
  onMove(key: string, groupId?: string): void; onCreateGroup(key: string, name: string): void
  onPin(key: string, topicId: string): void; onGroupPin(key: string, groupId: string, pinned: boolean): void
  catalog?: AgentMuxSpaceCatalog | null | undefined; reference?: WorkbenchProjectionSelection | null | undefined
  targetAgent?: PmoTeamsTopicFloatingState['targetAgent']
  onReferenceSelect(topicId: string, reference: WorkbenchProjectionSelection): void
  topic: ScratchTopicSnapshot; selected: boolean; savedTabId: string | null | undefined
  railMode: 'cards' | 'avatars'
  onSelect(topicId: string, tabId: string | undefined): void
  onIdentity(anchor: HTMLButtonElement | null): void
  onArchive(topic: ScratchTopicSnapshot, archived: boolean): Promise<boolean>; pending: string | null; container(): HTMLElement | null; currentTopicId: string
  onRename(topic: ScratchTopicSnapshot): void; onAvatar(target: SpaceIconTarget): void; onOpenSpace: OpenMoteSpace
}) {
  const recent = useAppStore(state => state.recentMoteAgents[topic.id])
  const previewId = useId()
  const primary = topic.quickMode?.status === 'saved' ? topic.quickMode.defaults.conversation : undefined
  const needsInput = useAppStore(state => {
    const matches = primary && agentSessionPresentationIndex(state.sessions).get(primary.sessionId)?.filter(item =>
      item.control.hostId === primary.hostId && item.control.agentSessionId === primary.sessionId)
    const main = matches?.length === 1 ? matches[0] : undefined
    return !!main && main.processState === 'running' && !main.runUnobserved && isNeedsYouState(main.status.state)
  })
  const entry = primary ?? recent
  const selectTab = useMemo(() => createPmoTeamsTopicTargetSelector({ open: false, preview: false,
    targetTopicId: topic.id, targetTabId: selected ? savedTabId : entry?.tabId }), [topic.id, selected, savedTabId, entry])
  const tabId = useAppStore(selectTab)
  const tab = useAppStore(state => {
    const candidate = tabId ? state.tabs[tabId] : undefined
    return candidate?.workspaceId === SCRATCH_WORKSPACE_ID && candidate.topicId === topic.id ? candidate : undefined
  })
  const selectedReference = selected ? reference : entry
  const regionId = selectedReference ? selectedReference.tabId === tabId ? selectedReference.regionId : undefined
    : selectedReference === null ? undefined : tab?.layout.activeRegionId
  const rawRegion = regionId ? tab?.regions[regionId] : undefined
  const observedSession = useAppStore(state => rawRegion?.kind === 'agent' ? sessionPresentationById(state.sessions).get(rawRegion.sessionId) : undefined)
  const identityIssue = pmoTeamsTopicFloatingAgentIssue({ open: false, preview: false,
    reference: selectedReference, targetAgent: selected ? targetAgent : primary
      ? { hostId: primary.hostId, sessionId: primary.sessionId, presentationSessionId: observedSession?.id ?? primary.sessionId } : recent },
    tab, observedSession)
  const region = identityIssue ? undefined : rawRegion, session = identityIssue ? undefined : observedSession
  const workspace = useAppStore(state => state.config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID))
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const iconTarget = useMemo(() => workspace ? topicSpaceIconTarget(workspace, topic, bindings) : undefined, [workspace, topic, bindings])
  const scope = useMoteWorkfaceScope(SCRATCH_WORKSPACE_ID, topic.id)
  const fileReference = useMemo(() => {
    if (selected && reference !== undefined) return reference?.tabId === tabId ? reference : null
    const candidates = catalog?.locations.filter(location => location.tabId === tabId && location.regionId === regionId) ?? []
    return candidates.length === 1 ? candidates[0] : null
  }, [selected, reference, catalog, tabId, regionId])
  const manualIcon = useAppStore(state => iconTarget ? state.spaceObjectIcons[iconTarget.key] ?? null : null)
  const retainedPrimaryBot = useAppStore(state => topic.id === PMO_TEAMS_TOPIC_ID && primaryMoteHasBot(state))
  const target = identityIssue ? null : moteTargetStatusFact(tab, session, tabId, regionId ?? null)
  // A retained primary bot with no saved target is a target whose Agent is not yet known, not an empty Mote.
  const pendingPrimary = retainedPrimaryBot && target?.kind === 'no-target'
  const status = !target ? 'Original Agent retained' : pendingPrimary ? 'Status unknown' : target.label
  const identityStatus = (topic.moteArchive?.state === 'archived' ? 'Archived · ' : '') + (topic.id === PMO_TEAMS_TOPIC_ID ? 'Primary · ' : '') + status
  const restoring = Boolean(pendingPrimary || tabId && (!tab || !region || region.kind === 'agent' && !session))
  const choice = <div className="mote-chooser__row" data-mote-row={topic.id}>
    <MoteProfilePopover workspaceId={SCRATCH_WORKSPACE_ID} topicId={topic.id} reference={fileReference}
      active onReferenceSelect={onReferenceSelect} onOpenInSpace={(scope, path) => onOpenSpace(scope.topic.id, tabId, { scope, path })}
      avatar={{ label: topic.title, content: <>
        <SpaceObjectIcon kind={iconTarget?.kind ?? 'mote'} name={topic.title} manualIcon={manualIcon}
          moteSessionId={region?.kind === 'agent' ? region.sessionId : undefined} moteHostId={workspace?.hostId}
          moteAvailability={(!tabId || region?.kind === 'launcher') && !retainedPrimaryBot ? 'no-agent' : 'restoring'}
          avatarObjectKey={iconTarget?.key} avatarWorkspaceId={iconTarget?.avatarTarget?.workspaceId} avatarTopicId={iconTarget?.avatarTarget?.topicId} />
        <span className="mote-chooser__status" title={identityStatus}>
          {session ? <StatusDot status={session.status} /> : <span className="mote-chooser__availability" data-mote-availability={restoring ? 'restoring' : 'no-agent'} aria-hidden="true">
            {restoring ? <ThemeStatusUnknownIcon size={7} /> : <ThemeStatusNeutralIcon size={7} />}
          </span>}
        </span>
      </> }} />
    <button type="button" className="mote-chooser__choice" data-mote-topic-id={topic.id} data-space-icon-target={iconTarget?.key}
    data-mote-target-tab={tabId} data-mote-status={status} data-mote-attention={needsInput ? 'needs-input' : undefined} aria-pressed={selected}
    aria-label={topic.title + ' · ' + identityStatus + (needsInput ? ' · Needs your input' : '')}
    aria-describedby={railMode === 'cards' ? previewId + ' ' + previewId + '-time' : undefined} onClick={() => onSelect(topic.id, undefined)}
    onPointerEnter={event => { if (event.pointerType === 'mouse') onIdentity(event.currentTarget) }}
    onPointerLeave={() => onIdentity(null)} onFocus={event => onIdentity(event.currentTarget)} onBlur={() => onIdentity(null)}>
      {railMode === 'avatars' ? needsInput ? <ThemeNeedsInputIcon className="mote-chooser__attention" size={15} aria-hidden />
        : <ThemeConversationIcon size={13} aria-hidden />
        : <MoteConversationPreview key={primary ? JSON.stringify([primary.hostId, primary.sessionId]) : undefined} id={previewId} name={topic.title}
          primary={primary} onLatest={onLatest} emptyLabel={!pendingPrimary && (target?.kind === 'no-target' || region?.kind === 'launcher') ? '暂无消息' : '状态待确认'} needsInput={needsInput} />}
    </button>
  </div>
  const organizationKey = moteInboxKey({ kind: 'mote', topicId: topic.id })
  const inboxActions = <MoteInboxMenuActions pinned={inboxPinned} groups={inboxGroups} groupId={groupId}
    {...(groupId ? { groupPin: { pinned: pinnedInGroup, toggle: () => onGroupPin(organizationKey, groupId, !pinnedInGroup) } } : {})}
    onPin={() => onPin(organizationKey, topic.id)} onMove={id => onMove(organizationKey, id)} onCreate={() => onCreateGroup(organizationKey, topic.title)} />
  return <SpaceObjectContextMenu target={iconTarget ?? null} container={container} language="zh-CN" onChangeIcon={onAvatar} extraActions={inboxActions} moteActions={iconTarget ? {
    onRename: () => onRename(topic), onEdit: () => {
      if (scope && fileReference) void openMoteMaterial(scope, `${scope.rootPath}/${MOTE_SOUL_PATH}`, { floating: true, reference: fileReference })
        .catch(error => useAppStore.getState().reportError(error))
      else onOpenSpace(topic.id, tabId, 'persona')
    },
    onNewDiscussion: () => { const state = useAppStore.getState(), layout = state.layouts[SCRATCH_WORKSPACE_ID]
      if (!layout) return
      const id = state.openLauncher({ workspaceId: SCRATCH_WORKSPACE_ID, tabGroupId: layout.activeGroupId, topicId: topic.id, reveal: false })
      if (id) onSelect(topic.id, id)
    }, onOpenSpace: () => onOpenSpace(topic.id, tabId)
  } : undefined} moteArchive={{
    archived: topic.moteArchive?.state === 'archived', disabled: pending === topic.id || topic.id === PMO_TEAMS_TOPIC_ID || !topic.moteArchive || topic.moteArchive.state === 'unknown',
    ...(topic.id === PMO_TEAMS_TOPIC_ID ? { reason: '主 Mote 无法归档' } : {}),
    onChange: () => onArchive(topic, topic.moteArchive?.state !== 'archived'),
    returnFocus: () => {
      const panel = container(), resource = useAppStore.getState().config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
      if (!panel?.matches(':popover-open') || panel.dataset.moteTargetTopic !== currentTopicId || resource?.hostId !== workspace?.hostId || resource?.path !== workspace?.path) return null
      return panel.querySelector<HTMLButtonElement>(`[data-mote-archived="${topic.id}"] button`) ?? panel.querySelector<HTMLButtonElement>('.mote-chooser__archive')
    }
  }}>{choice}</SpaceObjectContextMenu>
})
function MoteIdentityTip({ anchor, footer = false }: { anchor: HTMLButtonElement; footer?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [label, setLabel] = useState(anchor.dataset.moteActionTip ?? anchor.getAttribute('aria-label') ?? '')
  useLayoutEffect(() => {
    const tooltip = ref.current, boundary = anchor.closest<HTMLElement>('[data-pmo-teams-topic-floating]')
    if (!tooltip || !boundary) return
    let disposed = false
    const sync = () => setLabel(anchor.dataset.moteActionTip ?? anchor.getAttribute('aria-label') ?? '')
    const observer = new MutationObserver(sync)
    observer.observe(anchor, { attributes: true, attributeFilter: ['aria-label', 'data-mote-action-tip'] }); sync()
    const position = async () => {
      const result = await computePosition(anchor, tooltip, { placement: footer ? 'top' : 'bottom-start', strategy: 'fixed',
        middleware: [offset(footer ? 6 : 12), flip({ boundary, padding: 8 }), shift({ boundary, padding: 8 })] })
      if (!disposed) Object.assign(tooltip.style, { left: result.x + 'px', top: result.y + 'px' })
    }
    const stop = autoUpdate(anchor, tooltip, () => { void position() })
    return () => { disposed = true; observer.disconnect(); stop() }
  }, [anchor, footer])
  return <div ref={ref} role="tooltip" className="mote-chooser__identity">{label}</div>
}

const MoteChooser = memo(function MoteChooser({ topics, topicId, tabId, railMode, onToggleMode, onSelect, onClose, onArchive, pending, container, onRename, onAvatar, onOpenMoteSpace, catalog, reference, targetAgent, onReferenceSelect, groups, selectedGroupId, openGroup, renderGroupMoteAvatar, groupFooter, groupActions, groupActive, inbox = emptyMoteInboxGroups, linkedMotes = noLinkedMotes }: {
  groups: readonly MoteGroupSummary[]; selectedGroupId: string | undefined; groupFooter?: React.ReactNode; groupActions?: React.ReactNode; groupActive: boolean
  openGroup(groupId: string, members: boolean, trigger: HTMLButtonElement): void
  renderGroupMoteAvatar: Parameters<typeof DesktopMoteGroupRow>[0]['renderMoteAvatar']
  inbox?: MoteInboxGroups | undefined
  linkedMotes?: readonly LinkedMote[] | undefined
  catalog?: AgentMuxSpaceCatalog | null | undefined; reference?: WorkbenchProjectionSelection | null | undefined
  targetAgent?: PmoTeamsTopicFloatingState['targetAgent']
  onReferenceSelect(topicId: string, reference: WorkbenchProjectionSelection): void
  topics: readonly ScratchTopicSnapshot[]; topicId: string; tabId: string | null | undefined
  railMode: 'cards' | 'avatars'; onToggleMode(): void
  onSelect(topicId: string, tabId: string | undefined): void; onClose(): void
  onArchive(topic: ScratchTopicSnapshot, archived: boolean): Promise<boolean>; pending: string | null; container(): HTMLElement | null
  onRename(topic: ScratchTopicSnapshot): void; onAvatar(target: SpaceIconTarget): void; onOpenMoteSpace: OpenMoteSpace
}) {
  const [showArchived, setShowArchived] = useState(false)
  const [organizationIntent, setOrganizationIntent] = useState<MoteInboxGroupEditorIntent | null>(null)
  const rail = useRef<HTMLDivElement>(null)
  const organizationButton = useRef<HTMLButtonElement>(null)
  const [latest, setLatest] = useState(new Map<string, number>())
  const onLatest = useCallback((session: string, time: number) => setLatest(previous => previous.get(session) === time ? previous : new Map(previous).set(session, time)), [])
  const pinnedMotes = useAppStore(state => state.pinnedItems[SCRATCH_WORKSPACE_ID])
  const pinnedInbox = useAppStore(state => state.pinnedItems[MOTE_INBOX_PIN_SCOPE])
  const rows = useMemo(() => [
    ...(showArchived ? topics : moteDirectoryTopics(topics, 'new-targets')).map(topic => {
      const session = moteRailSession(topic.quickMode?.status === 'saved' ? topic.quickMode.defaults.conversation : undefined)
      const key = moteInboxKey({ kind: 'mote', topicId: topic.id })
      return { kind: 'mote' as const, topic, key, name: topic.title,
        pinned: pinnedMotes?.includes(topic.id) === true, at: session ? latest.get(session) ?? 0 : 0, priority: topic.id === PMO_TEAMS_TOPIC_ID ? 1 : 0 }
    }),
    ...groups.map(group => {
      const key = moteInboxKey({ kind: 'group', groupId: group.id })
      return { kind: 'group' as const, group, key, name: group.name,
        pinned: pinnedInbox?.includes(key) === true, at: group.lastMessage?.createdAt ?? 0, priority: 0 }
    }),
    ...linkedMotes.map(entry => {
      const key = linkedMoteKey(entry)
      return { kind: 'linked-mote' as const, entry, key, name: entry.name, pinned: pinnedInbox?.includes(key) === true, at: 0, priority: 0 }
    })
  ].sort((a, b) => b.priority - a.priority || b.at - a.at), [groups, latest, linkedMotes, pinnedMotes, pinnedInbox, showArchived, topics])
  const sections = useMemo(() => groupMoteInbox(rows, inbox), [rows, inbox])
  const inboxGroupsById = useMemo(() => new Map(inbox.groups.map(group => [group.id, group])), [inbox.groups])
  const focusItem = useCallback((key: string, onPin = false) => {
    const item = Array.from(rail.current?.querySelectorAll<HTMLElement>('[data-mote-inbox-item]') ?? []).find(element => element.dataset.moteInboxItem === key)
    const active = rail.current?.ownerDocument.activeElement
    if (onPin && !item?.hidden && item?.contains(active ?? null)) return
    const header = item?.hidden && Array.from(rail.current?.querySelectorAll<HTMLButtonElement>('[data-mote-inbox-group]') ?? [])
      .find(button => button.dataset.moteInboxGroup === item.dataset.moteInboxParent)
    const next = header || item?.querySelector<HTMLButtonElement>('.mote-chooser__choice') || organizationButton.current
    next?.focus({ preventScroll: true })
  }, [])
  const togglePin = useCallback((key: string, topicId?: string) => {
    useAppStore.getState().togglePinnedItem(topicId ? SCRATCH_WORKSPACE_ID : MOTE_INBOX_PIN_SCOPE, topicId ?? key)
    requestAnimationFrame(() => focusItem(key, true))
  }, [focusItem])
  const setGroupPin = useCallback((key: string, groupId: string, pinned: boolean) => {
    editMoteInboxGroups(current => current.membership[key] === groupId ? { ...current,
      groups: current.groups.map(group => group.id === groupId
        ? { ...group, pinned: pinned ? [...new Set([...group.pinned ?? [], key])] : group.pinned?.filter(id => id !== key) ?? [] }
        : group)
    } : current)
    requestAnimationFrame(() => focusItem(key, true))
  }, [focusItem])
  const restoreOrganizationFocus = () => {
    if (organizationIntent?.kind === 'create' && organizationIntent.item) { focusItem(organizationIntent.item.key); return }
    const trigger = organizationIntent?.kind === 'rename' ? Array.from(rail.current?.querySelectorAll<HTMLButtonElement>('[data-mote-inbox-group-actions]') ?? [])
      .find(button => button.dataset.moteInboxGroupActions === organizationIntent.group.id) : null
    const next = trigger ?? organizationButton.current
    next?.focus({ preventScroll: true })
  }
  const moveRow = useCallback((key: string, groupId?: string) => {
    pinPmoTeamsTopicFloating()
    editMoteInboxGroups(current => groupId && !current.groups.some(group => group.id === groupId) ? current : moveMoteInboxItem(current, key, groupId))
    requestAnimationFrame(() => focusItem(key))
  }, [focusItem])
  const createGroupForRow = useCallback((key: string, name: string) => {
    pinPmoTeamsTopicFloating()
    requestAnimationFrame(() => setOrganizationIntent({ kind: 'create', item: { key, name } }))
  }, [])
  const renderRow = (row: (typeof rows)[number]) => {
    const group = inboxGroupsById.get(inbox.membership[row.key] ?? '')
    const pinnedInGroup = group?.pinned?.includes(row.key) === true
    if (row.kind === 'mote') return <MoteChoice topic={row.topic} selected={!groupActive && row.topic.id === topicId} savedTabId={tabId}
      railMode={railMode} onLatest={onLatest} onSelect={onSelect} onIdentity={showIdentity} onArchive={onArchive} pending={pending} container={container}
      currentTopicId={topicId} onRename={onRename} onAvatar={onAvatar} onOpenSpace={onOpenMoteSpace} catalog={catalog}
      reference={reference} targetAgent={targetAgent} onReferenceSelect={onReferenceSelect} inboxPinned={row.pinned}
      groupId={group?.id} inboxGroups={inbox.groups} pinnedInGroup={pinnedInGroup} onPin={togglePin} onMove={moveRow} onCreateGroup={createGroupForRow} onGroupPin={setGroupPin} />
    const inboxActions = <MoteInboxMenuActions pinned={row.pinned} groups={inbox.groups} groupId={group?.id}
      {...(group ? { groupPin: { pinned: pinnedInGroup, toggle: () => setGroupPin(row.key, group.id, !pinnedInGroup) } } : {})}
      onPin={() => togglePin(row.key)}
      onMove={id => moveRow(row.key, id)} onCreate={() => createGroupForRow(row.key, row.name)} />
    if (row.kind === 'linked-mote') return <DesktopLinkedMoteRow entry={row.entry} avatars={railMode === 'avatars'} container={container}
      inboxActions={inboxActions} onOpened={() => requestPmoTeamsTopicFloatingClose({ restoreFocus: false })} />
    return <DesktopMoteGroupRow group={row.group} selected={selectedGroupId === row.group.id} avatars={railMode === 'avatars'}
      renderMoteAvatar={renderGroupMoteAvatar} open={openGroup} container={container} inboxActions={inboxActions} />
  }
  const [identityAnchor, setIdentityAnchor] = useState<HTMLButtonElement | null>(null)
  const [footerAnchor, setFooterAnchor] = useState<HTMLButtonElement | null>(null)
  const showIdentity = useCallback((anchor: HTMLButtonElement | null) => {
    const name = anchor?.querySelector<HTMLElement>('.mote-chooser__name > strong, .mote-chooser__group-name')
    setIdentityAnchor(anchor && (railMode === 'avatars' || name && name.scrollWidth > name.clientWidth) ? anchor : null)
  }, [railMode])
  return <div className="mote-chooser">
    <div ref={rail} className="mote-chooser__choices" role="group" aria-label="会话" onKeyDown={event => {
      if (isImeOwnedKeyboardEvent(event) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
          (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
      const choices = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.mote-chooser__choice'))
        .filter(button => !button.closest('[hidden]'))
      const index = choices.indexOf(event.target as HTMLButtonElement)
      if (index < 0) return
      event.preventDefault()
      choices[index + (event.key === 'ArrowUp' ? -1 : 1)]?.focus()
    }}>
      {sections.flatMap(section => {
        const group = section.kind === 'group' ? section.group : undefined
        const title = group?.name ?? (section.kind === 'pinned' ? '置顶' : '未分组')
        const showHeading = section.kind !== 'ungrouped' || inbox.groups.length > 0
        const heading = group ? <span className="mote-chooser__group-heading"><button type="button" className="mote-chooser__section-toggle"
          aria-expanded={!group.collapsed} aria-label={title} aria-description={`${section.rows.length} 个会话`} data-mote-inbox-group={group.id}
          onPointerEnter={event => { if (event.pointerType === 'mouse') showIdentity(event.currentTarget) }}
          onPointerLeave={() => showIdentity(null)} onFocus={event => showIdentity(event.currentTarget)} onBlur={() => showIdentity(null)}
          onClick={() => {
            showIdentity(null)
            editMoteInboxGroups(current => ({ ...current, groups: current.groups.map(candidate => {
              if (candidate.id !== group.id) return candidate
              if (!candidate.collapsed) return { ...candidate, collapsed: true }
              const { collapsed: _, ...expanded } = candidate
              return expanded
            }) }))
          }}>
            <span className="mote-chooser__group-mark" data-mote-inbox-tint={group.color ?? 'default'} aria-hidden="true">
              <ThemeInboxFolderIcon size={14} />
            </span>
            <span className="mote-chooser__group-name" dir="auto">{title}</span>
            <small className="mote-chooser__group-count" aria-hidden="true">{section.rows.length}</small>
            <ThemeInboxChevronIcon className="mote-chooser__group-chevron" size={12} aria-hidden="true" />
          </button>
          <MoteInboxGroupActions group={group} container={container} onRename={() => {
            pinPmoTeamsTopicFloating()
            setOrganizationIntent({ kind: 'rename', group })
          }} onRemove={() => {
            editMoteInboxGroups(current => ({ groups: current.groups.filter(candidate => candidate.id !== group.id),
              membership: Object.fromEntries(Object.entries(current.membership).filter(([, id]) => id !== group.id)) }))
            requestAnimationFrame(() => organizationButton.current?.focus({ preventScroll: true }))
          }} /></span>
          : <span className="mote-chooser__section-label" title={title}>
            {section.kind === 'pinned' ? <ThemeInboxPinIcon size={13} /> : null}<span>{title}</span>
          </span>
        return [
          ...(showHeading ? [<h3 className="mote-chooser__section-heading" key={group ? 'heading:' + group.id : section.kind}
            data-mote-inbox-section={section.kind}>{heading}</h3>] : []),
          ...section.rows.map(row => {
            const pinnedInGroup = group?.pinned?.includes(row.key) === true
            return <div key={row.key} className="mote-chooser__item" data-mote-inbox-item={row.key}
              data-mote-inbox-parent={group?.id} data-mote-inbox-placed={section.kind} data-mote-inbox-group-pin={pinnedInGroup || undefined}
              hidden={group?.collapsed}>{renderRow(row)}{pinnedInGroup ? <span role="img" aria-label="已在组内置顶" className="mote-chooser__group-pin">
                <ThemeInboxPinIcon size={12} aria-hidden="true" /></span> : null}</div>
          })
        ]
      })}
      {groupFooter}
    </div>
    <div className="mote-chooser__actions" onPointerOver={event => {
      if (event.pointerType !== 'mouse') return
      const button = (event.target as Element).closest('button')
      if (button?.parentElement === event.currentTarget) setFooterAnchor(button)
    }} onPointerOut={event => {
      const button = (event.target as Element).closest('button')
      if (button && !(event.relatedTarget instanceof Node && button.contains(event.relatedTarget))) setFooterAnchor(null)
    }} onFocus={event => { if (event.target instanceof HTMLButtonElement && event.target.parentElement === event.currentTarget) setFooterAnchor(event.target) }}
      onBlur={() => setFooterAnchor(null)} onClickCapture={() => setFooterAnchor(null)}>
      {groupActions}
      <LinkMoteAction container={container} />
      <button ref={organizationButton} type="button" aria-label="新建分组" onClick={() => {
        pinPmoTeamsTopicFloating()
        setOrganizationIntent({ kind: 'create' })
      }}><ThemeInboxFolderIcon size={15} /></button>
      <button type="button" className="mote-chooser__archive" aria-label="Show archived Motes" data-mote-action-tip={showArchived ? '隐藏已归档的 Mote' : '显示已归档的 Mote'} aria-pressed={showArchived} onClick={() => setShowArchived(value => !value)}><ThemeActionArchiveIcon size={13} /><span>{topics.filter(topic => topic.moteArchive?.state === 'archived').length}</span></button>
      <button type="button" aria-label="Show Mote avatars only" data-mote-action-tip={railMode === 'cards' ? '仅显示头像' : '显示会话列表'} aria-pressed={railMode === 'avatars'} onClick={onToggleMode}>
        {railMode === 'cards' ? <ThemeLayoutCloseLeftIcon size={14} /> : <ThemeLayoutOpenLeftIcon size={14} />}
      </button>
      <button type="button" aria-label="Close Mote" data-mote-action-tip="关闭 Mote 浮窗" onClick={onClose}><ThemeActionCloseIcon size={13} /></button>
    </div>
    {footerAnchor?.isConnected ? <MoteIdentityTip anchor={footerAnchor} footer /> : identityAnchor?.isConnected ? <MoteIdentityTip anchor={identityAnchor} /> : null}
    {organizationIntent ? <MoteInboxGroupEditor intent={organizationIntent} preferences={inbox} container={container}
      onClose={() => setOrganizationIntent(null)} onRestoreFocus={restoreOrganizationFocus} /> : null}
  </div>
})

function foreignFloatOwnsKeyboardEvent(event: KeyboardEvent, panel: HTMLElement | null): boolean {
  // Native auto-popovers can keep focus on their invoker. Escape belongs to
  // that open inner surface even when the event originates outside its body.
  if (Array.from(panel?.querySelectorAll('[popover]') ?? []).some(owner => owner.matches(':popover-open'))) return true
  const owner = event.target instanceof Element
    ? event.target.closest('[data-overlay-layer]:not([data-overlay-layer="window-chrome"]), [popover], [role="dialog"], [role="menu"], [role="listbox"], [role="tooltip"]')
    : null
  return Boolean(owner && owner !== panel && (!owner.hasAttribute('popover') || owner.matches(':popover-open')))
}

export function PmoTeamsTopicFloatingPanel({ floating, setFloating, projectionState }: {
  projectionState?: MoteWorkbenchProjectionResult | undefined
  floating: PmoTeamsTopicFloatingState; setFloating(next: Partial<PmoTeamsTopicFloatingState>): void
}): React.JSX.Element {
  const presentation = useMemo(() => ({ active: floating.open, retainedRegionId: null, surface: 'mote' as const }), [floating.open])
  const scratch = useAppStore(state => state.config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID))
  const openScratchTopic = useAppStore(state => state.openScratchTopic)
  const focusPmoSession = useAppStore(state => state.focusPmoSession)
  const reportError = useAppStore(state => state.reportError)
  const refreshTopics = useAppStore(state => state.refreshScratchTopics)
  const { topics, error: directoryError } = useScratchTopics(SCRATCH_WORKSPACE_ID)
  const motes = useMemo(() => scratchMoteTopics(topics), [topics])
  const archive = useMoteArchiveAction(scratch)
  // A Zone may gain members without selecting one. Explicit empty selection
  // remains the target until a user action supplies an exact Tab/Region.
  const target = usePmoTeamsTopicTarget(floating, floating.targetTabId === null ? undefined : projectionState?.activeReference)
  const tabs = useAppStore(state => state.tabs)
  const discussionChoices = useMemo(() => Object.values(tabs).filter(tab =>
    tab.workspaceId === SCRATCH_WORKSPACE_ID && tab.topicId === target.topicId), [tabs, target.topicId])
  const visible = floating.open || floating.preview
  const [creatingGroup, setCreatingGroup] = useState(false)
  const spaceZoneBindings = useAppStore(state => state.spaceZoneBindings)
  const groupSelection = floating.groupSelection
  const showingGroup = visible && (creatingGroup || Boolean(groupSelection))
  const { identities: groupMoteIdentities, renderAvatar: renderGroupMoteAvatar } = useDesktopGroupMotes(scratch, motes, visible)
  const groupCandidates = useMemo(() => groupMoteIdentities.filter(({ topic }) => isMoteNewTarget(topic)), [groupMoteIdentities])
  const groupTopicCandidates = useMemo(() => showingGroup && scratch ? (topics ?? []).flatMap(topic => {
    if (scratchTopicKind(topic.id, topics) !== 'topic') return []
    const address = originalTopicAddress(scratch, topic, spaceZoneBindings)
    return address ? [{ name: topic.title, topicId: topic.id, target: { ...address,
      expectedResource: { hostId: scratch.hostId, workspaceId: scratch.id, workspacePath: scratch.path } } }] : []
  }) : [], [showingGroup, scratch, topics, spaceZoneBindings])
  const readingMote = visible && !showingGroup
  const groupReadingPositions = useRef<MoteGroupReadingPositions>(new Map())
  const groupDirectory = useMoteGroups(api.moteGroup.call, { enabled: visible })
  const groupOpener = useRef<HTMLButtonElement | null>(null)
  function openGroup(groupId: string, members = false, trigger?: HTMLButtonElement) {
    groupOpener.current = trigger ?? null
    pinPmoTeamsTopicFloating()
    setCreatingGroup(false)
    setFloating({ groupSelection: { groupId, members } })
  }
  function exitGroup(restoreFocus = false) {
    setCreatingGroup(false)
    setFloating({ groupSelection: undefined })
    if (restoreFocus) groupOpener.current?.focus({ preventScroll: true })
    groupOpener.current = null
  }
  const railMode = floating.railMode ?? 'cards'
  const panelRef = useRef<HTMLDivElement>(null)
  const menuContainer = useCallback(() => panelRef.current, [])
  const selectedMote = motes.find(topic => topic.id === target.topicId)
  const floatingRef = useRef(floating); floatingRef.current = floating
  const spaceActionRef = useRef<AbortController | null>(null)
  const [preparationAttempt, setPreparationAttempt] = useState(0)
  const contextOperations = useAppStore(state => state.moteContextOperations)
  const contextTarget: MoteContextTarget | null = scratch ? { workspaceId: SCRATCH_WORKSPACE_ID, hostId: scratch.hostId,
    directoryPath: scratch.path, topicId: target.topicId, tabId: target.tabId ?? null, reference: capturedContextReference(floating.reference) } : null
  const preparation = contextTarget ? contextOperations[contextOperationKey(contextTarget, 'prepare')] : undefined
  const spaceOpening = contextTarget ? contextOperations[contextOperationKey(contextTarget, 'open-space')] : undefined
  const contextFailures = [preparation?.failure, spaceOpening?.failure].filter((failure): failure is MoteContextFailure => Boolean(failure))
  const [renameTarget, setRenameTarget] = useState<ScratchTopicSnapshot | null>(null)
  const [avatarTarget, setAvatarTarget] = useState<SpaceIconTarget | null>(null)
  const actionTopicId = useRef<string | null>(null)
  const returnToMote = useCallback(() => {
    const panel = panelRef.current
    return panel?.matches(':popover-open') ? panel.querySelector<HTMLButtonElement>('[data-mote-topic-id="' + actionTopicId.current + '"]') ?? null : null
  }, [])
  const positionRef = useRef<(() => void) | undefined>(undefined)
  const selectedHome = useAppStore(state => visible && state.mainSurface === 'workbench' &&
    state.workbenchSpaceSelection?.tabId === target.tabId ? state.workbenchSpaceSelection : null)
  const geometryRevision = useRef(0)
  const availableSize = useRef<PmoTeamsTopicFloatingSize>({ width: 0, height: 0 })
  const drag = useRef<{ pointerId: number; handle: HTMLElement; x: number; y: number; left: number; bottom: number;
    start: PmoTeamsTopicFloatingSize; preferred: PmoTeamsTopicFloatingSize; size: PmoTeamsTopicFloatingSize;
    changedX: boolean; changedY: boolean; cursor: string; userSelect: string } | null>(null)
  const frame = useRef<number | null>(null)
  const [resizing, setResizing] = useState(false)
  const paintResize = useCallback((gesture: NonNullable<typeof drag.current>) => {
    const panel = panelRef.current
    if (!panel) return
    geometryRevision.current++
    Object.assign(panel.style, { width: gesture.size.width + 'px', height: gesture.size.height + 'px',
      left: gesture.left + 'px', top: gesture.bottom - gesture.size.height + 'px' })
  }, [])
  const updateResize = useCallback((x: number, y: number) => {
    const gesture = drag.current
    if (!gesture) return
    gesture.changedX = x !== gesture.x; gesture.changedY = y !== gesture.y
    gesture.size = resolvePmoTeamsTopicFloatingSize({ width: gesture.start.width + x - gesture.x,
      height: gesture.start.height + gesture.y - y }, availableSize.current, floatingRef.current.railMode ?? 'cards', window.innerWidth)
  }, [])
  const endResize = useCallback((commit: boolean) => {
    const gesture = drag.current
    if (!gesture) return
    drag.current = null
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
    if (gesture.handle.hasPointerCapture(gesture.pointerId)) gesture.handle.releasePointerCapture(gesture.pointerId)
    document.body.style.cursor = gesture.cursor; document.body.style.userSelect = gesture.userSelect
    setResizing(false)
    // Flush the final pointer before committing; a pending RAF must not leave
    // the released window waiting for asynchronous placement to catch up.
    paintResize(commit ? gesture : { ...gesture, size: resolvePmoTeamsTopicFloatingSize(gesture.preferred,
      availableSize.current, floatingRef.current.railMode ?? 'cards', window.innerWidth) })
    const widthChanged = gesture.changedX && gesture.size.width !== gesture.start.width
    const heightChanged = gesture.changedY && gesture.size.height !== gesture.start.height
    if (commit && (widthChanged || heightChanged)) setFloating({ size: {
      width: widthChanged ? gesture.size.width : gesture.preferred.width,
      height: heightChanged ? gesture.size.height : gesture.preferred.height
    } })
    void positionRef.current?.()
  }, [setFloating, paintResize])
  useEffect(() => {
    const cancel = () => endResize(false)
    const escape = (event: KeyboardEvent) => {
      if (!drag.current || event.key !== 'Escape' || isImeOwnedKeyboardEvent(event)) return
      event.preventDefault(); event.stopImmediatePropagation(); endResize(false)
    }
    window.addEventListener('blur', cancel)
    document.addEventListener('keydown', escape, true)
    return () => { window.removeEventListener('blur', cancel); document.removeEventListener('keydown', escape, true); cancel() }
  }, [endResize])
  useEffect(() => { if (!visible) endResize(false) }, [visible, endResize])

  useEffect(() => () => { spaceActionRef.current?.abort(); spaceActionRef.current = null },
    [floating.open, floating.preview, target.topicId, target.tabId, floating.reference?.displayWorkspaceId,
      floating.reference?.groupId, floating.reference?.tabId, floating.reference?.regionId])
  useEffect(() => {
    if (!readingMote || !floating.open || floating.agentTarget || floating.targetTabId === null) return
    const selected = projectionState?.activeReference
    if (selected) {
      const reference = workbenchDisplayReferenceMatches(useAppStore.getState().layouts[selected.displayWorkspaceId], selected) ? selected : undefined
      if (!floating.targetTopicId || floating.targetTabId !== selected.tabId ||
        reference && JSON.stringify(floating.reference) !== JSON.stringify(reference) || !reference && floating.reference === null)
        setFloating({ targetTopicId: target.topicId, targetTabId: selected.tabId, reference })
      return
    }
    // A missing exact Tab has no proven Topic; do not turn a derived default into saved identity.
    if (!floating.targetTopicId && typeof floating.targetTabId === 'string' && !target.tab) return
    if (!floating.targetTopicId || floating.targetTabId === undefined && target.tabId)
      setFloating({ targetTopicId: target.topicId, ...(target.tabId ? { targetTabId: target.tabId } : {}) })
    else if (floating.targetTabId === undefined && !target.tabId && discussionChoices.length === 0 && motes.some(topic => topic.id === target.topicId))
      setFloating({ targetTabId: null })
  }, [readingMote, floating.open, floating.agentTarget, floating.targetTopicId, floating.targetTabId, target.topicId, target.tabId, target.tab, discussionChoices.length, motes, setFloating, projectionState?.activeReference])
  useEffect(() => {
    const reference = projectionState?.projection?.selection[0]
    if (readingMote && floating.open && floating.targetTabId !== null && floating.reference === undefined && projectionState?.projection?.selectionMode !== undefined && reference?.tabId === target.tabId)
      setFloating({ reference })
  }, [readingMote, floating.open, floating.targetTabId, floating.reference, target.tabId, projectionState?.projection, setFloating])
  useEffect(() => {
    if (readingMote && floating.open && !floating.agentTarget && target.session && pmoFocusSessionId(useAppStore.getState().agentFocus) !== target.session.id) focusPmoSession(target.session.id)
  }, [readingMote, floating.open, floating.agentTarget, target.session, focusPmoSession])
  useEffect(() => {
    if (!readingMote || !floating.open || floating.agentTarget || !scratch || target.identityIssue) return
    let current = true
    const captured: MoteContextTarget = { workspaceId: SCRATCH_WORKSPACE_ID, hostId: scratch.hostId, directoryPath: scratch.path,
      topicId: target.topicId, tabId: target.tabId ?? null, reference: capturedContextReference(floatingRef.current.reference) }
    const operation = startContextOperation(captured, 'prepare')
    let step: MoteContextFailure['step'] = 'ensure-mote'
    void (async () => {
      const receipt = await api.scratch.ensureMote(SCRATCH_WORKSPACE_ID, captured.topicId)
      if (!current) return
      if (receipt.id !== captured.topicId) throw new Error('The original Mote preparation returned a different Topic identity.')
      if (receipt.readError) throw new Error(receipt.readError)
      if (captured.tabId) {
        step = 'read-discussion'
        const confirmed = await openScratchTopic(captured.topicId, SCRATCH_WORKSPACE_ID, { reveal: false, tabId: captured.tabId, reportFailure: false })
        if (!confirmed) throw new Error('The original discussion preparation returned no confirmation.')
      }
      if (current) settleContextOperation(operation, 'confirmed', null)
    })().catch(error => {
        if (current) {
          settleContextOperation(operation, 'unconfirmed', { target: captured, step, cause: presentError(error), observedAt: Date.now() })
        }
      })
    return () => { current = false; settleContextOperation(operation, 'unconfirmed') }
  }, [readingMote, floating.open, floating.agentTarget, scratch, target.topicId, target.tabId, target.identityIssue, preparationAttempt, openScratchTopic])

  useLayoutEffect(() => {
    const panel = panelRef.current
    const anchor = document.querySelector<HTMLButtonElement>('[data-pmo-teams-topic-launcher] button')
    if (!panel) return
    if (!visible) { if (panel.matches(':popover-open')) panel.hidePopover(); return }
    if (!anchor) return
    const homeId = selectedHome?.tabId && selectedHome.groupId ? workbenchProjectionSlotId('workbench-tab-slot', {
      displayWorkspaceId: selectedHome.workspaceId, groupId: selectedHome.groupId, tabId: selectedHome.tabId
    }) : null
    const home = homeId ? document.getElementById(homeId) : null
    let notice: HTMLElement | null = null
    let revealFocus: Element | null = null
    if (!panel.matches(':popover-open')) {
      revealFocus = document.activeElement
      panel.style.visibility = 'hidden'
      ;(panel.showPopover as (options: { source: HTMLButtonElement }) => void).call(panel, { source: anchor })
    }
    let disposed = false
    let pending: number | null = null, computing = false, dirty = false
    const position = () => {
      dirty = true
      if (disposed || computing || pending !== null) return
      pending = requestAnimationFrame(async () => {
        pending = null
        if (disposed) return
        dirty = false; computing = true
        const revision = geometryRevision.current
        try {
          const result = await computePosition(anchor, panel, { placement: 'top-start', strategy: 'fixed', middleware: [offset(6), shift({ padding: 8 }), size({ padding: 8,
              apply({ availableWidth, availableHeight, x, y, rects }) {
                if (disposed) return
                // A borrowed View leaves its recovery instructions in Space. Only clamp the
                // current placement, so returning the View restores the user's preferred size.
                if (notice && !notice.closest('[hidden], [inert]')) {
                  const box = notice.getBoundingClientRect()
                  const bottom = y + rects.floating.height
                  if (box.height && x < box.right && x + rects.floating.width > box.left && box.bottom < bottom - 8) {
                    availableHeight = Math.min(availableHeight, bottom - box.bottom - 8)
                  }
                }
                availableSize.current = { width: availableWidth, height: availableHeight }
                if (revision !== geometryRevision.current) return
                const dimensions = resolvePmoTeamsTopicFloatingSize(drag.current?.size ?? floatingRef.current.size,
                  availableSize.current, floatingRef.current.railMode ?? 'cards', window.innerWidth)
                if (panel.style.width !== dimensions.width + 'px') panel.style.width = dimensions.width + 'px'
                if (panel.style.height !== dimensions.height + 'px') panel.style.height = dimensions.height + 'px'
              }
            })] })
          if (!disposed && !dirty && revision === geometryRevision.current) {
            Object.assign(panel.style, { left: result.x + 'px', top: result.y + 'px', visibility: 'visible' })
            if (floatingRef.current.open && revealFocus && document.activeElement === revealFocus) panel.focus({ preventScroll: true })
            revealFocus = null
            if (drag.current) { drag.current.left = result.x; drag.current.bottom = result.y + drag.current.size.height }
          }
        } finally {
          computing = false
          if (!disposed && dirty) position()
        }
      })
    }
    positionRef.current = position
    // The window owns its size. Observing that same size as a new placement
    // request feeds each drag frame back into a second layout calculation.
    const stop = autoUpdate(anchor, panel, position, { elementResize: false })
    const anchorResize = new ResizeObserver(position)
    anchorResize.observe(anchor)
    // The notice is a portal. Its DOM may arrive after the original slot or be replaced in place.
    const bindNotice = () => {
      const next = home?.querySelector<HTMLElement>(':scope > [data-workbench-borrowed-view-notice="mote"]') ?? null
      if (next === notice) return
      if (notice) anchorResize.unobserve(notice)
      notice = next
      if (notice) anchorResize.observe(notice)
      position()
    }
    const placement = home ? new MutationObserver(bindNotice) : null
    if (home) { placement?.observe(home, { childList: true }); bindNotice() }
    return () => { disposed = true; stop(); placement?.disconnect(); anchorResize.disconnect(); if (pending !== null) cancelAnimationFrame(pending)
      if (positionRef.current === position) positionRef.current = undefined }
  }, [visible, railMode, scratch, topics, selectedHome])
  useLayoutEffect(() => { positionRef.current?.() }, [floating.size?.width, floating.size?.height])
  useEffect(() => {
    if (!visible) return
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) return
      // Escape is terminal input when xterm has focus. Leave it on the native path.
      if (event.target instanceof Element && event.target.closest('.xterm')) return
      if (showingGroup && event.target instanceof Element &&
          event.target.closest('[data-group-local-escape], .mote-group__audience[open], [data-completion-open]')) return
      if (foreignFloatOwnsKeyboardEvent(event, panelRef.current)) return
      event.preventDefault(); event.stopPropagation(); spaceActionRef.current?.abort()
      requestPmoTeamsTopicFloatingClose({ restoreFocus: floatingRef.current.open })
    }
    document.addEventListener('keydown', dismiss, true)
    return () => document.removeEventListener('keydown', dismiss, true)
  }, [visible, showingGroup])
  // Retained Views are React portals whose logical owner stays in App. The
  // operative boundary is this actual DOM surface, including those Views.
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const enter = (event: PointerEvent) => { if (event.pointerType === 'mouse') keepPmoTeamsTopicFloatingPreview() }
    const leave = (event: PointerEvent) => { if (event.pointerType === 'mouse') leavePmoTeamsTopicFloatingPreview() }
    const pin = () => pinPmoTeamsTopicFloating()
    panel.addEventListener('pointerenter', enter)
    panel.addEventListener('pointerleave', leave)
    panel.addEventListener('pointerdown', pin, true)
    panel.addEventListener('focus', pin, true)
    return () => {
      panel.removeEventListener('pointerenter', enter)
      panel.removeEventListener('pointerleave', leave)
      panel.removeEventListener('pointerdown', pin, true)
      panel.removeEventListener('focus', pin, true)
    }
  }, [])

  const selectMote = useCallback((topicId: string, tabId: string | undefined) => {
    spaceActionRef.current?.abort()
    requestPmoTeamsTopicFloatingOpen({ targetTopicId: topicId, ...(tabId ? { targetTabId: tabId } : {}) })
  }, [])
  const selectFileReference = useCallback((topicId: string, reference: WorkbenchProjectionSelection) => {
    setFloating({ targetTopicId: topicId, targetTabId: reference.tabId, reference })
  }, [setFloating])
  const selectDiscussion = useCallback((tabId: string, groupId?: string, explicitDisplayWorkspaceId?: string, explicitRecovery = false) => {
    const state = useAppStore.getState(), current = readPmoTeamsTopicFloatingState() ?? floating
    // Native input focus reports the retained entity, not a placement choice.
    // Keep even an unconfirmed raw reference until the person chooses a Group.
    if (!explicitRecovery && !groupId && current.targetTabId === tabId) return
    const tab = state.tabs[tabId]
    const topicId = pmoTeamsTopicFloatingTargetTopicId(current, state.tabs)
    // This is the display Workspace rendered by the original Workbench below,
    // including its retained-reference workface, not the resource's home guess.
    const displayWorkspaceId = explicitDisplayWorkspaceId ?? projectionState?.projection?.displayWorkspaceId ?? SCRATCH_WORKSPACE_ID
    // The original action may have just created this Tab before React renders
    // its next catalog. Confirm against the original owner's current graph.
    const candidates = [...new Map(spatialCatalog(state, topics ?? []).locations.filter(location => location.tabId === tabId &&
      (explicitRecovery || location.displayWorkspaceId === displayWorkspaceId) &&
      (!groupId || location.groupId === groupId) && location.regionId === tab?.layout.activeRegionId &&
      workbenchDisplayReferenceMatches(state.layouts[location.displayWorkspaceId], location))
      .map(({ displayWorkspaceId, groupId, tabId, regionId }) => {
        const reference = { displayWorkspaceId, groupId, tabId, regionId }
        return [JSON.stringify(reference), reference] as const
      })).values()]
    const exact = tab?.workspaceId === SCRATCH_WORKSPACE_ID && tab.topicId === topicId &&
      tab.regions[tab.layout.activeRegionId] && candidates.length === 1 ? candidates[0] : null
    if (!exact) {
      if (explicitRecovery && tab?.workspaceId === SCRATCH_WORKSPACE_ID && tab.topicId === topicId) {
        spaceActionRef.current?.abort()
        setFloating({ targetTabId: tabId, reference: null })
        return
      }
      reportError(new Error('This exact discussion location is no longer confirmed. Its original content is kept; choose its current location.'))
      return
    }
    spaceActionRef.current?.abort()
    const reference = { displayWorkspaceId: exact.displayWorkspaceId, groupId: exact.groupId, tabId: exact.tabId, regionId: exact.regionId }
    state.rememberMoteAgent(reference)
    setFloating({ targetTabId: tabId, reference, targetAgent: undefined })
  }, [projectionState, setFloating, floating, reportError, topics])
  const close = useCallback(() => { endResize(false); spaceActionRef.current?.abort(); requestPmoTeamsTopicFloatingClose() }, [endResize])
  const openSpace = useCallback<OpenMoteSpace>((topicId = target.topicId, tabId = topicId === target.topicId ? target.tabId : undefined, action = 'space') => {
    spaceActionRef.current?.abort()
    const material = typeof action === 'object' ? action : null
    const workspace = useAppStore.getState().config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
    const projection = projectionState?.projection
    const zoneId = projection?.entity.kind === 'zone' ? projection.entity.zoneId : undefined
    const selectedReference = projectionState?.activeReference ?? floating.reference ?? projection?.selection[0]
    const presentationOnly = zoneId && projection?.selectionMode === undefined &&
      selectedReference?.groupId === workbenchZoneUnplacedGroupId(zoneId)
    const captured: MoteContextTarget | null = workspace ? { workspaceId: SCRATCH_WORKSPACE_ID, hostId: workspace.hostId,
      directoryPath: workspace.path, topicId, tabId: tabId ?? null,
      reference: topicId === target.topicId && tabId === target.tabId && !presentationOnly
        ? capturedContextReference(selectedReference) : null } : null
    let operation: MoteContextOperation | null = null
    const controller = new AbortController(); spaceActionRef.current = controller
    const floatingIntent = () => {
      const current = readPmoTeamsTopicFloatingState(), reference = current?.reference
      return JSON.stringify([current?.open, current?.preview, current?.targetTopicId, current?.targetTabId,
        reference === null, reference?.displayWorkspaceId, reference?.groupId, reference?.tabId, reference?.regionId])
    }
    const intent = floatingIntent()
    let destination: WorkbenchProjectionSelection | null = null
    let destinationSpaceId: string | null = null
    let destinationZoneId: string | null = null
    let fileToOpen: MoteSpaceFile | null = null
    const opening = (async () => {
      const before = useAppStore.getState()
      if (material) {
        const { scope, path } = material
        const currentFloat = readPmoTeamsTopicFloatingState() ?? floating
        const sameMote = pmoTeamsTopicFloatingTargetTopicId(currentFloat, before.tabs) === topicId
        const layout = before.layouts[scope.workspace.id]
        // An empty selection alone does not establish that the original Mote has no members.
        if (tabId || sameMote && (currentFloat.targetTabId !== null || currentFloat.reference || currentFloat.targetAgent || currentFloat.agentTarget) ||
          topicId === PMO_TEAMS_TOPIC_ID && primaryMoteHasBot(before) || scope.issue || scope.topic.id !== topicId ||
          !fileExplorerContains(scope.rootPath, path, scope.workspace.path) ||
          !layout || !confirmedMoteDestination(before, scope, { displayWorkspaceId: scope.workspace.id, groupId: layout.activeGroupId }, true)) {
          throw new Error('The exact original Mote file location is unconfirmed. Choose its confirmed discussion or Space and retry opening the file.')
        }
      }
      if (tabId) {
        const tab = before.tabs[tabId]
        const selected = topicId === target.topicId && tabId === target.tabId
        if (selected) {
          const currentFloat = readPmoTeamsTopicFloatingState() ?? floating
          if (pmoTeamsTopicFloatingTargetTopicId(currentFloat, before.tabs) !== topicId ||
            currentFloat.targetTabId != null && currentFloat.targetTabId !== tabId)
            throw new Error('The selected Mote discussion has changed. Its original content is kept.')
          destination = projectionState?.activeReference ?? (currentFloat.reference !== undefined ? currentFloat.reference : projectionState?.projection?.selection[0] ?? null)
        }
        else {
          const candidates = [...new Map(spatialCatalog(before, topics ?? []).locations
            .filter(location => location.tabId === tabId && location.regionId === tab?.layout.activeRegionId)
            .map(({ displayWorkspaceId, groupId, tabId, regionId }) => {
              const reference = { displayWorkspaceId, groupId, tabId, regionId }
              return [JSON.stringify(reference), reference] as const
            })).values()]
          if (candidates.length === 1) destination = candidates[0]!
        }
        if (!destination || destination.tabId !== tabId || tab?.workspaceId !== SCRATCH_WORKSPACE_ID || tab.topicId !== topicId)
          throw new Error('This exact discussion location is not confirmed. Choose its current location; the original content is kept.')
        // An automatic Zone can present an unplaced member. Open its resource
        // Zone rather than sending a presentation-only Group as a Core address.
        if (presentationOnly && destination.groupId === selectedReference?.groupId)
          destination = null
      }
      if (captured) operation = startContextOperation({ ...captured,
        reference: capturedContextReference(destination) }, 'open-space')
      const topic = material ? scratchTopicsForWorkspace(before.scratchTopicSnapshots, workspace)?.find(topic => topic.id === topicId)
        : tabId ? topics?.find(topic => topic.id === topicId) : await api.scratch.ensureMote(SCRATCH_WORKSPACE_ID, topicId)
      if (controller.signal.aborted) return false
      if (!topic) throw new Error('The original Mote directory is still being confirmed')
      if (material && (topic.quickMode?.status === 'unconfirmed' ||
        topic.quickMode?.status === 'saved' && topic.quickMode.defaults.conversation))
        throw new Error('The original Mote may still have a saved discussion location. Open the file from its confirmed Space location.')
      if (action === 'persona') {
        const rootPath = workspace ? scratchTopicLogicalPath(workspace, topic) : null
        if (!workspace || rootPath === null) throw new Error('The original persona directory is unconfirmed. Its files and workface are kept; retry Edit persona after directory discovery.')
        fileToOpen = { scope: { workspace, topic, rootPath }, path: `${rootPath}/${MOTE_SOUL_PATH}` }
      }
      const current = useAppStore.getState()
      if (!current.config) throw new Error('The Workspace is still restoring')
      const sources = spatialSources(current.config, [topic], current.spaceZoneBindings)
      const space = sources.spaces.find(space => space.topicId === topicId)
      const zone = space && sources.zones.find(zone => zone.zoneId === homeZoneId(space.spaceId) && zone.workspaceId === SCRATCH_WORKSPACE_ID &&
        sources.bindings.some(binding => binding.zoneId === zone.zoneId && binding.spaceId === space.spaceId))
      if (!space || !zone) throw new Error('The original Mote Space is not available')
      if (material) {
        const { scope } = material
        const address = originalTopicAddress(scope.workspace, scope.topic, current.spaceZoneBindings)
        if (!workspace || topic.readError || topic.directoryPath !== scope.topic.directoryPath ||
          scratchTopicLogicalPath(workspace, topic) !== scope.rootPath || space.kind !== 'mote' ||
          address?.spaceId !== space.spaceId || address.zoneId !== zone.zoneId)
          throw new Error('The original Mote file resource changed. Close and reopen its Profile to confirm the location.')
        fileToOpen = material
      }
      destinationSpaceId = space.spaceId
      destinationZoneId = zone.zoneId
      const receipt = await current.executeControl({ schemaVersion: 5, requestId: mintObjectId(), operation: 'focus',
        target: { kind: 'space', spaceId: space.spaceId, ...(destination ?? { zoneId: zone.zoneId }) }, inputPolicy: 'preserve' }, controller.signal)
      if (receipt.operation !== 'focus') throw new Error('The original Mote Space focus was not confirmed')
      if (!['applied', 'unchanged'].includes(receipt.navigation.state))
        throw new Error(receipt.issues[0]?.message ?? 'The original Mote Space could not be selected')
      if (material && !controller.signal.aborted) {
        const { mainSurface, activeWorkspaceId, workbenchSpaceSelection: choice } = useAppStore.getState()
        if (mainSurface !== 'workbench' || activeWorkspaceId !== material.scope.workspace.id || choice?.workspaceId !== activeWorkspaceId ||
          choice.topicId !== topicId || choice.spaceId !== space.spaceId || choice.zoneId !== zone.zoneId || choice.tabId || choice.regionId)
          throw new Error('The original Mote Space did not confirm an empty workface. Choose its exact location and retry opening the file.')
      }
      return true
    })()
    const navigation = useAppStore.getState()
    const beforeSpace = JSON.stringify(navigation.workbenchSpaceSelection)
    let ownChoiceObserved = false, ownNavigationObserved = false
    const unsubscribe = useAppStore.subscribe(state => {
      const choice = state.workbenchSpaceSelection
      if (!ownChoiceObserved && state.mainSurface === navigation.mainSurface && state.activeWorkspaceId === navigation.activeWorkspaceId &&
        JSON.stringify(choice) === beforeSpace) return
      const workspaceId = destination?.displayWorkspaceId ?? SCRATCH_WORKSPACE_ID
      const ownChoice = choice?.spaceId === destinationSpaceId && (destination
        ? choice.workspaceId === workspaceId && choice.groupId === destination.groupId &&
          choice.tabId === destination.tabId && choice.regionId === destination.regionId
        : !destination && choice.workspaceId === workspaceId && choice.zoneId === destinationZoneId && choice.topicId === topicId && !choice.tabId && !choice.regionId)
      const finalSurface = state.mainSurface === 'workbench' && state.activeWorkspaceId === workspaceId
      // The public owner first commits its exact Work choice, then its Workspace,
      // then Space. Shared layout activation is not part of this navigation.
      const ownCommit = !ownNavigationObserved && state.mainSurface === navigation.mainSurface &&
        (state.activeWorkspaceId === navigation.activeWorkspaceId || state.activeWorkspaceId === workspaceId)
      if (ownChoice && (finalSurface || ownCommit)) {
        ownChoiceObserved = true
        if (finalSurface) ownNavigationObserved = true
        return
      }
      // Any different choice latches cancellation, including A→B→A before paint.
      controller.abort()
    })
    // Latch original floating intent immediately, including A→B→A before React commits.
    const unsubscribeFloating = subscribePmoTeamsTopicFloatingState(() => {
      if (floatingIntent() !== intent) controller.abort()
    })
    const cancelInput = () => controller.abort()
    const inputEvents = ['pointerdown', 'keydown', 'input'] as const
    if (action !== 'space') for (const event of inputEvents) document.addEventListener(event, cancelInput, true)
    const disposeNavigation = () => {
      unsubscribe(); unsubscribeFloating(); controller.signal.removeEventListener('abort', disposeNavigation)
      for (const event of inputEvents) document.removeEventListener(event, cancelInput, true)
    }
    const cancelObservation = () => { if (operation) settleContextOperation(operation, 'unconfirmed') }
    controller.signal.addEventListener('abort', cancelObservation, { once: true })
    if (controller.signal.aborted) disposeNavigation()
    else controller.signal.addEventListener('abort', disposeNavigation, { once: true })
    return opening.then(async opened => {
      if (opened && controller === spaceActionRef.current && !controller.signal.aborted) {
        if (operation) settleContextOperation(operation, 'confirmed', null)
        let file: WorkbenchProjectionSelection | undefined
        if (fileToOpen) {
          // The confirmed Space action hands this same intent to the original
          // File owner. Its own listeners now protect the exact File receipt.
          controller.signal.removeEventListener('abort', cancelObservation)
          disposeNavigation()
          try {
            file = await openMoteMaterial(fileToOpen.scope, fileToOpen.path, { signal: controller.signal })
            if (!file || controller !== spaceActionRef.current || controller.signal.aborted) return
          } catch (error) {
            if (controller === spaceActionRef.current && !controller.signal.aborted) reportError(error, {
              kind: 'indeterminate', summary: material ? 'The original Mote file could not be opened. Its Space and existing work are kept; retry opening the file.'
                : 'The original persona file could not be opened. Its Space and existing work are kept; retry Edit persona.' })
            return
          }
        }
        requestPmoTeamsTopicFloatingClose({ restoreFocus: false })
        return file
      }
    }).catch(error => {
      if (controller === spaceActionRef.current && !controller.signal.aborted) {
        if (captured) {
          operation ??= startContextOperation(captured, 'open-space')
          settleContextOperation(operation, 'unconfirmed', {
            target: operation.target, step: 'open-space', cause: presentError(error), observedAt: Date.now() })
        }
        if (material || !captured || topicId !== target.topicId || tabId !== target.tabId) reportError(error, {
          kind: 'indeterminate', summary: material ? 'The original Mote file location could not be confirmed. Its Space and existing work are kept.'
            : '未能打开 ' + (topics?.find(topic => topic.id === topicId)?.title ?? '这位 Mote') + ' 的 Space。原工作面保留。' })
      }
      return undefined
    }).finally(() => { controller.signal.removeEventListener('abort', cancelObservation); disposeNavigation() })
  }, [target.topicId, target.tabId, floating.reference, projectionState, topics, reportError])

  return <WorkbenchPresentationContext.Provider value={presentation}><div ref={panelRef} id="pmo-teams-topic-floating-panel" popover="auto" role="dialog" aria-modal="false"
    aria-label={target.label} aria-describedby="mote-floating-context-status" tabIndex={-1} className="pmo-teams-topic-floating"
    data-pmo-teams-topic-floating data-state={visible ? 'open' : 'closed'}
    data-mote-target-topic={target.topicId} data-mote-target-tab={target.tabId} data-mote-target-region={target.region?.regionId}
    data-mote-target-session={target.session?.id} data-mote-status={target.statusText}
    data-mote-presentation={floating.open ? 'pinned' : floating.preview ? 'preview' : 'closed'}
    data-mote-navigation={railMode}
    data-mote-resizing={resizing ? 'true' : 'false'}
    onToggle={event => { if (event.target === event.currentTarget && event.newState === 'closed' && (floatingRef.current.open || floatingRef.current.preview)) requestPmoTeamsTopicFloatingClose({ restoreFocus: false }) }}>
    <span hidden id="mote-floating-context-status">{target.label} · {target.statusText}</span>
    {visible ? <span className="pmo-teams-topic-floating__resize" role="separator" tabIndex={0}
      aria-label="Resize Mote window" aria-orientation="vertical"
      onPointerDown={event => {
        if (drag.current || event.button !== 0 || !panelRef.current) return
        event.preventDefault()
        geometryRevision.current++
        const rect = panelRef.current.getBoundingClientRect()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { pointerId: event.pointerId, handle: event.currentTarget, x: event.clientX, y: event.clientY, left: rect.left, bottom: rect.bottom,
          start: { width: rect.width, height: rect.height }, size: { width: rect.width, height: rect.height },
          preferred: floatingRef.current.size ?? DEFAULT_MOTE_FLOATING_SIZE, changedX: false, changedY: false,
          cursor: document.body.style.cursor, userSelect: document.body.style.userSelect }
        document.body.style.cursor = 'nesw-resize'; document.body.style.userSelect = 'none'; setResizing(true)
      }}
      onPointerMove={event => {
        const gesture = drag.current
        if (!gesture || event.pointerId !== gesture.pointerId) return
        updateResize(event.clientX, event.clientY)
        if (frame.current === null) frame.current = requestAnimationFrame(() => { frame.current = null; if (drag.current === gesture) paintResize(gesture) })
      }}
      onPointerUp={event => { if (event.pointerId === drag.current?.pointerId) { updateResize(event.clientX, event.clientY); endResize(true) } }}
      onPointerCancel={event => { if (event.pointerId === drag.current?.pointerId) endResize(false) }}
      onLostPointerCapture={event => { if (event.pointerId === drag.current?.pointerId) endResize(false) }}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || !panelRef.current) return
        event.preventDefault(); event.stopPropagation()
        if (drag.current) return
        pinPmoTeamsTopicFloating()
        const rect = panelRef.current.getBoundingClientRect(), step = event.shiftKey ? 20 : 10
        const horizontal = event.key === 'ArrowRight' || event.key === 'ArrowLeft'
        const dimensions = resolvePmoTeamsTopicFloatingSize({ width: rect.width + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0),
          height: rect.height + (event.key === 'ArrowUp' ? step : event.key === 'ArrowDown' ? -step : 0) }, availableSize.current, railMode, window.innerWidth)
        if (horizontal ? dimensions.width === rect.width : dimensions.height === rect.height) return
        const preferred = floatingRef.current.size ?? DEFAULT_MOTE_FLOATING_SIZE
        setFloating({ size: { width: horizontal ? dimensions.width : preferred.width,
          height: horizontal ? preferred.height : dimensions.height } })
      }} /> : null}
    {visible ? <MoteChooser onReferenceSelect={selectFileReference} catalog={projectionState?.catalog} reference={floating.reference} targetAgent={floating.targetAgent} topics={motes} topicId={target.topicId} tabId={floating.targetTabId === null ? null : target.tabId} railMode={railMode} inbox={floating.inboxGroups} linkedMotes={floating.linkedMotes}
      onToggleMode={() => { pinPmoTeamsTopicFloating(); setFloating({ railMode: railMode === 'cards' ? 'avatars' : 'cards' }) }}
      groupActive={showingGroup}
      groups={groupDirectory.groups} selectedGroupId={creatingGroup ? undefined : groupSelection?.groupId} renderGroupMoteAvatar={renderGroupMoteAvatar} openGroup={openGroup}
      groupFooter={<>
        {groupDirectory.error ? <Button className="mote-chooser__group-more" onClick={groupDirectory.refresh} title={groupDirectory.error}>重读群聊</Button> : null}
        {groupDirectory.hasMore ? <Button className="mote-chooser__group-more" disabled={groupDirectory.loading} onClick={groupDirectory.loadMore}>更多群聊</Button> : null}</>}
      groupActions={<button type="button" aria-label="创建群聊" onClick={() => {
        pinPmoTeamsTopicFloating()
        setCreatingGroup(true)
      }}><ThemeMoteGroupNewIcon size={16} /></button>}
      onSelect={(topicId, tabId) => { exitGroup(); selectMote(topicId, tabId) }} onClose={close} onArchive={archive.change} pending={archive.pending} container={menuContainer}
      onRename={topic => { actionTopicId.current = topic.id; setRenameTarget(topic) }}
      onAvatar={icon => { actionTopicId.current = icon.avatarTarget?.topicId ?? null; setAvatarTarget(icon) }}
      onOpenMoteSpace={openSpace} /> : null}
    <div className="pmo-teams-topic-floating__content">
    {floating.preferenceIssue ? <div role="status" className="workbench-restore-notice mote-size-notice">{floating.preferenceIssue}
      {!moteFloatingPreferencesReady() ? <Button type="button" onClick={() => void initializeMoteFloatingPreferences().catch(() => {})}>Retry Mote preferences</Button> : null}
    </div> : null}
    {!showingGroup && !floating.agentTarget && selectedMote?.moteArchive?.state === 'archived' ? <div role="status" className="workbench-restore-notice mote-context-notice" data-mote-archived={selectedMote.id}>
      <span>{selectedMote.title} · Archived. The original work surface remains available.</span>
      <Button type="button" disabled={archive.pending === selectedMote.id} onClick={() => void archive.change(selectedMote, false)}>Restore Mote</Button>
    </div> : null}
    {!showingGroup && !floating.agentTarget ? <MoteArchiveNotice workspaceId={SCRATCH_WORKSPACE_ID} issue={archive.issue ?? moteArchiveIssue(selectedMote)} failure={archive.failure} targetName={selectedMote?.title} /> : null}
    {!showingGroup && !scratch && !floating.agentTarget ? <div role="status" className="workbench-restore-notice">Original Mote retained · Workspace is still restoring</div> : null}
    {readingMote && !floating.agentTarget && (directoryError || !topics || !motes.some(mote => mote.id === target.topicId)) ? <div role="status" className="workbench-restore-notice mote-context-notice">
      <span>{directoryError ? 'Mote directory could not be refreshed: ' + directoryError : 'Mote directory is not confirmed yet.'} The current work surface is retained.</span>
      <Button type="button" onClick={() => void refreshTopics(SCRATCH_WORKSPACE_ID, true)}>Retry directory</Button>
    </div> : null}
    <div className="pmo-teams-topic-floating__body">
      {showingGroup ? <DesktopMoteGroup groupId={groupSelection?.groupId ?? null} moteId={groupSelection?.moteId} members={groupSelection?.members}
        initialGroup={groupDirectory.groups.find(group => group.id === groupSelection?.groupId)}
        candidates={groupCandidates} topicCandidates={groupTopicCandidates} renderMoteAvatar={renderGroupMoteAvatar} creating={creatingGroup} onOpen={openGroup} onClose={creatingGroup ? () => setCreatingGroup(false) : () => exitGroup(true)} onChanged={groupDirectory.observe} positions={groupReadingPositions.current}
        onPerspectiveChange={moteId => { if (groupSelection) setFloating({ groupSelection: { groupId: groupSelection.groupId, moteId } }) }} /> : null}
      <div className="pmo-teams-topic-floating__mote" hidden={showingGroup}>
      {floating.agentTarget ? <OriginalAgentConversation floating={floating} target={target} projectionState={projectionState} visible={readingMote}
        onSelect={reference => {
          const state = useAppStore.getState(), region = state.tabs[reference.tabId]?.regions[reference.regionId]
          const session = region?.kind === 'agent' ? sessionPresentationById(state.sessions).get(region.sessionId) : undefined
          if (!session || session.control.kind !== 'agent' || session.control.agentSessionId !== floating.agentTarget?.agentSessionId ||
            floating.agentTarget.hostId && session.control.hostId !== floating.agentTarget.hostId || !workbenchDisplayReferenceMatches(state.layouts[reference.displayWorkspaceId], reference)) {
            reportError(new Error('所选位置未确认原 Agent。原身份与工作面保留，请重新读取。')); return
          }
          state.setViewMode(session.id, 'activity', { focus: false })
          setFloating({ targetTabId: reference.tabId, reference, agentTarget: floating.agentTarget,
            targetAgent: { hostId: session.control.hostId, sessionId: session.control.agentSessionId, presentationSessionId: session.id } })
        }} /> : <MoteProfilePopover workspaceId={SCRATCH_WORKSPACE_ID} topicId={target.topicId} reference={floating.reference}
        active={readingMote} onReferenceSelect={selectFileReference} onOpenInSpace={(scope, path) => openSpace(scope.topic.id, undefined, { scope, path })}>{profileTrigger =>
      !target.tabId && discussionChoices.length === 0 && !motes.some(topic => topic.id === target.topicId) ?
        <div role="status" className="workbench-restore-notice" data-workbench-pending-owner>Original Mote retained · Topic directory is still being confirmed</div> :
        <MoteWorkface workspaceId={SCRATCH_WORKSPACE_ID} topicId={target.topicId} floating visible={readingMote} recoverOnOpen={readingMote && floating.open && !target.identityIssue} reference={floating.reference} conversationEntry={target.identityIssue ? undefined : floating.conversationEntry} memberEntry={floating.open && !target.identityIssue && floating.conversationIntent === 'member'}
          onLeaveMember={() => setFloating({ conversationIntent: undefined, conversationEntry: undefined })} threadsEntry={floating.threadsEntry} navigationActions={<>{profileTrigger}<button type="button" className="pane-action" aria-label="Open Mote in Space" title="Open Mote in Space" onClick={() => openSpace()}><ThemeNavigationSpaceIcon size={14} /></button></>} onTabSelect={selectDiscussion} onReferenceSelect={(reference, intent) => {
          const state = useAppStore.getState()
          if (!workbenchDisplayReferenceMatches(state.layouts[reference.displayWorkspaceId], reference)) return false
          spaceActionRef.current?.abort(); state.rememberMoteAgent(reference)
          setFloating({ targetTabId: reference.tabId, reference, targetAgent: undefined, conversationIntent: intent ?? 'member' }); return true
        }}>
            <MoteContextStatus scope={JSON.stringify(['mote-context', scratch?.hostId, scratch?.path, target.topicId, target.tabId, capturedContextReference(floating.reference)])}
              visible={readingMote} failures={contextFailures} pending={failure => (failure.step === 'open-space' ? spaceOpening : preparation)?.state === 'pending'}
              identityIssue={target.identityIssue ?? null} projection={projectionState}
              onRetry={failure => failure.step === 'open-space' ? openSpace() : setPreparationAttempt(attempt => attempt + 1)}
              onSelect={reference => setFloating({ targetTabId: reference.tabId, reference })}
              locationName={(reference, index) => (useAppStore.getState().config?.workspaces.find(workspace => workspace.id === reference.displayWorkspaceId)?.name ?? 'Workspace') + ' · 位置 ' + (index + 1)} />
        <WorkspaceWorkbench workspaceId={projectionState?.projection?.displayWorkspaceId ?? SCRATCH_WORKSPACE_ID}
          topicId={target.topicId} topicIsolation="bound-only" viewOwnership="projection"
          projection={projectionState?.projection ?? undefined} viewHostPrefix={PMO_FLOATING_TAB_SLOT_PREFIX}
          retainedTabId={target.tabId} visible={readingMote} interactiveResize={false}
          onTabSelect={selectDiscussion} onRecoverTab={tabId => selectDiscussion(tabId, undefined, undefined, true)} /></MoteWorkface>}
      </MoteProfilePopover>}
      </div>
    </div>
    </div>
    <MoteRenameDialog target={renameTarget && scratch ? { topic: renameTarget, workspace: scratch } : null} onClose={() => setRenameTarget(null)} returnFocus={returnToMote} />
    <SpaceIconPicker target={avatarTarget} onClose={() => setAvatarTarget(null)} returnFocus={returnToMote} />
  </div></WorkbenchPresentationContext.Provider>
}

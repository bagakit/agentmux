import { useMemo, useRef, useState, type CSSProperties } from 'react'
import { PMO_TEAMS_TOPIC_TITLE, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { requestPmoTeamsTopicFloatingOpen, requestPmoTeamsTopicFloatingClose,
  requestPmoTeamsTopicFloatingPreview, leavePmoTeamsTopicFloatingPreview,
  moteFloatingPreferencesReady, usePmoTeamsTopicFloatingState } from '../lib/pmo-teams-topic-floating'
import { usePmoTeamsTopicTarget } from '../lib/pmo-teams-topic-target'
import { createMoteAttentionSelector } from '../lib/focus-context'
import { openMoteSession } from '../lib/open-mote-session'
import { StatusDot } from './StatusDot'
import { useAppStore } from '../store'
import { topicSpaceIconTarget, type SpaceIconTarget } from '../lib/space-object-appearance'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { SpaceIconPicker } from './SpaceIconPicker'
import { SpaceObjectContextMenu } from './SpaceObjectContextMenu'
import { useMoteWorkfaceScope } from '../lib/mote-workface'
import { useMoteHeartbeatReading } from '../lib/mote-heartbeat-reading'
import { moteHeartbeatReadingPresentation } from '../lib/mote-heartbeat-presentation'

export function PmoTeamsTopicEntry({ style, placement = 'compact' }: {
  placement?: 'compact' | 'floating'; style?: CSSProperties
}) {
  const [floating] = usePmoTeamsTopicFloatingState()
  const preferencesReady = moteFloatingPreferencesReady()
  const { topics } = useScratchTopics(SCRATCH_WORKSPACE_ID)
  const target = usePmoTeamsTopicTarget(floating)
  const workspace = useAppStore(state => state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID))
  const identityConfirmed = Boolean(floating.targetTopicId || floating.targetTabId && target.tab ||
    preferencesReady && typeof floating.targetTabId !== 'string')
  const topic = identityConfirmed ? topics?.find(item => item.id === target.topicId) : undefined
  const scope = useMoteWorkfaceScope(workspace?.id, target.topicId, identityConfirmed && placement === 'compact')
  const heartbeat = useMoteHeartbeatReading(identityConfirmed ? scope : null, placement === 'compact')
  const care = moteHeartbeatReadingPresentation(heartbeat.saved, heartbeat.unavailable)
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const iconTarget = useMemo(() => workspace && topic ? topicSpaceIconTarget(workspace, topic, bindings) : undefined, [workspace, topic, bindings])
  const manualIcon = useAppStore(state => iconTarget ? state.spaceObjectIcons[iconTarget.key] ?? null : null)
  const [editing, setEditing] = useState<SpaceIconTarget | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  if (placement !== 'compact') return null
  const visible = floating.open || floating.preview
  const className = 'pmo-teams-topic-compact-launcher'
  const launcher = <div className={className} data-pmo-teams-topic-launcher style={style}>
    <button ref={button} type="button" className={className + '__button'}
      data-space-icon-target={iconTarget?.key}
      popoverTarget="pmo-teams-topic-floating-panel" popoverTargetAction="toggle"
      aria-label={!floating.open && !preferencesReady && floating.preferenceIssue ? 'Retry Mote preferences' : (floating.open ? 'Close ' : 'Open ') + PMO_TEAMS_TOPIC_TITLE}
      title={!preferencesReady ? floating.preferenceIssue : undefined}
      aria-describedby="mote-shortcut-status" aria-expanded={visible} aria-controls="pmo-teams-topic-floating-panel"
      data-mote-target-topic={identityConfirmed ? target.topicId : undefined} data-mote-target-tab={identityConfirmed ? target.tabId : undefined}
      data-mote-target-region={identityConfirmed ? target.region?.regionId : undefined} data-mote-target-session={identityConfirmed ? target.session?.id : undefined}
      data-mote-status={identityConfirmed ? target.statusText : undefined} data-mote-presentation={floating.open ? 'pinned' : floating.preview ? 'preview' : 'closed'}
      onPointerEnter={event => { if (event.pointerType === 'mouse' && event.buttons === 0) requestPmoTeamsTopicFloatingPreview() }}
      onPointerLeave={event => { if (event.pointerType === 'mouse') leavePmoTeamsTopicFloatingPreview() }}
      onMouseDown={event => { if (event.button === 0) event.preventDefault() }}
      onClick={event => { event.preventDefault(); floating.open ? requestPmoTeamsTopicFloatingClose() : requestPmoTeamsTopicFloatingOpen(identityConfirmed ? { targetTopicId: target.topicId } : undefined) }}
      >
      <span className={className + '__surface'} data-state="open" data-mote-care={care.state}>
        <MoteCareRim key={target.topicId} cue={care.state === 'active' ? heartbeat.deliveryCue : null} />
        <SpaceObjectIcon kind="mote" name={identityConfirmed ? target.moteName : PMO_TEAMS_TOPIC_TITLE} manualIcon={manualIcon}
          moteSessionId={identityConfirmed && target.region?.kind === 'agent' ? target.region.sessionId : undefined} moteHostId={workspace?.hostId}
          moteAvailability={topic && (!target.tabId || target.region?.kind === 'launcher') ? 'no-agent' : target.region && target.region.kind !== 'agent' ? 'static' : 'restoring'}
          avatarObjectKey={iconTarget?.key} avatarWorkspaceId={iconTarget?.avatarTarget?.workspaceId} avatarTopicId={iconTarget?.avatarTarget?.topicId ?? (identityConfirmed ? target.topicId : undefined)} />
        {identityConfirmed && target.session ? <span className={className + '__status'} aria-hidden="true"><StatusDot status={target.session.status} /></span> : null}
      </span>
      <span hidden id="mote-shortcut-status">{identityConfirmed ? <>{target.label} · {target.statusText} · {care.label}</> :
        floating.preferenceIssue ?? (preferencesReady ? 'Saved Mote location is unconfirmed.' : 'Reading saved Mote preferences…')}</span>
    </button>
    <MoteAttention />
  </div>
  const closeForEditor = () => {
    requestPmoTeamsTopicFloatingClose()
    // The original auto-popover must leave the top layer before its window Dialog opens.
    const panel = document.getElementById('pmo-teams-topic-floating-panel')
    if (panel?.matches(':popover-open')) panel.hidePopover()
  }
  return <>
    {iconTarget ? <SpaceObjectContextMenu target={iconTarget} onMenuOpen={closeForEditor} onChangeIcon={setEditing}>{launcher}</SpaceObjectContextMenu> : launcher}
    <SpaceIconPicker target={editing} onClose={() => setEditing(null)} returnFocus={() => button.current} />
  </>
}

function MoteAttention() {
  const select = useMemo(createMoteAttentionSelector, [])
  const requests = useAppStore(select)
  const first = requests[0]
  if (!first) return null
  const label = first.name + ' · ' + requests.length + ' to review'
  return <button type="button" data-mote-attention="" className="pmo-teams-topic-compact-launcher__attention"
    title={label} aria-label={label} onClick={() => {
      const state = useAppStore.getState()
      if (!select(state).some(item => item.id === first.id && item.hostId === first.hostId && item.topicId === first.topicId)) {
        state.reportError(new Error('This Mote request is no longer confirmed. Check the current request in Mote.'), { kind: 'indeterminate' })
        return
      }
      openMoteSession(first.id, { request: first })
    }}>{requests.length}</button>
}

function MoteCareRim({ cue }: { cue: string | null }) {
  const [initialCue] = useState(cue)
  return <span className="pmo-teams-topic-compact-launcher__rim" aria-hidden="true">
    {cue && cue !== initialCue ? <span key={cue} className="pmo-teams-topic-compact-launcher__delivery" /> : null}
  </span>
}

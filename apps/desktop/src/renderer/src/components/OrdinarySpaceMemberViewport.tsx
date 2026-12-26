import { useMemo, useRef, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ConversationRevealIntent } from '../lib/mailbox-message-navigation'
import { ordinaryAgentSpaceMember, useAppStore } from '../store'
import { isOriginalSourceSession } from '../lib/original-space-navigation'
import { useObservedAppStore, useAppStoreWhen, useWorkfaceField } from '../lib/use-observed-app-store'
import { spaceMountKey } from '../../../shared/space-mount'
import { OriginalAutomationEntry } from './automation/OriginalAutomationEntry'
import { SpaceMemberWorkface } from './MountedSpaceAgent'
import { SurfaceState } from './SurfaceState'
import { ordinaryMemberObservation } from '../lib/ordinary-space-member'
import { projectedLaunchFailure } from '../lib/source-launcher-request'
import { MountedExecutionRelation } from './MountedExecutionRelation'
import { SpaceSourceReaders, useSpaceSourceReader } from './SpaceSourceReaders'
import { MountedCreationRecovery } from './MountedCreationRecovery'
import { OriginalSourceMemberMetadata } from './OriginalSourceMemberMetadata'
import { FullPageLoadingSurface } from './FullPageLoadingSurface'
import { confirmedMountedSessionState } from '../lib/space-mount-sessions'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import './mounted-space.css'
import './ordinary-space-member.css'

type MemberViewObservation = ReturnType<typeof ordinaryMemberObservation> & { sourceError: string | undefined; reveal?: ConversationRevealIntent }

type MemberViewportProps = {
  tabId: string; groupId?: string | undefined; regionId: string; sessionId: string | null
  visible: boolean; active: boolean; interactiveResize?: boolean; children: ReactNode
}

/** An ordinary private Region keeps its layout; only its exact foreign IO source differs. */
export function OrdinarySpaceMemberViewport(props: MemberViewportProps) {
  return <SpaceSourceReaders><Viewport {...props} /></SpaceSourceReaders>
}
function Viewport({ tabId, groupId, regionId, sessionId, visible, active, interactiveResize = false, children }: MemberViewportProps) {
  const sourceProjection = isOriginalSourceSession(sessionId)
  const scope = useMemo(() => ({ sessionIds: !sourceProjection && sessionId ? [sessionId] : [],
    navigation: false, liveSessionDisplay: false }), [sessionId, sourceProjection])
  const occurrence = useObservedAppStore(sourceProjection ? 'sourceMember' : 'spaceMember', visible, scope,
    () => ordinaryAgentSpaceMember({ tabId, regionId, sessionId }))
  const foreign = occurrence.kind === 'foreign'
  const reader = occurrence.kind === 'foreign' ? occurrence.source : occurrence.kind === 'unconfirmed' ? occurrence.readSource : undefined
  const refreshSource = useSpaceSourceReader(reader, visible)
  const sourceGroup = useAppStoreWhen(foreign && sourceProjection, state => {
    if (!foreign || !sourceProjection) return
    const tab = state.tabs[tabId]
    if (state.mainSurface !== 'workbench' || !tab?.source || state.activeWorkspaceId !== tab.workspaceId) return
    return state.layouts[tab.workspaceId]?.groups.find(group => group.id === groupId && group.tabOrder.includes(tabId))?.id
  })
  const activeRegion = useWorkfaceField('tabs', tabs => foreign && tabs[tabId]?.layout.activeRegionId === regionId, foreign)
  const mountKey = occurrence.kind === 'foreign' ? spaceMountKey(occurrence.source.reference) : ''
  const { current, last, stale, reading, observedRun, relation, sourceError, reveal } = useAppStoreWhen(foreign, useShallow((state): Partial<MemberViewObservation> => {
    if (occurrence.kind !== 'foreign') return {}
    const observation = state.mountedSpaceSessions[mountKey], source = state.mountedSpaceObservations[mountKey]
    const intent = visible && state.conversationRevealIntent
    const reveal = intent && intent.originalRuntimeId === occurrence.member.target.runtimeId && intent.presentationSessionId === sessionId &&
      intent.reference.tabId === tabId && intent.reference.regionId === regionId && intent.reference.groupId === groupId
    return { ...ordinaryMemberObservation(occurrence, source?.snapshot, observation), sourceError: observation?.error ?? source?.error,
      ...(reveal ? { reveal: intent } : {}) }
  }))
  const retainedRun = useRef<{ witness: string; runId: string } | undefined>(undefined)
  const retainedCreationRecovery = useRef<{ witness: string; active: boolean } | undefined>(undefined)
  const retainedSessionRecovery = useRef<{ witness: string; active: boolean } | undefined>(undefined)
  const needsLaunch = visible && sourceProjection && !observedRun && current?.state.status === 'missing' &&
    foreign && Boolean(occurrence.creationOperationId)
  const failedInputs = useWorkfaceField('mountedSpaceInputs', inputs => needsLaunch ? inputs : undefined, needsLaunch)
  const launchFailure = useMemo(() => failedInputs && occurrence.kind === 'foreign'
    ? projectedLaunchFailure(failedInputs, occurrence.source, occurrence.presentation) : undefined, [failedInputs, occurrence])
  const confirmedSession = confirmedMountedSessionState(current, last, stale)
  if (occurrence.kind === 'existing') return children
  if (occurrence.kind === 'unconfirmed') return <SurfaceState title="Original Agent reference unconfirmed" description={occurrence.issue}
    details={{ summary: 'Original reference', content: <dl><dt>Region</dt><dd><code>{regionId}</code></dd><dt>Session</dt><dd><code>{sessionId}</code></dd></dl> }} />
  const reference = <dl><div><dt>Source Runtime</dt><dd><code>{occurrence.source.reference.runtimeId}</code></dd></div>
    <div><dt>Agent reference</dt><dd><code>{occurrence.member.target.agentSessionId}</code></dd></div>
    <div><dt>Execution Runtime</dt><dd><code>{occurrence.member.target.runtimeId}</code></dd></div>
    <div><dt>Creation</dt><dd><code>{occurrence.creationOperationId}</code></dd></div></dl>
  const recoveryWitness = JSON.stringify([occurrence.source, occurrence.presentation.key, occurrence.creationOperationId])
  const sessionState = current?.state
  const priorSessionRecovery = retainedSessionRecovery.current
  const recoverSession = sourceProjection && !observedRun && (sessionState?.status === 'missing' ||
    !occurrence.creationOperationId && !occurrence.member.target.expectedRun.runId ||
    Boolean(priorSessionRecovery && priorSessionRecovery.witness === recoveryWitness && priorSessionRecovery.active))
  retainedSessionRecovery.current = { witness: recoveryWitness, active: recoverSession }
  const priorRecovery = retainedCreationRecovery.current
  const recoverCreation = sourceProjection && Boolean(occurrence.creationOperationId) && !observedRun && (!occurrence.member.target.expectedRun.runId ||
    Boolean(priorRecovery && priorRecovery.witness === recoveryWitness && priorRecovery.active))
  retainedCreationRecovery.current = { witness: recoveryWitness, active: recoverCreation }
  const issue = sourceError ?? (sessionState?.status === 'unknown' || sessionState?.status === 'unavailable' ? sessionState.issue.message : undefined)
  const checking = !issue && (reading === true || sessionState?.status === 'pending')
  const newTab = () => {
    const store = useAppStore.getState(), tab = store.tabs[tabId]
    if (sourceGroup && tab?.source && tab.workspaceId === store.activeWorkspaceId &&
        store.layouts[tab.workspaceId]?.groups.some(group => group.id === sourceGroup && group.tabOrder.includes(tabId))) {
      const slot = launchFailure?.slot
      if (slot?.kind === 'region' && store.tabs[slot.tabId]?.regions[slot.regionId]?.kind === 'launcher' &&
          store.layouts[tab.workspaceId]?.groups.some(group => group.id === sourceGroup && group.tabOrder.includes(slot.tabId))) {
        store.activateTab(tab.workspaceId, sourceGroup, slot.tabId)
      } else store.openOriginalSpaceLauncher(tab.workspaceId, sourceGroup)
    }
  }
  const runtimeRecovery = recoverSession ? (layout: 'inline' | 'surface', memberIssue?: string, retry?: () => void) => layout === 'surface'
    ? <FullPageLoadingSurface scope="region" visible={visible} phase={checking ? 'loading' : 'parked'} eyebrow={launchFailure ? 'Original launch' : 'Session connection'}
      title={checking ? 'Checking the original session' : launchFailure ? 'Agent failed to start' : sessionState?.status === 'missing' ? 'Original session unavailable' : 'Session connection unconfirmed'}
      description={checking ? 'Reading this session from its original device.' : launchFailure ? launchFailure.issue.message : sessionState?.status === 'missing'
        ? 'The device returned this tab but could not find its session. The run status is unknown.' : 'The original session cannot be read through this connection yet.'}
      detail={launchFailure ? 'No session confirmed. New work keeps your request and draft.' : 'This tab and your draft are kept.'}
      actions={<><Button type="button" variant="primary" onClick={retry ?? refreshSource}>Check again</Button>
        {sourceGroup && sessionState?.status === 'missing' ? <Button type="button" className="member-new-tab" onClick={newTab}>{launchFailure ? 'Back to New work' : 'New tab'}</Button> : null}</>}
      details={{ summary: 'Connection details', content: <>{issue ? <p>{issue}</p> : null}
        {memberIssue && memberIssue !== issue ? <p>{memberIssue}</p> : null}{reference}</> }} />
    : <ServiceWindowNotice disclosure={{ scope: recoveryWitness, id: 'session-observation', cause: issue ?? sessionState?.status ?? 'unconfirmed', visible }}
      notice={{ kind: 'indeterminate', notice: { step: checking ? 'Checking the original session' : 'Session connection unconfirmed',
        mode: issue ?? 'The original Session observation is unconfirmed. Its conversation is read through its own original source.',
        restore: 'Check the execution device, then refresh this observation. Your draft is kept.' } }}
      actions={<Button type="button" onClick={refreshSource}>Check again</Button>} />
    : recoverCreation ? (layout: 'inline' | 'surface', memberIssue?: string) => memberIssue ? null : <MountedCreationRecovery target={occurrence.source} member={occurrence.presentation}
      visible={visible} onRefresh={refreshSource} reference={reference} sessionIssue={sourceError} layout={layout} /> : undefined
  const { expectedRun: _initialRun, ...member } = occurrence.member.target
  const witness = JSON.stringify([occurrence.member.hostId, member, occurrence.creationOperationId])
  const previous = retainedRun.current
  const selectedRun = observedRun ?? (previous && previous.witness === witness ? previous.runId : occurrence.member.target.expectedRun.runId)
  retainedRun.current = { witness, runId: selectedRun }
  const currentTarget = { ...occurrence.member, target: { ...member, expectedRun: { runId: selectedRun } } }
  return <section className="agent-surface ordinary-space-member" aria-label="Original Space member">
    <header className="ordinary-space-member__header"><MountedExecutionRelation member={occurrence.presentation} target={occurrence.source} occurrence={relation} />
    <details className="ordinary-space-member__reference"><summary>Original Agent</summary>{reference}
      {sourceProjection ? <OriginalSourceMemberMetadata current={current} last={last} stale={stale} error={sourceError} /> : null}</details>
    <OriginalAutomationEntry key={witness} member={currentTarget} metadata={confirmedSession?.session} onRefresh={refreshSource} />
    </header>
    <SpaceMemberWorkface key={witness} reveal={reveal} target={currentTarget} privateInput={occurrence.source} sourceTabId={occurrence.presentation.tab.tabId} onRefreshSource={refreshSource} runtimeRecovery={runtimeRecovery}
      readingPlacement={sessionId ? { tabId, regionId, workbenchSessionId: sessionId, runtimeId: member.runtimeId } : undefined}
      sessionMetadata={confirmedSession ? { providerId: confirmedSession.session.providerId, workspacePath: confirmedSession.session.workspacePath, run: confirmedSession.session.run } : undefined}
      visible={visible} active={active && activeRegion} interactiveResize={interactiveResize} />
  </section>
}

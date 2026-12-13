import { usePathDisplay } from '../hooks/usePathDisplay'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import understandArtwork from '@agentmux/client-ui/brand/illustrations/goals/goal-understand.png'
import ideasArtwork from '@agentmux/client-ui/brand/illustrations/goals/goal-ideas.png'
import nextArtwork from '@agentmux/client-ui/brand/illustrations/goals/goal-next.png'
import customArtwork from '@agentmux/client-ui/brand/illustrations/goals/goal-custom.png'
import { commonActionsDirectory, createGoalsCommonActionResolver, type GoalsCommonAction } from '../lib/goals-common-actions'
import { saveGoalsCommonActions } from '../lib/goals-common-actions-config'
import { goalExplorationPending, goalExplorationProject, startGoalExploration, subscribeGoalExploration } from '../lib/goals-entry-actions'
import { useAppStore } from '../store'
import { primaryMoteExecutorId, primaryMoteHasBot } from '../lib/primary-mote-executor'
import { useLauncherState } from '../lib/launcher-state'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { SettingsNavigation } from './SettingsNavigation'
import { requestPmoTeamsTopicFloatingOpen } from '../lib/pmo-teams-topic-floating'
import { Button } from '@agentmux/client-ui/components/Button'

const Down = semanticIconComponent('navigation.down'), Up = semanticIconComponent('navigation.up')
const Forward = semanticIconComponent('navigation.forward'), Settings = semanticIconComponent('object.settings')
const errorText = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause)
const builtinArtwork = { understand: understandArtwork, ideas: ideasArtwork, next: nextArtwork }
function RequestBody({ action }: { action: GoalsCommonAction }) {
  const emphasis = action.ref.kind === 'builtin' ? action.ref.id === 'understand' ? '了解我并给我建议吗？' : action.ref.id === 'ideas' ? '开始尝试一个项目' : '建议我下一步应该做什么' : ''
  return <span className="goals-entry__request">{emphasis && action.body.endsWith(emphasis) ? <>{action.body.slice(0, -emphasis.length)}<strong>{emphasis}</strong></> : action.body}</span>
}
function TargetFacts({ action, sharedMoteStatus }: { action: GoalsCommonAction; sharedMoteStatus: boolean }) {
  const displayPath = usePathDisplay()
  if (sharedMoteStatus && !action.project && !action.executor && !action.reason) return null
  return <span className="goals-common__facts">
    {action.project ? <small title={`${action.project.hostId} · ${displayPath(action.project.path, action.project.hostId)}`}>{action.project.source === 'recent' ? 'Recent project' : 'Current project'} · {action.project.name}</small> : null}
    {action.executor ? <small>{action.initialExecutor ? 'Initial Agent' : 'Primary Mote'} · {action.executor.label}</small>
      : action.reason ? <small>{action.reason}</small> : sharedMoteStatus ? null : <small>Primary Mote Agent unconfirmed</small>}
  </span>
}

/** Goals consumes the saved references; authoring stays in Settings' original Prompts editor. */
export function GoalsCommonActions({ emptyGoals = false, contextCompact = false, onReturnToCommon }: { emptyGoals?: boolean; contextCompact?: boolean; onReturnToCommon?: () => void }) {
  const config = useAppStore(state => state.config), focus = useAppStore(state => state.agentFocus)
  const savedExecutor = useLauncherState(state => state.executors[SCRATCH_WORKSPACE_ID])
  const primaryExecutorId = useAppStore(state => primaryMoteExecutorId(state, savedExecutor)), initialExecutor = !useAppStore(primaryMoteHasBot)
  const activeWorkspaceId = useAppStore(state => state.activeWorkspaceId)
  const project = useMemo(() => goalExplorationProject(config, focus, activeWorkspaceId), [config, focus, activeWorkspaceId])
  const directory = useMemo(() => commonActionsDirectory(config), [config])
  const actions = useMemo(() => directory.items.map(createGoalsCommonActionResolver(config, project, primaryExecutorId, initialExecutor)), [directory, config, project, primaryExecutorId, initialExecutor])
  const visible = actions.filter(action => !action.conditional)
  const pending = useSyncExternalStore(subscribeGoalExploration, goalExplorationPending, goalExplorationPending)
  const [expanded, setExpanded] = useState(false), [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null), [launchError, setLaunchError] = useState<string | null>(null)
  const navigation = useContext(SettingsNavigation), settingsButton = useRef<HTMLButtonElement>(null)
  const mounted = useRef(true), returnFocus = useRef<HTMLElement | null>(null), revealRequested = useRef(false)
  const displayed = expanded ? visible : visible.slice(0, 3)
  const sharedMoteStatus = emptyGoals && displayed.some(action => !action.executor && !action.reason)
  const compactFeedback = [saveError ? 'Visibility save unconfirmed' : null, launchError ? 'Discussion preparation unconfirmed' : null, saving ? 'Saving' : null, pending ? 'Preparing discussion' : null].filter(Boolean).join(' · ')
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useLayoutEffect(() => {
    if (contextCompact || !revealRequested.current) return
    const target = [returnFocus.current, settingsButton.current].find(candidate => candidate?.isConnected && !candidate.matches(':disabled') && !candidate.closest('[hidden]'))
    target?.focus(); revealRequested.current = false
  }, [contextCompact])
  async function toggleCollapsed() {
    if (saving) return
    setSaving(true); setSaveError(null)
    try { await saveGoalsCommonActions({ directory: { ...directory, collapsed: !directory.collapsed }, expectedDirectory: config?.goalsCommonActions }) }
    catch (cause) { setSaveError(errorText(cause)) }
    finally { setSaving(false) }
  }
  function start(action: GoalsCommonAction) {
    if (pending || action.reason || !action.body) return
    setLaunchError(null)
    void startGoalExploration(action.body, action.project, action.executor?.id).catch(cause => {
      if (mounted.current && useAppStore.getState().mainSurface === 'board') setLaunchError(errorText(cause))
    })
  }
  const openSettings = () => navigation?.open('goals', undefined, 'goals-common-actions')
  return <section className={`goals-entry goals-common${contextCompact ? ' goals-common--compact' : ''}${compactFeedback ? ' goals-common--attention' : ''}`} aria-label="Common actions" aria-busy={saving || pending} data-common-collapsed={directory.collapsed} data-common-context={contextCompact ? 'compact' : 'full'} onFocusCapture={event => { if (!contextCompact) returnFocus.current = event.target as HTMLElement }}>
    <div className="goals-common__column">
      <header className="goals-common__heading"><h2>Common actions</h2>{contextCompact ? <button type="button" className="goals-common__icon" aria-label="Back to common actions" title="Back to common actions" onClick={() => { revealRequested.current = true; onReturnToCommon?.() }}><Up size={13} /></button> : <div>
        {navigation ? <button ref={settingsButton} type="button" className="goals-common__icon" aria-label="Configure common actions" title="Configure common actions" onClick={openSettings}><Settings size={13} /></button> : null}
        <button type="button" className="goals-common__text-button" disabled={saving} aria-label={directory.collapsed ? 'Expand common actions' : 'Collapse common actions'} aria-expanded={!directory.collapsed} onClick={() => void toggleCollapsed()}>{directory.collapsed ? <Down size={13} /> : <Up size={13} />}</button>
      </div>}</header>
      {contextCompact && compactFeedback ? <p className="goals-common__context-feedback" role="status">{compactFeedback}. Original actions are kept.</p> : null}
      <div className="goals-common__content" hidden={contextCompact}>
        {!directory.collapsed ? <>
          {sharedMoteStatus ? <div className="goals-common__mote-status">
            <span role="status">Primary Mote Agent unconfirmed</span>
            <Button type="button" onClick={() => requestPmoTeamsTopicFloatingOpen({ targetTopicId: PMO_TEAMS_TOPIC_ID })}>Check primary Mote</Button>
          </div> : null}
          <div className="goals-entry__actions goals-common__reading" role="region" aria-label="Read complete common action requests" tabIndex={0} aria-busy={pending}>
            {displayed.map(action => <button key={action.key} type="button" data-goals-entry-action={action.ref.id} data-common-action={action.key} disabled={pending || Boolean(action.reason) || !action.body} onClick={() => start(action)}>
              <img className="goals-common__art" src={action.ref.kind === 'builtin' ? builtinArtwork[action.ref.id] : customArtwork} alt="" aria-hidden="true" onError={event => { event.currentTarget.hidden = true }} />
              <span className="goals-common__copy"><span className="goals-common__request-line"><RequestBody action={action} /><Forward size={15} aria-hidden="true" /></span><TargetFacts action={action} sharedMoteStatus={sharedMoteStatus} /></span>
            </button>)}
            {!displayed.length ? <p className="goals-common__empty">Keep your common actions here. {navigation ? <button type="button" className="goals-common__text-button" onClick={openSettings}>Configure in Settings</button> : null}</p> : null}
          </div>
          {visible.length > 3 ? <button type="button" className="goals-common__all goals-common__text-button" aria-expanded={expanded} onClick={() => { setExpanded(!expanded); const active = document.activeElement; queueMicrotask(() => (active as HTMLElement)?.focus()) }}>{expanded ? 'Show less' : `All actions (${visible.length})`}{expanded ? <Up size={12} /> : <Down size={12} />}</button> : null}
        </> : null}
        {pending ? <p className="goals-entry__preparing" role="status">Preparing discussion…</p> : null}
        {saveError ? <p className="goals-service" role="alert">Visibility save is unconfirmed. The original configuration is kept.<span>{saveError}</span></p> : null}
        {launchError ? <p className="goals-service" role="status">Discussion preparation is unconfirmed. Check its preparation status; the original request and workface are kept.<span>{launchError}</span></p> : null}
      </div>
    </div>
  </section>
}

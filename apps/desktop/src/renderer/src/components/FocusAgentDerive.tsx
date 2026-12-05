import { useContext, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AgentDerivedAction } from '@agentmux/core/agent-derived-actions'
import { useAppStore } from '../store'
import { type AgentMenuTarget, sameAgentControl } from '../lib/agent-menu-target'
import { currentForkSourceMatches, type CurrentForkReview, type CurrentForkSession } from '../lib/agent-current-fork'
import type { TakeoverSource } from '../lib/session-takeover'
import type { FocusContext } from '../lib/focus-context'
import { uniqueSessionPresentation } from '../lib/session-presentation'
import { focusAgentMenuLocation, requireFocusAgentMenuLocation } from '../lib/focus-agent-menu-location'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { useAgentCurrentForkControls } from './AgentCurrentForkControls'
import { FocusWorkspaceStage } from './FocusWorkspaceStage'
import { SessionLearningSurface } from './SessionLearningSurface'
import { SessionTakeoverSurface } from './SessionTakeoverSurface'
import { AgentMenuDerive } from './AgentMenuContent'
import { SettingsNavigation } from './SettingsNavigation'
import { SemanticIcon } from './semantic-icons'
import * as Menu from './HoverDropdownMenu'

type Subject = AgentMenuTarget & Pick<FocusContext, 'name' | 'providerId' | 'executorId' | 'detail'>
type Location = ReturnType<typeof focusAgentMenuLocation>['reference']
export type FocusDiscussionOrigin = { trigger: HTMLElement | null; dismiss(): void }

/** Own the review outside either menu. The original Region, when known, remains the only valid destination. */
export function useFocusAgentDerive(context: Subject, session: CurrentForkSession | undefined, reference: Location | undefined,
  trigger: HTMLElement | null, dismiss: () => void) {
  const [learning, setLearning] = useState<{ source: { hostId: string; agentSessionId: string }; label: string } | null>(null)
  const [takeover, setTakeover] = useState<TakeoverSource | null>(null)
  const forkOrigin = reference ? { workspaceId: reference.displayWorkspaceId, tabGroupId: reference.groupId,
    tabId: reference.tabId, regionId: reference.regionId, sessionId: context.id } : { sessionId: context.id }
  const fork = useAgentCurrentForkControls({ session: session ?? null, linkOrigin: forkOrigin, readOnly: false, sessionSource: !reference })
  function open(action: 'take-over' | 'pass-on-experience' | AgentDerivedAction | CurrentForkReview): boolean {
    const state = useAppStore.getState()
    const current = uniqueSessionPresentation(state.sessions, context.id)
    if (current?.kind !== 'agent' || current.hostId !== context.hostId || !context.control || !sameAgentControl(current.control, context.control)) {
      state.reportError(new Error('The original Agent or Run changed. Reopen this Agent menu to review its current source.'),
        { kind: 'indeterminate', ...(context.control ? { subject: context.control } : {}) })
      return true
    }
    if (typeof action !== 'string' && 'operationId' in action && !currentForkSourceMatches(action, current)) {
      state.reportError(new Error('The reviewed source conversation changed. Review its current identity before this fork.'))
      return true
    }
    if (reference) {
      try { requireFocusAgentMenuLocation(state, context, reference) }
      catch (error) { state.reportError(error); return true }
      dismiss()
      if (!state.focusExecutionSession(context.id, reference)) return true
      const target = { tabId: reference.tabId, regionId: reference.regionId, sessionId: current.id, control: current.control }
      state.requestRegionDerivedAction(typeof action === 'string' ? { ...target, actionId: action }
        : 'operationId' in action ? { ...target, actionId: 'fork', forkReview: action }
        : { ...target, actionId: action.id, derived: { ...action } })
      return true
    }
    dismiss()
    if (typeof action !== 'string' && 'operationId' in action) return false // Retain the Fork owner's session review.
    const source = { hostId: current.control.hostId, agentSessionId: current.control.agentSessionId }
    if (action === 'pass-on-experience') setLearning({ source, label: context.name })
    else setTakeover({ kind: 'session', ...source, presentationSessionId: current.id,
      expectedRun: { ...current.control.run }, cwd: current.workspacePath, label: context.name, executorId: current.executorId,
      diagnostic: current.status.detail ?? context.detail, origin: { sessionId: current.id },
      ...(typeof action !== 'string' ? { derived: { ...action } } : {}) })
    return true
  }
  return {
    onTakeOver: session ? () => open('take-over') : undefined,
    onLearn: context.control ? () => open('pass-on-experience') : undefined,
    onDerived: session ? (action: AgentDerivedAction) => open(action) : undefined,
    controls: () => fork.actionAt(forkOrigin, undefined, null, open),
    forkAction: (action: AgentDerivedAction) => fork.actionAt(forkOrigin, { id: action.id, label: action.label, instruction: action.instruction }, null, open),
    review: <>
      {learning ? <FocusWorkspaceStage sessionId={context.id} trigger={trigger} onNavigateAway={() => setLearning(null)}>
        <SessionLearningSurface source={learning.source} label={learning.label} sourceExecutorId={context.executorId}
          sourceProviderId={context.providerId ?? undefined} active returnTrigger={trigger} onClose={() => setLearning(null)} />
      </FocusWorkspaceStage> : null}
      {takeover ? <FocusWorkspaceStage sessionId={context.id} trigger={trigger} onNavigateAway={() => setTakeover(null)}>
        <SessionTakeoverSurface source={takeover} active returnTrigger={trigger} onClose={() => setTakeover(null)} />
      </FocusWorkspaceStage> : null}
      {fork.reviewOrigin ? <FocusWorkspaceStage sessionId={context.id} trigger={trigger} onNavigateAway={fork.cancel}>
        {fork.reviewAt(fork.reviewOrigin, context.name, true, null, trigger)}
      </FocusWorkspaceStage> : null}
    </>
  }
}

/** A single original object uses the same configured actions and dispatch as its own card. */
export function FocusSourceActions({ session, name, container, origin }: {
  session: CurrentForkSession; name: string; container: HTMLElement | null; origin: FocusDiscussionOrigin
}) {
  const settings = useContext(SettingsNavigation)
  const active = useWorkbenchPresentationActive()
  const [reference, setReference] = useState<Location>()
  const invoked = useRef(false)
  function dismiss() { invoked.current = true; origin.dismiss() }
  const { id, hostId, control, executorId, providerId } = session
  const derive = useFocusAgentDerive({ id, hostId, control, executorId, providerId, name, detail: session.status.detail ?? '' },
    session, reference, origin.trigger, dismiss)
  return <>{container ? createPortal(<Menu.Root modal={false} onOpenChange={open => {
    if (open) {
      invoked.current = false
      setReference(focusAgentMenuLocation(useAppStore.getState(), session).reference)
    }
  }}>
    <Menu.Trigger className="tab-context-menu__item focus-project-menu-action" data-focus-source-actions="" title={name}>
      <SemanticIcon name="action.derived-action" size={14} /><span>Actions for {name}</span><SemanticIcon name="navigation.submenu" size={12} />
    </Menu.Trigger>
    <Menu.Portal container={container}><Menu.Content className="tab-context-menu focus-context-menu" data-focus-source-menu=""
      side="right" align="start" collisionPadding={8} onCloseAutoFocus={event => { if (invoked.current) event.preventDefault() }}>
      <AgentMenuDerive canControl deriveControl={session.control} onLearn={derive.onLearn} onTakeOver={derive.onTakeOver}
        onDerived={derive.onDerived} controls={derive.controls()} forkAction={derive.forkAction}
        onCustomize={settings ? () => { dismiss(); settings.open('derived-actions') } : undefined} />
    </Menu.Content></Menu.Portal>
  </Menu.Root>, container) : null}{active ? derive.review : null}</>
}

import { AutomationEntry } from './automation/AutomationEntry'
import { AgentWorkModeBadge } from './AgentWorkModeBadge'
import { AgentOperationFeedback } from './AgentOperationFeedback'
import { RegionCurrentDemand } from './RegionCurrentDemand'
import { AgentConnections } from './AgentConnections'
import { AgentHandsonOrigins } from './AgentHandsonOrigins'
import { useObservedAppStore, useWorkfaceField } from '../lib/use-observed-app-store'
import { createSessionWorkfaceSelector } from '../lib/session-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AgentSessionControl } from '../../../shared/contracts'
import type { AgentDerivedAction } from '@agentmux/core/agent-derived-actions'
import { SettingsNavigation } from './SettingsNavigation'
import { createPortal } from 'react-dom'
import * as DropdownMenu from './HoverDropdownMenu'
import { RegionCopyLinkRow, regionCopyLinkActions, RegionMenuEntryView, useRegionMenuEntries, useRegionMenuObservation, type RegionContextContribution } from './RegionContextMenu'
import { AgentMenuContent } from './AgentMenuContent'
import { AgentWorkfaceMenu } from './AgentWorkfaceMenu'
import { AgentRegionContextMenu } from './AgentRegionContextMenu'
import type { CurrentForkMenuAction } from './AgentCurrentForkControls'
import { AgentMenuIdentityActions } from './AgentMenuIdentityActions'
import { useSessionStop } from './SessionStop'
import { useWorkbenchPresentationActive, WorkbenchPresentationContext } from '../lib/workbench-presentation'
import { useAgentPromotion } from '../lib/use-agent-promotion'
import { WorkbenchMenuScope, WorkbenchMenuSubmit } from './WorkbenchMenuScope'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { HostBadge } from './HostBadge'
import type { RegionExecutionHost } from '../lib/region-execution-host'
import { useAgentNativeSourceControls, nativeSourceLabel, type AgentNativeSourceReference } from './AgentNativeSourceControls'
import { moveReadingHost } from '../lib/move-reading-host'

const ThemeActionMoreIcon = semanticIconComponent('action.more')

function createRegionHeaderCleanup(host: HTMLDivElement | null, surface: HTMLElement | null | undefined) {
  return () => {
    host?.remove()
    surface?.removeAttribute('data-agent-header-placement')
  }
}

/** SessionPane owns identity/reading; layout and address actions arrive already bound to the Region. */
export function AgentRegionHeader({ name, executorLabel, sessionId, sessionKind, executionHost, regionId, visible = true, readOnly, onHistory, onTakeOver, onPromotion, onLearn, onDerived, onRefreshObservation, refreshing = false, portalTargetId = null, resultReview, recordDetails, nativeSession, currentConversationActions, forkAction, deriveControl }: {
  name: string
  executorLabel: string
  sessionId: string
  sessionKind: 'agent' | 'terminal'
  executionHost: RegionExecutionHost
  regionId: string | undefined
  /** A parked Tab can still be active in its document. Observe only this visible occurrence. */
  visible?: boolean
  readOnly: boolean
  onHistory: ((trigger?: HTMLButtonElement) => void) | undefined
  onTakeOver?: ((trigger?: HTMLButtonElement) => void) | undefined
  onPromotion?: ((trigger?: HTMLElement) => void) | undefined
  onLearn?: ((trigger?: HTMLButtonElement) => void) | undefined
  deriveControl?: AgentSessionControl | undefined
  onDerived?: ((action: AgentDerivedAction, trigger?: HTMLButtonElement, reviewedControl?: AgentSessionControl) => void) | undefined
  onRefreshObservation?: (() => void) | undefined
  refreshing?: boolean
  /** One precise owner may present its existing controls in the Focus bar. */
  portalTargetId?: string | null
  resultReview?: ReactNode
  recordDetails?: ReactNode
  currentConversationActions?: CurrentForkMenuAction | null | undefined
  forkAction?: ((action: AgentDerivedAction) => CurrentForkMenuAction | null) | undefined
  nativeSession?: AgentNativeSourceReference | undefined
}) {
  const settings = useContext(SettingsNavigation)
  const scope = useMemo(() => ({ sessionIds: sessionKind === 'agent' ? [sessionId] : [],
    navigation: false, liveSessionDisplay: visible }), [sessionKind, sessionId, visible])
  const selectSession = useMemo(() => createSessionWorkfaceSelector(sessionId, visible), [sessionId, visible])
  const connectorSession = useObservedAppStore('avatar', visible, scope, state => {
    const session = sessionKind === 'agent' ? selectSession(state) : undefined
    return session?.kind === 'agent' ? session : undefined
  })
  const presentation = useContext(WorkbenchPresentationContext)
  const selectedRegion = useWorkfaceField('workbenchSpaceSelection', selection => Boolean(regionId && selection?.regionId === regionId))
  const promotion = useAgentPromotion(readOnly ? null : connectorSession, name, presentation.reference && regionId ? { ...presentation.reference, regionId } : undefined, regionId, onPromotion)
  const entries = useRegionMenuEntries()
  const active = useWorkbenchPresentationActive()
  const stop = useSessionStop(active)
  const moreTrigger = useRef<HTMLButtonElement>(null)
  const menuObservation = useRegionMenuObservation()
  const [localMenuOpen, setLocalMenuOpen] = useState(false)
  function changeMenu(open: boolean) { setLocalMenuOpen(open); menuObservation.onOpen(open) }
  function submitMenu() {
    setLocalMenuOpen(false)
    if (menuObservation.onSubmitted) menuObservation.onSubmitted()
    else menuObservation.onOpen(false)
  }
  const nativeSource = useAgentNativeSourceControls({ session: nativeSession ?? null, readOnly })
  useLayoutEffect(() => {
    if (sessionKind !== 'agent' || !menuObservation.setAgentMenuAvailable) return
    menuObservation.setAgentMenuAvailable(true)
    return () => menuObservation.setAgentMenuAvailable?.(false)
  }, [sessionKind, menuObservation.setAgentMenuAvailable])
  const home = useRef<HTMLDivElement>(null)
  const handoffFocus = useRef(false)
  const [host] = useState(() => {
    // Static SessionPane presentation has no DOM host to move.
    if (typeof document === 'undefined') return null
    const element = document.createElement('div')
    element.className = 'agent-region-header-host'
    return element
  })
  const targetId = readOnly ? null : portalTargetId
  useLayoutEffect(() => {
    const local = home.current
    if (!host || !local) return
    const document = local.ownerDocument
    // The direct home owns this occurrence's inset even when the host moves.
    const surface = local.parentElement
    const attach = () => {
      const target = targetId ? document.getElementById(targetId) : null
      const destination = target ?? local
      if (host.parentElement !== destination) {
        if (host.isConnected && destination.isConnected && host.ownerDocument === destination.ownerDocument) {
          moveReadingHost(host, destination)
        } else destination.append(host)
      }
      if (surface?.classList.contains('agent-surface')) {
        const placement = host.parentElement === local ? 'local' : 'external'
        if (surface.dataset.agentHeaderPlacement !== placement) surface.dataset.agentHeaderPlacement = placement
      }
      return targetId === null || target !== null
    }
    // Missing destinations keep the original local Header readable and operable.
    if (attach()) return
    const observer = new MutationObserver(() => { if (attach()) observer.disconnect() })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [host, targetId])
  useLayoutEffect(() => createRegionHeaderCleanup(host, home.current?.parentElement), [host])
  const menuLinks = (Menu: typeof ContextMenu | typeof DropdownMenu, contextual?: RegionContextContribution | null) =>
    sessionKind === 'agent' ? <AgentMenuIdentityActions
      links={regionCopyLinkActions([...(contextual?.agentLink ? [{ kind: 'action' as const, action: contextual.agentLink }] : []), ...entries])}
      session={nativeSession ?? null} providerId={connectorSession?.providerId} executorId={connectorSession?.executorId}
      executorLabel={executorLabel} Item={Menu.Item} Group={Menu.Group} Label={Menu.Label} />
      : entries.some(entry => entry.kind === 'action') ? <RegionCopyLinkRow entries={entries}
        Item={Menu.Item} Group={Menu.Group} Label={Menu.Label} labelPresentation="tooltip" /> : null
  const contextual = menuObservation.contextualMenu
  const content = (Menu: typeof ContextMenu | typeof DropdownMenu, links: ReactNode) => <AgentMenuContent
    name={name} executorLabel={executorLabel} sessionId={nativeSession?.control.agentSessionId ?? sessionId}
    sessionKind={sessionKind} executionHost={executionHost} readOnly={readOnly} deriveControl={deriveControl}
    links={links}
    promotionAvailable={promotion.available}
    onPromote={promotion.open ? () => { handoffFocus.current = true; promotion.open?.(moreTrigger.current ?? undefined) } : undefined}
    onRestart={entries.find(entry => entry.kind === 'restart')?.onSelect}
    onStop={sessionKind === 'agent' && !readOnly ? () => {
      stop.requestStop(nativeSession ? { id: nativeSession.id, hostId: nativeSession.control.hostId, control: nativeSession.control } : null, name, moreTrigger.current)
    } : undefined}
    onTakeOver={onTakeOver ? () => { handoffFocus.current = true; onTakeOver(moreTrigger.current ?? undefined) } : undefined}
    onLearn={onLearn ? () => { handoffFocus.current = true; onLearn(moreTrigger.current ?? undefined) } : undefined}
    onDerived={onDerived ? (action, reviewedControl) => { handoffFocus.current = true; onDerived(action, moreTrigger.current ?? undefined, reviewedControl) } : undefined}
    onCustomize={settings ? () => settings.open('derived-actions') : undefined}
    onHistory={onHistory ? () => { handoffFocus.current = true; onHistory(moreTrigger.current ?? undefined) } : undefined}
    onRefreshObservation={onRefreshObservation} refreshing={refreshing}
    nativeSourceDetails={nativeSource.details} nativeSourceCheck={nativeSource.checkAction}
    nativeSourceRecoveryLabel={nativeSource.recoveryLabel}
    extensions={{ controls: currentConversationActions, forkAction,
      workface: entries.some(entry => ['layout', 'swaps', 'promote', 'window'].includes(entry.kind))
        ? <AgentWorkfaceMenu entries={entries} mode={sessionKind} /> : null,
      connections: entries.some(entry => entry.kind === 'connector-group') ? entries.filter(entry => entry.kind === 'connector-group')
        .map((entry, index) => <RegionMenuEntryView key={index} entry={entry} index={index} nested
          Item={Menu.Item} Separator={Menu.Separator} Group={Menu.Group} Label={Menu.Label}
          Sub={Menu.Sub} SubTrigger={Menu.SubTrigger} SubContent={Menu.SubContent} Portal={Menu.Portal} />) : null }} />
  function closeMenuFocus(event: Event) {
    const closing = event.target as Element | null
    const owner = closing?.ownerDocument ?? moreTrigger.current?.ownerDocument
    const focused = owner?.activeElement
    const laterFocus = closing?.nodeType === 1 && focused && focused !== owner?.body && !closing.contains(focused)
    if (handoffFocus.current || menuObservation.dialogOpen || stop.dialog !== null || laterFocus) event.preventDefault()
    handoffFocus.current = false
  }
  const sourceLabel = nativeSession && nativeSourceLabel(nativeSession)
  const header = <header className="agent-region-header"
    data-agent-session-id={sessionKind === 'agent' ? sessionId : undefined} data-owner-region-id={regionId}
    data-session-kind={sessionKind}
    aria-label={`${sessionKind === 'agent' ? 'Agent' : 'Terminal'} ${name}; ${readOnly ? 'Read-only; ' : ''}${executorLabel}; ${sessionKind === 'agent' ? 'Session' : 'Terminal'} ${sessionId}; Host ${executionHost.label}`}>
    <strong className="agent-region-header__name" title={name}>{name}</strong>
    {sessionKind === 'agent' ? <AgentWorkModeBadge source={connectorSession ?? (executionHost.id === null ? undefined : {
      hostId: executionHost.id, workspacePath: '', resourceUnobserved: true
    })} /> : <HostBadge host={executionHost} />}
    {connectorSession?.kind === 'agent' ? <AgentOperationFeedback compact="region" subject={{ hostId: connectorSession.control.hostId, agentSessionId: connectorSession.control.agentSessionId, regionId }} /> : null}
    {readOnly ? <span className="agent-region-header__mode">Read-only</span> : null}
    {promotion.feedback}
    {!readOnly && connectorSession?.control.hostId === 'local' && presentation.surface !== 'mote' ?
      <AgentHandsonOrigins key={connectorSession.control.agentSessionId} hostId={connectorSession.control.hostId}
        agentSessionId={connectorSession.control.agentSessionId} active={active && selectedRegion} compact /> : null}
    {recordDetails}
    {resultReview}
    {!readOnly && connectorSession && <AutomationEntry key={`automation:${connectorSession.id}`} session={connectorSession} name={name} />}
    {!readOnly && connectorSession?.kind === 'agent' ? <AgentConnections session={connectorSession} regionId={regionId} visible={visible} /> : null}
    {sessionKind === 'agent' && nativeSession ? <RegionCurrentDemand agentSessionId={nativeSession.control.agentSessionId} hostId={nativeSession.control.hostId} /> : null}
    <DropdownMenu.Root open={menuObservation.moreOpen ?? localMenuOpen} onOpenChange={changeMenu}>
      <DropdownMenu.Trigger ref={moreTrigger} className="agent-region-header__more"
        aria-label={`More actions for ${name}${sourceLabel ? `; ${sourceLabel}` : ''}`} title={[name, executorLabel, executionHost.label, sourceLabel].filter(Boolean).join('; ')}
        onPointerDown={event => event.stopPropagation()}>
        {sourceLabel ? <span className="agent-region-header__source" data-native-source-marker="">{sourceLabel}</span> : null}
        <ThemeActionMoreIcon size={14} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal><DropdownMenu.Content className="tab-context-menu agent-region-menu"
        data-menu-entry="more" data-owner-region-id={regionId} data-agent-session-id={sessionKind === 'agent' ? sessionId : undefined} side="bottom" align="end" sideOffset={0} collisionPadding={8}
        onPointerDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={closeMenuFocus}>
        <WorkbenchMenuScope.Provider value={DropdownMenu}><WorkbenchMenuSubmit.Provider value={submitMenu}>{content(DropdownMenu, menuLinks(DropdownMenu))}</WorkbenchMenuSubmit.Provider></WorkbenchMenuScope.Provider>
      </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>
    {sessionKind === 'agent' && menuObservation.setAgentMenuAvailable ? <WorkbenchMenuScope.Provider value={ContextMenu}>
      <WorkbenchMenuSubmit.Provider value={submitMenu}>
        <AgentRegionContextMenu regionId={regionId} sessionId={sessionId} tools={contextual?.tools}
          onCloseAutoFocus={event => {
            closeMenuFocus(event)
            menuObservation.onContextCloseAutoFocus?.(event)
          }}>
          {content(ContextMenu, menuLinks(ContextMenu, contextual))}
        </AgentRegionContextMenu>
      </WorkbenchMenuSubmit.Provider>
    </WorkbenchMenuScope.Provider> : null}
  </header>
  return <>{host ? <><div ref={home} className="agent-region-header-home" />{createPortal(header, host)}</> : header}{active ? <>{stop.dialog}{promotion.dialog}</> : null}</>
}

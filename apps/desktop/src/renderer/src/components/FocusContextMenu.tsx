import * as ContextMenu from '@radix-ui/react-context-menu'
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject, type ReactNode } from 'react'
import type { AgentMuxFocusContextReference } from '@agentmux/core/focus-control'
import { FocusSelectionMenu } from './FocusSelectionMenu'
import { SettingsNavigation } from './SettingsNavigation'
import { useShallow } from 'zustand/react/shallow'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { FocusContext } from '../lib/focus-context'
import { agentRosterMenuActions } from '../lib/agent-roster-menu'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { useAppStore } from '../store'
import { existingFocusAgentPin, focusAgentPinKeys, resolveFocusAgentPins, setFocusAgentPinMode, type FocusAgentPinGroup } from '../lib/focus-agent-pins'
import { AgentMenuIdentityActions } from './AgentMenuIdentityActions'
import { createRegionCopyModel, regionCopyLinkActions, RegionMenuEntryView } from './RegionContextMenu'
import { AgentSessionReadingSurface } from './AgentSessionReadingSurface'
import { FocusWorkspaceStage } from './FocusWorkspaceStage'
import { FOCUS_AGENT_PIN_MODES, resolveFocusAgentPinMode, type FocusAgentPinMode } from '../../../shared/focus-preferences'
import { FocusAgentPinMark, focusAgentPinLabels } from './FocusAgentPinMark'
import { FocusAgentWorkspaceMenu } from './FocusAgentWorkspaceMenu'
import { focusAgentMenuLocation, requireFocusAgentMenuLocation } from '../lib/focus-agent-menu-location'
import { AgentMenuContent } from './AgentMenuContent'
import { moveAcrossWorkbenchChoiceRow, moveAlongWorkbenchActionRow, WorkbenchActionRows } from './WorkbenchActionRows'
import { WorkbenchMenuScope, WorkbenchMenuSubmit } from './WorkbenchMenuScope'
import { useAgentNativeSourceControls } from './AgentNativeSourceControls'
import { useFocusAgentDerive } from './FocusAgentDerive'
import { agentMenuSession } from '../lib/agent-menu-target'
import { executionHostProjection } from '../lib/region-execution-host'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { useSessionStop } from './SessionStop'
import { useSessionRestart } from './SessionRestart'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { useAgentConnectorMenu } from '../lib/use-agent-connector-menu'
import { useAgentPromotion } from '../lib/use-agent-promotion'
import { requestWorkbenchReferenceClose } from '../lib/workbench-close-request'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { focusSourceObservationLabel } from '../lib/focus-source-model'

const ThemeActionEditIcon = semanticIconComponent('action.edit')
const AgentIcon = semanticIconComponent('object.agent')
const InformationIcon = semanticIconComponent('status.info')


/** The original card carries both its presentation address and canonical execution control. */
export function FocusContextMenu({ selection, ...props }: Parameters<typeof LocalFocusContextMenu>[0] & {
  selection?: ReadonlyMap<string, AgentMuxFocusContextReference> | undefined
}) {
  return selection ? <FocusSelectionMenu selection={selection} open={props.open}
    onOpenChange={props.onOpenChange} onRestoreFocus={props.onRestoreFocus}>{props.children}</FocusSelectionMenu>
    : props.context.access ? <SourceFocusContextMenu {...props} /> : <LocalFocusContextMenu {...props} />
}

const UnpinFromFocus = semanticIconComponent('action.unpin')
const pinChoices = ['unpinned', ...FOCUS_AGENT_PIN_MODES] as const

function FocusAgentPinItem({ group, pinKeys, onUnpin }: { group: FocusAgentPinGroup; pinKeys: readonly string[]; onUnpin?: (() => void) | undefined }) {
  const saved = useAppStore(state => state.pinnedItems[group.scope])
  const current = existingFocusAgentPin(resolveFocusAgentPins(saved ?? [], group.originalPins), pinKeys)
  const pinKey = current?.key ?? pinKeys[0]!
  const mode = current?.mode ?? 'unpinned'
  const defaultMode = useAppStore(state => resolveFocusAgentPinMode(state.config?.focus?.defaultAgentPinMode))
  const row = useRef<HTMLDivElement>(null)
  function select(value: FocusAgentPinMode | 'unpinned') {
    if (value === mode) return
    if (value === 'unpinned') {
      onUnpin?.()
      setFocusAgentPinMode(group, pinKeys, null)
    } else {
      const doc = row.current?.ownerDocument
      if (value === 'pinned-only' || onUnpin) doc?.defaultView?.requestAnimationFrame(() => {
        if (doc.activeElement !== doc.body) return
        const selector = `[data-focus-pin-group="${CSS.escape(group.scope)}"] [data-focus-agent-pin="${CSS.escape(pinKey)}"] button.focus-context`
        doc.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true })
      })
      setFocusAgentPinMode(group, pinKeys, value)
    }
  }
  const items = pinChoices.map(value => {
    const name = value === 'unpinned' ? 'Unpinned' : focusAgentPinLabels[value]
    const isDefault = mode === 'unpinned' && value === defaultMode
    return { value, name, isDefault, label: isDefault ? `${name} (Default)` : name }
  })
  return <ContextMenu.RadioGroup ref={row} role="presentation" value={mode} data-workbench-choice-row="">
    <WorkbenchActionRows Group={ContextMenu.Group} Label={ContextMenu.Label} labelPresentation="group"
      rows={[{ id: 'pin-mode', label: 'Pin mode', clusters: [items] }]} itemKey={item => item.value}
      renderItem={(item, props) => <ContextMenu.RadioItem {...props} className="tab-context-menu__item workbench-menu-row__item"
        value={item.value} aria-label={item.name} textValue={item.name} aria-description={item.isDefault ? 'Default for new pins' : undefined}
        data-workbench-row-entry={item.isDefault || (mode !== 'unpinned' && item.value === mode) ? '' : undefined}
        onKeyDown={moveAlongWorkbenchActionRow} onSelect={() => select(item.value)}>
        {item.value === 'unpinned' ? <UnpinFromFocus size={16} aria-hidden="true" /> : <FocusAgentPinMark mode={item.value} size={16} />}
      </ContextMenu.RadioItem>} />
  </ContextMenu.RadioGroup>
}

type LocalMenuProps = {
  open: boolean; context: FocusContext; children: ReactNode; onOpenChange(open: boolean): void; onRename(): void; onRestoreFocus(): void; pinGroup?: FocusAgentPinGroup | undefined
  onUnpin?: (() => void) | undefined
}

function LocalFocusContextMenu(props: LocalMenuProps) {
  return <FocusAgentMenu {...props} />
}

/** Repeated links resolve their original subject only at menu intent. Keep the
 * confirmation controller after dismissal, without starting one for every link. */
export function FocusAgentMenu({ open, resolve, context: live, disabled, children, onOpenChange, ...actions }:
  Omit<LocalMenuProps, 'context'> & { disabled?: boolean } & (
    { context: FocusContext; resolve?: never } | { context?: never; resolve(): FocusContext | undefined }
  )) {
  const origin = useRef<HTMLElement | null>(null)
  const [requested, setSubject] = useState<FocusContext>()
  const subject = live ?? requested
  function change(next: boolean) {
    if (next && !live) {
      const context = resolve()
      if (!context) return
      setSubject(context)
    }
    onOpenChange(next)
  }
  return <ContextMenu.Root modal={false} open={open} onOpenChange={change}>
    <ContextMenu.Trigger asChild disabled={!!disabled} onContextMenu={event => {
      origin.current = (event.target as Element).closest<HTMLElement>('button') ?? event.currentTarget
    }} onKeyDown={event => {
      if (disabled || (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey))) return
      event.preventDefault()
      const trigger = (event.target as Element).closest('button') ?? event.currentTarget
      const rect = trigger.getBoundingClientRect()
      trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left, clientY: rect.bottom }))
    }}>{children}</ContextMenu.Trigger>
    {subject && <LocalAgentActions {...actions} open={open} context={subject} origin={origin} onOpenChange={onOpenChange} />}
  </ContextMenu.Root>
}

function LocalAgentActions({ open, context, origin, onOpenChange, onRename, onRestoreFocus, pinGroup, onUnpin }:
  Omit<LocalMenuProps, 'children'> & { origin: RefObject<HTMLElement | null> }) {
  const active = useWorkbenchPresentationActive()
  const pinKeys = open && pinGroup ? focusAgentPinKeys(context, pinGroup.runtimeByHost) : undefined
  const settings = useContext(SettingsNavigation)
  const activeRef = useRef(active); activeRef.current = active
  const sessionId = context.id
  const actionOwnsFocus = useRef(false)
  const stop = useSessionStop(active)
  const restart = useSessionRestart(active)
  const connector = useAgentConnectorMenu(undefined, context.id, undefined, { source: context, active })
  const notifyConnector = useRef(connector.onOpen)
  notifyConnector.current = connector.onOpen
  useLayoutEffect(() => {
    if (open) actionOwnsFocus.current = false
    notifyConnector.current(open)
  }, [open])
  // Keep the original confirmation controller through dismissal, but only an open
  // menu subscribes to Store changes. Closed cards add no update fan-out/readers.
  const subscribe = useCallback((listener: () => void) => open ? useAppStore.subscribe(listener) : () => {}, [open])
  const selectFacts = useShallow((state: ReturnType<typeof useAppStore.getState>) => ({
    session: agentMenuSession(state.sessions, context),
    host: state.config?.hosts.find(host => host.id === (context.control?.hostId ?? context.hostId)),
    executor: context.executorId ? state.config?.executors[context.executorId] : undefined,
    config: state.config, sessions: state.sessions, tabs: state.tabs, layouts: state.layouts,
    spaceZoneBindings: state.spaceZoneBindings, spatialRequests: state.spatialRequests,
    topicCategories: state.topicCategories,
    projectGroups: state.projectGroups, scratchTopicSnapshots: state.scratchTopicSnapshots
  }))
  const heldFacts = useRef<ReturnType<typeof selectFacts> | null>(null)
  const readFacts = useCallback(() => {
    if (open) heldFacts.current = selectFacts(useAppStore.getState())
    return heldFacts.current
  }, [open, selectFacts])
  const facts = useSyncExternalStore(subscribe, readFacts, readFacts)
  const { session, host, executor } = facts ?? {}
  const location = useMemo(() => open && facts ? focusAgentMenuLocation(facts, context) : null, [open, facts, context])
  const promotion = useAgentPromotion(session, context.name, location?.reference)
  const [reading, setReading] = useState<{ source: { hostId: string; agentSessionId: string }; label: string } | null>(null)
  const derive = useFocusAgentDerive(context, session, location?.reference, origin.current, () => { actionOwnsFocus.current = true })
  function openHistory() {
    if (!context.control) return
    actionOwnsFocus.current = true
    setReading({ source: { hostId: context.control.hostId, agentSessionId: context.control.agentSessionId }, label: context.name })
  }
  const nativeSource = useAgentNativeSourceControls({ session: session ?? null, readOnly: false })
  const [refreshing, setRefreshing] = useState(false)
  async function refreshObservation() {
    setRefreshing(true)
    try { await useAppStore.getState().refreshSession(context.id) }
    catch (error) { useAppStore.getState().reportError(error) }
    finally { setRefreshing(false) }
  }
  const actions = context.control ? agentRosterMenuActions({ sessionId: context.control.agentSessionId, writeClipboardText: async text => {
    await copyTextToClipboard(text, error => useAppStore.getState().reportError(error))
  } }) : [{ key: 'copy-session' as const, label: 'Copy Agent Link' as const, onSelect: async () => {
    useAppStore.getState().reportError(new Error('The original canonical Agent identity is not confirmed. No Agent link was copied.'), {
      kind: 'indeterminate', summary: 'The original work surface and draft are kept. Refresh this Agent’s identity, then retry Copy Agent Link.'
    })
  } }]
  const regionLinks = location?.reference ? regionCopyLinkActions(createRegionCopyModel({ regionId: location.reference.regionId, agentSessionId: null,
    writeClipboardText: async text => {
      try { requireFocusAgentMenuLocation(useAppStore.getState(), context, location.reference!); await copyTextToClipboard(text, error => useAppStore.getState().reportError(error)) }
      catch (error) { useAppStore.getState().reportError(error) }
    } }).entries) : []
  function closeWorkface(reference: WorkbenchProjectionSelection) {
    try {
      const surface = useAppStore.getState().tabs[reference.tabId]?.regions[reference.regionId]
      if (surface?.kind !== 'agent' || surface.sessionId !== context.id) throw Error('This Agent workface changed. Choose its current exact position before closing.')
      actionOwnsFocus.current = true
      requestWorkbenchReferenceClose(reference)
    } catch (error) { useAppStore.getState().reportError(error) }
  }
  return <>
    {open ? <DocumentOverlayPortal component={ContextMenu.Portal}>
      <ContextMenu.Content className="tab-context-menu focus-context-menu" data-agent-session-id={sessionId} collisionPadding={8} onKeyDownCapture={moveAcrossWorkbenchChoiceRow}
        onCloseAutoFocus={event => {
          if (!activeRef.current) { event.preventDefault(); return }
          const activeElement = document.activeElement
          const closing = event.target
          const laterFocus = activeElement instanceof HTMLElement && activeElement !== document.body &&
            closing instanceof HTMLElement && !closing.contains(activeElement)
          if (actionOwnsFocus.current || connector.dialogOpen || laterFocus) { event.preventDefault(); actionOwnsFocus.current = false }
          else onRestoreFocus()
        }}>
        <WorkbenchMenuScope.Provider value={ContextMenu}><WorkbenchMenuSubmit.Provider value={() => onOpenChange(false)}>
          <AgentMenuContent name={context.name} executorLabel={executor?.label ?? context.providerId ?? 'Executor unknown'}
            sessionId={context.control?.agentSessionId}
            executionHost={executionHostProjection(context.control?.hostId ?? context.hostId, context.workspacePath, host)}
            links={<AgentMenuIdentityActions links={[...actions.map(action => ({ ...action, icon: <AgentIcon size={16} /> })), ...regionLinks]}
              session={session ?? null} providerId={session?.providerId ?? context.providerId ?? undefined} executorId={context.executorId}
              executorLabel={executor?.label ?? context.providerId ?? 'Executor unknown'} Item={ContextMenu.Item} Group={ContextMenu.Group} Label={ContextMenu.Label} />}
            promotionAvailable={promotion.available}
            onPromote={promotion.open ? () => { actionOwnsFocus.current = true; promotion.open?.(origin.current ?? undefined) } : undefined}
            onHistory={context.control ? openHistory : undefined}
            onLearn={derive.onLearn} onTakeOver={derive.onTakeOver} deriveControl={session?.control} onDerived={derive.onDerived}
            onCustomize={settings ? () => { actionOwnsFocus.current = true; settings.open('derived-actions') } : undefined}
            nativeSourceDetails={nativeSource.details} nativeSourceCheck={nativeSource.checkAction} nativeSourceRecoveryLabel={nativeSource.recoveryLabel}
            onRefreshObservation={session ? refreshObservation : undefined} refreshing={refreshing}
            onRestart={() => { actionOwnsFocus.current = true; onRestoreFocus(); restart.requestRestart(context, context.name, origin.current) }}
            onStop={() => { actionOwnsFocus.current = true; onRestoreFocus(); stop.requestStop(context, context.name, origin.current) }}
            extensions={{ controls: derive.controls(), forkAction: derive.forkAction,
              workface: location && (location.references.length > 0 || location.issue)
                ? <FocusAgentWorkspaceMenu target={context} references={location.references} issue={location.issue} onClose={closeWorkface} /> : null,
              connections: connector.group ? <RegionMenuEntryView entry={{ kind: 'connector-group', group: connector.group }} index={0} nested
                Item={ContextMenu.Item} Group={ContextMenu.Group} Label={ContextMenu.Label} Separator={ContextMenu.Separator}
                Sub={ContextMenu.Sub} SubTrigger={ContextMenu.SubTrigger} SubContent={ContextMenu.SubContent} Portal={ContextMenu.Portal} /> : null,
              identityActions: <><ContextMenu.Item className="tab-context-menu__item" onSelect={() => {
              actionOwnsFocus.current = true; onRename()
            }}><ThemeActionEditIcon size={14} /><span>Rename Agent</span></ContextMenu.Item>{pinKeys?.[0] && pinGroup ? <FocusAgentPinItem group={pinGroup} pinKeys={pinKeys} onUnpin={onUnpin} /> : null}</> }} />
        </WorkbenchMenuSubmit.Provider></WorkbenchMenuScope.Provider>
      </ContextMenu.Content>
    </DocumentOverlayPortal> : null}
  {promotion.feedback}{active ? <>{promotion.dialog ? <FocusWorkspaceStage sessionId={context.id} trigger={origin.current} onNavigateAway={promotion.dismiss}>{promotion.dialog}</FocusWorkspaceStage> : null}{restart.dialog}{stop.dialog}{connector.dialog}{reading ? <AgentSessionReadingSurface source={reading.source} label={reading.label} returnTrigger={origin.current} onClose={() => setReading(null)} /> : null}
    {derive.review}</> : null}</>
}


/** The common menu body consumes source-qualified capabilities; no local Session lookup. */
function SourceFocusContextMenu({ context, children, open, onOpenChange, onRename, onRestoreFocus, pinGroup, onUnpin }: Parameters<typeof LocalFocusContextMenu>[0]) {
  const access = context.access!, active = useWorkbenchPresentationActive()
  const observationIssue = access.observation !== 'current' || Boolean(access.issue)
  const pinKeys = open && pinGroup ? focusAgentPinKeys(context, pinGroup.runtimeByHost) : undefined
  const [reading, setReading] = useState(false)
  const trigger = useRef<HTMLElement | null>(null), actionOwnsFocus = useRef(false)
  return <><ContextMenu.Root modal={false} open={active && open} onOpenChange={onOpenChange}>
    <ContextMenu.Trigger asChild onContextMenu={event => { trigger.current = event.currentTarget }} onKeyDown={event => {
      if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      event.currentTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left, clientY: rect.bottom }))
    }}>{children}</ContextMenu.Trigger>
    {open ? <DocumentOverlayPortal component={ContextMenu.Portal}><ContextMenu.Content className="tab-context-menu focus-context-menu" collisionPadding={8} onKeyDownCapture={moveAcrossWorkbenchChoiceRow} onCloseAutoFocus={event => {
      const activeElement = document.activeElement, closing = event.target
      const laterFocus = activeElement instanceof HTMLElement && activeElement !== document.body && closing instanceof HTMLElement && !closing.contains(activeElement)
      if (!active || actionOwnsFocus.current || laterFocus) { event.preventDefault(); actionOwnsFocus.current = false }
      else onRestoreFocus()
    }}>
      <WorkbenchMenuScope.Provider value={ContextMenu}><WorkbenchMenuSubmit.Provider value={() => onOpenChange(false)}>
        <AgentMenuContent name={context.name} executorLabel={context.providerId ?? 'Executor unknown'} sessionId={access.identity.agentSessionId}
          executionHost={executionHostProjection(access.executionHostId, context.workspacePath)}
          links={<AgentMenuIdentityActions session={access.retainedSession?.kind === 'agent' ? access.retainedSession : access.session?.kind === 'agent' ? access.session : null}
            providerId={context.providerId ?? undefined} executorId={context.executorId} executorLabel={context.providerId ?? 'Executor unknown'}
            links={[{ label: 'Copy Agent identity', icon: <AgentIcon size={16} />, onSelect: async () => {
              await copyTextToClipboard(JSON.stringify(access.identity), error => useAppStore.getState().reportError(error))
            } }]} Item={ContextMenu.Item} Group={ContextMenu.Group} Label={ContextMenu.Label} />}
          onHistory={access.conversationPort && access.conversationReference ? () => setReading(true) : undefined}
          onRefreshObservation={access.refresh}
          refreshPlacement={observationIssue ? 'primary' : 'details'}
          onCloseWorkface={access.close ? () => { actionOwnsFocus.current = true; access.close?.() } : undefined}
          extensions={{ workface: <ContextMenu.Item className="tab-context-menu__item" onSelect={() => access.open()}>View in Space</ContextMenu.Item>,
            identityActions: <>{access.rename && access.nameRevision !== undefined ? <ContextMenu.Item className="tab-context-menu__item" onSelect={() => { actionOwnsFocus.current = true; onRename() }}><ThemeActionEditIcon size={14} /><span>Rename Agent</span></ContextMenu.Item> : null}
              {pinKeys?.[0] && pinGroup ? <FocusAgentPinItem group={pinGroup} pinKeys={pinKeys} onUnpin={onUnpin} /> : null}</>,
            observation: observationIssue ? <ContextMenu.Label className="agent-region-menu__notice" role="status">
              <InformationIcon size={14} /><span>{focusSourceObservationLabel(access.observation)}</span>
            </ContextMenu.Label> : undefined,
            details: <ContextMenu.Label className="agent-region-menu__context agent-region-menu__diagnostic">
              <span>Execution Runtime: {access.identity.runtimeId ?? 'Unconfirmed'}</span>
              <span>Lifecycle actions require the original execution owner and its control grant.</span>
              {access.issue ? <p>{access.issue}</p> : null}
            </ContextMenu.Label> }} />
      </WorkbenchMenuSubmit.Provider></WorkbenchMenuScope.Provider>
    </ContextMenu.Content></DocumentOverlayPortal> : null}
  </ContextMenu.Root>{active && reading && access.conversationPort && access.conversationReference ? <AgentSessionReadingSurface source={access.conversationReference} port={access.conversationPort} label={context.name} returnTrigger={trigger.current} onClose={() => setReading(false)} /> : null}</>
}

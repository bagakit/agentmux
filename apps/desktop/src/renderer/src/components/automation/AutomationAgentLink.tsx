import { cloneElement, useLayoutEffect, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import type { Row } from '@agentmux/automation'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { agentRegionExecutionForSession, useAppStore } from '../../store'
import { sessionWorkbenchLocationChoices, workbenchSelectionCatalog } from '../../lib/desktop-focus-navigation'
import { recoveryPresentation } from '../../lib/session-presentation'
import { agentContextForSession } from '../../lib/focus-context'
import { scratchTopicsForConfig } from '../../lib/scratch-topic-snapshots'
import { topicIdForSession, workspaceForSession } from '../../lib/workbench-tabs'
import { focusAgentRenameDraft } from '../../lib/focus-name-edit'
import { FocusAgentNameEdit } from '../FocusAgentNameEdit'
import { useAgentInformationPreview } from '../AgentInformationPreview'
import { FocusAgentMenu } from '../FocusContextMenu'
import { DocumentOverlayPortal } from '../WindowOverlayHost'
import { agentReference } from './automation-agents'
import { automationOrigin, currentAutomationOwner } from './use-automation-directory'
import './automation-agent-link.css'

function original(row: Row, id: string) {
  const ref = agentReference(row)
  if (!ref || !currentAutomationOwner(row.ref)) return
  const session = recoveryPresentation(useAppStore.getState().sessions, ref.hostId, ref.agentSessionId)
  return session?.id === id ? session : undefined
}

function contextFor(row: Row, id: string) {
  const session = original(row, id)
  if (!session) return
  const state = useAppStore.getState()
  const topics = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)
  return agentContextForSession(session, state.timelines[id], state.agentNames[id],
    workspaceForSession(state.config, session, topics), topicIdForSession(state.config, session, topics))
}

function navigate(row: Row, id: string) {
  const session = original(row, id)
  if (!session) return false
  const state = useAppStore.getState()
  const { hostId, agentSessionId, run } = session.control
  const runtimeId = automationOrigin(row.ref)?.runtimeId
  const choices = sessionWorkbenchLocationChoices(state.tabs, workbenchSelectionCatalog(state), id)
  if (!choices.length) return state.selectSession(id)
  const locations = choices.filter(choice => {
    const execution = agentRegionExecutionForSession(choice, session)
    return execution?.hostId === hostId && (!runtimeId || execution.runtimeId === runtimeId)
  })
  if (locations.length === 1) return state.selectSession(id, undefined, { reference: locations[0]! })
  return locations.length > 1 && state.requestSessionLocations(id, { keepSurface: false,
    subject: { hostId, agentSessionId, ...(runtimeId ? { runtimeId } : {}), expectedRunId: run.runId } })
}

type Rename = ComponentProps<typeof FocusAgentNameEdit>
type Props = {
  row: Row; id: string | undefined; filter?: ReactElement | undefined; tabIndex?: number | undefined; children: ReactNode
  onNavigate(): void; onUnavailable(label: string): void
}

/** The name in the directory filters. Its face opens the same original Agent as the calendar links. */
export function AutomationAgentLink({ row, id, children, filter, tabIndex, onNavigate, onUnavailable }: Props) {
  const [menu, setMenu] = useState(false)
  const [rename, setRename] = useState<Pick<Rename, 'context' | 'name' | 'revision' | 'owner'>>()
  useLayoutEffect(() => { setMenu(false) }, [id])
  const unavailable = () => onUnavailable(row.target.label)
  function open() {
    if (id && navigate(row, id)) onNavigate()
    else unavailable()
  }
  function resolve() { return id ? contextFor(row, id) : undefined }
  function beginRename() {
    const context = resolve()
    if (!context) return unavailable()
    const draft = focusAgentRenameDraft(context)
    if (draft) setRename({ ...draft, context })
  }
  const hover = useAgentInformationPreview(undefined, !!id && !menu && !rename, undefined, undefined, open,
    { ...(!filter && { readingKey: 'ArrowRight' as const }), resolveContext: resolve })
  const { onPointerEnter, onPointerLeave, ...events } = hover.triggerEvents
  const pointer = { onPointerEnter, onPointerLeave, onContextMenu: hover.close }
  const button = id && <button type="button" className="agent-button automation-agent" ref={hover.anchor}
    {...events} {...(!filter && pointer)} aria-describedby={hover.describedBy} tabIndex={filter ? -1 : tabIndex}
    aria-keyshortcuts={filter ? 'ArrowDown ArrowRight Shift+F10' : 'ArrowRight Shift+F10'}
    aria-label={'Open Agent · ' + row.target.label + ' · ' + (row.targetHostId ?? row.ref.hostId)}
    onClick={open}>{children}</button>
  return <>
    <FocusAgentMenu disabled={!id} open={menu} onOpenChange={setMenu} onRename={beginRename} onRestoreFocus={hover.suppressRestoredFocus}
      resolve={() => {
        const context = resolve()
        if (!context && id) unavailable()
        return context
      }}>
      {filter ? <div className="aw-target-entry" data-agent-preview-bounds="" {...pointer} onKeyDown={event => {
        if (!id || event.defaultPrevented || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing) return
        const fromFace = event.target === hover.anchor.current
        if (event.key !== (fromFace ? 'ArrowRight' : 'ArrowLeft')) return
        if (!event.currentTarget.contains(event.target as Node)) return
        event.preventDefault()
        if (fromFace) event.currentTarget.querySelector<HTMLButtonElement>('button[data-level]')?.focus()
        else hover.anchor.current?.focus()
      }}>
        {button && <span className="aw-target-action">{button}</span>}
        {button ? cloneElement(filter as ReactElement<ComponentProps<'button'>>, { title: undefined, 'aria-keyshortcuts': 'ArrowLeft Shift+F10' }) : filter}
      </div> : button}
    </FocusAgentMenu>
    {menu && <Dialog.ModalAttachmentDismissal active targetRef={hover.anchor} onEscapeKeyDown={event => {
      event.preventDefault()
      setMenu(false)
    }} />}
    {rename && <Dialog.Root open onOpenChange={value => { if (!value) setRename(undefined) }}>
      <DocumentOverlayPortal component={Dialog.Portal}>
        <Dialog.Overlay className="dialog-scrim" />
        <Dialog.Content className="dialog-surface automation-agent-rename" aria-describedby={undefined}
          onEscapeKeyDown={event => event.preventDefault()}>
          <Dialog.Title>Rename Agent</Dialog.Title>
          <FocusAgentNameEdit {...rename} className="focus-context" onClose={restore => {
            setRename(undefined)
            if (restore) hover.anchor.current?.focus({ preventScroll: true })
          }} />
        </Dialog.Content>
      </DocumentOverlayPortal>
    </Dialog.Root>}
  </>
}

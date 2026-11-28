import * as ContextMenu from '@radix-ui/react-context-menu'
import { useRef, useState } from 'react'
import { regionIds } from '@agentmux/layout'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentMenuTarget } from '../lib/agent-menu-target'
import { requireFocusAgentMenuLocation } from '../lib/focus-agent-menu-location'
import { sameWorkbenchProjectionSelection, type WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { regionSwapMenuEntries, workbenchSplitMenuEntries } from '../lib/workbench-tab-actions'
import { useWorkbenchRegionLabels } from '../lib/workbench-session-subscriptions'
import type { WorkbenchTab } from '../lib/workbench-tabs'
import { openWorkbenchWindow } from '../lib/workbench-windows'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { useAppStore } from '../store'
import { AgentWorkfaceClose, AgentWorkfaceMenu } from './AgentWorkfaceMenu'
import { createRegionCopyModel, RegionMenuEntryView, type RegionMenuEntry } from './RegionContextMenu'
import { WorkbenchMenuSubmenu } from './WorkbenchMenuSubmenu'

const RegionIcon = semanticIconComponent('object.region')

type WorkfaceActions = {
  target: AgentMenuTarget
  reference: WorkbenchProjectionSelection
  includeLink?: boolean
  onClose?: ((reference: WorkbenchProjectionSelection) => void) | undefined
}

/** Only an open card mounts this consumer. All layout commands keep their existing owner. */
function ExactLocationMenu(actions: WorkfaceActions) {
  const tab = useAppStore.getState().tabs[actions.reference.tabId]
  if (!tab) return <ContextMenu.Label className="agent-region-menu__context" role="status">This work surface changed. Reopen the menu to choose its current location.</ContextMenu.Label>
  return <ConfirmedLocationMenu {...actions} tab={tab} />
}

function ConfirmedLocationMenu({ target, reference, includeLink, onClose, tab }: WorkfaceActions & { tab: WorkbenchTab }) {
  const labels = useWorkbenchRegionLabels(tab)
  function dispatch(action: (state: ReturnType<typeof useAppStore.getState>) => unknown) {
    const state = useAppStore.getState()
    try { requireFocusAgentMenuLocation(state, target, reference); void Promise.resolve(action(state)).catch(error => state.reportError(error)) }
    catch (error) { state.reportError(error, { kind: 'indeterminate', ...(target.control ? { subject: target.control } : {}), summary: 'The original work and draft are kept. Reopen this Agent menu and choose its exact location.' }) }
  }
  const ids = regionIds(tab.layout.root)
  const model = createRegionCopyModel({ regionId: reference.regionId, agentSessionId: null,
    writeClipboardText: async text => { requireFocusAgentMenuLocation(useAppStore.getState(), target, reference); await copyTextToClipboard(text, error => useAppStore.getState().reportError(error)) },
    splitMenu: workbenchSplitMenuEntries({ regionCount: ids.length,
      split: direction => dispatch(state => state.splitRegion(tab.workspaceId, tab.id, reference.regionId, direction)),
      arrange: mode => dispatch(state => state.arrangeTabRegions(tab.workspaceId, tab.id, mode)) }),
    swapMenu: regionSwapMenuEntries({ regionId: reference.regionId, regions: ids.flatMap(regionId => tab.regions[regionId] ? [{ regionId, label: labels[regionId]! }] : []),
      swap: (a, b) => dispatch(state => state.swapRegions(tab.workspaceId, tab.id, a, b)) }),
    promote: ids.length > 1 ? () => dispatch(state => state.promoteRegionToTab(tab.workspaceId, tab.id, reference.regionId)) : undefined })
  const entries: RegionMenuEntry[] = [...model.entries,
    { kind: 'window', onSelect: () => dispatch(() => openWorkbenchWindow({ kind: 'region', ...reference })) }]
  return <>
    {includeLink ? <RegionMenuEntryView entry={{ kind: 'action', action: model.regionAddress }} index={0}
      Item={ContextMenu.Item} Separator={ContextMenu.Separator} /> : null}
    <AgentWorkfaceMenu entries={entries} />
    {onClose ? <AgentWorkfaceClose onClose={() => onClose(reference)} /> : null}
  </>
}

function workfaceLabel(state: ReturnType<typeof useAppStore.getState>, reference: WorkbenchProjectionSelection): string {
  const tab = state.tabs[reference.tabId]
  const workspace = state.config?.workspaces.find(item => item.id === reference.displayWorkspaceId)
  return [workspace?.name ?? reference.displayWorkspaceId, reference.groupId, tab?.name ?? reference.tabId, reference.regionId].join(' · ')
}

export function FocusAgentWorkspaceMenu({ target, references, issue, onClose }: {
  target: AgentMenuTarget; references: readonly WorkbenchProjectionSelection[]; issue: string | null
  onClose?: ((reference: WorkbenchProjectionSelection) => void) | undefined
}) {
  const [chosen, setChosen] = useState<WorkbenchProjectionSelection | null>(null)
  const [chooserOpen, setChooserOpen] = useState(false)
  const trigger = useRef<HTMLDivElement>(null)
  if (!chosen && references.length === 1) return <ExactLocationMenu target={target} reference={references[0]!} onClose={onClose} />
  if (!references.length) return issue ? <ContextMenu.Label className="agent-region-menu__context" role="status">{issue}</ContextMenu.Label> : null

  const reference = references.find(candidate => sameWorkbenchProjectionSelection(chosen, candidate))
  const state = useAppStore.getState()
  return <>
    <WorkbenchMenuSubmenu label={reference ? 'Change workface…' : 'Choose workface…'} icon={<RegionIcon size={14} />}
      className="region-swap-menu" triggerRef={trigger} control={{ open: chooserOpen, onOpenChange: setChooserOpen }}>
      {references.map(candidate => {
        const label = workfaceLabel(state, candidate)
        return <ContextMenu.Item key={JSON.stringify(candidate)} className="tab-context-menu__item" textValue={label} title={label} onSelect={event => {
          event.preventDefault()
          setChosen(candidate)
          setChooserOpen(false)
          trigger.current?.focus()
        }}><span>{label}</span></ContextMenu.Item>
      })}
    </WorkbenchMenuSubmenu>
    {reference ? <>
      <ContextMenu.Label role="status" className="agent-region-menu__notice"><RegionIcon size={14} /><span>{workfaceLabel(state, reference)}</span></ContextMenu.Label>
      <ExactLocationMenu target={target} reference={reference} includeLink onClose={onClose} />
    </> : chosen ? <ContextMenu.Label className="agent-region-menu__context" role="status">This work surface changed. Choose its current location.</ContextMenu.Label> : null}
  </>
}

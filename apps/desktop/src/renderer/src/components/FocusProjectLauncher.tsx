import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { SelectionField, type SelectionOption } from '@agentmux/client-ui/components/SelectionField'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { groupLeafId } from '@agentmux/layout'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store'
import { defaultFocusLauncherTarget, focusLauncherId, focusLauncherPlacement, focusLauncherTargets, unavailableFocusTopic, type FocusLauncherProject, type FocusLauncherTarget } from '../lib/focus-project-launcher'
import { useLauncherState } from '../lib/launcher-state'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { sameSpatialValue } from '../lib/spatial-merge'
import { NewTabSurface } from './NewTabSurface'

const Add = semanticIconComponent('action.create')
const Close = semanticIconComponent('action.close')

function PaneDiagram({ node, pane }: { node: FocusLauncherTarget['layout']; pane: string }) {
  if (node.type === 'leaf') return <span className="focus-launch-pane__cell" data-destination={groupLeafId(node) === pane || undefined} />
  return <span className="focus-launch-pane__split" data-direction={node.direction}>
    <span style={{ flexBasis: `${node.ratio * 100}%` }}><PaneDiagram node={node.first} pane={pane} /></span>
    <span><PaneDiagram node={node.second} pane={pane} /></span>
  </span>
}

function locationOptions(targets: readonly FocusLauncherTarget[]): SelectionOption[] {
  const contexts = new Map(targets.map(target => [target.context.id, target.context]))
  const hostCount = new Set(targets.map(target => target.hostId)).size
  const savedPaneKey = (target: FocusLauncherTarget) => JSON.stringify([target.context.id, target.displayWorkspaceId, target.groupId])
  const savedPanes = new Map<string, { count: number; seen: number; heads: Map<string, number> }>()
  for (const target of targets) {
    if (!target.saved) continue
    const key = savedPaneKey(target)
    const pane = savedPanes.get(key) ?? { count: 0, seen: 0, heads: new Map<string, number>() }
    pane.count++
    const head = target.saved.head
    pane.heads.set(head, (pane.heads.get(head) ?? 0) + 1)
    savedPanes.set(key, pane)
  }
  const groups = new Map<string, { group: NonNullable<SelectionOption['group']>; options: SelectionOption[] }>()
  const labels = new Map<string, number>(), positions = new Map<string, number>()
  for (const { label, host } of contexts.values()) {
    const key = JSON.stringify([label, host])
    labels.set(key, (labels.get(key) ?? 0) + 1)
  }
  for (const { id, label, host, path } of contexts.values()) {
    const sameLabel = (labels.get(JSON.stringify([label, host])) ?? 0) > 1
    const suffix = sameLabel ? path.split(/[\\/]/u).filter(Boolean).slice(-2).join('/') : ''
    const key = JSON.stringify([label, host, suffix])
    const position = (positions.get(key) ?? 0) + 1
    positions.set(key, position)
    const groupLabel = [position === 1 ? label : `${label} (${position})`, hostCount > 1 ? host : '', suffix]
      .filter(Boolean).join(' · ')
    groups.set(id, { group: { id, label: groupLabel, title: `${host} · ${path}` }, options: [] })
  }
  for (const target of targets) {
    const context = groups.get(target.context.id)!
    const savedPane = target.saved ? savedPanes.get(savedPaneKey(target)) : undefined
    const savedLabel = savedPane && (savedPane.count > 1 ? `Saved setup ${++savedPane.seen}` : 'Saved setup')
    // In a shared pane the active Tab can belong to a different Topic.
    const isTopic = target.topicId || target.directoryTopic
    const label = isTopic ? [context.group.label, target.layout.type === 'leaf' ? '' : target.paneLabel].filter(Boolean).join(' · ')
      : savedLabel ?? target.activeTab ?? target.paneLabel
    const preview = target.saved && ((savedPane?.heads.get(target.saved.head) ?? 0) > 1 ? target.saved.tail : target.saved.head)
    const description = [preview, savedLabel ? target.activeTab : null,
      !isTopic && (target.activeTab || savedLabel) ? target.paneLabel : null, target.displayLabel]
      .filter(Boolean).join(' · ')
    context.options.push({ value: focusLauncherId(target), label,
      ...(!isTopic ? { group: context.group } : {}), ...(description ? { description } : {}),
      icon: <span className="focus-launch-pane"><PaneDiagram node={target.layout} pane={target.groupId} /></span> })
  }
  return [...groups.values()].flatMap(group => group.options)
}

export function FocusProjectLauncherButton({ project, onOpen }: {
  project: FocusLauncherProject
  onOpen(project: FocusLauncherProject, trigger: HTMLButtonElement): void
}) {
  const label = `New Agent · ${project.name}`
  return <IconButton type="button" className="focus-project-launcher-button" aria-label={label} title={label}
    onClick={event => onOpen(project, event.currentTarget)}><Add size={14} /></IconButton>
}

type LauncherOpen = {
  project: FocusLauncherProject
  trigger: HTMLButtonElement
  targets: readonly FocusLauncherTarget[]
  navigation: ReturnType<typeof focusNavigation>
  target?: FocusLauncherTarget | undefined
  retained?: WorkbenchProjectionSelection | undefined
  issue?: string | undefined
}

function focusNavigation(state = useAppStore.getState()) {
  return { surface: state.mainSurface, view: state.focusView, choice: state.workbenchSpaceSelection,
    session: state.agentFocus.execution.sessionId }
}

function sameNavigation(owner: LauncherOpen, current = focusNavigation()) {
  const original = owner.navigation
  return current.surface === original.surface && current.view === original.view &&
    sameSpatialValue(current.choice, original.choice) && current.session === original.session
}

// Keep the existing draft key. A replacement Topic at the same address
// cannot claim a request that was opened for the original one.
function hasTarget(candidates: readonly FocusLauncherTarget[], target: FocusLauncherTarget) {
  const id = focusLauncherId(target)
  return candidates.some(candidate => candidate.topicId === target.topicId &&
    candidate.directoryTopic?.topicId === target.directoryTopic?.topicId &&
    candidate.directoryTopic?.spaceId === target.directoryTopic?.spaceId && focusLauncherId(candidate) === id)
}

export function useFocusProjectLauncher(onSelect: ((reference: WorkbenchProjectionSelection) => boolean | void) | undefined) {
  const [opened, setOpened] = useState<LauncherOpen>()
  const current = useRef<LauncherOpen | undefined>(undefined)
  const update = useCallback((value?: LauncherOpen) => { current.current = value; setOpened(value) }, [])
  const dismiss = useCallback(() => update(), [update])
  useEffect(() => useAppStore.subscribe((state, previous) => {
    if (!current.current || (state.mainSurface === previous.mainSurface && state.focusView === previous.focusView &&
      state.workbenchSpaceSelection === previous.workbenchSpaceSelection &&
      state.agentFocus.execution.sessionId === previous.agentFocus.execution.sessionId)) return
    if (!sameNavigation(current.current, focusNavigation(state))) dismiss()
  }), [dismiss])
  const canContinue = (owner: LauncherOpen) => current.current === owner && sameNavigation(owner)
  function back() {
    const trigger = current.current?.trigger
    dismiss()
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
  }
  function select(target: FocusLauncherTarget, owner: LauncherOpen, candidates?: readonly FocusLauncherTarget[]) {
    if (!canContinue(owner)) return
    if (!hasTarget(candidates ?? focusLauncherTargets(owner.project), target)) {
      update({ ...owner, target: undefined, retained: undefined, issue: 'The original project location changed. Check the confirmed locations again. Your draft is kept.' })
      return
    }
    const reference = useLauncherState.getState().drafts[focusLauncherId(target)]?.focusProject?.placement
    if (reference) {
      const surface = focusLauncherPlacement(target, reference)
      if (surface?.kind === 'launcher' || surface?.kind === 'agent' && surface.phase === 'launching') {
        update({ ...owner, target, retained: reference, issue: undefined })
        return
      }
    }
    update({ ...owner, target, issue: undefined, retained: undefined })
  }
  function open(project: FocusLauncherProject, trigger: HTMLButtonElement) {
    const targets = focusLauncherTargets(project)
    const owner = { project, trigger, targets, navigation: focusNavigation(),
      ...(targets.length ? {} : { issue: 'A project Zone and display Group could not be confirmed. Open the project in Work to confirm its layout, or check again.' }) }
    update(owner)
    const target = defaultFocusLauncherTarget(project, targets)
    if (target) select(target, owner, targets)
    else {
      const issue = unavailableFocusTopic(project, targets)
      if (issue) update({ ...owner, issue })
    }
  }
  function materialized(reference: WorkbenchProjectionSelection, owner: LauncherOpen) {
    if (!canContinue(owner)) return
    if (onSelect && onSelect(reference) !== false) dismiss()
    else update({ ...owner, target: undefined, issue: 'The Launcher was placed in its original Group. Its display is unconfirmed. Check the same location to continue.' })
  }
  const target = opened?.target
  const panel = opened ? <section className="focus-project-launcher" aria-label="New Agent Launcher" data-focus-project-launcher="">
    <header className="focus-project-launcher__heading">
      <strong>New Agent</strong>
      {opened.targets.length > 1 || !target && opened.targets.length === 1 ? <div className="focus-project-launcher__location">
        <span>New tab in</span>
        <SelectionField label="New tab location" placeholder="Choose a pane" appearance="identity" menuClassName="focus-launch-location-menu"
          value={target ? focusLauncherId(target) : null}
          options={locationOptions(opened.targets)}
          onValueChange={id => {
            const candidate = opened.targets.find(item => focusLauncherId(item) === id)
            if (candidate) select(candidate, opened)
          }} />
      </div> : null}
      <IconButton aria-label="Return to previous Focus workface" title="Return to previous Focus workface" type="button" onClick={back}><Close size={14} /></IconButton>
    </header>
    {opened.issue ? <div className="focus-project-launcher__notice">
      <p role="status">{opened.issue}</p>
      <Button type="button" onClick={() => open(opened.project, opened.trigger)}>Check project locations</Button>
    </div> : null}
    {opened.retained && !opened.issue ? <div className="focus-project-launcher__notice">
      <Button type="button" aria-label="Open saved launch" onClick={() => {
        const reference = opened.retained
        if (!canContinue(opened) || !reference) return
        if (onSelect && onSelect(reference) !== false) dismiss()
        else update({ ...opened, issue: 'The original Launcher is retained. Its display location could not be reopened.' })
      }}>Open saved launch</Button>
    </div> : null}
    {target ? <div className="focus-project-launcher__body">
      <NewTabSurface key={focusLauncherId(target)} tabGroupId={target.groupId} focusProject={{
        target, current: () => canContinue(opened),
        valid: () => hasTarget(focusLauncherTargets(opened.project), target),
        onMaterialized: reference => materialized(reference, opened)
      }} />
    </div> : null}
  </section> : null
  return { panel, open, dismiss, back }
}

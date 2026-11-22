import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { SelectionField } from '@agentmux/client-ui/components/SelectionField'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useCallback, useEffect, useRef, useState } from 'react'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { defaultFocusLauncherTarget, focusLauncherId, focusLauncherPlacement, focusLauncherTargets, type FocusLauncherProject, type FocusLauncherTarget } from '../lib/focus-project-launcher'
import { useLauncherState } from '../lib/launcher-state'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { sameSpatialValue } from '../lib/spatial-merge'
import { NewTabSurface } from './NewTabSurface'

const Add = semanticIconComponent('action.create')
const Close = semanticIconComponent('action.close')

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

function sameNavigation(owner: LauncherOpen) {
  const current = focusNavigation(), original = owner.navigation
  return current.surface === original.surface && current.view === original.view &&
    sameSpatialValue(current.choice, original.choice) && current.session === original.session
}

export function useFocusProjectLauncher(onSelect: ((reference: WorkbenchProjectionSelection) => boolean | void) | undefined) {
  const [opened, setOpened] = useState<LauncherOpen>()
  const current = useRef<LauncherOpen | undefined>(undefined)
  const update = useCallback((value?: LauncherOpen) => { current.current = value; setOpened(value) }, [])
  const dismiss = useCallback(() => update(), [update])
  useEffect(() => useAppStore.subscribe(() => {
    if (current.current && !sameNavigation(current.current)) dismiss()
  }), [dismiss])
  const canContinue = (owner: LauncherOpen) => current.current === owner && sameNavigation(owner)
  function back() {
    const trigger = current.current?.trigger
    dismiss()
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
  }
  function select(target: FocusLauncherTarget, owner: LauncherOpen) {
    if (!canContinue(owner)) return
    const id = focusLauncherId(target)
    if (!focusLauncherTargets(owner.project).some(candidate => focusLauncherId(candidate) === id)) {
      update({ ...owner, target: undefined, retained: undefined, issue: 'The original project location changed. Check the confirmed locations again. Your draft is kept.' })
      return
    }
    const reference = useLauncherState.getState().drafts[id]?.focusProject?.placement
    if (reference) {
      const surface = focusLauncherPlacement(target, reference)
      if (surface?.kind === 'launcher' || surface?.kind === 'agent' && surface.phase === 'launching') {
        update({ ...owner, target, retained: reference, issue: undefined })
        return
      }
      const pending = Object.values(useAppStore.getState().pendingAgentLaunches).some(({ request }) =>
        request?.launcher?.tabId === reference.tabId && request?.launcher?.regionId === reference.regionId)
      if (!surface && (pending || currentCoreSpatialGraph()?.tabs.some(tab => tab.tabId === reference.tabId))) {
        update({ ...owner, target, retained: undefined, issue: 'The original Launcher is retained. Open its current workface or check this location again.' })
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
    if (target) select(target, owner)
  }
  function materialized(reference: WorkbenchProjectionSelection, owner: LauncherOpen) {
    if (!canContinue(owner)) return
    if (onSelect && onSelect(reference) !== false) dismiss()
    else update({ ...owner, target: undefined, issue: 'The Launcher was placed in its original Group. Its display is unconfirmed. Check the same location to continue.' })
  }
  const target = opened?.target
  const compareLocations = opened && new Set(opened.targets.map(candidate => candidate.workspaceId)).size > 1
  const panel = opened ? <section className="focus-project-launcher" aria-label="New Agent Launcher" data-focus-project-launcher="">
    <header className="focus-project-launcher__heading">
      <strong>New Agent</strong>
      {opened.targets.length > 1 ? <div className="focus-project-launcher__location">
        <span>New tab in</span>
        <SelectionField label="New tab location" placeholder="Choose a project location" appearance="identity"
          value={target ? focusLauncherId(target) : null}
          options={opened.targets.map(candidate => ({
            value: focusLauncherId(candidate), label: candidate.placementLabel,
            ...((compareLocations || candidate.saved) ? { description: candidate.detail }
              : candidate.activeTab ? { description: candidate.activeTab } : {})
          }))}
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
      <p role="status">There is already a saved launch at this location.</p>
      <Button type="button" aria-label="Open saved launch" onClick={() => {
        const reference = opened.retained
        if (!canContinue(opened) || !reference) return
        if (onSelect && onSelect(reference) !== false) dismiss()
        else update({ ...opened, issue: 'The original Launcher is retained. Its display location could not be reopened.' })
      }}>Open saved launch</Button>
    </div> : null}
    {target && !opened.retained && !opened.issue ? <div className="focus-project-launcher__body">
      <NewTabSurface key={focusLauncherId(target)} tabGroupId={target.groupId} focusProject={{
        target, current: () => canContinue(opened),
        valid: () => focusLauncherTargets(opened.project).some(candidate => focusLauncherId(candidate) === focusLauncherId(target)),
        onMaterialized: reference => materialized(reference, opened)
      }} />
    </div> : null}
  </section> : null
  return { panel, open, dismiss, back }
}

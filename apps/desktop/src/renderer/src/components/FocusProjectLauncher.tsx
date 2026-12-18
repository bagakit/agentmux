import { expandSemanticReferences } from '@agentmux/client-ui/composer-semantic-reference'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { SelectionField, type SelectionOption } from '@agentmux/client-ui/components/SelectionField'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { groupLeafId } from '@agentmux/layout'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { pendingFocusInputId } from '../lib/focus-launch-input'
import { confirmsFocusLaunchOrigin, focusLaunchOrigin } from '../lib/focus-launch-origin'
import { defaultFocusLauncherTarget, earlierTopicInputId, focusLauncherId, focusLauncherPlacement, focusLauncherTargets, focusProjectHost, unavailableFocusLocation, type FocusLauncherProject, type FocusLauncherTarget } from '../lib/focus-project-launcher'
import { hasProjectDraft, useLauncherInputReady, useLauncherState } from '../lib/launcher-state'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { sameSpatialValue } from '../lib/spatial-merge'
import { LauncherNewTopic } from './LauncherNewTopic'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { NewTabSurface } from './NewTabSurface'

const Folder = semanticIconComponent('object.folder')
const Add = semanticIconComponent('action.create')
const Close = semanticIconComponent('action.close')

function PaneDiagram({ node, pane }: { node: FocusLauncherTarget['layout']; pane: string }) {
  if (node.type === 'leaf') return <span className="focus-launch-pane__cell" data-destination={groupLeafId(node) === pane || undefined} />
  return <span className="focus-launch-pane__split" data-direction={node.direction}>
    <span style={{ flexBasis: `${node.ratio * 100}%` }}><PaneDiagram node={node.first} pane={pane} /></span>
    <span><PaneDiagram node={node.second} pane={pane} /></span>
  </span>
}

function TopicIcon({ target }: { target: FocusLauncherTarget }) {
  const objectKey = target.context.iconKey
  const icon = useAppStore(state => objectKey ? state.spaceObjectIcons[objectKey] : null)
  return <SpaceObjectIcon kind="topic" topicGlyph name={target.context.label} manualIcon={icon ?? null}
    imageTarget={icon && typeof icon === 'object' && objectKey && target.topicId ? { kind: 'topic', objectKey, workspaceId: target.workspaceId, topicId: target.topicId } : undefined} />
}

function isTopicTarget(target: FocusLauncherTarget) {
  return Boolean(target.topicId || target.directoryTopic)
}

function locationOptions(targets: readonly FocusLauncherTarget[]) {
  const contexts = new Map(targets.map(target => [target.context.id, target.context]))
  const hostCount = new Set(targets.map(target => target.hostId)).size
  const savedPaneKey = (target: FocusLauncherTarget) => JSON.stringify([target.context.id, target.displayWorkspaceId, target.groupId])
  const savedPanes = new Map<string, { count: number; seen: number; heads: Map<string, number> }>()
  const topicPanes = new Map<string, FocusLauncherTarget[]>()
  for (const target of targets) {
    if (isTopicTarget(target)) {
      const panes = topicPanes.get(target.zoneId) ?? []
      panes.push(target)
      topicPanes.set(target.zoneId, panes)
    }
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
    if (isTopicTarget(target)) {
      // A Topic is a resource, even when it has several views in the same layout.
      if (!context.options.length) context.options.push({
        value: focusLauncherId(target), label: context.group.label,
        ...(target.context.summary ? { description: target.context.summary } : {}),
        icon: <TopicIcon target={target} />
      })
      continue
    }
    const savedPane = target.saved ? savedPanes.get(savedPaneKey(target)) : undefined
    const savedLabel = savedPane && (savedPane.count > 1 ? `Saved setup ${++savedPane.seen}` : 'Saved setup')
    const preview = target.saved && ((savedPane?.heads.get(target.saved.head) ?? 0) > 1 ? target.saved.tail : target.saved.head)
    const split = target.layout.type !== 'leaf'
    const label = savedLabel ?? (split ? target.activeTab ?? target.paneLabel : context.group.label)
    const description = [preview, savedLabel || !split ? target.activeTab : null,
      split && (target.activeTab || savedLabel) ? target.paneLabel : null, target.displayLabel]
      .filter(Boolean).join(' · ')
    context.options.push({ value: focusLauncherId(target), label,
      ...(split || savedLabel ? { group: context.group } : {}), ...(description ? { description } : {}),
      icon: split ? <PaneIcon target={target} /> : <Folder size={14} /> })
  }
  const options = [...groups.values()].flatMap(group => group.options)
  return { options, topicPanes }
}

function PaneIcon({ target }: { target: FocusLauncherTarget }) {
  return <span className="focus-launch-pane"><PaneDiagram node={target.layout} pane={target.groupId} /></span>
}

function ProjectLocation({ owner, choose, choosePane }: {
  owner: LauncherOpen; choose(target: FocusLauncherTarget): void; choosePane(target: FocusLauncherTarget): void
}) {
  const { targets, target } = owner
  const { options, topicPanes } = useMemo(() => locationOptions(targets), [targets])
  const panes = target && topicPanes.get(target.zoneId)
  const ready = useLauncherInputReady()
  const topicOnly = topicPanes.size === options.length
  const location = panes?.[0] ?? target
  return <>
    {options.length > 1 || !target && options.length === 1 ? <div className="focus-project-launcher__location">
      {target ? <span>{topicOnly ? 'Topic' : 'Location'}</span> : null}
      <SelectionField label="New tab location" disabled={!ready} placeholder={topicOnly ? 'Choose a Topic' : 'Choose a location'}
        searchPlaceholder={topicOnly ? 'Find a Topic…' : 'Find a location…'} appearance="identity" menuClassName="focus-launch-location-menu"
        value={location ? focusLauncherId(location) : null} options={options}
        onValueChange={id => {
          const candidate = targets.find(item => focusLauncherId(item) === id)
          if (candidate) choose(candidate)
        }} />
    </div> : null}
    {panes && panes.length > 1 && target ? <div className="focus-project-launcher__location">
      <span>Pane</span>
      <SelectionField label="Topic pane" disabled={!ready} appearance="identity" menuClassName="focus-launch-location-menu"
        value={focusLauncherId(target)} options={panes.map(pane => ({
          value: focusLauncherId(pane), label: [pane.displayLabel, pane.paneLabel].filter(Boolean).join(' · '),
          icon: pane.layout.type === 'leaf' ? <TopicIcon target={pane} /> : <PaneIcon target={pane} />
        }))}
        onValueChange={id => {
          const candidate = panes.find(item => focusLauncherId(item) === id)
          if (candidate) choosePane(candidate)
        }} />
    </div> : null}
  </>
}

function EarlierTopicInput({ id }: { id: string }) {
  const [review, setReview] = useState(false)
  const draft = useLauncherState(state => state.drafts[id])
  if (!draft || !(hasProjectDraft(draft) || draft.note || draft.browser)) return null
  return <div className="focus-project-launcher__earlier">
    <Button type="button" aria-expanded={review} onClick={() => setReview(!review)}>
      {review ? 'Hide earlier input' : 'Review earlier input'}
    </Button>
    {review ? <>
      <p>This input was saved at this location without a Topic ID. Check it before copying.</p>
      <pre>{[draft.names?.tabName, draft.names?.agentName, draft.prompt && expandSemanticReferences(draft.prompt),
        draft.note, draft.browser, draft.focusProject?.executorId,
        ...Object.entries(draft.optionsByProvider ?? {}).flatMap(([provider, options]) =>
          Object.entries(options).map(([name, value]) => provider + ' · ' + name + ' = ' + value))
      ].filter(Boolean).join('\n\n')}</pre>
    </> : null}
  </div>
}

export function FocusProjectLauncherButton({ project, onOpen }: {
  project: FocusLauncherProject
  onOpen(project: FocusLauncherProject, trigger: HTMLButtonElement): void
}) {
  if (!project.spaceIds.length) return null
  const label = `New Agent · ${project.name}`
  return <IconButton type="button" className="focus-project-launcher-button" aria-label={label} title={label}
    onClick={event => onOpen(project, event.currentTarget)}><Add size={14} /></IconButton>
}

type LauncherOpen = {
  project: FocusLauncherProject
  trigger: HTMLButtonElement
  targets: readonly FocusLauncherTarget[]
  draftId: string
  waitingForDrafts: boolean
  navigation: ReturnType<typeof focusNavigation>
  target?: FocusLauncherTarget | undefined
  attempted?: FocusLauncherTarget | undefined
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

function confirmed(owner: LauncherOpen, target: FocusLauncherTarget) {
  return confirmsFocusLaunchOrigin(useAppStore.getState(), focusLaunchOrigin(owner.project.spaceIds, target), currentCoreSpatialGraph(), 'virtual', target.displayTabs)
}

export function useFocusProjectLauncher(onSelect: ((reference: WorkbenchProjectionSelection) => boolean | void) | undefined) {
  const [opened, setOpened] = useState<LauncherOpen>()
  const [checking, setChecking] = useState<LauncherOpen>()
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
    if (!candidates && !confirmed(owner, target)) {
      update({ ...owner, attempted: target, target: undefined, retained: undefined, issue: 'The original project location changed. Check the confirmed locations again. Your draft is kept.' })
      return
    }
    const launcher = useLauncherState.getState()
    const key = focusLauncherId(target)
    const reference = launcher.drafts[key]?.focusProject?.placement
    const surface = reference && focusLauncherPlacement(target, reference)
    if (!owner.target && !owner.retained) {
      const consumed = surface?.kind === 'agent' && surface.phase === 'attached' &&
        !useAppStore.getState().pendingAgentLaunches[surface.sessionId] ? reference : undefined
      const result = launcher.placeProjectDraft(owner.draftId, key, consumed)
      if (result === 'unread') {
        update({ ...owner, issue: 'Read saved drafts before choosing a location. Your project draft is kept.' })
        return
      }
    }
    if (surface?.kind === 'launcher' || surface?.kind === 'agent' && surface.phase === 'launching') {
      update({ ...owner, target, attempted: undefined, retained: reference, issue: undefined })
      return
    }
    update({ ...owner, target, attempted: undefined, issue: undefined, retained: undefined })
  }
  function open(project: FocusLauncherProject, trigger: HTMLButtonElement) {
    if (!project.spaceIds.length) return
    const targets = focusLauncherTargets(project)
    const draftId = pendingFocusInputId(project.spaceIds)
    const waitingForDrafts = !useLauncherState.persist.hasHydrated()
    const owner = { project, trigger, targets, draftId, waitingForDrafts, navigation: focusNavigation() }
    update(owner)
    // A saved, unassigned draft never follows an unrelated change in navigation.
    const draft = useLauncherState.getState().drafts[draftId]
    const target = waitingForDrafts || hasProjectDraft(draft) || draft?.topicRequest
      ? undefined : defaultFocusLauncherTarget(project, targets)
    if (target) select(target, owner, targets)
    else {
      const issue = unavailableFocusLocation(project, targets)
      if (issue) update({ ...owner, issue })
    }
  }
  // Restoring saved inputs may reveal an archived destination. Reopen only
  // the still-current, untouched chooser that was waiting for that read.
  const ready = useLauncherInputReady()
  useEffect(() => {
    if (ready && opened?.waitingForDrafts && !opened.target && canContinue(opened))
      open(opened.project, opened.trigger)
  }, [ready, opened])
  function chooseLocation(owner: LauncherOpen, candidate: FocusLauncherTarget, candidates?: readonly FocusLauncherTarget[]) {
    const panes = isTopicTarget(candidate) && owner.targets.filter(item => item.zoneId === candidate.zoneId)
    if (!panes || panes.length < 2) return select(candidate, owner, candidates)
    const state = useAppStore.getState()
    const active = panes.find(item => item.displayWorkspaceId === candidate.workspaceId &&
      item.groupId === state.layouts[candidate.workspaceId]?.activeGroupId)
    const exact = defaultFocusLauncherTarget(owner.project, panes) ?? active
    if (exact) select(exact, owner, candidates)
    else update({ ...owner, issue: 'The active pane is unconfirmed. Check the original project layout.' })
  }
  function created(owner: LauncherOpen, topicId: string) {
    if (!canContinue(owner)) return
    const targets = focusLauncherTargets(owner.project)
    const candidate = targets.find(item => item.topicId === topicId)
    const next = { ...owner, targets }
    update(next)
    if (candidate) chooseLocation(next, candidate, targets)
    else update({ ...next, issue: 'The Topic was created. Check its original location before starting an Agent.' })
  }
  function materialized(reference: WorkbenchProjectionSelection, owner: LauncherOpen) {
    if (!canContinue(owner)) return
    if (onSelect && onSelect(reference) !== false) dismiss()
    else update({ ...owner, retained: reference, issue: 'The Launcher was placed in its original Group. Its display is unconfirmed. Check the same location to continue.' })
  }
  const target = opened?.target
  const pending = useLauncherState(state => !!opened && hasProjectDraft(state.drafts[opened.draftId]))
  const earlier = target && earlierTopicInputId(target)
  const hostId = useMemo(() => opened && focusProjectHost(opened.project, opened.targets), [opened?.project, opened?.targets])
  async function recheck(owner: LauncherOpen) {
    if (!canContinue(owner) || owner === checking) return
    setChecking(owner)
    const state = useAppStore.getState()
    const library = state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID && !item.closeout && item.hostId === hostId)
    try {
      const requested = owner.attempted ?? owner.target
      const refreshTopics = library && (!owner.targets.length || requested?.topicId || owner.navigation.choice?.topicId)
      await Promise.all([state.refreshSpatialState(), refreshTopics ? state.refreshScratchTopics(library.id, true) : undefined])
      if (!canContinue(owner)) return
      if (!requested) return open(owner.project, owner.trigger)
      // The user may have chosen a different location from the active workface.
      const targets = focusLauncherTargets(owner.project)
      const key = focusLauncherId(requested)
      const currentTarget = targets.find(item => focusLauncherId(item) === key)
      if (!currentTarget || !confirmed(owner, requested)) {
        update(owner.attempted ? { ...owner, targets } : { ...owner, targets: [requested, ...targets.filter(item => focusLauncherId(item) !== key)], issue: undefined })
        return
      }
      const next = { ...owner, targets }
      update(next)
      select(requested.displayTabs ? { ...currentTarget, displayTabs: requested.displayTabs } : currentTarget, next, targets)
    } catch (error) {
      if (canContinue(owner)) update({ ...owner, issue: error instanceof Error ? error.message : 'Project locations are unconfirmed. Your draft is kept.' })
    } finally {
      setChecking(previous => previous === owner ? undefined : previous)
    }
  }
  const checkLocations = opened ? <Button type="button" disabled={checking === opened}
    onClick={() => void recheck(opened)}>{checking === opened ? 'Checking…' : 'Check project locations'}</Button> : null
  const panel = opened ? <section className="focus-project-launcher" aria-label="New Agent Launcher" data-focus-project-launcher="">
    <header className="focus-project-launcher__heading">
      <strong>New Agent</strong>
      <span className="focus-project-launcher__project">{target && target.context.label !== opened.project.name ? opened.project.name : null}</span>
      <ProjectLocation owner={opened} choose={candidate => chooseLocation(opened, candidate)}
        choosePane={pane => select(pane, opened)} />
      {!opened.targets.length && !opened.issue ? checkLocations : null}
      {opened.project.spaceIds.length === 1 ? <LauncherNewTopic key={opened.draftId} spaceId={opened.project.spaceIds[0]!}
        draftId={opened.draftId} current={() => canContinue(opened)} onCreated={topicId => created(opened, topicId)}
        onIssue={issue => update({ ...opened, issue })} /> : null}
      <IconButton aria-label="Return to previous Focus workface" title="Return to previous Focus workface" type="button" onClick={back}><Close size={14} /></IconButton>
    </header>
    {opened.issue ? <div className="focus-project-launcher__notice">
      <p role="status">{opened.issue}</p>
      {checkLocations}
    </div> : null}
    {target && pending ? <div className="focus-project-launcher__notice">
      <span role="status">This location has its own draft. Your project draft is kept separately.</span>
      <Button type="button" onClick={() => update({ ...opened, target: undefined, retained: undefined, issue: undefined })}>Back to project draft</Button>
    </div> : null}
    {opened.retained && !opened.issue ? <div className="focus-project-launcher__notice">
      <Button type="button" aria-label="Open saved launch" onClick={() => {
        const reference = opened.retained
        if (!canContinue(opened) || !reference || !target) return
        const surface = focusLauncherPlacement(target, reference)
        if (surface && confirmed(opened, target) && onSelect && onSelect(reference) !== false) dismiss()
        else update({ ...opened, issue: 'The original Launcher is retained. Its display location could not be reopened.' })
      }}>Open saved launch</Button>
    </div> : null}
    {target ? <div className="focus-project-launcher__body">
      {earlier ? <EarlierTopicInput key={'earlier:' + focusLauncherId(target)} id={earlier} /> : null}
      <NewTabSurface key={focusLauncherId(target)} tabGroupId={target.groupId} focusProject={{
        target, spaceIds: opened.project.spaceIds, current: () => canContinue(opened),
        valid: () => confirmed(opened, target),
        checkLocations: opened.issue ? null : checkLocations,
        onMaterialized: reference => materialized(reference, opened)
      }} />
    </div> : <div className="focus-project-launcher__body">
      <NewTabSurface key={opened.draftId} pendingProject={{ draftId: opened.draftId, name: opened.project.name, hostId,
        choice: !opened.targets.length ? 'unavailable' : opened.targets.every(isTopicTarget) ? 'topic' : 'location' }} />
    </div>}
  </section> : null
  return { panel, open, dismiss, back }
}

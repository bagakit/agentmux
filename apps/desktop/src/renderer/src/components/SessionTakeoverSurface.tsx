import { Notice } from '@agentmux/client-ui/components/Notice'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { MoteIcon } from '@agentmux/client-ui/components/MoteIcon'
import { isLocalTakeoverResource, type AgentMuxSpaceMutationReport } from '@agentmux/core/control'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { Button } from '@agentmux/client-ui/components/Button'
import promotionArt from '@agentmux/client-ui/brand/illustrations/concepts/agent-promotion-jade.jpg'
import { hostExecutorInventoryMatches, executorsForHost } from '../lib/executors'
import { focusTakeoverResult, inspectTakeover, inspectTakeoverClub, takeoverPromotionRefusal, prepareTakeoverClub, retainsTakeoverRequest, takeoverOperationSubject, takeOverSession, type TakeoverSource } from '../lib/session-takeover'
import type { AgentOperationFeedback } from '../lib/agent-operation'
import { useAgentOperations } from '../lib/use-agent-operations'
import { settleAgentCreation } from '../lib/agent-operation-feedback'
import { useAppStore } from '../store'
import { AgentExecutorPicker } from './AgentExecutorPicker'
import { AgentAvatar } from './AgentAvatar'
import { SelectionField } from './SelectionField'
import { MotePicker } from './MotePicker'
import { agentNewTabDestinations } from '../lib/agent-new-tab-destination'
import { spatialCatalog } from '../lib/space-agent-control'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import { originalTopicAddress } from '../../../shared/space-addresses'
import { isMoteNewTarget, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { AgentPromotionRecovery } from './AgentPromotionRecovery'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { SettingsNavigation } from './SettingsNavigation'
import { homeZoneId } from '../../../shared/space-addresses'

const ThemeNavigationForwardIcon = semanticIconComponent('navigation.forward')
const ThemeActionCancelIcon = semanticIconComponent('action.cancel')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeDerivedActionIcon = semanticIconComponent('action.derived-action')
const ThemePromotionIcon = semanticIconComponent('object.promotion')

const takeoverBoundary = (trigger: HTMLButtonElement) => trigger.closest<HTMLElement>('.session-takeover')

/** A local workface transition. The underlying Session and editor stay mounted. */
export function SessionTakeoverSurface({ source, active, onClose, onOpened, onSubmitted, returnTrigger }: {
  source: TakeoverSource
  returnTrigger?: HTMLElement | null
  active: boolean
  onClose(): void
  onOpened?(): void
  onSubmitted?(): void
}) {
  const promotion = !source.derived && source.destinationKind === 'club'
  const config = useAppStore(state => state.config)
  const settings = useContext(SettingsNavigation)
  const newPromotionDisabled = promotion && config?.promotion?.enabled === false
  const icons = useAppStore(state => state.spaceObjectIcons)
  const [workingSource, setWorkingSource] = useState(source)
  const subject = takeoverOperationSubject(source)
  const originals = useAgentOperations(source.derived || !source.hostId ? null : subject)
  const operations = useMemo(() => originals.filter((operation): operation is Extract<AgentOperationFeedback, { kind: 'takeover' }> =>
    operation.kind === 'takeover' && operation.phase !== 'succeeded' && operation.phase !== 'cancelled' &&
    !(operation.phase === 'failed' && operation.canContinue === false) &&
    Boolean(operation.takeoverSource.clubPreparation || operation.takeoverSource.coreRequest)), [originals])
  const facts = useAppStore(useShallow(state => ({ tabs: state.tabs, layouts: state.layouts, spaceZoneBindings: state.spaceZoneBindings,
    topicCategories: state.topicCategories, projectGroups: state.projectGroups })))
  const { topics, error: moteDirectoryIssue, reading: readingMotes } = useScratchTopics(SCRATCH_WORKSPACE_ID, promotion && active)
  const topicsById = useMemo(() => new Map(topics?.map(topic => [topic.id, topic])), [topics])
  const catalog = useMemo(() => spatialCatalog(useAppStore.getState(), topics ?? []), [config, facts, topics])
  const placements = useMemo(() => Object.entries(facts.layouts).flatMap(([displayWorkspaceId, layout]) => layout.groups.map((group, index) => ({
    value: JSON.stringify([displayWorkspaceId, group.id]), displayWorkspaceId, groupId: group.id,
    label: `${config?.workspaces.find(workspace => workspace.id === displayWorkspaceId)?.name ?? 'Workspace'} · Group ${index + 1}`
  }))), [facts.layouts, config?.workspaces])
  const initialPlacement = { displayWorkspaceId: source.destination?.displayWorkspaceId ?? source.origin.workspaceId, groupId: source.destination?.groupId ?? source.origin.tabGroupId }
  const hasInitialPlacement = Boolean(initialPlacement.displayWorkspaceId && initialPlacement.groupId)
  const [placementKey, setPlacementKey] = useState(hasInitialPlacement
    ? JSON.stringify([initialPlacement.displayWorkspaceId, initialPlacement.groupId]) : '')
  const placement = placements.find(item => item.value === placementKey)
  const chooseDisplayFirst = !placement && !hasInitialPlacement
  // Resource and display choices remain independent: mounting a menu never creates
  // every Zone × display Group combination in this window.
  const destinations = useMemo(() => {
    if (!placement) return []
    const spaces = new Map(catalog.spaces.map(space => [space.spaceId, space]))
    const zones = new Map(catalog.zones.map(zone => [zone.zoneId, zone]))
    const choices = agentNewTabDestinations(catalog, facts.layouts, undefined, placement)
      .flatMap(item => {
        const space = spaces.get(item.destination.spaceId ?? '')
        const topic = space?.topicId ? topicsById.get(space.topicId) : undefined
        if (promotion && (space?.kind !== 'mote' || topic && !isMoteNewTarget(topic, true))) return []
        return [{ item, space, topic }]
      })
    const titles = new Map<string, number>()
    if (promotion) for (const { space } of choices) {
      if (space) titles.set(space.name, (titles.get(space.name) ?? 0) + 1)
    }
    return choices.sort((a, b) => Number(b.space?.kind === 'mote') - Number(a.space?.kind === 'mote'))
      .map(({ item, space, topic }) => {
        const home = space ? zones.get(homeZoneId(space.spaceId)) : undefined
        const icon = space?.kind === 'mote' ? <SpaceObjectIcon kind="mote" name={space.name} manualIcon={icons[space.spaceId] ?? null}
          avatarObjectKey={space.spaceId} avatarWorkspaceId={home?.workspaceId ?? undefined} avatarTopicId={space.topicId ?? undefined} visible={false} /> : null
        if (promotion && space) {
          const zone = zones.get(item.destination.zoneId)
          const location = (titles.get(space.name) ?? 0) > 1 || zone?.zoneId !== home?.zoneId
            ? zone?.directoryPath ?? zone?.zoneId : undefined
          const device = zone?.hostId && zone.hostId !== 'local'
            ? config?.hosts.find(host => host.id === zone.hostId)?.label ?? zone.hostId : undefined
          return { ...item, label: space.name, moteChoice: { value: item.value, label: space.name, topic, location, device, icon } }
        }
        const workspace = config?.workspaces.find(workspace => workspace.id === item.destination.displayWorkspaceId)
        const group = facts.layouts[item.destination.displayWorkspaceId]?.groups.findIndex(group => group.id === item.destination.groupId)
        return { ...item, label: `${space?.name ?? 'Unbound Zone'} · ${workspace?.name ?? 'Workspace'}${group === undefined ? '' : ` · Group ${group + 1}`}`, icon }
      })
  }, [catalog, facts.layouts, config?.workspaces, config?.hosts, promotion, icons, placement, topicsById])
  const initialDestination = source.destination ?? (source.destinationKind !== 'club' && placement ? (() => {
    const locations = catalog.locations.filter(item => item.tabId === source.origin.tabId && item.regionId === source.origin.regionId &&
      item.displayWorkspaceId === source.origin.workspaceId && item.groupId === source.origin.tabGroupId)
    const exact = locations.length ? destinations.filter(item => locations.some(location =>
      item.destination.zoneId === location.zoneId && item.destination.spaceId === location.spaceId)) : source.origin.workspaceId ? destinations.filter(item =>
      catalog.zones.some(zone => zone.zoneId === item.destination.zoneId && zone.workspaceId === source.origin.workspaceId)) : []
    return exact.length === 1 ? exact[0]!.destination : undefined
  })() : undefined)
  const resourceKey = (value: { zoneId: string; spaceId?: string }) => JSON.stringify([value.zoneId, value.spaceId ?? null])
  const [chosenResource, setChosenResource] = useState<string | null>(null)
  const selectedResource = chosenResource ?? (initialDestination ? resourceKey(initialDestination) : '')
  const destination = destinations.find(item => resourceKey(item.destination) === selectedResource)?.destination
  const [selectedZoneId, selectedSpaceId] = selectedResource ? JSON.parse(selectedResource) as [string, string | null] : [null, null]
  const selectedMoteId = promotion && selectedSpaceId ? catalog.spaces.find(space => space.spaceId === selectedSpaceId)?.topicId : undefined
  const selectedMoteArchived = Boolean(selectedMoteId && topicsById.get(selectedMoteId)?.moteArchive?.state === 'archived')
  const destinationKey = destination ? JSON.stringify(destination) : selectedZoneId && placement
    ? JSON.stringify({ zoneId: selectedZoneId, ...(selectedSpaceId ? { spaceId: selectedSpaceId } : {}),
      displayWorkspaceId: placement.displayWorkspaceId, groupId: placement.groupId, newTab: true }) : ''
  function setDestinationKey(value: string) {
    if (!value) { setChosenResource(''); return }
    const next = JSON.parse(value) as NonNullable<typeof destination>
    setPlacementKey(JSON.stringify([next.displayWorkspaceId, next.groupId]))
    setChosenResource(resourceKey(next))
  }
  const targetZone = destination ? catalog.zones.find(zone => zone.zoneId === destination.zoneId) : undefined
  const targetHostId = source.derived ? source.hostId : targetZone?.hostId ?? undefined
  const remotePromotion = promotion && Boolean(targetZone?.hostId && !isLocalTakeoverResource(targetZone))
  const detections = useAppStore(state => state.executorDetections)
  const inventory = useAppStore(state => targetHostId ? state.hostExecutorInventories[targetHostId] : undefined)
  const detect = useAppStore(state => state.detectExecutors)
  const host = config?.hosts.find(item => item.id === targetHostId)
  // A derived action's default Agent comes first and takes the initial focus; choosing still submits once.
  const preferred = source.derived ? (useAppStore.getState().config?.agentDerivedActions?.actions ?? []).find(action => action.id === source.derived!.id)?.executorId : undefined
  const executors = useMemo(() => targetHostId ? executorsForHost(config, targetHostId, detections, inventory) : [], [config?.executors, detections, inventory, host, targetHostId])
  const scratch = source.destinationKind === 'club' ? config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID) : undefined
  const remoteNewMote = promotion && Boolean(scratch?.hostId && !isLocalTakeoverResource(scratch))
  const clubInventory = useAppStore(state => scratch ? state.hostExecutorInventories[scratch.hostId] : undefined)
  const clubExecutors = useMemo(() => scratch ? executorsForHost(config, scratch.hostId, detections, clubInventory)
    .filter(executor => executor.detection?.state !== 'missing') : [], [config, scratch, detections, clubInventory])
  const [clubExecutorChoice, setClubExecutorChoice] = useState<string | null>(null)
  const clubExecutorFieldId = useId()
  const moteFieldId = useId()
  const sourceClubExecutor = scratch?.hostId === source.hostId ? clubExecutors.find(executor => executor.id === source.executorId)?.id : undefined
  const clubExecutor = clubExecutorChoice ?? sourceClubExecutor ?? null
  const followsSourceExecutor = sourceClubExecutor !== undefined && clubExecutor === sourceClubExecutor
  const clubExecutorDescriptionId = followsSourceExecutor ? clubExecutorFieldId + '-source' : undefined
  const surface = useRef<HTMLElement>(null)
  const admitted = useRef(false)
  const submitted = useRef(false)
  const mounted = useRef(true)
  const activeRef = useRef(active)
  const visibleRef = useRef(active)
  visibleRef.current = active
  const returnFocus = useRef<HTMLElement | null>(null)
  const cancelled = useRef(false)
  activeRef.current = active
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<string | null>(null)
  const [promotionRefused, setPromotionRefused] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [closedRequest, setClosedRequest] = useState<string | null>(null)
  const [previousRequest, setPreviousRequest] = useState<string | undefined>()
  // A source taken over before keeps its deterministic request. A retirement Core confirms
  // before this choice is presented makes the choice itself the explicit successor.
  const earlierRetirement = useRef<Promise<string | undefined> | null>(null)
  const [closing, setClosing] = useState(false)
  const [creatingClub, setCreatingClub] = useState(false)
  const [result, setResult] = useState<{ report: AgentMuxSpaceMutationReport; presentation: 'celebration' | 'review' } | null>(null)
  const completion = result?.presentation === 'celebration' ? result.report : null
  const reviewedResult = result?.presentation === 'review' ? result.report : null
  const [openIssue, setOpenIssue] = useState<string | null>(null)
  const completionHeading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (completion && active) {
      if (surface.current) surface.current.scrollTop = 0
      completionHeading.current?.focus({ preventScroll: true })
    }
  }, [completion, active])
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  activeRef.current = active && !closing
  function restoreFocus(node: HTMLElement, target: HTMLElement | null | undefined) {
    const document = node.ownerDocument
    const focused = document.activeElement
    if (visibleRef.current && target?.isConnected && target.ownerDocument === document &&
      !target.closest('[hidden], [inert], [aria-hidden="true"]') && !target.matches(':disabled, [aria-disabled="true"]') &&
      (focused === document.body || node.contains(focused))) target.focus({ preventScroll: true })
  }
  function close(cancel = true) {
    cancelled.current = cancel
    activeRef.current = false
    setClosing(true)
  }
  useEffect(() => {
    if (!closing) return
    const timer = setTimeout(() => {
      const node = surface.current
      onCloseRef.current()
      // Removing an inert local stage may leave focus on BODY. Return explicit
      // cancellation to its exact original trigger after the exit completes.
      if (cancelled.current && node) restoreFocus(node, returnFocus.current)
    }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 140)
    return () => clearTimeout(timer)
  }, [closing])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (!active || earlierRetirement.current) return
    // A failed read leaves the choice to the normal path, which re-inspects and reports it.
    const read = earlierRetirement.current = retainsTakeoverRequest(source)
      .then(retained => retained ? inspectTakeover(source) : null)
      .then(report => report?.outcome === 'retired' ? report.requestId : undefined, () => undefined)
    void read.then(requestId => { if (requestId && mounted.current && !admitted.current) setPreviousRequest(current => current ?? requestId) })
  }, [active, source])
  useEffect(() => {
    if (active && targetHostId && !remotePromotion && (host?.kind === 'ssh' ? !hostExecutorInventoryMatches(inventory, host) : executors.some(item => !item.detection))) void detect(targetHostId)
  }, [active, targetHostId, remotePromotion, host, inventory, executors, detect])
  function originalInvoker(node: HTMLElement) {
    const document = node.ownerDocument
    const originalHeader = [...document.querySelectorAll<HTMLElement>('.agent-region-header')].find(item =>
      item.dataset.agentSessionId === source.agentSessionId && item.dataset.ownerRegionId === source.origin.regionId)
    const focused = document.activeElement as HTMLElement | null
    const recoveryTrigger = focused?.isConnected && focused.dataset.takeoverSessionId === source.agentSessionId &&
      focused.dataset.takeoverRegionId === source.origin.regionId ? focused : null
    return returnTrigger ?? recoveryTrigger ?? originalHeader?.querySelector<HTMLElement>('.agent-region-header__more') ?? focused
  }
  function focusChoice(node: HTMLElement) {
    (node.querySelector<HTMLButtonElement>('.selection-field:not(:disabled), .agent-pick:not(:disabled)') ??
      node.querySelector<HTMLButtonElement>('[data-takeover-close]'))?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!active || closing || !surface.current) return
    const node = surface.current, parent = node.parentElement
    const previous = originalInvoker(node)
    returnFocus.current = previous
    const held = Array.from(parent?.children ?? []).filter((item): item is HTMLElement => 'inert' in item && item !== node)
      .map(item => ({ item, inert: item.inert }))
    held.forEach(({ item }) => { item.inert = true })
    // The Region menu yields its close focus; the local surface owns entry focus,
    // including when the original Header is portalled into the Focus bar.
    const frame = requestAnimationFrame(() => focusChoice(node))
    return () => {
      cancelAnimationFrame(frame)
      held.forEach(({ item, inert }) => { item.inert = inert })
      const target = previous?.isConnected ? previous : parent?.querySelector<HTMLElement>('.agent-region-header__more')
      restoreFocus(node, target)
    }
  }, [active, closing])
  async function accept(report: AgentMuxSpaceMutationReport, observed?: AgentOperationFeedback, submittedHere = false, afterSubmit = false) {
    if (!mounted.current || submitted.current) return
    if (observed) settleAgentCreation(observed, report)
    if (report.outcome === 'opened') {
      const current = activeRef.current
      if (promotion && current && submittedHere && report.to && report.agent?.takeover?.nature === 'promotion' &&
        report.agent.initialPrompt === 'confirmed' && !report.agent.retirement && !report.agent.creationPersistence &&
        !report.agent.creationFailure && report.save.diskDurability === 'confirmed' && report.issues.length === 0) {
        setResult({ report, presentation: 'celebration' })
        return
      }
      if (!current) { close(false); return }
      if (afterSubmit && focusTakeoverResult(workingSource, report)) {
        close(false)
        onOpened?.()
        return
      }
      setIssue(null); setUnconfirmed(false); setResult({ report, presentation: 'review' })
      return
    }
    if (report.outcome === 'retired') {
      setClosedRequest(report.requestId)
      setUnconfirmed(false)
      setIssue('The takeover Agent was created and later closed. Your original session and work are kept. Choose another Agent to start a new takeover.')
      return
    }
    setClosedRequest(null)
    setUnconfirmed(true)
    setIssue(report.issues.map(item => item.message).join('\n') || 'The creation result is unconfirmed. Your original work is kept.')
  }
  async function openTakeoverWorkface(report: AgentMuxSpaceMutationReport) {
    if (busy || !activeRef.current) return
    setBusy(true); setOpenIssue(null)
    try {
      if (!focusTakeoverResult(workingSource, report)) {
        await useAppStore.getState().refreshSpatialState()
        if (!activeRef.current || !mounted.current) return
        if (!focusTakeoverResult(workingSource, report)) {
          setOpenIssue('The Agent was created. Its workface is still unavailable in this window. Try opening it again when its original location is available.')
          return
        }
      }
      close(false); onOpened?.()
    } catch (error) {
      if (mounted.current && activeRef.current) setOpenIssue(presentError(error))
    } finally { if (mounted.current) setBusy(false) }
  }
  async function choose(id: string, intent = workingSource, target = destination) {
    if (admitted.current || !activeRef.current) return
    admitted.current = true
    // A focused choice becomes disabled while submitting. Keep keyboard cancel
    // inside the workface rather than letting Chromium drop focus to BODY.
    surface.current?.querySelector<HTMLButtonElement>('[data-takeover-close]')?.focus({ preventScroll: true })
    setSelected(id); setBusy(true); setIssue(null); setNotice(null); setPromotionRefused(false)
    let submittedHere = false
    let retainedRequest = Boolean(intent.coreRequest)
    try {
      const report = await takeOverSession(target ? { ...intent, destination: target } : intent, id,
      () => submitted.current || mounted.current && activeRef.current, previousRequest, operation => {
        // A public Takeover keeps its local progress and exact continuation visible until its receipt.
        // Custom derived actions retain their established background presentation.
        if (workingSource.derived) { submitted.current = true; close(false); onSubmitted?.() }
        else if (operation.kind === 'takeover') {
          submittedHere = !intent.coreRequest
          retainedRequest = true
          setWorkingSource(operation.takeoverSource)
        }
      })
      await accept(report, undefined, submittedHere, true)
    }
    catch (error) {
      if (mounted.current && !submitted.current) {
        const refusal = takeoverPromotionRefusal(error)
        if (refusal) {
          const { coreRequest: _refused, ...original } = intent
          setWorkingSource(original)
          setUnconfirmed(Boolean(original.clubPreparation?.launch))
          setSelected(null)
          admitted.current = false
          if (refusal === 'MOTE_ARCHIVED') {
            setDestinationKey('')
            setNotice(presentError(error))
            void useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID, true, selectedMoteId ?? undefined)
          } else {
            setPromotionRefused(true)
            if (original.clubPreparation?.launch) setIssue(presentError(error))
          }
          return
        }
        setIssue(presentError(error))
        // A retained spatial intent may already have launched. Re-read it rather
        // than resubmitting after a transport/projection failure.
        setUnconfirmed(retainedRequest || Boolean(intent.clubPreparation))
        if (!retainedRequest && !intent.clubPreparation) admitted.current = false
      }
    } finally { if (mounted.current) setBusy(false) }
  }
  async function createClub(continuing = false) {
    if (creatingClub || busy || admitted.current || !activeRef.current) return
    const launch = workingSource.clubPreparation?.launch ?? (!continuing && placement && clubExecutor
      ? { executorId: clubExecutor, displayWorkspaceId: placement.displayWorkspaceId, groupId: placement.groupId } : undefined)
    if (!continuing && !launch) return
    setCreatingClub(true); setIssue(null)
    try {
      const result = await prepareTakeoverClub(workingSource, operation => { if (mounted.current) setWorkingSource(operation.takeoverSource) }, launch)
      if (!mounted.current || !activeRef.current) return
      const state = useAppStore.getState(), address = result.address, display = launch ?? placement
      const existing = display ? agentNewTabDestinations(spatialCatalog(state, scratchTopicsForConfig(state.config, state.scratchTopicSnapshots) ?? []), state.layouts, undefined, display)
        .find(item => item.destination.spaceId === address.spaceId && item.destination.zoneId === address.zoneId) : undefined
      // Only the chosen confirmed Group can receive the newly prepared Club.
      setDestinationKey(existing?.value ?? '')
      setUnconfirmed(false)
      if (launch) {
        if (!existing) throw new Error('The Mote was created. Its original Takeover display location could not be confirmed.')
        await choose(launch.executorId, result.source, existing.destination)
      } else setNotice('Mote created. Choose the Mote and an Agent to continue the original preparation.')
    } catch (cause) {
      if (mounted.current) {
        if (takeoverPromotionRefusal(cause) === 'PROMOTION_DISABLED') setPromotionRefused(true)
        setUnconfirmed(true)
        setIssue(presentError(cause))
      }
    } finally { if (mounted.current) setCreatingClub(false) }
  }
  async function check() {
    if (busy || !activeRef.current) return
    surface.current?.querySelector<HTMLButtonElement>('[data-takeover-close]')?.focus({ preventScroll: true })
    setBusy(true)
    try {
      if (workingSource.clubPreparation && !workingSource.coreRequest) {
        const topic = await inspectTakeoverClub(workingSource)
        const prepared = workingSource.clubPreparation
        if (topic && !prepared.launch) admitted.current = false
        if (topic && prepared.launch) {
          const { expectedResource: resource, launch } = prepared
          const address = originalTopicAddress({ id: resource.workspaceId, hostId: resource.hostId, path: resource.workspacePath }, topic, {})
          if (address) setDestinationKey(JSON.stringify({ ...address, displayWorkspaceId: launch.displayWorkspaceId, groupId: launch.groupId, newTab: true }))
        }
        setUnconfirmed(!topic || Boolean(prepared.launch))
        setIssue(topic ? prepared.launch ? 'The Mote is confirmed. Continue the original Takeover to set up its Main.' : null
          : 'The original Mote is not yet confirmed. Continue this same preparation to establish it.')
        setNotice(topic?.readError ?? (topic && !prepared.launch ? 'The original Mote is confirmed. Choose its destination and an Agent to take over.' : null))
        return
      }
      const report = await inspectTakeover(workingSource)
      if (report) await accept(report, operations.find(operation => operation.operationId === report.requestId))
      else { admitted.current = false; setUnconfirmed(false); setSelected(null); setIssue(null); setClosedRequest(null); setPreviousRequest(undefined) }
    } catch (error) { if (mounted.current) setIssue(presentError(error)) }
    finally { if (mounted.current) setBusy(false) }
  }
  function chooseAnother() {
    if (busy || !activeRef.current || !closedRequest) return
    setPreviousRequest(closedRequest)
    const { coreRequest: _original, ...next } = workingSource
    setWorkingSource(next)
    setClosedRequest(null)
    admitted.current = false
    setUnconfirmed(false); setSelected(null); setIssue(null)
    requestAnimationFrame(() => { if (mounted.current && activeRef.current) surface.current?.querySelector<HTMLButtonElement>('.agent-pick:not(:disabled)')?.focus({ preventScroll: true }) })
  }
  async function resume(operation: Extract<AgentOperationFeedback, { kind: 'takeover' }>) {
    if (busy || !activeRef.current) return
    const held = operation.takeoverSource
    setWorkingSource(held); setNotice(null); setIssue(null); setOpenIssue(null); setResult(null); setPreviousRequest(undefined)
    admitted.current = false
    if (held.coreRequest) {
      setDestinationKey(JSON.stringify(held.coreRequest.destination))
      if (held.coreRequest.content.kind === 'takeover-agent') setSelected(held.coreRequest.content.executorId)
      setBusy(true)
      try { const report = await inspectTakeover(held); if (report) await accept(report, operation) }
      catch (cause) { setUnconfirmed(true); setIssue(presentError(cause)) }
      finally { if (mounted.current) setBusy(false) }
    } else if (held.clubPreparation) {
      setUnconfirmed(true)
      setIssue('This original Mote preparation is retained. Check its result or explicitly continue this same preparation.')
    }
  }
  const sourceExecutor = source.hostId === 'local' && source.executorId ? config?.executors[source.executorId] : undefined
  const currentReport = workingSource.coreRequest ? operations.find(operation => operation.operationId === workingSource.coreRequest!.operationId)?.report : null
  const mainIssue = currentReport?.issues.find(item => item.step === 'mote-main')
  const mainIssueHeading = mainIssue?.code === 'MOTE_PROMOTION_MAIN_CAN_ADVANCE' ? 'Main setup is incomplete'
    : mainIssue?.code === 'MOTE_PROMOTION_MAIN_REVIEW_SETTINGS' ? 'Main settings need review' : 'Main binding needs checking'
  function retainedDestination(held: TakeoverSource) {
    const request = held.coreRequest, prepared = held.clubPreparation
    if (request) {
      const space = catalog.spaces.find(space => space.spaceId === request.destination.spaceId)
      return space?.name ?? request.destination.spaceId ?? request.destination.zoneId ?? 'Original destination'
    }
    if (!prepared) return 'Original work'
    const workspace = config?.workspaces.find(workspace => workspace.id === prepared.expectedResource.workspaceId &&
      workspace.hostId === prepared.expectedResource.hostId && workspace.path === prepared.expectedResource.workspacePath)
    const topic = workspace ? topicsById.get(prepared.topicId) : undefined
    return topic?.title ?? prepared.topicId
  }
  const hasUnfinishedClub = operations.some(operation => operation.takeoverSource.clubPreparation && !operation.takeoverSource.coreRequest)
  const origin = <div className="session-takeover__origin">
    {promotion ? <span className="session-takeover__from">From</span> : null}
    <AgentAvatar executorId={sourceExecutor ? source.executorId : undefined} providerId={sourceExecutor?.providerId} label={source.label} size={22} />
    <span title={source.label}>{source.label}</span>
    {!promotion ? <><ThemeNavigationForwardIcon size={14} aria-hidden="true" />
      <span className="session-takeover__destination">{source.derived ? <ThemeDerivedActionIcon size={13} aria-hidden="true" /> : null}<span>{destination ? destinations.find(item => item.value === destinationKey)?.label : source.derived?.label ?? 'Next Agent'}</span></span></> : null}
  </div>
  const history = <>
    {operations.length ? <details className="session-takeover__retained"><summary>Unfinished Takeovers · {operations.length}</summary>
      {operations.map(operation => <Button type="button" key={operation.operationId} disabled={busy || creatingClub} onClick={() => { void resume(operation) }}>
        <span>{operation.takeoverSource.coreRequest ? 'Review original Takeover' : 'Review Mote preparation'} · {retainedDestination(operation.takeoverSource)}</span>
        <code title={operation.operationId}>{operation.operationId}</code></Button>)}
    </details> : null}
    {!source.derived && subject.hostId && subject.agentSessionId ? <AgentPromotionRecovery target={{ hostId: subject.hostId, agentSessionId: subject.agentSessionId }} /> : null}
  </>
  const issueFeedback = issue ? <Notice className="session-takeover__issue" role="status" tone={unconfirmed ? 'unknown' : 'warning'}
    heading={closedRequest ? 'Takeover Agent was closed' : mainIssue ? mainIssueHeading : unconfirmed ? 'Takeover is not confirmed' : 'Could not take over'}>
    <p>{issue}</p>
    <div className="session-takeover__issue-actions">
      {closedRequest ? <Button type="button" disabled={busy} onClick={chooseAnother}>Choose another Agent</Button> : null}
      {currentReport?.agent && currentReport.to && currentReport.outcome === 'partial' ? <Button type="button" disabled={busy} onClick={() => { void openTakeoverWorkface(currentReport) }}>Open created Agent</Button> : null}
      {workingSource.clubPreparation && !workingSource.coreRequest ? <Button type="button" disabled={busy || creatingClub} onClick={() => { admitted.current = false; void createClub(true) }}>{workingSource.clubPreparation.launch ? 'Continue original Mote Takeover' : 'Continue original Mote preparation'}</Button> : null}
      {workingSource.coreRequest && !closedRequest && (!mainIssue || mainIssue.code === 'MOTE_PROMOTION_MAIN_CAN_ADVANCE') ? <Button type="button" disabled={busy} onClick={() => { const request = workingSource.coreRequest!; if (request.content.kind === 'takeover-agent') { admitted.current = false; void choose(request.content.executorId) } }}>Continue original Takeover</Button> : null}
      <Button type="button" disabled={busy} onClick={() => { void check() }}><ThemeActionRefreshIcon size={12} /> {mainIssue ? 'Check Main binding' : 'Check again'}</Button>
    </div>
  </Notice> : null
  const newMote = Boolean(workingSource.coreRequest?.moteMain)
  const preparedLaunch = workingSource.clubPreparation?.launch
  const retainedPromotion = promotion && (workingSource.coreRequest || preparedLaunch && (creatingClub || unconfirmed))
  const promotionReview = promotion && !completion && Boolean(retainedPromotion || reviewedResult)
  const leaveWorkface = Boolean(completion || reviewedResult || retainedPromotion || workingSource.coreRequest)
  const retainedExecutor = workingSource.coreRequest?.content.kind === 'takeover-agent' ? workingSource.coreRequest.content.executorId : preparedLaunch?.executorId
  const retainedExecutorName = (preparedLaunch ? clubExecutors : executors).find(executor => executor.id === retainedExecutor)?.label
  const destinationDisabled = busy || creatingClub || unconfirmed || closedRequest !== null
  const chooseDestination = (value: string) => { setDestinationKey(value); setSelected(null) }
  const destinationField = chooseDisplayFirst ? null : promotion ? <MotePicker id={moteFieldId} label="Takeover destination"
    choices={destinations.flatMap(item => 'moteChoice' in item ? [item.moteChoice] : [])}
    value={selectedMoteArchived ? null : destinationKey || null} menuBoundary={takeoverBoundary}
    onValueChange={chooseDestination} disabled={destinationDisabled} /> : <SelectionField label="Takeover destination"
    value={destinationKey}
    missingOptionLabel="Selected destination unavailable"
    missingOptionDescription="The original resource choice is retained. Choose another destination or return after its observation recovers."
    onValueChange={chooseDestination} disabled={destinationDisabled}
    options={[{ value: '', label: 'Choose a destination' }, ...destinations]} />
  const placementField = <details className="session-takeover__placement" open={chooseDisplayFirst || undefined}><summary>Show in · {placement?.label ?? 'Choose a display location'}</summary>
    <SelectionField label="Takeover display location" value={placementKey} missingOptionLabel="Selected display location unavailable" onValueChange={value => { setPlacementKey(value); setSelected(null) }}
      disabled={busy || creatingClub || unconfirmed || closedRequest !== null}
      options={chooseDisplayFirst ? [{ value: '', label: 'Choose a display location' }, ...placements] : placements} />
  </details>
  const executorPicker = source.derived || destination && !remotePromotion || workingSource.coreRequest
    ? <AgentExecutorPicker executors={executors} selected={selected} preferred={preferred} active={active && !closing} disabled={busy || creatingClub || unconfirmed || closedRequest !== null || !source.derived && !destination || newPromotionDisabled && !workingSource.coreRequest}
      onSelect={id => { void choose(id) }} /> : null
  return <section ref={surface} className={promotion ? 'session-takeover session-takeover--promotion' : 'session-takeover'} aria-label={source.derived ? `${source.derived.label}: choose an Agent` : promotion ? 'Agent Promotion' : 'Take over this work'} data-derived-action={source.derived?.id} hidden={!active} inert={closing || !active}
    data-motion-active={active} data-promotion-review={promotionReview || undefined} data-state={closing ? 'closing' : 'open'} data-promotion-complete={completion ? '' : undefined} aria-busy={busy || creatingClub}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); close() }
    }}>
    <div className="session-takeover__content">
      {!promotion ? origin : null}
      <header className="session-takeover__heading">
        <div className="session-takeover__heading-copy">
          {promotion ? <span className="session-takeover__promotion-label"><ThemePromotionIcon size={15} aria-hidden="true" />Agent Promotion</span> : null}
          {completion ? <div className="session-takeover__promotion-result">
            <span className="session-takeover__promotion-seal" aria-hidden="true"><MoteIcon size={22} /></span>
            <h2 ref={completionHeading} tabIndex={-1}>{newMote ? 'Your Mote is ready.' : 'The work continues.'}</h2>
            <p>{completion.agent?.takeover?.destination.organization?.title ?? 'Mote'}{newMote ? ' · Main ready' : ' · Handoff delivered'}</p>
            <Button variant="primary" disabled={busy} onClick={() => { void openTakeoverWorkface(completion) }}>
              {busy ? 'Checking destination…' : newMote ? 'Open Main Agent' : 'Open new Thread'}
            </Button>
            {openIssue ? <p role="status">{openIssue}</p> : null}
          </div> : <>
            <h2>{promotionReview ? (reviewedResult ? 'Handoff confirmed' : creatingClub ? 'Preparing your Mote' : issue ? 'Review your handoff' : 'Passing on the work')
              : source.derived ? source.derived.label : promotion ? 'Continue in a Mote.' : 'Keep the work moving.'}</h2>
            {!promotionReview ? <p>{source.derived ? 'Choose an Agent to start this from the original work.' : previousRequest ? 'The earlier takeover Agent was closed. Choose an Agent to take over again.' : promotion ? 'Give this work a home that can carry it forward.' : 'Choose where the next Agent takes over.'}</p> : null}
          </>}
        </div>
        {promotion && !promotionReview ? <img className="session-takeover__promotion-art" src={promotionArt} alt="" /> : null}
        <IconButton type="button" className="session-takeover__cancel" data-takeover-close aria-label={leaveWorkface ? 'Back to original work' : 'Cancel takeover'}
          title={leaveWorkface ? 'Back to original work · Esc' : 'Cancel · Esc'} onClick={() => close()}><ThemeActionCancelIcon size={16} /></IconButton>
      </header>
      {!completion ? <div className="session-takeover__body">
        {promotion ? <>{origin}{issueFeedback}
          {(newPromotionDisabled && !workingSource.coreRequest || promotionRefused) ? <Notice tone="warning" role="status" heading="New promotions are turned off">
            <p>Existing Motes and previously admitted handoffs are still available.</p>
            {settings ? <Button type="button" onClick={() => { close(false); settings.open('mote-promotion', undefined, 'promotion.enabled') }}>Open Promotion settings</Button> : null}
          </Notice> : null}
        </> : null}
        {source.derived ? <details className="session-takeover__instruction" open={source.derived.instruction.trim().length <= 220}>
          <summary><span>Instruction</span><small>Sent to the new Agent with the original work</small></summary>
          <p>{source.derived.instruction.trim()}</p>
        </details> : null}
        {reviewedResult ? <section className="session-takeover__promotion-path">
          <h3>{reviewedResult.agent?.initialPrompt === 'confirmed' ? newMote ? 'Main ready' : 'Handoff delivered' : 'Agent created'}</h3>
          <p>{reviewedResult.agent?.takeover?.destination.organization?.title ?? retainedDestination(workingSource)}</p>
          {reviewedResult.issues.map((item, index) => <p key={index} role="status">{item.message}</p>)}
          <Button type="button" variant="primary" disabled={busy} onClick={() => { void openTakeoverWorkface(reviewedResult) }}>Open created Agent</Button>
        </section> : retainedPromotion ? <section className="session-takeover__promotion-path">
          <h3>{retainedDestination(workingSource)}</h3>
          <p>{newMote || preparedLaunch ? 'Initial Main' : mainIssue ? 'Main binding' : 'New Thread'}{retainedExecutorName ? ' · ' + retainedExecutorName : ''}</p>
        </section> : promotion ? <>
          {chooseDisplayFirst ? placementField : null}
          <div className="session-takeover__promotion-paths">
            <section className="session-takeover__promotion-path">
              <h3>Join an existing Mote</h3>
              {!remotePromotion ? <p>Continue this work in a new Thread.</p> : null}
              {destinationField}
              {moteDirectoryIssue && !topics ? <p className="session-takeover__notice" role="status">
                Mote directory unavailable. <Button type="button" disabled={readingMotes}
                  onClick={() => { void useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID, true) }}>Retry directory</Button>
              </p> : null}
              {selectedMoteArchived && !workingSource.coreRequest ? <p className="session-takeover__notice" role="status">
                The selected Mote was archived. Choose another Mote or restore it from the Mote directory.
              </p> : null}
              {remotePromotion ? <p className="session-takeover__notice" role="status">
                This Mote is on another device. Choose a Mote on this device to continue this work.
              </p> : null}
              {destination && !remotePromotion && !workingSource.coreRequest && !busy && !creatingClub && !unconfirmed && !closedRequest
                ? <p className="session-takeover__notice">Choose an Agent to start the Thread.</p> : null}
              {selectedResource && !workingSource.clubPreparation && !destinationDisabled ? <Button type="button"
                onClick={event => {
                  event.currentTarget.ownerDocument.getElementById(moteFieldId)?.focus({ preventScroll: true })
                  chooseDestination('')
                  setNotice(null)
                }}>Clear Mote selection</Button> : null}
              {executorPicker}
            </section>
            {!destination && !workingSource.clubPreparation ? <section className="session-takeover__promotion-path">
              <h3>Start a new Mote</h3>
              <p>Make the next Agent the Mote’s first Main.</p>
              <div className="session-takeover__club-create">
                <div>
                  <label htmlFor={clubExecutorFieldId}>Executor
                    {followsSourceExecutor ? <small id={clubExecutorDescriptionId}> · From current Agent</small> : null}
                  </label>
                  <AgentExecutorPicker presentation="field" id={clubExecutorFieldId} label="New Mote Executor"
                    appearance="identity" menuBoundary={takeoverBoundary} placeholder="Choose an Executor"
                    selected={clubExecutor} preferred={sourceClubExecutor} executors={clubExecutors} describedBy={clubExecutorDescriptionId}
                    disabled={busy || creatingClub || unconfirmed || remoteNewMote} onSelect={setClubExecutorChoice} />
                </div>
                <Button type="button" variant="primary" disabled={!placement || !clubExecutors.some(executor => executor.id === clubExecutor) || busy || creatingClub || unconfirmed ||
                  hasUnfinishedClub || closedRequest !== null || newPromotionDisabled || remoteNewMote} onClick={() => { void createClub() }}><MoteIcon size={14} />Create Mote and take over</Button>
              </div>
              {remoteNewMote ? <p className="session-takeover__notice" role="status">This Mote directory is on another device. Choose an existing Mote on this device to continue this work.</p> : null}
              {!creatingClub && !busy && hasUnfinishedClub ? <p className="session-takeover__club-blocked">
                Review the unfinished Mote preparation below to continue.
              </p> : null}
            </section> : null}
          </div>
          {chooseDisplayFirst ? null : placementField}
        </> : <>
          {history}
          {!source.derived ? <>{destinationField}{placementField}</> : null}
          {executorPicker ?? <p className="session-takeover__notice">{!placement ? 'Choose where to show the new Agent.' : 'Choose a destination to see available Agents.'}</p>}
        </>}
        {!reviewedResult && !retainedPromotion && placement && !destinations.length && !source.derived ? <p className="session-takeover__notice">No destination is confirmed for this Group. Choose another display location.</p> : null}
        {notice ? <p className="session-takeover__notice" role="status">{notice}</p> : null}
        {openIssue ? <p className="session-takeover__notice" role="status">{openIssue}</p> : null}
        <div className="session-takeover__footer" aria-live="polite">
          {busy ? <span><ThemeStatusLoadingIcon size={13} animation="spin" />{unconfirmed || closedRequest ? 'Checking the original request…' : 'Passing the work to your Agent…'}</span>
            : creatingClub ? <span><ThemeStatusLoadingIcon size={13} animation="spin" />Preparing the Mote…</span>
            : <span>{source.derived ? 'The original work is read automatically. Your original session stays here.' : promotion ? 'Your original session stays here.' : 'Context follows automatically. Your original session stays here.'}</span>}
          <button type="button" className="session-takeover__back" onClick={() => close()}>Back<span aria-hidden="true">Esc</span></button>
        </div>
        {!promotion ? issueFeedback : null}
        {promotion ? <div className="session-takeover__promotion-history">{history}</div> : null}
      </div> : null}
    </div>
  </section>
}

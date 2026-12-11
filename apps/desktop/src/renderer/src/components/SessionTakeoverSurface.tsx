import { Notice } from '@agentmux/client-ui/components/Notice'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { MoteIcon } from '@agentmux/client-ui/components/MoteIcon'
import { isLocalTakeoverResource, type AgentMuxSpaceDestination, type AgentMuxSpaceMutationReport } from '@agentmux/core/control'
import { takeoverRecipientExited } from '@agentmux/core/agent-takeover'
import { agentDeriveDefinition, allowsAgentDerivedExecutor, type AgentDeriveHandoffChoiceId } from '@agentmux/core/agent-derived-actions'
import { groupIds } from '@agentmux/layout'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { Button } from '@agentmux/client-ui/components/Button'
import promotionArt from '@agentmux/client-ui/brand/illustrations/concepts/agent-promotion-jade.jpg'
import { hostExecutorInventoryMatches, executorsForHost } from '../lib/executors'
import { derivedRegionDestination, focusTakeoverResult, inspectTakeover, inspectTakeoverClub, observedTakeoverNature, takeoverNatureLabel, takeoverPromotionRefusal, prepareTakeoverClub, retainsTakeoverRequest, takeoverOperationSubject, takeOverSession, type TakeoverSource } from '../lib/session-takeover'
import { agentOperationKey, takeoverCreationNotApplied, takeoverDelivery, type AgentOperationFeedback } from '../lib/agent-operation'
import { sourceActions } from '../lib/takeover-actions'
import { useAgentOperations } from '../lib/use-agent-operations'
import { settleAgentCreation } from '../lib/agent-operation-feedback'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { AgentDeriveDestination } from './AgentDeriveDestination'
import { AgentExecutorPicker } from './AgentExecutorPicker'
import { DerivedActionOrigin, DerivedActionPage, isolateDerivedBackground, originalDerivedRegionTrigger, restoreDerivedFocus } from './DerivedActionPage'
import { SelectionField } from './SelectionField'
import { MotePicker } from './MotePicker'
import { agentNewTabDestinations, type AgentNewTabDestination } from '../lib/agent-new-tab-destination'
import { api } from '../lib/api'
import { spatialCatalog } from '../lib/space-agent-control'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import { originalTopicAddress } from '../../../shared/space-addresses'
import { isMoteNewTarget, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { AgentPromotionRecovery } from './AgentPromotionRecovery'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { SettingsNavigation } from './SettingsNavigation'
import { homeZoneId } from '../../../shared/space-addresses'

const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeDerivedActionIcon = semanticIconComponent('action.derived-action')
const ThemePromotionIcon = semanticIconComponent('object.promotion')

const DestinationIcon = semanticIconComponent('object.folder')
const GroupIcon = semanticIconComponent('object.tabs')

const takeoverBoundary = (trigger: HTMLButtonElement) => trigger.closest<HTMLElement>('.session-takeover')

function TakeoverNaturePreview({ source, agentSessionId, destination }: { source: TakeoverSource; agentSessionId: string | undefined; destination: AgentNewTabDestination }) {
  const [owner, setOwner] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void api.spatial.owner(source.coreRuntimeId).then(({ owner }) => { if (active) setOwner(owner.runtimeId) }, () => { if (active) setOwner(null) })
    return () => { active = false }
  }, [source.coreRuntimeId])
  const graph = useAppStore(currentCoreSpatialGraph)
  const { spaceId, zoneId } = destination
  const nature = useMemo(() => observedTakeoverNature(graph, owner, source, agentSessionId, { zoneId, ...(spaceId ? { spaceId } : {}) }),
    [graph, owner, source, agentSessionId, spaceId, zoneId])
  return <p className="session-takeover__nature" role="status">{takeoverNatureLabel(nature)}</p>
}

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
  const definition = useMemo(() => agentDeriveDefinition(source.derived
    ? { ...source.derived, base: 'new-agent' } : 'take-over'), [source.derived])
  const ordinary = !promotion && definition.flow === 'takeover'
  const handoffChoices = definition.handoffChoices
  const newAgentRoute = definition.single.find(route => route.target === 'new-agent')
  const customNewTab = Boolean(source.derived && source.kind === 'session')
  const needsDestination = !source.derived || customNewTab
  const config = useAppStore(state => state.config)
  const settings = useContext(SettingsNavigation)
  const newPromotionDisabled = promotion && config?.promotion?.enabled === false
  const icons = useAppStore(state => state.spaceObjectIcons)
  const [workingSource, setWorkingSource] = useState(source)
  const subject = takeoverOperationSubject(source)
  const { hostId: sourceHostId, agentSessionId: sourceAgentSessionId } = subject
  const expectedSourceRunId = source.kind === 'session' ? source.expectedRun.runId : undefined
  const selectSourceRun = useMemo(() => {
    let observed: ReturnType<typeof useAppStore.getState>['sessions'] | undefined
    let runId: string | undefined
    return ({ sessions }: Pick<ReturnType<typeof useAppStore.getState>, 'sessions'>) => {
      if (!active || !ordinary || !sourceAgentSessionId) return undefined
      if (sessions === observed) return runId
      observed = sessions
      const candidates = agentSessionPresentationIndex(sessions).get(sourceAgentSessionId)
      runId = candidates?.find(({ control }) => control.hostId === sourceHostId &&
        control.agentSessionId === sourceAgentSessionId && (expectedSourceRunId === undefined || control.run.runId === expectedSourceRunId))?.control.run.runId
      return runId
    }
  }, [active, ordinary, sourceHostId, sourceAgentSessionId, expectedSourceRunId])
  const liveSourceRunId = useAppStore(selectSourceRun)
  const handoffSource = JSON.stringify([source.coreRuntimeId, sourceHostId, sourceAgentSessionId, expectedSourceRunId])
  const [handoff, setHandoff] = useState(() => {
    const saved = ordinary && sourceAgentSessionId && definition.kind === 'built-in'
      ? config?.agentDerivedActions?.handoffDefaults?.[definition.id] : undefined
    const defaults = handoffChoices.flatMap(choice => saved?.includes(choice.id) ? [choice.id] : [])
    return { source: handoffSource, choices: defaults, stopRun: expectedSourceRunId ?? liveSourceRunId }
  })
  const selectedHandoff = handoff.source === handoffSource ? handoff.choices : []
  const closeOriginal = selectedHandoff.includes('close-original') && Boolean(liveSourceRunId && handoff.stopRun === liveSourceRunId)
  const transferAutomation = selectedHandoff.includes('transfer-automation')
  function selectHandoff(id: AgentDeriveHandoffChoiceId, checked: boolean) {
    setHandoff({ source: handoffSource, choices: checked ? [...selectedHandoff, id] : selectedHandoff.filter(choice => choice !== id),
      stopRun: id === 'close-original' ? liveSourceRunId : handoff.stopRun })
  }
  function withHandoff(intent: TakeoverSource): TakeoverSource {
    return ordinary && !intent.coreRequest && sourceAgentSessionId ? { ...intent, handoff: {
        ...(closeOriginal && liveSourceRunId ? { 'close-original': { runId: liveSourceRunId } } : {}),
        ...(transferAutomation ? { 'transfer-automation': true } : {}) } } : intent
  }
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
  const placements = useMemo(() => {
    const workspaces = new Map(config?.workspaces.map(workspace => [workspace.id, workspace]))
    const hosts = new Map(config?.hosts.map(host => [host.id, host.label]))
    const names = new Map<string, number>()
    const displays = Object.entries(facts.layouts).map(([displayWorkspaceId, layout]) => {
      const workspace = workspaces.get(displayWorkspaceId)
      const name = workspace?.name ?? 'Workspace'
      names.set(name, (names.get(name) ?? 0) + 1)
      return { displayWorkspaceId, layout, workspace, name }
    })
    return displays.flatMap(({ displayWorkspaceId, layout, workspace, name }) => {
      const host = workspace ? hosts.get(workspace.hostId) : undefined
      const device = workspace && host && host !== workspace.hostId ? `${host} (${workspace.hostId})` : workspace?.hostId
      const description = workspace ? `${device} · ${workspace.path}` : displayWorkspaceId
      return groupIds(layout.root).map((groupId, index) => ({
        value: JSON.stringify([displayWorkspaceId, groupId]), displayWorkspaceId, groupId, icon: <GroupIcon size={16} />,
        label: `${name} · Group ${index + 1}`,
        ...(!workspace || (names.get(name) ?? 0) > 1 ? { description } : {})
      }))
    })
  }, [facts.layouts, config?.workspaces, config?.hosts])
  const locations = useMemo(() => catalog.locations.filter(item => item.tabId === source.origin.tabId && item.regionId === source.origin.regionId &&
    item.displayWorkspaceId === source.origin.workspaceId && item.groupId === source.origin.tabGroupId),
  [catalog, source.origin.tabId, source.origin.regionId, source.origin.workspaceId, source.origin.tabGroupId])
  function projectPlacement(workspaceId: string, current: string) {
    const groups = placements.filter(item => item.displayWorkspaceId === workspaceId)
    if (groups.length === 1) return groups[0]!.value
    if (groups.some(item => item.value === current)) return current
    return groups.find(item => item.groupId === facts.layouts[workspaceId]?.activeGroupId)?.value ?? current
  }
  const initialPlacement = { displayWorkspaceId: source.destination?.displayWorkspaceId ?? source.origin.workspaceId, groupId: source.destination?.groupId ?? source.origin.tabGroupId }
  const hasInitialPlacement = Boolean(initialPlacement.displayWorkspaceId && initialPlacement.groupId)
  const initialKey = hasInitialPlacement ? JSON.stringify([initialPlacement.displayWorkspaceId, initialPlacement.groupId]) : ''
  const [chosenPlacement, setChosenPlacement] = useState<string>()
  const [showAllProjects, setShowAllProjects] = useState(false)
  // A projected source can be displayed outside its own project. Only implicit defaults follow it.
  const placementKey = chosenPlacement ?? (ordinary && !source.destination && !source.coreRequest && locations.length === 1 && locations[0]?.zoneId
    ? projectPlacement(locations[0].workspaceId, initialKey) : initialKey)
  const placement = placements.find(item => item.value === placementKey)
  const chooseDisplayFirst = !placement && !hasInitialPlacement
  // Resource and display choices remain independent: mounting a menu never creates
  // every Zone × display Group combination in this window.
  const destinations = useMemo(() => {
    if (!placement || !needsDestination) return []
    const spaces = new Map(catalog.spaces.map(space => [space.spaceId, space]))
    const zones = new Map(catalog.zones.map(zone => [zone.zoneId, zone]))
    // A custom New Agent continues in the original execution directory. Focus selects only its new presentation.
    const execution = customNewTab && source.hostId && source.cwd ? { hostId: source.hostId, cwd: source.cwd } : undefined
    if (customNewTab && !execution) return []
    const choices = agentNewTabDestinations(catalog, facts.layouts, execution, placement)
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
        const zone = zones.get(item.destination.zoneId)
        return { ...item, label: space?.name ?? zone?.directoryPath ?? item.destination.zoneId, icon: icon ?? <DestinationIcon size={16} /> }
      })
  }, [catalog, facts.layouts, config?.hosts, promotion, icons, placement, topicsById, needsDestination, customNewTab, source.hostId, source.cwd])
  const initialDestination = source.destination ?? (source.destinationKind !== 'club' && placement ? (() => {
    const exact = locations.length ? destinations.filter(item => locations.some(location =>
      item.destination.zoneId === location.zoneId && item.destination.spaceId === location.spaceId)) : source.origin.workspaceId ? destinations.filter(item =>
      catalog.zones.some(zone => zone.zoneId === item.destination.zoneId && zone.workspaceId === source.origin.workspaceId)) : []
    return exact.length === 1 ? exact[0]!.destination : undefined
  })() : undefined)
  // Undefined follows the original default. Null is the user's explicit clear.
  const [chosenResource, setChosenResource] = useState<{ zoneId: string | undefined; spaceId: string | undefined } | null>()
  const selectedResource = chosenResource === undefined ? initialDestination : chosenResource
  const selectedZoneId = selectedResource?.zoneId, selectedSpaceId = selectedResource?.spaceId
  const selectedChoice = destinations.find(({ destination }) => destination.zoneId === selectedZoneId && destination.spaceId === selectedSpaceId)
  const destination = selectedChoice?.destination
  const selectedMoteId = promotion && selectedSpaceId ? catalog.spaces.find(space => space.spaceId === selectedSpaceId)?.topicId : undefined
  const selectedMoteArchived = Boolean(selectedMoteId && topicsById.get(selectedMoteId)?.moteArchive?.state === 'archived')
  const destinationKey = selectedChoice?.value ?? (selectedZoneId && placement
    ? JSON.stringify({ zoneId: selectedZoneId, ...(selectedSpaceId ? { spaceId: selectedSpaceId } : {}),
      displayWorkspaceId: placement.displayWorkspaceId, groupId: placement.groupId, newTab: true }) : '')
  function selectDestination(next?: Pick<AgentMuxSpaceDestination, 'zoneId' | 'spaceId' | 'displayWorkspaceId' | 'groupId'>, followProject = false) {
    if (next) {
      const workspaceId = followProject ? catalog.zones.find(zone => zone.zoneId === next.zoneId)?.workspaceId : undefined
      const key = JSON.stringify([next.displayWorkspaceId, next.groupId])
      setChosenPlacement(workspaceId ? projectPlacement(workspaceId, key) : key)
    }
    setShowAllProjects(false)
    setChosenResource(next ? { zoneId: next.zoneId, spaceId: next.spaceId } : null)
  }
  // A missing display must not erase the chosen resource or qualify it for dispatch.
  const selectedZone = selectedZoneId ? catalog.zones.find(zone => zone.zoneId === selectedZoneId) : undefined
  const targetZone = destination ? selectedZone : undefined
  const targetWorkspaceId = ordinary ? selectedZone?.workspaceId : undefined
  const projectPlacements = useMemo(() => targetWorkspaceId
    ? placements.filter(item => item.displayWorkspaceId === targetWorkspaceId || item.value === placementKey)
    : placements, [placements, targetWorkspaceId, placementKey])
  const targetHostId = source.derived ? source.hostId : targetZone?.hostId ?? undefined
  const remotePromotion = promotion && Boolean(targetZone?.hostId && !isLocalTakeoverResource(targetZone))
  const remoteTakeover = ordinary && Boolean(targetZone?.hostId && !isLocalTakeoverResource(targetZone))
  const detections = useAppStore(state => state.executorDetections)
  const inventory = useAppStore(state => targetHostId ? state.hostExecutorInventories[targetHostId] : undefined)
  const detect = useAppStore(state => state.detectExecutors)
  const host = config?.hosts.find(item => item.id === targetHostId)
  const hostInventory = hostExecutorInventoryMatches(inventory, host) ? inventory : undefined
  const hostExecutorsUnconfirmed = host?.kind === 'ssh' && hostInventory?.state !== 'ready'
  const preferred = source.derived?.executorId
  const executors = useMemo(() => targetHostId ? executorsForHost(config, targetHostId, detections, inventory)
    .filter(executor => !source.derived || allowsAgentDerivedExecutor(source.derived, executor.id)) : [],
  [config?.executors, detections, inventory, host, targetHostId, source.derived])
  const [directLaunch] = useState(() => {
    if (!active || newAgentRoute?.trigger !== 'launch-if-ready' || source.coreRequest || !preferred ||
      !executors.some(executor => executor.id === preferred && executor.detection?.state === 'ready')) return null
    const target = source.kind === 'session' ? source.destination && destination
      : source.kind !== 'saved' && source.expectedControl ? derivedRegionDestination(source, catalog) : undefined
    return target ? { executorId: preferred, destination: target } : null
  })
  const directLaunchStarted = useRef(false)
  const scratch = source.destinationKind === 'club' ? config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID) : undefined
  const remoteNewMote = promotion && Boolean(scratch?.hostId && !isLocalTakeoverResource(scratch))
  const clubInventory = useAppStore(state => scratch ? state.hostExecutorInventories[scratch.hostId] : undefined)
  const clubExecutors = useMemo(() => scratch ? executorsForHost(config, scratch.hostId, detections, clubInventory)
    .filter(executor => executor.detection?.state !== 'missing') : [], [config, scratch, detections, clubInventory])
  const [clubExecutorChoice, setClubExecutorChoice] = useState<string | null>(null)
  const clubExecutorFieldId = useId()
  const destinationFieldId = useId()
  const placementFieldId = useId()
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
  const requestId = workingSource.coreRequest?.operationId
  const reviewedOperation = requestId ? originals.find(item => item.kind === 'takeover' && !item.cancellation && item.operationId === requestId) : undefined
  const currentReport = reviewedOperation?.report
  const delivered = reviewedOperation?.kind === 'takeover' && !!takeoverDelivery(reviewedOperation)
  // A completed operation leaves the pending list and its decoration can be
  // dismissed independently. Keep the last verified receipt in this open review.
  useLayoutEffect(() => {
    if (busy || closedRequest || (!result && !unconfirmed) || result?.presentation === 'celebration' ||
        !currentReport || currentReport === result?.report || currentReport.requestId !== requestId ||
        currentReport.agent?.createOperationId !== requestId ||
        (result && result.report.requestId !== requestId)) return
    const selected = currentReport.agent?.takeover?.source
    if (!selected?.closeOperationId && !selected?.automationOperationId) return
    if (reviewedOperation?.phase !== 'succeeded' &&
        !(reviewedOperation?.phase === 'partial' && (delivered || currentReport.automationTransfer || currentReport.sourceStop))) return
    setIssue(null)
    setUnconfirmed(false)
    setResult({ report: currentReport, presentation: 'review' })
  }, [busy, closedRequest, reviewedOperation?.phase, currentReport, delivered, requestId, result, unconfirmed])
  const completion = result?.presentation === 'celebration' ? result.report : null
  const reviewedResult = result?.presentation === 'review' ? result.report : null
  const reviewedRecipient = reviewedResult?.agent?.takeoverRecipient
  const handoffConfirmed = reviewedRecipient?.handoff === 'confirmed' || (delivered && reviewedResult === currentReport)
  const recipientExited = takeoverRecipientExited(reviewedRecipient)
  const reviewedSource = reviewedResult?.agent?.takeover?.source
  const transferPending = Boolean(reviewedSource?.automationOperationId && !reviewedResult?.automationTransfer)
  const closePending = Boolean(reviewedSource?.closeOperationId && !reviewedResult?.sourceStop)
  const otherOperations = operations.filter(operation => operation.operationId !== reviewedResult?.requestId)
  const [openIssue, setOpenIssue] = useState<string | null>(null)
  const showReview = !directLaunch || Boolean(issue || result || closedRequest)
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
      if (cancelled.current && node && visibleRef.current) restoreDerivedFocus(node, returnFocus.current)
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
    if (active && targetHostId && !remotePromotion && !remoteTakeover && (host?.kind === 'ssh' ? !hostInventory : executors.some(item => !item.detection))) void detect(targetHostId)
  }, [active, targetHostId, remotePromotion, remoteTakeover, host, hostInventory, executors, detect])
  function originalInvoker(node: HTMLElement) {
    const focused = node.ownerDocument.activeElement as HTMLElement | null
    const recoveryTrigger = focused?.isConnected && focused.dataset.takeoverSessionId === source.agentSessionId &&
      focused.dataset.takeoverRegionId === source.origin.regionId ? focused : null
    return returnTrigger ?? recoveryTrigger ?? originalDerivedRegionTrigger(node, source.agentSessionId, source.origin.regionId) ?? focused
  }
  function focusChoice(node: HTMLElement) {
    (node.querySelector<HTMLButtonElement>('.selection-field:not(:disabled), .agent-pick:not(:disabled)') ??
      node.querySelector<HTMLButtonElement>('[data-takeover-close]'))?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!active || closing || !showReview || !surface.current) return
    const node = surface.current, parent = node.parentElement
    const previous = originalInvoker(node)
    returnFocus.current = previous
    const restoreBackground = isolateDerivedBackground(node)
    // The Region menu yields its close focus; the local surface owns entry focus,
    // including when the original Header is portalled into the Focus bar.
    const frame = requestAnimationFrame(() => focusChoice(node))
    return () => {
      cancelAnimationFrame(frame)
      restoreBackground()
      const target = previous?.isConnected ? previous : parent?.querySelector<HTMLElement>('.agent-region-header__more')
      if (visibleRef.current) restoreDerivedFocus(node, target)
    }
  }, [active, closing, showReview])
  async function accept(report: AgentMuxSpaceMutationReport, observed?: AgentOperationFeedback, submittedHere = false, afterSubmit = false) {
    if (!mounted.current || submitted.current) return
    if (observed && !afterSubmit) settleAgentCreation(observed, report)
    // Read-only inspection may confirm admission while leaving selected source effects pending.
    const sourceActionsPending = report.outcome === 'partial' && report.to && report.agent?.takeoverRecipient?.handoff === 'confirmed' &&
      report.issues.some(item => item.code === 'TAKEOVER_SOURCE_ACTION_PENDING')
    if (takeoverRecipientExited(report.agent?.takeoverRecipient) || sourceActionsPending) {
      setIssue(null); setUnconfirmed(false); setResult({ report, presentation: 'review' })
      return
    }
    if (report.outcome === 'opened') {
      const current = activeRef.current
      if (promotion && current && submittedHere && report.to && report.agent?.takeover?.nature === 'promotion' &&
        report.agent.initialPrompt === 'confirmed' && !report.agent.retirement && !report.agent.creationPersistence &&
        !report.agent.creationFailure && report.save.diskDurability === 'confirmed' && report.issues.length === 0) {
        setResult({ report, presentation: 'celebration' })
        return
      }
      if (!current) { close(false); return }
      if (report.agent?.takeover?.source.automationOperationId || report.agent?.takeover?.source.closeOperationId && !report.sourceStop) {
        setIssue(null); setUnconfirmed(false); setResult({ report, presentation: 'review' })
        return
      }
      if (afterSubmit && focusTakeoverResult(observed?.kind === 'takeover' ? observed.takeoverSource : workingSource, report)) {
        close(false)
        onOpened?.()
        return
      }
      setIssue(null); setUnconfirmed(false); setResult({ report, presentation: 'review' })
      return
    }
    if (report.outcome === 'retired') {
      setResult(null)
      setClosedRequest(report.requestId)
      setUnconfirmed(false)
      const originalStatus = report.sourceStop
        ? 'The original Run was closed after handoff. You can reopen its conversation from Resume.'
        : report.agent?.takeover?.source.closeOperationId
          ? 'Closing the original Run is unconfirmed. Check its original Stop receipt.'
          : 'Your original session and work are kept.'
      setIssue('The takeover Agent was created and later closed. ' + originalStatus + ' Choose an Executor to start a new takeover Agent.')
      return
    }
    setResult(null)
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
  async function choose(id: string, intent = workingSource, target = needsDestination ? destination : undefined) {
    if (admitted.current || !activeRef.current) return
    admitted.current = true
    // A focused choice becomes disabled while submitting. Keep keyboard cancel
    // inside the workface rather than letting Chromium drop focus to BODY.
    surface.current?.querySelector<HTMLButtonElement>('[data-takeover-close]')?.focus({ preventScroll: true })
    setSelected(id); setBusy(true); setIssue(null); setNotice(null); setPromotionRefused(false)
    let submittedHere = false
    let operationKey: string | undefined
    try {
      const launch = withHandoff(intent)
      const report = await takeOverSession(target ? { ...launch, destination: target } : launch, id,
      () => submitted.current || mounted.current && activeRef.current, previousRequest, operation => {
        // A public Takeover keeps its local progress and exact continuation visible until its receipt.
        // Custom derived actions retain their established background presentation.
        if (workingSource.derived) { submitted.current = true; close(false); onSubmitted?.() }
        else if (operation.kind === 'takeover') {
          submittedHere = !intent.coreRequest
          operationKey = agentOperationKey(operation)
          setWorkingSource(operation.takeoverSource)
        }
      })
      await accept(report, operationKey ? useAppStore.getState().agentOperations[operationKey] : undefined, submittedHere, true)
    }
    catch (error) {
      if (mounted.current && !submitted.current) {
        const refusal = takeoverPromotionRefusal(error)
        const operation = operationKey ? useAppStore.getState().agentOperations[operationKey] : undefined
        if (refusal || takeoverCreationNotApplied(operation)) {
          const { coreRequest: _refused, ...original } = intent
          setWorkingSource(original)
          setUnconfirmed(Boolean(original.clubPreparation?.launch))
          setSelected(null)
          admitted.current = false
          if (refusal === 'MOTE_ARCHIVED') {
            selectDestination()
            setNotice(presentError(error))
            void useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID, true, selectedMoteId ?? undefined)
          } else if (refusal === 'PROMOTION_DISABLED') {
            setPromotionRefused(true)
            if (original.clubPreparation?.launch) setIssue(presentError(error))
          } else setIssue(presentError(error))
          return
        }
        setIssue(presentError(error))
        // A retained spatial intent may already have launched. Re-read it rather
        // than resubmitting after a transport/projection failure.
        const retainedRequest = Boolean(operationKey || intent.coreRequest || intent.clubPreparation)
        setUnconfirmed(retainedRequest)
        if (!retainedRequest) admitted.current = false
      }
    } finally { if (mounted.current) setBusy(false) }
  }
  useEffect(() => {
    if (!active || !directLaunch || directLaunchStarted.current) return
    directLaunchStarted.current = true
    if (returnTrigger?.isConnected && returnTrigger.ownerDocument.activeElement === returnTrigger.ownerDocument.body)
      returnTrigger.focus({ preventScroll: true })
    void choose(directLaunch.executorId, source, directLaunch.destination)
  }, [active, directLaunch])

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
      selectDestination(existing?.destination)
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
          if (address) selectDestination({ ...address, displayWorkspaceId: launch.displayWorkspaceId, groupId: launch.groupId })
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
  function chooseAnother(requestId: string, firstRunId?: string) {
    if (busy || !activeRef.current) return
    setPreviousRequest(requestId)
    setHandoff({ source: handoffSource, choices: [], stopRun: liveSourceRunId })
    const { coreRequest: original, clubPreparation, afterFirstRunExit: _previous, ...next } = workingSource
    if (original) selectDestination(original.destination)
    setWorkingSource(firstRunId ? { ...next, afterFirstRunExit: { operationId: requestId, runId: firstRunId } }
      : { ...next, ...(clubPreparation ? { clubPreparation } : {}) })
    setResult(null)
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
      selectDestination(held.coreRequest.destination)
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
  const origin = <DerivedActionOrigin label={source.label} executorId={sourceExecutor ? source.executorId : undefined} providerId={sourceExecutor?.providerId}
    destination={source.derived ? <><ThemeDerivedActionIcon size={13} aria-hidden="true" /><span>{source.derived.label}</span></> : undefined} />
  const history = <>
    {otherOperations.length ? <details className="session-takeover__retained"><summary>Unfinished Takeovers · {otherOperations.length}</summary>
      {otherOperations.map(operation => <Button type="button" key={operation.operationId} disabled={busy || creatingClub} onClick={() => { void resume(operation) }}>
        <span>{operation.takeoverSource.coreRequest ? 'Review original Takeover' : 'Review Mote preparation'} · {retainedDestination(operation.takeoverSource)}</span>
        <code title={operation.operationId}>{operation.operationId}</code></Button>)}
    </details> : null}
    {!reviewedResult && !source.derived && subject.hostId && subject.agentSessionId ? <AgentPromotionRecovery target={{ hostId: subject.hostId, agentSessionId: subject.agentSessionId }} /> : null}
  </>
  const issueFeedback = issue ? <Notice className="session-takeover__issue" role="status" tone={unconfirmed ? 'unknown' : 'warning'}
    heading={closedRequest ? 'Takeover Agent was closed' : mainIssue ? mainIssueHeading : unconfirmed ? 'Takeover is not confirmed' : 'Could not take over'}>
    <p>{issue}</p>
    <div className="session-takeover__issue-actions">
      {closedRequest ? <Button type="button" disabled={busy} onClick={() => chooseAnother(closedRequest)}>Choose another Executor</Button> : null}
      {currentReport?.agent && currentReport.to && currentReport.outcome === 'partial' ? <Button type="button" disabled={busy} onClick={() => { void openTakeoverWorkface(currentReport) }}>Open created Agent</Button> : null}
      {workingSource.clubPreparation && !workingSource.coreRequest ? <Button type="button" disabled={busy || creatingClub} onClick={() => { admitted.current = false; void createClub(true) }}>{workingSource.clubPreparation.launch ? 'Continue original Mote Takeover' : 'Continue original Mote preparation'}</Button> : null}
      {workingSource.coreRequest && !closedRequest && (!mainIssue || mainIssue.code === 'MOTE_PROMOTION_MAIN_CAN_ADVANCE') ? <Button type="button" disabled={busy} onClick={() => { const request = workingSource.coreRequest!; if (request.content.kind === 'takeover-agent') { admitted.current = false; void choose(request.content.executorId) } }}>Continue original Takeover</Button> : null}
      {source.derived || workingSource.coreRequest || workingSource.clubPreparation ? <Button type="button" disabled={busy} onClick={() => { void check() }}><ThemeActionRefreshIcon size={12} /> {mainIssue ? 'Check Main binding' : 'Check again'}</Button> : null}
    </div>
  </Notice> : null
  const newMote = Boolean(workingSource.coreRequest?.moteMain)
  const preparedLaunch = workingSource.clubPreparation?.launch
  const retainedPromotion = promotion && (workingSource.coreRequest || preparedLaunch && (creatingClub || unconfirmed))
  const promotionReview = promotion && !completion && Boolean(retainedPromotion || reviewedResult)
  const leaveWorkface = Boolean(completion || reviewedResult || retainedPromotion || workingSource.coreRequest)
  const retainedExecutor = workingSource.coreRequest?.content.kind === 'takeover-agent' ? workingSource.coreRequest.content.executorId : preparedLaunch?.executorId
  const retainedExecutorName = (preparedLaunch ? clubExecutors : executors).find(executor => executor.id === retainedExecutor)?.label
  const subtitle = source.derived ? 'Choose who will work on this instruction.'
    : previousRequest ? 'Choose an Executor to start another takeover Agent.'
      : promotion ? 'Give this work a home that can carry it forward.' : null
  const destinationDisabled = busy || creatingClub || unconfirmed || closedRequest !== null
  function chooseDestination(value: string) {
    const choice = destinations.find(item => item.value === value)
    if (choice || value === '') {
      selectDestination(choice?.destination, ordinary)
      setSelected(null)
    }
  }
  const destinationField = chooseDisplayFirst ? null : promotion ? <MotePicker id={destinationFieldId} label="Takeover destination"
    choices={destinations.flatMap(item => 'moteChoice' in item ? [item.moteChoice] : [])}
    value={selectedMoteArchived ? null : destinationKey || null} menuBoundary={takeoverBoundary}
    onValueChange={chooseDestination} disabled={destinationDisabled} /> : <SelectionField id={destinationFieldId} label="Takeover destination"
    appearance="identity" searchable menuBoundary={takeoverBoundary} searchPlaceholder="Find a destination…"
    value={destinationKey || null} placeholder="Choose a destination"
    missingOptionLabel="Selected destination unavailable"
    missingOptionDescription="The original resource choice is retained. Choose another destination or return after its observation recovers."
    onValueChange={chooseDestination} disabled={destinationDisabled}
    options={destinationKey ? [...destinations, { value: '', label: 'Clear destination' }] : destinations} />
  const placementPicker = <SelectionField id={placementFieldId} label="Takeover display location" appearance="identity" searchable menuBoundary={takeoverBoundary} searchPlaceholder="Find a display location…"
      value={placementKey || null} placeholder="Choose a display location" missingOptionLabel="Selected display location unavailable"
      onValueChange={value => { setChosenPlacement(value); setSelected(null) }}
      disabled={destinationDisabled}
      options={showAllProjects ? placements : projectPlacements}
      onOpenChange={open => { if (!open) setShowAllProjects(false) }}
      footer={projectPlacements.length < placements.length ? <button type="button" className="selection-field__option"
        onClick={() => setShowAllProjects(all => !all)}>{showAllProjects ? 'Show fewer projects' : 'Show all projects'}</button> : null} />
  const placementField = ordinary
    ? <div><label htmlFor={placementFieldId}>Show in</label>{placementPicker}</div>
    : <details className="session-takeover__placement" open={chooseDisplayFirst || undefined}>
      <summary>Show in · {placement?.label ?? 'Choose a display location'}</summary>{placementPicker}
    </details>
  const actionHasNoExecutor = Boolean(source.derived?.allowedExecutorIds && !executors.length)
  const executorPicker = !needsDestination || destination && !remotePromotion && !remoteTakeover || workingSource.coreRequest
    ? <>{hostExecutorsUnconfirmed && host
      ? <Notice role="status" tone="unknown" heading="Executor inventory is unconfirmed">
        <p>{host.label ?? host.id} · {hostInventory?.detail ?? 'Reading the original Host configurations.'}</p>
        <Button type="button" disabled={hostInventory?.state === 'checking'} onClick={() => { void detect(host.id) }}>
          {hostInventory?.state === 'checking' ? 'Checking…' : 'Check this Host again'}
        </Button>
      </Notice> : null}
      {actionHasNoExecutor && !hostExecutorsUnconfirmed ? <Notice role="status" tone="warning" heading="No allowed Executor is configured on this Host">
        <p>Review the action’s Executor range in Settings.</p>
        {settings ? <Button type="button" onClick={() => settings.open('derived-actions')}>Open Derived actions</Button> : null}
      </Notice> : null}
      {!actionHasNoExecutor && (!hostExecutorsUnconfirmed || executors.length > 0) ? <AgentExecutorPicker executors={executors} selected={selected} preferred={preferred} active={active && !closing} disabled={busy || creatingClub || unconfirmed || closedRequest !== null || needsDestination && !destination || newPromotionDisabled && !workingSource.coreRequest}
        onSelect={id => { void choose(id) }}
        onConfigure={host?.kind === 'ssh' && settings ? () => settings.openHostExecutors
          ? settings.openHostExecutors(host.id) : settings.openHost(host.id) : undefined} /> : null}</> : null
  const handoffOptions = ordinary && handoffChoices.length > 0 && sourceAgentSessionId && !workingSource.coreRequest && !workingSource.afterFirstRunExit ? <div className="session-takeover__handoff-options">
              {handoffChoices.map(choice => choice.id === 'close-original' && !liveSourceRunId ? null :
                <label key={choice.id} className="session-takeover__close-source" data-handoff-choice={choice.id}>
                  <input type="checkbox" checked={choice.id === 'close-original' ? closeOriginal : selectedHandoff.includes(choice.id)}
                    disabled={destinationDisabled} onChange={event => selectHandoff(choice.id, event.target.checked)} />
                  {choice.label}
                </label>)}
            </div> : null
  const launchFields = <>
          {placement && !destinations.length && needsDestination ? <p className="session-takeover__notice">No destination is confirmed for this Group. Choose another display location.</p> : null}
          {needsDestination ? <>
            <div className="session-takeover__route">
              {destinationField ? <div><label htmlFor={destinationFieldId}>Destination</label>{destinationField}
                {ordinary && active && destination ? workingSource.coreRequest
                  ? <p className="session-takeover__nature" role="status">{takeoverNatureLabel(currentReport?.agent?.takeover?.nature ?? null)}</p>
                  : <TakeoverNaturePreview source={source} agentSessionId={subject.agentSessionId} destination={destination} /> : null}
              </div> : null}
              {placementField}
            </div>
            {handoffOptions}
            {executorPicker ? <h3 className="session-takeover__start">Choose an Executor to start</h3> : null}
          </> : history}
          {executorPicker ?? <p className="session-takeover__notice" role={remoteTakeover ? 'status' : undefined}>{remoteTakeover
            ? 'This Takeover cannot start in the selected directory on another device. Choose a local destination.'
            : !placement ? 'Choose where to show the new Agent.' : 'Choose a destination to see available Executors.'}</p>}
  </>
  if (!showReview) return null
  return <DerivedActionPage surfaceRef={surface} active={active} closing={closing} className={promotion ? 'session-takeover--promotion' : ordinary ? 'session-takeover--handoff' : ''}
    aria-label={source.derived ? `${source.derived.label}: choose an Executor` : promotion ? 'Agent Promotion' : 'Take over this work'}
    data-derived-action={source.derived?.id} data-promotion-review={promotionReview || undefined} data-promotion-complete={completion ? '' : undefined}
    aria-busy={busy || creatingClub} origin={source.derived ? origin : null} closeLabel={leaveWorkface ? 'Back to original work' : source.derived ? 'Cancel ' + source.derived.label : 'Cancel takeover'} onClose={() => close()}
    artwork={promotion ? !promotionReview && <img className="session-takeover__promotion-art" src={promotionArt} alt="" /> : undefined}
    heading={<>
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
              : source.derived ? source.derived.label : promotion ? 'Continue in a Mote.' : 'Take over this work'}</h2>
            {!promotionReview && subtitle ? <p>{subtitle}</p> : null}
            {ordinary ? origin : null}
          </>}
    </>}>
      {!completion ? <div className="session-takeover__body">
        {promotion ? <>{origin}{issueFeedback}
          {(newPromotionDisabled && !workingSource.coreRequest || promotionRefused) ? <Notice tone="warning" role="status" heading="New promotions are turned off">
            <p>Existing Motes and previously admitted handoffs are still available.</p>
            {settings ? <Button type="button" onClick={() => { close(false); settings.open('mote-promotion', undefined, 'promotion.enabled') }}>Open Promotion settings</Button> : null}
          </Notice> : null}
        </> : null}
        {source.derived ? <details className="session-takeover__instruction" open={source.derived.instruction.length <= 220}>
          <summary><span>Instruction</span><small>Sent with the original work</small></summary>
          <p>{source.derived.instruction}</p>
        </details> : null}
        {reviewedResult ? <section className="session-takeover__promotion-path">
          <h3>{recipientExited ? 'Takeover Agent’s first run ended'
            : !promotionReview && handoffConfirmed ? 'Handoff confirmed'
            : newMote && reviewedResult.agent?.initialPrompt === 'confirmed' && reviewedResult.issues.length === 0 ? 'Main ready' : 'Takeover Agent created'}</h3>
          <p>{reviewedResult.agent?.takeover?.destination.organization?.title ?? retainedDestination(workingSource)}</p>
          {recipientExited ? <p role="status">{reviewedRecipient?.run.exitCode === undefined ? '' : `Exit code ${reviewedRecipient.run.exitCode}. `}
            {reviewedRecipient?.initialInput === 'not-applied' ? 'The original handoff input was not applied. ' : 'Whether the previous Agent received the handoff is unconfirmed. Another Takeover may repeat work. '}
            The original work and this attempt are kept.</p>
            : reviewedRecipient?.initialInput === 'native-admitted' ? <p role="status">The Agent accepted the handoff input.</p>
              : handoffConfirmed ? <p role="status">The handoff was delivered to the new Agent.</p>
                : reviewedRecipient?.initialInput === 'launch-carried' || reviewedRecipient?.initialInput === 'terminal-confirmed'
                  ? <p role="status">The handoff input was sent. Agent acceptance is unconfirmed.</p> : null}
          {reviewedResult.automationTransfer ? <p role="status">{reviewedResult.automationTransfer.arrangementIds.length
            ? `Automation moved · ${reviewedResult.automationTransfer.arrangementIds.length}` : 'No Automation to transfer.'}</p> : null}
          {transferPending && !reviewedResult.issues.some(item => item.step === 'automation-transfer')
            ? <p role="status">Automation transfer is unconfirmed.</p> : null}
          {reviewedResult.issues.map((item, index) => item.code === 'TAKEOVER_SOURCE_ACTION_PENDING' ? null : <p key={index} role="status">
            {handoffConfirmed && item.code === 'TAKEOVER_HANDOFF_UNCONFIRMED'
              ? 'Current readiness is unconfirmed. No new source action was started.' : item.message}</p>)}
          {reviewedResult.sourceStop ? <p role="status">Original session closed.</p>
            : closePending && !reviewedResult.issues.some(item => item.step === 'source-stop')
              ? <p role="status">{transferPending ? 'Closing the original session requires a confirmed transfer.' : 'Closing the original session is unconfirmed.'}</p> : null}
          {reviewedOperation && reviewedOperation.operationId === reviewedResult.requestId && sourceActions(reviewedOperation)
            ? <p>AgentMux will recheck these steps automatically. You can close this window.</p> : null}
          <div className="session-takeover__result-actions">
            {!recipientExited && workingSource.coreRequest?.content.kind === 'takeover-agent' && (transferPending || closePending)
              ? <Button type="button" disabled={busy} onClick={() => {
                const request = workingSource.coreRequest
                if (request?.content.kind === 'takeover-agent') { admitted.current = false; void choose(request.content.executorId) }
              }}>{transferPending && closePending ? 'Continue transfer and close original'
                : transferPending ? 'Retry Automation transfer' : 'Retry closing original session'}</Button> : null}
            {recipientExited && reviewedRecipient ? <Button type="button" variant="primary" disabled={busy} onClick={() => chooseAnother(reviewedResult.requestId, reviewedRecipient.run.runId)}>Start another Takeover</Button> : null}
            {recipientExited ? <Button type="button" disabled={busy} onClick={() => { void check() }}>Check original attempt</Button> : null}
            {reviewedResult.to ? <Button type="button" variant={recipientExited ? 'secondary' : 'primary'} disabled={busy} onClick={() => { void openTakeoverWorkface(reviewedResult) }}>{recipientExited ? 'Open exited Agent' : 'Open created Agent'}</Button> : null}
          </div>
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
                ? <p className="session-takeover__notice">Choose an Executor to start the Thread’s new Agent.</p> : null}
              {selectedResource && !workingSource.clubPreparation && !destinationDisabled ? <Button type="button"
                onClick={event => {
                  event.currentTarget.ownerDocument.getElementById(destinationFieldId)?.focus({ preventScroll: true })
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
          {workingSource.coreRequest || workingSource.afterFirstRunExit || workingSource.clubPreparation ? launchFields :
            <AgentDeriveDestination key={handoffSource} routes={definition.single} active={active && !closing} container={surface.current}
              source={withHandoff(workingSource)} disabled={destinationDisabled} choices={handoffOptions}>
              {launchFields}
              {ordinary ? history : null}
            </AgentDeriveDestination>}
        </>}
        {!reviewedResult && !retainedPromotion && promotion && placement && !destinations.length && needsDestination ? <p className="session-takeover__notice">No destination is confirmed for this Group. Choose another display location.</p> : null}
        {notice ? <p className="session-takeover__notice" role="status">{notice}</p> : null}
        {openIssue ? <p className="session-takeover__notice" role="status">{openIssue}</p> : null}
        {ordinary && (workingSource.coreRequest || workingSource.afterFirstRunExit || workingSource.clubPreparation) ? history : null}
        <div className="session-takeover__footer" aria-live="polite">
          {busy ? <span><ThemeStatusLoadingIcon size={13} animation="spin" />{unconfirmed || closedRequest ? 'Checking the original request…' : 'Passing the work to your Agent…'}</span>
            : creatingClub ? <span><ThemeStatusLoadingIcon size={13} animation="spin" />Preparing the Mote…</span>
            : closePending && !recipientExited && reviewedRecipient?.handoff === 'confirmed' ? <span>Open the new conversation to follow progress.</span>
            : <span>{source.derived ? 'The original work is read automatically. Your original session stays here.' : ordinary && (closeOriginal || workingSource.coreRequest?.content.kind === 'takeover-agent' && workingSource.coreRequest.content.source.closeOperationId) ? 'You can reopen the original conversation from Resume.' : 'Your original session stays here.'}</span>}
          {!ordinary ? <button type="button" className="session-takeover__back" onClick={() => close()}>Back<span aria-hidden="true">Esc</span></button> : null}
        </div>
        {!promotion ? issueFeedback : null}
        {promotion ? <div className="session-takeover__promotion-history">{history}</div> : null}
      </div> : null}
  </DerivedActionPage>
}

import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { AgentWorkModeBadge } from './AgentWorkModeBadge'
import { COLLECTED_REPLY_TITLE } from '@agentmux/client-ui/conversation-sources'
import { NativeSelect, TextInput } from '@agentmux/client-ui/input'
import { scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import { usePathDisplay } from '../hooks/usePathDisplay'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { AgentLaunchInput, AgentTimelineSnapshot, SessionHistoryDescriptor, SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { api } from '../lib/api'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { formatRelativeAge } from '../lib/relative-age'
import { filterLauncherResumeRows, launcherCandidateIdentity, launcherCandidateKey, launcherDisplayFacts, launcherManagedCandidates, launcherNativeResumeRows, launcherResumeRows, launcherResumeShortId, originalSessionNotFound, type LauncherResumeRow } from '../lib/launcher-resume'
import { launcherNativeRecap, launcherSavedNativeRecap, launcherTimelineRecap, type LauncherRecap } from '@agentmux/client-ui/conversation-recap'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { mintObjectId } from '@agentmux/core/object-id'
import { projectConversationRecords } from '@agentmux/core/conversation'
import { AgentAvatar } from './AgentAvatar'
import { LauncherResumeConversation } from './LauncherResumeConversation'
import { LauncherResumeActions } from './LauncherResumeActions'
import { SessionRecordDetails } from './SessionRecordDetails'
import type { LocalInputTarget } from '../lib/local-retained-inputs'
import { launcherTakeoverSource } from '../lib/launcher-resume-actions'
import { SessionTakeoverSurface } from './SessionTakeoverSurface'
import type { TakeoverSource } from '../lib/session-takeover'
import type { OpenHttpLinkOrigin } from '../lib/open-destination'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { SettingsNavigation } from './SettingsNavigation'
import { launcherNativeDiscovery, launcherNativeSourceKey } from '../lib/launcher-native-discovery'
import { useLauncherNativeCatalogs } from '../hooks/useLauncherNativeCatalogs'
import { launcherPreviewKey, useLauncherResumePreviews } from '../hooks/useLauncherResumePreviews'
import { useFocusHistorySources } from '../lib/focus-history-sources'
import { recoveryPresentation } from '../lib/session-presentation'
import { useSessionTimelineObservation } from '../lib/use-session-timeline-observation'
import { timelineSummaryItems } from '../lib/captured-timeline-presentation'

const ThemeActionResumeSessionIcon = semanticIconComponent('action.resume-session')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeActionSearchIcon = semanticIconComponent('action.search')
const FilterIcon = semanticIconComponent('action.filter')
const ThemeActionClearIcon = semanticIconComponent('action.clear')
const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeObjectFolderOpenIcon = semanticIconComponent('object.folder-open')
const ThemeNavigationForwardIcon = semanticIconComponent('navigation.forward')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeObjectScheduleIcon = semanticIconComponent('object.schedule')
const originalFilterLabel = 'Original Session not found'
const originalFilterHint = 'Only Sessions missing at their recorded location are shown. Unverified locations are excluded.'

const resumeTimePrefix = { 'Last active': '', Closed: 'Closed · ', 'Record updated': 'Updated · ' }
const resumeTimeOrder = { 'Last active': 0, Closed: 1, 'Record updated': 2 }
const resumeTimeRank = ({ time }: LauncherResumeRow) => time.at === null ? 3 : resumeTimeOrder[time.label]

type RecapRead = { state: 'loading' | 'ready' | 'error'; recap: LauncherRecap | null; error?: string }
type NativeRead = RecapRead & { page?: import('@agentmux/core').AgentProviderSessionHistoryPage; loadingMore?: boolean; sourceKey: string }
type RecoveryFeedback = { id: string; name: string; outcome: 'failed' | 'restored' | 'unconfirmed'; text: string }
const retirementKey = (source: SessionHistoryDescriptor) => JSON.stringify([source.hostId, source.agentSessionId, source.retiredAt])
const EMPTY_CANDIDATES: ReturnType<typeof useAppStore.getState>['recoveryCandidates'] = []
const EMPTY_INVENTORIES: ReturnType<typeof useAppStore.getState>['hostExecutorInventories'] = {}
const EMPTY_ROWS: LauncherResumeRow[] = []
const EMPTY_FACTS = { timelines: {} as Record<string, AgentTimelineSnapshot>, sessions: [] as SessionSnapshot[], names: {} as Record<string, string> }

export function LauncherResumePicker({ workspace, disabled = false, originalTarget = false, getTakeoverOrigin }: { workspace?: WorkspaceRecord | undefined; disabled?: boolean; originalTarget?: boolean; getTakeoverOrigin?(): OpenHttpLinkOrigin | undefined }) {
  const [open, setOpen] = useState(false)
  const [takeover, setTakeover] = useState<{ source: TakeoverSource; trigger: HTMLButtonElement } | null>(null)
  const takeoverOpened = useRef(false)
  const displayPath = usePathDisplay()
  const config = useAppStore(state => open ? state.config : null)
  const savedCandidates = useAppStore(state => open ? state.recoveryCandidates : EMPTY_CANDIDATES)
  const [facts, setFacts] = useState(EMPTY_FACTS)
  const recoverSession = useAppStore(state => state.recoverSession)
  const reopenRetiredSession = useAppStore(state => state.reopenRetiredSession)
  const resumeNativeSession = useAppStore(state => state.resumeNativeSession)
  const [originalFilter, setOriginalFilter] = useState<'unchecked' | 'missing' | 'all'>('unchecked')
  const onlyNotFound = originalFilter === 'missing'
  const checkingLocations = open && originalFilter !== 'unchecked'
  const retained = useFocusHistorySources(open, config?.hosts.map(host => host.id), true, checkingLocations)
  const [openRecord, setOpenRecord] = useState<LocalInputTarget | null>(null)
  const reopenOperations = useRef(new Map<string, { source: SessionHistoryDescriptor; operationId: string }>())
  const [discoveryPaused, setDiscoveryPaused] = useState(false)
  const [discoveryRetry, setDiscoveryRetry] = useState(0)
  const nativeOperations = useRef<Record<string, { request: AgentLaunchInput; source: import('@agentmux/core').AgentNativeSessionCandidate; capabilities: import('@agentmux/core').AgentCapabilities; attempted: boolean }>>({})
  const presentationOwner = useRef(0)
  const settings = useContext(SettingsNavigation)
  const [preferredScope, setScope] = useState<'project' | 'global'>('project')
  const scope = workspace ? preferredScope : 'global'
  const inventories = useAppStore(state => open ? state.hostExecutorInventories : EMPTY_INVENTORIES)
  const discoverHostExecutors = useAppStore(state => state.discoverHostExecutors)
  const discoveryPlan = useMemo(() => launcherNativeDiscovery(config, workspace, scope, inventories), [config, workspace, scope, inventories])
  const { catalogs, discovery } = useLauncherNativeCatalogs(discoveryPlan.routes, open, discoveryPaused, discoveryRetry)
  const [executorFilter, setExecutorFilter] = useState('')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [reads, setReads] = useState<Record<string, RecapRead>>({})
  const [nativeReads, setNativeReads] = useState<Record<string, NativeRead>>({})
  const [recapRetry, setRecapRetry] = useState(0)
  const [busyAction, setBusyAction] = useState<LauncherResumeRow | 'open' | null>(null)
  const resuming = busyAction === 'open' ? null : busyAction?.candidate
  const [feedback, setFeedback] = useState<RecoveryFeedback | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const nativeLastMessageRef = useRef<HTMLElement>(null)
  const requestOwner = useRef(0)
  const nativeRequestOwner = useRef(0)
  const selectionOwner = useRef<string | undefined>(undefined)
  const selectionSourceOwner = useRef<string | undefined>(undefined)
  const listId = useId()
  const topics = useAppStore(state => scratchTopicsForConfig(state.config, state.scratchTopicSnapshots))
  const candidates = useMemo(() => launcherManagedCandidates(
    resuming && !('native' in resuming) && resuming.run ? [resuming, ...savedCandidates] : savedCandidates,
    facts.sessions, retained.sources), [savedCandidates, facts.sessions, retained.sources, resuming])
  const executorOptions = useMemo(() => {
    const labels = new Map(Object.entries(config?.executors ?? {}).map(([id, executor]) => [id, executor.label]))
    for (const candidate of candidates) if (!labels.has(candidate.executorId)) labels.set(candidate.executorId, candidate.executorId)
    for (const catalog of catalogs) {
      for (const entry of catalog.sessions) {
        const id = entry.managed?.executorId ?? catalog.executorId
        if (!labels.has(id)) labels.set(id, id)
      }
    }
    const labelCounts = new Map<string, number>()
    for (const label of labels.values()) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
    return [...labels].sort(([a, left], [b, right]) => left.localeCompare(right) || a.localeCompare(b))
      .map(([id, label]) => ({ id, label: labelCounts.get(label)! > 1 ? `${label} (${id})` : label }))
  }, [config, candidates, catalogs])
  const executorLabel = executorOptions.find(option => option.id === executorFilter)?.label ?? executorFilter
  const sourceRows = useMemo(() => open ? [
    ...launcherResumeRows({ topics, candidates: executorFilter ? candidates.filter(candidate => candidate.executorId === executorFilter) : candidates,
      config, workspace, timelines: facts.timelines,
      agentNames: facts.names, sessions: facts.sessions,
      nativeRecaps: Object.fromEntries(Object.entries(reads).map(([id, read]) => [id, read.recap])) }),
    ...launcherNativeResumeRows({ topics, catalogs, managed: candidates, retained: retained.sources, agentNames: facts.names, config, workspace, executorId: executorFilter }).map(row => {
      if (!('native' in row.candidate)) return row
      const read = nativeReads[launcherCandidateKey(row.candidate)]
      return read?.sourceKey === JSON.stringify([row.candidate.hostId, row.candidate.executorId, launcherNativeSourceKey(row.candidate.native.source)])
        ? { ...row, recap: read.recap } : row
    })
  ].sort((left, right) => resumeTimeRank(left) - resumeTimeRank(right) || (right.time.at ?? 0) - (left.time.at ?? 0) ||
    launcherCandidateIdentity(left.candidate).localeCompare(launcherCandidateIdentity(right.candidate)) ||
    launcherCandidateKey(left.candidate).localeCompare(launcherCandidateKey(right.candidate))) : EMPTY_ROWS,
  [open, candidates, catalogs, config, workspace, facts, reads, nativeReads, topics, executorFilter, retained.sources])
  const matchingSources = useMemo(() => onlyNotFound ? sourceRows.filter(originalSessionNotFound) : sourceRows, [onlyNotFound, sourceRows])
  const previews = useLauncherResumePreviews(open, list, matchingSources, selectedId, recapRetry, JSON.stringify([scope, query, executorFilter]))
  const rows = useMemo(() => matchingSources.map(row => row.recap ? row : { ...row, recap: previews[launcherPreviewKey(row)]?.recap ?? null }), [matchingSources, previews])
  const filtered = useMemo(() => filterLauncherResumeRows(rows, scope, query), [rows, scope, query])
  const idLabels = useMemo(() => {
    const sorted = rows.map(row => row.candidate).sort((a, b) => launcherCandidateIdentity(a) < launcherCandidateIdentity(b) ? -1 : launcherCandidateIdentity(a) > launcherCandidateIdentity(b) ? 1 : 0)
    return new Map(sorted.map((candidate, index) => {
      const id = launcherCandidateIdentity(candidate)
      const neighbors = sorted.slice(Math.max(0, index - 1), index + 2)
      return [id, launcherResumeShortId(id, neighbors)]
    }))
  }, [rows])
  const savedSelection = filtered.find(row => launcherCandidateKey(row.candidate) === selectedId) ?? filtered[0]
  const selectedKey = savedSelection ? launcherCandidateKey(savedSelection.candidate) : undefined
  const selectedSessionId = savedSelection && !('native' in savedSelection.candidate) ? savedSelection.candidate.agentSessionId : undefined
  const selectedHostId = savedSelection?.candidate.hostId
  const nativeCandidate = savedSelection && 'native' in savedSelection.candidate ? savedSelection.candidate : undefined
  const nativeSourceKey = nativeCandidate ? JSON.stringify([nativeCandidate.hostId, nativeCandidate.executorId, launcherNativeSourceKey(nativeCandidate.native.source)]) : undefined
  if (selectionOwner.current !== selectedKey || selectionSourceOwner.current !== nativeSourceKey) presentationOwner.current += 1
  selectionOwner.current = selectedKey
  selectionSourceOwner.current = nativeSourceKey
  const previousNativeOperation = selectedKey ? nativeOperations.current[selectedKey] : undefined
  const checkingOriginalRoute = Boolean(nativeCandidate && previousNativeOperation?.attempted &&
    previousNativeOperation.request.executorId !== nativeCandidate.executorId)
  const selectedSession = useAppStore(state => open && selectedSessionId && selectedHostId
    ? recoveryPresentation(state.sessions, selectedHostId, selectedSessionId) : undefined)
  const selectedControl = selectedSession?.control
  const presentationId = selectedSession?.id ?? selectedSessionId
  const selectedTimeline = useAppStore(state => open && presentationId ? state.timelines[presentationId] : undefined)
  const selectedName = useAppStore(state => open && presentationId ? state.agentNames[presentationId] : undefined)
  const { ownsDisplay, timeline: recapTimeline } = savedSelection && presentationId && !('native' in savedSelection.candidate)
    ? launcherDisplayFacts(savedSelection.candidate, selectedSession, selectedTimeline ?? facts.timelines[presentationId])
    : { ownsDisplay: false, timeline: undefined }
  const selected = useMemo(() => {
    if (!savedSelection || !presentationId || !selectedKey || 'native' in savedSelection.candidate) return savedSelection
    const [detail] = launcherResumeRows({ topics,
      candidates: [savedSelection.candidate], config, workspace,
      timelines: recapTimeline ? { [presentationId]: recapTimeline } : {},
      agentNames: !ownsDisplay ? {} : selectedName === undefined ? facts.names : { [presentationId]: selectedName },
      sessions: selectedSession ? [selectedSession] : facts.sessions,
      nativeRecaps: { [selectedKey]: reads[selectedKey]?.recap ?? previews[launcherPreviewKey(savedSelection)]?.recap }
    })
    return { ...detail!, time: savedSelection.time }
  }, [savedSelection, presentationId, selectedKey, config, workspace, recapTimeline, selectedName, selectedSession, ownsDisplay, facts, reads, previews, topics])
  const selectedRetirement = selected && 'retained' in selected.candidate && selected.candidate.retained?.state === 'retired'
    ? selected.candidate.retained : undefined
  // The selected row can disappear while its deletion receipt is still on screen.
  const recordTarget = openRecord ?? (selectedRetirement && { hostId: selectedRetirement.hostId, agentSessionId: selectedRetirement.agentSessionId })
  const missingOriginal = checkingLocations && selected && originalSessionNotFound(selected)
  function savedReopen(row: LauncherResumeRow) {
    const candidate = row.candidate
    if ('native' in candidate) return undefined
    const address = JSON.stringify([candidate.hostId, candidate.agentSessionId])
    const attempted = reopenOperations.current.get(address)
    const source = candidate.retained?.state === 'retired' ? candidate.retained : attempted?.source
    if (!source) return undefined
    return { address, source, operationId: attempted && retirementKey(attempted.source) === retirementKey(source)
      ? attempted.operationId : source.pendingReopen?.operationId }
  }
  const selectedReopen = selected ? savedReopen(selected) : undefined
  const conversationKey = nativeSourceKey ?? (selectedRetirement ? JSON.stringify([
    selectedRetirement.hostId, selectedRetirement.agentSessionId, selectedRetirement.retiredAt, selectedRetirement.history?.nativeHandle
  ]) : undefined)
  const checkingOriginalReopen = Boolean(selectedReopen && (selectedReopen.operationId || selectedReopen.source.pendingReopen))
  const selectedTimelineRecap = recapTimeline ? launcherTimelineRecap(projectConversationRecords({ agentSessionId: recapTimeline.agentSessionId,
    timeline: { ...recapTimeline, items: timelineSummaryItems(recapTimeline) ?? [] } })) : null
  const capturedRecap = useSessionTimelineObservation(presentationId ?? null, selectedControl, open && !conversationKey)
  const readingCapturedRecap = Boolean(selectedControl && !recapTimeline && capturedRecap.status !== 'unavailable')
  const projectCount = rows.filter(row => row.inProject).length
  const selectedHostConfigured = Boolean(config?.hosts.some(host => host.id === selectedHostId))
  const selectedNativeRead = selectedKey && nativeReads[selectedKey]?.sourceKey === conversationKey ? nativeReads[selectedKey] : undefined
  const selectedRead = selectedSessionId && selectedKey ? reads[selectedKey] : selectedNativeRead
  const recapError = capturedRecap.error ?? selectedRead?.error
  const selectedProviderLabel = selected ? agentProviderLabel(selected.candidate.providerId) : ''
  const discoveryErrors = [...discovery.errors, ...discoveryPlan.inventoryErrors]
  const discoveryUnconfirmed = retained.loading || retained.error || discovery.pending.length > 0 ||
    discoveryPaused || discoveryPlan.inventoryPending || discoveryErrors.length > 0
  const readConversation = useCallback(async (cursor?: string): Promise<import('@agentmux/core').AgentProviderSessionHistoryPage> => {
    const options = { ...(cursor === undefined ? {} : { cursor }), limit: 100 }
    if (selectedRetirement) {
      const reference = { hostId: selectedRetirement.hostId, agentSessionId: selectedRetirement.agentSessionId }
      const page = await api.sessions.historyPage(reference, options)
      const expected = selectedRetirement.history
      if (page.agentSessionId !== reference.agentSessionId || (expected &&
        (page.source.providerId !== expected.providerId ||
          expected.nativeHandle && page.source.nativeSessionId !== expected.nativeHandle.sessionId))) {
        throw new Error('Conversation details returned another saved Session.')
      }
      return page
    }
    if (!nativeCandidate) throw new Error('Select the original saved conversation before reading it.')
    const page = await api.sessions.nativeHistoryPage({ hostId: nativeCandidate.hostId, executorId: nativeCandidate.executorId,
      source: nativeCandidate.native.source, ...options })
    if (page.hostId !== nativeCandidate.hostId || page.executorId !== nativeCandidate.executorId ||
      launcherNativeSourceKey(page.nativeSource) !== launcherNativeSourceKey(nativeCandidate.native.source) ||
      page.source.providerId !== nativeCandidate.providerId || page.source.nativeSessionId !== nativeCandidate.nativeSessionId) {
      throw new Error('Conversation details returned another saved source.')
    }
    return page
  }, [conversationKey])
  const readNativeResource = useCallback(async (input: import('@agentmux/core').AgentSessionHistoryResourceRequest) => {
    if (selectedRetirement) return api.sessions.historyResource({
      hostId: selectedRetirement.hostId, agentSessionId: selectedRetirement.agentSessionId
    }, input)
    if (!nativeCandidate) throw new Error('Select the original saved conversation before reading its recorded content.')
    const result = await api.sessions.nativeHistoryResource({ hostId: nativeCandidate.hostId, executorId: nativeCandidate.executorId,
      nativeSource: nativeCandidate.native.source, ...input })
    if (result.hostId !== nativeCandidate.hostId || result.executorId !== nativeCandidate.executorId ||
      launcherNativeSourceKey(result.nativeSource) !== launcherNativeSourceKey(nativeCandidate.native.source)) {
      throw new Error('Recorded content returned another saved conversation source.')
    }
    return result
  }, [conversationKey])

  // Show the latest recorded speech on first read. Older-page reads keep the reader's position.
  useEffect(() => {
    if (!open || selectedNativeRead?.state !== 'ready') return
    const message = nativeLastMessageRef.current
    const detail = message?.closest<HTMLElement>('.launcher-resume__detail')
    const scroller = detail && detail.scrollHeight > detail.clientHeight ? detail : detail?.closest<HTMLElement>('.launcher-resume__body')
    if (scroller && message) scroller.scrollTop += message.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12
  }, [open, conversationKey, selectedNativeRead?.state])

  useEffect(() => {
    if (!open || discoveryPaused) return
    for (const host of discoveryPlan.remoteHosts) void discoverHostExecutors(host.id)
  }, [open, discoveryPlan.remoteKey, discoveryRetry, discoveryPaused, discoverHostExecutors])

  // Pin the first available choice. Later source completions cannot silently select
  // a newer conversation while its details are being read or Resume is in flight.
  useEffect(() => {
    if (open && selectedKey && !filtered.some(row => launcherCandidateKey(row.candidate) === selectedId)) setSelectedId(selectedKey)
  }, [open, selectedKey, selectedId])

  useEffect(() => {
    if (!open || !selectedKey || !conversationKey) return
    const key = selectedKey, sourceKey = conversationKey
    const owner = ++nativeRequestOwner.current
    let current = true
    setNativeReads(values => ({ ...values, [key]: { state: 'loading', recap: null, sourceKey } }))
    void Promise.resolve().then(() => readConversation()).then(page => {
      if (!current || nativeRequestOwner.current !== owner) return
      setNativeReads(values => ({ ...values, [key]: { state: 'ready', recap: launcherSavedNativeRecap(page), page, sourceKey } }))
    }).catch(error => {
      if (current && nativeRequestOwner.current === owner) setNativeReads(values => ({ ...values, [key]: { state: 'error', recap: null, error: presentError(error), sourceKey } }))
    })
    return () => { current = false }
  }, [open, selectedKey, readConversation, conversationKey, recapRetry])

  useEffect(() => {
    if (!open || !selectedKey || !selectedSessionId || !selectedHostId || selectedTimelineRecap || conversationKey) return
    if (reads[selectedKey]?.state === 'ready') return
    const owner = ++requestOwner.current
    let current = true
    setReads(values => ({ ...values, [selectedKey]: { state: 'loading', recap: null } }))
    const agentSessionId = selectedControl?.agentSessionId ?? selectedSessionId
    void api.sessions.historyPage({ hostId: selectedHostId, agentSessionId }, { limit: 100 }).then(page => {
      if (!current || owner !== requestOwner.current) return
      if (page.agentSessionId !== agentSessionId) throw new Error('Conversation read returned another Session identity.')
      const recap = launcherNativeRecap(page)
      setReads(values => ({ ...values, [selectedKey]: { state: 'ready', recap } }))
    }).catch(cause => {
      if (!current || owner !== requestOwner.current) return
      setReads(values => ({ ...values, [selectedKey]: { state: 'error', recap: null, error: presentError(cause) } }))
    })
    return () => { current = false }
  }, [open, selectedKey, selectedSessionId, selectedHostId, selectedControl?.agentSessionId, selectedTimelineRecap?.text, conversationKey, recapRetry])

  function changeOpen(value: boolean) {
    presentationOwner.current += 1
    setOpen(value)
    if (!value) setTakeover(null)
    if (value) {
      takeoverOpened.current = false
      setDiscoveryPaused(false)
      retained.refresh()
      const state = useAppStore.getState()
      const sessions = state.sessions.filter(session => session.kind === 'agent')
      const ids = new Set([...state.recoveryCandidates.map(candidate => candidate.agentSessionId), ...sessions.map(session => session.id)])
      setFacts({
        timelines: Object.fromEntries([...ids].flatMap(id => state.timelines[id] ? [[id, state.timelines[id]!]] : [])),
        // Retired native candidates arrive after discovery. Keep the existing name
        // snapshot available by original SID without subscribing to unrelated output.
        names: state.agentNames,
        sessions
      })
      setScope('project'); setExecutorFilter(''); setOriginalFilter('unchecked'); setOpenRecord(null); setQuery(''); setSelectedId(null); setFeedback(null)
    } else setFacts(EMPTY_FACTS)
  }

  function choose(id: string) { presentationOwner.current += 1; setSelectedId(id); setFeedback(null) }
  function changeScope(value: 'project' | 'global') { presentationOwner.current += 1; setDiscoveryPaused(false); setScope(value); setSelectedId(null); setFeedback(null) }
  function changeExecutor(value: string) { presentationOwner.current += 1; setExecutorFilter(value); setFeedback(null) }
  function changeQuery(value: string) { presentationOwner.current += 1; setQuery(value); setSelectedId(null); setFeedback(null) }

  async function readOlderNativeMessages() {
    const page = selectedNativeRead?.page, cursor = page?.nextCursor
    if (!selectedKey || !conversationKey || !page || !cursor || selectedNativeRead?.loadingMore) return
    const key = selectedKey, sourceKey = conversationKey, owner = nativeRequestOwner.current
    const current = () => nativeRequestOwner.current === owner && selectionOwner.current === key
    setNativeReads(values => {
      const { error: _error, ...previous } = values[key]!
      return { ...values, [key]: { ...previous, loadingMore: true } }
    })
    try {
      const older = await readConversation(cursor)
      if (!current()) return
      if (older.source.providerId !== page.source.providerId || older.source.nativeSessionId !== page.source.nativeSessionId) {
        throw new Error('The older messages belong to another saved conversation.')
      }
      const items = [...new Map([...older.items, ...page.items].map(item => [item.id, item])).values()]
      setNativeReads(values => ({ ...values, [key]: { ...values[key]!, page: { ...older, items }, loadingMore: false, sourceKey } }))
    } catch (error) {
      if (current()) setNativeReads(values => ({ ...values, [key]: { ...values[key]!, loadingMore: false, error: presentError(error) } }))
    }
  }

  async function resume(row: LauncherResumeRow) {
    if (busyAction || disabled) return
    const key = launcherCandidateKey(row.candidate)
    const id = launcherCandidateIdentity(row.candidate)
    const owner = presentationOwner.current
    const stillSelected = () => presentationOwner.current === owner && selectionOwner.current === key
    const fail = (text: string) => setFeedback({ id, name: row.name, outcome: 'failed', text })
    const unconfirmed = (text: string) => setFeedback({ id, name: row.name, outcome: 'unconfirmed', text })
    const retainedSource = 'retained' in row.candidate ? row.candidate.retained : undefined
    const reopen = savedReopen(row)
    setBusyAction(row); setFeedback(null)
    try {
      if (!row.workspace) {
        if (!useAppStore.getState().config?.hosts.some(host => host.id === row.candidate.hostId)) {
          fail('This Host is not configured. Add it in Settings to open this saved Session in its original project.')
          return
        }
        // Main commits and publishes config before returning. Reuse that owner; a later config.get
        // snapshot could overwrite a newer edit. The candidate's original execution address is exact.
        await api.workspaces.add({ hostId: row.candidate.hostId, path: row.candidate.workspacePath })
      }
      if ('native' in row.candidate) {
        if (!nativeOperations.current[key]) {
          // Only an unmanaged import creates a new SID. Managed conversations
          // keep their original recovery qualification without a new namespace.
          const inputEpoch = row.candidate.native.managed ? undefined : await api.sessions.readInputEpoch(row.candidate.hostId) ?? undefined
          if (!stillSelected()) return
          nativeOperations.current[key] ??= structuredClone({ request: {
            agentSessionId: mintObjectId(), createOperationId: mintObjectId(), hostId: row.candidate.hostId,
            executorId: row.candidate.executorId, workspacePath: row.candidate.workspacePath,
            ...(inputEpoch === undefined ? {} : { inputEpoch }), nativeResumeSource: row.candidate.native.source },
            source: row.candidate.native, capabilities: row.candidate.capabilities, attempted: false })
        }
        const operation = nativeOperations.current[key]!
        const retry = operation.attempted
        operation.attempted = true
        const recovered = await resumeNativeSession(operation.request, operation.source, operation.capabilities, stillSelected, retry)
        if (recovered && stillSelected()) changeOpen(false)
        else if (!recovered && stillSelected()) fail(useAppStore.getState().sessions.find(session => session.id === operation.source.managed?.agentSessionId)?.status.detail
          ?? 'Recovery did not confirm a current Session for the original conversation. Its saved history is kept; retry to check this same resume operation.')
        return
      }
      if (reopen) {
        const { source, address, operationId: original } = reopen
        if (source.retiredAt === undefined || source.pendingReopen && !original) {
          retained.refresh()
          unconfirmed('The saved Session and its history are kept. Check again to refresh its original record.')
          return
        }
        if (!stillSelected()) return
        const operationId = original ?? mintObjectId()
        reopenOperations.current.set(address, { source, operationId })
        const recovered = await reopenRetiredSession(source, operationId, original !== undefined, stillSelected)
        if (recovered) {
          reopenOperations.current.delete(address)
          retained.refresh()
          if (stillSelected()) changeOpen(false)
        } else if (stillSelected()) unconfirmed('Check original resume to read its receipt. This saved Session and its history are kept.')
        return
      }
      if (!row.candidate.run && retainedSource?.state === 'active') {
        if (!await useAppStore.getState().projectCurrentSavedSession(retainedSource, stillSelected)) return
      }
      const before = useAppStore.getState()
      const current = recoveryPresentation(before.sessions, row.candidate.hostId, id)
      if (current === null || current && current.workspacePath !== row.candidate.workspacePath) {
        fail('This display currently belongs to a different Host. The original Session and its history are kept.')
        return
      }
      // Core can report that this stable Session already owns a newer Run. Re-read that exact
      // identity instead of retrying the obsolete Run or starting a replacement Agent.
      if (current?.status.continuityConflict === 'session-run-changed') await before.refreshSession(current.id)
      const run = current?.control.run ?? row.candidate.run
      if (!run) {
        unconfirmed('The original Run is not confirmed. Refresh this saved Session to continue.')
        return
      }
      const recovered = await recoverSession(id, mintObjectId(), { stillCurrent: stillSelected,
        candidate: { hostId: row.candidate.hostId, agentSessionId: id, workspacePath: row.candidate.workspacePath, run } })
      if (recovered) {
        if (stillSelected()) changeOpen(false)
        else setFeedback({ id, name: row.name, outcome: 'restored', text: 'This saved Session was restored in its original project. Its current Run remains available.' })
        return
      }
      const state = useAppStore.getState()
      fail(recoveryPresentation(state.sessions, row.candidate.hostId, id)?.status.detail
        ?? 'Recovery did not confirm a current Run. The saved Session is kept; retry to check attachment or resume.')
    } catch (cause) {
      const notApplied = cause && typeof cause === 'object' && 'controlFailure' in cause &&
        (cause.controlFailure as { disposition?: string } | undefined)?.disposition === 'not_applied'
      if (reopen && reopenOperations.current.has(reopen.address)) {
        if (!notApplied) {
          unconfirmed(`${presentError(cause)}. Check original resume to read its receipt. This saved Session and its history are kept.`)
          return
        }
        reopenOperations.current.delete(reopen.address)
        retained.refresh()
      }
      if ('native' in row.candidate && notApplied) delete nativeOperations.current[key]
      fail(`${presentError(cause)}. The saved Session and its project are kept. Retry this same Session to check attachment or resume.`)
    } finally { setBusyAction(null) }
  }

  async function openCurrent(source: SessionHistoryDescriptor) {
    if (busyAction || !selectedKey || !selected) return
    const owner = presentationOwner.current, name = selected.name
    const stillSelected = () => presentationOwner.current === owner
    setBusyAction('open')
    try {
      const session = await useAppStore.getState().projectCurrentSavedSession(source, stillSelected)
      if (session && stillSelected()) {
        useAppStore.getState().selectSession(session.id)
        changeOpen(false)
      }
    } catch (error) {
      if (stillSelected()) setFeedback({ id: source.agentSessionId, name, outcome: 'unconfirmed',
        text: `${presentError(error)} The original resume receipt is still available to check.` })
    } finally { setBusyAction(null) }
  }

  function moveSelection(step: number) {
    if (!filtered.length) return
    const current = filtered.findIndex(row => launcherCandidateKey(row.candidate) === selectedKey)
    const next = filtered[(current + step + filtered.length) % filtered.length]!
    choose(launcherCandidateKey(next.candidate))
    document.getElementById(`${listId}-${launcherCandidateKey(next.candidate)}`)?.scrollIntoView?.({ block: 'nearest' })
  }

  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Trigger asChild>
      <Button type="button" className="launcher-resume-trigger" disabled={disabled}
        title={originalTarget ? "Resume a saved Session on its original Host and tool binding; the new Agent target does not change it" : "Choose a saved Session from this project or all projects"}>
        <ThemeActionResumeSessionIcon size={13} aria-hidden="true" /><span>{originalTarget ? 'Resume original' : 'Resume'}</span><ThemeNavigationDownIcon size={11} aria-hidden="true" />
      </Button>
    </Dialog.Trigger>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="dialog-scrim launcher-resume__scrim" />
      <Dialog.Content className="dialog-surface launcher-resume" aria-busy={busyAction !== null}
        onCloseAutoFocus={event => { if (takeoverOpened.current) { event.preventDefault(); takeoverOpened.current = false } }}
        onOpenAutoFocus={event => { event.preventDefault(); searchRef.current?.focus() }}>
        <header className="launcher-resume__header">
          <div><Dialog.Title>Resume a Session</Dialog.Title>
            <Dialog.Description>Pick up where you left off, in its original project.</Dialog.Description></div>
          <Dialog.Close className="icon-button" aria-label="Close resume picker"><ThemeActionCloseIcon size={15} /></Dialog.Close>
        </header>
        <div className="launcher-resume__controls">
          <div className="launcher-resume__filters">
            <div className="launcher-resume__scope" aria-label="Session scope">
              {workspace ? <button type="button" aria-pressed={scope === 'project'} onClick={() => changeScope('project')}>
                This project <span>{projectCount}</span>
              </button> : null}
              <button type="button" aria-pressed={scope === 'global'} onClick={() => changeScope('global')}>
                All projects <span>{rows.length}</span>
              </button>
            </div>
            <NativeSelect className="launcher-resume__executor" aria-label="Filter by Executor" title={executorLabel || 'All Executors'}
              value={executorFilter} onChange={event => changeExecutor(event.target.value)}>
              <option value="">All Executors</option>
              {executorFilter && !executorOptions.some(option => option.id === executorFilter) ? <option value={executorFilter}>{executorFilter}</option> : null}
              {executorOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
            </NativeSelect>
            <Button type="button" className="launcher-resume__original-filter" aria-pressed={onlyNotFound}
              title={originalFilterHint} onClick={() => {
                presentationOwner.current += 1
                // Leave an unsupported or incomplete checked read via the ordinary catalogue.
                setOriginalFilter(onlyNotFound ? retained.available ? 'all' : 'unchecked' : 'missing')
              }}>
              {checkingLocations && retained.loading ? <ThemeStatusLoadingIcon size={12} animation="spin" aria-label="Checking recorded locations" />
                : onlyNotFound ? <ThemeStatusSelectedIcon size={12} aria-hidden="true" /> : <FilterIcon size={12} aria-hidden="true" />}
              {originalFilterLabel}
            </Button>
          </div>
          <label className="launcher-resume__search"><ThemeActionSearchIcon size={14} aria-hidden="true" />
            <TextInput ref={searchRef} aria-label="Search saved Sessions" role="combobox" aria-expanded="true"
              aria-controls={listId} aria-activedescendant={selectedKey ? `${listId}-${selectedKey}` : undefined}
              placeholder="Search Agent, ID, project or known recap…" value={query} onChange={event => changeQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); moveSelection(event.key === 'ArrowDown' ? 1 : -1) }
                if (event.key === 'Enter' && selected) { event.preventDefault(); void resume(selected) }
              }} />
            {query ? <button type="button" className="icon-button" aria-label="Clear Session search" onClick={() => { changeQuery(''); searchRef.current?.focus() }}><ThemeActionClearIcon size={12} /></button> : null}
          </label>
          <IconButton type="button" aria-label="Refresh discovery" title="Refresh saved conversations"
            onClick={() => { if (checkingLocations) retained.refresh(); setDiscoveryPaused(false); setDiscoveryRetry(value => value + 1); setRecapRetry(value => value + 1) }}><ThemeActionRefreshIcon size={14} /></IconButton>
        </div>
        <div className="launcher-resume__body">
          <div className="launcher-resume__list" ref={setList} id={listId} role="listbox" aria-label="Saved Sessions">
            {filtered.map(savedRow => {
              const row = selected && launcherCandidateKey(selected.candidate) === launcherCandidateKey(savedRow.candidate) ? selected : savedRow
              const candidate = row.candidate
              const key = launcherCandidateKey(candidate)
              const identity = launcherCandidateIdentity(candidate)
              const preview = previews[launcherPreviewKey(row)]
              const active = selectedKey === key
              return <button type="button" role="option" aria-selected={active} className="launcher-resume__row"
                id={`${listId}-${key}`} data-resume-key={key} key={key} onClick={() => choose(key)}
                onKeyDown={event => {
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); moveSelection(event.key === 'ArrowDown' ? 1 : -1); searchRef.current?.focus() }
                }}>
                <span className="launcher-resume__row-head"><AgentAvatar label={row.name} providerId={candidate.providerId} size={18} />
                  <strong>{row.name}</strong><AgentWorkModeBadge source={'native' in candidate ? { hostId: candidate.hostId, workspacePath: candidate.workspacePath, resourceUnobserved: true } : candidate} hosts={config?.hosts} embedded />{active ? <ThemeStatusSelectedIcon size={12} aria-hidden="true" /> : null}
                  {row.time.at === null
                    ? <span className="launcher-resume__row-time">{row.time.label === 'Last active' ? 'Activity unknown' : 'Time unknown'}</span>
                    : <time className="launcher-resume__row-time" dateTime={new Date(row.time.at).toISOString()} title={`${row.time.label} · ${new Date(row.time.at).toLocaleString()}`}>{resumeTimePrefix[row.time.label]}{formatRelativeAge(Date.now() - row.time.at, ' ago')}</time>}</span>
                <span className="launcher-resume__row-recap" title={row.recap ? `${row.recap.source}: ${row.recap.displayText ?? row.recap.text}` : preview?.error}>
                  {checkingLocations && originalSessionNotFound(row) ? <strong className="launcher-resume__original-mark">{originalFilterLabel} · </strong> : null}
                  {row.recap ? <><span>{row.recap.source === 'Last assistant message' ? 'Reply' : row.recap.source === 'Last prompt' ? 'Input' : row.recap.source === 'Last reply observation' ? COLLECTED_REPLY_TITLE : 'Saved conversation excerpt'} · </span>{row.recap.displayText ?? row.recap.text}</>
                    : preview?.state === 'error' ? 'Preview could not be read'
                    : preview?.state === 'ready' ? 'No text on this page'
                    : preview?.state === 'loading' ? 'Reading preview…' : 'Preview not read yet'}
                </span>
                <span className="launcher-resume__row-meta"><span title={`${row.executorName} · ${row.projectName} · ${row.hostName}`}>
                  {row.executorName}{scope === 'global' ? ` · ${row.projectName} · ${row.hostName}` : ''}</span>
                  <code title={identity}>#{idLabels.get(identity)}</code><span className="launcher-resume__row-state">{row.stateLabel}</span></span>
              </button>
            })}
            {!filtered.length ? <div className="launcher-resume__empty"><ThemeObjectFolderOpenIcon size={23} aria-hidden="true" />
              <strong>{onlyNotFound ? retained.loading ? 'Checking recorded locations…' : 'No confirmed matches in this view'
                : discoveryUnconfirmed ? query || executorFilter ? 'No matches among listed Sessions' : 'Discovering saved conversations'
                : query || executorFilter ? 'No matching Sessions' : scope === 'project' ? 'No saved Sessions in this project' : 'No saved Sessions yet'}</strong>
              <p>{onlyNotFound ? originalFilterHint
                : discoveryUnconfirmed ? 'Some conversation sources are still unconfirmed. Completed sources appear here as they are read.'
                : query ? 'Try an Agent name, Session ID, project or a recap already available here.'
                  : executorFilter ? 'No saved Sessions match this Executor in the current scope.'
                    : scope === 'project' ? 'Switch to All projects to continue work elsewhere.' : 'Your saved Sessions will appear here.'}</p>
              {executorFilter ? <Button type="button" onClick={() => changeExecutor('')}>Show all Executors</Button> : null}
              {scope === 'project' ? <Button type="button" onClick={() => changeScope('global')}>Browse all projects <ThemeNavigationForwardIcon size={12} /></Button> : null}
            </div> : null}
          </div>
          {selected ? <section className="launcher-resume__detail" aria-label="Selected Session details">
            <div className="launcher-resume__detail-heading"><AgentAvatar label={selected.name} providerId={selected.candidate.providerId} size={24} />
              <div><strong>{selected.name}</strong><span>{selectedProviderLabel === selected.executorName ? selectedProviderLabel : `${selectedProviderLabel} · ${selected.executorName}`}</span></div></div>
            <LauncherResumeActions row={selected} disabled={busyAction !== null || disabled} {...(getTakeoverOrigin ? { onTakeOver: (row: LauncherResumeRow, trigger: HTMLButtonElement) => {
              try {
                const origin = getTakeoverOrigin()
                if (!origin) throw new Error('The Launcher location is still unconfirmed. Your saved conversation is kept; try Take over again.')
                setTakeover({ source: launcherTakeoverSource(row, origin), trigger })
              } catch (cause) { setFeedback({ id: launcherCandidateIdentity(row.candidate), name: row.name, outcome: 'failed', text: presentError(cause) }) }
            } } : {})} />
            {missingOriginal ? <div className="launcher-resume__state" role="status">
              <strong>{originalFilterLabel}</strong>
              <p>The original was missing at its recorded location. AgentMux kept this record.</p>
            </div> : null}
            {conversationKey ? <div className="launcher-resume__conversation"><h3>Conversation</h3>
              {selectedNativeRead?.state === 'loading' ? <p className="launcher-resume__muted"><ThemeStatusLoadingIcon size={12} animation="spin" /> Reading this saved conversation…</p> : null}
              {selectedNativeRead?.page ? <>
                <LauncherResumeConversation page={selectedNativeRead.page} sourceKey={conversationKey} workspacePath={selected.candidate.workspacePath}
                  readHistoryResource={readNativeResource} lastMessageRef={nativeLastMessageRef} />
                {selectedNativeRead.page.nextCursor ? <Button type="button" disabled={selectedNativeRead.loadingMore}
                  onClick={() => void readOlderNativeMessages()}>{selectedNativeRead.loadingMore ? 'Reading older messages…' : 'Read older messages'}</Button> : null}
              </> : null}
              {selectedNativeRead?.error ? <div className="launcher-resume__recap-notice" role="status"><span>Conversation could not be read: {selectedNativeRead.error}. Resume remains available.</span>
                <Button type="button" onClick={() => setRecapRetry(value => value + 1)}>Retry conversation</Button></div> : null}
            </div> : <div className="launcher-resume__recap"><h3>Recap</h3>
              {selected.recap ? <><p>{selected.recap.text}</p><small>{selected.recap.source} · {selected.recap.origin === 'native' ? 'Provider conversation' : 'Captured conversation'}</small></>
                : readingCapturedRecap || selectedRead?.state === 'loading' ? <p className="launcher-resume__muted"><ThemeStatusLoadingIcon size={12} animation="spin" /> Reading this Session’s recap…</p>
                  : <p className="launcher-resume__muted">No recap available. This Session has no readable conversation excerpt.</p>}
              {!selected.recap && !readingCapturedRecap && recapError ? <div className="launcher-resume__recap-notice" role="status">
                <span>Recap could not be read: {recapError}. Resume remains available.</span>
                <Button type="button" onClick={() => { if (capturedRecap.status === 'unavailable') capturedRecap.retry(); setRecapRetry(value => value + 1) }}>Retry recap</Button>
              </div> : null}
            </div>}
            <dl className="launcher-resume__facts">
              <div><dt>Project</dt><dd>{selected.projectName}{!selected.workspace ? <small>Project is not registered</small> : null}</dd></div>
              <div><dt>Directory</dt><dd className="launcher-resume__path" title={selected.candidate.workspacePath}>{displayPath(selected.candidate.workspacePath, selected.candidate.hostId)}</dd></div>
              <div><dt>Host</dt><dd>{selected.hostName}{selected.hostName !== selected.candidate.hostId ? <small>{selected.candidate.hostId}</small> : null}</dd></div>
              <div><dt>{'native' in selected.candidate ? 'Provider Session ID' : 'Session ID'}</dt><dd><code>{launcherCandidateIdentity(selected.candidate)}</code></dd></div>
              {!('native' in selected.candidate) && selected.candidate.nativeSessionId ? <div><dt>Provider Session ID</dt><dd><code>{selected.candidate.nativeSessionId}</code></dd></div> : null}
              <div><dt>{selected.time.label}</dt><dd><ThemeObjectScheduleIcon size={11} aria-hidden="true" />{selected.time.at === null ? 'Unknown'
                : <time dateTime={new Date(selected.time.at).toISOString()}>{new Date(selected.time.at).toLocaleString()}</time>}</dd></div>
            </dl>
            <div className="launcher-resume__state" role="status"><strong>{selected.stateLabel}</strong><p>{selected.stateDetail}</p></div>
            {!selectedHostConfigured ? <div className="launcher-resume__state" role="status"><strong>Host is not configured</strong><p>Configure this Session’s original Host to open its project.</p>
              {settings ? <Button type="button" onClick={() => { setOpen(false); settings.open('hosts') }}>Configure Host</Button> : null}</div> : null}
          </section> : null}
        </div>
        {discovery.pending.length || discoveryPaused || discoveryPlan.inventoryPending ? <div className="launcher-resume__discovery" role="status">
          <div><span>{discoveryPaused ? 'Discovery updates paused' : <><ThemeStatusLoadingIcon size={12} animation="spin" /> Reading saved conversations</>} · {discovery.total - discovery.pending.length}/{discovery.total} sources checked</span>
            <Button type="button" onClick={() => { if (discoveryPaused) { setDiscoveryPaused(false); setDiscoveryRetry(value => value + 1) } else setDiscoveryPaused(true) }}>
              {discoveryPaused ? 'Refresh discovery' : 'Pause updates'}</Button></div>
          {discoveryPlan.inventoryPending ? <p>Reading execution Host Executor lists…</p> : null}
          {discovery.pending.length ? <details><summary>{discovery.pending.length} {discovery.pending.length === 1 ? 'source' : 'sources'} still unconfirmed · Listed Sessions remain available</summary>
            <ul>{discovery.pending.map(route => <li key={route.scope}>{route.label}</li>)}</ul></details> : null}
        </div> : null}
        {discoveryErrors.length ? <div className="launcher-resume__feedback launcher-resume__catalog-notice" role="status">
          <details><summary><strong>{discoveryErrors.length} discovery {discoveryErrors.length === 1 ? 'notice' : 'notices'}</strong><span> · Listed Sessions remain available</span></summary>
            {discoveryErrors.map((error, index) => <p key={index}>{error}</p>)}
          </details><Button type="button" onClick={() => { setDiscoveryPaused(false); setDiscoveryRetry(value => value + 1) }}>Retry discovery</Button>
        </div> : null}
        {retained.error ? <div className="launcher-resume__feedback launcher-resume__catalog-notice" role="status">
          <details><summary>Saved Session catalogue is unconfirmed</summary><p>{retained.error}</p></details>
          <Button type="button" onClick={retained.refresh}>Retry saved Sessions</Button>
        </div> : null}
        {feedback ? <div className="launcher-resume__feedback" role="status"><strong>{feedback.outcome === 'restored' ? 'Session restored' : feedback.outcome === 'unconfirmed' ? 'Original resume unconfirmed' : 'Restoring this Session did not complete'} · {feedback.name}</strong><code>{feedback.id}</code><p>{feedback.text}</p></div> : null}
        <footer className="launcher-resume__footer"><span>{filtered.length} {filtered.length === 1 ? 'Session' : 'Sessions'}{workspace && scope === 'project' ? ` · ${workspace.name}` : ' · all projects'}</span>
          <div className="launcher-resume__footer-actions">
            {recordTarget ? <SessionRecordDetails key={JSON.stringify([recordTarget.hostId, recordTarget.agentSessionId])}
              target={recordTarget} onDeleted={retained.acceptDeletion} onOpenChange={next => setOpenRecord(next ? recordTarget : null)} /> : null}
            {selectedReopen?.operationId ? <Button type="button" disabled={busyAction !== null || disabled}
              onClick={() => void openCurrent(selectedReopen.source)}>{busyAction === 'open' ? 'Opening…' : 'Open current Session'}</Button> : null}
            <Button type="button" variant="primary" disabled={!selected || busyAction !== null || disabled}
              onClick={() => selected && void resume(selected)}>
              {resuming ? <ThemeStatusLoadingIcon size={13} animation="spin" /> : <ThemeActionResumeSessionIcon size={13} />}
              {resuming ? 'Restoring…' : checkingOriginalRoute || checkingOriginalReopen ? 'Check original resume' : selectedSession?.status.continuityConflict === 'session-run-changed' ? 'Open current Session' : selected && !selected.workspace && selectedHostConfigured ? 'Open project & resume' : 'Resume Session'}
            </Button>
          </div>
        </footer>
        {takeover ? <SessionTakeoverSurface source={takeover.source} active={open} returnTrigger={takeover.trigger}
          onClose={() => setTakeover(null)} onSubmitted={() => changeOpen(false)}
          onOpened={() => { takeoverOpened.current = true; changeOpen(false) }} /> : null}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}

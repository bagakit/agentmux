import { mobilePresentationIndex } from './mobile-agent-status'
import { mobileMemberSelection } from './mobile-member-target'
import { createPortal } from 'react-dom'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import type { MobileAgentCreateTarget } from './MobileAgentCreate'
import { MobileAvatarNoticeOutlet, MobileNotice, MobileNoticeScope } from '../notices/MobileNotice'
import { isNoteMarkdownPath } from '@agentmux/client-ui/note/note-format'
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { TextInput } from '@agentmux/client-ui/input'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { AgentMuxAgentSession, AgentMuxClientEvent, AgentMuxRpcResult } from '@agentmux/core'
import type { AgentMuxSpaceAddress } from '@agentmux/core/control'
import type { OpenHttpLink } from '@agentmux/client-ui/components/AgentMarkdown'
import { AgentAvatarFace } from '@agentmux/client-ui/components/AgentAvatarFace'
import '@agentmux/client-ui/styles/agent-avatar-face.css'
import { FocusStateMark } from '@agentmux/client-ui/components/FocusStateMark'
import { MobileIdentity, type MobileObjectIdentity } from './MobileIdentity'
import { deferMobileSurface } from './defer-mobile-surface'
import { useMobileDirectoryRuntime } from './use-mobile-attention-catalog'
import { agentLocationKey, mobileAgentLocations, type MobileAgentLocationChoice } from './mobile-agent-locations'
import type { MobileHome } from './home-preference'
import { MobileSpaceDirectory } from './MobileSpaceDirectory'
import { MobileDirectoryNotice } from './MobileDirectoryNotice'
import { MobileAgentRow, MobileAgentRowContent, sdkConversationTitle } from './MobileAgentRow'
import { MobileHeaderMenu } from './MobileHeaderMenu'
import type { MobileAgentPresentation } from './mobile-agent-status'
import { mobileNeedsYouReason, type MobileNeedsYouItem } from './needs-you'
import type { MobileFocusRequest } from '../conversation/use-mobile-interaction-controller'
import { MobileNeedsYouAnswer, MobileTicketVisibility } from './MobileNeedsYouAnswer'
import { MobileFocusSearch } from './MobileFocusSearch'
import { OfflineReadingScope, useOfflineReading } from '../recovery/offline-reading'
import { focusTitles, readFocusTitles } from './offline-focus'
import './focus-home.css'
import { useMobileWebCatalogObservation } from '../mobile-web/use-mobile-web-observation'
import './navigation.css'
import { MobileWorkfaceFrame, MobileWorkfacePane } from '../layout/MobileWorkfaceFrame'
import { workfacePanes } from '../layout/workface-presentation'

const MobileRegionContent = deferMobileSurface('空间内容', async () => ({ default: (await import('./MobileRegionContent')).MobileRegionContent }))
type Catalog = AgentMuxRpcResult<'space.ls'>['catalog']
type CatalogObservation = { client: AgentMuxHostedClient; runtimeId: string | undefined; presentation: true | 'status'; catalog: Catalog | null;
  focusRows: Catalog['agentPresentation']; focusConfirmed: boolean; titlesOnly?: boolean; issue: string; pending: boolean }
export type MobileSpatialContext = { spaceId: string | null; tabId: string | null; regionId: string | null }
export type MobileSpatialNavigationProps = { home: MobileHome; client: AgentMuxHostedClient | null; connected: boolean;
  wide?: boolean;
  /** A view of this same directory, without retargeting its Space/Mote context. */
  focusTarget?: HTMLElement | null; moteDirectoryTarget?: HTMLElement | null; focusVisible?: boolean;
  focusSelected?: { hostId: string; agentSessionId: string } | null;
  focusPreview?: Catalog | null; focusStatusPending?(): boolean; onFocusPreview?(client: AgentMuxHostedClient, catalog: Catalog): void;
  openFocusSession?(id: string, identity: MobileObjectIdentity, origin?: MobileFocusRequest, keyboardTrigger?: HTMLButtonElement): void;
  onOpenConnection?(trigger: HTMLButtonElement): void;
  recentMoteSpaceId?: string | null; onSelectMote?(spaceId: string): void; onOpenGroups?(trigger: HTMLButtonElement): void;
  openMainAgent?(id: string, identity: MobileObjectIdentity, hostId: string): void;
  visible?: boolean; sessions?: AgentMuxAgentSession[]; openSession(id: string, identity: MobileObjectIdentity): void; openProfile?(identity: MobileObjectIdentity): void;
  openHttpLink?: OpenHttpLink; initialContext?: MobileSpatialContext; onContextChange?(context: MobileSpatialContext): void;
  onCreateAgent?(target: MobileAgentCreateTarget): void; onBackChange?(back: (() => void) | null): void
  /** The shell's needs-you facts; presentation only. */
  needsYou?: readonly MobileNeedsYouItem[]; onAttentionRefresh?(): void; onPresentation?(client: AgentMuxHostedClient | null, rows: readonly MobileAgentPresentation[] | undefined, issue?: string | null): void }
type Region = Catalog['regions'][number]
/** A discovered SID is navigable even before the SDK has hydrated its metadata. */
type SessionReference = Pick<AgentMuxAgentSession, 'agentSessionId'> & Partial<Pick<AgentMuxAgentSession, 'providerId' | 'createdAt'>> & { hostId?: string | null; provisionalTitle?: string }
type ContentTarget = { key: string; spaceId: string; spaceName: string; tabName: string; tabId: string; zoneId: string | null; region: Region; zone?: Catalog['zones'][number] }
const EMPTY_CONTEXT: MobileSpatialContext = { spaceId: null, tabId: null, regionId: null }
const contentKey = (spaceId: string, zoneId: string | null, region: Region) => JSON.stringify([spaceId, zoneId, region.tabId, region.regionId, region.kind, region.browserId ?? null, region.file ?? null])

// Keep the committed lists and their DOM while the pane is hidden. A new owner
// cannot inherit the old rows. On reveal always render current facts and callbacks.
const FocusSessions = memo(function FocusSessions({ active, children }: {
  active: boolean; client: MobileSpatialNavigationProps['client']; runtimeId: string | undefined; children(): ReactNode
}) {
  return active ? children() : null
}, (previous, next) => !next.active && previous.client === next.client && previous.runtimeId === next.runtimeId)

// Project avatars must still stop their own observations when the list is retained.
const FocusVisibility = createContext(false)
function FocusProjectIdentity(props: ComponentProps<typeof MobileIdentity>) {
  return <MobileIdentity {...props} visible={useContext(FocusVisibility)} />
}

export const MobileSpatialNavigation = memo(function MobileSpatialNavigation({ home, wide = false, client, connected, sessions, openSession, openMainAgent, openProfile, openHttpLink, initialContext, onContextChange, onBackChange, onCreateAgent, recentMoteSpaceId, onSelectMote, onOpenGroups, needsYou = [], onAttentionRefresh, onPresentation, visible = true, focusTarget, moteDirectoryTarget, focusVisible, focusPreview, focusStatusPending, onFocusPreview, focusSelected, openFocusSession, onOpenConnection }: MobileSpatialNavigationProps) {
  const observeCatalog = useMobileWebCatalogObservation()
  const [catalogObservation, setCatalogObservation] = useState<CatalogObservation | null>(null)
  const directoryRuntime = useMobileDirectoryRuntime(client)
  const runtimeId = directoryRuntime()
  const observation = catalogObservation?.client === client && catalogObservation.runtimeId === runtimeId ? catalogObservation : null
  const issue = observation?.issue ?? ''
  const [query, setQuery] = useState('')
  const [focusQuery, setFocusQuery] = useState('')
  const focusActive = focusVisible ?? (visible && home === 'focus')
  // Keep each preview paired with the locations from that same read. A light
  // observation never confirms result ordering, recaps, or an empty directory.
  const presentation = focusActive ? true : 'status'
  const statusCatalog = focusPreview?.agentPresentation?.length ? focusPreview : observation?.focusConfirmed ? null : observation?.catalog
  const preview = focusActive && statusCatalog?.agentPresentation?.length &&
    (observation?.pending || !observation?.focusConfirmed) ? statusCatalog : null
  const catalog = preview ?? observation?.catalog ?? null
  const focusRows = preview?.agentPresentation ?? observation?.focusRows
  const previewPending = !!preview && connected && !issue && (observation?.presentation !== true || observation.pending)
  const focusConfirmed = !preview && connected && presentation === true && observation?.presentation === true && observation.focusConfirmed
  const contentVisible = visible && home !== 'focus'
  const wideSpace = wide && home === 'space'
  const focusVisited = useRef(focusActive), contentVisited = useRef(contentVisible)
  if (focusActive) focusVisited.current = true
  if (contentVisible) contentVisited.current = true
  const [spaceContext, setSpaceContext] = useState<MobileSpatialContext>(initialContext ?? EMPTY_CONTEXT)
  const [moteContext, setMoteContext] = useState<MobileSpatialContext>({ ...EMPTY_CONTEXT, spaceId: recentMoteSpaceId ?? null })
  useEffect(() => { if (recentMoteSpaceId) setMoteContext(value => value.spaceId === recentMoteSpaceId ? value : { ...EMPTY_CONTEXT, spaceId: recentMoteSpaceId }) }, [recentMoteSpaceId])
  const [visited, setVisited] = useState<ContentTarget[]>([])
  const [spaceSelectedKey, setSpaceSelectedKey] = useState<string | null>(null), [moteSelectedKey, setMoteSelectedKey] = useState<string | null>(null)
  const context = home === 'space' ? spaceContext : home === 'mote' ? moteContext : EMPTY_CONTEXT
  const panes = workfacePanes({ active: contentVisible, split: wideSpace, hasSelection: Boolean(context.regionId) })
  const catalogActive = panes.navigation.observed || panes.content.observed || focusActive
  const pending = connected && catalogActive && observation?.pending === true
  const selectedKey = home === 'space' ? spaceSelectedKey : home === 'mote' ? moteSelectedKey : null
  const setContext = useCallback((value: MobileSpatialContext | ((previous: MobileSpatialContext) => MobileSpatialContext)) => {
    if (home === 'mote') setMoteContext(value)
    else if (home === 'space') setSpaceContext(value)
  }, [home])
  const setSelectedKey = useCallback((value: string | null) => {
    if (home === 'mote') setMoteSelectedKey(value)
    else if (home === 'space') setSpaceSelectedKey(value)
  }, [home])
  const { spaceId } = context
  const [revision, refresh] = useState(0)
  const directorySource = useRef({ client, connected, visible, home, spaceId })
  directorySource.current = { client, connected, visible, home, spaceId }
  const focusRead = useRef<'titles' | 'status' | null>(null)
  const titlesOnly = observation?.titlesOnly === true && preview === observation.catalog
  focusRead.current = !focusRows?.length ? 'titles' : titlesOnly ? 'status' : null
  const directoryMounted = useRef(true)
  useEffect(() => { directoryMounted.current = true; return () => { directoryMounted.current = false } }, [])
  useEffect(() => {
    if (!client || !connected || !catalogActive) return
    let disposed = false, inFlight = false, request: AbortController | undefined
    let previewRequest: AbortController | undefined
    let previewTimer: ReturnType<typeof setTimeout> | undefined
    let awaitingAdmission = false
    const cancelPreview = () => {
      clearTimeout(previewTimer)
      awaitingAdmission = false
      previewRequest?.abort()
      previewRequest = undefined
    }
    const readPreview = async (sameConnection: ReturnType<AgentMuxHostedClient['captureControlConnection']> | undefined) => {
      if (disposed || !client.forwardRpc || !focusRead.current || document.visibilityState === 'hidden') return
      const controller = new AbortController()
      const current = () => !controller.signal.aborted && directorySource.current.client === client &&
        directoryRuntime() === runtimeId && sameConnection?.() !== false
      if (!current()) { awaitingAdmission = true; return }
      previewRequest = controller
      const preview = (catalog: Catalog, titlesOnly: boolean) => {
        setCatalogObservation(previous => previous?.client === client && previous.runtimeId === runtimeId
          ? { ...previous, catalog, titlesOnly, focusConfirmed: false } : previous)
      }
      if (focusRead.current === 'titles') try {
        const { catalog } = await client.forwardRpc('space.ls', { target: {}, presentation: 'titles' }, { signal: controller.signal })
        if (!current() || !focusRead.current) return
        // Names and original routes never publish an attention count or Run state.
        if (catalog.agentPresentation?.length) preview(catalog, true)
      } catch (error) {
        // Older readers reject the new selector at the Control boundary.
        if (!current() || (error as { code?: string } | null)?.code !== 'INVALID_CONTROL_REQUEST') return
      }
      if (focusStatusPending?.() || document.hidden) return
      try {
        const { catalog } = await client.forwardRpc('space.ls', { target: {}, presentation: 'status' }, { signal: controller.signal })
        if (!current() || !catalog.agentPresentation?.length) return
        preview(catalog, false)
        onFocusPreview?.(client, catalog)
      } catch { /* The original full read, named positions and SDK entries stay available. */ }
    }
    const read = async () => {
      if (disposed || inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      cancelPreview()
      // Only a usable full response (including []) supersedes the preview.
      // Bind the timer to this read's connection even if it fails before firing.
      const sameConnection = client.captureControlConnection?.()
      const startPreview = () => { void readPreview(sameConnection) }
      if (presentation === true && focusRead.current) previewTimer = setTimeout(startPreview, 120)
      const controller = new AbortController(); request = controller
      setCatalogObservation(previous => previous?.client === client && previous.runtimeId === runtimeId ? { ...previous, presentation, focusConfirmed: presentation === true && previous.presentation === true && previous.focusConfirmed, pending: true }
        : { client, runtimeId, presentation, catalog: null, focusRows: undefined, focusConfirmed: false, issue: '', pending: true })
      let observed: Catalog | null = null
      let readingCatalog = false
      try {
        if (!client.forwardRpc) throw new Error('空间目录暂不可读；已有会话仍可在 Focus 中访问。')
        readingCatalog = true
        const value = await client.forwardRpc('space.ls', { target: {}, presentation }, { signal: controller.signal })
        readingCatalog = false
        if (!disposed && directorySource.current.client === client && directoryRuntime() === runtimeId && sameConnection?.() !== false) {
          const missing = value.catalog.agentPresentation === undefined
          if (!missing) cancelPreview()
          const reasons = value.presentation?.unavailable.map(reason => `${reason.code}: ${reason.message}\n${reason.recovery}`).join('\n') ?? ''
          const readIssue = missing ? ['目录的呈现资料未返回；已有会话仍可打开。', reasons].filter(Boolean).join('\n') : reasons
          setCatalogObservation(previous => {
            const retained = previous?.client === client && previous.runtimeId === runtimeId ? previous : null
            // Missing rows cannot replace a usable Focus title with unrelated
            // route data. An explicit empty list still supersedes the preview.
            const keepPreview = presentation === true && missing && retained?.catalog?.agentPresentation?.length
            return { client, runtimeId, presentation, catalog: keepPreview ? retained.catalog : value.catalog,
              focusRows: presentation === true && !missing ? value.catalog.agentPresentation : retained?.focusRows,
              titlesOnly: !!(keepPreview && retained.titlesOnly), focusConfirmed: presentation === true && !missing, issue: readIssue, pending: false }
          })
          observed = value.catalog
          onPresentation?.(client, value.catalog.agentPresentation, missing ? readIssue : null)
        }
      } catch (error) {
        const code = (error as { code?: string } | null)?.code
        if (code === 'CONTROL_PERMISSION_DENIED' || code === 'AGENT_CAPABILITY_INVALID' || code === 'CONTROL_UNAUTHORIZED' || code === 'CONTROL_FORBIDDEN') cancelPreview()
        // A failed first handshake is useful. An error from a revoked owner is not.
        if (disposed || directorySource.current.client !== client || directoryRuntime() !== runtimeId || sameConnection?.('not-revoked') === false) return
        if (readingCatalog && !controller.signal.aborted) observeCatalog?.({ failure: error })
        const message = error instanceof Error ? error.message : '空间目录暂时读不到，可以刷新重试。'
        setCatalogObservation(previous => ({ client, runtimeId, presentation, catalog: previous?.client === client && previous.runtimeId === runtimeId ? previous.catalog : null,
          titlesOnly: previous?.client === client && previous.runtimeId === runtimeId && !!previous.titlesOnly,
          focusRows: previous?.client === client && previous.runtimeId === runtimeId ? previous.focusRows : undefined, focusConfirmed: false, issue: message, pending: false }))
        onPresentation?.(client, undefined, message)
      } finally { inFlight = false; if (request === controller) request = undefined }
      // First admission may itself take longer than the preview delay.
      if (awaitingAdmission && sameConnection?.()) startPreview()
      if (observed) observeCatalog?.(observed)
    }
    void read()
    const timer = setInterval(() => { void read() }, 10000)
    const foreground = () => { if (document.visibilityState === 'visible') void read() }
    document.addEventListener('visibilitychange', foreground)
    return () => { disposed = true; cancelPreview(); request?.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', foreground) }
  }, [client, runtimeId, directoryRuntime, connected, catalogActive, presentation, revision, observeCatalog, onPresentation, focusStatusPending, onFocusPreview])
  const answered = useCallback(() => {
    onAttentionRefresh?.()
    refresh(value => value + 1)
  }, [onAttentionRefresh])
  const retryDirectory = useCallback(() => {
    if (!client || !connected) return
    refresh(value => value + 1)
    if (client.sessionObservation().state !== 'ready') {
      // The same SDK owns directory retry and its visible diagnostic. Accurate
      // conversation reads keep their original control connection throughout.
      void client.connect().catch(() => {})
    }
  }, [client, connected])
  const previousHome = useRef(home), incoming = JSON.stringify(initialContext ?? null), previousIncoming = useRef(incoming)
  useEffect(() => {
    if (previousHome.current === home) return
    previousHome.current = home; setQuery('')
  }, [home])
  useEffect(() => {
    if (previousIncoming.current === incoming) return
    previousIncoming.current = incoming
    if (initialContext && JSON.stringify(spaceContext) !== incoming) { setSpaceContext(initialContext); setSpaceSelectedKey(null) }
  }, [incoming, initialContext, spaceContext])
  useEffect(() => { onContextChange?.(spaceContext) }, [spaceContext, onContextChange])
  const backToDirectory = useCallback(() => { setContext(EMPTY_CONTEXT); setSelectedKey(null) }, [setContext, setSelectedKey])
  const backToSpace = useCallback(() => { setContext(value => ({ spaceId: value.spaceId, tabId: null, regionId: null })); setSelectedKey(null) }, [setContext, setSelectedKey])
  const activeBack = spaceId && context.regionId ? backToSpace : home === 'space' && spaceId ? backToDirectory : null
  useLayoutEffect(() => {
    if (!contentVisible || !onBackChange) return
    onBackChange(activeBack)
    return () => onBackChange(null)
  }, [contentVisible, onBackChange, activeBack])
  const [metadataRevision, refreshMetadata] = useState(0)
  const missingMetadata = useMemo(() => catalog?.agentPresentation === undefined ? null : new Set(catalog.agentPresentation.filter(row => !row.providerId).map(row => row.agentSessionId)), [catalog])
  const metadataScope = missingMetadata === null ? '*' : JSON.stringify([...missingMetadata])
  const needsMetadataDirectory = focusActive && (missingMetadata === null || missingMetadata.size > 0) && sessions === undefined
  const metadataEpoch = useRef(0)
  // Keep the subscription across tab changes. Its current consumer decides
  // whether a matching SDK event needs a paint now or a read on return.
  const observeMetadata = useRef<(event: AgentMuxClientEvent) => void>(null)
  const updateMetadata = (event: AgentMuxClientEvent) => {
    if (event.type === 'session-observation-state') {
      metadataEpoch.current += 1
      if (needsMetadataDirectory) refreshMetadata(value => value + 1)
      return
    }
    if (event.type === 'agent-session' && titlesOnly) {
      // Running Sessions publish frequently. A title only consumes identity
      // and creation time, so a status-only event needs no directory clone.
      const next = event.session, previous = sessionById.get(next.agentSessionId)
      if (previous && previous.hostId === next.hostId && previous.providerId === next.providerId &&
          previous.createdAt === next.createdAt && previous.run.runId === next.run.runId) return
    }
    if (event.type === 'agent-session' && (missingMetadata === null || missingMetadata.has(event.session.agentSessionId)) ||
      event.type === 'run-removed' && (!event.agentSessionId || missingMetadata === null || missingMetadata.has(event.agentSessionId)) || event.type === 'connection-state') {
      metadataEpoch.current += 1
      if (needsMetadataDirectory) refreshMetadata(value => value + 1)
    }
  }
  useLayoutEffect(() => { observeMetadata.current = updateMetadata })
  useEffect(() => {
    if (!client || sessions !== undefined) return
    const unsubscribe = client.onEvent(event => observeMetadata.current?.(event))
    // A ready publication can occur between the first render and subscription.
    metadataEpoch.current += 1
    refreshMetadata(value => value + 1)
    return unsubscribe
  }, [client, runtimeId, sessions])
  const retainedMetadata = useRef<{ client: typeof client; runtimeId: string | undefined; epoch: number; scope: string; revision: number; value: { sessions: AgentMuxAgentSession[]; issue: string; pending: boolean } } | null>(null)
  const metadata = useMemo(() => {
    if (sessions !== undefined) return { sessions, issue: '', pending: false }
    const previous = retainedMetadata.current && retainedMetadata.current.client === client && retainedMetadata.current.runtimeId === runtimeId ? retainedMetadata.current.value : { sessions: [], issue: '', pending: false }
    if (!needsMetadataDirectory) return { ...previous, issue: '', pending: false }
    if (retainedMetadata.current && retainedMetadata.current.client === client && retainedMetadata.current.runtimeId === runtimeId && retainedMetadata.current.epoch === metadataEpoch.current && retainedMetadata.current.scope === metadataScope && retainedMetadata.current.revision === revision) return previous
    let value
    const observation = client?.sessionObservation()
    if (observation && !observation.hasSnapshot) value = { sessions: previous.sessions,
      pending: observation.state === 'unconfirmed',
      issue: observation.state === 'unavailable' ? observation.diagnostic?.message ?? '会话目录暂时读不到，可以刷新重试。' : '' }
    else try { value = { sessions: client?.agentSessions() ?? [], pending: false,
      issue: observation?.state === 'unavailable' ? observation.diagnostic?.message ?? '会话目录暂时读不到，可以刷新重试。' : '' } }
    catch { value = { sessions: previous.sessions, pending: false, issue: '会话目录暂时读不到，可以刷新重试。' } }
    retainedMetadata.current = { client, runtimeId, epoch: metadataEpoch.current, scope: metadataScope, revision, value }
    return value
  }, [client, runtimeId, sessions, needsMetadataDirectory, metadataRevision, metadataScope, revision])
  const sessionById = useMemo(() => new Map(metadata.sessions.map(session => [session.agentSessionId, session])), [metadata.sessions])
  const spaces = catalog?.spaces ?? []
  const directory = useMemo(() => {
    const rows = mobilePresentationIndex(catalog?.agentPresentation, catalog?.regions)
    const owners = new Map<string, Catalog['spaces'][number]>()
    const motes = new Map<string, NonNullable<Catalog['motePresentation']>[number]>()
    const appearances = new Map<string, NonNullable<Catalog['appearance']>[number]>()
    const zonesByOwner = new Map<string, Set<string>>()
    const ownersByZone = new Map<string, Set<string>>()
    const zonesById = new Map<string, Catalog['zones']>()
    const tabsByZone = new Map<string, Catalog['tabs']>()
    const tabsByOwner = new Map<string, Catalog['tabs']>()
    const tabsById = new Map<string, Catalog['tabs'][number]>()
    const regionsByTab = new Map<string, Region[]>()
    const regionsByPosition = new Map<string, Region[]>()
    const regionsBySession = new Map<string, Region[]>()
    const locationIndex = mobileAgentLocations(catalog)
    const occurrences = new Map<string, AgentMuxSpaceAddress[]>()
    for (const owner of catalog?.spaces ?? []) if (!owners.has(owner.spaceId)) owners.set(owner.spaceId, owner)
    for (const mote of catalog?.motePresentation ?? []) if (!motes.has(mote.spaceId)) motes.set(mote.spaceId, mote)
    for (const appearance of catalog?.appearance ?? []) if (!appearances.has(appearance.spaceId)) appearances.set(appearance.spaceId, appearance)
    for (const zone of catalog?.zones ?? []) {
      const zones = zonesById.get(zone.zoneId) ?? []
      zones.push(zone); zonesById.set(zone.zoneId, zones)
    }
    for (const binding of catalog?.bindings ?? []) {
      const zones = zonesByOwner.get(binding.spaceId) ?? new Set<string>(); zones.add(binding.zoneId); zonesByOwner.set(binding.spaceId, zones)
      const spaces = ownersByZone.get(binding.zoneId) ?? new Set<string>(); spaces.add(binding.spaceId); ownersByZone.set(binding.zoneId, spaces)
    }
    for (const tab of catalog?.tabs ?? []) {
      if (!tabsById.has(tab.tabId)) tabsById.set(tab.tabId, tab)
      if (tab.zoneId === null) continue
      const tabs = tabsByZone.get(tab.zoneId) ?? []
      tabs.push(tab); tabsByZone.set(tab.zoneId, tabs)
      for (const owner of ownersByZone.get(tab.zoneId) ?? []) {
        const values = tabsByOwner.get(owner) ?? []; values.push(tab); tabsByOwner.set(owner, values)
      }
    }
    for (const region of catalog?.regions ?? []) {
      const key = JSON.stringify([region.tabId, region.regionId]), matches = regionsByPosition.get(key) ?? []
      matches.push(region); regionsByPosition.set(key, matches)
      if (region.agentSessionId) {
        const members = regionsBySession.get(region.agentSessionId) ?? []
        members.push(region); regionsBySession.set(region.agentSessionId, members)
      }
      const values = regionsByTab.get(region.tabId) ?? []; values.push(region); regionsByTab.set(region.tabId, values)
    }
    for (const location of catalog?.locations ?? []) {
      const key = JSON.stringify([location.spaceId, location.tabId, location.regionId]), addresses = occurrences.get(key) ?? []
      addresses.push(location); occurrences.set(key, addresses)
    }
    const issues = (catalog?.spaces ?? []).flatMap(owner => {
      const tabIssues = owner.kind === 'mote' ? (tabsByOwner.get(owner.spaceId) ?? []).map(tab => tab.issue) : []
      return [...new Set([owner.issue, motes.get(owner.spaceId)?.issue, appearances.get(owner.spaceId)?.issue, ...tabIssues].filter((value): value is string => Boolean(value)))].map(message => ({ source: owner.name, message, kind: owner.kind }))
    })
    return { rows, owners, motes, appearances, zonesByOwner, ownersByZone, zonesById, tabsByZone, tabsByOwner, tabsById,
      regionsByTab, regionsByPosition, regionsBySession, locationIndex, occurrences, issues }
  }, [catalog])
  const focusRowById = useMemo(() => !focusActive || focusRows === catalog?.agentPresentation ? directory.rows
    : mobilePresentationIndex(focusRows, catalog?.regions), [focusActive, focusRows, catalog, directory])
  const readingScope = useContext(OfflineReadingScope)
  const confirmedTitles = useMemo(() => {
    if (!readingScope || !focusConfirmed || !focusRows || !catalog) return
    return focusTitles(focusRows, row => !mobileMemberSelection(client, catalog, row.agentSessionId, undefined,
      row.hostId ?? undefined, sessionById.get(row.agentSessionId), directory))
  }, [readingScope, focusConfirmed, focusRows, client, catalog, sessionById, directory])
  const savedTitles = useOfflineReading('focus', 'directory', confirmedTitles, focusActive)
  // Never feed device titles into the directory, SDK, pending tickets or search
  // targets. Any current list (including a confirmed []) supersedes this view.
  const offlineTitles = useMemo(() => focusRows === undefined && !metadata.sessions.length
    ? readFocusTitles(savedTitles) : [], [focusRows, metadata.sessions.length, savedTitles])
  const reference = (id: string, hostId: string | null | undefined): SessionReference => {
    const candidate = sessionById.get(id), row = directory.rows.get(id, hostId)
    const known = hostId === undefined || candidate?.hostId === hostId ? candidate : undefined
    if (sessions !== undefined && known) return known
    if (row?.providerId) return { agentSessionId: id, providerId: row.providerId, ...(row.hostId !== undefined ? { hostId: row.hostId } : {}) }
    if (known) return known
    return { agentSessionId: id, ...(hostId !== undefined ? { hostId } : {}) }
  }
  const matchingSpaces = spaces.filter(item => item.spaceId === spaceId)
  const space = matchingSpaces.length === 1 ? matchingSpaces[0] : undefined
  const search = focusQuery.trim().toLocaleLowerCase()
  const locationGroup = (id: string, hostId?: string | null) => {
    const groups = directory.locationIndex.bySession.get(id) ?? []
    if (hostId === null) return directory.locationIndex.byAgent.get(agentLocationKey(null, id))
    return hostId ? directory.locationIndex.byAgent.get(agentLocationKey(hostId, id)) ??
      (groups.some(group => group.hostId === null) ? undefined : { hostId, agentSessionId: id, addresses: [], summary: { state: 'confirmed' as const, count: 0 } }) : groups.length === 1 ? groups[0] : undefined
  }
  const locations = (id: string, hostId?: string | null) => locationGroup(id, hostId === undefined ? sessionById.get(id)?.hostId ?? directory.rows.get(id)?.hostId : hostId)?.addresses ?? []
  const moteIdentity = (owner: Catalog['spaces'][number]): NonNullable<MobileObjectIdentity['mote']> => {
    const facts = directory.motes.get(owner.spaceId)
    const main = facts?.quickMode.status === 'saved' ? facts.quickMode.defaults.conversation : undefined
    return { spaceId: owner.spaceId, name: owner.name, facts,
      conversationName: main ? directory.rows.get(main.sessionId, main.hostId)?.name : undefined,
      appearance: directory.appearances.get(owner.spaceId) }
  }
  const spaceIdentity = (owner: Catalog['spaces'][number]): MobileObjectIdentity => ({ name: owner.name, project: owner.name,
    ...(owner.kind === 'mote' ? { mote: moteIdentity(owner) } : {}) })
  const identity = (session: SessionReference, occurrence?: AgentMuxSpaceAddress | null, row = directory.rows.get(session.agentSessionId, session.hostId), choice?: MobileAgentLocationChoice): MobileObjectIdentity => {
    const candidates = locations(session.agentSessionId, row?.hostId ?? session.hostId)
    const context = choice?.place ?? (occurrence === null ? undefined : occurrence ?? (candidates.length === 1 ? candidates[0] : undefined))
    const owner = context?.spaceId ? directory.owners.get(context.spaceId) : undefined
    const member = choice ? choice.member : catalog ? mobileMemberSelection(client, catalog, session.agentSessionId, context,
      row?.hostId ?? session.hostId ?? undefined, sessionById.get(session.agentSessionId), directory) : undefined
    return { name: row?.name ?? '名称未确认', project: row?.project ?? owner?.name ?? '项目未确认',
      ...(!row && session.provisionalTitle ? { provisionalTitle: session.provisionalTitle } : {}),
      ...(context ? { context } : {}), ...(member ? { member } : {}), ...(owner?.kind === 'mote' ? { mote: moteIdentity(owner) } : {}) }
  }
  const sessionRow = (session: SessionReference, key = session.agentSessionId, context?: AgentMuxSpaceAddress | null, tabName?: string | null, places?: AgentMuxSpaceAddress[], hostId?: string | null, focus = false) => {
    const row = (focus ? focusRowById : directory.rows).get(session.agentSessionId, hostId === undefined ? session.hostId : hostId), object = identity(session, context, row)
    const execution = directory.locationIndex.bySession.get(session.agentSessionId)
    const executionHost = hostId === undefined ? row?.hostId ?? session.hostId ?? (execution?.length === 1 ? execution[0]!.hostId : null) : hostId
    const group = locationGroup(session.agentSessionId, executionHost)
    const isCurrent = focus && focusSelected?.agentSessionId === session.agentSessionId && focusSelected.hostId === executionHost
    const providerId = row?.providerId || session.providerId
    const currentScope = () => { const current = directorySource.current; return directoryMounted.current && current.client === client && current.connected && current.home === home && current.spaceId === spaceId }
    const refreshStatus = () => { if (!currentScope()) return false; refresh(count => count + 1) }
    // The shell owns the Hosted pending-interaction read; rows only consume its result.
    const attention = mobileNeedsYouReason(row)
    const title = object.provisionalTitle ?? (row ? object.name : tabName || object.name)
    return <li key={key} className="mobile-agent-row" data-current={isCurrent || undefined} {...(attention ? { 'data-needs-you': attention === 'error' ? 'error' : 'waiting' } : {})}
      {...(row?.group === 'results' ? { 'data-unread': '' } : {})}><MobileAgentRow agentSessionId={session.agentSessionId} identity={object} presentation={row} refreshStatus={refreshStatus} selected={isCurrent} location={{ catalog, group, current: currentScope, onChoose: choice => (focus ? openFocusSession ?? openSession : openSession)(session.agentSessionId, identity(session, undefined, row, choice)) }} onOpen={trigger => {
        if (focus && openFocusSession) openFocusSession(session.agentSessionId, object, undefined, trigger)
        else openSession(session.agentSessionId, object)
      }}>
      <MobileAgentRowContent title={title} presentation={row} providerId={providerId} detail={tabName && tabName !== title ? tabName : undefined}
        availableSession={focus && !row ? session : undefined} />
    </MobileAgentRow></li>
  }
  const rows = focusRows ?? []
  const projectRows = useMemo(() => {
    const groups = new Map<string, { project: NonNullable<Catalog['agentPresentation']>[number]['projectGroup']; values: SessionReference[] }>()
    if (!focusActive) return groups
    for (const row of focusRows ?? []) {
      const key = row.projectGroup?.key ?? 'unconfirmed-projects'
      let entry = groups.get(key)
      if (!entry) { entry = { project: row.projectGroup, values: [] }; groups.set(key, entry) }
      const sdk = !row.providerId ? sessionById.get(row.agentSessionId) : undefined
      const providerId = sdk && focusRowById.get(sdk.agentSessionId, sdk.hostId) === row ? sdk.providerId : row.providerId
      entry.values.push({ agentSessionId: row.agentSessionId, providerId, ...(row.hostId !== undefined ? { hostId: row.hostId } : {}) })
    }
    return groups
  }, [focusActive, focusRows, focusRowById, sessionById])
  const presentationIssues = directory.issues.filter(owner => home === 'mote' ? owner.kind === 'mote' : home === 'space' ? owner.kind !== 'mote' : true)
  const tabs = directory.tabsByOwner.get(spaceId ?? '') ?? []
  const openContent = (owner: Catalog['spaces'][number], tab: Catalog['tabs'][number], region: Region) => {
    const key = contentKey(owner.spaceId, tab.zoneId, region), zones = tab.zoneId === null ? [] : directory.zonesById.get(tab.zoneId) ?? []
    setVisited(values => values.some(value => value.key === key) ? values : [...values, { key, spaceId: owner.spaceId, spaceName: owner.name,
      tabId: tab.tabId, tabName: tab.name || '标签', zoneId: tab.zoneId, region: { ...region, ...(region.file ? { file: { ...region.file } } : {}) },
      ...(zones.length === 1 ? { zone: { ...zones[0]! } } : {}) }])
    setSelectedKey(key); setContext({ spaceId: owner.spaceId, tabId: tab.tabId, regionId: region.regionId })
  }
  useEffect(() => {
    if (!contentVisible || selectedKey || !space || !context.tabId || !context.regionId) return
    const matchingTabs = tabs.filter(tab => tab.tabId === context.tabId && tab.regionIds.includes(context.regionId!))
    const regions = directory.regionsByPosition.get(JSON.stringify([context.tabId, context.regionId])) ?? []
    if (matchingTabs.length === 1 && regions.length === 1 && ['file', 'browser'].includes(regions[0]!.kind)) openContent(space, matchingTabs[0]!, regions[0]!)
  }, [catalog, context.spaceId, context.tabId, context.regionId, selectedKey, contentVisible, home])
  const selected = visited.find(value => value.key === selectedKey)
  const current = selected && directory.regionsByPosition.get(JSON.stringify([context.tabId, context.regionId]))?.[0]
  const currentZone = selected?.zoneId ? directory.zonesById.get(selected.zoneId)?.[0] : undefined
  const selectionChanged = Boolean(selected && (!space || !current || contentKey(selected.spaceId, selected.zoneId, current) !== selected.key
    || !tabs.some(tab => tab.tabId === selected.tabId && tab.zoneId === selected.zoneId && tab.regionIds.includes(selected.region.regionId))
    || selected.zone && (!currentZone || currentZone.hostId !== selected.zone.hostId || currentZone.workspaceId !== selected.zone.workspaceId || currentZone.directoryPath !== selected.zone.directoryPath)))
  const mainAction = (owner: Catalog['spaces'][number]) => {
    const facts = directory.motes.get(owner.spaceId)
    const main = facts?.quickMode.status === 'saved' ? facts.quickMode.defaults.conversation : undefined
    const configure = () => openProfile?.(spaceIdentity(owner))
    return <button type="button" className="mobile-mote-quick-open" aria-label={`${main ? '继续主对话' : facts?.quickMode.status === 'unconfirmed' ? '核对主 Agent' : '设置主 Agent'} · ${owner.name}`}
      onClick={() => {
        if (!main) { configure(); return }
        const places = facts?.conversation ? directory.occurrences.get(JSON.stringify([owner.spaceId, main.tabId, main.regionId]))?.filter(place =>
          place.displayWorkspaceId === main.displayWorkspaceId && place.groupId === main.groupId && place.tabId === main.tabId && place.regionId === main.regionId) ?? [] : []
        const session = reference(main.sessionId, main.hostId)
        const object = { ...identity(session, places.length === 1 ? places[0] : null), project: owner.name, mote: moteIdentity(owner) }
        if (openMainAgent) openMainAgent(main.sessionId, object, main.hostId)
        else openSession(main.sessionId, object)
      }}><SemanticIcon name="object.conversation" size={16} /><span>主 Agent</span></button>
  }
  const renderSpaceContents = (owner: Catalog['spaces'][number]) => {
    const ownerZones = directory.zonesByOwner.get(owner.spaceId) ?? new Set<string>()
    const ownerTabs = directory.tabsByOwner.get(owner.spaceId) ?? []
    if (owner.kind === 'mote') {
      const facts = directory.motes.get(owner.spaceId)
      const members = new Map<string, { session: SessionReference; hostId: string | null; places: AgentMuxSpaceAddress[] }>()
      let unconfirmedAgent = false
      for (const tab of ownerTabs) {
        const regionIds = new Set(tab.regionIds)
        for (const region of directory.regionsByTab.get(tab.tabId) ?? []) {
          if (region.kind !== 'agent' || !regionIds.has(region.regionId)) continue
          if (!region.agentSessionId) { unconfirmedAgent = true; continue }
          const id = region.agentSessionId, key = agentLocationKey(region.execution?.hostId ?? null, id), member = members.get(key) ?? { session: reference(id, region.execution?.hostId ?? null), hostId: region.execution?.hostId ?? null, places: [] }
          member.places.push(...directory.occurrences.get(JSON.stringify([owner.spaceId, region.tabId, region.regionId])) ?? [])
          members.set(key, member)
        }
      }
      return <div className="mobile-mote-contents">
        <div className="mobile-mote-agents-heading"><h3>Agents</h3>{onCreateAgent && <IconButton className="mobile-icon-button" aria-label={`在 ${owner.name} 新建 Agent`} onClick={() => onCreateAgent({ spaceId: owner.spaceId, ...(facts?.content && ownerZones.has(facts.content.zoneId) ? { zoneId: facts.content.zoneId } : {}) })}><SemanticIcon name="action.create-agent" size={16} /></IconButton>}</div>
        <ul className="mobile-session-list mobile-mote-agents" aria-label={`${owner.name} 的 Agents`}>{[...members].map(([id, member]) => sessionRow(member.session, id, member.places.length === 1 ? member.places[0] : null, undefined, member.places, member.hostId))}</ul>
        {!members.size && <p className="mobile-spatial-empty">{unconfirmedAgent ? 'Agent 绑定还没确认，主 Agent 入口仍可使用。' : '尚无已绑定 Agent；可从主 Agent 入口设置，或明确新建。'}</p>}
        {facts?.issue && <MobileNotice identity={[owner.spaceId,facts.issue]} className="mobile-spatial-notice" role="status">{facts.issue}</MobileNotice>}
      </div>
    }
    return <>
      {[...ownerZones].map(zoneId => <section className="mobile-spatial-zone" key={zoneId} data-zone-id={zoneId}>
        {directory.zonesById.get(zoneId)?.[0]?.kind === 'worktree' && <h3 className="mobile-spatial-zone-name">{directory.zonesById.get(zoneId)?.[0]?.branch ?? 'Worktree'}</h3>}
        {directory.tabsByZone.get(zoneId)?.map(tab => {
          const singleMatches = tab.regionIds.length === 1 ? directory.regionsByPosition.get(JSON.stringify([tab.tabId, tab.regionIds[0]])) ?? [] : []
          const sole = singleMatches.length === 1 ? singleMatches[0] : undefined
          const repeatedName = sole?.agentSessionId || sole?.kind === 'file' && tab.name === sole.file?.path.split('/').at(-1)
          const heading = sole ? !repeatedName && tab.name || null : tab.name || (tab.regionIds.length > 1 ? '多个工作面' : '内容待确认')
          return <section className="mobile-spatial-tab" key={tab.tabId}>{heading && <h3>{heading}</h3>}
        <ul className="mobile-session-list">{tab.regionIds.map(id => {
          const matches = directory.regionsByPosition.get(JSON.stringify([tab.tabId, id])) ?? []
          return matches.length === 1 ? matches[0] : undefined
        }).filter(region => region !== undefined).map(region => {
          const session = region.agentSessionId ? reference(region.agentSessionId, region.execution?.hostId ?? null) : undefined
          const occurrences = directory.occurrences.get(JSON.stringify([owner.spaceId, tab.tabId, region.regionId])) ?? []
          const currentContent = home === 'space' && !selectionChanged && context.spaceId === owner.spaceId && context.tabId === tab.tabId && context.regionId === region.regionId && selectedKey === contentKey(owner.spaceId, tab.zoneId, region)
          return session ? sessionRow(session, JSON.stringify([region.execution?.hostId, tab.tabId, region.regionId]), occurrences.length === 1 ? occurrences[0] : null, tab.regionIds.length === 1 ? tab.name : undefined, occurrences, region.execution?.hostId ?? null)
            : <li key={region.regionId}>{region.kind === 'launcher' && onCreateAgent ? <button type="button" aria-label="在此启动位新建 Agent" onClick={() => onCreateAgent({ spaceId: owner.spaceId, zoneId, tabId: tab.tabId, regionId: region.regionId })}>
              <SemanticIcon name="object.launcher" size={18} /><span><strong>新建 Agent</strong><small>在此启动位开始</small></span><SemanticIcon name="navigation.disclosure" size={16} /></button>
              : ['file', 'browser'].includes(region.kind) ? <button type="button" aria-current={currentContent ? 'page' : undefined} onClick={() => openContent(owner, tab, region)}><SemanticIcon name={region.kind === 'file' ? 'object.file' : 'object.browser'} size={18} /><span><strong>{region.kind === 'file' ? region.file?.path.split('/').at(-1) ?? '文件名称未确认' : '查看网页'}</strong><small>{region.kind === 'file' ? isNoteMarkdownPath(region.file?.path) ? '笔记' : '文件' : '网页'}</small></span><SemanticIcon name="navigation.disclosure" size={16} /></button>
              : <div className="mobile-spatial-resource"><SemanticIcon name={region.kind === 'launcher' ? 'object.launcher' : 'object.region'} size={18} /><span>{region.kind === 'launcher' ? 'Launcher' : region.kind}<small>{region.agentSessionId ? '会话状态尚未核实' : '此内容在 Mac 上查看'}</small></span></div>}</li>
        })}</ul></section>})}</section>)}
      {!ownerTabs.length && <p className="mobile-spatial-empty">这个空间还没有绑定 Tab。</p>}
    </>
  }
  const filteredSessions = (values: SessionReference[]) => !search ? values : values.filter(session => {
    const row = focusRowById.get(session.agentSessionId, session.hostId)
    const object = row?.project !== undefined ? row : identity(session, undefined, row)
    return ((session.provisionalTitle ?? object.name) + ' ' + object.project + ' ' + session.providerId).toLocaleLowerCase().includes(search)
  })
  const renderSessions = () => {
    const marks = new Map<string, number>()
    const availableSessions = !focusConfirmed ? filteredSessions(metadata.sessions.filter(session => !focusRowById.get(session.agentSessionId, session.hostId))
      .map(({ agentSessionId, hostId, providerId, createdAt }) => ({ agentSessionId, hostId, providerId, createdAt,
        provisionalTitle: sdkConversationTitle(agentLocationKey(hostId, agentSessionId), providerId, marks) }))) : []
    return <>
      {needsYou.length > 0 && !focusQuery.trim() && <section className="mobile-needs-you" aria-label={`需要你 · ${needsYou.length}`}>
        <header><span>需要你</span><span className="mobile-tab-badge" aria-hidden="true">{needsYou.length}</span></header>
        <ul>{needsYou.map(item => {
          const session = reference(item.agentSessionId, item.hostId), row = directory.rows.get(item.agentSessionId, item.hostId)
          const ambiguous = !item.hostId && (directory.locationIndex.bySession.get(item.agentSessionId)?.length ?? 0) > 1
          const object = ambiguous ? identity({ agentSessionId: item.agentSessionId }, null) : identity(session)
          if (!catalog) object.member = { sourceRuntimeId: client?.runtimeOwnerIdentity?.()?.runtimeId ?? null, issue: '原待办的位置尚未确认，请返回 Focus 重新读取。' }
          const open = (origin?: MobileFocusRequest) => openFocusSession ? openFocusSession(item.agentSessionId, object, origin ?? (item.reason === 'waiting' ? { key: null } : undefined)) : openSession(item.agentSessionId, object)
          const heading = (onClick: () => void) => <button type="button" className="mobile-needs-you-ticket" data-reason={item.reason}
            aria-label={`${object.name} · ${item.reason === 'error' ? '出错' : '需要你'} · 打开对话`} onClick={onClick}>
            <span className="mobile-row-avatar"><AgentAvatarFace providerId={row?.providerId || session.providerId} appearance={row?.avatar} size={20} /><span className="mobile-row-status"><FocusStateMark kind={item.reason === 'error' ? 'error' : 'attention'} /></span></span>
            <span><strong>{object.name}</strong><small>{item.reason === 'error' ? '出错 · 需要处理' : row?.projectGroup?.name ?? object.project}</small></span>
          </button>
          return <li key={agentLocationKey(item.hostId ?? null, item.agentSessionId)} className="mobile-needs-you-card" data-reason={item.reason}>
            {item.reason === 'waiting' && !object.member ? <MobileNeedsYouAnswer client={client} connected={connected} agentSessionId={item.agentSessionId} identity={object}
            heading={heading} onOpen={open} onAnswered={answered} /> : heading(() => open())}</li>
        })}</ul>
      </section>}
      <div className="mobile-focus-projects">{[...projectRows].map(([key, { project, values }]) => {
        const matchingValues = filteredSessions(values)
        if (!matchingValues.length) return null
        return <section className="mobile-focus-project" key={key} data-project-key={key} data-project-confirmed={Boolean(project)}><h2 className="mobile-spatial-subheading">{project?.spaceId && <FocusProjectIdentity appearanceRevision={revision} objectSpaceId={project.spaceId} appearance={directory.appearances.get(project.spaceId)} identity={{ name: project.name, project: project.name, ...(directory.owners.get(project.spaceId)?.kind === 'mote' ? { mote: moteIdentity(directory.owners.get(project.spaceId)!) } : {}) }} client={client} connected={connected} size={20} />}<strong>{project?.name ?? '其他'}</strong>{project?.hostId && project.hostId !== 'local' && <small>{project.hostId}</small>}<span>{matchingValues.length}</span></h2><ul className="mobile-session-list">{matchingValues.map(session => sessionRow(session, agentLocationKey(session.hostId ?? null, session.agentSessionId), undefined, undefined, undefined, session.hostId, true))}</ul></section>
      })}</div>
      {focusConfirmed && !rows.length && <p className="mobile-spatial-empty">暂无会话</p>}
      {!focusConfirmed && !rows.length && metadata.pending && !metadata.sessions.length && !offlineTitles.length && <p className="mobile-spatial-empty" role="status">正在读取已有会话…</p>}
      {offlineTitles.length > 0 && <section className="mobile-focus-available" aria-label="上次读取的会话">
        <ul className="mobile-session-list">{offlineTitles.map(([id, title]) => {
          if (search && !title.toLocaleLowerCase().includes(search)) return null
          return <li className="mobile-agent-row" key={id}>
            <button type="button" className="mobile-agent-row__open" onClick={event => {
              const object = { name: '名称未确认', project: '项目未确认', provisionalTitle: title }
              if (openFocusSession) openFocusSession(id, object, undefined, event.detail === 0 ? event.currentTarget : undefined)
              else openSession(id, object)
            }}>
              <span className="mobile-row-avatar"><SemanticIcon name="object.conversation" size={18} /></span>
              <span className="mobile-row-copy"><span className="mobile-row-title"><strong>{title}</strong></span></span>
              <SemanticIcon name="navigation.disclosure" size={16} />
            </button>
          </li>
        })}</ul>
      </section>}
      {availableSessions.length > 0 && <section className="mobile-focus-available" aria-label="已有会话">
        {rows.length > 0 && <h2 className="mobile-spatial-subheading">已有会话<span>名称、项目与排序待确认</span></h2>}
        <ul className="mobile-session-list">{availableSessions.map(session => sessionRow(session, agentLocationKey(session.hostId ?? null, session.agentSessionId), undefined, undefined, undefined, session.hostId, true))}</ul>
      </section>}
    </>
  }
  const firstRead = pending && !issue && focusRows === undefined
  const availableOnly = !focusConfirmed && !rows.length && metadata.sessions.length > 0
  const focusIssues = [...(issue ? [{ source: '空间目录', message: issue }] : !focusConfirmed && !previewPending && !firstRead ? [{ source: 'Focus', message: connected ? '原 Focus 呈现资料尚未返回。' : '连接暂不可用。' }] : []), ...(metadata.issue ? [{ source: '会话目录', message: metadata.issue }] : []), ...directory.issues]
  const updateLabel = previewPending ? '更新中' : !connected && rows.length ? '未连接' : null
  const retainedRows = !focusConfirmed && !previewPending && rows.length > 0
  const showReadStatus = !rows.length && !focusConfirmed && !previewPending
  const openConnection = !connected || !client ? onOpenConnection : undefined
  const readStatus = showReadStatus && <div className="mobile-focus-read-status" role="status">
      {availableOnly && <h2>已有会话</h2>}
      <p>{offlineTitles.length
        ? !connected ? '上次读取的会话，连接恢复后自动更新' : firstRead ? '上次读取的会话，正在更新' : '上次读取的会话，目录待核对'
        : !connected ? '连接暂不可用，恢复后自动更新目录' : firstRead ? '正在核对名称、项目与排序' : '名称、项目与排序待确认'}</p>
      {openConnection ? <button type="button" className="mobile-text-button" onClick={event => openConnection(event.currentTarget)}>
        <SemanticIcon name="object.connection" size={16} />连接详情
      </button> : <button type="button" className="mobile-text-button" aria-label="重新读取 Focus" onClick={retryDirectory}>
        <SemanticIcon name="action.refresh" size={16} animation={firstRead ? 'spin' : 'none'} />{availableOnly ? '重读' : '重新读取 Focus'}
      </button>}
    </div>
  const focusView = focusVisited.current ? <MobileNoticeScope owner={client} identity={['focus']}><section className="mobile-spatial-panel mobile-focus-facet">
    <div className="mobile-section-heading mobile-page-header"><MobileHeaderMenu /><div><h1>Focus{updateLabel && <span className="mobile-focus-updating" role="status">{updateLabel}</span>}</h1>
      <p>需要你处理的事项与最近执行</p></div>
      <div className="mobile-section-actions">{focusActive && <MobileAvatarNoticeOutlet header />}
        <MobileDirectoryNotice issues={focusIssues} retry={retryDirectory} focus={retainedRows ? 'retained' : 'partial'} openConnection={openConnection} />
        {onCreateAgent && <IconButton className="mobile-icon-button" aria-label="新建 Agent" onClick={() => onCreateAgent({})}><SemanticIcon name="action.create-agent" size={18} /></IconButton>}
        {!showReadStatus && (!wide || !focusIssues.length) && (openConnection
          ? <IconButton className="mobile-icon-button" aria-label="连接详情" onClick={event => openConnection(event.currentTarget)}><SemanticIcon name="object.connection" size={18} /></IconButton>
          : <IconButton className="mobile-icon-button" aria-label={retainedRows ? '重新读取 Focus' : '刷新空间目录'} onClick={retryDirectory}><SemanticIcon name="action.refresh" size={18} animation={pending ? 'spin' : 'none'} /></IconButton>)}
      </div></div>
    <MobileFocusSearch query={focusQuery} onChange={setFocusQuery} visible={focusActive} connected={connected}
      client={client} runtimeId={runtimeId} target={({ hostId, sourceHostId, agentSessionId: id }) => {
        // Search Host is an endpoint route. Never substitute a same-SID local conversation for a remote hit.
        if (hostId === 'local') {
          // Focus can have a presentation row before its metadata directory. The row
          // names a route, so verify the source against the SDK's own Session.
          try {
            const local = client?.agentSession(id)
            if (!local || local.agentSessionId !== id || local.hostId !== sourceHostId) return { name: '历史会话' }
          } catch { return { name: '历史会话' } }
        }
        const row = focusRowById.get(id, hostId) ?? (hostId === 'local' ? focusRowById.get(id, sourceHostId) : undefined)
        if (hostId !== 'local' && row?.hostId !== hostId) return { name: '历史会话' }
        const name = row?.name || '历史会话'
        if (!row) return { name }
        const object = identity({ agentSessionId: id, hostId }, undefined, row)
        if (object.member?.issue || (hostId !== 'local' && !object.member?.target)) return { name }
        return { name, project: object.project, open: trigger => openFocusSession ? openFocusSession(id, object, undefined, trigger) : openSession(id, object) }
      }} />
    {readStatus}

    <MobileTicketVisibility.Provider value={focusActive}>
      <FocusVisibility.Provider value={focusActive && !titlesOnly}>
        <FocusSessions active={focusActive} client={client} runtimeId={runtimeId}>{renderSessions}</FocusSessions>
      </FocusVisibility.Provider>
    </MobileTicketVisibility.Provider>
  </section></MobileNoticeScope> : null
  const directoryView = contentVisited.current && <MobileNoticeScope owner={client} identity={[home,spaceId,context.tabId,context.regionId]}><MobileWorkfaceFrame className="mobile-spatial-panel" presentation={panes} data-wide-space={wideSpace || undefined} hidden={home === 'focus'}>
    <MobileWorkfacePane className="mobile-space-navigation" pane="navigation" presentation={panes.navigation}>
    <div className="mobile-section-heading mobile-page-header"><MobileHeaderMenu /><div><h1>{home === 'mote' ? 'Mote' : home === 'focus' ? 'Focus' : 'Space'}</h1>
      <p>{home === 'mote' ? '与你的协调 Agent 继续讨论' : home === 'focus' ? '需要你处理的事项与最近执行' : '按 Mac 上的工作空间继续'}</p></div>
      <div className="mobile-section-actions">{contentVisible && <MobileAvatarNoticeOutlet header />}<MobileDirectoryNotice issues={[...(issue ? [{ source: '空间目录', message: issue }] : []), ...(metadata.issue ? [{ source: '会话目录', message: metadata.issue }] : []), ...presentationIssues]} retry={retryDirectory} />{onCreateAgent && <IconButton className="mobile-icon-button" aria-label="新建 Agent" onClick={() => onCreateAgent(spaceId ? { spaceId } : {})}><SemanticIcon name="action.create-agent" size={18} /></IconButton>}<IconButton className="mobile-icon-button" aria-label="刷新空间目录" onClick={retryDirectory}><SemanticIcon name="action.refresh" size={18} animation={pending ? 'spin' : 'none'} /></IconButton></div></div>
    {!connected && <MobileNotice owner={client} identity={[connected]} className="mobile-spatial-notice" role="status">连接暂不可用，显示的是最近一次读取的目录。</MobileNotice>}
    {home === 'mote' && onOpenGroups && <button type="button" className="mobile-text-button" onClick={event => onOpenGroups(event.currentTarget)}><SemanticIcon name="object.conversations" size={18} />群聊</button>}
    <label className="mobile-spatial-search"><SemanticIcon name="action.search" size={16} /><TextInput value={query} onChange={event => setQuery(event.target.value)} placeholder={home === 'mote' ? '查找 Mote' : '查找工作空间'} aria-label={home === 'mote' ? '查找 Mote' : '查找'} /></label>
      {spaceId && !space && <MobileNotice identity={[spaceId]} className="mobile-spatial-notice" role="status">空间绑定还没重新确认，可以刷新目录。</MobileNotice>}
      {catalog ? <MobileSpaceDirectory key={home} catalog={catalog} home={home === 'mote' ? 'mote' : 'space'} query={query} selectedSpaceId={spaceId}
        onSelect={owner => { setContext(owner ? { spaceId: owner.spaceId, tabId: null, regionId: null } : EMPTY_CONTEXT); setSelectedKey(null); if (owner?.kind === 'mote') onSelectMote?.(owner.spaceId) }}
        renderIdentity={owner => <MobileIdentity appearanceRevision={revision} objectSpaceId={owner.spaceId} appearance={directory.appearances.get(owner.spaceId)} identity={spaceIdentity(owner)} client={client} connected={connected} visible={contentVisible && (wideSpace || !context.regionId)} size={28} />}
        {...(home === 'mote' ? { renderPrimary: mainAction, renderProfile: owner => openProfile && <button type="button" className="mobile-mote-profile-action"
          aria-label={`查看 Mote 资料 · ${owner.name}`} onClick={() => openProfile(spaceIdentity(owner))}><SemanticIcon name="status.info" size={16} /><span>Profile</span></button> } : {})} renderContents={renderSpaceContents} /> : <p className="mobile-spatial-empty">{pending ? '正在读取 Mac 上的空间…' : '空间目录还没确认，可以在 Focus 中继续对话。'}</p>}
    </MobileWorkfacePane>
    <MobileWorkfacePane className="mobile-space-content" pane="content" presentation={panes.content}>
    {context.regionId ? <header className="mobile-space-content-heading">
      <button className="mobile-text-button" type="button" onClick={backToSpace}><SemanticIcon name="navigation.back" size={16} />返回空间内容</button>
      <h2 className="mobile-spatial-subheading">{selected?.region.kind === 'file' ? selected.region.file?.path.split('/').at(-1) ?? '文件' : selected?.region.kind === 'browser' ? '网页' : '内容'}</h2>
      <p>{selected?.spaceName ?? space?.name ?? '空间'} · {selected?.tabName ?? '标签'}</p>
      {(selectionChanged || !selected) && <MobileNotice identity={[spaceId,context.tabId,context.regionId,selectionChanged]} role="status">这个位置的绑定还没重新确认，可以返回目录核对。</MobileNotice>}
      <details><summary>工作面位置</summary><code>{context.spaceId} / {context.tabId} / {context.regionId}</code></details>
    </header> : <div className="mobile-space-selection"><SemanticIcon name="object.region" size={32} /><h2>选择一个工作面</h2><p>从左侧打开文件、笔记或网页。</p></div>}
    {visited.map(target => <div key={target.key} hidden={home === 'focus' || target.key !== selectedKey || !context.regionId}>
      {(target.region.kind === 'file' || target.region.kind === 'browser') && <MobileRegionContent loadWhen={panes.content.observed && target.key === selectedKey} onLoadReturn={backToSpace} client={client} connected={connected} showTitle={false}
        visible={panes.content.observed && target.key === selectedKey} tabId={target.tabId} regionId={target.region.regionId} zoneId={target.zoneId}
        kind={target.region.kind} browserId={target.region.browserId} {...(target.region.file ? { file: target.region.file } : {})} {...(openHttpLink ? { openHttpLink } : {})} />}
    </div>)}
    </MobileWorkfacePane>
  </MobileWorkfaceFrame></MobileNoticeScope>
  return <>{home === 'mote' && moteDirectoryTarget ? createPortal(directoryView, moteDirectoryTarget) : directoryView}{focusTarget ? createPortal(focusView, focusTarget) : home === 'focus' ? focusView : null}</>
})

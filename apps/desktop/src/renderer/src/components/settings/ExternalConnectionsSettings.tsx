import { sameConnectionApplication } from '@agentmux/core/connections'
import { Button } from '@agentmux/client-ui/components/Button'
import { manualConnectionPlatform, manualConnectionPlatforms } from '../../lib/manual-connection-platforms'
import { mintObjectId } from '@agentmux/core/object-id'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NativeSelect, Switch, TextInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ConnectionConfigureInput, ConnectionQueryReactions, ConnectionRecord, ConnectionSetupEnrollmentSource } from '@agentmux/core/connections'
import { SettingsNavigation, type SettingsNavigationRequest, type MoteConnectionSettingsOrigin } from '../SettingsNavigation'
import { retainManualConnectionIntent, setBotTaskSelection, useAppStore } from '../../store'
import type { ConnectionHostingTarget } from '../../../../shared/contracts'
import { manualConnectionScope } from '../../lib/manual-connection-intent'
import { useConnectionSettingsPort, type ConnectionSettingsPort } from '../../lib/connection-settings-port'
import { isSessionSurface } from '../../lib/workbench-surface-kinds'
import { sessionPresentationById } from '../../lib/session-presentation'
import { api } from '../../lib/api'
import { BotEnrollmentPane, useBotEnrollment } from './BotEnrollmentPane'
import { ChannelMetadataPanel } from './ChannelMetadataPanel'
import { ConnectionProfilePanel } from './ConnectionProfilePanel'
import { ConnectionSetupResult } from './ConnectionSetupResult'
import { ConnectionIdentityFacts } from './ConnectionIdentityFacts'
import { ApplicationMemberAccess } from './ApplicationMemberAccess'
import { ConnectionIdentityRemoval, RetainedIdentityRemovals } from './ConnectionIdentityRemoval'
import { ConnectionRequestTrace } from './ConnectionRequestTrace'
import { ConnectionManagementSetup } from './ConnectionManagementSetup'
import { MoteConnectionPanel } from '../MoteConnectionIdentity'
import { botTaskSelectionKey, managementTaskScope, readBotTaskLocator, restoredManagementTask } from '../../lib/bot-task-selection'
import { MoteIdentityCards, useMoteIdentityReadings } from './MoteIdentityCards'
import { isLegacyLarkConnection, originalLegacyRecord, verifyLegacyRename } from './legacy-lark-connection'
import { ConnectionBotList } from './ConnectionBotList'
import type { SettingsModule } from './settings-catalog'
import '../../styles/connector-experience.css'
import { useConnectionManagementSetup } from './useConnectionManagementSetup'

const LinkIcon = semanticIconComponent('action.open-external')
const LoadingIcon = semanticIconComponent('status.loading')
const MoteIcon = semanticIconComponent('object.mote')
const ForwardIcon = semanticIconComponent('navigation.forward')
const GroupIcon = semanticIconComponent('object.conversations')
const BackIcon = semanticIconComponent('navigation.back')
const RefreshIcon = semanticIconComponent('action.refresh')
const EditIcon = semanticIconComponent('action.edit')
const platform = (domain: string) => domain === 'open.feishu.cn' ? 'Feishu' : domain === 'open.larksuite.com' ? 'Lark' : Object.values(manualConnectionPlatforms).find(item => item.domain === domain)?.title ?? domain

export function ExternalConnectionsSettings({ active, onClose, navigationRequest, platformIcon: PlatformIcon = GroupIcon, channel = 'lark', connections: suppliedConnections, hostingTarget, onOpenOriginalHost }: { active: boolean; onClose?: (() => void) | undefined; navigationRequest?: SettingsNavigationRequest | undefined; platformIcon?: SettingsModule['icon']; channel?: string; connections?: ConnectionSettingsPort; hostingTarget: ConnectionHostingTarget | null; onOpenOriginalHost?: ((target: ConnectionHostingTarget) => void) | undefined }) {
  const manual = manualConnectionPlatform(channel), ownerKey = JSON.stringify(hostingTarget)
  const pair = manual && 'tokenPair' in manual ? manual.tokenPair : undefined
  const connections = useConnectionSettingsPort(hostingTarget, suppliedConnections)
  const manualOnly = !!manual, localMoteCatalog = hostingTarget?.hostId === 'local', intentKey = manualConnectionScope(channel, hostingTarget)
  const state = useAppStore.getState(), savedManagement = restoredManagementTask(state.botTaskSelections)
  const ownManagement = savedManagement && JSON.stringify(savedManagement.hostingTarget) === ownerKey ? savedManagement : null
  const savedEnrollment = readBotTaskLocator(state.botTaskSelections[botTaskSelectionKey({ kind: 'enrollment' })])
  const ownEnrollment = savedEnrollment && JSON.stringify(savedEnrollment.hostingTarget) === ownerKey ? savedEnrollment : null
  const intent = state.manualConnectionIntents[intentKey], remembered = intent?.draft
  const pending = useAppStore(state => state.manualConnectionIntents[intentKey]?.pending)
  const navigation = useContext(SettingsNavigation), origin = navigationRequest?.channelOrigin
  const moteOrigin = navigationRequest?.moteConnectionOrigin
  // A manual hosting switch keeps the Agent return route, but must not replay
  // its application selection on a different Host or Runtime.
  const direct = navigationRequest?.botOrigin ?? origin
  const sameTarget = direct?.hostingTarget && hostingTarget && direct.hostingTarget.hostId === hostingTarget.hostId &&
    direct.hostingTarget.runtimeId === hostingTarget.runtimeId
  const applicationOrigin = sameTarget ? direct : moteOrigin?.connection ? moteOrigin : undefined
  // A passive saved-bot page can coexist with its setup. Never displace an edit or a pending save.
  const setup = ownManagement?.scope
  const sameSavedBot = setup && remembered?.view === 'saved' &&
    remembered.selectedConnectionId === setup.connectionId && remembered.selectedAdapterId === setup.adapterId &&
    sameConnectionApplication(remembered, setup)
  const resume = !manualOnly && !moteOrigin && !applicationOrigin && !intent?.pending &&
    (!remembered || remembered.view === 'library' || sameSavedBot)
  const initial = useRef(resume && (ownManagement || ownEnrollment) ? undefined : remembered)
  const [routeIssue, setRouteIssue] = useState('')
  const originalAgent = useAppStore(state => {
    if (!active || !origin) return undefined
    const session = sessionPresentationById(state.sessions).get(origin.sessionId)
    return session?.kind === 'agent' && session.control.hostId === origin.hostId && session.control.agentSessionId === origin.agentSessionId ? session : undefined
  })
  const pane = useRef<HTMLDivElement>(null), returnMote = useRef<string | null>(null)
  const appliedRoute = useRef<SettingsNavigationRequest | undefined>(undefined)
  const returnToAgent = () => {
    const current = origin && useAppStore.getState().sessions.find(session => session.kind === 'agent' && session.id === origin.sessionId && session.control.hostId === origin.hostId && session.control.agentSessionId === origin.agentSessionId)
    if (current) {
      useAppStore.getState().selectSession(current.id)
      const state = useAppStore.getState(), selection = state.workbenchSpaceSelection
      const region = selection?.tabId && selection.regionId ? state.tabs[selection.tabId]?.regions[selection.regionId] : undefined
      if (state.mainSurface === 'workbench' && region && isSessionSurface(region) && region.sessionId === current.id) { onClose?.(); return }
    }
    navigation?.chooseAgent()
  }
  const [records, setRecords] = useState<ConnectionRecord[]>([]), [issue, setIssue] = useState(''), [busy, setBusy] = useState(false)
  const adapterId = manual?.adapterId ?? 'feishu'
  const acceptsRecord = ({ config }: ConnectionRecord) =>
    config.adapterId === adapterId || channel === 'lark' && isLegacyLarkConnection(config)
  const platformRecords = useMemo(() => records.filter(acceptsRecord), [records, adapterId, channel])
  const [listIssue, setListIssue] = useState('')
  const [listSource, setListSource] = useState<ConnectionSettingsPort>()
  const [restoration, setRestoration] = useState(() => resume ? ownManagement : null)
  const [restoreReading, setRestoreReading] = useState({ pending: !!restoration, issue: '' }), [restoreAttempt, setRestoreAttempt] = useState(0)
  const [view, setView] = useState<'loading' | 'library' | 'enrollment' | 'new' | 'saved' | 'edit' | 'management' | 'mote' | 'motes'>(() =>
    initial.current?.view ?? (restoration ? 'management' : resume && ownEnrollment ? 'enrollment' : 'loading'))
  const [moteSelection, setMoteSelection] = useState<{ origin: MoteConnectionSettingsOrigin; create: boolean; suggestedConnection?: ConnectionRecord } | null>(null)
  // The pane stays mounted while another section is shown, so drafts survive; a typed secret is private
  // material and never outlives leaving, it is asked for again on return.
  useEffect(() => { if (!active) { setMoteSelection(current => current?.create ? { ...current, create: false } : current); clearSecret() } }, [active])
  const [libraryRevision, setLibraryRevision] = useState(0)
  const identities = useMoteIdentityReadings(active && localMoteCatalog, libraryRevision, hostingTarget)
  const [saveNotice, setSaveNotice] = useState('')
  const [selected, setSelected] = useState<ConnectionRecord | null>(null), [label, setLabel] = useState(initial.current?.label ?? ''), [appId, setAppId] = useState(initial.current?.appId ?? ''), [domain, setDomain] = useState(initial.current?.domain ?? (manual?.domain ?? 'open.feishu.cn')), [botToken, setBotToken] = useState(''), [enabled, setEnabled] = useState(initial.current?.enabled ?? true)
  const [queryReactions, setQueryReactions] = useState<ConnectionQueryReactions | undefined>(initial.current?.queryReactions)
  const [appToken, setAppToken] = useState('')
  const clearSecret = () => { setBotToken(''); setAppToken('') }
  const [saveAbsent, setSaveAbsent] = useState(false)
  const [continuation, setContinuation] = useState<{ connectionId: string; source: ConnectionSetupEnrollmentSource } | null>(null)
  const enrollment = useBotEnrollment(active && !manualOnly && view === 'enrollment', hostingTarget)
  const generation = useRef(0), reading = useRef(0), writing = useRef(false)
  const legacyRename = pending?.connection.adapterId === 'lark' || initial.current?.selectedAdapterId === 'lark' || selected?.config.adapterId === 'lark'
  const draft = (input?: ConnectionConfigureInput) => {
    const issuer = selected?.config.application.issuer ?? initial.current?.issuer
    const selectedAdapterId = selected?.config.adapterId ?? initial.current?.selectedAdapterId
    return { channel, target: hostingTarget, draft: { view: (['new','edit','saved'].includes(view) ? view : 'library') as 'new' | 'edit' | 'saved' | 'library', ...(selected ? { selectedConnectionId: selected.config.connectionId } : initial.current?.selectedConnectionId ? { selectedConnectionId: initial.current.selectedConnectionId } : {}), ...(selectedAdapterId && { selectedAdapterId }), label, appId, domain, ...(issuer === undefined ? {} : { issuer }), enabled, ...(queryReactions ? { queryReactions } : {}) }, ...(input ? { pending: input } : {}) }
  }
  useEffect(() => { if (hostingTarget && !(pending && legacyRename) && ['new','edit','saved','library'].includes(view)) void retainManualConnectionIntent(draft()).catch(error => setIssue(presentError(error))) }, [view, label, appId, domain, enabled, queryReactions, selected])
  const read = async (epoch = generation.current) => {
    const request = ++reading.current
    setListSource(undefined)
    try {
      const result = await connections.call('connection.ls', {})
      if (epoch === generation.current && request === reading.current) {
        setListSource(connections)
        setRecords(result.connections); setListIssue(''); setView(current => current === 'loading' ? 'library' : current)
        const originalId = initial.current?.selectedConnectionId
        const originalAdapter = initial.current?.selectedAdapterId ?? pending?.connection.adapterId ?? adapterId
        if (originalId) setSelected(previous => previous ?? result.connections.find(record => acceptsRecord(record) &&
          record.config.adapterId === originalAdapter && record.config.connectionId === originalId && sameConnectionApplication(record.config.application, { domain: initial.current!.domain, appId: initial.current!.appId, ...(initial.current!.issuer === undefined ? {} : { issuer: initial.current!.issuer }) })) ?? null)
      }
    } catch (error) {
      if (epoch === generation.current && request === reading.current) {
        setListIssue(presentError(error))
        setView(current => current === 'loading' ? 'library' : current)
      }
    }
  }
  useEffect(() => {
    const epoch = ++generation.current
    if (active && hostingTarget) void read(epoch)
    else setListSource(undefined)
    return () => { generation.current++ }
  }, [active, navigationRequest, connections])
  const enrolled = enrollment.operation?.configured
  useEffect(() => { if (active && enrolled) void read() }, [active, enrolled])
  const connectionSource = connections.call
  const clearManagementRoute = () => { setRestoration(null); if (!manualOnly) setBotTaskSelection({ kind: 'management-route' }, null) }
  useEffect(() => {
    if (!active || !restoration || selected) return
    if (!restoration.hostingTarget || JSON.stringify(restoration.hostingTarget) !== ownerKey) { setRestoreReading({ pending: false, issue: 'The original setup belongs to another or unrecorded Host. Its request is kept.' }); return }
    let cancelled = false
    const source = connectionSource, target = restoration.scope
    setRestoreReading({ pending: true, issue: '' })
    void source('connection.inspect', { connectionId: target.connectionId }).then(result => {
      if (cancelled || connections.call !== source) return
      const record = result.connection
      if (!record) { setRestoreReading({ pending: false, issue: 'This saved application is not visible. The original request is kept.' }); return }
      if (botTaskSelectionKey(managementTaskScope(record)) !== botTaskSelectionKey(target)) { setRestoreReading({ pending: false, issue: 'The saved application no longer matches this original target. The original request is kept.' }); return }
      setSelected(record); setLabel(record.config.label); setAppId(record.config.application.appId); setDomain(record.config.application.domain); setEnabled(record.config.enabled); setQueryReactions(record.config.queryReactions); clearSecret()
      setRestoreReading({ pending: false, issue: '' })
    }).catch(error => { if (!cancelled && connections.call === source) setRestoreReading({ pending: false, issue: presentError(error) }) })
    return () => { cancelled = true }
  }, [active, restoration, selected, restoreAttempt, connectionSource])
  const edit = (record: ConnectionRecord | null) => {
    appliedRoute.current = navigationRequest
    if (pending) { setIssue('Check this save before changing the application.'); return }
    initial.current = undefined
    setRouteIssue('')
    clearManagementRoute()
    setSelected(record); setLabel(record?.config.label ?? ''); setAppId(record?.config.application.appId ?? ''); setDomain(record?.config.application.domain ?? (manual?.domain ?? 'open.feishu.cn')); setEnabled(record?.config.enabled ?? true); setQueryReactions(record?.config.queryReactions); clearSecret(); setIssue(''); setSaveNotice(''); setView(record ? 'edit' : 'new')
  }
  const saved = (record: ConnectionRecord, notice: string, confirmedOperationId?: string, freshMoteSetup = false) => {
    generation.current++
    setRecords(current => current.some(item => item.config.connectionId === record.config.connectionId)
      ? current.map(item => item.config.connectionId === record.config.connectionId && item.revision <= record.revision ? record : item)
      : [...current, record])
    initial.current = undefined
    void retainManualConnectionIntent({ channel, target: hostingTarget, draft: { view: 'saved', selectedConnectionId: record.config.connectionId, selectedAdapterId: record.config.adapterId, label: record.config.label, appId: record.config.application.appId, domain: record.config.application.domain, ...(record.config.application.issuer === undefined ? {} : { issuer: record.config.application.issuer }), enabled: record.config.enabled, ...(record.config.queryReactions ? { queryReactions: record.config.queryReactions } : {}) } }, confirmedOperationId)
      .catch(error => setIssue(`The application save is confirmed. This App could not retain the saved view. ${presentError(error)}`))
    setSaveAbsent(false); setSelected(record); setLabel(record.config.label); setAppId(record.config.application.appId); setDomain(record.config.application.domain); setEnabled(record.config.enabled); setQueryReactions(record.config.queryReactions); clearSecret(); setSaveNotice(notice); setIssue('')
    if (freshMoteSetup && moteOrigin?.connect && moteOrigin.target && JSON.stringify(moteOrigin.hostingTarget) === ownerKey) {
      setMoteSelection({ origin: moteOrigin, create: false, suggestedConnection: record })
      setView('mote')
    } else setView('saved')
  }
  const save = async () => {
    if (writing.current) return
    if (!pending && initial.current?.selectedConnectionId && !selected) { setIssue('The original saved application is not confirmed yet. Read the saved bots again before editing this same application. Your draft is kept.'); return }
    if (pair && ((!selected && !pending) || botToken || appToken)) {
      const matches = (value: string, prefix: string) => value.trim().startsWith(prefix) && value.trim().length > prefix.length && !/\s/u.test(value.trim())
      if (!matches(botToken, pair.botPrefix) || !matches(appToken, pair.appPrefix)) {
        setIssue(`Enter both tokens. The bot token starts with ${pair.botPrefix} and the app token starts with ${pair.appPrefix}.`)
        return
      }
    }
    const secret = pair ? [botToken.trim(), appToken.trim()].join(' ').trim() : botToken
    if (!pending && !selected && (!secret || !manual && !appId.trim())) { setIssue(manual ? `Paste the bot token from ${manual.consoleLabel}.` : 'Paste the App ID and App Secret from your application’s Credentials & Basic Info page.'); return }
    writing.current = true; setBusy(true); setIssue(''); setSaveNotice(''); setSaveAbsent(false)
    const epoch = generation.current
    try {
      let input = pending
      if (!input) {
        const identity = manual && secret ? await connections.identifyCredential({ adapterId: manual.adapterId, secret }) : undefined
        if (epoch !== generation.current) return
        if (identity && (identity.application.domain !== domain || selected && !sameConnectionApplication(identity.application, selected.config.application))) {
          setIssue('That token belongs to a different bot. Paste the original bot’s token to replace its credential.')
          return
        }
        const operationId = mintObjectId(), connectionId = selected?.config.connectionId ?? mintObjectId()
        input = selected && isLegacyLarkConnection(selected.config)
          ? { operationId, expectedRevision: selected.revision, connection: { ...selected.config, label: label.trim() } }
          : { operationId, expectedRevision: selected?.revision ?? null, connection: { connectionId, adapterId: selected?.config.adapterId ?? manual?.adapterId ?? 'feishu', application: selected?.config.application ?? identity?.application ?? { domain, appId: appId.trim() }, label: label.trim() || identity?.name || `${platform(domain)} bot`, enabled, credentialRef: secret ? '' : selected?.config.credentialRef ?? '', ...(queryReactions ? { queryReactions } : {}) } }
      }
      const originalIntent = useAppStore.getState().manualConnectionIntents[intentKey]
      if (legacyRename && pending && !originalIntent?.pending) throw new Error('The original rename request is no longer available.')
      const retained = await retainManualConnectionIntent(legacyRename && pending && originalIntent ? originalIntent : draft(input))
      if (!retained.clientStateWritten) throw new Error('The original application input could not be saved. No credential or application request was sent.')
      // Inspect the original intent before any explicit continuation. Never replace an unconfirmed save.
      const existing = await connections.call('connection.inspect', { operationId: input.operationId })
      let record: ConnectionRecord
      if (existing.operation) record = existing.connection ?? existing.operation.connection
      else if (legacyRename) {
        const records = pending ? (await connections.call('connection.ls', {})).connections : selected ? [selected] : []
        if (epoch !== generation.current) return
        const intent = useAppStore.getState().manualConnectionIntents[intentKey]
        if (!intent) throw new Error('The original rename request is no longer available.')
        const original = originalLegacyRecord(intent, hostingTarget, input, records)
        verifyLegacyRename(input, original, intent.draft.label)
        record = (await connections.call('connection.configure', input)).connection
      } else {
        const credentialOperation = input.operationId + ':credential'
        let credential = await connections.inspectCredential(credentialOperation)
        if (!credential && secret) {
          if (manual && pending) {
            const identity = await connections.identifyCredential({ adapterId: manual.adapterId, secret })
            if (!sameConnectionApplication(identity.application, input.connection.application)) {
              setIssue('That token belongs to a different bot. Paste the token for this original save.')
              return
            }
          }
          if (epoch !== generation.current) return
          credential = await connections.storeCredential({ operationId: credentialOperation, secret })
        }
        if (credential) {
          input = { ...input, connection: { ...input.connection, credentialRef: credential.credentialRef } }
          clearSecret()
          const retained = await retainManualConnectionIntent(draft(input))
          if (!retained.clientStateWritten) throw new Error('The credential is saved on the original Host, but this App could not retain its reference. No application save was sent. Check the same original save to continue.')
        }
        if (!input.connection.credentialRef) {
          setSaveAbsent(true)
          throw new Error(pair ? 'The original credential is not recorded. Enter both tokens to continue this same save.'
            : 'The original credential is not recorded. Provide the secret again and continue this same save.')
        }
        record = (await connections.call('connection.configure', input)).connection
      }
      if (epoch === generation.current) { saved(record, 'Application saved.', input.operationId, !pending && !selected); await read() }
    } catch (error) {
      if (epoch === generation.current) {
        const original = useAppStore.getState().manualConnectionIntents[intentKey]?.pending
        setIssue(original ? `Save result not confirmed. Check this same save before continuing. ${presentError(error)}` : presentError(error))
      }
    }
    finally { writing.current = false; setBusy(false) }
  }
  const reviewSave = async (action: 'check' | 'review' | 'leave' = 'check') => {
    if (!pending || writing.current) return
    writing.current = true; setBusy(true); setIssue('')
    const epoch = generation.current
    try {
      const result = await connections.call('connection.inspect', { operationId: pending.operationId })
      if (epoch === generation.current) {
        if (result.operation) { saved(result.connection ?? result.operation.connection, 'The original application save is confirmed.', pending.operationId); await read() }
        else if (legacyRename && action !== 'check') {
          const records = action === 'review' ? (await connections.call('connection.ls', {})).connections : []
          if (epoch !== generation.current) return
          const intent = useAppStore.getState().manualConnectionIntents[intentKey]
          const latest = action === 'review' ? originalLegacyRecord(intent, hostingTarget, pending, records) : null
          const next = draft()
          await retainManualConnectionIntent({ ...next, draft: { ...next.draft, view: latest ? 'edit' : 'library' } }, pending.operationId)
          if (epoch !== generation.current) return
          setSaveAbsent(false)
          if (latest) {
            setRecords(records)
            initial.current = undefined
            setSelected(latest)
            setEnabled(latest.config.enabled)
            setQueryReactions(latest.config.queryReactions)
            setIssue('')
          } else library()
        } else {
          setSaveAbsent(true)
          setIssue(legacyRename ? 'No save recorded. Continue the same rename, review the latest record with your draft, or leave without saving.' :
            'This save is not recorded yet. Continue the same save when you are ready.')
        }
      }
    } catch (error) { if (epoch === generation.current) setIssue(`The original save is still not confirmed. ${presentError(error)}`) }
    finally { writing.current = false; setBusy(false) }
  }
  const openConsole = async (applicationDomain = domain) => {
    try { await api.ui.openExternal(manual?.consoleUrl ?? `https://${applicationDomain}/app`) }
    catch (error) { setIssue(presentError(error)) }
  }
  const existing = () => { clearManagementRoute(); setContinuation(null); appliedRoute.current = navigationRequest; if ((selected || legacyRename) && !pending) edit(null); else setView('new') }
  const startEnrollment = () => { clearManagementRoute(); setContinuation(null); appliedRoute.current = navigationRequest; setMoteSelection(null); enrollment.startAnother(); setView('enrollment') }
  const openMote = (origin: MoteConnectionSettingsOrigin, create = false) => { clearManagementRoute(); setContinuation(null); appliedRoute.current = navigationRequest; setMoteSelection({ origin, create }); setView('mote'); setIssue('') }
  const library = () => { clearManagementRoute(); setContinuation(null); returnMote.current = moteSelection?.origin.topicId ?? null; appliedRoute.current = navigationRequest; setRouteIssue(''); setView(moteSelection ? 'motes' : 'library'); setMoteSelection(null); setIssue(''); setLibraryRevision(value => value + 1) }
  useLayoutEffect(() => {
    const scroll = pane.current?.closest<HTMLElement>('.settings-content__scroll')
    if (!scroll) return
    const card = view === 'motes' && returnMote.current
      ? [...scroll.querySelectorAll<HTMLElement>('[data-mote-identity]')].find(card => card.dataset.moteIdentity === returnMote.current) : null
    scroll.scrollTop = card ? scroll.scrollTop + card.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16 : 0
  }, [active, view])
  useEffect(() => {
    if (view !== 'motes' || !returnMote.current || !pane.current) return
    const topicId = returnMote.current; returnMote.current = null
    const document = pane.current.ownerDocument, focused = document.activeElement
    if (focused && focused !== document.body && focused.isConnected) return
    const card = [...pane.current.querySelectorAll<HTMLElement>('[data-mote-identity]')].find(card => card.dataset.moteIdentity === topicId)
    card?.querySelector<HTMLButtonElement>('.connector-mote-card__identity')?.focus({ preventScroll: true })
  }, [view])
  const observedConnection = (observed: ConnectionRecord) => {
    // The current exact owner reading also supplies the adjacent directory summary.
    // A list request started before this reading cannot replace it afterwards.
    reading.current++
    setRecords(records => records.map(record => record.config.connectionId === observed.config.connectionId && sameConnectionApplication(record.config.application, observed.config.application) && record.revision <= observed.revision ? observed : record))
  }
  const current = view === 'enrollment' ? JSON.stringify(enrollment.originalTarget) === ownerKey ? enrolled?.connection ?? null : null : selected && (platformRecords.find(record => record.config.adapterId === selected.config.adapterId && record.config.connectionId === selected.config.connectionId &&
    sameConnectionApplication(record.config.application, selected.config.application)) ?? selected)
  const legacy = current && isLegacyLarkConnection(current.config) ? current : null
  const management = useConnectionManagementSetup(current, !legacy && !manualOnly && active && (view === 'saved' || view === 'management' || view === 'enrollment' && !!enrolled || view === 'mote' && !!continuation), view === 'management', hostingTarget)
  const continuationSupport = management.catalog?.value?.support
  const canContinueEnrollment = !!current && continuationSupport?.connectionRevision === current.revision && continuationSupport.capabilities.includes('enrollment-continuation')
  useEffect(() => {
    if (!active || !continuation || current?.config.connectionId !== continuation.connectionId || !canContinueEnrollment) return
    management.handoff(continuation.source)
    setContinuation(null)
    setView('management')
  }, [active, continuation, current, canContinueEnrollment])
  function routeMoteBot(record: ConnectionRecord, original: ConnectionHostingTarget, source?: ConnectionSetupEnrollmentSource) {
    const { connectionId, adapterId: requested, application } = record.config
    if (requested === adapterId && JSON.stringify(original) === ownerKey) return false
    const origin = moteSelection?.origin ?? moteOrigin
    const page = navigation?.channelPresentation(application, requested)
    if (!page || !origin || !navigation) {
      setIssue(`No settings page is confirmed for ${application.domain} · ${application.appId}. The saved bot is unchanged.`)
      return true
    }
    navigation.openMoteConnection({ ...origin, hostingTarget: original, connection: { connectionId, adapterId: requested, application },
      ...(source && { setup: { connectionId, source } }) })
    return true
  }
  const continueMoteSetup = (record: ConnectionRecord, source: ConnectionSetupEnrollmentSource, original = hostingTarget) => {
    if (!original) { setIssue('The original bot Host is not recorded. This setup is kept.'); return }
    if (routeMoteBot(record, original, source)) return
    setSelected(record)
    setRecords(previous => [...previous.filter(item => item.config.connectionId !== record.config.connectionId), record])
    setContinuation({ connectionId: record.config.connectionId, source })
  }
  useEffect(() => {
    if (!active || !moteOrigin || appliedRoute.current === navigationRequest || moteOrigin.connection) return
    if (moteOrigin.connect && JSON.stringify(moteOrigin.hostingTarget) === ownerKey) {
      if (pending) {
        setRouteIssue('Check the original application save before starting another one.')
        return
      }
      existing()
    } else if (!moteOrigin.section) openMote(moteOrigin)
  }, [active, navigationRequest, ownerKey, pending])
  const appliedContinuation = useRef<SettingsNavigationRequest | undefined>(undefined)
  useEffect(() => {
    const setup = navigationRequest?.moteConnectionOrigin?.setup
    if (!active || !setup || appliedContinuation.current === navigationRequest) return
    if (pending) { setRouteIssue('Check the current original save before opening another application. Your draft and original request are kept.'); return }
    const ref = moteOrigin?.connection
    const record = records.find(item => item.config.connectionId === setup.connectionId && (!ref ||
      ref.connectionId === setup.connectionId && item.config.adapterId === ref.adapterId && sameConnectionApplication(item.config.application, ref.application)))
    if (!record) return
    appliedContinuation.current = navigationRequest
    continueMoteSetup(record, setup.source, navigationRequest?.moteConnectionOrigin?.hostingTarget ?? null)
  }, [active, navigationRequest, records, pending])
  useEffect(() => {
    if (!active || appliedRoute.current === navigationRequest || !applicationOrigin?.connection) return
    const connection = applicationOrigin.connection
    if (view === 'edit' && navigationRequest?.botOrigin && sameTarget && selected &&
        selected.config.adapterId === connection.adapterId && selected.config.connectionId === connection.connectionId &&
        sameConnectionApplication(selected.config.application, connection.application)) {
      appliedRoute.current = navigationRequest
      setRouteIssue('')
      return
    }
    if (pending) { setRouteIssue('Check the current original save before opening another application. Your draft and original request are kept.'); return }
    if (view === 'new' || view === 'edit') {
      setRouteIssue('Your draft is kept. Finish it or return to the bot list before choosing a saved bot.')
      return
    }
    if (moteOrigin && JSON.stringify(moteOrigin.hostingTarget) !== ownerKey) {
      setRouteIssue('Choose the original hosting Host to manage this Mote’s saved bot.')
      return
    }
    const record = platformRecords.find(record => record.config.connectionId === connection.connectionId && record.config.adapterId === connection.adapterId &&
      sameConnectionApplication(record.config.application, connection.application))
    if (!record || isLegacyLarkConnection(record.config) && !navigationRequest?.botOrigin) {
      if (view !== 'loading') setRouteIssue(`The requested application is not confirmed here: ${connection.application.domain} · ${connection.application.appId} · ${connection.connectionId}. Refresh the bot list to read this exact identity again. Your existing draft and results are kept.`)
      return
    }
    if (moteOrigin) setMoteSelection({ origin: moteOrigin, create: false })
    appliedRoute.current = navigationRequest; edit(record); setView('saved')
  }, [active, navigationRequest, records, view, selected])
  const manageOriginal = async (record: ConnectionRecord, original: ConnectionHostingTarget | null) => {
    if (!original) { setIssue('The original bot Host is not recorded. The original result is kept.'); return }
    if (JSON.stringify(original) === ownerKey) { saved(record, 'The original bot is saved.'); return }
    try {
      await retainManualConnectionIntent({ channel, target: original, draft: { view: 'saved', selectedConnectionId: record.config.connectionId, selectedAdapterId: record.config.adapterId, label: record.config.label, appId: record.config.application.appId, domain: record.config.application.domain, ...(record.config.application.issuer === undefined ? {} : { issuer: record.config.application.issuer }), enabled: record.config.enabled, ...(record.config.queryReactions ? { queryReactions: record.config.queryReactions } : {}) } })
      if (onOpenOriginalHost) onOpenOriginalHost(original)
      else setIssue(`This bot belongs to ${original.hostId}. Choose its original hosting Host above to manage it.`)
    } catch (error) { setIssue(presentError(error)) }
  }
  const reactionSupport = selected?.capabilities?.queryReactions
  const editing = view === 'new' || view === 'edit', dirty = !selected || label !== selected.config.label || enabled !== selected.config.enabled || !!botToken || !!appToken ||
    queryReactions?.waiting !== selected.config.queryReactions?.waiting || queryReactions?.delivered !== selected.config.queryReactions?.delivered ||
    (queryReactions?.clearAfterReply ?? true) !== (selected.config.queryReactions?.clearAfterReply ?? true)
  const restoringLegacy = !selected && legacyRename
  const originalLocator = restoration ?? readBotTaskLocator(useAppStore.getState().botTaskSelections[botTaskSelectionKey({ kind: 'enrollment' })])
  if (!hostingTarget) return <section className="connector-setup" data-owner-unconfirmed>
    <h3>Original bot Host not recorded</h3><p className="settings-group-note">The original request and draft are kept. Checking another Host cannot confirm this result. Choose a Host above to manage its bots separately.</p>
    {originalLocator ? <p>Original request · <code>{originalLocator.operationId}</code></p> : null}
    {pending ? <dl className="connector-identity"><div><dt>Original save</dt><dd><code>{pending.operationId}</code></dd></div><div><dt>Application</dt><dd><code>{pending.connection.application.appId}</code></dd></div></dl> : null}
    {initial.current ? <details className="connector-diagnostics"><summary>Saved draft</summary><dl className="connector-identity"><div><dt>Name</dt><dd>{initial.current.label}</dd></div><div><dt>Application</dt><dd><code>{initial.current.appId}</code></dd></div><div><dt>Platform</dt><dd>{initial.current.domain}</dd></div></dl></details> : null}
    {originalLocator ? <ConnectionRequestTrace hostingTarget={null} source={{ kind: restoration ? 'setup' : 'enrollment', operationId: originalLocator.operationId }} /> : null}
  </section>
  const listFeedback = listIssue ? <div className="connector-list-feedback" data-connection-list-issue>
    <p role="status" className="connector-check-feedback">Saved bots could not be refreshed. Existing bots and setup results are kept.</p>
    <Button type="button" onClick={() => void read()}><RefreshIcon size={14} />Refresh bot list</Button>
    <details className="connector-diagnostics"><summary>List error details</summary><p className="connector-enrollment__technical">{listIssue}</p></details>
  </div> : null
  return <div ref={pane} className="settings-pane-stack connector-onboarding" data-connector-settings>
    {routeIssue ? <div className="connector-list-feedback" data-channel-target-issue><p role="status" className="connector-issue">{routeIssue}</p>
      <button className="small-button" onClick={() => void read()}>Read requested application again</button></div> : null}
    {view === 'loading' ? <section className="connector-setup">
      <p className="settings-group-note" role="status">Reading saved bots…</p>
      <div className="connector-editor-actions"><Button type="button" variant="primary" onClick={manualOnly ? existing : startEnrollment}>{manualOnly ? 'Connect a bot' : 'Set up a bot'}</Button>{!manualOnly && <Button type="button" onClick={existing}>Connect an existing bot</Button>}</div>
    </section> : null}
    {view === 'mote' && moteSelection ? <section className="connector-mote-detail" data-connector-mote-detail>
      <Button type="button" className="connector-back" onClick={() => moteSelection.origin.connect ? onClose?.() : library()}><BackIcon size={14} />{moteSelection.origin.connect ? 'Return to Mote' : 'Back to Motes'}</Button>
      <header><h3>Bot for {moteSelection.origin.moteName}</h3><p>This bot represents your Mote in group conversations.</p></header>
      <MoteConnectionPanel key={JSON.stringify([moteSelection.origin.target, moteSelection.origin.topicId])} {...moteSelection.origin} active={active} createOnOpen={moteSelection.create} hostingTarget={hostingTarget} inSettings onContinueSetup={continueMoteSetup}
        suggestedConnection={moteSelection.suggestedConnection} {...(moteSelection.origin.connect && onClose ? { onSaved: onClose } : {})} onRead={() => {}}
        onCreateIntentConsumed={() => setMoteSelection(current => current?.origin === moteSelection.origin ? { ...current, create: false } : current)} onManageConnection={(record, original) => {
          if (routeMoteBot(record, original)) return
          if (pending) { setIssue('Check the current save before opening another application.'); return }
          edit(record); setView('saved')
        }} />
      {continuation ? <p role="status" className="connector-check-feedback">{management.catalog?.issue || (management.catalog?.value && !canContinueEnrollment ? 'The saved sign-in cannot be handed off here. Open this bot’s management to continue; the original setup is kept.' : 'Reading this bot’s setup options…')}</p> : null}
    </section> : null}
    {view === 'enrollment' ? <><Button type="button" className="connector-back" onClick={library}><BackIcon size={14} />Back to bots</Button><div className="connector-generic-context"><strong>Create a bot</strong><p className="settings-group-note">Use it with any Agent or choose it for a Mote.</p></div><BotEnrollmentPane enrollment={enrollment} onExisting={existing} onSaved={record => void manageOriginal(record, enrollment.originalTarget)} onContinue={canContinueEnrollment ? record => {
      const operation = enrollment.operation
      if (!operation?.configured || operation.configured.connection.config.connectionId !== record.config.connectionId) return
      management.handoff({ kind: 'enrollment', operationId: operation.operationId, expectedRevision: operation.revision })
      setSelected(record); setView('management')
    } : undefined} /></> : null}
    {view === 'library' ? <section className="connector-library" aria-label="Bots">
      <header className="connector-identities-heading"><div><h3>Your bots</h3></div><div className="connector-identities-heading__actions">{manualOnly ? <><button data-enrollment-existing className="primary-button" onClick={existing}>Connect a bot</button><button className="small-button" onClick={() => void openConsole()}>{manual?.consoleLabel ?? 'Developer console'} <LinkIcon size={12} /></button></> : <><button data-enrollment-new className="primary-button" onClick={startEnrollment}>Create bot</button><button data-enrollment-existing className="small-button" onClick={existing}>Connect existing bot</button></>}</div></header>
      <section className="connector-saved-identities" aria-label="Saved bots">
        <header><span className="connector-identity-count">{listIssue && !platformRecords.length ? 'Saved bot count unknown' : `${platformRecords.length} saved ${platformRecords.length === 1 ? 'bot' : 'bots'}`}</span><button className="small-button" onClick={() => { void read(); setLibraryRevision(value => value + 1) }}><RefreshIcon size={14} />Refresh</button></header>
        {saveNotice ? <p className="settings-group-note" role="status">{saveNotice}</p> : null}
        <ConnectionBotList records={platformRecords} source={connections.call} active={active && listSource === connections &&
          (!applicationOrigin?.connection || appliedRoute.current === navigationRequest || !!routeIssue)} readings={localMoteCatalog ? identities : null} listIssue={listIssue} onManage={record => { setMoteSelection(null); edit(record); setView('saved') }} />
        {listFeedback}
      </section>
      {localMoteCatalog ? <button type="button" className="connector-mote-entry" data-mote-directory onClick={() => { returnMote.current = null; setView('motes') }}>
        <span className="connector-mote-entry__mark"><MoteIcon size={20} /></span><span><strong>Use a bot with a Mote</strong><small>Choose a default for new groups, or create a bot with its name and avatar.</small></span><span className="connector-mote-entry__action">Choose Mote <ForwardIcon size={13} /></span>
      </button> : null}
      <RetainedIdentityRemovals adapterId={adapterId} hostingTarget={hostingTarget} readings={identities} active={active} onDeleted={receipt => {
        setRecords(records => records.filter(record => record.config.connectionId !== receipt.connectionId)); setSaveNotice('The original identity removal is confirmed. The remote application and original history are kept.'); setLibraryRevision(value => value + 1)
      }} />
    </section> : null}
    {view === 'motes' ? <section className="connector-mote-directory">
      <Button type="button" className="connector-back" onClick={library}><BackIcon size={14} />Back to bots</Button>
      <MoteIdentityCards readings={identities} records={records} recordsIssue={listIssue} onOpen={openMote} />
    </section> : null}
    {view === 'management' && !current && restoration ? <section className="connector-setup" data-management-restoring>
      <Button type="button" className="connector-back" onClick={library}><BackIcon size={14} />Back to bots</Button>
      <header><h3>Original bot setup</h3><p>Read the saved application and its selected original request.</p></header>
      <dl className="connector-identity"><div><dt>App ID</dt><dd><code>{restoration.scope.appId}</code></dd></div><div><dt>Original request</dt><dd><code>{restoration.operationId}</code></dd></div></dl>
      {restoreReading.pending ? <p role="status" data-management-activity aria-busy="true"><LoadingIcon size={14} animation="spin" /> Reading the original saved application…</p> : <><p role="status" className="connector-check-feedback">{restoreReading.issue}</p>{restoration.hostingTarget && JSON.stringify(restoration.hostingTarget) === ownerKey ? <button className="small-button" onClick={() => setRestoreAttempt(value => value + 1)}>Read original application again</button> : null}</>}
      <ConnectionRequestTrace hostingTarget={restoration.hostingTarget} source={{ kind: 'setup', operationId: restoration.operationId }} />
    </section> : null}
    {restoringLegacy && !pending && (editing || view === 'saved') ? <section className="connector-setup">
      <p role="status" className="settings-group-note">The original legacy Lark record is unconfirmed. Your saved draft is kept.</p>
      <div className="connector-editor-actions">
        <Button onClick={() => void read()}>Refresh bot list</Button>
        <Button onClick={library}>Back to bots</Button>
      </div>
    </section> : view === 'management' && current && !legacy ? <ConnectionManagementSetup record={current} model={management} platformLabel={platform(current.config.application.domain)} onBack={() => { setView('saved'); setIssue('') }} onLibrary={library} onConsole={() => openConsole(current.config.application.domain)} /> : editing || view === 'saved' && current ? <section className="connector-setup" data-connection-editor>
      {!pending ? <Button type="button" className="connector-back" disabled={busy} onClick={() => { moteSelection ? setView('mote') : library(); setIssue('') }}><BackIcon size={14} />{moteSelection ? 'Back to Mote bot' : 'Back to bots'}</Button> : null}
      {legacy ? <div className="connector-setup" data-legacy-connection>
        <header className="connector-setup__heading"><div>
          <h3 className="connector-editor-title">{legacy.config.label}</h3>
          <p>Legacy Lark record · {legacy.config.application.domain}</p>
        </div></header>
        <dl className="connector-identity">
          <div><dt>App ID</dt><dd><code>{legacy.config.application.appId}</code></dd></div>
          <div><dt>Adapter</dt><dd><code>{legacy.config.adapterId}</code></dd></div>
        </dl>
        <p className="settings-group-note">Only the name in AgentMux can change here. The built-in connector cannot send or receive messages with this legacy identity.</p>
        {saveNotice ? <p className="settings-group-note" role="status">{saveNotice}</p> : null}
      </div> : null}
      {editing ? <>
        {legacy || restoringLegacy ? <div className="connector-setup__fields"><label className="settings-field">
          <span>Name in AgentMux</span>
          <TextInput aria-label="Connection name" value={label} disabled={busy || !!pending} onChange={event => setLabel(event.target.value)} />
        </label></div> : <>
        <header className="connector-setup__heading"><span className="connector-setup__mark"><PlatformIcon size={22} /></span><div><h3 className="connector-editor-title">{selected ? 'Edit bot connection' : manual ? `Connect a ${manual.title} bot` : 'Connect an existing bot'}</h3><p>{selected ? 'Update the local name, credential or connection preference.' : moteOrigin?.connect ? `Add a bot for ${moteOrigin.moteName}.` : pair ? 'Enter both tokens from the same app.' : manual ? 'Paste a bot token to look up the bot and save its connection.' : 'Save its credentials, then check the connection and choose an Agent’s group.'}</p></div></header>
        {!selected ? <div className="connector-credentials-source"><div>{manual ? <><p>{manual.credentialHint}</p><p className="settings-group-note">{manual.createHint}</p></> : <><p>Find App ID and App Secret in <strong>Credentials & Basic Info</strong>.</p><details className="connector-first-bot"><summary>Don’t have a bot yet?</summary><p>Create a custom app in the developer console and add the Bot capability. Then return here with its credentials.</p></details></>}</div><Button type="button" onClick={() => void openConsole()}>Open {platform(domain)} console <LinkIcon size={12} /></Button></div> : null}
        <fieldset className="connector-setup__fields" disabled={busy}>
          {selected ? <dl className="connector-identity" aria-label="Saved application identity"><div><dt>Platform</dt><dd>{platform(domain)}</dd></div><div><dt>App ID</dt><dd><code>{appId}</code></dd></div></dl> : manualOnly ? null : <label className="settings-field connector-platform"><span>Platform</span><NativeSelect aria-label="Connection platform" value={domain} disabled={!!pending} onChange={event => setDomain(event.target.value)}><option value="open.feishu.cn">Feishu · 飞书</option><option value="open.larksuite.com">Lark</option></NativeSelect></label>}
          {!selected && !manual ? <label className="settings-field"><span>App ID</span><TextInput aria-label="Connection app ID" placeholder="cli_…" spellCheck={false} autoCapitalize="none" autoComplete="off" value={appId} disabled={!!pending} onChange={event => setAppId(event.target.value)} /></label> : null}
          {pair ? <>
            <label className="settings-field"><span>Bot token</span>
              <TextInput type="password" aria-label="Bot token" autoComplete="new-password" placeholder={pair.botPrefix + '…'} value={botToken} disabled={!!pending && !saveAbsent} onChange={event => setBotToken(event.target.value)} />
              <small className="settings-group-note">Identifies the workspace and bot.</small>
            </label>
            <label className="settings-field"><span>{pair.appLabel}</span>
              <TextInput type="password" aria-label={pair.appLabel} autoComplete="new-password" placeholder={pair.appPrefix + '…'} value={appToken} disabled={!!pending && !saveAbsent} onChange={event => setAppToken(event.target.value)} />
              <small className="settings-group-note">Requires connections:write for Socket Mode.</small>
            </label>
          </> : <label className="settings-field"><span>{selected ? `Replace ${manual?.credentialLabel ?? 'App Secret'}` : manual?.credentialLabel ?? 'App Secret'}</span><TextInput type="password" aria-label="Connection app secret" autoComplete="new-password" placeholder={selected ? 'Leave blank to keep the saved credential' : `Paste your ${manual?.credentialLabel ?? 'application secret'}`} value={botToken} disabled={!!pending && !saveAbsent} onChange={event => setBotToken(event.target.value)} /><small className="settings-group-note">Stored securely on this environment.</small></label>}
          {pair && selected ? <p className="settings-group-note">Leave both blank to keep saved tokens. App ID lists the workspace, app and bot IDs.</p> : null}
          {selected ? <label className="settings-field"><span>Name in AgentMux</span><TextInput aria-label="Connection name" value={label} disabled={!!pending} onChange={event => setLabel(event.target.value)} /></label> : null}
          <details className="connector-optional"><summary>Connection options</summary>{!selected ? <label className="settings-field"><span>Name in AgentMux <small>Optional</small></span><TextInput aria-label="Connection name" placeholder={`${platform(domain)} bot`} value={label} disabled={!!pending} onChange={event => setLabel(event.target.value)} /></label> : null}<label className="connector-enabled"><Switch aria-label="Connection enabled" checked={enabled} disabled={!!pending} onChange={event => setEnabled(event.target.checked)} /><span>Enable this application</span></label><p className="settings-group-note">Enabling starts the application connection. Choose which Agent and group to share separately.</p></details>
          {reactionSupport ? <fieldset className="connector-reaction-settings">
            <legend>Message reactions</legend>
            <div className="connector-reaction-settings__choices">
              {([['waiting', 'Waiting for delivery'], ['delivered', 'Delivered to Agent']] as const).map(([phase, title]) => {
                const value = queryReactions?.[phase]
                const platformDefault = reactionSupport.choices.find(choice => choice.id === reactionSupport[phase])?.label
                return <label className="settings-field" key={phase}>
                  <span>{title}</span>
                  <NativeSelect value={value === null ? 'off' : value ?? 'default'} disabled={!!pending} onChange={event => {
                    const value = event.target.value
                    const { [phase]: _previous, ...rest } = queryReactions ?? {}
                    setQueryReactions(value === 'default' ? rest : { ...rest, [phase]: value === 'off' ? null : value })
                  }}>
                    <option value="default">Default · {platformDefault}</option>
                    <option value="off">Off</option>
                    {reactionSupport.choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
                  </NativeSelect>
                </label>
              })}
            </div>
            <label className="connector-enabled"><Switch aria-label="Clear reactions after reply" checked={queryReactions?.clearAfterReply ?? true} disabled={!!pending}
              onChange={event => setQueryReactions({ ...queryReactions, clearAfterReply: event.target.checked })} />
              <span>Clear after the final reply is delivered</span>
            </label>
            <p className="settings-group-note">Applies to new messages for this bot.</p>
          </fieldset> : null}
        </fieldset>
        </>}
        <div className="connector-editor-actions">
          {pending ? <><button data-connection-save className="primary-button" disabled={busy} onClick={() => void (saveAbsent ? save() : reviewSave())}>{busy ? 'Checking save…' : saveAbsent ? 'Continue this save' : 'Check this save'}</button>{saveAbsent ? <button className="small-button" disabled={busy} onClick={() => void reviewSave()}>Check again</button> : null}</> : <><button data-connection-save className="primary-button" disabled={busy || !!selected && !dirty || !!legacy && !label.trim()} onClick={() => void save()}>{busy ? 'Saving…' : selected ? 'Save changes' : manual ? 'Connect bot' : 'Save application'}</button>{selected ? <button className="small-button" disabled={busy} onClick={() => setView('saved')}>Cancel editing</button> : null}</>}
          {pending && legacyRename && saveAbsent ? <>
            <Button disabled={busy} onClick={() => void reviewSave('review')}>Review latest record</Button>
            <Button disabled={busy} onClick={() => void reviewSave('leave')}>Leave without saving</Button>
          </> : null}
        </div>
      </> : legacy ? <div className="connector-editor-actions">
        <button type="button" className="small-button" disabled={busy} onClick={() => edit(legacy)}><EditIcon size={14} />Edit name</button>
      </div> : current ? <>
        <header className="connector-setup__heading"><span className="connector-setup__mark"><PlatformIcon size={22} /></span><div><h3 className="connector-editor-title">{current.config.label}</h3><p>{platform(current.config.application.domain)} bot application</p></div></header>
        {!localMoteCatalog ? <dl className="connector-identity"><div><dt>Application ID</dt><dd><code>{current.config.application.appId}</code></dd></div></dl> : <ConnectionIdentityFacts record={current} readings={identities} />}
        <ApplicationMemberAccess key={JSON.stringify([hostingTarget, current.config.connectionId, current.config.application, current.revision])} record={current} hostingTarget={hostingTarget} active={active} intent={draft()} />
        <ChannelMetadataPanel connections={connections} key={JSON.stringify([ownerKey, current.config.connectionId, current.config.application])} connection={current} active={active} />
        {saveNotice ? <p className="settings-group-note" role="status">{saveNotice}</p> : null}
        {!manualOnly && (management.selectedId || management.supported || management.choices.length || management.catalog?.issue) ? <div className="connector-next-step"><div><strong>Bot setup</strong><p>Account, messages, permissions and publishing.</p></div><button className="primary-button" data-management-open onClick={() => { setView('management') }}>Manage setup</button></div> : null}
        {manualOnly ? <ConnectionSetupResult hostingTarget={hostingTarget} connections={connections} record={current} active={active} onObserved={observedConnection} /> : <details className="connector-optional"><summary>Connection status and checks</summary><ConnectionSetupResult hostingTarget={hostingTarget} connections={connections} record={current} active={active} onObserved={observedConnection} /></details>}
        <div className="connector-editor-actions"><button className="small-button" disabled={busy} onClick={() => edit(current)}><EditIcon size={14} />Edit connection</button>{management.catalog?.issue ? <button className="small-button" onClick={() => void management.list()}>Check setup support</button> : null}</div>
        {manual ? <details className="connector-setup-help" data-channel-setup={channel}><summary>{manual.setupTitle}</summary><ol>{manual.steps.map(step => <li key={step}>{step}</li>)}</ol><p className="settings-group-note">{manual.limits}</p><button className="small-button" data-management-console onClick={() => void openConsole()}>Open {manual.consoleLabel} <LinkIcon size={12} /></button></details> : <><details className="connector-setup-help"><summary>Finish setup in {platform(current.config.application.domain)}</summary><ol><li>Enable the bot capability in your application.</li><li>In Events & Callbacks, choose persistent connection and add <code>im.message.receive_v1</code>.</li><li>Enable the messaging and group permissions required by the features you use, then publish the application.</li></ol><p className="settings-group-note">Keep this application enabled here while finishing event setup.</p><button className="small-button" data-management-console onClick={() => void openConsole(current.config.application.domain)}>Open {platform(current.config.application.domain)} console <LinkIcon size={12} /></button></details>{!manualOnly ? <ConnectionProfilePanel hostingTarget={hostingTarget} key={JSON.stringify([current.config.connectionId, current.config.application, current.revision])} record={current} /> : null}</>}
        <ConnectionIdentityRemoval hostingTarget={hostingTarget} key={JSON.stringify([current.config.connectionId, current.config.application])} record={current} readings={identities} active={active} onDeleted={receipt => {
          generation.current++; setRecords(records => records.filter(record => record.config.connectionId !== receipt.connectionId)); setSelected(null); setMoteSelection(null); setView('library'); setIssue(''); setSaveNotice('Identity removed from AgentMux. The remote bot application, Motes and original history are kept.'); setLibraryRevision(value => value + 1)
        }} />
      </> : null}
    </section> : null}
    {current && !legacy && navigation ? <div className="connector-editor-actions"><button className="small-button" data-connector-return-agent onClick={returnToAgent}>{originalAgent ? 'Return to Agent' : 'Choose an Agent'}</button><span className="settings-group-note">Connect a group from the Agent’s menu.</span></div> : null}
    {view !== 'library' ? listFeedback : null}
    {issue ? <p role="status" className="connector-issue">{issue}</p> : null}
  </div>
}

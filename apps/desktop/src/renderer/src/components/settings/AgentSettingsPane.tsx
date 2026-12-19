import { ExecutorModelUsage } from './ExecutorModelUsage'
import { ExecutorRemoval } from './ExecutorRemoval'
import { Button } from '@agentmux/client-ui/components/Button'
import { ExecutorLaunchPreview } from './ExecutorLaunchPreview'
import { ExecutorLaunchProfiles } from './ExecutorLaunchProfiles'
import { decodeProfiles, parseEnv, pendingRemovals, ProfileFieldError, rotationDraft, type RemovedProfile, type RotationDraft } from './executor-profile-draft'
import { ConfigConflict, configValuesEqual } from '../../../../shared/config-edit'
import { mintObjectId } from '@agentmux/core/object-id'
import { AGENT_AVATAR_BADGE_IDS, AGENT_AVATAR_BADGE_LABELS } from '../../../../shared/contracts'
import { AgentAvatar } from '../AgentAvatar'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { quote } from 'shlex'
import type { AgentExecutorConfig, AppConfig, AgentAvatarAppearance, AgentAvatarBadge } from '../../../../shared/contracts'
import { executorDetectionKey, useAppStore } from '../../store'
import { SettingsSaveBar, useSettingsSave } from './SettingsSaveBar'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { ComposerTextarea, NativeSelect, Switch, TextInput } from '@agentmux/client-ui/input'
import { withUnrestrictedLaunchArgs } from '@agentmux/core/provider-launch-options'
import { parseExecutorArgs } from '../../lib/executors'
export { parseExecutorArgs } from '../../lib/executors'
import { HostExecutorSettings, type HostExecutorDestination } from './HostExecutorSettings'
import { currentExecutorDetection, executorDetectionLabel } from '../../lib/executor-detection'
import { useResourceDrafts } from './use-resource-drafts'
import { SettingsResourceLibrary } from './SettingsResourceLibrary'
import { SelectionField } from '../SelectionField'
import { ProviderCatalogPane } from './ProviderCatalogPane'
import { ProviderComparisonPane } from './ProviderComparisonPane'
import { ProviderHooksPane, type ProviderHookDestination } from './ProviderHooksPane'
import { useSettingsDetailHeading } from './use-settings-detail-heading'
import { useSettingsLibraryView } from './use-settings-library-view'
import { api } from '../../lib/api'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { SettingsNavigationRequest } from '../SettingsNavigation'
import './settings-agents-editor.css'

const ThemeStatusCompletedIcon = semanticIconComponent('status.completed')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeStatusWarningIcon = semanticIconComponent('status.warning')
const ThemeStatusFailedIcon = semanticIconComponent('status.failed')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeActionCreateExecutorIcon = semanticIconComponent('action.create-executor')
const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeStatusUnrestrictedIcon = semanticIconComponent('status.unrestricted')
const ThemeObjectAgentIcon = semanticIconComponent('object.agent')
const ThemeObjectSkillIcon = semanticIconComponent('object.skill')


const NO_DETECTIONS: ReturnType<typeof useAppStore.getState>['executorDetections'] = {}

type ExecutorDraft = {
  label: string
  providerId: string
  command: string
  args: string
  env: string
  rotation: RotationDraft | undefined
  injectAgentMuxGuide: boolean
  terminalOnly?: true
  avatar?: AgentAvatarAppearance | undefined
}

type ProfileHistory = { providerId: string; rows: RemovedProfile[] }
type DeletedExecutor = { id: string; draft: ExecutorDraft; index: number; history?: ProfileHistory | undefined }

type PermissionReceipt = Record<string, Pick<AgentExecutorConfig, 'providerId' | 'args'> | undefined>

function toDraft(config: AgentExecutorConfig): ExecutorDraft {
  return {
    label: config.label,
    providerId: config.providerId,
    command: config.command,
    args: config.args.map(quote).join('\n'),
    env: JSON.stringify(config.env, null, 2),
    rotation: rotationDraft(config.rotation),
    injectAgentMuxGuide: config.injectAgentMuxGuide,
    ...(config.terminalOnly ? { terminalOnly: true } : {}),
    avatar: config.avatar
  }
}

function executorDrafts(executors: Record<string, AgentExecutorConfig>) {
  return Object.fromEntries(Object.entries(executors).map(([id, executor]) => [id, toDraft(executor)]))
}

type DraftField = ProfileFieldError | 'rotation' | 'label' | 'command' | 'args' | 'env'
function decodeExecutorDrafts(records: Record<string, ExecutorDraft>, onProblem?: (id: string, field: DraftField) => void): Record<string, AgentExecutorConfig> {
  return Object.fromEntries(Object.entries(records).map(([id, draft]) => {
    const label = draft.label.trim(), command = draft.command.trim()
    let field: DraftField = 'label'
    try {
      if (!label) throw new Error('Enter a name.')
      field = 'command'
      if (!command) throw new Error('Enter an executable.')
      field = 'args'
      const args = parseExecutorArgs(draft.args)
      field = 'env'
      const env = parseEnv(draft.env)
      field = 'rotation'
      return [id, { label, providerId: draft.providerId, command, args, env, injectAgentMuxGuide: draft.injectAgentMuxGuide,
        ...decodeProfiles(draft.rotation, 'configured'),
        ...(draft.terminalOnly ? { terminalOnly: draft.terminalOnly } : {}),
        ...(draft.avatar ? { avatar: draft.avatar } : {})
      }]
    } catch (cause) {
      onProblem?.(id, cause instanceof ProfileFieldError ? cause : field)
      throw new Error(`Executor ${id} · ${presentError(cause)}`)
    }
  }))
}

function statusCopy(state: ReturnType<typeof useAppStore.getState>['executorDetections'][string] | undefined) {
  const label = executorDetectionLabel(state)
  switch (state?.state) {
    case 'ready': return { label, icon: <ThemeStatusCompletedIcon size={13} /> }
    case 'checking': return { label, icon: <ThemeStatusLoadingIcon animation="spin" size={13} /> }
    case 'error': return { label, icon: <ThemeStatusWarningIcon size={13} /> }
    default: return { label, icon: <ThemeStatusFailedIcon size={13} /> }
  }
}

export function assertExecutorProviderIdentity(
  executorId: string,
  existing: AgentExecutorConfig | undefined,
  nextProviderId: string
): void {
  if (!existing || existing.providerId === nextProviderId) return
  throw new Error(
    `Executor ${executorId} already belongs to ${agentProviderLabel(existing.providerId)}. ` +
    'Create a new Executor to choose another Provider.'
  )
}

// Quote and split are one reversible codec. This is argv editing, with no shell execution
// or environment expansion; adding a flag must preserve every other literal argument.

export function AgentSettingsPane({ config, onSave, executorId, navigationRequest, onSubpageChange, active = true }: {
  active?: boolean
  navigationRequest?: SettingsNavigationRequest | undefined
  onSubpageChange?: ((field: string | undefined) => void) | undefined
  config: AppConfig
  executorId?: string | undefined
  onSave: (executors: Record<string, AgentExecutorConfig>, expected: Record<string, AgentExecutorConfig>) => Promise<Record<string, AgentExecutorConfig> | void>
}) {
  const [providerCatalog, setProviderCatalog] = useState<Awaited<ReturnType<typeof api.providers.templateCatalog>>>([])
  const detectExecutors = useAppStore((state) => state.detectExecutors)
  const initialHost = config.hosts.find(host => host.kind === 'local')?.id ?? 'local'
  const [filter, setFilter] = useState({ query: '', snapshot: new Set<string>() })
  const [selectedId, setSelectedId] = useState<string | null>(() => executorId ?? Object.keys(config.executors)[0] ?? null)
  const [providerId, setProviderId] = useState<string | null>(null)
  const { view, setView, narrow, host: pane, rememberFocus } = useSettingsLibraryView(active, 'library', 720)
  const [catalogRead, setCatalogRead] = useState<{ state: 'idle' | 'loading' | 'ready' | 'error'; error?: string }>({ state: 'idle' })
  const catalogPending = useRef(false)
  const mounted = useRef(true)
  const [pendingEdit, setPendingEdit] = useState<{ id: string; select: boolean; field?: 'provider' | DraftField } | null>(null)
  const [returnFocus, setReturnFocus] = useState<{ id: string | null } | null>(null)
  const [launchOpen, setLaunchOpen] = useState<Record<string, boolean>>({})
  const editor = useRef<HTMLDivElement>(null)
  const consumedNavigation = useRef<SettingsNavigationRequest | string | undefined>(undefined)
  const [hostId] = useState(initialHost)
  const [scope, setScope] = useState<'providers' | 'templates' | 'host'>(() =>
    navigationRequest?.field === 'providers' ? 'providers' : navigationRequest?.field === 'host-executors' ? 'host' : 'templates')
  const [hookDestination, setHookDestination] = useState<ProviderHookDestination>()
  const [providerDestination, setProviderDestination] = useState<{ hostId: string | undefined } | undefined>(() =>
    navigationRequest?.field === 'providers' ? { hostId: navigationRequest.hostId } : undefined)
  const [hostDestination, setHostDestination] = useState<HostExecutorDestination | undefined>(() =>
    navigationRequest?.field === 'host-executors' ? { hostId: navigationRequest.hostId } : undefined)
  const hookHost = config.hosts.find(host => host.id === hookDestination?.hostId)
  const [appliedRoute, setAppliedRoute] = useState(navigationRequest)
  if (appliedRoute !== navigationRequest) {
    setAppliedRoute(navigationRequest)
    if (navigationRequest?.field === 'providers') {
      setProviderDestination({ hostId: navigationRequest.hostId })
      setHookDestination(undefined)
      setScope('providers')
    }
    if (navigationRequest?.field === 'executors') setScope(current => current === 'providers' ? 'templates' : current)
    if (navigationRequest?.field === 'host-executors') {
      setHostDestination({ hostId: navigationRequest.hostId })
      setScope('host')
    }
  }
  useLayoutEffect(() => {
    onSubpageChange?.(scope === 'providers' ? 'providers' : 'executors')
  }, [onSubpageChange, scope])
  const savedDrafts = useMemo(() => executorDrafts(config.executors), [config.executors])
  const resource = useResourceDrafts(savedDrafts, undefined, 'providerId')
  const drafts = resource.value, setDrafts = resource.setValue
  const [deleted, setDeleted] = useState<DeletedExecutor[]>([])
  const lastDeleted = deleted.at(-1)
  const reviewAgain = useMemo(() => {
    const ids = new Set<string>()
    for (const { id } of deleted) {
      if (!configValuesEqual(resource.expected[id], savedDrafts[id])) ids.add(id)
    }
    for (const [id, baseline] of Object.entries(resource.expected)) {
      if (Object.hasOwn(savedDrafts, id) && baseline.providerId !== savedDrafts[id]!.providerId) ids.add(id)
    }
    return ids
  }, [deleted, resource.expected, savedDrafts])
  function keepMine() {
    resource.keepMine()
    if (!reviewAgain.size) return
    // Rebase other edits, but never carry a destructive confirmation or
    // private launch parameters over to an unrelated template.
    resource.useSaved([...reviewAgain])
    setDeleted(current => current.filter(entry => !reviewAgain.has(entry.id)))
    const restored = [...reviewAgain].find(id => Object.hasOwn(savedDrafts, id))
    if (restored) {
      setProviderId(savedDrafts[restored]!.providerId)
      setFilter({ query: '', snapshot: new Set<string>() })
      selectExecutor(restored)
    }
  }
  const [removedProfiles, setRemovedProfiles] = useState(() => new Map<string, ProfileHistory>())
  // Raw profile edits belong to this draft only. An external publication can
  // replace a clean template or bring back an ID while this pane stays open.
  useEffect(() => {
    if (!removedProfiles.size) return
    const next = new Map(removedProfiles)
    for (const [id, history] of removedProfiles) {
      const draft = Object.hasOwn(drafts, id) ? drafts[id] : undefined
      if (!draft || draft.providerId !== history.providerId) { next.delete(id); continue }
      const present = new Set(draft.rotation?.profiles.map(profile => profile.id))
      const rows = history.rows.filter(row => !present.has(row.profile.id))
      if (!rows.length) next.delete(id)
      else if (rows.length !== history.rows.length) next.set(id, { ...history, rows })
    }
    if ([...removedProfiles].some(([id, item]) => next.get(id) !== item)) setRemovedProfiles(next)
  }, [resource.expected, removedProfiles])
  function rememberRemovals(id: string, rows: RemovedProfile[], nextId = id, provider = drafts[id]!.providerId) {
    setRemovedProfiles(previous => {
      const next = new Map(previous)
      next.delete(id)
      if (rows.length) next.set(nextId, { providerId: provider, rows })
      return next
    })
  }
  const detectionKeys = useRef<string[]>([])
  const nextDetectionKeys = Object.keys(drafts).map(id => executorDetectionKey(hostId, id))
  if (nextDetectionKeys.length !== detectionKeys.current.length || nextDetectionKeys.some((key, index) => key !== detectionKeys.current[index])) {
    detectionKeys.current = nextDetectionKeys
  }
  const relevantDetectionKeys = detectionKeys.current
  const selectDetections = useMemo(() => {
    let source: typeof NO_DETECTIONS | undefined
    let selected = NO_DETECTIONS
    return (state: ReturnType<typeof useAppStore.getState>) => {
      if (!active || scope !== 'templates') return NO_DETECTIONS
      if (source === state.executorDetections) return selected
      source = state.executorDetections
      let next = selected
      for (const key of relevantDetectionKeys) {
        if (source[key] === selected[key]) continue
        if (next === selected) next = { ...selected }
        if (source[key]) next[key] = source[key]
        else delete next[key]
      }
      selected = next
      return selected
    }
  }, [active, scope, relevantDetectionKeys])
  const detections = useAppStore(selectDetections)
  const saveState = useSettingsSave()
  const [permissionSave, setPermissionSave] = useState<{
    executorId: string | undefined
    receipt?: PermissionReceipt
    partialFeedback?: string
  } | null>(null)
  const lastPermissionReceipt = permissionSave?.receipt
  const matchesSavedPermissions = useMemo(() => lastPermissionReceipt &&
    Object.entries(lastPermissionReceipt).every(([id, confirmed]) => {
      const current = Object.hasOwn(config.executors, id) ? config.executors[id] : undefined
      return current?.providerId === confirmed?.providerId && configValuesEqual(current?.args, confirmed?.args)
    }), [config.executors, lastPermissionReceipt])
  const savedPermissions = matchesSavedPermissions && saveState.state === 'saved' ? permissionSave : null
  const partialPermissionFeedback = matchesSavedPermissions ? permissionSave?.partialFeedback : undefined
  const bulkPermissionError = permissionSave?.partialFeedback ? saveState.error : ''
  const footerSave = bulkPermissionError || (saveState.state === 'saved' && permissionSave && !savedPermissions)
    ? { ...saveState, state: 'idle' as const, error: '' } : saveState
  const supportsBulkPermissions = Object.values(config.executors).some(executor => withUnrestrictedLaunchArgs(executor.providerId, []) !== null)
  const { saving } = saveState
  const dirty = resource.dirty
  // Detection is a user-visible probe, not a subscription to every result update. Tying
  // this effect to the result map retries a failed probe forever (a failed native call
  // leaves one executor without a result, so every state update starts another probe).
  // Re-run only when the host or the saved executor set changes; Refresh remains the
  // explicit retry path after an environment failure.
  const detectionTarget = useMemo(
    () => Object.keys(config.executors).sort().join('\0'),
    [config.executors]
  )
  const detectionHost = config.hosts.find((host) => host.id === hostId)
  const executors = useMemo(() => Object.entries(drafts).map(([id, draft]) => {
    let env: Record<string, string>
    try { env = parseEnv(draft.env) }
    catch { return { id, draft, detection: undefined } }
    return { id, draft, detection: currentExecutorDetection(
      detections[executorDetectionKey(hostId, id)], id, { ...draft, env }, detectionHost
    ) }
  }), [detectionHost, detections, drafts, hostId])
  const checking = executors.some((executor) => executor.detection?.state === 'checking')
  function filterExecutors(query: string): void {
    // Search chooses a stable set of editors. Renaming a found executor must not hide it mid-input.
    const normalized = query.trim().toLowerCase()
    setFilter({ query, snapshot: new Set(executors.filter(({ id, draft }) =>
      `${id} ${draft.label} ${draft.providerId} ${agentProviderLabel(draft.providerId)} ${draft.command}`
        .toLowerCase().includes(normalized)
    ).map(({ id }) => id)) })
  }
  const matches = (id: string) => !filter.query.trim() || filter.snapshot.has(id)
  const inProvider = (candidate: string) => providerId === null || candidate === providerId
  const scopedExecutors = executors.filter(({ draft }) => inProvider(draft.providerId))
  const visibleExecutors = scopedExecutors.filter(({ id }) => matches(id))

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  async function refreshProviders(): Promise<void> {
    if (catalogPending.current) return
    catalogPending.current = true
    setCatalogRead({ state: 'loading' })
    try {
      const catalog = await api.providers.templateCatalog()
      if (!mounted.current) return
      setProviderCatalog(catalog)
      setCatalogRead({ state: 'ready' })
    } catch (cause) {
      if (mounted.current) setCatalogRead({ state: 'error', error: presentError(cause) })
    } finally {
      catalogPending.current = false
    }
  }

  useEffect(() => {
    if (active && scope === 'templates' && providerCatalog.length === 0 && catalogRead.state === 'idle') void refreshProviders()
  }, [active, scope, providerCatalog.length, catalogRead.state])

  function selectProvider(next: string | null): void {
    setProviderId(next)
    setFilter({ query: '', snapshot: new Set<string>() })
    const current = drafts[selectedId ?? '']
    if (!current || (next !== null && current.providerId !== next)) {
      setSelectedId(executors.find(({ draft }) => next === null || draft.providerId === next)?.id ?? null)
    }
    setView('library')
  }

  useEffect(() => {
    if (!active || !detectionTarget) return
    void detectExecutors(hostId)
  }, [active, detectionTarget, detectExecutors, hostId])

  useEffect(() => {
    const request = navigationRequest?.section === 'agents' ? navigationRequest : executorId
    const targetId = typeof request === 'string' ? request : request?.executorId
    if (!active || !targetId || consumedNavigation.current === request) return
    consumedNavigation.current = request
    setSelectedId(targetId)
    setProviderId(drafts[targetId]?.providerId ?? config.executors[targetId]?.providerId ?? null)
    setView('editor')
    setScope('templates')
    setFilter({ query: '', snapshot: new Set<string>() })
    setPendingEdit({ id: targetId, select: false })
  }, [active, executorId, navigationRequest])

  useEffect(() => {
    if (!pendingEdit || pendingEdit.id !== selectedId) return
    if (pendingEdit.field instanceof ProfileFieldError) { setPendingEdit(null); return }
    const name = editor.current?.querySelector<HTMLInputElement>('input[data-executor-name]')
    const target = pendingEdit.field === 'rotation' ? editor.current?.querySelector<HTMLElement>('.launch-profiles__toggle')
      : pendingEdit.field && pendingEdit.field !== 'provider'
      ? editor.current?.querySelector<HTMLElement>(`[data-draft-field="${pendingEdit.field}"] input, [data-draft-field="${pendingEdit.field}"] textarea`)
      : pendingEdit.field === 'provider'
      ? editor.current?.querySelector<HTMLSelectElement>('[data-executor-provider]')
      : name ?? editor.current?.querySelector<HTMLElement>('.settings-resource-editor__empty')
    if (!target) return
    target.focus()
    if (target === name && pendingEdit.select) name.select()
    setPendingEdit(null)
  }, [pendingEdit, selectedId])

  function selectExecutor(id: string): void {
    setSelectedId(id)
    setView('editor')
    setPendingEdit({ id, select: false })
  }

  function undoDelete() {
    if (!lastDeleted || saving) return
    const { id, draft, index, history } = lastDeleted
    setDrafts(current => {
      const entries = Object.entries(current)
      entries.splice(index, 0, [id, draft])
      return Object.fromEntries(entries)
    })
    if (history) rememberRemovals(id, history.rows, id, draft.providerId)
    setDeleted(current => current.slice(0, -1))
    setFilter({ query: '', snapshot: new Set<string>() })
    setProviderId(draft.providerId)
    selectExecutor(id)
  }

  function removeExecutor(id: string): void {
    if (Object.hasOwn(resource.expected, id)) {
      const removed = { id, draft: drafts[id]!, index: Object.keys(drafts).indexOf(id), history: removedProfiles.get(id) }
      setDeleted(current => [...current, removed])
    }
    rememberRemovals(id, [])
    setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([candidate]) => candidate !== id)))
    const next = scopedExecutors.find((executor) => executor.id !== id)?.id ?? null
    setSelectedId(next)
    setFilter({ query: '', snapshot: new Set<string>() })
    setReturnFocus({ id: next })
    setView('library')
  }

  function updateAvatar(id: string, patch: AgentAvatarAppearance | undefined) {
    update(id, { avatar: patch })
  }

  function update(id: string, patch: Partial<ExecutorDraft>): void {
    setDrafts((current) => ({ ...current, [id]: { ...current[id]!, ...patch } }))
  }

  function createExecutorId(): string {
    let id: string
    do { id = mintObjectId() }
    while (Object.hasOwn(drafts, id) || Object.hasOwn(config.executors, id) || Object.hasOwn(resource.expected, id))
    return id
  }

  function chooseProvider(id: string, providerId: string): void {
    const draft = drafts[id]!
    if (saving || Object.hasOwn(resource.expected, id) || draft.providerId === providerId) return
    const previous = providerCatalog.find((provider) => provider.id === draft.providerId)
    const next = providerCatalog.find((provider) => provider.id === providerId)!
    const nextId = createExecutorId()
    rememberRemovals(id, removedProfiles.get(id)?.rows ?? [], nextId, providerId)
    setDrafts((current) => {
      const records = { ...current }
      records[nextId] = { ...records[id]!, providerId,
        command: draft.command === previous?.executable ? next.executable : draft.command }
      delete records[id]
      return records
    })
    setLaunchOpen((current) => {
      const records = { ...current, [nextId]: current[id] ?? false }
      delete records[id]
      return records
    })
    setFilter({ query: '', snapshot: new Set<string>() })
    setSelectedId(nextId)
    setProviderId(providerId)
    setView('editor')
    setPendingEdit({ id: nextId, select: false, field: 'provider' })
  }

  async function saveDrafts(): Promise<void> {
    await saveState.run(async () => {
      setPermissionSave(null)
      const expected = decodeExecutorDrafts(resource.expected)
      const executors = decodeExecutorDrafts(drafts, (id, field) => {
        setSelectedId(id)
        setProviderId(drafts[id]!.providerId)
        setFilter({ query: '', snapshot: new Set<string>() })
        setView('editor')
        if (field === 'env') setLaunchOpen(previous => ({ ...previous, [id]: true }))
        setPendingEdit({ id, select: false, field })
      })
      for (const [id, executor] of Object.entries(executors)) {
        assertExecutorProviderIdentity(id, Object.hasOwn(expected, id) ? expected[id] : undefined, executor.providerId)
        // Preserve unchanged environment from its authored baseline, never from fresher props.
        if (drafts[id]!.env === resource.expected[id]?.env) executor.env = expected[id]!.env
      }
      const submitted = resource.beginSave()
      let committed = false
      try {
        await onSave(executors, expected)
        committed = true
        setDeleted([])
        if (removedProfiles.size) setRemovedProfiles(current => {
          const next = new Map<string, ProfileHistory>()
          for (const [id, item] of current) {
            const pending = pendingRemovals(item.rows, removedProfiles.get(id)?.rows ?? [])
            if (pending.length) next.set(id, { ...item, rows: pending })
          }
          return next
        })
      } finally {
        submitted.finish(committed ? executorDrafts(executors) : undefined)
      }
    })
  }

  async function enableYolo(id?: string): Promise<void> {
    await saveState.run(async () => {
      if (id !== undefined && !Object.hasOwn(config.executors, id)) {
        setPermissionSave(null)
        const draft = drafts[id]!
        const args = withUnrestrictedLaunchArgs(draft.providerId, parseExecutorArgs(draft.args))!
        update(id, { args: args.map(quote).join('\n') })
        return
      }

      setPermissionSave({ executorId: id })
      // Author a change only to the saved argument fields. Equal before/after fields
      // pass through the ConfigOwner, including changes published during this save.
      const next = Object.fromEntries(Object.entries(config.executors).flatMap(([candidate, executor]) => {
        const args = id === undefined || candidate === id ? withUnrestrictedLaunchArgs(executor.providerId, executor.args) : null
        return args ? [[candidate, { ...executor, args }] as const] : []
      }))
      const ids = Object.keys(next)
      const expected = Object.fromEntries(ids.map(id => [id, config.executors[id]!]))
      // Reconcile just the saved targets against what was visible at submission.
      // Unsubmitted edits (even invalid text or a deletion) belong to the draft.
      const captured = Object.fromEntries(ids.map(id => [id,
        Object.hasOwn(resource.expected, id) ? resource.expected[id]! : toDraft(expected[id]!)
      ]))
      const submitted = resource.beginSave(captured, ids)
      let accepted: Record<string, ExecutorDraft> | undefined
      try {
        const committed = await onSave(next, expected)
        if (!committed) throw new Error('Launch permissions are unconfirmed. Review the saved executors before retrying.')
        // Only the arguments were submitted. Preserve the authored baselines of other
        // fields so an unrelated change cannot silently rebase their pending edits.
        const conflicts: Array<{ id: string; field: 'providerId' | 'args' }> = []
        const confirmed: string[] = []
        const receipt: PermissionReceipt = Object.fromEntries(ids.map(id => {
          const executor = Object.hasOwn(committed, id) ? committed[id] : undefined
          return [id, executor ? { providerId: executor.providerId, args: executor.args } : undefined]
        }))
        accepted = Object.fromEntries(ids.map(id => {
          const executor = receipt[id]
          const before = captured[id]!
          const providerChanged = executor && executor.providerId !== expected[id]!.providerId
          if (providerChanged || !executor || !configValuesEqual(executor.args, next[id]!.args)) {
            conflicts.push({ id, field: providerChanged ? 'providerId' : 'args' })
            return [id, before]
          }
          if (!configValuesEqual(expected[id]!.args, executor.args)) confirmed.push(id)
          // A previously authored draft keeps its expectation if these arguments
          // already changed before the permission action.
          return [id, before.args === expected[id]!.args.map(quote).join('\n')
            ? { ...before, args: executor.args.map(quote).join('\n') } : before]
        }))
        if (conflicts.length) {
          if (confirmed.length) {
            const scope = confirmed.length === 1 ? confirmed[0] : `${confirmed.length} executors`
            const fields = conflicts.some(conflict => conflict.field === 'providerId') ? 'the saved Provider and launch arguments' : 'saved launch arguments'
            setPermissionSave({ executorId: id, receipt, partialFeedback:
              `Launch permissions confirmed for ${scope}. Conflict for ${conflicts.map(conflict => conflict.id).join(', ')}. Review ${fields} before retrying.` })
          }
          throw new ConfigConflict(conflicts.map(({ id, field }) => `executors.${id}.${field}`).join(', '))
        }
        setPermissionSave({ executorId: id, receipt })
      } finally {
        submitted.finish(accepted)
      }
    })
  }

  function addExecutor(provider = providerId === null ? providerCatalog[0] : providerCatalog.find(entry => entry.id === providerId)): void {
    if (!provider) { void refreshProviders(); return }
    setScope('templates')
    const id = createExecutorId()
    setDrafts((current) => ({ ...current, [id]: {
      label: `${provider.label} ${Object.keys(current).length + 1}`, providerId: provider.id,
      command: provider.executable, args: '', env: '{}', rotation: undefined, injectAgentMuxGuide: true
    } }))
    setFilter({ query: '', snapshot: new Set<string>() })
    setSelectedId(id)
    setProviderId(provider.id)
    setView('editor')
    setPendingEdit({ id, select: true })
  }

  function backToExecutors() {
    setView('library')
    setReturnFocus({ id: selectedId })
  }
  const savedExecutor = selectedId !== null && Object.hasOwn(config.executors, selectedId) ? config.executors[selectedId] : undefined
  const displayedExecutor = useSettingsDetailHeading(active && scope === 'templates' && narrow && view === 'editor' && selectedId !== null && Object.hasOwn(drafts, selectedId) ? {
    title: savedExecutor ? `${savedExecutor.label} executor` : 'New executor',
    description: 'Global template', backLabel: 'All executors', onBack: backToExecutors
  } : null)
  const scopeControl = <label className="settings-compact-field"><span>Configure</span><SelectionField label="Executor configuration scope" value={scope === 'host' ? 'host' : 'templates'} options={[{ value: 'templates', label: 'Global templates' }, { value: 'host', label: 'On a Host' }]} searchable={false} onValueChange={value => setScope(value as 'templates' | 'host')} /></label>
  const executorCounts = Object.values(drafts).reduce<Record<string, number>>((counts, draft) => {
    counts[draft.providerId] = (counts[draft.providerId] ?? 0) + 1
    return counts
  }, {})
  function openHostExecutors(hostId: string, providerId: string, executorId?: string) {
    setHostDestination({ hostId, providerId, executorId })
    setHookDestination(undefined)
    setScope('host')
  }
  return (
    <div ref={pane} className="settings-agent-pane" data-editor-view={scope === 'templates' ? view : scope}>
      <ProviderComparisonPane hosts={config.hosts} active={active && scope === 'providers' && !hookDestination}
        destination={providerDestination} onExecutors={openHostExecutors}
        onHooks={(hostId, providerId, label) => setHookDestination({ hostId, providerId, label })}
        maintenance={() => <details className="provider-skill-versions">
          <summary className="small-button" data-provider-skill-versions><ThemeObjectSkillIcon size={14} /> Skill versions <ThemeNavigationDownIcon size={12} /></summary>
          <div className="provider-skill-versions__detail" data-provider-skill-help>
            In the original Session, open <strong>Skills</strong> in the message composer to see each file’s declared version and source. Update the Skill through its original source.
          </div>
        </details>} />
      {scope === 'providers' && hookDestination ? <ProviderHooksPane key={JSON.stringify([hookDestination.hostId, hookDestination.providerId])}
        active={active} destination={hookDestination} host={hookHost} workspaces={config.workspaces}
        onBack={() => setHookDestination(undefined)} onExecutor={openHostExecutors} /> : null}
      <div className="settings-pane-toolbar settings-agent-toolbar" data-settings-field="executors" hidden={scope === 'providers'}>
        {scopeControl}
        <span className="settings-resource-count">{scope === 'templates' ? `${executors.length} global ${executors.length === 1 ? 'template' : 'templates'} · Checked on ${detectionHost?.label ?? hostId}` : null}</span>
      </div>
      <div className="settings-agent-body" data-settings-field="host-executors" hidden={scope !== 'host'}><HostExecutorSettings config={config} active={active && scope === 'host'}
        destination={hostDestination} onHooks={(hostId, providerId, executorId) => {
          setProviderDestination({ hostId })
          setHookDestination({ hostId, providerId, executorId, label: providerCatalog.find(provider => provider.id === providerId)?.label ?? agentProviderLabel(providerId) })
          setScope('providers')
        }} /></div>
      <div hidden={scope !== 'templates'} className="settings-agent-templates">
        <ProviderCatalogPane entries={providerCatalog} read={catalogRead} executorCounts={executorCounts}
          selectedId={providerId} onSelect={selectProvider} onRefresh={() => void refreshProviders()} />
        <div className="settings-resource-workbench settings-executor-detail-layout" data-resource-view={view}>
          <div className="settings-pane-toolbar settings-executor-toolbar">
            <strong>Executors <span>{visibleExecutors.length}{filter.query.trim() ? ` of ${scopedExecutors.length}` : ''}</span></strong>
            <button className="icon-button" aria-label="Refresh saved executor availability" title={`Refresh saved commands on ${detectionHost?.label ?? hostId}`} disabled={checking} onClick={() => void detectExecutors(hostId)}>{checking ? <ThemeStatusLoadingIcon animation="spin" size={14} /> : <ThemeActionRefreshIcon size={14} />}</button>
            <button className="small-button" disabled={saving} onClick={() => addExecutor()}><ThemeActionCreateExecutorIcon size={13} /> Add executor</button>
          </div>
          <div className="settings-resource-split" onFocusCapture={event => rememberFocus((event.target as HTMLElement).closest('.settings-resource-editor') ? 'editor' : 'library')}>
        <SettingsResourceLibrary label="Executors" selectedId={selectedId} query={filter.query} onQuery={filterExecutors} onSelect={selectExecutor} focusRequest={returnFocus}
          items={visibleExecutors.map(({ id, draft, detection }) => ({
            id, name: draft.label, detail: draft.rotation ? `${draft.rotation.profiles.length} ${draft.rotation.profiles.length === 1 ? "profile" : "profiles"} · ${draft.command}` : draft.command,
            mark: <AgentAvatar providerId={draft.providerId} executorId={id} label={draft.label} appearance={draft.avatar ?? (config.appearance.agentAvatars && Object.hasOwn(config.appearance.agentAvatars, id) ? config.appearance.agentAvatars[id] : undefined) ?? {}} size={20} />,
            status: <>{!configValuesEqual(drafts[id], resource.expected[id]) ? <span className="settings-dirty-dot" title="Unsaved changes" /> : null}<span className={`settings-resource-row__check check-pill--${detection?.state ?? 'idle'}`} role="img" aria-label={`${draft.rotation ? 'Base · ' : ''}${statusCopy(detection).label}`} title={`${draft.rotation ? 'Base · ' : ''}${statusCopy(detection).label} · ${detectionHost?.label ?? hostId}`}>{statusCopy(detection).icon}</span></>,
          }))} />
        <div ref={editor} className="settings-resource-editor">
          {displayedExecutor ? null : <button className="small-button settings-resource-back" onClick={backToExecutors}><ThemeNavigationBackIcon size={13} />All executors</button>}
          {selectedId && !visibleExecutors.some(({ id }) => id === selectedId) && drafts[selectedId] ? <p className="settings-filter-notice">This executor is outside your search. <button type="button" onClick={() => setFilter({ query: '', snapshot: new Set<string>() })}>Show in list</button></p> : null}
        {executors.filter(({ id }) => id === selectedId).map(({ id, draft, detection }) => {
          const status = statusCopy(detection)
          const saved = Object.hasOwn(config.executors, id)
          const editing = active && scope === 'templates' && (!narrow || view === 'editor')
          const history = removedProfiles.get(id)
          // Effective appearance is a projection; the editable baseline remains the Executor DTO.
          const legacy = config.appearance.agentAvatars
          const avatar = draft.avatar ?? (legacy && Object.hasOwn(legacy, id) ? legacy[id] : undefined)
          return (
            <section className="agent-settings-card" key={id} id={`executor-settings-${id}`} data-resource-editor={id}>
              <header className="settings-resource-editor__header">
                <span className="agent-provider-mark"><AgentAvatar providerId={draft.providerId} executorId={id} label={draft.label} appearance={avatar ?? {}} size={20} /></span>
                <label data-draft-field="label" className="settings-executor-name"><span>Name</span><TextInput data-executor-name value={draft.label} onChange={(event) => update(id, { label: event.target.value })} />{displayedExecutor || saved ? null : <small>{agentProviderLabel(draft.providerId)} executor · Global template</small>}</label>
                <em className={`check-pill check-pill--${detection?.state ?? 'idle'}`}>{status.icon}{draft.rotation ? 'Base · ' : null}{status.label}</em>
              </header>
              <div className="agent-settings-fields">
                {detection?.detail ? <p className="settings-inline-error">{detection.detail}</p> : null}
                {Object.hasOwn(resource.expected, id) ? <dl className="settings-executor-identity"><div><dt>Provider</dt><dd>{agentProviderLabel(draft.providerId)}</dd></div><div><dt>Executor ID</dt><dd><code>{id}</code></dd></div></dl> :
                  <label><span>Provider</span><NativeSelect data-executor-provider disabled={saving} value={draft.providerId} onChange={(event) => chooseProvider(id, event.target.value)}>{!providerCatalog.some(provider => provider.id === draft.providerId) ? <option value={draft.providerId}>{agentProviderLabel(draft.providerId)} · current draft</option> : null}{providerCatalog.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}</NativeSelect></label>}
                {saved && detectionHost && <ExecutorModelUsage active={editing}
                  hostId={hostId} executorId={id} providerId={draft.providerId} />}
                <ExecutorLaunchProfiles key={draft.providerId} active={editing} owner={draft.label.trim() || id} value={draft.rotation}
                  removed={history?.providerId === draft.providerId ? history.rows : undefined}
                  onChange={(rotation, removed) => {
                    update(id, { rotation })
                    if (removed) rememberRemovals(id, removed)
                  }}
                  target={draft.rotation && editing && detectionHost &&
                    configValuesEqual(draft, savedDrafts[id]) ? { host: detectionHost, executorId: id, providerId: draft.providerId } : undefined}
                  problem={pendingEdit?.id === id && pendingEdit.field instanceof ProfileFieldError ? pendingEdit.field : undefined} />
                <label data-draft-field="command"><span>{draft.rotation ? 'Base executable' : 'Executable'}</span><TextInput aria-label="Executor executable" value={draft.command} onChange={(event) => update(id, { command: event.target.value })} /></label>
                <p className="settings-group-note">One executable name or path, without arguments or shell quotes. Paths may contain spaces.</p>
                <label data-draft-field="args"><span>{draft.rotation ? 'Base arguments' : 'Arguments'} <small>shell-style quoting</small></span><ComposerTextarea aria-label="Executor arguments" value={draft.args} onValueChange={(value) => update(id, { args: value })} placeholder={'--model "model name" --effort high'} rows={2} /></label>
                <ExecutorLaunchPreview command={draft.command} args={draft.args} base={!!draft.rotation} />
                <p className="settings-group-note">{draft.rotation ? 'Availability checks the saved base executable only.' : 'Used for new sessions. Running agents keep their current configuration. Save changes before checking availability.'}</p>
                {Object.hasOwn(resource.expected, id) ? <div><button type="button" className="small-button" onClick={() => { setHostDestination({ executorId: id }); setScope('host') }}>View Host Executor</button></div> : null}
                <div className="agent-avatar-settings__row">
                  <span className="agent-avatar-settings__name"><strong>Appearance</strong><small>Recognize this executor across your workspace</small></span>
                  <label>Tint<input type="color" aria-label={`${draft.label} avatar tint`} value={avatar?.tint ?? '#8ab4f8'} onChange={(event) => updateAvatar(id, { ...avatar, tint: event.target.value })} /></label>
                  <label>Icon<NativeSelect aria-label={`${draft.label} avatar icon`} value={avatar?.badge ?? ''} onChange={(event) => { const next = { ...avatar }; if (event.target.value) next.badge = event.target.value as AgentAvatarBadge; else delete next.badge; updateAvatar(id, next) }}><option value="">None</option>{AGENT_AVATAR_BADGE_IDS.map((badge) => <option key={badge} value={badge}>{AGENT_AVATAR_BADGE_LABELS[badge]}</option>)}</NativeSelect></label>
                  <Button type="button" aria-label={`Reset ${draft.label} avatar`} disabled={!avatar?.tint && !avatar?.badge} onClick={() => updateAvatar(id, {})}>Reset</Button>
                </div>
                <details className="settings-launch-config" open={launchOpen[id] ?? false} onToggle={(event) => { const open = event.currentTarget.open; setLaunchOpen((current) => current[id] === open ? current : { ...current, [id]: open }) }}>
                  <summary><span><strong>Advanced</strong><small>Environment variables, guide, and permissions</small></span><ThemeNavigationDownIcon size={14} /></summary>
                  <div className="settings-launch-config__fields">
                    <p className="settings-group-note">Used for new sessions. Running agents keep their current configuration.</p>
                    {!config.executors[id] ? <p className="settings-group-note">Executor ID: <code>{id}</code>. Provider and ID are fixed after saving.</p> : null}
                        <label data-draft-field="env"><span>Environment variables <small>JSON object · values stay literal</small></span><ComposerTextarea value={draft.env} onValueChange={(value) => update(id, { env: value })} placeholder={'{"API_BASE": "https://example.test"}'} rows={3} /></label>
                    <label className="agent-guide-toggle"><Switch checked={draft.injectAgentMuxGuide} onChange={(event) => update(id, { injectAgentMuxGuide: event.target.checked })} /><span><strong>AgentMux guide</strong><small>Help this agent use your views, tabs, and configured executors.</small></span></label>
                    {withUnrestrictedLaunchArgs(draft.providerId, []) ? <div className="settings-launch-action">
                      <span role="status">{saved && savedPermissions?.executorId === id ? 'Launch permissions saved for this executor.' : saved
                        ? (draft.rotation ? 'Saves permissions in the base arguments. Profiles that replace arguments keep their own permissions.' : 'Skip permission prompts on future launches. Saves this executor’s launch permissions using its saved arguments.')
                        : 'Add launch permissions to this draft. They take effect after saving the executor.'}</span>
                      <Button type="button" disabled={saving} onClick={() => void enableYolo(id)}><ThemeStatusUnrestrictedIcon size={13} /> {saved ? 'Enable YOLO' : 'Add YOLO to draft'}</Button>
                    </div> : null}
                  </div>
                </details>
                <ExecutorRemoval active={editing} busy={saving}
                  target={{ kind: 'template', executorId: id, draft, expected: Object.hasOwn(resource.expected, id) ? resource.expected[id] : undefined, saved: saved ? savedDrafts[id] : undefined }}
                  onConfirm={target => removeExecutor(target.executorId)} />
              </div>
            </section>
          )
        })}
          {!executors.some(({ id }) => id === selectedId) ? <div className="settings-resource-editor__empty" tabIndex={-1} role="status"><ThemeObjectAgentIcon size={28} aria-hidden="true" /><strong>{selectedId ? 'Executor unavailable' : scopedExecutors.length ? 'Choose an executor' : 'No executors for this provider'}</strong><p>{selectedId ? 'This executor is no longer in the configuration. Select another, or add a new one.' : 'Create a launch configuration with its own command, arguments and appearance.'}</p>{!selectedId ? <button className="small-button" disabled={saving} onClick={() => addExecutor()}>Add executor</button> : null}</div> : null}
          {supportsBulkPermissions || bulkPermissionError ? <details className="settings-bulk-actions">
            <summary>Launch actions {bulkPermissionError ? <small>Review conflict</small> : null}<ThemeNavigationDownIcon size={13} /></summary>
            {supportsBulkPermissions ? <div className="settings-launch-action" data-bulk-partial={partialPermissionFeedback ? '' : undefined}>
              <span role="status">{partialPermissionFeedback ? <>
                {partialPermissionFeedback}{dirty ? ' Unsaved edits are kept.' : null}
              </> : savedPermissions && savedPermissions.executorId === undefined
                ? 'Launch permissions saved for supported executors.'
                : 'Saves launch permissions for supported, saved executors. Other edits stay in the draft.'}</span>
              <button className="small-button" disabled={saving} onClick={() => void enableYolo()}><ThemeStatusUnrestrictedIcon size={13} /> Enable YOLO for supported executors</button>
            </div> : null}
            {bulkPermissionError ? <details className="settings-bulk-conflict">
              <summary>Conflict details</summary>
              <p>{bulkPermissionError}</p>
            </details> : null}
          </details> : null}
        </div>
          </div>
          </div>
        </div>
      <div className="settings-agent-save" hidden={scope !== 'templates'}>
        {footerSave.conflict && reviewAgain.size > 0 && <p className="settings-group-note" role="status">
          “Keep mine” reloads {[...reviewAgain].join(', ')} for review because the saved templates changed. Other edits stay in the draft.
        </p>}
        {lastDeleted && <div className="launch-profiles__removed" role="status">
          <span>Delete “{lastDeleted.draft.label.trim() || lastDeleted.id}” on save{deleted.length > 1 && ` · ${deleted.length} executors`}</span>
          <Button type="button" disabled={saving} onClick={undoDelete}>Undo</Button>
        </div>}
        <SettingsSaveBar save={footerSave} dirty={dirty} resolution={permissionSave ? undefined : {
          keepMine, useSaved: () => { setRemovedProfiles(new Map()); setDeleted([]); resource.useSaved() }
        }} label="Save all executors" onSave={() => void saveDrafts()} />
      </div>
    </div>
  )
}

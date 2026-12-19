import { ExecutorModelUsage } from './ExecutorModelUsage'
import { ExecutorRemoval, type RegistrationRemoval } from './ExecutorRemoval'
import { missingExecutableLabel } from '../../lib/executor-detection'
import { HostExecutorProbe } from './HostExecutorProbe'
import { ExecutorLaunchPreview } from './ExecutorLaunchPreview'
import { ExecutorLaunchProfiles, HostLaunchProfiles } from './ExecutorLaunchProfiles'
import { decodeProfiles, parseEnv, pendingRemovals, ProfileFieldError, type RemovedProfile, type RotationDraft } from './executor-profile-draft'
import { ComposerTextarea, NativeSelect, Switch, TextInput } from '@agentmux/client-ui/input'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
import { useEffect, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { configValuesEqual } from '../../../../shared/config-edit'
import type { AppConfig, HostConfig, HostExecutorConfiguration } from '../../../../shared/contracts'
import { api } from '../../lib/api'
import { useAppStore } from '../../store'
import { hostExecutorInventoryMatches, parseExecutorArgs } from '../../lib/executors'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { AgentAvatar } from '../AgentAvatar'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { SettingsResourceLibrary } from './SettingsResourceLibrary'
import { ServiceWindowNotice } from '../ServiceWindowNotice'
import { useSettingsDetailHeading } from './use-settings-detail-heading'
import { useSettingsLibraryView } from './use-settings-library-view'

const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeActionRegisterCommandIcon = semanticIconComponent('action.register-command')
const ThemeObjectAgentIcon = semanticIconComponent('object.agent')
const ThemeActionCancelIcon = semanticIconComponent('action.cancel')
const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')


type RegistrationDraft = {
  executorId: string; label: string; providerId: string; command: string
  args: string; env: string; guide: boolean; rotation?: RotationDraft | undefined
}
type Registration = {
  host: HostConfig | undefined
  filter: string | undefined
  adding: boolean
  saving?: boolean
  error?: string | null
  problem?: ProfileFieldError | undefined
  value: RegistrationDraft
  removed?: RemovedProfile[] | undefined
  accepted?: { host: HostConfig | undefined; value: RegistrationDraft; receipt: HostExecutorConfiguration }
}

export type HostExecutorDestination = { hostId?: string | undefined; providerId?: string | undefined; executorId?: string | undefined }

/** Read the executing Host's registry. Registration is an explicit complete configuration. */
export function HostExecutorSettings({ config, active, destination, onHooks }: {
  config: AppConfig; active: boolean; destination?: HostExecutorDestination | undefined
  onHooks?: ((hostId: string, providerId: string, executorId: string) => void) | undefined
}) {
  const { view, setView, narrow, host: pane, editor, rememberFocus, openEditor, returnToLibrary } =
    useSettingsLibraryView(active, destination?.executorId ? 'editor' : 'library', 720)
  const [hostId, setHostId] = useState(() => destination?.hostId ?? config.workspaces.find(workspace => workspace.id === useAppStore.getState().activeWorkspaceId)?.hostId ?? config.hosts[0]?.id ?? '')
  const inventory = useAppStore(state => state.hostExecutorInventories[hostId])
  const detect = useAppStore(state => state.discoverHostExecutors)
  const hostProviders = useAppStore(state => state.providerCatalogsByHost?.[hostId])
  const host = config.hosts.find(item => item.id === hostId)
  // A Host ID can survive a route change, and the last store publication can outlive that route.
  const publications = useRef(new Map<string, { host: HostConfig; value: typeof hostProviders }>())
  if (host && hostProviders && publications.current.get(hostId)?.value !== hostProviders) {
    publications.current.set(hostId, { host, value: hostProviders })
  }
  const published = publications.current.get(hostId)
  const [catalog, setCatalog] = useState<{ host: HostConfig; baseline: typeof hostProviders; providers: NonNullable<typeof hostProviders> }>()
  const catalogRequest = useRef(0)
  const providers = catalog && catalog.baseline === hostProviders && sameHostConnectionConfiguration(catalog.host, host)
    ? catalog.providers : published && sameHostConnectionConfiguration(published.host, host) ? hostProviders ?? [] : []
  const [selected, setSelected] = useState<string | null>(destination?.executorId ?? null)
  const [query, setQuery] = useState('')
  const [providerFilter, setProviderFilter] = useState(destination?.providerId)
  // Scope the entire edit, including pending writes and delayed errors, to the actual route.
  const [registrations, setRegistrations] = useState<Registration[]>([])
  const matches = (entry: Registration) => entry.filter === providerFilter && sameHostConnectionConfiguration(entry.host, host)
  const registration = registrations.find(matches)
  const blank: Registration = { host, filter: providerFilter, adding: false, value: {
    executorId: '', label: '', providerId: providerFilter ?? providers[0]?.id ?? '', command: '', args: '', env: '{}', guide: true
  } }
  function setRegistration(change: (entry: Registration) => Registration) {
    if (!host) return
    setRegistrations(all => {
      const current = all.find(matches)
      return current ? all.map(entry => entry === current ? change(entry) : entry) : [...all, change(blank)]
    })
  }
  const { adding, accepted, saving = false, error } = registration ?? blank
  const draft = registration?.value ?? blank.value
  const value = draft.providerId ? draft : { ...draft, providerId: blank.value.providerId }
  const { executorId, label, providerId, command, args, env, guide } = value
  const validProvider = providers.some(provider => provider.id === providerId)
  const currentTarget = useRef({ host, providerFilter })
  currentTarget.current = { host, providerFilter }
  const update = (patch: Partial<RegistrationDraft>) => setRegistration(current => ({ ...current, value: { ...value, ...patch } }))
  const setAdding = (adding: boolean) => setRegistration(current => ({ ...current, adding }))
  const setSaving = (saving: boolean) => setRegistration(current => ({ ...current, saving }))
  const setError = (error: string | null) => setRegistration(current => ({ ...current, error }))
  function changeHost(id: string) {
    const next = config.hosts.find(item => item.id === id)
    if (adding && next) setRegistrations(all => {
      const existing = all.find(entry => !entry.filter && sameHostConnectionConfiguration(entry.host, next))
      return existing ? all.map(entry => entry === existing ? { ...entry, adding: true } : entry)
        : [...all, { ...blank, host: next, filter: undefined, adding: true, value: { ...blank.value, providerId: '' } }]
    })
    setHostId(id); setProviderFilter(undefined); setSelected(null); setView('library'); setQuery('')
  }
  useEffect(() => {
    if (!destination) return
    if (destination.hostId) setHostId(destination.hostId)
    setProviderFilter(destination.providerId)
    setSelected(destination.executorId ?? null)
    setView(destination.executorId ? 'editor' : 'library')
    setQuery('')
    if (destination.executorId) setRegistrations(all => all.map(entry => entry.host?.id === (destination.hostId ?? hostId)
      && entry.filter === destination.providerId ? { ...entry, adding: false } : entry))
  }, [destination])
  const [removalError, setRemovalError] = useState<{ host: HostConfig; executorId: string; detail: string } | null>(null)
  const acceptedHost = accepted && accepted.receipt.routeHostId === hostId && sameHostConnectionConfiguration(accepted.host, host)
  const acceptedTarget = acceptedHost && accepted.receipt.executor.executorId === executorId
  // This panel always reads the Core registry, including on the receiving local Host.
  const observed = hostExecutorInventoryMatches(inventory, host) ? inventory : undefined
  const descriptors = observed?.result?.executors ?? []
  const queryText = query.toLowerCase()
  const visibleDescriptors = descriptors.filter(item => (!providerFilter || item.providerId === providerFilter) &&
    `${item.label} ${item.executorId} ${item.command}`.toLowerCase().includes(queryText))
  const selectedExecutor = descriptors.find(item => item.executorId === selected && (!providerFilter || item.providerId === providerFilter))
  const checking = observed?.state === 'checking'
  const compactDetail = narrow && view === 'editor' && !adding && Boolean(selectedExecutor)
  function backToExecutors() {
    returnToLibrary(() => Array.from(pane.current?.querySelectorAll<HTMLButtonElement>('[data-resource-row]') ?? [])
      .find(row => row.dataset.resourceRow === selected) ?? pane.current?.querySelector<HTMLInputElement>('[aria-label="Filter host executors"]') ?? null)
  }
  const displayedExecutor = useSettingsDetailHeading(active && compactDetail && selectedExecutor ? {
    title: `${selectedExecutor.label} executor`, description: host?.label ?? hostId, backLabel: 'All executors', onBack: backToExecutors
  } : null)
  useEffect(() => {
    if (active && host && !hostExecutorInventoryMatches(inventory, host)) void refresh()
  }, [active, hostId, host, inventory])
  async function refresh() {
    if (host && !checking) await detect(hostId)
  }
  async function register() {
    if (saving || !host || !validProvider) return
    const submitted = value
    const submittedHost = host
    setRegistration(current => ({ ...current, value: submitted, saving: true, error: null, problem: undefined }))
    try {
      const receipt = await api.executors.register(hostId, { executorId, ...(acceptedTarget ? { expectedRevision: accepted.receipt.executor.configRevision } : {}), config: { label, providerId, command, args: parseExecutorArgs(args),
        env: parseEnv(env), ...decodeProfiles(value.rotation, 'registered'), injectAgentMuxGuide: guide } })
      if (sameHostConnectionConfiguration(currentTarget.current.host, host) && currentTarget.current.providerFilter === providerFilter) {
        setSelected(submitted.executorId)
        setQuery('')
      }
      setRegistration(current => ({ ...current, adding: !configValuesEqual(current.value, submitted),
        removed: pendingRemovals(current.removed ?? [], registration?.removed ?? []),
        accepted: { host: submittedHost, value: submitted, receipt } }))
      await refresh()
    } catch (cause) {
      setRegistration(current => ({ ...current, error: presentError(cause), problem: cause instanceof ProfileFieldError ? cause : undefined }))
    } finally { setSaving(false) }
  }
  async function unregister(submitted: RegistrationRemoval) {
    if (saving || !submitted.registrationRevision || !sameHostConnectionConfiguration(submitted.host, host)) return
    setSaving(true); setError(null); setRemovalError(null)
    try {
      await api.executors.unregister({ hostId: submitted.host.id, executorId: submitted.executorId, expectedRegistrationRevision: submitted.registrationRevision })
      setRegistration(current => {
        if (current.accepted?.receipt.executor.executorId !== submitted.executorId) return current
        const { accepted: _removed, ...remaining } = current
        return remaining
      })
      await refresh()
    } catch (cause) { setRemovalError({ host: submitted.host, executorId: submitted.executorId, detail: presentError(cause) }) }
    finally { setSaving(false) }
  }
  return <div ref={pane} className="settings-pane-stack settings-host-executors" aria-label="Host executors" data-compact-detail={compactDetail || undefined}>
    <div className="settings-pane-toolbar" hidden={compactDetail}>
      <label className="settings-compact-field"><span>Run on</span><NativeSelect aria-label="Executor Host" value={hostId} onChange={event => changeHost(event.target.value)}>
        {!host && <option value={hostId}>{hostId} · unavailable</option>}
        {config.hosts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </NativeSelect></label>
      <span className="settings-resource-count">{descriptors.length} {descriptors.length === 1 ? 'configuration' : 'configurations'}</span>
      <button className="icon-button" aria-label="Refresh Host executors" disabled={checking} onClick={() => void refresh()}>{checking ? <ThemeStatusLoadingIcon size={14} animation="spin" /> : <ThemeActionRefreshIcon size={14} />}</button>
      <button className="small-button" disabled={saving || !host} onClick={() => setAdding(true)}><ThemeActionRegisterCommandIcon size={13} />Register command</button>
    </div>
    {providerFilter ? <div className="settings-pane-toolbar" hidden={compactDetail}><span>Provider <strong>{providers.find(item => item.id === providerFilter)?.label ?? agentProviderLabel(providerFilter)}</strong></span><button className="small-button" type="button" onClick={() => setProviderFilter(undefined)}>Show all executors</button></div> : null}
    <p className="settings-group-note" hidden={compactDetail}>Commands and launch configuration belong to {host?.label ?? hostId}. Custom wrappers need an explicit target command. Discovery does not install software.</p>
    {observed?.state === 'error' ? <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: { step: 'Host Executor discovery failed', mode: observed.detail ?? 'Current Host inventory is unknown. The last configurations are retained.', restore: 'Refresh this Host after restoring its connection. Existing Sessions remain available.' } }} /> : null}
    {error ? <p role="alert" className="dialog-error">{error}</p> : null}
    {removalError && sameHostConnectionConfiguration(removalError.host, host) && removalError.executorId === selected ? <p role="alert" className="dialog-error">{removalError.detail}</p> : null}
    {adding ? <section className="agent-settings-card">
      <header className="agent-settings-card__header"><ThemeObjectAgentIcon size={18} /><strong>Register on {host?.label ?? hostId}</strong><button className="icon-button" aria-label="Cancel Host registration" disabled={saving} onClick={() => setAdding(false)}><ThemeActionCancelIcon size={14} /></button></header>
      <p className="settings-group-note">Enter this Host's configuration. Saved credentials stay on that Host and are never returned. Replacing an existing registered configuration uses its revision through the public register command.</p>
      {acceptedHost ? <p className="settings-group-note" role="status">{configValuesEqual(value, accepted.value) ? 'Registration saved.' : 'The submitted registration was saved. Your later edits are not registered yet.'}</p> : null}
      <p className="settings-group-note" role="status">{!validProvider && 'Check the Provider catalog on this Host before registering. Your draft is kept. '}<button className="small-button" onClick={() => {
        if (!host) return
        const request = ++catalogRequest.current
        const current = () => request === catalogRequest.current && sameHostConnectionConfiguration(currentTarget.current.host, host)
          && useAppStore.getState().providerCatalogsByHost?.[hostId] === hostProviders
        void api.providers.forHost(hostId).then(result => {
          if (!current()) return
          if (result.routeHostId !== hostId) throw new Error('The Provider catalog belongs to another Host.')
          setCatalog({ host, baseline: hostProviders, providers: result.catalog })
        }).catch(cause => { if (current()) setError(presentError(cause)) })
      }}>Refresh Providers</button></p>
      <div className="agent-settings-fields">
        <label><span>Executor ID</span><TextInput aria-label="Host Executor ID" value={executorId} onChange={event => update({ executorId: event.target.value })} /></label>
        <label><span>Name</span><TextInput aria-label="Host Executor name" value={label} onChange={event => update({ label: event.target.value })} /></label>
        <label><span>Provider</span><NativeSelect aria-label="Host Executor Provider" value={providerId} disabled={!!providerFilter} onChange={event => update({ providerId: event.target.value })}>
          {!validProvider && <option value={providerId}>{providerId || 'Provider'} · unconfirmed</option>}{providers.map(provider => <option key={provider.id} value={provider.id}>{provider.label}</option>)}</NativeSelect></label>
        <ExecutorLaunchProfiles active={active} registering owner={label.trim() || executorId.trim() || 'New registration'}
          value={value.rotation} removed={registration?.removed} problem={registration?.problem}
          onChange={(rotation, removed) => setRegistration(current => ({
            ...current, value: { ...value, rotation }, removed: removed ?? current.removed
          }))} />
        <label><span>{value.rotation ? 'Base executable on this Host' : 'Executable on this Host'}</span><TextInput aria-label="Host Executor command" placeholder="executable name or absolute path" value={command} onChange={event => update({ command: event.target.value })} /></label>
        <p className="settings-group-note">One executable name or path on this Host, without arguments or shell quotes. Paths may contain spaces.</p>
        <label><span>{value.rotation ? 'Base arguments' : 'Arguments'} <small>shell-style quoting</small></span><ComposerTextarea aria-label="Host Executor arguments" value={args} onValueChange={args => update({ args })} /></label>
        <ExecutorLaunchPreview command={command} args={args} base={!!value.rotation} />
        <label><span>Environment JSON</span><ComposerTextarea aria-label="Host Executor environment" value={env} onValueChange={env => update({ env })} /></label>
      </div>
      <div className="settings-host-executor-actions">
      <label className="agent-guide-toggle"><Switch checked={guide} onChange={event => update({ guide: event.target.checked })} /><span>Inject AgentMux guide</span></label>
      <button className="primary-button" disabled={saving || !host || !validProvider} onClick={() => void register()}>{saving ? 'Saving…' : 'Register command'}</button>
      </div>
    </section> : <div className="settings-resource-split" onFocusCapture={event => rememberFocus((event.target as HTMLElement).closest('.settings-resource-editor') ? 'editor' : 'library')}>
      <SettingsResourceLibrary hidden={compactDetail} label="Host Executors" selectedId={selected} query={query} onQuery={setQuery} onSelect={id => { setSelected(id); openEditor(true) }} focusRequest={null}
        items={visibleDescriptors.length === 0 && observed?.state !== 'ready' ? null : visibleDescriptors.map(item => ({ id: item.executorId, name: item.label,
          detail: `${agentProviderLabel(item.providerId)} · ${item.executorId}`,
          mark: <AgentAvatar executorId={item.executorId} providerId={item.providerId} label={item.label} size={22} />,
          status: <span>{observed?.state === 'error' ? 'Check failed' : item.availability === 'available' ? 'Available' : item.availability === 'missing' ? missingExecutableLabel(item.cause) : item.availability === 'check-failed' ? 'Check failed' : 'Not checked'}</span>
        }))} />
      <section ref={editor} tabIndex={-1} className="settings-resource-editor" hidden={narrow && !compactDetail && Boolean(selectedExecutor)}>
      {compactDetail && !displayedExecutor ? <button className="small-button" type="button" onClick={backToExecutors}><ThemeNavigationBackIcon size={13} />All executors</button> : null}
      {selectedExecutor ? <section className="agent-settings-card">{displayedExecutor ? null : <header className="agent-settings-card__header"><AgentAvatar executorId={selectedExecutor.executorId} providerId={selectedExecutor.providerId} label={selectedExecutor.label} size={22} /><strong>{selectedExecutor.label}</strong></header>}
        <dl className="settings-executor-identity"><div><dt>Host</dt><dd>{host?.label ?? hostId}</dd></div><div><dt>Command</dt><dd><code>{selectedExecutor.command}</code></dd></div><div><dt>Resolved executable</dt><dd><code>{selectedExecutor.executable ?? 'Not confirmed'}</code></dd></div><div><dt>Source</dt><dd>{selectedExecutor.source === 'registered' ? 'Registered on this Host' : selectedExecutor.source === 'configured' ? 'Saved on this Host' : 'Provider default'}</dd></div></dl>
        {selectedExecutor.rotation ? <HostLaunchProfiles rotation={selectedExecutor.rotation} /> : null}
        {host && observed?.result && <ExecutorModelUsage key={observed.result.runtimeId} active={active && (!narrow || compactDetail)}
          hostId={hostId} executorId={selectedExecutor.executorId} providerId={selectedExecutor.providerId} />}
        {host && observed?.result && active ? <HostExecutorProbe
          key={JSON.stringify([hostId, observed.result.runtimeId, selectedExecutor.executorId, selectedExecutor.configRevision, selectedExecutor.registrationRevision])}
          host={host} runtimeId={observed.result.runtimeId} executor={selectedExecutor}
          provider={providers.find(item => item.id === selectedExecutor.providerId)} workspaces={config.workspaces} /> : null}
        {onHooks ? <div className="settings-host-executor-actions settings-executor-hook-link">
          <button className="small-button" type="button" onClick={() => onHooks(hostId, selectedExecutor.providerId, selectedExecutor.executorId)}>View Hook scope</button>
        </div> : null}
        {selectedExecutor.source === 'registered' && host && observed?.result ? <ExecutorRemoval
          active={active && (!narrow || compactDetail)} busy={saving}
          target={{ kind: 'registration', host, runtimeId: observed.result.runtimeId, executorId: selectedExecutor.executorId,
            label: selectedExecutor.label, registrationRevision: selectedExecutor.registrationRevision,
            profileCount: selectedExecutor.rotation?.profiles.length ?? 0 }}
          onConfirm={target => void unregister(target)} /> : null}
        {selectedExecutor.cause ? <p className="settings-group-note">{selectedExecutor.cause.message}</p> : null}
      </section> : <div className="settings-resource-editor__empty"><ThemeObjectAgentIcon size={28} /><strong>{checking ? 'Reading Host configurations…' : observed?.state === 'error' ? 'Host inventory is unknown' : 'Choose a Host Executor'}</strong><p>Inspect the command and availability supplied by this Host.</p></div>}</section>
    </div>}
  </div>
}

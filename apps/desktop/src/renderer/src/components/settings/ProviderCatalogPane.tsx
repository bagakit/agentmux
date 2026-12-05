import { useRef, useState } from 'react'
import { SearchInput } from '@agentmux/client-ui/input'
import { matchesProvider } from './provider-search'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentCatalogEntry } from '@agentmux/core'
import { AgentProviderIcon, agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { SettingsResourceLibrary } from './SettingsResourceLibrary'

const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeObjectAgentIcon = semanticIconComponent('object.agent')

/** Provider context groups global templates; it never changes their saved adapter identity. */
export function ProviderCatalogPane({ entries, read, executorCounts, selectedId, onSelect, onRefresh }: {
  entries: readonly AgentCatalogEntry[]
  read: { state: 'idle' | 'loading' | 'ready' | 'error'; error?: string }
  executorCounts: Readonly<Record<string, number>>
  selectedId: string | null
  onSelect: (id: string | null) => void
  onRefresh: () => void
}) {
  const [query, setQuery] = useState('')
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const needle = query.trim().toLowerCase()
  const catalog = new Map(entries.map(entry => [entry.id, entry]))
  const provider = selectedId === null ? undefined : catalog.get(selectedId)
  const ids = new Set([...catalog.keys(), ...Object.keys(executorCounts)])
  const visible = [...ids].map(id => catalog.get(id) ?? { id, label: agentProviderLabel(id), executable: '' })
    .filter(entry => !needle || matchesProvider(entry, needle))
  const loading = read.state === 'loading'
  function select(id: string) {
    const next = id === 'providers:all' ? null : id.slice('provider:'.length)
    if (query) {
      setQuery('')
      setFocusRequest({ id })
    }
    if (!query || next !== selectedId) onSelect(next)
  }
  return <section className="settings-provider-catalog" aria-label="Provider catalog" data-filtering={needle ? true : undefined} onKeyDown={event => {
    if (event.key === 'Escape' && query) {
      event.preventDefault()
      event.stopPropagation()
      setQuery('')
      search.current?.focus()
    }
  }}>
    <header className="settings-provider-catalog__header">
      <strong>Provider</strong>
      <SearchInput ref={search} aria-label="Filter providers" placeholder="Provider name or command" clearLabel="Clear provider filter"
        value={query} onValueChange={setQuery} onKeyDown={event => {
          if (!needle || (event.key !== 'ArrowDown' && event.key !== 'Enter')) return
          event.preventDefault()
          const first = visible[0]
          if (!first) return
          const id = `provider:${first.id}`
          if (event.key === 'Enter' && visible.length === 1) select(id)
          else setFocusRequest({ id })
        }} />
      <button type="button" className="icon-button" disabled={loading} aria-label={read.state === 'error' ? 'Retry providers' : 'Refresh providers'} title={read.state === 'error' ? 'Retry providers' : 'Refresh providers'} onClick={onRefresh}>
        {loading ? <ThemeStatusLoadingIcon animation="spin" size={13} /> : <ThemeActionRefreshIcon size={13} />}
      </button>
    </header>
    <SettingsResourceLibrary label="Providers" layout="horizontal" selectedId={selectedId === null ? 'providers:all' : `provider:${selectedId}`}
      onSelect={select} focusRequest={focusRequest} query={query}
      items={[
        ...(!needle ? [{ id: 'providers:all', name: 'All providers', detail: 'All global executor templates', mark: <ThemeObjectAgentIcon size={16} />, status: <span>{Object.values(executorCounts).reduce((sum, count) => sum + count, 0)}</span> }] : []),
        ...visible.map(({ id, label, executable }) => ({ id: `provider:${id}`, name: label,
          detail: executable && executable !== id ? `${id} · ${executable}` : id,
          mark: <AgentProviderIcon providerId={id} size={18} />, status: <span>{executorCounts[id] ?? 0}</span> }))
      ]} />
    {read.state === 'error' ? <div className="settings-provider-catalog__notice" role="alert"><strong>Provider lookup failed</strong><p>{read.error}</p><small>Your saved executors and drafts are unchanged.{entries.length ? ' The last received providers remain available.' : ' Retry to load provider choices.'}</small></div> : null}
    {!entries.length && read.state !== 'error' ? <p className="settings-provider-catalog__empty" role="status"><strong>{loading ? 'Loading provider choices' : read.state === 'ready' ? 'No providers registered' : 'Provider choices unavailable'}</strong> · {read.state === 'ready' ? 'The connected service returned an empty provider catalog.' : 'You can continue editing saved executors.'}</p> : null}
    {selectedId !== null && !provider && entries.length ? <p className="settings-provider-catalog__empty" role="status">This saved Provider is absent from the current catalog. Existing executors remain editable; refresh the catalog before creating another.</p> : null}
    {provider ? <details className="settings-provider-metadata" data-provider-entry={provider.id}>
      <summary>About {provider.label}<code>{provider.executable}</code></summary>
      <dl className="settings-executor-identity">
        <div><dt>Provider ID</dt><dd><code>{provider.id}</code></dd></div>
        <div><dt>Conversation</dt><dd>{provider.capabilities.timeline === 'unavailable' ? 'Terminal conversation' : provider.capabilities.timeline === 'streaming' ? 'Live conversation' : 'Conversation history'}</dd></div>
        <div><dt>Permissions</dt><dd>{provider.capabilities.permission === 'respond' ? 'Permission responses' : provider.capabilities.permission === 'observe' ? 'Permission observation' : 'CLI permissions'}</dd></div>
        <div><dt>Session recovery</dt><dd>{provider.capabilities.providerResume ? 'Native resume' : 'No native resume'}</dd></div>
      </dl>
      <p>Declared adapter capabilities. Command availability is checked separately in each Host.</p>
    </details> : null}
  </section>
}

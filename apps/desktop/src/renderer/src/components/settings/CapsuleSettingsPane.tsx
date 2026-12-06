import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { InputGroup, NativeSelect, SearchInput, Switch, TextInput } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { mintObjectId } from '@agentmux/core/object-id'
import { formatAmuxObjectLink } from '@agentmux/core/sharing'
import type { CapsuleConfig, CapsuleInspection, CapsuleRecord, CapsuleInteraction } from '@agentmux/core/capsule'
import type { CapsuleRuntimeObservation } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { api } from '../../lib/api'
import { useCapsuleDraft, useCapsuleMutation } from './capsule-settings-draft'
import { CapsuleRuntimeSettings } from './CapsuleRuntimeSettings'
import { CapsuleIntroduction } from './SettingsConceptIntro'
import '../../styles/settings-capsule.css'

const configFields = ({ contentRoot, defaultStorageMode, defaultMode, defaultTheme }: CapsuleConfig) => ({ contentRoot, defaultStorageMode, defaultMode, defaultTheme })
const pageFields = (page: CapsuleRecord) => ({ title: page.title, sourcePath: page.sourcePath, mode: page.mode, theme: page.theme, entry: page.entry, routing: page.routing })

function Field({ label, hint, children, id, controlId }: { label: string; hint?: string; children: ReactNode; id?: string; controlId?: string }) {
  const caption = <><strong>{label}</strong>{hint ? <small>{hint}</small> : null}</>
  return controlId
    ? <div className="capsule-settings__field" data-settings-field={id}><label htmlFor={controlId}>{caption}</label>{children}</div>
    : <label className="capsule-settings__field" data-settings-field={id}><span>{caption}</span>{children}</label>
}

function ResultNotice({ state }: { state: { attempt: { params: { operationId: string }; phase: string; message: string } | null; validation: string; inspect(): Promise<void> } }) {
  const { attempt } = state
  return <>{state.validation ? <p role="alert" className="capsule-settings__issue">{state.validation}</p> : null}
    {attempt ? <div className="capsule-settings__receipt" role={attempt.phase === 'unknown' || attempt.phase === 'failed' ? 'alert' : 'status'}>
      <span>{attempt.phase === 'pending' ? 'Waiting for the original operation…' : attempt.message}</span>
      {attempt.phase === 'unknown' ? <Button type="button" onClick={() => void state.inspect()}>Check original operation</Button> : null}
      {attempt.phase === 'unknown' || attempt.phase === 'failed' ? <small>Operation <code>{attempt.params.operationId}</code></small> : null}
    </div> : null}</>
}

function ModeSelect({ value, change, label }: { value: 'isolated' | 'injected'; change(value: 'isolated' | 'injected'): void; label: string }) {
  return <NativeSelect aria-label={label} value={value} onChange={event => change(event.target.value as 'isolated' | 'injected')}>
    <option value="isolated">Isolated</option><option value="injected">Injected</option>
  </NativeSelect>
}

function CapsuleDefaults({ config, onConfirmed, refresh }: { config: CapsuleConfig; onConfirmed(config: CapsuleConfig): void; refresh(): void }) {
  const draft = useCapsuleDraft(configFields(config), config.revision)
  const contentRootId = useId()
  const edit = useRef(0), choosing = useRef(false)
  const [directoryIssue, setDirectoryIssue] = useState('')
  const submitted = useRef(draft.value)
  const mutation = useCapsuleMutation('capsule.config.update', result => {
    draft.confirm(submitted.current, configFields(result.config), result.config.revision)
    onConfirmed(result.config)
  })
  async function choose() {
    if (choosing.current) return
    choosing.current = true
    const version = edit.current
    try {
      const selected = await api.ui.chooseDirectory(draft.value.contentRoot ? { defaultPath: draft.value.contentRoot } : undefined)
      if (selected && edit.current === version) { ++edit.current; setDirectoryIssue(''); draft.set('contentRoot', selected) }
    } catch (error) { if (edit.current === version) setDirectoryIssue(presentError(error)) }
    finally { choosing.current = false }
  }
  function save() {
    const changes = Object.fromEntries(Object.entries(draft.value).filter(([key, value]) => value !== draft.base[key as keyof typeof draft.base]))
    submitted.current = draft.value
    void mutation.submit({ operationId: mintObjectId(), expectedRevision: draft.revision, changes })
  }
  return <section className="settings-group capsule-settings__defaults" aria-label="Capsule defaults">
    <header><span>Runtime &amp; Isolation</span><small>Defaults for new pages only. Existing permissions and locations stay unchanged.</small></header>
    <Field label="Content management" id="capsule-storage"><NativeSelect aria-label="Default Capsule content management" value={draft.value.defaultStorageMode} onChange={event => draft.set('defaultStorageMode', event.target.value as 'managed' | 'path')}><option value="managed">Managed by AgentMux</option><option value="path">Use a configured path</option></NativeSelect></Field>
    <Field label="Run mode" hint="Injected pages can use explicitly granted App capabilities." id="capsule-mode"><ModeSelect label="Default Capsule run mode" value={draft.value.defaultMode} change={value => draft.set('defaultMode', value)} /></Field>
    <Field label="Follow App theme" hint="Applies to new injected pages with theme access; this does not grant messaging." id="capsule-theme"><Switch aria-label="Follow App theme for new Capsules" checked={draft.value.defaultTheme === 'follow'} onChange={event => draft.set('defaultTheme', event.target.checked ? 'follow' : 'none')} /></Field>
    <div className="capsule-settings__root" data-settings-field="capsule-root">
      <Field label="New managed content location" hint="Changing this location keeps existing pages at their original absolute paths." controlId={contentRootId}>
        <InputGroup className="capsule-settings__directory">
          <TextInput id={contentRootId} aria-label="New Capsule content root" value={draft.value.contentRoot} onChange={event => { ++edit.current; draft.set('contentRoot', event.target.value) }} />
          <Button type="button" onClick={() => void choose()}>Choose directory</Button>
        </InputGroup>
      </Field>
      <p className="capsule-settings__path" title={config.contentRoot}>Saved: {config.contentRoot}</p>
      {directoryIssue ? <p role="alert" className="capsule-settings__issue">{directoryIssue}</p> : null}
    </div>
    {draft.changed ? <p className="capsule-settings__receipt" role="status">Saved defaults changed. Your edits still use revision {draft.revision}. <Button type="button" onClick={draft.rebase}>Keep edits on current revision</Button></p> : null}
    <div className="capsule-settings__actions"><span role="status">{draft.dirty ? 'Unsaved defaults' : 'Saved defaults'}</span><Button type="button" onClick={refresh}>Read current defaults</Button><Button type="button" variant="primary" disabled={!draft.dirty || mutation.locked} onClick={save}>{mutation.pending ? 'Saving…' : 'Save defaults'}</Button></div>
    <ResultNotice state={mutation} />
  </section>
}

function CapsuleImport({ config, created }: { config: CapsuleConfig; created(page: CapsuleInspection): void }) {
  const [draft, setValue] = useState<{
    title: string; sourcePath: string; entry: string; routing: 'file' | 'spa'
    storageMode?: CapsuleConfig['defaultStorageMode']; mode?: CapsuleConfig['defaultMode']; theme?: CapsuleConfig['defaultTheme']
  }>({ title: '', sourcePath: '', entry: 'index.html', routing: 'file' })
  const value = { storageMode: config.defaultStorageMode, mode: config.defaultMode, theme: config.defaultTheme, ...draft }
  const sourceDirectoryId = useId()
  const [directoryIssue, setDirectoryIssue] = useState(''), generation = useRef(0)
  const mutation = useCapsuleMutation('capsule.create', (result, input) => {
    created(result)
    setValue(current => {
      const next = { ...current, title: current.title === (input.title ?? '') ? '' : current.title, sourcePath: current.sourcePath === input.sourcePath ? '' : current.sourcePath }
      for (const key of ['storageMode', 'mode', 'theme'] as const) if (current[key] === input[key]) delete next[key]
      return next
    })
  })
  async function choose() {
    const token = ++generation.current
    try {
      const sourcePath = await api.ui.chooseDirectory(value.sourcePath ? { defaultPath: value.sourcePath } : undefined)
      if (sourcePath && token === generation.current) { setDirectoryIssue(''); setValue(current => ({ ...current, sourcePath })) }
    } catch (error) { if (token === generation.current) setDirectoryIssue(presentError(error)) }
  }
  return <details className="capsule-settings__import" data-settings-field="capsule-import"><summary>Import a page directory</summary>
    <div className="capsule-settings__import-fields">
      <Field label="Page name" hint="Optional; the directory name is used when empty."><TextInput aria-label="New Capsule name" value={value.title} onChange={event => setValue(current => ({ ...current, title: event.target.value }))} /></Field>
      <Field label="Source directory" controlId={sourceDirectoryId}>
        <InputGroup className="capsule-settings__directory">
          <TextInput id={sourceDirectoryId} aria-label="Capsule source directory" value={value.sourcePath} onChange={event => { ++generation.current; setValue(current => ({ ...current, sourcePath: event.target.value })) }} />
          <Button type="button" onClick={() => void choose()}>Choose source directory</Button>
        </InputGroup>
      </Field>
      <Field label="Content management"><NativeSelect aria-label="New Capsule content management" value={value.storageMode} onChange={event => setValue(current => ({ ...current, storageMode: event.target.value as 'managed' | 'path' }))}><option value="managed">Managed copy</option><option value="path">Keep source path</option></NativeSelect></Field>
      <Field label="Run mode"><ModeSelect label="New Capsule run mode" value={value.mode} change={mode => setValue(current => ({ ...current, mode }))} /></Field>
      <Field label="Follow App theme" hint="Only used by injected pages with theme access."><Switch aria-label="New Capsule follows App theme" checked={value.theme === 'follow'} onChange={event => setValue(current => ({ ...current, theme: event.target.checked ? 'follow' : 'none' }))} /></Field>
      <Field label="Entry file"><TextInput aria-label="New Capsule entry file" value={value.entry} onChange={event => setValue(current => ({ ...current, entry: event.target.value }))} /></Field>
      <Field label="Client-side routing"><Switch aria-label="New Capsule is a SPA" checked={value.routing === 'spa'} onChange={event => setValue(current => ({ ...current, routing: event.target.checked ? 'spa' : 'file' }))} /></Field>
      <p className="capsule-settings__hint">Serves HTML, static assets and existing builds. Importing does not run a build or start a backend.</p>
      {directoryIssue ? <p className="capsule-settings__issue" role="alert">{directoryIssue}</p> : null}
      <div className="capsule-settings__actions"><Button type="button" variant="primary" disabled={!value.sourcePath.trim() || mutation.locked} onClick={() => { const { title, ...content } = value; void mutation.submit({ operationId: mintObjectId(), ...content, ...(title.trim() ? { title } : {}) }) }}>Import page</Button></div>
      <ResultNotice state={mutation} />
    </div>
  </details>
}

function CapsuleOpen({ page }: { page: CapsuleInspection }) {
  const [outcome, setOutcome] = useState('')
  const mutation = useCapsuleMutation('capsule.open', result => setOutcome(result.rendering.status === 'available' ? 'Opened in the original Browser workface.' : result.rendering.reason))
  return <><Button type="button" disabled={mutation.locked} onClick={() => void mutation.submit({ capsuleId: page.record.capsuleId, operationId: mintObjectId() })}>{mutation.pending ? 'Opening…' : 'Open page'}</Button>
    {outcome ? <span role="status" className="capsule-settings__hint">{outcome}</span> : null}<ResultNotice state={mutation} /></>
}

function CapsuleDetails({ page, update, refresh, active }: { page: CapsuleInspection; update(page: CapsuleInspection): void; refresh(): void; active: boolean }) {
  const record = page.record, draft = useCapsuleDraft(pageFields(record), record.revision)
  const submitted = useRef(draft.value)
  const [requests, setRequests] = useState<CapsuleInteraction[] | null>(null), [requestIssue, setRequestIssue] = useState(''), [copyNotice, setCopyNotice] = useState('')
  const mutation = useCapsuleMutation('capsule.update', result => {
    draft.confirm(submitted.current, pageFields(result.record), result.record.revision)
    update(result)
  })
  useEffect(() => {
    if (!active) return
    let current = true
    void api.capsules.call('capsule.interaction.ls', { capsuleId: record.capsuleId }).then(result => { if (current) { setRequests(result.interactions); setRequestIssue(result.issues.map(issue => issue.message).join(' ')) } }).catch(error => { if (current) setRequestIssue(presentError(error)) })
    return () => { current = false }
  }, [active, record.capsuleId, record.revision])
  return <section className="capsule-settings__detail" aria-label="Selected Capsule">
    <header><div><h3>{record.title}</h3><small>{record.storageMode === 'managed' ? 'Managed content' : 'Configured path'} · {record.mode === 'isolated' ? 'Isolated' : 'Injected'}</small></div><CapsuleOpen page={page} /><Button type="button" onClick={() => { void api.ui.writeClipboardText(formatAmuxObjectLink({ kind: 'capsule', capsuleId: record.capsuleId })).then(() => setCopyNotice('Capsule link copied.'), error => setCopyNotice(presentError(error))) }}>Copy Capsule link</Button></header>
    {copyNotice ? <p role="status" className="capsule-settings__hint">{copyNotice}</p> : null}
    <Field label="Page name"><TextInput aria-label="Capsule page name" value={draft.value.title} onChange={event => draft.set('title', event.target.value)} /></Field>
    <Field label="Run mode" hint="Changing mode keeps the page and original requests; it does not authorize arbitrary App access."><ModeSelect label="Capsule page run mode" value={draft.value.mode} change={value => draft.set('mode', value)} /></Field>
    <Field label="Follow App theme"><Switch aria-label="Capsule page follows App theme" checked={draft.value.theme === 'follow'} onChange={event => draft.set('theme', event.target.checked ? 'follow' : 'none')} /></Field>
    <details><summary>Content and source</summary><dl><dt>Page ID</dt><dd><code>{record.capsuleId}</code></dd><dt>Published content</dt><dd>{record.contentRoot}</dd><dt>Source</dt><dd>{record.sourcePath}</dd><dt>Service</dt><dd>{page.endpoint.status === 'available' ? page.endpoint.url : page.endpoint.issue.message}</dd>{record.source ? <><dt>Original tool / execution</dt><dd>{record.source.toolId ?? 'Not supplied'} / {record.source.executionId ?? 'Not supplied'}</dd></> : null}</dl>
      <Field label="Source directory" hint={record.storageMode === 'managed' ? 'Publishing a new source copies it into this page’s managed content.' : 'A new source changes this page’s configured content path.'}><TextInput aria-label="Capsule page source directory" value={draft.value.sourcePath} onChange={event => draft.set('sourcePath', event.target.value)} /></Field>
      <Field label="Entry file"><TextInput aria-label="Capsule page entry file" value={draft.value.entry} onChange={event => draft.set('entry', event.target.value)} /></Field>
      <Field label="Client-side routing"><Switch aria-label="Capsule page is a SPA" checked={draft.value.routing === 'spa'} onChange={event => draft.set('routing', event.target.checked ? 'spa' : 'file')} /></Field>
    </details>
    {draft.changed ? <p role="status" className="capsule-settings__receipt">The saved page changed; your edits are kept. <Button type="button" onClick={draft.rebase}>Keep edits on current revision</Button></p> : null}
    <div className="capsule-settings__actions"><span>{draft.dirty ? 'Unsaved page changes' : 'Saved page settings'}</span><Button type="button" onClick={refresh}>Read current page</Button><Button type="button" variant="primary" disabled={!draft.dirty || mutation.locked} onClick={() => { submitted.current = draft.value; void mutation.submit({ capsuleId: record.capsuleId, operationId: mintObjectId(), expectedRevision: draft.revision, changes: Object.fromEntries(Object.entries(draft.value).filter(([key, value]) => value !== draft.base[key as keyof typeof draft.base])) }) }}>Save page</Button></div>
    <ResultNotice state={mutation} />
    {page.issues.length ? <div className="capsule-settings__issue" role="status">{page.issues.map((issue, index) => <p key={index}>{issue.message} {issue.recovery}</p>)}</div> : null}
    {requests?.some(request => request.status === 'pending') ? <div className="capsule-settings__requests"><strong>Needs a reply</strong>{requests.filter(request => request.status === 'pending').map(request => <p key={request.interactionId}>{request.question}</p>)}<small>Open this page to answer through trusted App controls.</small></div> : null}
    {requestIssue ? <p role="status" className="capsule-settings__hint">Requests could not be fully read: {requestIssue}</p> : null}
  </section>
}

export function CapsuleSettingsPane({ active = true }: { active?: boolean }) {
  const [runtime, setRuntime] = useState<CapsuleRuntimeObservation | null>(null)
  const [config, setConfig] = useState<CapsuleConfig | null>(null), [pages, setPages] = useState<CapsuleInspection[]>([])
  const [configIssue, setConfigIssue] = useState(''), [pagesIssue, setPagesIssue] = useState(''), [readPages, setReadPages] = useState(false)
  const [selected, setSelected] = useState<string | null>(null), [filter, setFilter] = useState('')
  const [visited, setVisited] = useState<string[]>([])
  function select(id: string) { setSelected(id); setVisited(current => current.includes(id) ? current : [...current, id]) }
  const configGeneration = useRef(0), pagesGeneration = useRef(0)
  function confirmedConfig(value: CapsuleConfig) { ++configGeneration.current; setConfig(current => !current || value.revision >= current.revision ? value : current); setConfigIssue('') }
  function confirmedPage(value: CapsuleInspection) { ++pagesGeneration.current; setPages(current => current.some(page => page.record.capsuleId === value.record.capsuleId) ? current.map(page => page.record.capsuleId === value.record.capsuleId && value.record.revision >= page.record.revision ? value : page) : [...current, value]) }
  async function loadConfig() {
    const token = ++configGeneration.current
    try { const result = await api.capsules.call('capsule.config.inspect', {}); if (token === configGeneration.current) { setConfig(current => !current || result.config.revision >= current.revision ? result.config : current); setConfigIssue('') } }
    catch (error) { if (token === configGeneration.current) setConfigIssue(presentError(error)) }
  }
  async function loadPages() {
    const token = ++pagesGeneration.current
    try {
      const result = await api.capsules.call('capsule.ls', {})
      if (token !== pagesGeneration.current) return
      setPages(current => {
        const observed = result.capsules.map(page => current.find(previous => previous.record.capsuleId === page.record.capsuleId && previous.record.revision > page.record.revision) ?? page)
        return result.issues.length ? [...observed, ...current.filter(page => !observed.some(item => item.record.capsuleId === page.record.capsuleId))] : observed
      })
      setReadPages(true); setPagesIssue(result.issues.map(issue => issue.message).join(' '))
    } catch (error) { if (token === pagesGeneration.current) setPagesIssue(presentError(error)) }
  }
  useEffect(() => {
    if (active && runtime?.phase === 'running') { void loadConfig(); void loadPages() }
    return () => { ++configGeneration.current; ++pagesGeneration.current }
  }, [active, runtime?.phase])
  const visible = pages.filter(item => `${item.record.title} ${item.record.capsuleId} ${item.record.sourcePath}`.toLowerCase().includes(filter.toLowerCase()))
  return <div className="settings-pane-stack capsule-settings">
    <CapsuleIntroduction />
    <CapsuleRuntimeSettings active={active} observed={setRuntime} />
    <div data-settings-target-pending={!config && !configIssue && runtime?.phase === 'running' ? '' : undefined} data-settings-field="capsule-runtime" className={config ? undefined : 'settings-group'}>
      {!config && <header><span>Runtime &amp; Isolation</span></header>}
      {configIssue ? <p role="alert" className="capsule-settings__issue">Defaults could not be confirmed: {configIssue} <Button type="button" onClick={() => void loadConfig()}>Read defaults</Button></p> : null}
      {config ? <CapsuleDefaults config={config} onConfirmed={confirmedConfig} refresh={() => void loadConfig()} /> : !configIssue ? <p role="status">{runtime?.phase === 'running' ? 'Reading Capsule defaults…' : runtime?.desired === 'stopped' || runtime?.desired === 'unconfigured' ? 'Start the service to read page defaults and content.' : 'Page defaults remain with the original service. Read service status to reconnect.'}</p> : null}
    </div>
    <section className="settings-group" data-settings-field="capsule-pages" aria-label="Capsule pages"><header><span>Page Library</span><Button type="button" onClick={() => void loadPages()}>Refresh pages</Button></header>
      {config ? <CapsuleImport config={config} created={value => { confirmedPage(value); select(value.record.capsuleId) }} /> : null}
      {pagesIssue ? <p role="alert" className="capsule-settings__issue">Page directory is incomplete: {pagesIssue}</p> : null}
      {pages.length ? <><SearchInput aria-label="Find Capsule pages" clearLabel="Clear Capsule search" placeholder="Find a page" value={filter} onValueChange={setFilter} />
        <ul className="capsule-settings__pages">{visible.map(item => <li key={item.record.capsuleId}><button type="button" aria-pressed={selected === item.record.capsuleId} onClick={() => select(item.record.capsuleId)}><span><strong>{item.record.title}</strong><small>{item.record.storageMode === 'managed' ? 'Managed' : 'Path'} · {item.record.mode === 'isolated' ? 'Isolated' : 'Injected'}</small></span><span>{runtime?.phase === 'running' ? item.content.status === 'available' && item.endpoint.status === 'available' ? 'Available' : 'Needs attention' : runtime?.desired === 'stopped' ? 'Service stopped' : 'Last observed'}</span></button></li>)}</ul>
        {!visible.length ? <p className="capsule-settings__hint">No pages match this search.</p> : null}</> : <p className="capsule-settings__hint">{pagesIssue ? 'Your last known pages are kept; retry the original directory.' : runtime?.phase !== 'running' ? 'Read the page service to view your saved pages.' : readPages ? 'No registered pages. Import a directory or use amux capsule --skill to create a persistent page.' : 'Reading registered pages…'}</p>}
    </section>
    {pages.filter(page => visited.includes(page.record.capsuleId)).map(page => <div key={page.record.capsuleId} hidden={selected !== page.record.capsuleId}><CapsuleDetails page={page} active={active && selected === page.record.capsuleId} update={confirmedPage} refresh={() => { void api.capsules.call('capsule.inspect', { capsuleId: page.record.capsuleId }).then(confirmedPage, error => setPagesIssue(presentError(error))) }} /></div>)}
  </div>
}

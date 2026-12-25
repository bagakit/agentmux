import { SearchInput, TextInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { memo, useEffect, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AppConfig } from '../../../../shared/contracts'
import { usePathDisplay } from '../../hooks/usePathDisplay'
import { api } from '../../lib/api'
import { executorsForHost, hostExecutorInventoryMatches } from '../../lib/executors'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
import { projectRailNavigation } from '../../lib/workspace-projects'
import { useAppStore } from '../../store'
import type { WorkspaceRecord } from '../../../../shared/contracts'
import './host-projects.css'
import { HostOriginalSpaces } from './HostOriginalSpaces'
import { ProjectBackupRecovery } from './ProjectBackupRecovery'
import { HostProjectMigration } from './HostProjectMigration'
import { AgentExecutorPicker } from '../AgentExecutorPicker'

const ThemeActionCreateFolderIcon = semanticIconComponent('action.create-folder')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeObjectFolderOpenIcon = semanticIconComponent('object.folder-open')
const ThemeObjectBranchIcon = semanticIconComponent('object.branch')


type Progress = { workspace?: WorkspaceRecord; stage: 'registered' | 'opened'; message: string; error?: string }

/** One committed Host's directory resources; connection drafts and execution stay at their owners. */
export const HostProjectsPane = memo(function HostProjectsPane({ config, hostId, connectionChanged, active, hidden, onClose }: {
  config: AppConfig
  hostId: string
  connectionChanged: boolean
  active: boolean
  hidden: boolean
  onClose?: (() => void) | undefined
}) {
  const host = config.hosts.find(item => item.id === hostId)
  const displayPath = usePathDisplay()
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [executorId, setExecutorId] = useState('')
  const [selectionHost, setSelectionHost] = useState<typeof host>(undefined)
  const inventory = useAppStore(state => state.hostExecutorInventories[hostId])
  const detections = useAppStore(state => state.executorDetections)
  const discover = useAppStore(state => state.discoverHostExecutors)
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)
  const visible = useRef(active && !hidden)
  visible.current = active && !hidden
  useEffect(() => { visible.current = active && !hidden; return () => { visible.current = false } }, [active, hidden])
  const inventoryMatches = hostExecutorInventoryMatches(inventory, host)
  useEffect(() => {
    if (active && !hidden && adding && host?.kind === 'ssh' && !inventoryMatches) void discover(host.id)
  }, [active, hidden, adding, host, inventoryMatches, discover])
  const projects = projectRailNavigation(config.workspaces.filter(workspace => workspace.hostId === hostId)).projects
  const filter = query.trim().toLocaleLowerCase()
  const matches = projects.filter(project => [project.name, project.repoPath,
    ...project.workspaces.flatMap(workspace => [workspace.name, workspace.path, workspace.branch ?? ''])]
    .some(value => value.toLocaleLowerCase().includes(filter)))
  const executors = executorsForHost(config, hostId, detections, inventory).filter(item => item.detection?.state !== 'missing')
  const selectionCurrent = !executorId || (sameHostConnectionConfiguration(selectionHost, host) && executors.some(item => item.id === executorId))
  const pickerExecutors = selectionCurrent ? executors : executors.filter(item => item.id !== executorId)

  async function open(workspace: WorkspaceRecord, startExecutor = '', selectedHost = selectionHost): Promise<void> {
    if (!visible.current) return
    setProgress({ workspace, stage: 'registered', message: 'Folder registered. Opening its work surface…' })
    try {
      await useAppStore.getState().selectWorkspace(workspace.id)
      setProgress({ workspace, stage: 'opened', message: 'Folder opened.' })
      if (!visible.current) return
      if (startExecutor) {
        const state = useAppStore.getState()
        const current = state.config?.workspaces.find(item => item.id === workspace.id)
        if (state.activeWorkspaceId !== workspace.id || current?.hostId !== workspace.hostId) {
          setProgress({ workspace, stage: 'opened', message: 'Folder opened. Agent Launcher was not prepared.',
            error: 'The selected work context changed. Open this folder again before preparing an Agent.' })
          return
        }
        const currentHost = state.config?.hosts.find(item => item.id === workspace.hostId)
        const currentExecutors = executorsForHost(state.config, workspace.hostId, state.executorDetections, state.hostExecutorInventories[workspace.hostId])
        if (!sameHostConnectionConfiguration(selectedHost, currentHost) || !currentExecutors.some(item => item.id === startExecutor && item.detection?.state !== 'missing')) {
          setProgress({ workspace, stage: 'opened', message: 'Folder opened. Agent Launcher was not prepared.',
            error: 'The selected Agent configuration or connection changed. Choose an Agent on the saved connection again, or open without an Agent.' })
          return
        }
        const layout = state.layouts[workspace.id]
        if (!layout) {
          setProgress({ workspace, stage: 'opened', message: 'Folder opened. Agent Launcher was not prepared.',
            error: 'Its work surface is not confirmed. Open the registered folder to continue.' })
          return
        }
        const tabId = state.openLauncher({ workspaceId: workspace.id, reveal: true })
        const tab = tabId ? useAppStore.getState().tabs[tabId] : undefined
        if (!tab) throw new Error('The Agent Launcher could not be opened. The registered folder is kept.')
        useAppStore.getState().setLauncherExecutionWorkspace({ tabId: tab.id, regionId: tab.layout.activeRegionId }, workspace.id, startExecutor)
        setProgress({ workspace, stage: 'opened', message: 'Agent Launcher opened. Review its work mode and task, then Launch explicitly.' })
      }
      if (visible.current) onClose?.()
    } catch (cause) {
      setProgress(current => ({ workspace, stage: current?.stage ?? 'registered',
        message: current?.stage === 'opened' ? 'Folder opened. Agent Launcher preparation did not return a confirmed result.' : 'Folder registered. Opening did not complete.',
        error: presentError(cause) }))
    }
  }

  async function register(thenOpen: boolean): Promise<void> {
    if (!host || pending.current || !path.trim()) return
    const input = { hostId: host.id, path: path.trim(), ...(name.trim() ? { name: name.trim() } : {}), expectedHost: structuredClone(host) }
    const startExecutor = thenOpen ? executorId : ''
    const selectedHost = selectionHost
    pending.current = true
    setBusy(true); setError(null); setProgress(null)
    try {
      const workspace = await api.workspaces.add(input)
      if (workspace.hostId !== input.hostId) {
        setError('The registration reply names another environment. No work surface was opened; review the saved folders before retrying.')
        return
      }
      setProgress({ workspace, stage: 'registered', message: `Folder registered on ${host.label}.` })
      if (thenOpen) await open(workspace, startExecutor, selectedHost)
    } catch (cause) {
      setError(`Folder registration did not return a confirmed result. ${presentError(cause)}`)
    } finally {
      pending.current = false; setBusy(false)
    }
  }

  async function openRegistered(workspace: WorkspaceRecord): Promise<void> {
    if (pending.current) return
    pending.current = true
    setBusy(true); setError(null)
    try { await open(workspace) }
    finally { pending.current = false; setBusy(false) }
  }

  return <section className="host-projects" hidden={hidden} data-host-projects={hostId}
    aria-label={`Projects on ${host?.label ?? 'unsaved environment'}`}>
    {host ? <HostOriginalSpaces key={host.id} host={host} active={active && !hidden} onClose={onClose} /> : null}
    <header className="host-projects__heading">
      <div><strong>Projects</strong><small>{projects.length} {projects.length === 1 ? 'project' : 'projects'} on this environment</small></div>
      <Button type="button" disabled={!host} onClick={() => setAdding(current => !current)}>
        <ThemeActionCreateFolderIcon size={13} />{adding ? 'Close folder form' : 'Add folder'}
      </Button>
    </header>
    {!host ? <p role="status" className="settings-group-note">Save this connection before registering a folder on it.</p>
      : <p className="settings-group-note">Folders belong to the saved {host.label} connection{host.kind === 'ssh' ? ` (${host.hostname})` : ''}.
        {connectionChanged ? ' Your connection edits are still drafts; adding a folder does not save them.' : ' Registering a folder does not start an Agent.'}</p>}
    <form className="host-projects__form" hidden={!adding} onSubmit={event => { event.preventDefault(); void register(true) }}>
      <label className="host-projects__path"><span>Folder path</span><TextInput value={path} placeholder="Project directory"
        onChange={event => setPath(event.target.value)} /></label>
      <label><span>Name <small>optional</small></span><TextInput value={name} placeholder="Project name" onChange={event => setName(event.target.value)} /></label>
      <label className="host-projects__executor"><span>Prepare an Agent <small>optional</small></span><AgentExecutorPicker presentation="field" label="Prepare an Agent" selected={executorId} executors={pickerExecutors} unsetLabel="Open without an Agent" onSelect={id => { setExecutorId(id); setSelectionHost(host ? structuredClone(host) : undefined) }} /></label>
      <p className="field-hint host-projects__path">Opens this folder on the saved Host. Prepare an Agent in its Launcher and review the work mode before starting.</p>
      {host?.kind === 'ssh' ? <div className="host-projects__path" role="status">
        <p className="field-hint">{inventoryMatches && inventory.state === 'error'
          ? `Agent discovery did not complete. ${inventory.detail ?? 'The connection result is unknown.'} Saved choices remain available.`
          : inventoryMatches && inventory.state === 'checking' ? 'Checking Agents on this connection…'
            : executors.length ? 'Agent choices belong to this saved connection.' : 'No launchable Agents are confirmed. Configure Agents for this connection, or open without an Agent.'}</p>
        <Button type="button" data-refresh-executors disabled={inventoryMatches && inventory.state === 'checking'}
          onClick={() => void discover(host.id)}>Refresh Agents</Button>
      </div> : null}
      <footer className="host-projects__actions">
        <Button type="button" data-register-folder disabled={!host || !path.trim() || busy} onClick={() => void register(false)}>Register folder</Button>
        <Button type="submit" variant="primary" data-open-folder disabled={!host || !path.trim() || busy}>
          {busy ? <ThemeStatusLoadingIcon size={13} animation="spin" /> : <ThemeObjectFolderOpenIcon size={13} />}{executorId ? 'Open Agent Launcher' : 'Open folder'}
        </Button>
      </footer>
    </form>
    {error ? <p role="alert" className="dialog-error">{error}</p> : null}
    {progress ? <div className="host-projects__progress" role={progress.error ? 'alert' : 'status'} data-folder-stage={progress.stage}>
      <strong>{progress.message}</strong>{progress.error ? <p>{progress.error}</p> : null}
      {progress.error && progress.workspace ? <Button type="button" disabled={busy}
        onClick={() => void openRegistered(progress.workspace!)}>Open registered folder</Button> : null}
    </div> : null}
    {host?.kind === 'ssh' && host.runtimeId ? <ProjectBackupRecovery key={JSON.stringify([host.id,host.runtimeId])}
      target={host} active={active && !hidden} onClose={onClose} /> : null}
    {host?.kind === 'ssh' && host.runtimeId ? <HostProjectMigration config={config} target={host} active={active && !hidden} /> : null}
    {projects.length > 0 ? <>
      <SearchInput className="settings-resource-search" aria-label={`Find a project on ${host?.label ?? hostId}`}
        clearLabel="Clear project filter" placeholder="Find a project or worktree…" value={query} onValueChange={setQuery} />
      <div className="host-projects__list">{matches.map(project => <section key={project.id} className="host-projects__project" data-project-id={project.id}>
        <header><ThemeObjectFolderOpenIcon size={15} aria-hidden="true" /><strong>{project.name}</strong>
          <small>{project.workspaces.filter(workspace => workspace.kind === 'worktree').length} worktrees</small></header>
        <ul>{project.workspaces.map(workspace => <li key={workspace.id} data-registered-folder={workspace.id}>
          {workspace.kind === 'worktree' ? <ThemeObjectBranchIcon size={14} aria-hidden="true" /> : <ThemeObjectFolderOpenIcon size={14} aria-hidden="true" />}
          <div><strong>{workspace.name}</strong><small>{workspace.kind === 'worktree' ? `Worktree · ${workspace.branch ?? 'branch unconfirmed'}` : 'Folder'}</small>
            <code title={workspace.path}>{displayPath(workspace.path, workspace.hostId)}</code></div>
          <Button type="button" disabled={busy} aria-label={`Open ${workspace.name}`} onClick={() => void openRegistered(workspace)}>Open</Button>
        </li>)}</ul>
      </section>)}</div>
      {matches.length === 0 ? <p role="status" className="settings-resource-empty">No projects match “{query}”.</p> : null}
    </> : <div className="settings-resource-editor__empty"><ThemeObjectFolderOpenIcon size={24} aria-hidden="true" /><strong>No projects yet</strong>
      <p>Add a folder on this environment. Branches and worktrees stay in the project’s Git tools.</p></div>}
  </section>
})

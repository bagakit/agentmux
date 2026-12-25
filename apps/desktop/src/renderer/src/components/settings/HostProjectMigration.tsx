import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
import { useMemo, useRef, useState } from 'react'
import type { AppConfig, SshHostConfig } from '../../../../shared/contracts'
import type { ProjectMigrationRequest, ProjectMigrationResult } from '../../../../shared/project-migration'
import { api } from '../../lib/api'
import { SelectionField } from '../SelectionField'
import './host-project-migration.css'

const Disclosure = semanticIconComponent('navigation.disclosure')
const Down = semanticIconComponent('navigation.down')
const labels = { ready: 'Will add', added: 'Added', existing: 'Already here', duplicate: 'Shared folder', skipped: 'Skipped' }
type Migration = { request: ProjectMigrationRequest; result?: ProjectMigrationResult; error?: string }

export function HostProjectMigration({ config, target, active }: { config: AppConfig; target: SshHostConfig; active: boolean }) {
  const candidates = useMemo(() => {
    const registered = new Set(config.workspaces.map(workspace => workspace.hostId))
    return config.hosts.filter((host): host is SshHostConfig => host.kind === 'ssh' && host.id !== target.id &&
      !!host.runtimeId && host.runtimeId !== target.runtimeId && registered.has(host.id))
  }, [config.hosts, config.workspaces, target.id, target.runtimeId])
  const [expanded, setExpanded] = useState(false)
  const [operation, setOperation] = useState<Migration>()
  const latest = useRef<ProjectMigrationRequest | null>(null)
  if (!candidates.length || !target.runtimeId) return null

  const source = candidates.find(host => host.id === operation?.request.source.id)
  const current = !!operation && sameHostConnectionConfiguration(source, operation.request.source) &&
    sameHostConnectionConfiguration(target, operation.request.target)
  const pending = !!operation && !operation.result && !operation.error
  const applying = pending && operation.request.step === 'apply'
  const result = current ? operation.result : undefined
  const preview = operation?.request.step === 'preview'
  const count = result?.items.filter(item => item.status === (preview ? 'ready' : 'added')).length ?? 0

  async function run(request: ProjectMigrationRequest) {
    if (!active || applying || latest.current !== (operation?.request ?? null)) return
    latest.current = request
    setOperation({ request })
    try {
      const result = await api.workspaces.migrateProjects(request)
      if (latest.current === request) setOperation({ request, result })
    } catch (error) {
      if (latest.current === request) setOperation({ request, error: presentError(error) })
    }
  }

  function check(host: SshHostConfig) {
    void run({ source: host, target, step: 'preview' })
  }

  function toggle() {
    if (!expanded && !operation) {
      const matches = candidates.filter(host => host.hostname === target.hostname && host.user === target.user)
      if (matches.length === 1) check(matches[0]!)
    }
    setExpanded(!expanded)
  }

  return <section className="host-migration" data-project-migration>
    <button type="button" className="host-migration__toggle" aria-expanded={expanded} onClick={toggle}>
      {expanded ? <Down size={13} /> : <Disclosure size={13} />}Migrate projects from another host
    </button>
    {expanded && active ? <div className="host-migration__content">
      <div className="host-migration__endpoints">
        <div><span>From</span>
          <SelectionField label="Source host" placeholder="Choose a saved host" disabled={applying}
            value={source?.id ?? null} options={candidates.map(host => ({ value: host.id, label: host.label, description: host.id }))}
            onValueChange={id => { const chosen = candidates.find(host => host.id === id); if (chosen) check(chosen) }} />
          {source ? <small>{source.id}</small> : null}
        </div>
        <div><span>To</span><strong>{target.label}</strong><small>{target.id}</small></div>
      </div>
      {operation && !current ? <p role="status">The saved connection changed. Check the source and preview again.</p>
        : operation?.error ? <p role="alert">{preview ? 'Preview unavailable.' : 'Migration could not be confirmed.'} {operation.error}</p>
          : pending ? <p role="status">{preview ? 'Checking folders on the destination…' : 'Backing up the original views…'}</p> : null}
      {result ? <>
        <strong role="status">{count} {count === 1 ? 'project' : 'projects'} {preview ? 'to add' : 'added'}</strong>
        {result.items.length > 0 ? <ul>{result.items.map((item, index) => <li key={index}>
          <div><strong>{item.name}</strong><span data-state={item.status}>{labels[item.status]}</span></div>
          <code>{item.path}</code>{item.detail ? <small>{item.detail}</small> : null}
        </li>)}</ul> : null}
        {result.backupPath ? <div className="host-migration__backup"><strong>Backup saved</strong><code>{result.backupPath}</code></div> : null}
        {preview ? <p>AgentMux backs up the original views{count ? ' before registering existing paths on the destination' : ''}. Source projects and history stay in place. The backup excludes remote sessions.</p> : null}
      </> : null}
      {source && !pending ? <div className="host-migration__actions">
        <Button onClick={() => check(source)}>Check again</Button>
        {preview && result ? <Button variant="primary" onClick={() => void run({ source, target, step: 'apply', planId: result.planId })}>
          {count ? 'Back up & migrate' : 'Back up only'}
        </Button> : null}
      </div> : null}
    </div> : null}
  </section>
}

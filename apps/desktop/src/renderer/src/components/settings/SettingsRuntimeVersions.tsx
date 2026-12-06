import { useEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { RuntimeVersion } from '../../../../shared/native-runtime-repair'
import { api } from '../../lib/api'

const readDesktop = () => api.ui.readLoadedIdentity()
const readRuntime = async () => (await api.spatial.owner()).owner
const readVersion = () => api.ui.readRuntimeVersion()

function useVersionSource<T>(active: boolean, refresh: number, read: () => Promise<T>) {
  const [observation, setObservation] = useState<{ value?: T; status: 'checking' | 'observed' | 'failed' }>({ status: 'checking' })
  useEffect(() => {
    if (!active) return
    let current = true
    setObservation(previous => ({ ...previous, status: 'checking' }))
    void read().then(value => {
      if (current) setObservation({ value, status: 'observed' })
    }, () => {
      if (current) setObservation(previous => ({ ...previous, status: 'failed' }))
    })
    return () => { current = false }
  }, [active, refresh, read])
  const status = observation.status === 'checking' ? 'Checking…' : 'Unconfirmed'
  const stale = observation.value && observation.status !== 'observed' ? <small>Last observed · {status}</small> : null
  return { value: observation.value, status, stale }
}

function LocalRuntime({ version, note }: { version: RuntimeVersion; note: React.ReactNode }) {
  const { image, startup, bundled } = version
  const detail = image === 'current' ? 'Matches this app'
    : image === 'different' ? 'A different build is running'
    : image === 'absent' ? 'No local service detected' : 'Running build unconfirmed'
  const result = startup === 'upgraded' ? 'Updated at startup. Original tasks verified.'
    : startup === 'checking' ? 'Startup check in progress. Refresh to check again.'
    : startup === 'installer' ? 'The installer handled this launch.'
    : startup === 'old-confirmed' ? 'Update deferred at startup. The original service stayed active.'
    : startup === 'incompatible' ? 'The builds could not switch live at startup. No tasks were stopped.'
    : startup === 'unknown' ? 'Startup result unconfirmed. Refresh checks the running build.'
    : null
  return <div>
    <dt>Local service</dt>
    <dd><span>{detail}</span>{note}
      {bundled && <small>Bundled source <code>{bundled.slice(0, 12)}</code></small>}
      {result && <small>{result}</small>}
    </dd>
  </div>
}

/** This window and the original local Runtime are independent read-only sources. */
export function SettingsRuntimeVersions({ active }: { active: boolean }) {
  const [refresh, setRefresh] = useState(0)
  const { value: desktop, status: desktopStatus, stale: desktopNote } = useVersionSource(active, refresh, readDesktop)
  const { value: runtime, status: runtimeStatus, stale: runtimeNote } = useVersionSource(active, refresh, readRuntime)
  const version = useVersionSource(active, refresh, readVersion)
  const appVersion = desktop?.appVersion ?? desktop?.package?.appVersion
  const source = desktop?.package?.appVersion === appVersion ? desktop?.package?.sourceCommit : undefined
  const renderer = desktop?.renderer
  const kernel = runtime?.ctxmux
  const core = runtime?.availability === 'connected' ? runtime : undefined

  return <section className="settings-group general-settings__versions" aria-label="App and kernel versions" data-settings-field="runtime-versions">
    <header><span>Versions</span><Button type="button" className="general-settings__version-refresh" aria-label="Refresh versions"
      onClick={() => setRefresh(value => value + 1)}>Refresh</Button></header>
    <dl>
      <div>
        <dt>App</dt>
        <dd>{appVersion ? <code>{appVersion}</code> : desktopStatus}{desktopNote}
          {source ? <small>Source commit<code className="general-settings__version-digest">{source.slice(0, 20)}<wbr />{source.slice(20)}</code></small> : null}</dd>
      </div>
      <div>
        <dt>Kernel (ctxmux)</dt>
        <dd>{kernel ? <><code>{kernel.buildIdentity}</code><small>Protocol {kernel.protocolVersion}</small></> : runtimeStatus}{runtimeNote}</dd>
      </div>
      {version.value ? <LocalRuntime version={version.value} note={version.stale} /> : <div><dt>Local service</dt><dd>{version.status}</dd></div>}
      <div>
        <dt>Renderer build</dt>
        <dd>{renderer ? <><small>{renderer.kind === 'staged' ? 'Staged' : 'Bundled'}</small><code className="general-settings__version-digest">{renderer.id.slice(0, 32)}<wbr />{renderer.id.slice(32)}</code></> : desktopStatus}{desktopNote}</dd>
      </div>
      <div>
        <dt>Core protocol</dt>
        <dd>{core ? <><code>{core.protocolVersion}</code><small>Instance <code>{core.ownerInstanceId}</code></small></> : runtimeStatus}{runtimeNote}</dd>
      </div>
    </dl>
  </section>
}

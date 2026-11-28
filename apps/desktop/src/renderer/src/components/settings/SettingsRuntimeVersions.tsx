import { useEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { DesktopLoadedIdentity } from '../../../../shared/client-observation'
import type { RuntimeVersion } from '../../../../shared/native-runtime-repair'
import { api } from '../../lib/api'

type RuntimeOwner = Awaited<ReturnType<typeof api.spatial.owner>>['owner']

function LocalRuntime({ version }: { version: RuntimeVersion }) {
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
    <dd><span>{detail}</span>
      {bundled && <small>Bundled source <code>{bundled.slice(0, 12)}</code></small>}
      {result && <small>{result}</small>}
    </dd>
  </div>
}

/** This window and the original local Runtime are independent read-only sources. */
export function SettingsRuntimeVersions({ active }: { active: boolean }) {
  const [desktop, setDesktop] = useState<DesktopLoadedIdentity | null | undefined>()
  const [runtime, setRuntime] = useState<RuntimeOwner | null | undefined>()
  const [version, setVersion] = useState<RuntimeVersion | null>(null)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    if (!active) return
    let current = true
    setDesktop(undefined)
    setRuntime(undefined)
    setVersion(null)
    void api.ui.readRuntimeVersion().then(value => { if (current) setVersion(value) }, () => {
      if (current) setVersion({ image: 'unknown', bundled: null, startup: 'unknown' })
    })
    void api.ui.readLoadedIdentity().then(result => { if (current) setDesktop(result) }, () => { if (current) setDesktop(null) })
    void api.spatial.owner().then(({ owner }) => { if (current) setRuntime(owner) }, () => { if (current) setRuntime(null) })
    return () => { current = false }
  }, [active, refresh])

  const appVersion = desktop?.appVersion ?? desktop?.package?.appVersion
  const source = desktop?.package?.appVersion === appVersion ? desktop?.package?.sourceCommit : undefined
  const renderer = desktop?.renderer
  const kernel = runtime?.ctxmux
  const core = runtime?.availability === 'connected' ? runtime : undefined
  const desktopStatus = desktop === undefined && active ? 'Checking…' : 'Unconfirmed'
  const runtimeStatus = runtime === undefined && active ? 'Checking…' : 'Unconfirmed'

  return <section className="settings-group general-settings__versions" aria-label="App and kernel versions" data-settings-field="runtime-versions">
    <header><span>Versions</span><Button type="button" className="general-settings__version-refresh" aria-label="Refresh versions" disabled={active && desktop === undefined && runtime === undefined}
      onClick={() => setRefresh(value => value + 1)}>Refresh</Button></header>
    <dl>
      <div>
        <dt>App</dt>
        <dd>{appVersion ? <code>{appVersion}</code> : desktopStatus}
          {source ? <small>Source commit<code className="general-settings__version-digest">{source.slice(0, 20)}<wbr />{source.slice(20)}</code></small> : null}</dd>
      </div>
      <div>
        <dt>Kernel (ctxmux)</dt>
        <dd>{kernel ? <><code>{kernel.buildIdentity}</code><small>Protocol {kernel.protocolVersion}</small></> : runtimeStatus}</dd>
      </div>
      {version && <LocalRuntime version={version} />}
      <div>
        <dt>Renderer build</dt>
        <dd>{renderer ? <><small>{renderer.kind === 'staged' ? 'Staged' : 'Bundled'}</small><code className="general-settings__version-digest">{renderer.id.slice(0, 32)}<wbr />{renderer.id.slice(32)}</code></> : desktopStatus}</dd>
      </div>
      <div>
        <dt>Core protocol</dt>
        <dd>{core ? <><code>{core.protocolVersion}</code><small>Instance <code>{core.ownerInstanceId}</code></small></> : runtimeStatus}</dd>
      </div>
    </dl>
  </section>
}

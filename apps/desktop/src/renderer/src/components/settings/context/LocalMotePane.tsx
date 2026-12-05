import { useContext, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import { isMoteNewTarget, moteArchiveIssue } from '@agentmux/host/mote-model'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { moteConnectionTarget } from '../../../lib/mote-connection-default'
import { useMoteHomes } from '../useMoteHomes'
import type { SettingsPaneProps } from '../settings-catalog'
import { ContextHome } from './ContextHome'
import './context-settings.css'

export type Home = { target: MotePreferencesTarget; name: string; archived: boolean }

/** Navigation between grants, subscriptions and automation keeps the exact selected Home. */
export function LocalMotePane({ active, onNavigate, children, intro, footer }: Pick<SettingsPaneProps, 'active' | 'onNavigate'> & {
  children(home: Home & { id: string }): ReactNode
  intro?: ReactNode
  footer?: ReactNode
}) {
  const { scopes, directory, bindings } = useMoteHomes(active)
  const [selection, select] = useContext(ContextHome)!
  const homes = scopes.flatMap(scope => {
    const target = moteConnectionTarget(scope, bindings)
    return target?.expectedResource.hostId === 'local' ? [{ target, name: scope.topic.title, path: scope.rootPath, id: JSON.stringify(target),
      archived: !isMoteNewTarget(scope.topic, true), issue: moteArchiveIssue(scope.topic) }] : []
  })
  const home = selection ? homes.find(item => item.id === selection) : homes.length === 1 ? homes[0] : undefined
  return <div className="settings-pane-stack context-settings">
    {intro}
    <section>
      {homes.length ? <label>Mote
        <NativeSelect value={home?.id ?? ''} onChange={event => select(event.target.value)}>
          <option value="" disabled>Choose a Mote</option>
          {homes.map(item => <option key={item.id} value={item.id}>{item.name}{item.archived ? ' (archived)' : ''} · {item.path}</option>)}
        </NativeSelect>
      </label> : <p role="status">{directory.reading ? 'Loading Motes…' : 'No local Mote home is available.'}</p>}
      {home && <p className="context-home">Local home <code>{home.path}</code></p>}
      {home?.archived && <p role="status">Archived Mote. Restore it in Motes to grant new access. Existing access can still be revoked.</p>}
      {home?.issue && <p role="alert">{home.issue}</p>}
      {selection && !home && homes.length > 0 && <p role="alert">The selected home is unavailable. Choose a Mote to continue.</p>}
      {directory.error && <p role="alert">{directory.error}</p>}
      {!homes.length && !directory.reading && <Button onClick={() => onNavigate('mote')}>Open Motes</Button>}
    </section>
    {home && children(home)}
    {footer}
  </div>
}

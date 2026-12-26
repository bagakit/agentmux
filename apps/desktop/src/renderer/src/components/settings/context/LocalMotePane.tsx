import { moteScheduleScope } from '../../../lib/schedule-draft'
import { useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import { isMoteNewTarget, moteArchiveIssue } from '@agentmux/host/mote-model'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { moteConnectionTarget } from '../../../lib/mote-connection-default'
import { useMoteHomes } from '../useMoteHomes'
import type { SettingsPaneProps } from '../settings-catalog'
import { ContextHome, contextRoute } from './ContextHome'
import './context-settings.css'

export type Home = { target: MotePreferencesTarget; name: string; archived: boolean }

export function useLocalMoteHomes(active: boolean) {
  const { scopes, directory, bindings, retry } = useMoteHomes(active)
  const homes = useMemo(() => scopes.flatMap(scope => {
    const target = moteConnectionTarget(scope, bindings)
    return target?.expectedResource.hostId === 'local' ? [{ target, name: scope.topic.title, summary: scope.topic.summary, path: scope.rootPath, scheduleScope: moteScheduleScope(scope), id: JSON.stringify(target),
      archived: !isMoteNewTarget(scope.topic, true), issue: moteArchiveIssue(scope.topic) }] : []
  }), [scopes, bindings])
  return { homes, directory, retry }
}

type LocalHome = ReturnType<typeof useLocalMoteHomes>['homes'][number]
export type HomeSelection = { homes: LocalHome[]; home: LocalHome | undefined; select(id: string): void }

/** Navigation between grants, subscriptions and automation keeps the exact selected Home. */
export function LocalMotePane({ active, onNavigate, children, intro, footer, navigationRequest, renderHomes }: Pick<SettingsPaneProps, 'active' | 'onNavigate' | 'navigationRequest'> & {
  children(home: Home & { id: string }): ReactNode
  renderHomes?(selection: HomeSelection): ReactNode
  intro?: ReactNode
  footer?: ReactNode
}) {
  const { homes, directory, retry } = useLocalMoteHomes(active)
  const [selection, select] = useContext(ContextHome)!
  const previous = useRef<SettingsPaneProps['navigationRequest']>(undefined)
  const route = useMemo(() => contextRoute(navigationRequest?.field), [navigationRequest])
  const requested = active && previous.current !== navigationRequest ? route : undefined
  const destination = requested && (homes.find(item => sameMotePreferencesTarget(item.target, requested.target))?.id ?? JSON.stringify(requested.target))
  useLayoutEffect(() => {
    if (!active) { previous.current = undefined; return }
    if (destination) select(destination)
    previous.current = navigationRequest
  }, [active, destination, navigationRequest, select])
  const key = destination ?? selection
  const home = key ? homes.find(item => item.id === key) : homes.length === 1 ? homes[0] : undefined
  return <div className="settings-pane-stack context-settings">
    {intro}
    <section className="mote-destination" data-settings-field={route && navigationRequest?.field}>
      {homes.length ? renderHomes ? renderHomes({ homes, home, select }) : <label>Mote
        <NativeSelect title={home?.path} value={home?.id ?? ''} onChange={event => select(event.target.value)}>
          <option value="" disabled>Choose a Mote</option>
          {homes.map(item => <option key={item.id} value={item.id}>{item.name}{item.archived ? ' (archived)' : ''} · {item.path}</option>)}
        </NativeSelect>
      </label> : <div className="context-line">
        <p role="status">{directory.error ? 'Mote homes could not be confirmed.' : directory.reading || retry && !directory.topics ? 'Loading Motes…' :
          !retry ? 'The local Mote workspace is unavailable.' : 'No local Mote home is available.'}</p>
        {!directory.reading && <Button onClick={() => onNavigate('mote')}>Mote settings</Button>}
      </div>}
      {home?.archived && !renderHomes && <p role="status">Archived Mote. Restore it in Motes to grant new access. Existing access can still be revoked.</p>}
      {home?.issue && <p role="alert">{home.issue}</p>}
      {key && !home && homes.length > 0 && <p role="alert">The selected home is unavailable. Choose a Mote to continue.</p>}
      {directory.error && <p role="alert">{directory.error} {retry && <Button disabled={directory.reading} onClick={retry}>Retry directory</Button>}</p>}
    </section>
    {home && children(home)}
    {footer}
  </div>
}

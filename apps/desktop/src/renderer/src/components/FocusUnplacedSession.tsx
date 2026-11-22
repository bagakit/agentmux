import { useContext, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { SessionSnapshot } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { SettingsNavigation } from './SettingsNavigation'

export function FocusUnplacedSession({ session, name, issue, retainedTab, hasWorkspace, onOpen }: {
  session: SessionSnapshot; name: string; issue: string; retainedTab: boolean; hasWorkspace: boolean; onOpen: () => void
}) {
  const settings = useContext(SettingsNavigation)
  const [checked, setChecked] = useState<string>()
  const state = session.runUnobserved ? 'Run state unknown' : session.processState
  const location = retainedTab ? 'The original Tab has no confirmed location.'
    : !hasWorkspace ? 'Reconnect the resource workspace to open this conversation.' : 'This conversation has no open Tab.'
  async function refreshLocations() {
    try {
      await useAppStore.getState().refreshSpatialState()
      setChecked('Work surface locations refreshed.')
    } catch (error) { setChecked(presentError(error)) }
  }
  return <section className="focus-unplaced-agent" aria-label="Original conversation">
    <strong>{name}</strong>
    <span className="focus-unplaced-agent__state">{state}</span>
    <p>{location}</p>
    {retainedTab ? <Button type="button" onClick={() => void refreshLocations()}>Refresh locations</Button>
      : !hasWorkspace && settings ? <Button type="button" onClick={() => settings.openHost(session.hostId)}>Open device settings</Button>
      : <Button type="button" data-focus-open-placeless="" onClick={onOpen}>
        {!hasWorkspace ? 'Recheck workspace' : !session.runUnobserved && session.processState === 'running' ? 'Open original terminal' : 'Open original conversation'}
      </Button>}
    {checked ? <span role="status">{checked}</span> : null}
    <details><summary>Location details</summary>{issue}
      {!hasWorkspace ? <div>{session.hostId} · {session.workspacePath}</div> : null}
    </details>
  </section>
}

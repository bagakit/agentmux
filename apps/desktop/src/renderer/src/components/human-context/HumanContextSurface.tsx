import { useContext, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { useAppStore } from '../../store'
import { SettingsNavigation } from '../SettingsNavigation'
import { HumanInbox } from './HumanInbox'
import './HumanContextSurface.css'

/** Only an explicit selection or a restored surface opens the archive. Keep the
 * same local reader across work switches, without persisting message bodies. */
export function HumanContextSurface() {
  const active = useAppStore(state => state.mainSurface === 'human-context')
  const navigation = useContext(SettingsNavigation)
  const [opened, setOpened] = useState(active)
  if (!opened && !active) return null
  if (!opened) setOpened(true)
  return <section data-human-context-view className="human-context-surface" aria-label="Human Context" hidden={!active} inert={!active}>
    <header className="human-context-heading">
      <SemanticIcon name="object.human-context" size={18} aria-hidden="true" />
      <h2>Human Context</h2>
      <span>Local history</span>
      {navigation && <Button onClick={() => navigation.open('context-sources')}>Manage sources</Button>}
    </header>
    <HumanInbox />
  </section>
}

import { useState } from 'react'
import { useAppStore } from '../../store'
import { HumanInbox } from './HumanInbox'
import './HumanContextSurface.css'

/** Only an explicit selection or a restored surface opens the archive. Keep the
 * same local reader across work switches, without persisting message bodies. */
export function HumanContextSurface() {
  const active = useAppStore(state => state.mainSurface === 'human-context')
  const [opened, setOpened] = useState(active)
  if (!opened && !active) return null
  if (!opened) setOpened(true)
  return <section data-human-context-view data-app-page-content className="human-context-surface" aria-label="Human Context" hidden={!active} inert={!active}>
    <HumanInbox active={active} />
  </section>
}

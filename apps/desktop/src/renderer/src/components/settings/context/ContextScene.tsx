import { useId } from 'react'
import navigatorArt from '@agentmux/client-ui/brand/illustrations/concepts/human-navigator.webp'
import routeReader from '@agentmux/client-ui/brand/illustrations/concepts/human-route-reader.webp'
import '../settings-concept-intro.css'
import './context-settings.css'

const scenes = {
  account: {
    title: 'Verify your identity',
    description: 'Check your account before choosing a source. Verification reads no messages and gives Motes no access.',
    art: navigatorArt
  },
  addSource: {
    title: 'Add sources',
    description: 'Choose one or more sources. Saving grants no Mote access.',
    art: routeReader
  }
}

export function ContextScene({ scene }: { scene: keyof typeof scenes }) {
  const id = useId()
  const { title, description, art } = scenes[scene]
  return <div className="settings-concept-intro settings-concept-intro--workview context-scene" data-scene={scene} role="group" aria-labelledby={id}>
    <div className="settings-concept-intro__copy">
      <h3 className="settings-concept-intro__title" id={id}>{title}</h3>
      <p className="settings-concept-intro__description">{description}</p>
    </div>
    <div className="context-scene__art" aria-hidden="true">
      <img src={art} alt="" draggable={false} />
    </div>
  </div>
}

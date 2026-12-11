import { useId } from 'react'
import navigatorArt from '@agentmux/client-ui/brand/illustrations/concepts/human-navigator.webp'
import routeReader from '@agentmux/client-ui/brand/illustrations/concepts/human-route-reader.webp'
import steward from '@agentmux/client-ui/brand/illustrations/goals/goal-understand.png'
import companion from '@agentmux/client-ui/brand/illustrations/goals/goal-ideas.png'
import ledger from '@agentmux/client-ui/brand/illustrations/concepts/recall-fold.png'
import seal from '@agentmux/client-ui/brand/illustrations/concepts/promotion-identity.png'
import '../settings-concept-intro.css'
import './context-settings.css'

const scenes = {
  account: {
    title: 'Verify your identity',
    description: 'Check your account before choosing a conversation. Verification reads no messages and gives Motes no access.',
    art: [navigatorArt]
  },
  addSource: {
    title: 'Add a source',
    description: 'Start with the last 24 hours. Saving grants no Mote access.',
    art: [routeReader]
  },
  sources: {
    title: 'Start with the last 24 hours',
    description: 'Collect on demand or, where supported, in the background. Saving a source grants no Mote access.',
    art: [routeReader]
  },
  access: {
    title: 'Sending as you',
    description: 'Read access alone never allows sending. You approve the exact message and destination each time.',
    art: [steward, seal]
  },
  subscriptions: {
    title: 'What pausing keeps',
    description: 'The grant stays in place. Reading, sync and triggers stop for this conversation. Other grants and delivered work stay unchanged.',
    art: [companion, ledger]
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
      {art.map(src => <img key={src} src={src} alt="" draggable={false} />)}
    </div>
  </div>
}

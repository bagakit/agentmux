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
    title: 'Your account on this Host',
    description: 'Verify your account before choosing a conversation. This check reads no messages and grants no access to a Mote.',
    art: [navigatorArt]
  },
  chooseAccount: {
    title: 'Choose a personal account',
    description: 'Use a saved account or connect one here. Verification reads no messages.',
    art: [navigatorArt]
  },
  chooseConversation: {
    title: 'Choose a conversation',
    description: 'Browse names only, or enter a conversation ID.',
    art: [routeReader]
  },
  choosePolicy: {
    title: 'What should this Host keep?',
    description: 'Your first collection starts with the last 24 hours. Saving grants no Mote access.',
    art: [routeReader]
  },
  sources: {
    title: 'Personal collection',
    description: 'Start with the last 24 hours. Collect on demand or, where supported, in the background. Saving a source grants no Mote access.',
    art: [routeReader]
  },
  access: {
    title: 'Read access and one-time approvals',
    description: 'Choose a Mote and its reading limits. Sending as you always needs approval for the exact message and destination.',
    art: [steward, seal]
  },
  subscriptions: {
    title: 'Delivery to one Mote',
    description: 'Pausing keeps the grant but stops reading, sync and triggers for that conversation. Other grants and work already delivered are unaffected.',
    art: [companion, ledger]
  }
}

export function ContextScene({ scene }: { scene: keyof typeof scenes }) {
  const id = useId()
  const { title, description, art } = scenes[scene]
  return <div className="settings-concept-intro settings-concept-intro--workview context-scene" data-scene={scene} data-setup={scene.startsWith('choose') || undefined} role="group" aria-labelledby={id}>
    <div className="settings-concept-intro__copy">
      <h3 className="settings-concept-intro__title" id={id}>{title}</h3>
      <p className="settings-concept-intro__description">{description}</p>
    </div>
    <div className="context-scene__art" aria-hidden="true">
      {art.map(src => <img key={src} src={src} alt="" draggable={false} />)}
    </div>
  </div>
}

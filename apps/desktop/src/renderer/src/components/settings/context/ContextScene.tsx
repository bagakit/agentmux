import { useId } from 'react'
import curator from '@agentmux/client-ui/brand/illustrations/goals/goal-custom.png'
import collector from '@agentmux/client-ui/brand/illustrations/goals/goal-next.png'
import steward from '@agentmux/client-ui/brand/illustrations/goals/goal-understand.png'
import companion from '@agentmux/client-ui/brand/illustrations/goals/goal-ideas.png'
import lens from '@agentmux/client-ui/brand/illustrations/concepts/focus-workframe.png'
import ledger from '@agentmux/client-ui/brand/illustrations/concepts/recall-fold.png'
import seal from '@agentmux/client-ui/brand/illustrations/concepts/promotion-identity.png'
import archive from '@agentmux/client-ui/brand/illustrations/concepts/space-workchamber.png'
import '../settings-concept-intro.css'
import './context-settings.css'

const scenes = {
  account: {
    title: 'Your account on this Host',
    description: 'Check which personal account the Host can use. You choose conversations and permissions separately.',
    character: curator, object: lens
  },
  sources: {
    title: 'Keep a personal history',
    description: 'Collect one page at a time. The first regular collection covers the last 24 hours. Sharing with a Mote is optional.',
    character: collector, object: archive
  },
  access: {
    title: 'Share on your terms',
    description: 'Choose a Mote and its reading limits. Sending as you always needs approval for the exact message and destination.',
    character: steward, object: seal
  },
  subscriptions: {
    title: 'Where your Mote left off',
    description: 'Check reading limits and progress for each conversation. Opening this page leaves unread messages untouched.',
    character: companion, object: ledger
  }
}

export function ContextScene({ scene }: { scene: keyof typeof scenes }) {
  const id = useId()
  const { title, description, character, object } = scenes[scene]
  return <div className="settings-concept-intro settings-concept-intro--workview context-scene" data-scene={scene} role="group" aria-labelledby={id}>
    <div className="settings-concept-intro__copy">
      <h3 className="settings-concept-intro__title" id={id}>{title}</h3>
      <p className="settings-concept-intro__description">{description}</p>
    </div>
    <div className="context-scene__art" aria-hidden="true">
      <img src={character} alt="" draggable={false} />
      <img src={object} alt="" draggable={false} />
    </div>
  </div>
}

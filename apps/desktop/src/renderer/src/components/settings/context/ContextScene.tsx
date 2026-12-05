import { useId } from 'react'
import human from '@agentmux/client-ui/brand/illustrations/concepts/human-relief.svg'
import folio from '@agentmux/client-ui/brand/illustrations/concepts/human-context-relief.svg'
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
    art: [human]
  },
  sources: {
    title: 'Choose what to keep',
    description: 'Collect on demand or in the background, starting with the last 24 hours. You decide what to share with a Mote.',
    art: [folio]
  },
  access: {
    title: 'Share on your terms',
    description: 'Choose a Mote and its reading limits. Sending as you always needs approval for the exact message and destination.',
    art: [steward, seal]
  },
  subscriptions: {
    title: 'Where your Mote left off',
    description: 'Check reading limits and progress for each conversation. Opening this page leaves unread messages untouched.',
    art: [companion, ledger]
  }
}

export function ContextScene({ scene }: { scene: keyof typeof scenes }) {
  const id = useId()
  const { title, description, art } = scenes[scene]
  return <div className="settings-concept-intro settings-concept-intro--workview context-scene" data-scene={scene} data-relief={art.length === 1 || undefined} role="group" aria-labelledby={id}>
    <div className="settings-concept-intro__copy">
      <h3 className="settings-concept-intro__title" id={id}>{title}</h3>
      <p className="settings-concept-intro__description">{description}</p>
    </div>
    <div className="context-scene__art" aria-hidden="true">
      {art.map(src => <img key={src} src={src} alt="" draggable={false} />)}
    </div>
  </div>
}

import { Fragment } from 'react'
import type { FocusMessageLine } from '../lib/focus-message-context'
import { FocusSpeakerAvatar } from './FocusSpeakerAvatar'
import { FocusExcerpt } from './FocusExcerpt'

const headings = { earlier: 'Earlier in this conversation', later: 'Later in this conversation', group: 'Conversation excerpts' }

export function FocusMessageContext({ lines }: { lines: readonly FocusMessageLine[] }) {
  return <div className="recent-focus__message-context">
    {lines.map(({ speaker, identity, text, at, when }, index) => <Fragment key={index}>
      {when !== lines[index - 1]?.when && <h4>{headings[when]}</h4>}
      <div data-nearby-record={when}>
        <FocusSpeakerAvatar speaker={speaker} identity={identity} size={20} />
        <strong>{identity.name}</strong><span>{at}</span>
        <p dir="auto"><FocusExcerpt text={text} /></p>
      </div>
    </Fragment>)}
  </div>
}

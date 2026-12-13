import type { ConversationSpeaker } from '@agentmux/client-ui/conversation-speaker'
import type { FocusDescribeSpeaker } from '../lib/conversation-sender-details'
import { ConversationMessageAvatar } from './ConversationMessageAvatar'
import { ConversationSpeakerAvatar } from './ConversationSpeakerAvatar'

/** The resolver owns the source boundary. Never look up a foreign Session by its local id. */
export function FocusSpeakerAvatar({ speaker, identity, size }: {
  speaker: ConversationSpeaker; identity: ReturnType<FocusDescribeSpeaker>; size: number
}) {
  if ((speaker.role === 'human' && identity.avatar) || (identity.executorId && !identity.mote)) {
    return <ConversationMessageAvatar speaker={speaker} name={identity.name} size={size} humanSize={size}
      executorId={identity.executorId} providerId={identity.providerId} />
  }
  return <ConversationSpeakerAvatar speaker={speaker} name={identity.name} channelProfile={identity.channelProfile}
    mote={identity.mote} {...(identity.providerId ? { providerId: identity.providerId } : {})} size={size} />
}

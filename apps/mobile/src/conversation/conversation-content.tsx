import type { ReactNode } from 'react'
import { MotePeriodConversation } from '@agentmux/client-ui/components/MoteConversationThreads'
import { MoteDirectThreads } from '@agentmux/client-ui/components/MoteDirectThreads'
import { MobileMoteConversationStart, MobileMoteStartRecovery } from '../navigation/MobileMoteConversationStart'
import { MobileConversationSurface } from './MobileConversationSurface'
import { MobileMoteComposer, mobileSessionComposerSource, mobileWelcomeComposerSource } from './mote-composer'

const components = {
  MobileConversationSurface, MobileMoteComposer, mobileSessionComposerSource, mobileWelcomeComposerSource,
  MobileMoteConversationStart, MobileMoteStartRecovery, MotePeriodConversation, MoteDirectThreads
}

/** Keep the reader and draft owners mounted independently of the editor download. */
export default function ConversationContent({ children }: { children(views: typeof components): ReactNode }) {
  return children(components)
}

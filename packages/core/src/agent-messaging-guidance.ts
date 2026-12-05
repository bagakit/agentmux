import { guideSharedMessagingContract } from './generated/agentmux-guides.js'
import { guideText } from './guide-text.js'
export * from './agent-messaging-entries.js'

/** Shared communication contract from the Message CLI guide. */
export const AGENTMUX_AGENT_MESSAGING_GUIDANCE = /* @__PURE__ */ guideText(guideSharedMessagingContract)

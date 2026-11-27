import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { FocusAgentPinMode } from '../../../shared/focus-preferences'

export const focusAgentPinLabels: Record<FocusAgentPinMode, string> = {
  both: 'Pinned and in list',
  'pinned-only': 'Pinned only',
}

export function FocusAgentPinMark({ mode, size = 14 }: { mode: FocusAgentPinMode; size?: number }) {
  return <SemanticIcon name={mode === 'pinned-only' ? 'object.focus-pinned-only' : 'action.pin'} size={size} data-focus-pin-mark="" />
}

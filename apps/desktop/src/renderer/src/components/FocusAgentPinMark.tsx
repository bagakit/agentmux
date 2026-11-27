import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { FocusAgentPinMode } from '../../../shared/focus-preferences'

const Pin = semanticIconComponent('action.pin')

export const focusAgentPinLabels: Record<FocusAgentPinMode, string> = {
  both: 'Pinned and in list',
  'pinned-only': 'Pinned only',
}

export function FocusAgentPinMark({ mode, size = 14 }: { mode: FocusAgentPinMode; size?: number }) {
  return <Pin size={size} fill={mode === 'pinned-only' ? 'currentColor' : 'none'} />
}

import type { SemanticIconId } from './icon-catalog.js'

/** CSS and native widgets consume these semantic masks while retaining their original DOM state. */
export const NATIVE_ICON_PROJECTIONS = {
  '--native-checkbox-mask': 'control.checkbox-checked',
  '--native-checkbox-mixed-mask': 'control.checkbox-mixed',
  '--native-radio-mask': 'control.radio-checked',
  '--native-disclosure-mask': 'navigation.disclosure',
  '--native-select-open-mask': 'control.select-open',
  '--native-window-resize-mask': 'layout.resize-window',
  '--native-connection-connected-mask': 'status.connection-connected',
  '--native-connection-unconfirmed-mask': 'status.connection-unconfirmed',
  '--native-presence-unknown-mask': 'status.presence-unknown',
  '--native-presence-starting-mask': 'status.presence-starting',
  '--native-presence-neutral-mask': 'status.presence-neutral',
  '--native-presence-working-mask': 'status.presence-working',
  '--native-presence-running-mask': 'status.presence-running',
  '--native-presence-waiting-mask': 'status.presence-waiting',
  '--native-presence-blocked-mask': 'status.presence-blocked',
  '--native-presence-error-mask': 'status.presence-error',
  '--native-presence-exited-mask': 'status.presence-exited',
  '--native-presence-done-mask': 'status.presence-done',
  '--native-presence-disconnected-mask': 'status.presence-disconnected',
  '--native-permission-safe-mask': 'status.permission-safe',
  '--native-permission-caution-mask': 'status.permission-caution',
  '--native-permission-danger-mask': 'status.permission-danger',
  '--native-permission-unknown-mask': 'status.permission-unknown'
} as const satisfies Record<string, SemanticIconId>

export const NATIVE_ICON_IMAGES = {
  '--native-select-open-image': 'control.select-open',
  '--native-date-open-image': 'control.date-open',
  '--native-time-open-image': 'control.time-open'
} as const satisfies Record<string, SemanticIconId>

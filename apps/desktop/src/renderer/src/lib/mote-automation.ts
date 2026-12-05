import type { AutomationHook } from '@agentmux/core'
import type { MoteScheduleThreadPolicy } from '@agentmux/core/schedule-rpc'

export type HookRule = NonNullable<AutomationHook['rules']>[number]
export const hookEvents = ['group', 'mention', 'direct'] as const
export const hookLabels = {
  group: 'Group messages',
  mention: 'Group @mentions of me',
  direct: 'Direct messages'
} satisfies Record<HookRule['event'], string>

export const threadLabels = {
  shared: 'Shared automation Thread',
  reuse: 'Dedicated Thread',
  'per-occurrence': 'New Thread each time'
} satisfies Record<MoteScheduleThreadPolicy, string>

import type { AutomationHook, AutomationHookExecution } from '@agentmux/core'
import type { MoteScheduleThreadPolicy } from '@agentmux/core/schedule-rpc'

export type HookRule = NonNullable<AutomationHook['rules']>[number]
export const hookStatus = {
  pending: 'Matched · Pending', accepted: 'Input accepted', unknown: 'Outcome unknown',
  cancelled: 'Cancelled', completed: 'Completed', failed: 'Failed'
} satisfies Record<AutomationHookExecution['status'], string>
export const hookEvents = ['group', 'mention', 'direct'] as const
export const hookLabels = {
  group: 'Group messages',
  mention: 'Group @mentions of me',
  direct: 'Direct messages',
  document: 'Document edits',
  command: 'My commands',
  reaction: 'My reactions',
  broadcast: 'Group @all',
  'document-mention': 'Document @mentions of me'
} satisfies Record<HookRule['event'], string>

export const isDocumentEvent = (event: HookRule['event']) => event === 'document' || event === 'document-mention'
export const requiresTriage = (event: HookRule['event']) =>
  event === 'command' || event === 'reaction' || event === 'broadcast' || event === 'document-mention'

export function triageLimit(hook: AutomationHook, event: HookRule['event']) {
  if (!hook.triageSupported) return 'This Host has not reported support for private triage.'
  if (!hook.context) return 'Check the subscription’s reading limits before enabling triage.'
  if (hook.context.archive) return 'Private triage requires a live subscription.'
  if (!isDocumentEvent(event) && (hook.context.read !== 'full' || hook.context.retention !== 'full'))
    return 'Private triage requires full message access and full retention for this source.'
}

export const threadLabels = {
  shared: 'Shared automation Thread',
  reuse: 'Dedicated Thread',
  'per-occurrence': 'New Thread each time'
} satisfies Record<MoteScheduleThreadPolicy, string>

export function hookTiming(event: HookRule['event']) {
  return event === 'group' ? { debounceMs: 30000, maxWaitMs: 120000 } : { debounceMs: 1000, maxWaitMs: 10000 }
}

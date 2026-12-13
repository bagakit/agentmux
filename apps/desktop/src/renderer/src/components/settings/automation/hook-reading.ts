import type { AutomationHook, AutomationHookRule } from '@agentmux/core'

/** For message events only. Counts and document edits have their own fixed limits. */
export function messageTextLimit(scope: NonNullable<AutomationHook['context']>, event: AutomationHookRule['event']) {
  if (scope.read === 'metadata') return { label: 'No new message text', reason: 'This Mote cannot read text.' }
  if (scope.retention === 'metadata') return { label: 'No new message text', reason: 'This source keeps no text for new messages.' }
  if (event === 'mention' && scope.read === 'summary') return { label: 'Mention text withheld', reason: 'Previews hide mentions.' }
}

import type { FocusContext } from './focus-context'
import { currentDisplayNameRevision, focusAgentNameEditor, useAppStore } from '../store'

export type FocusNameVersion = { override: string | null; nameRevision: number }
export type FocusNameSave = {
  operationId: string
  applied: boolean
  nameRevision: number
  diskDurability: 'confirmed' | 'unconfirmed'
  issue: string | null
}

export type FocusNameEditor = {
  inspect(): Promise<FocusNameVersion>
  save(value: string | null, expectedNameRevision: number): Promise<FocusNameSave>
  confirm(operationId: string): Promise<FocusNameSave>
}
export function focusAgentRenameDraft(context: FocusContext) {
  const owner = context.access ? context.access.rename : focusAgentNameEditor(context.id)
  const revision = context.access ? context.access.nameRevision : currentDisplayNameRevision('agent-session', context.id)
  if (owner && revision !== undefined) return { name: context.name, revision, owner }
  useAppStore.getState().reportError(new Error('The original name owner is unavailable. Check the original Agent and try opening Rename again.'))
  return null
}

import type { CollaborationRelation } from './agent-collaboration'

export type FocusRelationKind = CollaborationRelation['kind']

// A path is a projection. Only the four original relation kinds have evidence.
const styles = {
  creation: { color: 'var(--text-2)', head: 'open', symbol: 'object.agent-creation', dash: undefined },
  derivation: { color: 'var(--purple)', head: 'open', symbol: 'object.agent-derivation', dash: undefined },
  communication: { color: 'var(--blue)', head: 'filled', symbol: null, dash: '5 3.5' },
  supervision: { color: 'var(--amber)', head: 'filled', symbol: 'object.clipboard', dash: '7 3 1 3' },
  path: { color: 'var(--text-2)', head: 'open', symbol: 'object.link', dash: undefined }
} as const

export const focusRelationStyle = (kind: FocusRelationKind) => styles[kind]

/** Screen lengths only. Leave room for a complete repeat before the solid tip. */
export function focusRelationStroke(kind: FocusRelationKind, length: number) {
  const { color, dash } = styles[kind]
  return { stroke: color, strokeDasharray: length >= (kind === 'supervision' ? 34 : 20) ? dash : undefined }
}

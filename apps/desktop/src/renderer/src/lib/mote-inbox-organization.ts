export type MoteInboxGroup = { id: string; name: string; collapsed?: true }
export type MoteInboxGroups = {
  groups: readonly MoteInboxGroup[]
  membership: Readonly<Record<string, string>>
}

export const emptyMoteInboxGroups: MoteInboxGroups = { groups: [], membership: {} }
export const MOTE_INBOX_PIN_SCOPE = 'mote-inbox'
export const MOTE_INBOX_GROUP_NAME_LIMIT = 72

export type MoteInboxRowIdentity =
  | { kind: 'mote'; topicId: string }
  | { kind: 'group'; groupId: string }
  | { kind: 'peer'; runtimeId: string; spaceId: string }

export function moteInboxKey(identity: MoteInboxRowIdentity): string {
  switch (identity.kind) {
    case 'mote': return JSON.stringify(['mote', identity.topicId])
    case 'group': return JSON.stringify(['group', identity.groupId])
    case 'peer': return JSON.stringify(['peer', identity.runtimeId, identity.spaceId])
  }
}

export function parseMoteInboxGroups(input: unknown): MoteInboxGroups | undefined {
  if (input === undefined) return undefined
  if (!input || typeof input !== 'object' || !('groups' in input) || !Array.isArray(input.groups) ||
      !('membership' in input) || !input.membership || typeof input.membership !== 'object' || Array.isArray(input.membership)) {
    throw new Error('Invalid Mote inbox groups')
  }
  const groups: MoteInboxGroup[] = []
  const ids = new Set<string>()
  for (const group of input.groups) {
    if (!group || typeof group.id !== 'string' || !group.id || ids.has(group.id) || typeof group.name !== 'string' ||
        !group.name.trim() || group.name.length > MOTE_INBOX_GROUP_NAME_LIMIT ||
        group.collapsed !== undefined && group.collapsed !== true) throw new Error('Invalid Mote inbox group')
    ids.add(group.id)
    groups.push({ id: group.id, name: group.name, ...(group.collapsed ? { collapsed: true } : {}) })
  }
  const membership = Object.fromEntries(Object.entries(input.membership).filter(([, id]) => typeof id === 'string' && ids.has(id)))
  return { groups, membership }
}

type InboxRow = { key: string; pinned: boolean }
export type MoteInboxSection<Row> =
  | { kind: 'pinned' | 'ungrouped'; rows: Row[] }
  | { kind: 'group'; group: MoteInboxGroup; rows: Row[] }

/** The directory supplies rows in recency order. Preferences only organize those originals. */
export function groupMoteInbox<Row extends InboxRow>(rows: readonly Row[], preferences: MoteInboxGroups): MoteInboxSection<Row>[] {
  const pinned: Row[] = [], ungrouped: Row[] = []
  const sections = preferences.groups.map(group => ({ kind: 'group' as const, group, rows: [] as Row[] }))
  const byId = new Map(sections.map(section => [section.group.id, section.rows]))
  for (const row of rows) {
    const placement = row.pinned ? pinned : byId.get(preferences.membership[row.key] ?? '') ?? ungrouped
    placement.push(row)
  }
  return [...(pinned.length ? [{ kind: 'pinned' as const, rows: pinned }] : []), ...sections,
    ...(ungrouped.length ? [{ kind: 'ungrouped' as const, rows: ungrouped }] : [])]
}

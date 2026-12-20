import type { AutomationFilters } from '@agentmux/client-ui/automation'
import { z } from 'zod'
import { desktopUserFragments } from '../../lib/desktop-user-state'

const member = 'automationSavedFilters'
const key = z.string().min(1).max(4096).regex(/^[^\0\r\n]+$/u).refine(value => !!value.trim())
const category = z.enum(['agent', 'mote', 'thread', 'legacy'])
const targetKey = z.tuple([key, key, key, category, key])
const target = z.string().refine(value => {
  if (!value || category.safeParse(value).success) return true
  try {
    const parts = JSON.parse(value)
    return targetKey.safeParse(parts).success && JSON.stringify(parts) === value
  } catch { return false }
})

const role = z.enum(['receiver', 'assigned'])
const kind = z.enum(['schedule', 'progress', 'goal', 'heartbeat', 'event', 'recording', 'legacy'])
const more = z.strictObject({
  hosts: z.array(z.strictObject({ hostId: key, owner: key })),
  kinds: z.array(kind),
  targets: z.array(target.min(1)),
  roles: z.array(role)
})
// Only the explicitly named predicate crosses the Desktop preference boundary.
const predicate = z.strictObject({
  query: z.string().max(4096).regex(/^[^\0\r\n]*$/u),
  kind: z.union([z.literal(''), kind]),
  hostId: z.union([z.literal(''), key]),
  owner: key.optional(),
  target,
  role: z.union([z.literal(''), role]),
  more: more.optional()
}).refine(({ hostId, owner, target, kind, role, more }) => {
  if (!!hostId !== !!owner) return false
  if (!more) return true
  const valid = (first: string, rest: string[]) =>
    rest.length === 0 || (!!first && new Set([first, ...rest]).size === rest.length + 1)
  return valid(hostId, more.hosts.map(h => h.hostId)) && valid(target, more.targets) &&
    valid(kind, more.kinds) && valid(role, more.roles)
})
export const nameLimit = 64
export const filterLimit = 100
const entry = z.strictObject({
  name: z.string().min(1).max(nameLimit).regex(/^[^\0\r\n]+$/u).refine(name => name.trim() === name),
  filters: predicate
})
export type SavedFilter = z.infer<typeof entry>
export type FilterList = { raw: string | null; items: SavedFilter[] }
const savedDocument = z.strictObject({ version: z.literal(1), items: z.array(entry).max(filterLimit) })

export function savedFilter(name: string, { query, kind, hostId, owner, target, role, more }: AutomationFilters) {
  return entry.safeParse({ name, filters: { query, kind, hostId, owner, target, role, more } })
}

function parse(raw: string | null) {
  if (raw === null) return []
  if (typeof raw !== 'string') throw Error('Invalid saved filters')
  const { items } = savedDocument.parse(JSON.parse(raw))
  if (new Set(items.map(item => item.name.toLowerCase())).size !== items.length) throw Error('Duplicate filter names')
  return items
}

export async function readFilters(): Promise<FilterList> {
  let items: SavedFilter[] | undefined
  const raw = await desktopUserFragments.load(member, value => { items = parse(value) })
  return { raw, items: items ?? parse(raw) }
}

export async function writeFilters(previous: FilterList, items: SavedFilter[]): Promise<FilterList | 'full' | null> {
  const raw = JSON.stringify({ version: 1, items })
  // This fragment also travels with unrelated Desktop checkpoints. Limit its encoded
  // contribution once per explicit save. Deletion remains possible for a larger old list.
  if (items.length > previous.items.length && new TextEncoder().encode(JSON.stringify(raw)).length > 64 * 1024) return 'full'
  const current = desktopUserFragments.read(member)
  // A retry can already be present in the Desktop writer after an unknown ACK.
  // Never replace intervening edits from a different Automation window.
  if (current !== previous.raw && current !== raw) return null
  if (current !== raw) desktopUserFragments.write(member, raw)
  await desktopUserFragments.checkpoint(member)
  return { raw, items }
}

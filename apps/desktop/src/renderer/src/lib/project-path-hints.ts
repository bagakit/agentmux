import { matchesSpaceQuery } from './space-tree-navigation'

type Row = { name: string; path: string }
type Suffix = { count: number; children: Map<string, Suffix> }
const suffix = (): Suffix => ({ count: 0, children: new Map() })

/** Index distinct paths within a device before filtering. Only repeated names
 * need a suffix tree. Each directory segment is visited at most twice. */
export function projectPathHints(rows: readonly Row[]) {
  const names = new Map<string, Set<string>>()
  for (const { name, path } of rows) {
    const key = name.toLocaleLowerCase()
    const paths = names.get(key) ?? new Set<string>()
    paths.add(path)
    names.set(key, paths)
  }
  const hints = new Map<string, string>()
  for (const [name, paths] of names) {
    if (paths.size < 2) continue
    const root = suffix()
    const parts = [...paths].map(path => {
      const separator = path.includes('\\') && !path.includes('/') ? '\\' : '/'
      const segments = path.split(separator).reverse()
      let node = root
      for (const segment of segments) {
        const child = node.children.get(segment) ?? suffix()
        node.children.set(segment, child)
        node = child
        node.count++
      }
      return { path, separator, segments }
    })
    for (const { path, separator, segments } of parts) {
      let node = root
      let length = 0
      for (const segment of segments) {
        node = node.children.get(segment)!
        length++
        if (node.count === 1) break
      }
      const hint = length === segments.length ? path : '…' + separator + segments.slice(0, length).reverse().join(separator)
      hints.set(JSON.stringify([name, path]), hint)
    }
  }
  return (name: string, path: string) => hints.get(JSON.stringify([name.toLocaleLowerCase(), path]))
}

export type ProjectPathMatch = { hint: string | undefined; workspaceId?: string }

export function projectPathMatch(query: string, context: string, row: Row, displayed: string,
  hints: ReturnType<typeof projectPathHints>, members: readonly (Row & { id: string })[] = [],
  display: (path: string) => string = path => path): ProjectPathMatch {
  if (query.trim() && !matchesSpaceQuery(query, context, row.name)) {
    if (matchesSpaceQuery(query, context, row.name, row.path, displayed)) return { hint: displayed }
    let match: ProjectPathMatch | undefined
    for (const member of members) {
      if (member.path === row.path) continue
      const path = display(member.path)
      if (!matchesSpaceQuery(query, context, row.name, member.path, path)) continue
      if (match) return { hint: hints(row.name, displayed) }
      match = { hint: path, workspaceId: member.id }
    }
    if (match) return match
  }
  return { hint: hints(row.name, displayed) }
}

/** A transient locator for one immutable Store queue. Routing and authority
 * always come from the row at the indexed position, never from this cache. */
type Row = { operationId: string; archived?: boolean; recoveredSourceInput?: unknown }
type Index = { positions: Map<string, number[]>; active: number }
const indices = new WeakMap<readonly Row[], Index>()

function active(row: Row): number {
  return !row.archived && row.recoveredSourceInput === undefined ? 1 : 0
}

function add(index: Index, row: Row, offset: number) {
  const id = row.operationId, positions = index.positions.get(id)
  if (positions) positions.push(offset)
  else index.positions.set(id, [offset])
  index.active += active(row)
}

export function indexSteers<T extends Row>(queue: readonly T[], visit?: (entry: T, offset: number) => void) {
  const index: Index = { positions: new Map(), active: 0 }
  queue.forEach((entry, offset) => {
    if (!entry) return
    add(index, entry, offset)
    visit?.(entry, offset)
  })
  indices.set(queue, index)
  return index
}

function indexOf(queue: readonly Row[]) { return indices.get(queue) ?? indexSteers(queue) }
export function activeSteerCount(queue: readonly Row[] | undefined): number {
  return queue ? indexOf(queue).active : 0
}
export function steerPositions(queue: readonly Row[] | undefined, id: string): readonly number[] {
  return queue ? indexOf(queue).positions.get(id) ?? [] : []
}
export function findSteer<T extends Row>(queue: readonly T[] | undefined, id: string): T | undefined {
  const offset = steerPositions(queue, id)[0]
  return offset === undefined ? undefined : queue?.[offset]
}

// Move the private index, never mutate an old Store snapshot or retain its
// entries. Reading a retired snapshot again builds an independent locator.
function transfer<T extends Row>(queue: readonly T[], next: T[], index: Index): T[] {
  indices.delete(queue)
  indices.set(next, index)
  return next
}

export function appendSteer<T extends Row>(queue: readonly T[], entry: T): T[] {
  const index = indexOf(queue), next = [...queue, entry]
  add(index, entry, queue.length)
  return transfer(queue, next, index)
}

/** Change just the matching operation. A legacy queue can have several
 * candidates, so check the complete original target in the projection. */
export function projectSteer<T extends Row>(queue: T[], id: string, project: (row: T, offset: number) => T): T[] {
  const index = indexOf(queue)
  let next: T[] | undefined, delta = 0, renamed = false
  for (const offset of index.positions.get(id) ?? []) {
    const row = queue[offset]!, projected = project(row, offset)
    if (projected === row) continue
    next ??= queue.slice()
    next[offset] = projected
    if (projected.operationId !== id) renamed = true
    delta += active(projected) - active(row)
  }
  if (!next) return queue
  if (renamed) { indexSteers(next); return next }
  index.active += delta
  return transfer(queue, next, index)
}

export function swapSteers<T extends Row>(queue: T[], a: number, b: number): T[] {
  const index = indexOf(queue), next = queue.slice()
  next[a] = queue[b]!
  next[b] = queue[a]!
  const left = index.positions.get(queue[a]!.operationId)!
  const right = index.positions.get(queue[b]!.operationId)!
  if (left !== right) {
    left[left.indexOf(a)] = b
    right[right.indexOf(b)] = a
    if (left.length > 1) left.sort((x, y) => x - y)
    if (right.length > 1) right.sort((x, y) => x - y)
  }
  return transfer(queue, next, index)
}

export function filterSteers<T extends Row>(queue: readonly T[], keep: (row: T) => boolean): T[] {
  const index: Index = { positions: new Map(), active: 0 }
  const next: T[] = []
  for (const row of queue) if (keep(row)) {
    add(index, row, next.length)
    next.push(row)
  }
  indices.set(next, index)
  return next
}

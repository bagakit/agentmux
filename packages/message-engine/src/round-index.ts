// Sequence determines which jobs precede a fence. Round determines which
// eligible job is owed a turn. An AVL tree in sequence order with the oldest
// candidate in each subtree answers both questions along one search path.
type Rank = { sequence: number; ordinal: number; round: number }

function earlier(a: Rank, b: Rank): boolean {
  return a.sequence < b.sequence || a.sequence === b.sequence && a.ordinal < b.ordinal
}

function oldest<T extends Rank>(a: T, b: T | undefined): T {
  return b && (b.round < a.round || b.round === a.round && earlier(b, a)) ? b : a
}

class Node<T extends Rank> {
  left: Node<T> | undefined
  right: Node<T> | undefined
  height = 1
  best: T
  constructor(public entry: T) { this.best = entry }

  refresh(): this {
    this.height = 1 + Math.max(this.left?.height ?? 0, this.right?.height ?? 0)
    this.best = oldest(oldest(this.entry, this.left?.best), this.right?.best)
    return this
  }

  get balance(): number { return (this.left?.height ?? 0) - (this.right?.height ?? 0) }

  rotateLeft(): Node<T> {
    const top = this.right!
    this.right = top.left
    top.left = this.refresh()
    return top.refresh()
  }

  rotateRight(): Node<T> {
    const top = this.left!
    this.left = top.right
    top.right = this.refresh()
    return top.refresh()
  }

  rebalance(): Node<T> {
    if (this.balance > 1) {
      if (this.left!.balance < 0) this.left = this.left!.rotateLeft()
      return this.rotateRight()
    }
    if (this.balance < -1) {
      if (this.right!.balance > 0) this.right = this.right!.rotateRight()
      return this.rotateLeft()
    }
    return this.refresh()
  }
}

function first<T extends Rank>(node: Node<T>): T {
  while (node.left) node = node.left
  return node.entry
}

function insert<T extends Rank>(node: Node<T> | undefined, entry: T): Node<T> {
  if (!node) return new Node(entry)
  if (earlier(entry, node.entry)) node.left = insert(node.left, entry)
  else node.right = insert(node.right, entry)
  return node.rebalance()
}

function remove<T extends Rank>(node: Node<T>, entry: T): Node<T> | undefined {
  if (entry === node.entry) {
    if (!node.left) return node.right
    if (!node.right) return node.left
    node.entry = first(node.right)
    node.right = remove(node.right, node.entry)
  } else if (earlier(entry, node.entry)) node.left = remove(node.left!, entry)
  else node.right = remove(node.right!, entry)
  return node.rebalance()
}

/** Remove entries before changing their rank. Never retain a node in the
 * membership map, so a discarded snapshot cannot keep its siblings alive. */
export class RoundIndex<T extends Rank> {
  private root: Node<T> | undefined
  next = 1

  get pending(): boolean { return !!this.root }
  get first(): T | undefined { return this.root && first(this.root) }
  clear(): void { this.root = undefined }
  add(entry: T): void { this.root = insert(this.root, entry) }
  remove(entry: T): void { this.root = remove(this.root!, entry) }

  before(fence: T | undefined, limit = Infinity): T | undefined {
    let node = this.root, best: T | undefined
    while (node) {
      if (!fence || earlier(node.best, fence)) {
        best = oldest(node.best, best)
        break
      }
      if (earlier(node.entry, fence)) {
        // The entire left subtree is eligible. Only the right can straddle the fence.
        best = oldest(oldest(node.entry, node.left?.best), best)
        node = node.right
      } else node = node.left
    }
    return best && best.round <= limit ? best : undefined
  }
}

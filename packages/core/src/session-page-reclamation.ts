import type { DatabaseSync } from 'node:sqlite'

// An explicit transfer may release only its own pages. Offline reclamation
// uses the committed freelist instead. Neither drains an unbounded backlog.
export function sessionReclamationPages(pageSize: number, bytes: number) {
  return Math.min(256, Math.floor(bytes / pageSize))
}

export function reclaimSessionPages(db: DatabaseSync, bytes: number) {
  if (db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum !== 2) return
  const pageSize = Number(db.prepare('PRAGMA page_size').get()!.page_size)
  const pages = sessionReclamationPages(pageSize, bytes)
  if (pages > 0) db.exec(`PRAGMA incremental_vacuum(${pages})`)
}

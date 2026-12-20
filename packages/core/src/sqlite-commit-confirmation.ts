import { open, type FileHandle } from 'node:fs/promises'
import { dirname } from 'node:path'

export async function syncDatabasePath(path: string): Promise<void> {
  await syncAndClose(await open(path, 'r'))
}

/**
 * After an in-place DELETE/EXTRA commit SQLite has already synced the database
 * and retired the rollback journal. Confirm both paths under the original writer
 * lease, including retries after a lost ACK. Never use for file publication.
 */
export async function confirmSqliteCommit(path: string): Promise<void> {
  const file = await open(path, 'r')
  let directory: FileHandle
  try { directory = await open(dirname(path), 'r') }
  catch (error) {
    await syncAndClose(file)
    // Keep working with one spare descriptor, without retrying a failed sync.
    if (['EMFILE', 'ENFILE'].includes((error as NodeJS.ErrnoException).code ?? '')) return syncDatabasePath(dirname(path))
    throw error
  }
  // Neither a failure nor success on one side can release the other handle.
  const results = await Promise.allSettled([syncAndClose(file), syncAndClose(directory)])
  const failures = results.filter(result => result.status === 'rejected').map(result => result.reason)
  if (failures.length === 1) throw failures[0]
  if (failures.length) throw new AggregateError(failures, 'Database file and directory confirmations failed.')
}

async function syncAndClose(handle: FileHandle): Promise<void> {
  let failure: unknown
  try { await handle.sync() } catch (error) { failure = error }
  try { await handle.close() } catch (error) {
    failure = failure === undefined ? error : Object.assign(new Error('Database sync and cleanup failed.', { cause: failure }), { cleanup: [error] })
  }
  if (failure !== undefined) throw failure
}

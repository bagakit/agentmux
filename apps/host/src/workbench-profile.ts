import { lstat, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

/** The original native profile has one configuration and one workbench. */
export function workbenchProfile(directory: string) {
  return { configuration: join(directory, 'agentmux.config.json'), workbench: join(directory, 'workbench-user-state.json') }
}

export const workbenchApplicationId = 0x414d5857
export const workbenchVersion = 1
export const workbenchUnavailable = () => Object.assign(new Error('The original Desktop database is missing or has changed. Restore its original data before saving.'),
  { code: 'WORKBENCH_USER_DATABASE_UNAVAILABLE' })

export function workbenchUserDatabasePath(path: string): string {
  return extname(path) === '.json' ? path.slice(0, -'.json'.length) + '.sqlite' : path + '.sqlite'
}

export async function readWorkbenchWitness(path: string): Promise<string | undefined> {
  let value: string
  try { value = (await readFile(path, 'utf8')).trim() }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error }
  if (!/^[a-f0-9-]{36}$/.test(value)) throw workbenchUnavailable()
  return value
}

/** The writer checks full document metadata. A route reader only needs the original incarnation. */
export function openWorkbenchDatabase(path: string, readOnly: boolean, validate: (database: DatabaseSync) => void): DatabaseSync {
  const url = pathToFileURL(path)
  url.searchParams.set('mode', readOnly ? 'ro' : 'rw')
  const database = new DatabaseSync(url, { readOnly })
  try {
    database.exec('PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF')
    if (!readOnly) database.exec('PRAGMA synchronous = EXTRA')
    if (database.prepare('PRAGMA application_id').get()?.application_id !== workbenchApplicationId ||
        database.prepare('PRAGMA user_version').get()?.user_version !== workbenchVersion) throw workbenchUnavailable()
    validate(database)
    return database
  } catch (error) { database.close(); throw error }
}

export function savedWorkbenchFields(db: DatabaseSync, names: readonly ('meshDeviceLinks' | 'meshGatewayRuntimeId' | 'surveyCollectedZones')[]): Record<string, unknown> {
  return Object.fromEntries(db.prepare(
    `SELECT name, body FROM document_rows WHERE scope = 'state' AND name IN (${names.map(() => '?').join(', ')})`
  ).all(...names).map(row => [String(row.name), JSON.parse(String(row.body))]))
}

/** Read one committed field. A standalone reader cannot adopt an unacknowledged database. */
export async function readProfileDeviceLinks(workbench: string): Promise<unknown> {
  const path = workbenchUserDatabasePath(workbench)
  const witness = await readWorkbenchWitness(path + '.identity')
  if (!witness || !(await lstat(path)).isFile()) return
  const db = openWorkbenchDatabase(path, true, database => {
    if (database.prepare('SELECT incarnation FROM metadata WHERE id = 1').get()?.incarnation !== witness)
      throw workbenchUnavailable()
  })
  try { return savedWorkbenchFields(db, ['meshDeviceLinks']).meshDeviceLinks }
  finally { db.close() }
}

import { constants } from 'node:fs'
import { access } from 'node:fs/promises'

/** A private checkout may remove published permissions through its umask. */
export async function matchesArtifactPermissions(path: string, actual: number, published: number): Promise<boolean> {
  if ((actual & 0o777 & ~published) !== 0) return false
  if ((published & 0o111) === 0) return true // The digest read verifies readability.
  try {
    await access(path, constants.X_OK)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EACCES') return false
    throw error
  }
}

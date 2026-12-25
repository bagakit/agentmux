import { createHash } from 'node:crypto'

/** The current native or released owner. Its cold address is never copied into a client observation. */
export type BrowserRestoreOwner = {
  workspaceId: string | null
  mode: 'normal' | 'private'
  profileId: string | null
  digest: string | undefined
}

/** Compare the exact normal page accepted by Main without exporting its old URL. */
export function browserRestoreDigest(browserId: string, workspaceId: string | null, profileId: string | null, url: string): string {
  return createHash('sha256').update(JSON.stringify([browserId, workspaceId, profileId, url])).digest('hex')
}

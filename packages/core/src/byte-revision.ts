import { sha256 } from '@noble/hashes/sha2.js'

/** Browser-safe digest of the pinned local bytes, also usable on insecure LAN origins. */
export function byteRevision(bytes: Uint8Array): string {
  return 'sha256:' + Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

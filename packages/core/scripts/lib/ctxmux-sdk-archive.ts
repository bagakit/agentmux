import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

interface SdkManifest {
  sdk: { archive: { path: string; sha256: string; bytes: number } }
}

/** Resolve the SDK of the artifact under inspection, which may be an older installation. */
export function ctxmuxSdkArchive(root: string, manifest: SdkManifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))): string {
  const archive = manifest.sdk.archive
  if (basename(archive.path) !== archive.path || !archive.path.endsWith('.tgz')) {
    throw new Error('The Runtime SDK archive must belong to this artifact.')
  }
  const file = join(root, archive.path)
  const bytes = readFileSync(file)
  if (bytes.length !== archive.bytes || createHash('sha256').update(bytes).digest('hex') !== archive.sha256) {
    throw new Error('Runtime SDK archive does not match its manifest.')
  }
  return file
}

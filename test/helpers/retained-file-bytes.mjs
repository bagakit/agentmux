import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

// Include stray copies and sidecars in a settled, isolated fixture. File
// lengths do not measure physical writes or the private cost of shared blocks.
export async function retainedFileBytes(root) {
  let bytes = 0
  for (const file of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) bytes += (await stat(join(file.parentPath, file.name))).size
  }
  return bytes
}

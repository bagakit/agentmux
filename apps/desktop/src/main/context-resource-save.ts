import { constants } from 'node:fs'
import { link, lstat, open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import { AgentMuxError, downloadContextResource, parseUserContextParams } from '@agentmux/core'
import { mintObjectId } from '@agentmux/core/object-id'
import type { ContextSaveResult } from '../shared/contracts.js'

/** Treat a remote name as an editable suggestion, never a path. */
function suggestion(name: unknown) {
  if (typeof name !== 'string') throw new AgentMuxError('Choose an attachment name.', 'INVALID_CONTROL_REQUEST')
  const leaf = name.split(/[\\/]/u).pop()?.replace(/[\p{Cc}\p{Cf}:]/gu, '').trim().replace(/^\.+/u, '')
  return leaf && Buffer.byteLength(leaf) <= 255 ? leaf : 'attachment'
}

async function revision(path: string) {
  const stat = await lstat(path, { bigint: true }).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code !== 'ENOENT') throw cause
  })
  if (!stat) return null
  if (!stat.isFile()) throw new Error('Choose a regular file for this attachment.')
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('/')
}

// Filesystem errors can contain private destination paths. Only the native
// sheet has those paths, never the Host or the calling document.
async function local<T>(operation: () => Promise<T>) {
  try { return await operation() }
  catch (cause) {
    const code = (cause as NodeJS.ErrnoException)?.code
    if (code === 'ENOSPC' || code === 'EDQUOT') throw Error('Not enough space. Free space or choose another folder.')
    if (code === 'EEXIST') throw Error('A new file appeared at the destination. Choose a file again.')
    throw Error('Could not write this file. Check the destination and try saving again.')
  }
}

export async function saveContextResource(parent: BrowserWindow, raw: unknown, name: unknown,
  read: Parameters<typeof downloadContextResource>[1], progress: (bytes: number) => void,
  signal: AbortSignal): Promise<ContextSaveResult> {
  const input = parseUserContextParams('context.resource', raw)
  if (Object.keys(input).some(key => !['source', 'sequence', 'resourceId'].includes(key)))
    throw new AgentMuxError('Choose the original attachment to save.', 'INVALID_CONTROL_REQUEST')
  const choice = await dialog.showSaveDialog(parent, { title: 'Save attachment', defaultPath: suggestion(name),
    properties: ['showOverwriteConfirmation', 'createDirectory'] })
  if (choice.canceled || !choice.filePath) return { status: 'cancelled' }
  signal.throwIfAborted()
  const path = choice.filePath
  const expected = await local(() => revision(path))
  const temporary = join(dirname(path), '.agentmux-' + mintObjectId() + '.partial')
  const file = await local(() => open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600))
  let published = false
  let written = 0, reportedAt = -Infinity
  try {
    try {
      const total = await downloadContextResource(input, read, async bytes => {
        signal.throwIfAborted()
        await local(() => file.writeFile(bytes))
        written += bytes.byteLength
        const now = performance.now()
        if (now - reportedAt >= 250) {
          reportedAt = now
          progress(written)
        }
      }, signal)
      signal.throwIfAborted()
      if (!written || total !== written) throw Error('Incomplete attachment. Try saving again.')
      await local(() => file.sync())
    } finally { await local(() => file.close()) }

    // A native confirmation belongs to the file at selection, not another
    // file that arrived while we were downloading. Publish a new name only
    // if still absent, or atomically replace the unchanged confirmed file.
    if (expected !== null && expected !== await local(() => revision(path)))
      throw Error('The destination changed during download. Choose a file again.')
    signal.throwIfAborted()
    if (expected === null) await local(() => link(temporary, path))
    else {
      await local(() => rename(temporary, path))
      published = true
    }
    return { status: 'saved', bytes: written }
  } finally {
    if (!published) await local(() => unlink(temporary))
  }
}

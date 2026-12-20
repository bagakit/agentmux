import { createHash, randomUUID } from 'node:crypto'
import { close, constants, fchmod, fstat, fsync, read, writeFile, type BigIntStats } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { directoryLinkAt, directoryOpenAt, directoryRenameAt, directoryUnlinkAt, openDirectoryWriteParent,
  syncDirectoryWriteParent, tryLockDirectory, type DirectoryWriteParent } from './directory-write.js'
import { AgentMuxError } from './errors.js'
import { isNoteMarkdownPath } from './note-format-metadata.js'
import type { FileCreateParams, FileWriteContext, FileWriteParams, FileWriteReceipt } from './public-rpc-files.js'

const closeFd = promisify(close), syncFd = promisify(fsync), writeFd = promisify(writeFile)
const chmodFd = promisify(fchmod), readFd = promisify(read)
const metadata = (fd: number) => new Promise<BigIntStats>((yes, no) =>
  fstat(fd, { bigint: true }, (err, info) => err ? no(err) : yes(info)))
const limit = 16 * 1024 * 1024
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const changed = () => new AgentMuxError('The original file or directory changed. Keep your draft and refresh the original project.', 'SPACE_DIRECTORY_CHANGED')
const same = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino
const refused = (code: string, message: string): FileWriteReceipt => ({ status: 'error', code, message })

/** A bounded observation of the named entry, never a symbolic link or a pipe. */
async function observe(parent: DirectoryWriteParent, name: string) {
  let fd: number
  try { fd = directoryOpenAt(parent, name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  try {
    const info = await metadata(fd)
    if (!info.isFile() || info.size > BigInt(limit)) throw new AgentMuxError(
      'Choose an ordinary text file up to 16 MiB. The original entry was kept.', 'WORKSPACE_FILE_NOT_EDITABLE')
    const bytes = Buffer.alloc(Number(info.size))
    for (let at = 0; at < bytes.length;) {
      const { bytesRead } = await readFd(fd, bytes, at, bytes.length - at, at)
      if (!bytesRead) throw changed()
      at += bytesRead
    }
    const after = await metadata(fd)
    if (after.size !== info.size || after.ctimeNs !== info.ctimeNs || after.mtimeNs !== info.mtimeNs) throw changed()
    if (bytes.includes(0) || !Buffer.from(bytes.toString('utf8')).equals(bytes)) throw new AgentMuxError(
      'The original file contains binary data. Its bytes and your text draft were kept.', 'WORKSPACE_BINARY_FILE_NOT_EDITABLE')
    return { info, revision: digest(bytes) }
  } finally { await closeFd(fd) }
}

/** Same lock and publication protocol as the native Workspace writer. Each
 * transaction owns a parent fd until after fsync and the final named read. */
export async function saveHeadlessFile(root: string, p: FileWriteParams | FileCreateParams,
  current: () => Promise<void>, context?: FileWriteContext): Promise<FileWriteReceipt> {
  if (isNoteMarkdownPath(p.path) || p.recallCopy || 'operationId' in p || context?.expectedCreateScope)
    return refused('CONTROL_UNAVAILABLE', 'Use the original Note or scoped creation owner. This draft was kept.')
  const bytes = Buffer.from(p.content)
  if (bytes.length > limit || bytes.includes(0) || bytes.toString('utf8') !== p.content)
    return refused('WORKSPACE_FILE_NOT_EDITABLE', 'Save valid UTF-8 text up to 16 MiB. The original and your draft were kept.')
  const name = basename(p.path), path = resolve(root, dirname(p.path))
  const location = await realpath(path)
  if (location !== root && !location.startsWith(root === sep ? sep : root + sep)) throw changed()
  const original = await stat(location, { bigint: true })
  const parent = await openDirectoryWriteParent(location, { dev: String(original.dev), ino: String(original.ino), realpath: location })
  const confirm = async () => {
    await current()
    if (await realpath(path) !== location || !same(original, await stat(location, { bigint: true }))) throw changed()
  }
  let published = false
  try {
    try {
      const deadline = performance.now() + 10000
      while (!tryLockDirectory(parent)) {
        if (performance.now() >= deadline) return refused('WORKSPACE_FILE_BUSY', 'Another save still owns this directory. Keep your draft and retry.')
        await delay(16)
      }
      await confirm()
      const before = await observe(parent, name)
      if ((before?.revision ?? null) !== p.expectedRevision)
        return { status: 'conflict', observedRevision: before?.revision ?? null }
      const temp = '.agentmux-save-' + randomUUID()
      const fd = directoryOpenAt(parent, temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
      let staged = true
      try {
        await writeFd(fd, bytes)
        if (before) await chmodFd(fd, Number(before.info.mode & 0o777n))
        await syncFd(fd)
        const prepared = await metadata(fd), revision = digest(bytes)
        const checked = await observe(parent, temp)
        if (!checked || !same(checked.info, prepared) || checked.revision !== revision) throw changed()
        await context?.beforeWrite?.()
        await confirm()
        const latest = await observe(parent, name)
        if ((latest?.revision ?? null) !== p.expectedRevision)
          return { status: 'conflict', observedRevision: latest?.revision ?? null }
        if (before && (!latest || !same(before.info, latest.info) || before.info.mode !== latest.info.mode)) throw changed()
        const stagedInfo = await metadata(fd)
        if (stagedInfo.ctimeNs !== prepared.ctimeNs || stagedInfo.nlink !== 1n) throw changed()
        if (p.expectedRevision === null) {
          try { directoryLinkAt(parent, temp, name) }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            return { status: 'conflict', observedRevision: (await observe(parent, name))?.revision ?? null }
          }
          published = true
          directoryUnlinkAt(parent, temp)
        } else {
          directoryRenameAt(parent, temp, name)
          published = true
        }
        staged = false
        await syncDirectoryWriteParent(parent)
        await confirm()
        const saved = await observe(parent, name)
        if (!saved || !same(saved.info, prepared) || saved.revision !== revision) throw changed()
        return { status: 'written', revision }
      } finally {
        try {
          if (staged) {
            const pinned = await metadata(fd)
            const entry = await observe(parent, temp)
            if (entry && same(entry.info, pinned)) directoryUnlinkAt(parent, temp)
          }
        } finally { await closeFd(fd) }
      }
    } finally { await parent.handle.close() }
  } catch (error) {
    if (published) return { status: 'unknown', code: 'WORKSPACE_FILE_SAVE_UNCONFIRMED',
      message: 'The file was published but could not be confirmed. Keep your draft and read the original file before retrying.' }
    if (error instanceof AgentMuxError) return refused(error.code, error.message)
    return refused((error as NodeJS.ErrnoException).code ?? 'WORKSPACE_FILE_SAVE_FAILED',
      'Could not save the original text file. Check the path, permissions and free space. Your draft was kept.')
  }
}

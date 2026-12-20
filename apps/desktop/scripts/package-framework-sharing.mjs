import { constants } from 'node:fs'
import { lstat, mkdtemp, open, readdir, realpath, rename, rm, rmdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'

// The installation is private. The live bundle only supplies reusable data
// blocks. The selected signed image supplies every byte and all metadata.
const framework = 'Contents/Frameworks/Electron Framework.framework/Versions/A'
const noLinks = 0x20000000 // Darwin O_NOFOLLOW_ANY
const metadata = 7 // COPYFILE_STAT | COPYFILE_ACL | COPYFILE_XATTR
const page = 64 * 1024
const resourceNames = new Set(['icudtl.dat', 'resources.pak', 'v8_context_snapshot.arm64.bin', 'v8_context_snapshot.x86_64.bin'])
const minimumResource = 512 * 1024

// A locale or snapshot may exist in only one image. Only input lookup is
// optional; clone, readback and stage identity failures must still surface.
function openResource(path, flags) {
  return open(path, flags).catch(error => {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return null
    throw error
  })
}

async function readPart(file, buffer, position) {
  if ((await file.read(buffer, 0, buffer.length, position)).bytesRead !== buffer.length)
    throw new Error('Incomplete framework read')
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino
}

async function shareBinary(original, target, scratch, stage, resource = false) {
  const readOnly = constants.O_RDONLY | constants.O_NONBLOCK | noLinks
  const input = resource ? openResource : open
  await using source = await input(original, readOnly)
  if (!source) return
  await using candidate = await input(target, readOnly)
  if (!candidate) return
  const before = await source.stat(), selected = await candidate.stat()
  if (!before.isFile() || !selected.isFile() || before.dev !== selected.dev || sameFile(before, selected) ||
      before.size !== selected.size || before.nlink !== 1 || selected.nlink !== 1 ||
      (resource && selected.size < minimumResource)) return
  const path = join(scratch.directory, 'copy')
  if (scratch.clone(source.fd, scratch.fd, 'copy', 0) !== 0) throw new Error('Framework clone unavailable')
  let unpublished = await lstat(path)
  try {
    await using copy = await open(path, constants.O_RDWR | noLinks)
    if (!sameFile(await copy.stat(), unpublished)) throw new Error('Private clone changed')
    // Files are processed serially in the same private scratch directory.
    const expected = scratch.expected ??= Buffer.allocUnsafe(1024 * 1024)
    const actual = scratch.actual ??= Buffer.allocUnsafe(expected.length)
    // A rejected clone must cost no data writes. Keep just the changed ranges,
    // bounded per transfer by the comparison buffers, until the whole file fits.
    const changes = []
    let written = 0
    for (let pos = 0; pos < selected.size; pos += expected.length) {
      const length = Math.min(expected.length, selected.size - pos)
      const bytes = expected.subarray(0, length), retained = actual.subarray(0, length)
      await Promise.all([readPart(candidate, bytes, pos), readPart(copy, retained, pos)])
      if (bytes.equals(retained)) continue
      for (let i = 0; i < length; i += page) {
        const part = bytes.subarray(i, i + page)
        if (part.equals(retained.subarray(i, i + page))) continue
        written += part.length
        if (written > selected.size / 2) return
        const last = changes.at(-1)
        if (last && last.pos + last.length === pos + i && last.length + part.length <= expected.length) last.length += part.length
        else changes.push({ pos: pos + i, length: part.length })
      }
    }
    for (const { pos, length } of changes) {
      const bytes = expected.subarray(0, length), retained = actual.subarray(0, length)
      await readPart(candidate, bytes, pos)
      if ((await copy.write(bytes, 0, length, pos)).bytesWritten !== length) throw new Error('Incomplete framework write')
      await readPart(copy, retained, pos)
      if (!bytes.equals(retained)) throw new Error('Framework readback differs')
    }
    if (scratch.copyMetadata(candidate.fd, copy.fd, null, metadata) !== 0) throw new Error('Framework metadata unavailable')
    const current = await lstat(target)
    const result = await copy.stat()
    if (!sameFile(current, selected) || current.ctimeMs !== selected.ctimeMs ||
        !sameFile(await lstat(path), result) || result.size !== selected.size || result.mode !== selected.mode ||
        result.uid !== selected.uid || result.gid !== selected.gid ||
        !sameFile(await lstat(stage.path), stage.identity)) throw new Error('Framework stage changed')
    await rename(path, target)
    unpublished = null
    return { bytes: selected.size, written }
  } finally {
    if (unpublished && sameFile(unpublished, await lstat(path))) await rm(path)
  }
}

export async function shareElectronFramework(previous, stage, identity) {
  if (!identity?.isDirectory() || !sameFile(await lstat(stage), identity)) return
  const applications = await realpath(dirname(stage))
  const from = join(await realpath(dirname(previous)), basename(previous), framework)
  const to = join(applications, basename(stage), framework)
  if (!(await lstat(to).catch(() => null))?.isDirectory()) return
  const system = createRequire(import.meta.url)('koffi').load('/usr/lib/libSystem.B.dylib')
  const clone = system.func('int fclonefileat(int, int, const char *, unsigned int)')
  const copyMetadata = system.func('int fcopyfile(int, int, void *, unsigned int)')
  const directory = await mkdtemp(join(applications, '.framework-'))
  try {
    await using folderHandle = await open(directory, constants.O_RDONLY | noLinks)
    const scratch = { directory, fd: folderHandle.fd, clone, copyMetadata }
    const binaries = ['Electron Framework']
    for (const folder of ['Libraries', 'Helpers']) {
      const entries = await readdir(join(to, folder), { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      for (const entry of entries) if (entry.isFile() && (folder === 'Helpers' || entry.name.endsWith('.dylib'))) binaries.push(join(folder, entry.name))
    }
    let bytes = 0, written = 0
    async function share(file, resource = false) {
      const result = await shareBinary(join(from, file), join(to, file), scratch, { path: stage, identity }, resource)
      if (result) { bytes += result.bytes; written += result.written }
    }
    for (const file of binaries) await share(file)
    const resources = join(to, 'Resources')
    await using folder = await openResource(resources, constants.O_RDONLY | constants.O_DIRECTORY | noLinks)
    if (folder) {
      for (const entry of await readdir(resources, { withFileTypes: true })) {
        if (entry.isFile() && resourceNames.has(entry.name)) await share(join('Resources', entry.name), true)
        if (entry.isDirectory() && /^[a-z]{2,3}(?:[_-][A-Za-z0-9]{2,8})*\.lproj$/.test(entry.name))
          await share(join('Resources', entry.name, 'locale.pak'), true)
      }
    }
    return { bytes, written }
  } finally { await rmdir(directory) }
}

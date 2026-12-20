import { createRequire } from 'node:module'
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { shareElectronFramework } from '../scripts/package-framework-sharing.mjs'

const page = 64 * 1024, size = 8 * page
const framework = 'Contents/Frameworks/Electron Framework.framework/Versions/A'

async function fixture({ onTestFinished }) {
  const root = await mkdtemp(join(tmpdir(), 'framework-sharing-'))
  onTestFinished(() => rm(root, { recursive: true }))
  const previous = join(root, 'previous'), stage = join(root, 'stage')
  const resource = (app, name) => join(app, framework, 'Resources', name)
  async function put(app, name, data) {
    const path = resource(app, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data, { flag: 'wx' })
    await chmod(path, app === stage ? 0o644 : 0o600)
  }
  for (const app of [previous, stage]) {
    await mkdir(join(app, framework), { recursive: true })
    await writeFile(join(app, framework, 'Electron Framework'), Buffer.alloc(page, 1))
  }
  const identity = await lstat(stage)
  const share = () => shareElectronFramework(previous, stage, identity)
  const probe = await open(join(stage, framework, 'Electron Framework'), 'r')
  const handles = Object.getPrototypeOf(probe)
  await probe.close()
  async function measured() {
    const reads = vi.spyOn(handles, 'read'), writes = vi.spyOn(handles, 'write')
    try {
      const receipt = await share()
      const buffers = new Set(reads.mock.calls.map(([view]) => view.buffer))
      const comparison = [...buffers].reduce((sum, buffer) => sum + buffer.byteLength, 0)
      const read = reads.mock.settledResults.reduce((sum, op) => sum + op.value.bytesRead, 0)
      const written = writes.mock.settledResults.reduce((sum, op) => sum + op.value.bytesWritten, 0)
      return { receipt, comparison, read, written }
    } finally { reads.mockRestore(); writes.mockRestore() }
  }
  return { root, previous, stage, resource, put, share, measured, handles }
}

it.runIf(process.platform === 'darwin')('shares large Electron data and locale extents without per-file buffers or unrelated reads', async context => {
  const { root, previous, stage, put, resource, measured } = await fixture(context)
  const system = createRequire(import.meta.url)('koffi').load('/usr/lib/libSystem.B.dylib')
  context.onTestFinished(() => system.unload())
  const get = system.func('int fgetattrlist(int, const void *, void *, size_t, unsigned long)')
  async function privateBytes(path) {
    const attributes = Buffer.alloc(24), result = Buffer.alloc(32)
    attributes.writeUInt16LE(5)
    attributes.writeUInt32LE(0x80000000, 4) // ATTR_CMN_RETURNED_ATTRS
    attributes.writeUInt32LE(8, 20) // ATTR_CMNEXT_PRIVATESIZE
    await using file = await open(path, 'r')
    expect(get(file.fd, attributes, result, result.length, 0x20)).toBe(0)
    expect(result.readUInt32LE(20)).toBe(8)
    return Number(result.readBigUInt64LE(24))
  }
  const names = ['icudtl.dat', 'resources.pak', 'v8_context_snapshot.arm64.bin', 'v8_context_snapshot.x86_64.bin',
    'en.lproj/locale.pak', 'zh_TW.lproj/locale.pak']
  const original = Buffer.alloc(size, 5)
  for (const app of [previous, stage]) for (const name of names) await put(app, name, original)
  for (const name of names) expect(await privateBytes(resource(stage, name))).toBeGreaterThan(0)
  const bytes = page + names.length * size
  const first = await measured()
  expect(first.receipt).toEqual({ bytes, written: 0 })
  expect(first.comparison).toBeLessThanOrEqual(2 * 1024 * 1024)
  expect(first.read).toBeLessThanOrEqual(2 * bytes)
  expect(first.written).toBe(0)
  for (const name of names) {
    const old = resource(previous, name), current = resource(stage, name)
    expect(await privateBytes(current), name).toBe(0)
    expect((await lstat(old)).ino).not.toBe((await lstat(current)).ino)
    expect((await lstat(old)).mode & 0o777).toBe(0o600)
    expect((await lstat(current)).mode & 0o777).toBe(0o644)
    expect((await readFile(current)).equals(original)).toBe(true)
  }
  for (const app of [previous, stage]) {
    await put(app, 'fr.lproj/locale.pak', original.subarray(1))
    for (const name of ['Info.plist', 'unrelated.pak', 'v8_context_snapshot.other.bin', 'locale.pak',
      'en.lproj/unrelated.pak', 'nested/en.lproj/locale.pak']) await put(app, name, original)
  }
  const replay = await measured()
  expect(replay.receipt).toEqual(first.receipt)
  expect(replay.read).toBeLessThanOrEqual(2 * bytes)
  expect(replay.written).toBe(0)
  const selected = Buffer.from(original)
  selected[size - 1]++
  await writeFile(resource(stage, 'resources.pak'), selected)
  const changed = await measured()
  expect(changed.receipt).toEqual({ bytes, written: page })
  expect(changed.read).toBeLessThanOrEqual(2 * (bytes + page))
  expect(changed.written).toBe(page)
  expect(await privateBytes(resource(stage, 'resources.pak'))).toBeLessThanOrEqual(page)
  expect((await readFile(resource(previous, 'resources.pak'))).equals(original)).toBe(true)
  expect((await readFile(resource(stage, 'resources.pak'))).equals(selected)).toBe(true)
  expect(await readdir(root)).toEqual(['previous', 'stage'])
})

it.runIf(process.platform === 'darwin')('keeps the selected resource on missing, unsafe or over-budget matches and shares the next locale', async context => {
  const { root, previous, stage, put, resource, measured } = await fixture(context)
  const original = Buffer.alloc(size, 1), changed = Buffer.alloc(size, 2)
  await put(stage, 'icudtl.dat', original)
  await put(previous, 'resources.pak', original)
  await put(stage, 'resources.pak', changed)
  await put(previous, 'v8_context_snapshot.arm64.bin', original.subarray(1))
  await put(stage, 'v8_context_snapshot.arm64.bin', original)
  for (const app of [previous, stage]) {
    await put(app, 'en.lproj/locale.pak', original)
    await put(app, 'zz.lproj/locale.pak', original)
    await put(app, 'outside/locale.pak', original)
  }
  await link(resource(stage, 'en.lproj/locale.pak'), resource(stage, 'alias'))
  await put(previous, 'es.lproj/locale.pak', original)
  await symlink('outside', resource(stage, 'es.lproj'))
  await put(stage, 'fr.lproj/locale.pak', original)
  await symlink('outside', resource(previous, 'fr.lproj'))
  await put(previous, 'de.lproj/locale.pak', original)
  await mkdir(resource(stage, 'de.lproj'))
  await symlink('../outside/locale.pak', resource(stage, 'de.lproj/locale.pak'))
  const untouched = ['resources.pak', 'en.lproj/locale.pak', 'outside/locale.pak', 'fr.lproj/locale.pak', 'de.lproj/locale.pak']
  const identities = () => Promise.all(untouched.map(async file => (await lstat(resource(stage, file))).ino))
  const before = await identities()
  const { receipt, read, written } = await measured()
  expect(written).toBe(0)
  expect(receipt).toEqual({ bytes: page + size, written: 0 })
  expect(read).toBeLessThanOrEqual(2 * (page + 2 * size))
  expect(await identities()).toEqual(before)
  expect((await readFile(resource(stage, 'resources.pak'))).equals(changed)).toBe(true)
  expect(await readdir(root)).toEqual(['previous', 'stage'])
})

it.runIf(process.platform === 'darwin')('propagates a resource identity change during comparison and discards its private clone', async context => {
  const { root, previous, stage, resource, put, handles, share } = await fixture(context)
  const target = resource(stage, 'icudtl.dat')
  for (const app of [previous, stage]) await put(app, 'icudtl.dat', Buffer.alloc(size, 1))
  const original = await lstat(target)
  const replacement = Buffer.alloc(size, 8)
  const read = handles.read
  let replaced = false
  const reads = vi.spyOn(handles, 'read').mockImplementation(async function (...args) {
    if (!replaced && (await this.stat()).ino === original.ino) {
      replaced = true
      await rename(target, join(root, 'retained'))
      await put(stage, 'icudtl.dat', replacement)
    }
    return read.apply(this, args)
  })
  try { await expect(share()).rejects.toThrow('Framework stage changed') } finally { reads.mockRestore() }
  expect(replaced).toBe(true)
  expect((await readFile(target)).equals(replacement)).toBe(true)
  expect(await readdir(root)).toEqual(['previous', 'retained', 'stage'])
})

it.runIf(process.platform === 'darwin')('rejects the wrong stage and preserves the existing framework failure boundary', async context => {
  const { previous, stage, share } = await fixture(context)
  expect(await shareElectronFramework(previous, stage, await lstat(previous))).toBeUndefined()
  await rm(join(previous, framework, 'Electron Framework'))
  await expect(share()).rejects.toMatchObject({ code: 'ENOENT' })
})

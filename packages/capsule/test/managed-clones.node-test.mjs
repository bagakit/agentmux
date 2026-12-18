import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import native from 'fs-native-extensions'
import { NodeCapsuleOwner } from '../dist/node.js'

const darwin = process.platform === 'darwin'

function extents(paths) {
  const script = `
import ctypes, json, struct, sys
system = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
attributes = struct.pack('<HHIIIII', 5, 0, 0x80000000, 0, 0, 0, 0x108)
measurements = []
for path in sys.argv[1:]:
    with open(path, 'rb') as handle:
        result = ctypes.create_string_buffer(64)
        assert system.fgetattrlist(handle.fileno(), attributes, result, len(result), 0x20) == 0
        returned, private, identity = struct.unpack_from('<IQQ', result, 20)
        assert returned == 0x108 and identity
        measurements.append(dict(privateBytes=private, cloneId=str(identity)))
print(json.dumps(measurements))
`
  return JSON.parse(execFileSync('/usr/bin/python3', ['-I', '-B', '-c', script, ...paths], { encoding: 'utf8' }))
}

async function fixture(context) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'capsule-copies-'))
  const sourcePath = join(directory, 'source')
  const stateDirectory = join(directory, 'capsules')
  let owner
  context.after(async () => {
    await owner?.close()
    await fs.rm(directory, { recursive: true, force: true })
  })
  await fs.mkdir(sourcePath)
  await fs.writeFile(join(sourcePath, 'index.html'), 'first')
  owner = await NodeCapsuleOwner.open({ stateDirectory })
  const create = () => owner.call('capsule.create', { operationId: 'publish', sourcePath })
  const update = (page, operationId = 'replace') => owner.call('capsule.update', {
    operationId,
    capsuleId: page.record.capsuleId,
    expectedRevision: page.record.revision,
    changes: { sourcePath },
  })
  const reopen = async () => {
    await owner.close()
    owner = await NodeCapsuleOwner.open({ stateDirectory })
    return owner
  }
  return { directory, sourcePath, create, update, reopen }
}

function interceptOpen(context, observe) {
  const open = fs.open
  context.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args)
    await observe(handle, args[0])
    return handle
  })
  syncBuiltinESMExports()
  context.after(() => {
    context.mock.restoreAll()
    syncBuiltinESMExports()
  })
}

function measureWrites(context) {
  const counts = { content: 0, metadata: 0, reads: 0 }
  interceptOpen(context, (file, path) => {
    const write = file.write.bind(file), writeFile = file.writeFile.bind(file), read = file.read.bind(file)
    const group = path.includes(`${sep}versions${sep}`) ? 'content' : 'metadata'
    file.write = async (...args) => {
      const result = await write(...args)
      counts[group] += result.bytesWritten
      return result
    }
    file.writeFile = async (...args) => {
      await writeFile(...args)
      counts[group] += Buffer.byteLength(args[0])
    }
    file.read = async (...args) => {
      const result = await read(...args)
      counts.reads += result.bytesRead
      return result
    }
  })
  return async action => {
    counts.content = counts.metadata = counts.reads = 0
    const started = performance.now()
    const page = await action()
    return { page, ...counts, elapsedMs: Math.round(performance.now() - started) }
  }
}

for (const count of [1, 35]) {
  test(`managed disk budget across ${count} unchanged ${count === 1 ? 'asset' : 'assets'}`, { skip: !darwin }, async context => {
    const { sourcePath, create, update, reopen } = await fixture(context)
    const assets = join(sourcePath, 'assets')
    await fs.mkdir(assets)
    const size = 128 * 1024 + 17
    const names = Array.from({ length: count }, (_, index) => `image ${index}.bin`)
    for (const name of names) await fs.writeFile(join(assets, name), randomBytes(size))
    const measure = measureWrites(context)
    const first = await measure(create)
    assert.equal(first.content, count * size + 5)
    const original = first.page.record.contentRoot
    const assetPaths = root => names.map(name => join(root, 'assets', name))
    const originalUsage = extents(assetPaths(original))
    assert.ok(originalUsage.every(value => value.privateBytes >= size))
    for (const name of names) {
      const path = join(assets, name)
      await fs.unlink(path)
      await fs.writeFile(path, await fs.readFile(join(original, 'assets', name)))
    }
    await fs.writeFile(join(sourcePath, 'index.html'), 'later')
    const changed = await measure(() => update(first.page))
    assert.deepEqual((await fs.readdir(changed.page.record.contentRoot)).sort(),
      ['assets', 'index.html'], 'scratch entries must be reclaimed')
    const repeated = await measure(() => update(first.page))
    const identical = await measure(() => update(changed.page, 'same-bytes'))
    assert.equal(changed.content, 5, 'only the changed page is written')
    assert.ok(changed.metadata > 0 && changed.metadata < 16 * 1024)
    assert.equal(repeated.content + repeated.metadata, 0)
    assert.deepEqual(repeated.page, changed.page)
    assert.equal(identical.content, 0)
    assert.equal(identical.page.record.revision, 3)
    assert.ok(identical.metadata > 0 && identical.metadata < 16 * 1024)
    const roots = [original, changed.page.record.contentRoot, identical.page.record.contentRoot]
    assert.equal(new Set(roots).size, 3)
    for (const root of roots) {
      assert.deepEqual((await fs.readdir(root)).sort(), ['assets', 'index.html'])
      assert.deepEqual((await fs.readdir(join(root, 'assets'))).sort(), names.toSorted())
    }
    const usage = extents(roots.flatMap(assetPaths))
    for (const [index, value] of usage.entries()) {
      assert.equal(value.cloneId, originalUsage[index % count].cloneId, 'APFS must share the original extent map')
      assert.equal(value.privateBytes, 0, 'shared assets must have no private data blocks')
    }
    const retainedBytes = [...new Set(usage.map(value => value.cloneId))].reduce((sum, identity) =>
      sum + originalUsage.find(value => value.cloneId === identity).privateBytes, 0)
    const { bsize } = await fs.statfs(original)
    assert.equal(retainedBytes, Math.ceil(size / bsize) * bsize * count)
    const details = await Promise.all(roots.map(root => fs.stat(assetPaths(root)[0])))
    assert.equal(new Set(details.map(info => info.ino)).size, 3, 'versions require independent inodes')
    assert.ok(details.every(info => info.nlink === 1 && (info.mode & 0o7777) === 0o600))
    context.diagnostic(JSON.stringify({ count, firstWriteBytes: first.content, writeBytes: changed.content,
      replayWriteBytes: repeated.content, identicalWriteBytes: identical.content, retainedBytes,
      metadataWriteBytes: changed.metadata, readBytes: changed.reads, elapsedMs: changed.elapsedMs }))
    const owner = await reopen()
    assert.equal((await owner.call('capsule.operation.inspect', { operationId: 'replace' })).operation.status, 'committed')
    assert.equal(await (await fetch(first.page.endpoint.url)).text(), 'later')
    assert.equal(await fs.readFile(join(original, 'index.html'), 'utf8'), 'first')
    const source = await fs.readFile(join(assets, names[0]))
    await fs.writeFile(assetPaths(original)[0], 'old edit')
    assert.deepEqual(await fs.readFile(assetPaths(roots[2])[0]), source)
    await fs.writeFile(assetPaths(roots[2])[0], 'new edit')
    assert.deepEqual(await fs.readFile(assetPaths(roots[1])[0]), source)
    assert.equal(await fs.readFile(assetPaths(original)[0], 'utf8'), 'old edit')
    assert.deepEqual(await fs.readFile(join(assets, names[0])), source)
  })
}

test('same-length replacement checks every byte from the held input', async context => {
  const { sourcePath, create, update } = await fixture(context)
  const path = join(sourcePath, 'asset.bin')
  const before = randomBytes(192 * 1024 + 1)
  await fs.writeFile(path, before, { mode: 0o755 })
  const first = await create()
  const after = Buffer.from(before)
  after[after.length - 1] ^= 1
  await fs.writeFile(path, after)
  const second = await update(first)
  const destination = join(second.record.contentRoot, 'asset.bin')
  const result = await fs.readFile(destination)
  assert.ok(result.equals(after), 'last unequal byte must come from the new source')
  assert.ok((await fs.readFile(join(first.record.contentRoot, 'asset.bin'))).equals(before))
  assert.equal((await fs.stat(destination)).mode & 0o7777, 0o600)
  assert.equal((await fs.stat(path)).mode & 0o777, 0o755 & ~process.umask())
  assert.ok(Buffer.from(await (await fetch(new URL('asset.bin', first.endpoint.url))).arrayBuffer()).equals(after))
})

test('untrusted previous paths and unavailable clones preserve normal import', async context => {
  const { directory, sourcePath, create, update } = await fixture(context)
  const file = join(sourcePath, 'asset.bin')
  const content = randomBytes(128 * 1024)
  await fs.writeFile(file, content)
  const first = await create()
  const old = join(first.record.contentRoot, 'asset.bin')
  await fs.chmod(old, 0o644)
  const second = await update(first)
  const managed = join(second.record.contentRoot, 'asset.bin')
  assert.equal((await fs.stat(managed)).mode & 0o7777, 0o600, 'wider permissions must not be inherited')
  assert.equal((await fs.stat(old)).mode & 0o7777, 0o644)
  await fs.rename(managed, join(directory, 'external'))
  await fs.symlink(join(directory, 'external'), managed)
  const third = await update(second, 'ignore-link')
  const independent = join(third.record.contentRoot, 'asset.bin')
  assert.deepEqual(await fs.readFile(independent), content)
  assert.ok((await fs.lstat(independent)).isFile())
  if (darwin) {
    const [external, imported] = extents([join(directory, 'external'), independent])
    assert.notEqual(imported.cloneId, external.cloneId)
  }
  const unavailable = context.mock.method(native, 'listAttrs', async () => { throw new Error('unavailable') })
  const fourth = await update(third, 'unsupported')
  assert.deepEqual(await fs.readFile(join(fourth.record.contentRoot, 'asset.bin')), content)
  if (darwin) assert.ok(unavailable.mock.callCount() > 0)
  await fs.unlink(file)
  await fs.symlink(old, file)
  await assert.rejects(update(fourth, 'reject-link'), { code: 'CAPSULE_SOURCE_UNSAFE' })
  assert.deepEqual(await fs.readFile(join(fourth.record.contentRoot, 'asset.bin')), content)
})

test('managed imports do not propagate extended attributes', { skip: !darwin }, async context => {
  const { sourcePath, create, update } = await fixture(context)
  const original = await create()
  const paths = [join(sourcePath, 'index.html'), join(original.record.contentRoot, 'index.html')]
  const key = 'com.agentmux.test.private'
  for (const path of paths) {
    const file = await fs.open(path, 'r+')
    try { await native.setAttr(file.fd, key, Buffer.from('private')) }
    finally { await file.close() }
  }
  const next = await update(original)
  const destination = join(next.record.contentRoot, 'index.html')
  for (const path of [...paths, destination]) {
    const file = await fs.open(path, 'r')
    try { assert.equal((await native.listAttrs(file.fd)).includes(key), path !== destination) }
    finally { await file.close() }
  }
})

test('source mutation during comparison preserves the published page', async context => {
  const { sourcePath, create, update, reopen } = await fixture(context)
  const first = await create()
  const path = await fs.realpath(join(sourcePath, 'index.html'))
  let changed = false
  interceptOpen(context, (handle, name) => {
    if (name !== path) return
    const read = handle.read.bind(handle)
    handle.read = async (...args) => {
      const result = await read(...args)
      if (!changed) {
        changed = true
        await fs.appendFile(path, ' concurrent write')
      }
      return result
    }
  })
  await assert.rejects(update(first), { code: 'CAPSULE_SOURCE_CHANGED' })
  assert.equal(changed, true)
  const owner = await reopen()
  const retained = await owner.call('capsule.inspect', { capsuleId: first.record.capsuleId })
  assert.equal(retained.record.contentRoot, first.record.contentRoot)
  assert.equal(await (await fetch(first.endpoint.url)).text(), 'first')
})

test('disk full during an update preserves the original receipt and cleans private staging', async context => {
  const { sourcePath, create, update, reopen } = await fixture(context)
  const first = await create()
  await fs.writeFile(join(sourcePath, 'index.html'), 'later')
  let failed = false
  interceptOpen(context, (handle, path) => {
    if (failed || !path.endsWith('/index.html') || !path.includes('/versions/')) return
    handle.write = async () => {
      failed = true
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
  })
  await assert.rejects(update(first), { code: 'CAPSULE_OPERATION_UNKNOWN' })
  assert.equal(failed, true)
  const owner = await reopen()
  const pending = await owner.call('capsule.operation.inspect', { operationId: 'replace' })
  assert.equal(pending.operation.status, 'pending')
  assert.equal(await (await fetch(first.endpoint.url)).text(), 'first')
  const directories = await fs.readdir(join(first.record.contentRoot, '..'), { recursive: true })
  assert.ok(!directories.some(name => name.includes('.copies-')))
  const second = await update(first, 'fresh')
  assert.equal(second.record.revision, 2)
  assert.equal(await (await fetch(first.endpoint.url)).text(), 'later')
})

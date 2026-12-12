import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { parse } from 'yaml'
import { ctxmuxSdkArchive } from '../scripts/lib/ctxmux-sdk-archive.js'

const original = join(import.meta.dirname, '../vendor/ctxmux/darwin-arm64')
const source = JSON.parse(readFileSync(join(original, 'manifest.json'), 'utf8'))
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function scratchDirectory() {
  const root = mkdtempSync(join(tmpdir(), 'sdk-selection-'))
  roots.push(root)
  return root
}

function renamedArtifact() {
  const root = scratchDirectory()
  const manifest = structuredClone(source)
  manifest.sdk.archive.path = 'candidate-private-sdk.tgz'
  const file = join(root, manifest.sdk.archive.path)
  copyFileSync(join(original, source.sdk.archive.path), file)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest))
  return { root, file, manifest }
}

it('selects the exact original and renamed SDK in either order, even with a stale sibling', () => {
  const { root, file } = renamedArtifact()
  writeFileSync(join(root, 'unrelated.tgz'), 'not selected')
  expect(ctxmuxSdkArchive(original)).toBe(join(original, source.sdk.archive.path))
  expect(ctxmuxSdkArchive(root)).toBe(file)
  expect(ctxmuxSdkArchive(original)).toBe(join(original, source.sdk.archive.path))
})

it('rejects a missing or changed archive even when the original bytes are beside it', () => {
  const { root, file } = renamedArtifact()
  copyFileSync(file, join(root, 'other.tgz'))
  const bytes = readFileSync(file)
  bytes[0] = bytes[0]! ^ 1
  writeFileSync(file, bytes)
  expect(() => ctxmuxSdkArchive(root)).toThrow('does not match')
  rmSync(file)
  expect(() => ctxmuxSdkArchive(root)).toThrow(expect.objectContaining({ code: 'ENOENT' }))
})

it('rejects a descriptor that selects the same bytes outside its own artifact', () => {
  const { root, manifest } = renamedArtifact()
  const nested = join(root, 'nested')
  mkdirSync(nested)
  manifest.sdk.archive.path = '../' + manifest.sdk.archive.path
  writeFileSync(join(nested, 'manifest.json'), JSON.stringify(manifest))
  expect(() => ctxmuxSdkArchive(nested)).toThrow('must belong')
})

it('matches the installed private SDK files to the archive used by the Core build', () => {
  // A reused installation can contain different bytes under the same SDK version and tarball name.
  const root = scratchDirectory()
  execFileSync('tar', ['-xzf', ctxmuxSdkArchive(original), '-C', root])
  const unpacked = join(root, 'package')
  const installed = join(import.meta.dirname, '../node_modules', source.sdk.name)
  for (const file of readdirSync(unpacked, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue
    const expected = join(file.parentPath, file.name)
    const path = relative(unpacked, expected)
    expect(readFileSync(join(installed, path)).equals(readFileSync(expected)), path).toBe(true)
  }
})

it('binds the installed SDK, workspace override and frozen lock to the declared tarball', () => {
  const core = join(import.meta.dirname, '..')
  const { name, version, archive } = source.sdk
  const dependency = 'vendor/ctxmux/darwin-arm64/' + archive.path
  // A frozen install can reuse a file dependency by name even if its integrity changed.
  expect(archive.path).toContain(archive.sha256)
  const specifier = 'file:' + dependency
  const tarball = 'file:packages/core/' + dependency
  const pkg = JSON.parse(readFileSync(join(core, 'package.json'), 'utf8'))
  const installed = JSON.parse(readFileSync(join(core, 'node_modules/@ctxmux/sdk/package.json'), 'utf8'))
  const workspace = parse(readFileSync(join(core, '../../pnpm-workspace.yaml'), 'utf8'))
  const lock = parse(readFileSync(join(core, '../../pnpm-lock.yaml'), 'utf8'))
  expect(installed).toMatchObject({ name, version, private: true })
  expect(pkg.devDependencies[name]).toBe(specifier)
  for (const { overrides } of [workspace, lock]) {
    expect(overrides[name + '@' + version]).toBe(tarball)
  }
  expect(lock.importers['packages/core'].devDependencies[name]).toEqual({ specifier, version: tarball })
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(ctxmuxSdkArchive(original))).digest('base64')
  const locked = lock.packages[name + '@' + tarball]
  expect(locked.version).toBe(version)
  expect(locked.resolution).toEqual({ tarball, integrity })
})

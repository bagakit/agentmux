import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { inspectPackageClosure } from '../../../../scripts/package-dependencies.mjs'

const exec = promisify(execFile)

/** Supply the offline npm consumer with the same locked dependencies and peers as the runtime. */
export async function packExternalRuntimeDependencies(workspaces, destination, env = process.env, run = exec) {
  const { roots, packages } = await inspectPackageClosure(workspaces.map(item => item.source))
  const workspaceIds = new Set(roots)
  const sources = new Map()
  for (const pkg of packages) {
    if (!workspaceIds.has(pkg.id)) sources.set(pkg.name + '@' + pkg.version, pkg.sourceDirectory)
  }
  assert(sources.size > 0, 'External runtime package closure cannot be empty')
  const { stdout } = await run('npm', ['pack', '--offline', '--ignore-scripts', '--workspaces=false', '--json',
    '--pack-destination', destination, ...sources.values()], { cwd: destination, env, maxBuffer: 32 * 1024 * 1024 })
  const packed = JSON.parse(stdout)
  assert.equal(packed.length, sources.size)
  return packed.map(item => resolve(destination, item.filename))
}

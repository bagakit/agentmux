import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const repository = resolve(import.meta.dirname, '../../..')
const scratch = await mkdtemp(join(tmpdir(), 'amux-package-publication-'))
const core = join(scratch, 'packages/core'), source = join(repository, 'packages/core')
const dist = join(core, 'dist')
const entries = ['index.js', 'index.d.ts', 'agentmux-hook.mjs', 'ctxmux-run-adapter.js', 'ctxmux-artifact-manifest.json']
function build() {
  const child = spawn(process.execPath, ['scripts/build.mjs'], { cwd: core, stdio: ['ignore', 'pipe', 'pipe'] })
  let diagnostic = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { diagnostic += bytes })
  return new Promise((done, reject) => {
    child.on('error', reject)
    child.on('exit', status => status === 0 ? done() : reject(new Error(diagnostic)))
  })
}
try {
  await mkdir(core, { recursive: true })
  for (const entry of ['patches', 'scripts', 'tsconfig.base.json', 'pnpm-lock.yaml', 'node_modules', 'package.json']) {
    await symlink(join(repository, entry), join(scratch, entry))
  }
  for (const entry of await readdir(join(repository, 'packages'))) {
    if (entry !== 'core') await symlink(join(repository, 'packages', entry), join(scratch, 'packages', entry))
  }
  // Isolate authored sources and outputs. Dependencies and pinned executables are read-only inputs.
  for (const entry of ['src', 'scripts', 'package.json', 'tsconfig.build.json', 'tsconfig.json']) {
    await cp(join(source, entry), join(core, entry), { recursive: true })
  }
  if (process.argv[2]) await cp(process.argv[2], join(core, 'scripts/build.mjs'))
  for (const entry of ['guides', 'protocols', 'bin', 'native', 'vendor', 'node_modules']) {
    await symlink(join(source, entry), join(core, entry))
  }
  await mkdir(dist)
  for (const entry of entries) await writeFile(join(dist, entry), 'previous build')
  let finished = false
  const builders = Promise.allSettled([build(), build()]).finally(() => { finished = true })
  let observationError
  try {
    while (!finished) {
      await Promise.all(entries.map(entry => access(join(dist, entry))))
      await delay(35)
    }
  } catch (error) { observationError = error }
  for (const result of await builders) if (result.status === 'rejected') throw result.reason
  if (observationError) throw observationError
  const output = await readFile(join(dist, 'index.js'), 'utf8')
  assert.notEqual(output, 'previous build')
  await writeFile(join(core, 'src/publication-failure.ts'), 'const invalid: never = true')
  await assert.rejects(build(), /publication-failure/)
  assert.equal(await readFile(join(dist, 'index.js'), 'utf8'), output)
  for (const entry of entries) await access(join(dist, entry))
  assert.equal((await readdir(core)).some(name => name.startsWith('.dist-candidate-')), false)
  console.log('Both concurrent builds published a complete package. A failed build retained the previous output.')
} finally {
  await rm(scratch, { recursive: true, force: true })
}

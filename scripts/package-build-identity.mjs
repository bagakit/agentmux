import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const buildIdentityFile = '.agentmux-build-identity.json'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

async function fileDigests(root, paths) {
  const files = {}
  async function visit(path) {
    const current = join(root, path)
    const info = await stat(current)
    if (info.isDirectory()) {
      const children = await readdir(current)
      for (const name of children.sort()) {
        if (name !== buildIdentityFile) await visit(join(path, name))
      }
    } else if (info.isFile()) {
      files[path] = sha(await readFile(current))
    }
  }
  for (const path of paths) await visit(path)
  return files
}

export async function packageBuildInputs(root) {
  const entries = await readdir(root)
  const inputs = ['src', ...['bin', 'package.json', 'tsconfig.json', 'tsconfig.build.json'].filter(path => entries.includes(path))]
  for (const path of ['../../tsconfig.base.json', '../../pnpm-lock.yaml']) {
    try { await stat(join(root, path)); inputs.push(path) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  const name = basename(resolve(root))
  if (name === 'identity' && entries.includes('scripts')) inputs.push('scripts/build.mjs', 'scripts/runtime-bundle.mjs')
  if (name === 'client-ui' && entries.includes('scripts')) inputs.push('scripts/supported-entries.mjs',
    'scripts/workspace-entries.mjs', 'scripts/copy-assets.mjs', 'scripts/generate-theme-defaults.mjs')
  if (name === 'core' && entries.includes('vendor')) {
    inputs.push('guides', 'native', 'scripts/build.mjs', 'scripts/build-hook-worker.mjs', 'scripts/generate-guides.mjs',
      'scripts/check-guides.mjs', 'vendor/ctxmux/' + process.platform + '-' + process.arch, '../../patches/@ctxmux__sdk.patch',
      '../identity/src', '../providers/src')
  }
  const files = await fileDigests(root, inputs)
  if (!Object.keys(files).some(path => path.startsWith('src/'))) throw new Error('Package build has no source inputs.')
  return sha(JSON.stringify(files))
}

export async function writePackageBuildIdentity(root, output, originalInputs) {
  const inputs = await packageBuildInputs(root)
  if (originalInputs !== inputs) throw new Error('The package inputs changed during its build. Rebuild the original package.')
  const artifacts = await fileDigests(output, ['.'])
  if (!Object.keys(artifacts).length) throw new Error('The package build did not produce any artifacts.')
  await writeFile(join(output, buildIdentityFile), JSON.stringify({ version: 1, inputs, artifacts }) + '\n')
}

export async function verifyPackageBuild(root, output = join(root, 'dist')) {
  const identity = JSON.parse(await readFile(join(output, buildIdentityFile),'utf8'))
  if (identity.version !== 1 || identity.inputs !== await packageBuildInputs(root)) throw new Error('The compiled package sources differ from its original build.')
  const observed = await fileDigests(output, ['.'])
  if (!Object.keys(observed).length || JSON.stringify(observed) !== JSON.stringify(identity.artifacts)) throw new Error('The compiled package outputs differ from its original build.')
}

async function runBuild() {
  const [command, ...args] = process.argv.slice(2)
  if (!command) throw new Error('Expected a workspace build command.')
  const root = process.cwd()
  const inputs = await packageBuildInputs(root)
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
  await writePackageBuildIdentity(root, join(root, 'dist'), inputs)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBuild().catch(error => { console.error(error); process.exitCode = 1 })
}

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import ts from 'typescript'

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

// pnpm's snapshots hold exact peer and patch resolutions; packages holds the original archive identity.
function lockedBuildInputs(lock, importer, config) {
  const graph = { version: lock.lockfileVersion, importers: {}, packages: {}, snapshots: {} }
  function select(name, version, owner) {
    if (version.startsWith('link:')) {
      visitImporter(posix.join(owner, version.slice(5)))
      return
    }
    const full = name + '@' + version
    const key = Object.hasOwn(lock.snapshots, full) ? full : version // npm aliases resolve under their actual name.
    if (Object.hasOwn(graph.snapshots, key)) return
    const snapshot = lock.snapshots[key], archive = key.split('(')[0]
    if (!snapshot || !lock.packages[archive]) throw new Error('Missing package lock resolution for ' + full)
    graph.snapshots[key] = snapshot
    graph.packages[archive] = lock.packages[archive]
    for (const [dependency, resolution] of Object.entries({ ...snapshot.dependencies, ...snapshot.optionalDependencies })) {
      select(dependency, resolution, owner)
    }
  }
  function visitImporter(owner) {
    if (Object.hasOwn(graph.importers, owner)) return
    const record = lock.importers[owner]
    if (!record) throw new Error('Missing workspace lock importer ' + owner)
    const dependencies = { ...record.dependencies, ...record.optionalDependencies }
    if (owner === importer) {
      Object.assign(dependencies, record.devDependencies)
      // Root tools are inherited only when the package has no direct resolution.
      const shared = lock.importers['.']?.devDependencies ?? {}
      if (!dependencies.typescript && shared.typescript) dependencies.typescript = shared.typescript
      const inherited = Object.keys(shared).filter(name => name.startsWith('@types/') && !dependencies[name])
      if (config && inherited.length) {
        // Resolve extends through TypeScript without enumerating project sources.
        const options = ts.getParsedCommandLineOfConfigFile(config, {}, { ...ts.sys, readDirectory: () => [],
          onUnRecoverableConfigFileDiagnostic: diagnostic => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')) } })?.options
        for (const name of inherited) {
          if (!options?.types || options.types.includes(name.slice('@types/'.length))) dependencies[name] = shared[name]
        }
      }
    }
    graph.importers[owner] = dependencies
    for (const [name, dependency] of Object.entries(dependencies)) select(name, dependency.version, owner)
  }
  visitImporter(importer)
  return JSON.stringify(graph, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
}

export async function packageBuildInputs(root) {
  const entries = await readdir(root)
  const inputs = ['src', ...['bin', 'package.json', 'tsconfig.json', 'tsconfig.build.json'].filter(path => entries.includes(path))]
  const sharedConfig = '../../tsconfig.base.json'
  try { await stat(join(root, sharedConfig)); inputs.push(sharedConfig) } catch (error) { if (error.code !== 'ENOENT') throw error }

  const name = basename(resolve(root))
  if (name === 'identity' && entries.includes('scripts')) inputs.push('scripts/build.mjs', 'scripts/runtime-bundle.mjs')
  if (name === 'client-ui' && entries.includes('scripts')) inputs.push('scripts/supported-entries.mjs',
    'scripts/workspace-entries.mjs', 'scripts/copy-assets.mjs', 'scripts/generate-theme-defaults.mjs')
  if (name === 'core' && entries.includes('vendor')) {
    inputs.push('guides', 'protocols', 'native', 'scripts/build.mjs', 'scripts/build-hook-worker.mjs', 'scripts/generate-guides.mjs',
      'scripts/generate-amux-protocols.mjs',
      'scripts/check-guides.mjs', 'vendor/ctxmux/' + process.platform + '-' + process.arch, '../../patches/@ctxmux__sdk.patch',
      '../identity/src', '../providers/src', '../official-schedules/definitions.json')
    const schedules = await readdir(join(root, '../official-schedules'))
    inputs.push(...schedules.filter(file => file.endsWith('.amux.prompt.md')).sort().map(file => '../official-schedules/' + file))
  }
  const files = await fileDigests(root, inputs)
  if (!Object.keys(files).some(path => path.startsWith('src/'))) throw new Error('Package build has no source inputs.')
  const workspace = resolve(root, '../..')
  let lockText
  try { lockText = await readFile(join(workspace, 'pnpm-lock.yaml'), 'utf8') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (lockText !== undefined) {
    const importer = relative(workspace, resolve(root)).split(sep).join('/')
    const config = ['tsconfig.build.json', 'tsconfig.json'].find(file => entries.includes(file))
    files['../../pnpm-lock.yaml'] = sha(lockedBuildInputs(parse(lockText), importer, config && resolve(root, config)))
  }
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

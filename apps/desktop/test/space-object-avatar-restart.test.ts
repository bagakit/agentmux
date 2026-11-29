import { expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const require = createRequire(import.meta.url)
const { resolvePackageRoot, runtimePackageSelection, visitRuntimePackageClosure } = require('../../../scripts/package-dependencies.mjs')
const { createCandidateResolver } = require('../scripts/candidate-package-resolve.mjs')
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')

// Core's createRequire follows the relocated bundle. Use the App's installed dependency graph.
async function stageNativeDependency(repository: string, directory: string) {
  const name = 'fs-native-extensions'
  const sourceDirectory = await resolvePackageRoot(join(repository, 'packages/core'), name, repository)
  const files = await runtimePackageSelection()
  await visitRuntimePackageClosure([{ sourceDirectory, target: join(directory, 'node_modules', name) }],
    async (source: string, target: string) => {
      for (const file of await files(source)) {
        const destination = join(target, file)
        await mkdir(dirname(destination), { recursive: true })
        await copyFile(join(source, file), destination)
      }
    })
}

it('two fresh Node processes in different package locations retain original Main choices and immutable assets', async () => {
  const repository = resolve(import.meta.dirname, '../../..')
  const root = await mkdtemp(join(await realpath(tmpdir()), 'avatar-restart-'))
  try {
    const beforePackage = join(root, 'package-one')
    const afterPackage = join(root, 'package-two')
    await mkdir(beforePackage)
    const entry = 'entry.mjs'
    const resolveSource = createCandidateResolver(repository, { source: true })

    await build({
      entryPoints: [join(repository, 'apps/desktop/scripts/fixtures/mote-avatar-durable/process.ts')],
      outfile: join(beforePackage, entry),
      bundle: true,
      platform: 'node',
      format: 'esm',
      banner: { js: "import {createRequire as fixtureRequire} from 'node:module'; const require = fixtureRequire(import.meta.url);" },
      define: { __AGENTMUX_WEB_PREVIEW__: 'true' },
      loader: { '.png': 'dataurl', '.css': 'empty' },
      plugins: [{
        name: 'candidate-avatar-sources',
        setup(builder: {
          onResolve(options: { filter: RegExp }, resolve: (args: { path: string }) => { path: string; namespace?: string }): void
          onLoad(options: { filter: RegExp; namespace: string }, load: () => { contents: string; loader: 'js' }): void
        }) {
          builder.onResolve({ filter: /^@agentmux\// }, ({ path }) => ({ path: resolveSource(path) }))
          builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'private-app' }))
          builder.onLoad({ filter: /.*/, namespace: 'private-app' }, () => ({
            contents: "import {join} from 'node:path'; export const app = { getPath: name => join(process.env.AVATAR_FIXTURE_ROOT, name), getAppPath: () => process.cwd() };",
            loader: 'js'
          }))
        }
      }],
      logLevel: 'silent'
    })
    const launcher = 'launch.mjs'
    const headless = createRequire(resolveSource('@agentmux/terminal-semantics/headless'))
    await stageNativeDependency(repository, beforePackage)
    await copyFile(headless.resolve('@xterm/headless'), join(beforePackage, 'xterm-headless.cjs'))
    // Bundled imports share import.meta.url. Keep the CLI entry point separate from imported Core actors.
    await writeFile(join(beforePackage, launcher), "import './" + entry + "'\n")
    const execute = (directory: string, mode: 'write' | 'read') => {
      const local = createRequire(join(directory, entry))
      expect(dirname(local.resolve('fs-native-extensions/package.json'))).toBe(join(directory, 'node_modules/fs-native-extensions'))
      const child = spawnSync(process.execPath, ['--no-global-search-paths', join(directory, launcher), mode], {
        cwd: directory,
        env: { HOME: root, TMPDIR: root, AVATAR_FIXTURE_ROOT: root, AGENTMUX_STATE_DIRECTORY: join(root, 'state') },
        encoding: 'utf8',
        timeout: 12_000
      })
      expect(child.error).toBeUndefined()
      expect(child.status, child.stderr).toBe(0)
      return JSON.parse(child.stdout.trim().split('\n').at(-1)!)
    }
    const before = execute(beforePackage, 'write')
    await rename(beforePackage, afterPackage)
    const after = execute(afterPackage, 'read')
    expect(after.pid).not.toBe(before.pid)
    expect(before.packageLocation).toBe(beforePackage)
    expect(after.packageLocation).toBe(afterPackage)
    expect(after.choices).toEqual(before.choices)
    expect(after.projection).toEqual(before.projection)
    expect(after.projection[0].image.dataUrl).toBe('data:image/png;base64,' + after.png)
    expect(after.projection[1].parts).toMatchObject({ kind: 'face', eyes: 'spark', marking: 'freckles' })
    const manifest = await readFile(join(root, 'user-data', 'config.json'), 'utf8')
    const saved = JSON.parse(manifest)
    expect(saved.workspaces).toContainEqual(expect.objectContaining({ id: '__scratch__', path: join(root, 'motes') }))
    expect(saved.appearance.terminalTheme).toBe('graphite')
    expect(saved.appearance.spaceObjectIcons).toEqual(before.choices)
    expect(Object.keys(saved.appearance.spaceObjectIcons)).toHaveLength(2)
    console.log('avatar restart receipt', JSON.stringify({
      passed: true,
      processes: 2,
      beforePid: before.pid,
      afterPid: after.pid,
      differentPackageLocation: true,
      configSha256: createHash('sha256').update(manifest).digest('hex'),
      originalAssetRead: true
    }))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

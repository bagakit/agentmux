import { expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { candidateResolve } from '../scripts/candidate-package-resolve.mjs'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')

it('two fresh Node processes in different package locations retain original Main choices and immutable assets', async () => {
  const repository = resolve(import.meta.dirname, '../../..')
  const root = await mkdtemp(join(repository, '.tmp-avatar-restart-'))
  try {
    const beforePackage = join(root, 'package-one')
    const afterPackage = join(root, 'package-two')
    await Promise.all([mkdir(beforePackage), mkdir(afterPackage)])
    const entry = 'entry.mjs'
    const sourceEntries = new Map<string, string>()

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
          builder.onResolve({ filter: /^@agentmux\// }, ({ path }) => {
            let source = sourceEntries.get(path)
            if (!source) {
              source = candidateResolve(repository, path, { source: true })
              sourceEntries.set(path, source)
            }
            return { path: source }
          })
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
    const headlessAsset = 'xterm-headless.cjs'
    const headlessEntry = candidateResolve(repository, '@agentmux/terminal-semantics/headless')
    // Bundled imports share import.meta.url. Keep the CLI entry point separate from imported Core actors.
    await Promise.all([
      copyFile(join(beforePackage, entry), join(afterPackage, entry)),
      ...[beforePackage, afterPackage].flatMap(directory => [
        copyFile(join(dirname(headlessEntry), headlessAsset), join(directory, headlessAsset)),
        writeFile(join(directory, launcher), "import './" + entry + "'\n")
      ])
    ])
    const execute = (directory: string, mode: 'write' | 'read') => {
      const child = spawnSync(process.execPath, [join(directory, launcher), mode], {
        cwd: directory,
        env: { ...process.env, AVATAR_FIXTURE_ROOT: root, AGENTMUX_STATE_DIRECTORY: join(root, 'state') },
        encoding: 'utf8',
        timeout: 12_000
      })
      expect(child.error).toBeUndefined()
      expect(child.status, child.stderr).toBe(0)
      return JSON.parse(child.stdout.trim().split('\n').at(-1)!)
    }
    const before = execute(beforePackage, 'write')
    const after = execute(afterPackage, 'read')
    expect(after.pid).not.toBe(before.pid)
    expect(after.packageLocation).not.toBe(before.packageLocation)
    expect(after.choices).toEqual(before.choices)
    expect(after.projection).toEqual(before.projection)
    expect(after.projection[0].image.dataUrl).toBe('data:image/png;base64,' + after.png)
    expect(after.projection[1].parts).toMatchObject({ kind: 'face', eyes: 'spark', marking: 'freckles' })
    const manifest = await readFile(join(root, 'user-data', 'config.json'), 'utf8')
    expect(Object.keys(JSON.parse(manifest).appearance.spaceObjectIcons)).toHaveLength(2)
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

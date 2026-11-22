import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, mkdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { parse, stringify } from 'yaml'
import { distIsStale, extremeModification, staleDistComplaint, workspaceBuildIdentityPlugin } from '../vitest.dist-freshness.js'

const run = promisify(execFile)
const repository = resolve(import.meta.dirname, '..')
const builder = join(repository, 'scripts/package-build-identity.mjs')
const temporary: string[] = []
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

async function fixture() {
  await mkdir(join(repository, '.tmp'), { recursive: true })
  const root = await mkdtemp(join(repository, '.tmp/vitest-package-identity-'))
  temporary.push(root)
  const pkg = join(root, 'packages', 'used')
  for (const directory of ['src', 'dist']) await mkdir(join(pkg, directory), { recursive: true })
  const source = join(pkg, 'src/index.js'), artifact = join(pkg, 'dist/index.js')
  await writeFile(source, 'export const observed = 7\n')
  await writeFile(join(pkg, 'src/unchanged.js'), 'export const constant = true\n')
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: '@agentmux/used', type: 'module', exports: './dist/index.js' }))
  await run(process.execPath, [builder, process.execPath, '-e', "for (const name of ['index.js', 'unchanged.js']) require('node:fs').copyFileSync('src/'+name,'dist/'+name)"], { cwd: pkg })
  return { root, pkg, source, artifact }
}

it('checks the loaded package contents when timestamps are preserved or changed independently', async () => {
  const { root, pkg, source, artifact } = await fixture()
  const plugin = workspaceBuildIdentityPlugin(root)
  const unchanged = join(pkg, 'dist/unchanged.js')
  await utimes(unchanged, 2000, 2000)
  await writeFile(source, 'export const observed = 6\n')
  await run(process.execPath, [builder, process.execPath, '-e', "require('node:fs').copyFileSync('src/index.js','dist/index.js')"], { cwd: pkg })
  expect((await stat(unchanged)).mtimeMs).toBe(2000000)
  await utimes(source, 4000, 4000)
  await expect(plugin.load(artifact)).resolves.toBeUndefined()
  await writeFile(source, 'export const observed = 8\n')
  await utimes(source, 1000, 1000)
  const complaint = await workspaceBuildIdentityPlugin(root).load(artifact).then(() => null, error => error.message)
  expect(complaint).toContain('sources differ')
  await writeFile(source, 'export const observed = 6\n')
  await writeFile(artifact, 'export const observed = 9\n')
  await utimes(artifact, 9000, 9000)
  expect(await staleDistComplaint(pkg)).toContain('outputs differ')
  await rm(artifact)
  expect(await staleDistComplaint(pkg)).toContain('dist/index.js')
})

it('a real Vitest import verifies its transitive workspace distribution and leaves source-only tests runnable', async () => {
  const { root, source } = await fixture()
  await mkdir(join(root, 'node_modules/@agentmux'), { recursive: true })
  await symlink(join(root, 'packages/used'), join(root, 'node_modules/@agentmux/used'), 'dir')
  await mkdir(join(root, 'packages', 'unrelated', 'dist'), { recursive: true })
  await writeFile(join(root, 'packages/unrelated/dist/index.js'), 'throw new Error("unused")\n')
  await mkdir(join(root, 'test'))
  await copyFile(join(repository, 'vitest.config.ts'), join(root, 'vitest.config.ts'))
  for (const name of ['vitest.dist-freshness.ts', 'vitest.setup.ts', 'packages/browser/scripts/source-build.mjs', 'packages/client-ui/scripts/radix-overlay-aliases.ts']) {
    await mkdir(dirname(join(root, name)), { recursive: true })
    await symlink(join(repository, name), join(root, name))
  }
  await writeFile(join(root, 'test/consumer.js'), "export { observed } from '@agentmux/used'\n")
  await writeFile(join(root, 'test/source.test.ts'), "import { it, expect } from 'vitest'; it('source', () => expect(1 + 1).toBe(2))\n")
  await writeFile(join(root, 'test/compiled.test.ts'), "import { it, expect } from 'vitest'; import { observed } from './consumer'; it('compiled', () => expect(observed).toBe(7))\n")
  const vitest = (test: string) => run(process.execPath, [join(repository, 'node_modules/vitest/vitest.mjs'), 'run', join('test', test)], { cwd: root })
  await expect(vitest('compiled.test.ts')).resolves.toMatchObject({ stdout: expect.stringContaining('1 passed') })
  await writeFile(source, 'export const observed = 11\n')
  await utimes(source, 1000, 1000)
  await expect(vitest('source.test.ts')).resolves.toMatchObject({ stdout: expect.stringContaining('1 passed') })
  await expect(vitest('compiled.test.ts')).rejects.toMatchObject({ stderr: expect.stringContaining('sources differ') })
}, 60000)

it('keeps the independent application release timestamp checks recursive', async () => {
  const { pkg, source } = await fixture()
  const directory = join(pkg, 'src')
  await mkdir(join(directory, 'child'))
  const nested = join(directory, 'child/older')
  await writeFile(nested, 'older')
  await utimes(nested, 1000, 1000)
  await utimes(join(directory, 'unchanged.js'), 2000, 2000)
  await utimes(source, 3000, 3000)
  const oldest = await extremeModification(directory, (a, b) => a < b)
  const newest = await extremeModification(directory, (a, b) => a > b)
  expect(oldest?.path).toBe(nested)
  expect(newest?.path).toBe(source)
  expect(distIsStale(newest!, oldest!)).toBe(true)
  expect(distIsStale(oldest!, newest!)).toBe(false)
  expect(distIsStale(newest!, newest!)).toBe(true)
})

it('binds the actual importer, reachable dependencies, compiler and shared TypeScript config', async () => {
  const { root, pkg } = await fixture()
  const originalLock = parse(await readFile(join(repository, 'pnpm-lock.yaml'), 'utf8'))
  const typeName = '@types/node'
  const compiler = originalLock.importers['.'].devDependencies.typescript
  const nodeTypes = originalLock.importers['.'].devDependencies[typeName]
  const typesKey = typeName + '@' + nodeTypes.version
  const nestedKey = 'undici-types@' + originalLock.snapshots[typesKey].dependencies['undici-types']
  const compilerKey = 'typescript@' + compiler.version
  const other = originalLock.importers['.'].devDependencies.yaml
  const otherKey = 'yaml@' + other.version
  const linked = originalLock.importers['packages/identity'].dependencies['@scure/base']
  const linkedKey = '@scure/base@' + linked.version
  const records = (section: 'packages' | 'snapshots') => Object.fromEntries(
    [typesKey, nestedKey, compilerKey, otherKey, linkedKey].map(key => [key, structuredClone(originalLock[section][key])]))
  const lock = { lockfileVersion: '9.0', importers: {
    '.': { devDependencies: { typescript: compiler } },
    'packages/used': { dependencies: { [typeName]: nodeTypes, '@agentmux/embedded': { specifier: 'workspace:*', version: 'link:../embedded' } } },
    'packages/embedded': { dependencies: { '@scure/base': linked } },
    'apps/another': { dependencies: {} as Record<string, { specifier: string; version: string }> }
  }, packages: records('packages'), snapshots: records('snapshots') }
  const manifest = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8'))
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ ...manifest, dependencies: { [typeName]: nodeTypes.specifier, '@agentmux/embedded': 'workspace:*' } }))
  const save = () => writeFile(join(root, 'pnpm-lock.yaml'), stringify(lock))
  await save()
  const base = join(root, 'tsconfig.base.json')
  await writeFile(base, JSON.stringify({ compilerOptions: { target: 'ES2022', types: [], skipLibCheck: true } }))
  await writeFile(join(pkg, 'tsconfig.json'), JSON.stringify({ extends: '../../tsconfig.base.json',
    compilerOptions: { outDir: 'dist' }, include: ['src/index.ts'] }))
  await writeFile(join(pkg, 'src/index.ts'), 'export const observed: number = 7\n')
  await run(process.execPath, [builder, process.execPath, join(repository, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'], { cwd: pkg })
  expect(await staleDistComplaint(pkg)).toBeNull()
  lock.importers['apps/another'].dependencies.yaml = other
  await save()
  expect(await staleDistComplaint(pkg), 'another importer added a dependency').toBeNull()
  for (const key of [typesKey, nestedKey, linkedKey, compilerKey]) {
    const original = lock.packages[key].resolution.integrity
    lock.packages[key].resolution.integrity = original.replace(/.$/, 'A')
    await save()
    expect(await staleDistComplaint(pkg), key).toContain('sources differ')
    lock.packages[key].resolution.integrity = original
  }
  await save()
  await writeFile(base, JSON.stringify({ compilerOptions: { target: 'ESNext', types: [], skipLibCheck: true } }))
  expect(await staleDistComplaint(pkg)).toContain('sources differ')
})

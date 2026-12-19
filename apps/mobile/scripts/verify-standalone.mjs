// Build outside the checkout. Only declared third-party dependencies and public
// @agentmux package artifacts are available. No project tsconfig, Host or Desktop.
import { cp, mkdir, mkdtemp, readFile, rm, symlink, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'

const source = join(import.meta.dirname, '..')
const root = await mkdtemp(join(tmpdir(), 'agentmux-mobile-package-'))
const manifest = async dir => JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
const copied = new Map()
async function install(from, to, dependencies) {
  for (const name of Object.keys(dependencies)) {
    const original = await realpath(join(from, 'node_modules', name))
    const dest = join(to, 'node_modules', name)
    await mkdir(join(dest, '..'), { recursive: true })
    if (!name.startsWith('@agentmux/')) {
      await symlink(original, dest, 'dir')
      continue
    }
    assert.notEqual(name, '@agentmux/host')
    assert.notEqual(name, '@agentmux/desktop')
    if (copied.has(name)) { await symlink(copied.get(name), dest, 'dir'); continue }
    copied.set(name, dest)
    const pkg = await manifest(original)
    assert.equal(pkg.name, name)
    await mkdir(dest)
    // Some resource packages export only data. Stage public data and compiled outputs.
    for (const file of new Set(pkg.files.map(path => path.startsWith('dist/') ? 'dist' : path)
      .filter(path => ['dist', 'src', 'brand'].includes(path) || path.endsWith('.json') && !path.includes('/')))) {
      await cp(join(original, file), join(dest, file), { recursive: true })
    }
    await writeFile(join(dest, 'package.json'), JSON.stringify(pkg))
    await install(original, dest, pkg.dependencies ?? {})
  }
}
try {
  for (const name of ['index.html', 'src', 'vite.config.ts', 'tsconfig.json', 'capacitor.config.ts']) {
    await cp(join(source, name), join(root, name), { recursive: true })
  }
  await cp(join(source, 'scripts/precompress-standalone.mjs'), join(root, 'scripts/precompress-standalone.mjs'))
  const app = await manifest(source)
  const tools = Object.fromEntries(['@capacitor/cli', 'typescript', 'vite', '@types/react', '@types/react-dom', '@types/node', '@vitejs/plugin-react']
    .map(name => [name, app.devDependencies[name]]))
  await writeFile(join(root, 'package.json'), JSON.stringify({ ...app, devDependencies: tools }))
  await install(source, root, { ...app.dependencies, ...tools })
  const run = (entry, ...args) => execFileSync(process.execPath, [join(root, 'node_modules', entry), ...args],
    { cwd: root, stdio: 'inherit', env: { ...process.env, NODE_PATH: '' } })
  run('typescript/bin/tsc', '--noEmit')
  run('vite/bin/vite.js', 'build', '--mode', 'standalone', '--outDir', 'dist-web')
  execFileSync(process.execPath, ['scripts/precompress-standalone.mjs'], { cwd: root, stdio: 'inherit' })
  const release = JSON.parse(await readFile(join(root, 'dist-web/mobile-release.json'), 'utf8'))
  assert.ok(release.files.some(item => item.path === 'index.html'))
  assert.ok(!release.files.some(item => item.path === 'device.html'))
  console.log(JSON.stringify({ buildId: release.buildId, files: release.files.length, packages: [...copied.keys()] }))
} finally {
  await rm(root, { force: true, recursive: true })
}

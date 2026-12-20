import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { buildIdentityFile, verifyPackageBuild } from '../../../scripts/package-build-identity.mjs'
import { createCandidateResolver } from './candidate-package-resolve.mjs'
import { privatePackageSmokeEnvironment } from './package-smoke-context.mjs'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')

async function privateEntry() {
  const { app } = await import('electron')
  const { realpathSync, writeFileSync, readFileSync, renameSync } = await import('node:fs')
  const { homedir } = await import('node:os')
  const { join } = await import('node:path')
  const { default: assert } = await import('node:assert/strict')
  const userData = process.env.AGENTMUX_DESKTOP_USER_DATA
  const paths = { home: join(userData, 'home'), appData: join(userData, 'appData'), userData, sessionData: join(userData, 'sessionData') }
  assert.equal(app.isReady(), false)
  assert.equal(homedir(), paths.home)
  for (const [name, path] of Object.entries(paths)) {
    assert.equal(realpathSync(path), path)
    app.setPath(name, path)
  }
  for (const [name, path] of Object.entries(paths)) assert.equal(app.getPath(name), path)
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
  app.once('browser-window-created', (event, window) => {
    let focusedEver = window.isFocused()
    window.setFocusable(false)
    window.showInactive()
    const destination = process.env.AGENTMUX_PRIVATE_WINDOW
    const observe = () => {
      const temporary = destination + '.pending'
      writeFileSync(temporary, JSON.stringify({
        pid: process.pid, rendererPid: window.webContents.getOSProcessId(), focusedEver, focusable: window.isFocusable(),
        visible: window.isVisible(), home: process.env.HOME, nodeHome: homedir(), url: window.webContents.getURL(),
        paths: Object.fromEntries(Object.keys(paths).map(name => [name, app.getPath(name)]))
      }))
      renameSync(temporary, destination)
    }
    window.on('focus', () => { focusedEver = true; observe() })
    window.webContents.on('did-finish-load', observe)
    process.on('message', async request => {
      if (request === 'quit') return app.quit()
      const { id, method, params } = request
      try {
        const target = window.webContents
        assert.equal(target.getOSProcessId(), request.rendererPid)
        if (!target.debugger.isAttached()) target.debugger.attach()
        const result = await target.debugger.sendCommand(method, params)
        process.send({ id, result })
      } catch (error) { process.send({ id, error: error.message }) }
    })
  })
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)))
  await import(new URL('../../' + manifest.main, import.meta.url))
}

async function workspaceInputs(root) {
  const declarations = new Map(), inputs = {}
  createCandidateResolver(root, { onManifest(path, bytes) {
    if (!path.endsWith('/package.json')) return
    const manifest = JSON.parse(bytes)
    assert.ok(!declarations.has(manifest.name))
    declarations.set(manifest.name, { directory: dirname(path), manifest })
  } })
  async function visit(name) {
    if (inputs[name]) return
    const { directory, manifest } = declarations.get(name)
    const path = relative(root, directory)
    inputs[name] = { path, manifest: digest(await readFile(join(directory, 'package.json'))) }
    if (path.startsWith('packages/') && (JSON.stringify(manifest.exports).includes('./dist/') || (await readdir(directory)).includes('dist'))) {
      assert.equal(await realpath(join(directory, 'dist')), join(directory, 'dist'))
      await verifyPackageBuild(directory)
      inputs[name].identity = digest(await readFile(join(directory, 'dist', buildIdentityFile)))
    }
    for (const [dependency, version] of Object.entries({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.devDependencies })) {
      if (!version.startsWith('workspace:')) continue
      const target = await realpath(join(directory, 'node_modules', dependency))
      assert.equal(target, declarations.get(dependency)?.directory, `Expected candidate ${dependency} for ${name}`)
      await visit(dependency)
    }
  }
  await visit('@agentmux/desktop')
  return inputs
}

export async function buildPreparedResume({ root, build, command, record, worker, inactiveWindowDirectory }) {
  const { privateRoot } = build
  const desktop = join(privateRoot, 'apps/desktop'), host = join(privateRoot, 'apps/host')
  const userData = join(privateRoot, 'scene/ui'), runtimeRoot = join(privateRoot, 'scene/rt')
  const environment = privatePackageSmokeEnvironment(process.env, { userData, runtimeRoot })
  delete environment.AGENTMUX_DESKTOP_READY_FILE
  delete environment.AGENTMUX_DESKTOP_EXIT_AFTER_READY
  if (process.env.AGENTMUX_REAL_CODEX_COMMAND) environment.AGENTMUX_REAL_CODEX_COMMAND = process.env.AGENTMUX_REAL_CODEX_COMMAND
  environment.AGENTMUX_PRIVATE_WINDOW_DIRECTORY = inactiveWindowDirectory
  build.workspace = await workspaceInputs(root)
  for (const path of ['apps/desktop/src', 'apps/desktop/resources', 'apps/desktop/browser-extension', 'apps/host/src', 'apps/host/native', 'apps/host/scripts']) {
    await cp(join(root, path), join(privateRoot, path), { recursive: true })
    await record(join(privateRoot, path), build.sources)
  }
  for (const path of ['package.json', 'tsconfig.base.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
    'apps/host/package.json', 'apps/host/tsconfig.json', 'apps/desktop/package.json', 'apps/desktop/electron.vite.config.ts',
    ...[worker, 'probe-process.mjs', 'fixtures/settings-cli/desktop.mjs', 'pending-edit-restart-proof.mjs', 'build-prepared-resume.mjs', 'build-workspace-move-helper.mjs',
      'candidate-package-resolve.mjs', 'package-smoke-context.mjs', 'verify-workbench-persistence-restart.mjs'].map(file => 'apps/desktop/scripts/' + file)]) {
    await cp(join(root, path), join(privateRoot, path))
    build.sources[path] = digest(await readFile(join(privateRoot, path)))
  }
  for (const path of ['packages', 'node_modules', 'apps/host/node_modules']) await symlink(join(root, path), join(privateRoot, path), 'dir')
  const installed = join(root, 'apps/desktop/node_modules')
  await mkdir(join(desktop, 'node_modules/@agentmux'), { recursive: true })
  for (const name of await readdir(installed)) {
    if (name.startsWith('.') || name === '@agentmux') continue
    await symlink(join(installed, name), join(desktop, 'node_modules', name))
  }
  for (const name of await readdir(join(installed, '@agentmux'))) {
    const dependency = build.workspace['@agentmux/' + name]
    assert.ok(dependency, `Unexpected workspace dependency ${name}`)
    await symlink(join(privateRoot, dependency.path), join(desktop, 'node_modules/@agentmux', name), 'dir')
  }
  await command('private-host-build', process.execPath, [join(host, 'scripts/build.mjs')], host)
  // The neighboring editor must read its original file with this candidate's
  // own workspace worker, even on a clean checkout without desktop resources/bin.
  await command('private-workspace-helper-build', process.execPath, [join(desktop, 'scripts/build-workspace-move-helper.mjs')], desktop)
  await command('private-desktop-build', process.execPath, ['--max-old-space-size=6144', join(installed, 'electron-vite/bin/electron-vite.js'), 'build'], desktop)
  await writeFile(join(desktop, 'out/main/private-launch.mjs'), `await (${privateEntry.toString()})()\n`)
  const recordCompiled = async destination => {
    await record(join(host, 'dist'), destination)
    await record(join(desktop, 'out'), destination)
    if (process.platform === 'darwin' || process.platform === 'linux') {
      for (const parent of [host, desktop]) {
        const file = join(parent, 'resources/bin/agentmux-workspace-move')
        destination[relative(privateRoot, file)] = digest(await readFile(file))
      }
    }
  }
  await recordCompiled(build.compiled)
  const verify = async () => {
    assert.deepEqual(await workspaceInputs(root), build.workspace, 'Workspace package identity changed during the proof')
    const compiled = {}
    await recordCompiled(compiled)
    assert.deepEqual(compiled, build.compiled)
  }
  return { environment, verify }
}

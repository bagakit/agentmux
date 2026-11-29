// Run with node apps/desktop/test/performance-scene-allocations.mjs. The native
// fixture imports this same file as its driver inside the private Electron Main.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
if (!process.versions.electron) {
  const require = createRequire(import.meta.url)
  const { build } = createRequire(require.resolve('vite'))('esbuild')
  const root = resolve(import.meta.dirname, '../../..')
  const dir = await mkdtemp(join(tmpdir(), 'scene-depth-'))
  const core = join(dir, 'node_modules/@agentmux/core')
  const out = join(core, 'dist')
  try {
    for (const path of [out, 'home', 'session-data', 'user-data', 'tmp']) await mkdir(resolve(dir, path), { recursive: true })
    await symlink(join(root, 'packages/core/node_modules'), join(core, 'node_modules'), 'dir')
    await writeFile(join(core, 'package.json'), await readFile(join(root, 'packages/core/package.json')))
    const { metafile } = await build({
      absWorkingDir: root, format: 'esm', bundle: true, platform: 'node', packages: 'external', outdir: out,
      entryPoints: {
        main: 'apps/desktop/test/performance-scene-native.fixture.ts',
        cli: 'packages/core/src/agentmux.ts',
        'control-endpoint-listener-worker': 'packages/core/src/control-endpoint-listener-worker.ts'
      },
      alias: { '@agentmux/core': './packages/core/src' },
      metafile: true
    })
    for (const file of ['packages/core/src/renderer-allocations.ts', 'apps/desktop/src/main/renderer-allocations.ts',
      'packages/core/src/agentmux-cli-commands.ts']) assert.ok(metafile.inputs[file], file)
    const files = ['main.js', 'cli.js', 'control-endpoint-listener-worker.js']
    console.log('SHA256', Object.fromEntries(await Promise.all(files.map(async file => [file, hash(await readFile(join(out, file)))]))))
    await writeFile(join(dir, 'identity.json'), '{"package":null,"renderer":null}')
    await writeFile(join(dir, 'original.html'), '<title>Private scene</title><textarea></textarea>')
    const socket = join(dir, 'scene.sock')
    const child = spawn(require('electron'), [join(out, 'main.js')], {
      cwd: dir, timeout: 30000, stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        HOME: join(dir, 'home'), TMPDIR: join(dir, 'tmp'), AGENTMUX_RPC_ENDPOINT: 'unix:' + socket,
        PERFORMANCE_SCENE_PRIVATE_ROOT: dir, PERFORMANCE_SCENE_NATIVE_DIRECTORY: dir,
        PERFORMANCE_SCENE_LOADED_IDENTITY: join(dir, 'identity.json'), PERFORMANCE_SCENE_NATIVE_SOCKET: socket,
        PERFORMANCE_SCENE_RENDERER_FILE: join(dir, 'original.html'), PERFORMANCE_SCENE_UI_DRIVER: import.meta.filename,
        PRIVATE_CLI: join(out, 'cli.js'), PRIVATE_NODE: process.execPath
      }
    })
    createInterface({ input: child.stdout }).on('line', line => { if (line === 'ui-complete') child.stdin.end('quit\n') })
    assert.deepEqual(await once(child, 'close'), [0, null])
    const final = JSON.parse(await readFile(join(dir, 'native-final.json')))
    assert.deepEqual([final.focusedEver, final.visible, final.attached], [false, false, false])
    console.log(await readFile(join(dir, 'ui-receipt.json'), 'utf8'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function runPerformanceSceneUiProof({ window, initialTarget: target, metrics, directory }) {
  const { PRIVATE_NODE, PRIVATE_CLI } = process.env
  const cli = async args => (await promisify(execFile)(PRIVATE_NODE, [PRIVATE_CLI, ...args], { timeout: 10000 })).stdout
  const contents = window.webContents, client = contents.debugger, send = client.sendCommand.bind(client)
  const receipt = { electron: process.versions.electron, runs: [] }
  await contents.executeJavaScript("document.querySelector('textarea').value = 'original draft'")
  for (const group of ['allocations', 'scene']) {
    assert.match(await cli(['--help', '--full', 'system', 'metrics', group, 'capture']), /up to 96 frames/)
  }
  for (const [depth, cancel] of [[200, false], [200, true], [8, false]]) {
    const controller = new AbortController(), methods = []
    let requestedDepth, nativeHash
    client.sendCommand = async (method, params, sessionId) => {
      methods.push(method)
      // Let the real command reach Chromium, then cancel only the reader before its ACK.
      const reply = send(method, params, sessionId)
      if (method === 'HeapProfiler.stopSampling' && cancel) controller.abort()
      const result = await reply
      if (method === 'HeapProfiler.startSampling') {
        requestedDepth = params.stackDepth
        await contents.executeJavaScript(`(() => {
          function allocationLeaf() {
            const rows = []
            for (let i = 0; i < 8192; i++) rows.push(new Array(64).fill(i))
            globalThis.rows = rows
          }
          function caller(n) { if (n) caller(n - 1); else allocationLeaf() }
          caller(${depth})
        })()`)
      }
      if (method === 'HeapProfiler.stopSampling') nativeHash = hash(JSON.stringify(result.profile))
      return result
    }
    const output = join(directory, depth + '.heapprofile')
    const capture = cancel ? await metrics.captureAllocations({ target, durationMs: 1000 }, controller.signal)
      : JSON.parse(await cli(['system', 'metrics', 'allocations', 'capture', '--window-id', String(target.windowId),
          '--web-contents-id', String(target.webContentsId), '--generation', String(target.generation),
          '--pid', String(target.pid), '--creation-time', String(target.creationTime), '--duration-ms', '1000',
          '--output', output])).result.capture
    assert.deepEqual(capture.target, target)
    assert.equal(requestedDepth, 96)
    assert.equal(capture.policy.stackDepth, requestedDepth)
    assert.deepEqual(methods, ['HeapProfiler.enable', 'HeapProfiler.startSampling', 'HeapProfiler.stopSampling', 'HeapProfiler.disable'])
    assert.equal(capture.cleanup.detached, 'confirmed')
    assert.equal(client.isAttached(), false)
    assert.equal(await contents.executeJavaScript("rows = null; document.querySelector('textarea').value"), 'original draft')
    const run = { depth, requestedDepth, status: capture.status, cleanup: capture.cleanup }
    receipt.runs.push(run)
    if (cancel) {
      assert.equal(capture.status, 'unknown')
      assert.equal(capture.issues[0].stage, 'stop')
      assert.equal(capture.issues[0].code, 'CONTROL_CANCELLED')
      assert.equal(capture.cleanup.stopAcknowledged, false)
      assert.equal(capture.profile, null)
    } else {
      assert.equal(capture.status, 'completed')
      assert.equal(capture.sha256, nativeHash)
      assert.equal(hash(await readFile(output)), nativeHash)
      const { head, samples } = capture.profile
      const ids = new Set(samples.filter(sample => sample.size > 0).map(sample => sample.nodeId))
      function visit(node, level) {
        if (node.callFrame.functionName === 'allocationLeaf' && node.selfSize > 0 && ids.has(node.id)) run.leafDepth = level
        for (const child of node.children) visit(child, level + 1)
      }
      visit(head, 0)
      assert.ok(depth === 200 ? run.leafDepth === 96 : run.leafDepth >= depth && run.leafDepth < 96, JSON.stringify(run))
      run.samples = samples.length
      run.sha256 = nativeHash
    }
  }
  return receipt
}

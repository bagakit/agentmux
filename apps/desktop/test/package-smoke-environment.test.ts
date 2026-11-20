import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { privatePackageSmokeEnvironment } from '../scripts/package-smoke-context.mjs'

// Execute the original private smoke function, with only its filesystem/OS
// boundaries controlled. No production export or alternate launch implementation.
const source = await readFile(new URL('../scripts/package-macos.mjs', import.meta.url), 'utf8')
const ast = ts.createSourceFile('package-macos.mjs', source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS)
const functions = ast.statements.filter(ts.isFunctionDeclaration)
const smoke = functions.find(node => node.name?.text === 'verifyLaunchServices')!
const dmg = functions.find(node => node.name?.text === 'verifyDmg')!
const main = functions.find(node => node.name?.text === 'main')!
const relaunch = functions.find(node => node.name?.text === 'relaunchInstalledApplication')!
const launchCommand = functions.find(node => node.name?.text === 'run')!
function calls(node: ts.Node, name: string): boolean {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) return true
  return ts.forEachChild(node, child => calls(child, name) || undefined) ?? false
}

it.each([undefined, '1'])('LaunchServices smoke uses GUI environment when caller Node mode is %s', async nodeMode => {
  expect(calls(main, 'verifyDmg')).toBe(true); expect(calls(dmg, 'verifyLaunchServices')).toBe(true)
  const app = _hygiene_fixturePath("private/owned/AgentMux.app"), root = _hygiene_fixturePath("private/owned/verification"), runtime = _hygiene_fixturePath("private/owned/runtime")
  const executable = path.join(app, 'Contents/MacOS/AgentMux')
  const caller = { PATH: 'private-system-bin', KEEP_ORIGINAL_VALUE: 'retained',
    AGENTMUX_MESSAGE_QUEUE_PATH: _hygiene_fixturePath('original/messages.ndjson'),
    AGENTMUX_RPC_ENDPOINT: 'unix:original-endpoint', AGENTMUX_ACTOR_SESSION_ID: 'original-agent',
    AGENTMUX_HOOK_TOKEN: 'original-private-token', NODE_OPTIONS: '--inspect',
    HOME: _hygiene_fixturePath('original/home'), ZDOTDIR: _hygiene_fixturePath('original/shell'),
    ...(nodeMode ? { ELECTRON_RUN_AS_NODE: nodeMode } : {}) }
  const original = { ...caller }
  const run = vi.fn(async (command: string) => ({ stdout: '', stderr: '' }))
  const modules = {
    './package-runtime-upgrade.mjs': { createPrivateRuntimeScope: async () => ({ directory: runtime, socketPath: path.join(runtime, 'ctxmux.sock'),
      daemonPath: path.join(app, 'Contents/Resources/app/node_modules/@agentmux/core/vendor/ctxmux/darwin-arm64/bin/ctxmuxd'),
      ownerReceiptPath: async () => path.join(runtime, 'owner.json'),
      observeOwner: async () => ({}), cleanup: async () => ({ status: 'exited', signals: ['SIGTERM'], exitConfirmed: true }) }) },
    '../../host/dist/macos-service.js': { macosHostService: (input: unknown) => input, macosHostServiceRegistration: async () => null },
    '@agentmux/core': { defaultAgentMuxControlSocketPath: (env: Record<string, string>) => path.join(env.AGENTMUX_RUNTIME_DIRECTORY!, 'control.sock') }
  }
  const boundaries = {
    privatePackageSmokeEnvironment, loadModule: (name: keyof typeof modules) => modules[name],
    cleanupSmokeHost: async () => ({ status: 'unregistered' }),
    writeFile: async () => {},
    sep: path.sep,
    realpath: async (p: string) => p, join: path.join, mkdir: async () => {}, mkdtemp: async () => runtime,
    process: { env: caller, getuid: () => 501, stdout: { write: () => {} } }, PRODUCT_NAME: 'AgentMux', manifest: { version: '0.1.0' },
    GUI_STARTUP_HANG_GUARD_MS: 5000,
    processIdsForApplication: async () => [], scopedProcesses: async () => ({ nodeModes: [] }), run,
    assert: (condition: unknown, message: string) => { if (!condition) throw new Error(message) },
    waitForPath: async () => true, waitForProcessExit: async () => [], cleanupProcessScope: async () => [],
    rm: async () => {}, pathExists: async () => false,
    readFile: async (p: string) => JSON.stringify(p.endsWith('desktop-ready.json')
      ? { productName: 'AgentMux', version: '0.1.0', packaged: true, executable }
      : { daemonPath: path.join(app, 'Contents/Resources/app/node_modules/@agentmux/core/vendor/ctxmux/darwin-arm64/bin/ctxmuxd'), socketPath: path.join(runtime, 'ctxmux.sock') })
  }
  const invoke = new Function(...Object.keys(boundaries), 'app', 'root', `return (${smoke.getText(ast).replaceAll('import(', 'loadModule(')})(app, root)`)
  await invoke(...Object.values(boundaries), app, root)
  const opening = run.mock.calls.filter(call => call[0] === 'open')
  expect(opening).toHaveLength(1)
  const [command, args, options] = opening[0] as unknown as [string, string[], {env: Record<string, string>}]
  expect(command).toBe('open'); expect(args).toContain('AGENTMUX_DESKTOP_EXIT_AFTER_READY=1')
  expect(options.env).toMatchObject({ PATH: caller.PATH, HOME: path.join(root, 'user-data/home'),
    ZDOTDIR: path.join(root, 'user-data/home'), AGENTMUX_RUNTIME_DIRECTORY: runtime,
    AGENTMUX_STATE_DIRECTORY: path.join(runtime, 'state'),
    AGENTMUX_AGENT_SESSION_STORE: path.join(root, 'user-data/agent-sessions.json'),
    AGENTMUX_MESSAGE_QUEUE_PATH: path.join(root, 'user-data/global-messages.ndjson') })
  for (const name of ['KEEP_ORIGINAL_VALUE', 'AGENTMUX_RPC_ENDPOINT', 'AGENTMUX_ACTOR_SESSION_ID', 'AGENTMUX_HOOK_TOKEN', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE']) {
    expect(options.env).not.toHaveProperty(name)
  }
  for (const [name, value] of Object.entries(options.env)) expect(args).toContain(`${name}=${value}`)
  expect(caller).toEqual(original)
})

it.skipIf(process.platform !== 'darwin')('keeps the installed GUI’s temporary storage after installer cleanup', async () => {
  const scope = await mkdtemp(path.join(tmpdir(), 'amx-launch-environment-'))
  try {
    const temporary = path.join(scope, 'staged', 'tmp')
    const app = path.join(scope, 'Private Launch Probe.app')
    const executable = path.join(app, 'Contents', 'MacOS', 'probe')
    await mkdir(temporary, { recursive: true })
    await mkdir(path.dirname(executable), { recursive: true })
    await writeFile(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
      <plist version="1.0"><dict>
      <key>CFBundleIdentifier</key><string>dev.agentmux.private.${path.basename(scope)}</string>
      <key>CFBundleExecutable</key><string>probe</string><key>CFBundlePackageType</key><string>APPL</string>
      <key>LSBackgroundOnly</key><true/></dict></plist>`)
    await writeFile(executable, `#!/bin/sh
printf '%s\n' "$$" "\${TMPDIR-}" "\${TMP-}" "\${TEMP-}" "\${AGENTMUX_DESKTOP_USER_DATA-}" "\${NODE_OPTIONS-}" > "$0.result.next"
/bin/mv "$0.result.next" "$0.result"
attempt=0
while [ ! -f "$0.continue" ] && [ "$attempt" -lt 200 ]; do
  attempt=$((attempt + 1))
  /bin/sleep 0.02
done
[ -f "$0.continue" ] || exit 1
if directory=$(/usr/bin/mktemp -d "\${TMPDIR%/}/amux-native-XXXXXX" 2>/dev/null); then
  /bin/rmdir "$directory" && printf 'created\n' > "$0.late-result"
else
  printf 'unavailable\n' > "$0.late-result"
fi
`, { mode: 0o700 })
    const caller = { PATH: '/usr/bin:/bin', TMPDIR: temporary, TEMP: temporary, TMP: temporary,
      AGENTMUX_DESKTOP_USER_DATA: path.join(scope, 'staged', 'profile'), NODE_OPTIONS: '--trace-warnings', ELECTRON_RUN_AS_NODE: '1' }
    const boundaries = {
      process: { env: caller },
      // The original run supplies env and starts LaunchServices. Waiting for
      // this private probe makes its last receipt and exit observable.
      spawn: (command: string, args: string[], options: Parameters<typeof spawn>[2]) => spawn(command, ['-W', ...args], options),
      processIdsForApplication: async () => [Number((await readFile(executable + '.result', 'utf8')).split('\n')[0])],
      assert: (condition: unknown, message: string) => { if (!condition) throw new Error(message) }
    }
    const launch = new Function(...Object.keys(boundaries), 'app', `${launchCommand.getText(ast)}\nreturn (${relaunch.getText(ast)})(app)`)
    const [pids, observed] = await Promise.all([
      launch(...Object.values(boundaries), app),
      (async () => {
        const receipt = await vi.waitFor(() => readFile(executable + '.result', 'utf8'), { timeout: 3000 })
        await rm(path.dirname(temporary), { recursive: true })
        await writeFile(executable + '.continue', '')
        return receipt
      })()
    ])
    expect(pids[0]).toBeGreaterThan(0)
    expect((await readFile(executable + '.late-result', 'utf8')).trim()).toBe('created')
    const [, appTemp, appTmp, alternateTemp, profile, nodeOptions] = observed.split('\n')
    expect([appTemp, appTmp, alternateTemp]).not.toContain(temporary)
    expect(profile).not.toBe(caller.AGENTMUX_DESKTOP_USER_DATA)
    expect(nodeOptions).not.toBe(caller.NODE_OPTIONS)
    expect(appTemp).toBeTruthy()
  } finally { await rm(scope, { recursive: true, force: true }) }
})

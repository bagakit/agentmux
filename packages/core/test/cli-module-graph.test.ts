import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'

/**
 * Every Agent runs `amux` many times, so the CLI's fixed startup cost is paid per call and grows
 * with the number of Agents. Reading help, and sending an ordinary RPC command, must not load the
 * in-process Core client, its Session recovery, the Providers or the Runtime adapter: those belong
 * to the process that owns Sessions, not to a short-lived command-line client.
 */
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const entry = join(dist, 'agentmux.js')
const forbidden = ['client.js', 'runtime-client.js', 'agent-session-recovery/service.js', 'providers/index.js', 'ctxmux-run-adapter.js', 'remote-core-upgrade.js']

function loadedCoreModules(args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'amux-cli-graph-'))
  try {
    const hook = join(dir, 'record.mjs'), out = join(dir, 'loaded.json')
    writeFileSync(hook, `import { registerHooks } from 'node:module'\nimport { writeFileSync } from 'node:fs'\nconst loaded = []\n` +
      `registerHooks({ load(url, context, next) { loaded.push(url); return next(url, context) } })\n` +
      `process.on('exit', () => writeFileSync(${JSON.stringify(out)}, JSON.stringify(loaded)))\n`)
    const started = performance.now()
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, entry, ...args], { encoding: 'utf8', env: objectCliEnvironment(dir), timeout: 30_000 })
    const elapsedMs = performance.now() - started
    const loaded: string[] = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : []
    const prefix = pathToFileURL(dist).href
    const fileLoads = loaded.filter(url => url.startsWith('file:')).length
    return { fileLoads, elapsedMs, status: run.status, stdout: run.stdout, stderr: run.stderr, sqlite: loaded.includes('node:sqlite'),
      core: loaded.filter(url => url.startsWith(prefix)).map(url => url.slice(prefix.length)) }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

it('the forbidden modules exist in this build, so their absence below is meaningful', () => {
  for (const name of forbidden) expect(existsSync(join(dist, name)), name).toBe(true)
})

it('keeps the server and Runtime out of the compiled CLI as well as the runtime loader', () => {
  const map = JSON.parse(readFileSync(entry + '.map', 'utf8')) as { sources: string[] }
  expect(map.sources).toContain('../src/agentmux.ts')
  for (const name of [...forbidden, 'public-rpc-service.js']) {
    expect(map.sources).not.toContain('../src/' + name.replace(/\.js$/, '.ts'))
  }
})

function checkStartup(run: ReturnType<typeof loadedCoreModules>) {
  expect(run.core).toContain('agentmux.js')
  expect(run.sqlite).toBe(false)
  expect(run.core.filter(name => forbidden.includes(name))).toEqual([])
  // Allow the native loader and platform binding, never the hundreds of owners
  // whose files used to be opened separately on every fresh CLI invocation.
  expect(run.fileLoads).toBeLessThanOrEqual(32)
  return { fileLoads: run.fileLoads, elapsedMs: run.elapsedMs }
}

it('amux --help loads no in-process Core client, Provider or Runtime adapter module', ({ task }) => {
  const run = loadedCoreModules(['--help'])
  expect(run.status).toBe(0)
  expect(run.stdout).toContain('amux')
  Object.assign(task.meta, { benchmark: { help: checkStartup(run) } })
})

it('an ordinary RPC command to an absent endpoint loads none of them either', ({ task }) => {
  const dir = mkdtempSync(join(tmpdir(), 'amux-cli-endpoint-'))
  try {
    // A real command path that fails fast: the endpoint socket does not exist.
    const run = loadedCoreModules(['--endpoint', `unix:${join(dir, 'absent.sock')}`, 'whoami'])
    expect(run.status).toBe(1)
    expect(JSON.parse(run.stderr)).toMatchObject({ ok: false, operation: 'whoami', error: { code: 'CONTROL_UNAVAILABLE' } })
    Object.assign(task.meta, { benchmark: { rpc: checkStartup(run) } })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

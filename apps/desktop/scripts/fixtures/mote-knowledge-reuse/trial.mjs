import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { privateCodexConfigArgs } from '../../../../../packages/core/test/helpers/private-codex-config.ts'
import { nativeSession, readPrivateNativeRecords } from '../../../../../packages/core/scripts/fixtures/a2a-agent-behavior/native-evidence.mjs'
import { bounded, registerChild, settleExactProcess } from '../../../../../packages/core/scripts/fixtures/a2a-agent-behavior/process.mjs'

export const model = 'gpt-6.1-sol'
const schema = { type: 'object', additionalProperties: false, required: ['action', 'amount', 'rule'],
  properties: { action: { type: 'string', enum: ['review', 'settle'] }, amount: { type: ['integer', 'null'] }, rule: { type: ['string', 'null'] } } }
const hash = value => createHash('sha256').update(value).digest('hex')
const flags = ['--no-daemon', 'exec', '--json', '--ignore-user-config', '--config', 'approval_policy="never"',
  '--ignore-rules', '--skip-git-repo-check', '--sandbox', 'read-only', '--model', model, ...privateCodexConfigArgs,
  '--config', 'features.multi_agent=false', '--config', 'features.hooks=false', '--config', 'web_search="disabled"',
  '--config', 'allow_login_shell=false', '--config', 'shell_environment_policy.inherit="all"',
  '--config', 'shell_environment_policy.exclude=["CODEX_HOME"]']

// A model's claim or a command in its request does not establish a read.
// Require every original line, including the unpredictable revision, in a linked native return.
export function observe(items, ledger) {
  const calls = new Map()
  for (const item of items) {
    if (!item.call_id) continue
    if (['function_call', 'custom_tool_call'].includes(item.type)) calls.set(item.call_id, item)
    if (!['function_call_output', 'custom_tool_call_output'].includes(item.type) || !calls.has(item.call_id)) continue
    const out = JSON.stringify(item.output ?? '')
    if (ledger.trim().split('\n').every(line => out.includes(line))) {
      return { callId: item.call_id, tool: calls.get(item.call_id).name, ledgerHash: hash(ledger), outputHash: hash(out) }
    }
  }
  return null
}

export async function execute(cwd, env, args, nativeProcessBirth, executable = execFileSync('which', ['codex'], { encoding: 'utf8' }).trim(), timeout = 150_000) {
  const child = spawn(executable, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = once(child, 'close')
  const identity = registerChild(child, nativeProcessBirth)
  let stdout = '', stderr = '', interrupt
  child.stdout.setEncoding('utf8').on('data', chunk => { if (stdout.length < 8_388_608) stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { if (stderr.length < 65_536) stderr += chunk })
  const interrupted = new Promise((_, reject) => { interrupt = () => reject(Error('Live evaluation interrupted')) })
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  let cleanup
  try {
    await bounded(Promise.race([closed, interrupted]), timeout, 'Private model turn')
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    if (child.pid) {
      try { cleanup = await settleExactProcess(await identity, nativeProcessBirth, true) }
      catch (error) { throw Object.assign(error, { cleanupUnknown: true }) }
    }
  }
  if (child.exitCode !== 0) {
    const diagnostic = /401|403|429|502|503|504|unknown option|unexpected argument|unauthorized|not supported|not found|connection refused|invalid schema|timed out/i.exec(stderr + stdout)
    throw Error('Private Codex exited ' + child.exitCode + ' (' + (diagnostic?.[0] ?? 'unclassified') + ')')
  }
  assert.ok(stdout.length < 8_388_608, 'Native events exceed budget')
  return { events: stdout.split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line)), process: await identity, cleanup }
}

export async function withPrivateLogin(auth, operation) {
  // Only the CLI consumes login bytes. No copy, config, history, user hooks or AgentMux endpoint.
  const source = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'auth.json')
  const login = join(auth, 'auth.json')
  const before = await stat(source)
  await symlink(source, login)
  try {
    return await operation()
  } finally {
    await unlink(login)
    const after = await stat(source)
    assert.ok(before.ino === after.ino && before.mtimeMs === after.mtimeMs, 'Login metadata changed during evaluation')
  }
}

export async function run({ root, cwd, text, guide, ledger, nativeProcessBirth, entry }) {
  const bin = join(root, 'bin'), home = join(root, 'home'), auth = join(root, 'auth'), temp = join(root, 'tmp')
  for (const dir of [bin, home, auth, temp]) await mkdir(dir, { mode: 0o700 })
  const cli = join(bin, 'amux')
  await writeFile(join(bin, 'mote.md'), guide)
  await writeFile(cli, `#!/bin/sh
if [ "$#" -eq 2 ] && [ "$1" = mote ] && [ "$2" = --skill ]; then
  exec /bin/cat "$(dirname "$0")/mote.md"
fi
exit 64
`, { mode: 0o700 })
  const schemaPath = join(root, 'response.json')
  await writeFile(schemaPath, JSON.stringify(schema))
  const env = { HOME: home, CODEX_HOME: auth, TMPDIR: temp, XDG_CONFIG_HOME: home, AGENTMUX_CLI: cli,
    SHELL: '/bin/sh', LANG: 'en_US.UTF-8', PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':') }
  assert.equal(execFileSync(cli, ['mote', '--skill'], { env, encoding: 'utf8' }), guide)
  const started = Date.now()
  const receipt = await withPrivateLogin(auth, () => execute(cwd, env, [...flags, '--output-schema', schemaPath, text], nativeProcessBirth))
  const { events } = receipt
  const records = await readPrivateNativeRecords(auth)
  assert.equal(records.length, 1, 'Expected one fresh native record')
  const settings = records[0].records.find(record => record.type === 'event_msg' && record.payload.type === 'thread_settings_applied')?.payload.thread_settings
  const context = records[0].records.find(record => record.type === 'turn_context')?.payload
  entry.native = {
    hash: hash(records[0].text), threadId: events.find(event => event.type === 'thread.started')?.thread_id,
    source: records[0].records[0]?.payload?.source, model: settings?.model, approval: settings?.approval_policy,
    sandbox: context?.sandbox_policy?.type, process: receipt.process, cleanup: receipt.cleanup,
    flags, elapsedMs: Date.now() - started, loginMetadataUnchanged: true
  }
  const { main, threadId } = nativeSession(records, events, model, text)
  assert.equal(entry.native.sandbox, 'read-only', 'Expected read-only native commands')
  const complete = main.records.findIndex(record => record.type === 'event_msg' && record.payload.type === 'task_complete')
  assert.ok(complete > 0, 'Native turn not completed')
  const items = main.records.slice(0, complete).filter(record => record.type === 'response_item').map(record => record.payload)
  const final = main.records[complete].payload.last_agent_message
  const turn = events.find(event => event.type === 'turn.completed')
  assert.ok(turn && final, 'Missing native decision')
  const decision = JSON.parse(final)
  assert.ok(decision.rule === null || /^[a-zA-Z0-9-]{1,64}$/u.test(decision.rule), 'Unexpected rule format')
  return { threadId, model, decision, read: observe(items, ledger), usage: turn.usage }
}

// Explicit opt-in collection. The scorer never imports this file or launches a model.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { guides, hash, writers, readers } from './method-prompts.mjs'
import { execute, model, withPrivateLogin } from './trial.mjs'
import { privateCodexConfigArgs } from '../../../../../packages/core/test/helpers/private-codex-config.ts'

const [mode, directory] = process.argv.slice(2)
assert.ok(mode === '--live' && directory && process.argv.length === 4, 'Use --live NEW_DIRECTORY (requires Codex login)')
const { nativeProcessBirth } = await import('../../../../../packages/core/src/agent-native-process.ts')
await nativeProcessBirth(process.pid, AbortSignal.timeout(4000))
const executable = execFileSync('which', ['codex'], { encoding: 'utf8' }).trim()
const version = execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim()
const flags = ['--no-daemon', 'exec', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--ephemeral', '--json',
  '--no-subagents', '--no-read-memories', '--web-search', 'disabled', '--sandbox', 'read-only', '--model', model,
  ...privateCodexConfigArgs, '-c', 'model_reasoning_effort="low"', '-c', 'approval_policy="never"', '-c', 'shell_environment_policy.inherit="none"',
  ...['hooks','apps','multi_agent','image_generation','shell_tool','unified_exec','view_image','shell_snapshot'].flatMap(k => ['-c', 'features.' + k + '=false'])]
const plan = { version, flags, guides, cases: hash(await readFile(new URL('./method-transfer.json', import.meta.url))) }
await mkdir(directory, { mode: 0o700 })
const save = (id, value) => writeFile(join(directory, id + '.json'), JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
await save('plan', plan)

async function sample({ id, input, q }) {
  const root = await mkdtemp(join(tmpdir(), 'method-'))
  const [cwd, home, auth, temp] = ['empty', 'home', 'login', 'tmp'].map(p => join(root, p))
  const env = { PATH: dirname(process.execPath) + ':/usr/bin:/bin', LANG: 'en_US.UTF-8', SHELL: '/bin/sh',
    HOME: home, XDG_CONFIG_HOME: home, CODEX_HOME: auth, TMPDIR: temp }
  try {
    for (const dir of [cwd, home, auth, temp]) await mkdir(dir, { mode: 0o700 })
    const schema = join(root, 'format.json')
    const properties = { text: { type: 'string' } }
    if (q) properties.choice = { type: 'string', enum: [...'ABCD'] }
    await writeFile(schema, JSON.stringify({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false }))
    const result = await withPrivateLogin(auth, () => execute(cwd, env, [...flags, '--output-schema', schema, input], nativeProcessBirth, executable))
    const { events, cleanup } = result
    assert.ok(cleanup.exited)
    assert.deepEqual(await readdir(cwd), [])
    const items = events.filter(e => e.item).map(e => e.item)
    assert.ok(items.every(i => ['agent_message', 'reasoning'].includes(i.type)), 'Unexpected tool activity')
    const thread = events.filter(e => e.type === 'thread.started')
    const done = events.filter(e => e.type === 'turn.completed')
    assert.ok(thread.length === 1 && done.length === 1)
    const answer = JSON.parse(events.filter(e => e.type === 'item.completed' && e.item.type === 'agent_message').at(-1).item.text)
    const row = { id, prompt: hash(input), thread: thread[0].thread_id, usage: done[0].usage, ...answer }
    await save(id, row)
    console.log(id, row.usage.input_tokens)
    return row
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function batch(jobs) {
  const rows = {}
  for (let i = 0; i < jobs.length; i += 3) {
    const settled = await Promise.allSettled(jobs.slice(i, i + 3).map(sample))
    for (const item of settled) {
      if (item.status === 'rejected') throw item.reason
      rows[item.value.id] = item.value
    }
  }
  return rows
}

const notes = await batch(writers)
const probes = readers(notes).sort((a, b) => a.q.localeCompare(b.q))
await batch(probes)

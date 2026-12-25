import { expect, it, vi, type TestContext } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { recoverSessionHistory } from '../src/session-native-recovery.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

async function fixture(t: TestContext, retired = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-history-')))
  t.onTestFinished(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) })
  vi.stubEnv('HOME', root)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, '.claude'))
  vi.stubEnv('CODEX_HOME', join(root, '.codex'))
  const providerId = retired ? 'codex' : 'claude', sessionId = 'native-id'
  const parent = retired ? join(root, '.codex/sessions') : join(root, '.claude/projects/project')
  const state = join(root, 'state'), output = join(root, 'output')
  for (const path of [state, output, parent]) await mkdir(path, { mode: 0o700, recursive: true })
  const transcriptPath = join(parent, retired ? 'rollout-history.jsonl' : 'native-id.jsonl')
  const history = { workspacePath: root, providerId, nativeHandle: { providerId, sessionId, transcriptPath, kind: 'provider' } }
  const agentSessionId = 'exact', runId = 'original', row = { agentSessionId, run: { runId }, hostId: 'local' }
  const bytes = JSON.stringify({ version: 5, sessions: retired ? [] : [{ kind: 'agent', ...row, ...history }],
    retiredAgentSessions: retired ? [{ ...row, history }] : [] })
  const original = join(state, 'agent-sessions.json.original-' + createHash('sha256').update(bytes).digest('hex'))
  const text = JSON.stringify(retired ? { type: 'session_meta', payload: { id: sessionId, source: 'cli' } } : { sessionId })
    + '\r\n' + JSON.stringify({ text: '私密'.repeat(20000) })
  const file = transcriptPath + '.gz'
  await writeFile(file, gzipSync(text), { mode: 0o600 })
  await writeFile(original, bytes, { mode: 0o600 })
  const call = (dir?: string, confirm?: string) => recoverSessionHistory(original, agentSessionId, runId, dir, confirm)
  const cli = (args: string[] = [], env = {}) => runSourceObjectCli(['storage', 'session', 'archive', 'recover',
    '--original', original, '--session', agentSessionId, '--run', runId, ...args],
    objectCliEnvironment(root, { HOME: root, ...env }), '', 30000)
  return { original, transcriptPath, call, cli, text, file, root, output, parent, state }
}

it('previews then publishes only verified private historical bytes through the local CLI', async t => {
  const f = await fixture(t)
  const preview = await f.cli()
  expect(preview.code, preview.stderr).toBe(0)
  expect(preview.stdout).not.toContain('私密')
  const result = JSON.parse(preview.stdout).result
  expect(result).toMatchObject({ state: 'active', scope: 'history-only', resumable: false, recovered: false, records: 2, identified: 1 })
  expect(await readdir(f.output)).toEqual([])
  const out = await f.cli(['--output', f.output, '--confirm', result.fingerprint])
  expect(out.code, out.stderr).toBe(0)
  const path = JSON.parse(out.stdout).result.path
  expect(await readFile(path, 'utf8')).toBe(f.text)
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  await expect(f.call(f.output, result.fingerprint)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await readdir(f.output)).toHaveLength(1)
  await expect(stat(f.transcriptPath)).rejects.toMatchObject({ code: 'ENOENT' })
  const denied = await f.cli([], { AGENTMUX_RPC_ENDPOINT: 'unix:' + join(f.root, 'inherited.sock') })
  expect(denied.stderr + denied.stdout).toContain('CONTROL_PERMISSION_DENIED')
}, 90000)

it('keeps a retired history retired and rejects wrong Runs, aliases, changed bytes and mixed identities', async t => {
  const f = await fixture(t, true)
  const preview = await f.call()
  if (!('fingerprint' in preview)) throw Error('Expected a complete native preview for the recorded Run.')
  const { fingerprint, state } = preview
  expect(state).toBe('retired')
  await expect(recoverSessionHistory(f.original, 'exact', 'replacement')).rejects.toThrow(/recorded Run/)
  for (const dir of [f.state, f.parent]) await expect(f.call(dir, fingerprint)).rejects.toThrow(/outside/)
  await expect(f.call(f.output)).rejects.toThrow(/both/)
  await writeFile(f.file, gzipSync(f.text + '\n{}'))
  await expect(f.call(f.output, fingerprint)).rejects.toThrow(/differs/)
  await writeFile(f.file, gzipSync(f.text + '\n{"type":"session_meta","payload":{"id":"other","source":"cli"}}'))
  await expect(f.call()).rejects.toThrow(/identity/)
  await writeFile(f.file, gzipSync(f.text).subarray(0, -2))
  await expect(f.call()).rejects.toThrow()
  await unlink(f.file)
  await symlink(f.original, f.file)
  await expect(f.call()).rejects.toThrow(/not-found/)
  await expect(recoverSessionHistory(f.original, 'exact')).resolves.toMatchObject({
    run: 'original', state: 'retired', checked: 'index', recovered: false, resumable: false
  })
  await expect(recoverSessionHistory(f.original, 'exact', undefined, f.output, fingerprint)).rejects.toThrow(/original Run/)
  await writeFile(f.original, '{}')
  await expect(f.call()).rejects.toThrow(/digest/)
  expect(await readdir(f.output)).toEqual([])
})

import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { AgentMuxSpatialStateStore } from '../src/spatial-state.js'
import type { AgentMuxRunRef } from '../src/types.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'

const exec = promisify(execFile)
const entry = (path: string) => fileURLToPath(new URL(path, import.meta.url))

it('reads both exact Antigravity profile histories and keeps the original profile on cold recovery', async () => {
  const scope = await headlessFixture({ ownerEntry: entry('./fixtures/acp-spatial-host.mjs'),
    ownerNodeArgs: ['--experimental-transform-types', '--import', entry('./fixtures/acp-spatial-host-loader.mjs')] })
  const core = await scope.client()
  const started: Array<{ agentSessionId: string; run: AgentMuxRunRef }> = []
  try {
    const home = join(scope.root, 'native-home'), absoluteGeminiDir = join(scope.root, 'second-gemini')
    const release = join(scope.root, 'native-ready')
    const launchOptions = join(scope.root, 'launch-options.json')
    await writeFile(release, 'ready')
    await writeFile(launchOptions, JSON.stringify({ interaction: 'acp' }))
    const profiles = [
      { id: 'first-profile', nativeId: '12d0d443-44bd-4ebb-8b65-67b4134f7e21', root: join(home, 'first-gemini', 'app-one'),
        args: ['--gemini-dir=first-gemini', '--app-data-dir', 'app-one', '--cli_dir_name', 'logs-and-settings'] },
      { id: 'second-profile', nativeId: '39c598f3-3bdd-4630-8540-e8beea935f03', root: join(absoluteGeminiDir, 'app-two'),
        args: ['--gemini_dir', absoluteGeminiDir, '--app_data_dir=app-two'] }
    ]
    const defaultRoot = join(home, '.gemini', 'antigravity-cli')
    const cli = async (args: string[]) => JSON.parse((await exec(process.execPath,
      [entry('../bin/amux'), '--endpoint', `unix:${scope.socketPath}`, ...args], { env: scope.env })).stdout).result
    const state = await new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial-state.json')).read()
    const { spaceId, zoneId } = state!.graph.bindings[0]!
    const readHistory = async (agentSessionId: string) => cli(['agent', 'history', '--host', 'local', '--session', agentSessionId, '--source', 'native'])

    for (const profile of profiles) {
      const transcript = (root: string) => join(root, 'brain', profile.nativeId, '.system_generated', 'logs', 'transcript.jsonl')
      for (const root of [...profiles.map(profile => profile.root), defaultRoot]) {
        const path = transcript(root)
        await mkdir(dirname(path), { recursive: true })
        const content = root === profile.root ? `Original answer from ${profile.id}` : 'Wrong profile with the same native ID'
        await writeFile(path, JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', step_index: 1, content }) + '\n')
      }
      const trace = join(scope.root, `${profile.id}.ndjson`)
      await core.configureHostExecutor({ executorId: profile.id, config: {
        providerId: 'antigravity', label: profile.id, command: entry('./fixtures/acp-run-cli.mjs'), args: profile.args,
        env: { HOME: home, ACP_RUN_EXPECTED_ARGS: JSON.stringify(['acp', ...profile.args]), ACP_RUN_NATIVE_HISTORY_ID: profile.nativeId,
          ACP_RUN_TRACE: trace, ACP_RUN_RELEASE: release, ACP_RUN_RESUME_RELEASE: release }, injectAgentMuxGuide: false
      } })
      const { agentSessionId, runId } = (await cli(['agent', 'open', '--space', spaceId, '--zone', zoneId, '--new-tab',
        '--executor', profile.id, '--launch-options', launchOptions, '--operation-id', `open-${profile.id}`])).agent
      const startedProfile = { agentSessionId, run: { runId } }
      started.push(startedProfile)
      const saved = await until(() => core.readAgentSession(agentSessionId), session => !!session?.nativeHandle, 'original AGY native handle')
      expect(saved?.nativeHandle).toEqual({ kind: 'provider', providerId: 'antigravity', sessionId: profile.nativeId,
        transcriptPath: transcript(profile.root) })
      const before = await readHistory(agentSessionId)
      expect(before.items).toMatchObject([{ kind: 'item', item: { kind: 'assistant-message',
        contentParts: [{ kind: 'text', text: `Original answer from ${profile.id}` }] } }])

      const restarted = (await cli(['agent', 'restart', '--session', agentSessionId, '--run', runId,
        '--operation-id', `restart-${profile.id}`])).session
      startedProfile.run = restarted.run
      expect(restarted.run.runId).not.toBe(runId)
      expect(restarted.nativeHandle).toEqual(saved?.nativeHandle)
      expect((await readHistory(agentSessionId)).items).toEqual(before.items)
      const calls = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      expect(calls.map(call => call.method)).toEqual(['initialize', 'session/new', 'initialize', 'session/resume'])
      expect(calls[3].params.sessionId).toBe(profile.nativeId)
    }
  } finally {
    try {
      for (const item of started) await core.stopAgent(item.agentSessionId, item.run, { operationId: `stop-${item.agentSessionId}` }).catch(() => {})
    } finally { await scope.cleanup() }
  }
}, 45_000)

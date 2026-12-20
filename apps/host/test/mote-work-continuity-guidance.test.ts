import { composeAgentPrompt } from '../../../packages/core/src/agent-outbound-message.js'
import { parseAgentMuxMessagePrefix } from '../../../packages/core/src/agent-message-render.js'
import { MOTE_SUPERVISION_GUIDANCE } from '../../../packages/core/src/mote/guidance.js'
import { agentMuxPlaybook } from '../../../packages/core/src/agentmux-cli-module-skills.js'
import { MOTE_INPUT_GUIDANCE } from '../../../packages/core/src/mote/input-source.js'
import { afterEach, expect, it, vi } from 'vitest'
import { readFile, writeFile, stat, appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createMoteInputFixture, moteInputTestSource } from '../../../packages/core/test/helpers/mote-input-owner.js'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { AgentMuxNotesStorage } from '../../../packages/core/src/notes-storage.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.js'
import { MoteDialogueStore } from '../../../packages/core/src/mote/dialogue-store.js'
import { spatialCatalog } from '../../../packages/core/src/spatial-state.js'
import { createHostContent } from '../src/content-owner.js'
import { createHostMoteMainReader, createHostMoteDialogue } from '../src/mote-dialogue.js'
import { HostMoteQuickPreferences } from '../src/mote-quick-preferences.js'
import { serializeMoteQuickMode } from '../src/mote-model.js'
import { createHostMotePresence } from '../src/mote-presence.js'
import { createGoalRuntime } from '../src/goal-runtime.js'
import { ContinuousProgressLoopManager } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'

const closes: Array<() => Promise<unknown>> = []
const roots: string[] = []
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    await expect(stat(root)).rejects.toMatchObject({ code: 'ENOENT' })
    if (process.env.MOTE_GUIDANCE_FACTS) await appendFile(process.env.MOTE_GUIDANCE_FACTS, JSON.stringify({ kind: 'cleanup', root, absent: true }) + '\n')
  }
})

// These are delivery assertions, not assertions that a model followed the guide.
function concreteWorkGuidance(value: string) {
  for (const text of [
    'Understand the outcome the user needs and look for a better way as you work.',
    'improve the method and update memory only where it will help future work.',
    '## Continue the concrete work',
    'kind: "heartbeat"',
    'one useful next action within its existing authority',
    'what is needed, its original responsible owner and the relevant next trigger',
    'Do not repeat completed',
    'In the existing `summary`, name the item',
    'On the next cycle, return to those original references',
    'Zero\nideas is a valid result',
    'original Files revision/CAS or baseline-aware Note operation, then read back the same',
    'later Agent statement, not proof'
  ]) expect(value).toContain(text)
}

async function fixture() {
  const f = await createMoteInputFixture()
  roots.push(f.root); closes.push(f.close)
  const configurationPath = join(f.root, 'configuration.json')
  // Both content owners (including the imported fixture's owner) use private Notes.
  const content = createHostContent({ configurationPath, spatial: f.spatial,
    storage: new AgentMuxNotesStorage(join(f.root, 'guide-notes-location.json'), join(f.root, 'guide-notes')) })
  const main = createHostMoteMainReader({ configurationPath, spatial: f.spatial, files: content.files! })
  const target = { spaceId: moteInputTestSource.spaceId, zoneId: moteInputTestSource.zoneId,
    expectedResource: { hostId: 'local', workspaceId: '__scratch__', workspacePath: join(f.root, 'scratch') } }
  return { ...f, configurationPath, content, main, target }
}

it('the original managed FutureIntent freezes one actionable sentence and the exact supervision source through the Host runtime', async () => {
  const f = await fixture()
  const originalFile = await readFile(f.motePath, 'utf8')
  await writeFile(f.motePath, serializeMoteQuickMode(originalFile, { conversation: {
    hostId: 'local', sessionId: 'primary', displayWorkspaceId: '__scratch__', groupId: 'group', tabId: 'tab-primary', regionId: 'region-primary'
  }, presence: { enabled: true, intervalMs: 60000 } }))
  const runtime = createGoalRuntime({ clients: f.coreClients, checkIn: async () => ({ known: false, reason: 'No check-in requested in this guidance-delivery fixture.' }) })
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.root, 'guide-loops.json')),
    async () => { throw Error('This delivery check must not send an automatic input') }, () => 100000,
    runtime.observeContinuousProgress, runtime)
  const presence = createHostMotePresence({ configurationPath: f.configurationPath, spatial: f.spatial, files: f.content.files!,
    main: f.main, schedules: manager, clients: f.coreClients })
  closes.push(async () => { presence.dispose(); await manager.stop() })
  presence.invalidate(f.target)
  await presence.start(); await manager.check(100000)
  const loops = manager.list()
  expect(loops).toHaveLength(1)
  const loop = loops[0]!
  expect(loop.status, JSON.stringify(presence.read(f.target))).toBe('active')
  const intent = await f.client.readAgentFuturePromptIntent('primary', loop.futureIntentId!)
  expect(intent).toMatchObject({ operationId: loop.creationOperationId, continuitySource: loop.managedSource, active: true })
  const { userContent, systemContext } = intent!.message
  expect(userContent).toContain('one useful authorized action')
  expect(userContent).not.toContain('\n')
  expect(systemContext).toContain(MOTE_SUPERVISION_GUIDANCE)
  expect(systemContext).toContain('space mote dialogue supervision read --help')
  expect(systemContext!.split('amux mote playbook team')).toHaveLength(2)
  const { hostId, workspaceId, workspacePath } = f.target.expectedResource
  expect(systemContext).toContain('Original Mote Space: ' + f.target.spaceId)
  expect(systemContext).toContain('Original Zone: ' + f.target.zoneId)
  expect(systemContext).toContain(`Original resource: Host ${hostId}, Workspace ${workspaceId}, directory ${workspacePath}`)
  expect(systemContext!.length + userContent.length).toBeLessThan(1000)
  expect(parseAgentMuxMessagePrefix(composeAgentPrompt(userContent, systemContext).text)).toMatchObject({ declaredTrigger: 'heartbeat', body: '\n\n' + userContent })
  const customBody = 'Mote main heartbeat. Keep my original reminder.\n<amux:continue />'
  const { schedule: custom } = await manager.call('schedule.create', { target: { hostId: loop.hostId, agentSessionId: loop.agentSessionId, providerId: loop.providerId, workspacePath: loop.workspacePath },
    everyMs: 60000, operationId: 'another-managed-calendar', prompt: customBody, managedSource: { sourceId: 'another-manager', revision: 'original' } })
  const customIntent = await f.client.readAgentFuturePromptIntent(loop.agentSessionId, custom.futureIntentId!)
  expect(customIntent!.message.userContent).toBe(customBody)
  expect(parseAgentMuxMessagePrefix(composeAgentPrompt(customBody, customIntent!.message.systemContext).text)).toMatchObject({ declaredTrigger: 'calendar', body: '\n\n' + customBody })
  expect(f.writes).toEqual([])
  if (process.env.MOTE_GUIDANCE_FACTS) await appendFile(process.env.MOTE_GUIDANCE_FACTS, JSON.stringify({ kind: 'future-intent', loopId: loop.loopId,
    futureIntentId: loop.futureIntentId, operationId: intent!.operationId, target: f.target, automaticWrites: f.writes.length,
    prompt: intent!.message.userContent, systemContext: intent!.message.systemContext }) + '\n')
})

it('the public Mote guide carries the follow-through into user-requested task reminders', async () => {
  const f = await fixture()
  const guide = await runSourceObjectCli(['mote', '--skill'], objectCliEnvironment(f.root))
  expect(guide.code, guide.stderr).toBe(0)
  expect(guide.stdout).toContain('amux mote playbook team')
  const team = await runSourceObjectCli(['mote', 'playbook', 'team'], objectCliEnvironment(f.root))
  expect(team.code, team.stderr).toBe(0)
  const procedure = agentMuxPlaybook('actions/mote-team').document
  concreteWorkGuidance(procedure)
  expect(JSON.parse(team.stdout).result.document).toBe(procedure)
  expect(guide.stdout).toContain('Check the smallest authorized record that could prove you wrong')
  expect(guide.stdout).toContain('Correct the relevant existing note or entry when future work changes')
  expect(guide.stdout).toContain('For work the user asks you to do later, include the outcome they need')
  expect(guide.stdout).toContain('improve the method and save useful memory once the task is done')
  expect(f.writes).toEqual([])
})

it('public logical Main input archives ordinary role guidance without changing the original human request', async () => {
  const f = await fixture()
  const dialogue = createHostMoteDialogue({ main: f.main, spatial: f.spatial, store: new MoteDialogueStore(join(f.root, 'guide-dialogue.sqlite')),
    clientForHost: host => { if (host !== 'local') throw Error('No remote owner in this private fixture'); return f.client } })
  const quick = new HostMoteQuickPreferences({ main: f.main, files: f.content.files!, recordMainSource: dialogue.recordMainSource,
    catalog: async () => spatialCatalog((await f.spatial.read())!.graph), executors: async () => [] })
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'guide-dialogue.sock'), coreClients: f.coreClients,
    moteDialogue: dialogue, moteQuickPreferences: quick })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const main = await f.main.readCurrentMoteMain(f.target)
  const request = { target: f.target, expectedRoleRevision: main.roleRevision!, input: { agentSessionId: 'primary', operationId: 'original-guidance-input',
    prompt: 'Continue the original bounded work.', expectedRun: { runId: 'run-primary' },
    admissionIntent: { kind: 'native-conversation' as const, source: { providerId: 'codex', nativeSessionId: 'primary-native' } }, execution: 'immediate' as const } }
  const submitted = await rpc.call('space.mote.dialogue.input.submit', request)
  const inspect = () => rpc.call('space.mote.dialogue.input.inspect', { target: f.target, operationId: request.input.operationId })
  await vi.waitFor(async () => {
    expect((await inspect()).record?.admission?.intent).toBeTruthy()
    expect(f.writes).toHaveLength(1)
  }, { timeout: 10000 })
  const inspected = await inspect()
  expect(inspected.route).toEqual(submitted.route)
  expect(inspected.route?.key).toEqual({ kind: 'prompt', agentSessionId: 'primary', expectedRun: { runId: 'run-primary' }, submissionId: request.input.operationId })
  expect(inspected.record).toMatchObject({ agentSessionId: 'primary', run: { runId: 'run-primary' } })
  expect(inspected.record?.admission?.intent?.message.userContent).toBe(request.input.prompt)
  const system = inspected.record!.admission!.intent!.message.systemContext!
  expect(system).toBe(MOTE_INPUT_GUIDANCE)
  expect(system).toContain('amux mote --skill')
  expect(system).not.toContain(MOTE_SUPERVISION_GUIDANCE)
  expect(system).not.toContain('## Continue the concrete work')
  expect(parseAgentMuxMessagePrefix(composeAgentPrompt(request.input.prompt, system).text)?.declaredTrigger).toBeUndefined()
  expect(f.writes).toHaveLength(1)
  if (process.env.MOTE_GUIDANCE_FACTS) await appendFile(process.env.MOTE_GUIDANCE_FACTS, JSON.stringify({ kind: 'public-main-input', key: inspected.route!.key,
    route: inspected.route, userContent: inspected.record!.admission!.intent!.message.userContent,
    systemContext: inspected.record!.admission!.intent!.message.systemContext, writes: f.writes.length }) + '\n')
})

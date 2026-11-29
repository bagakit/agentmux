import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { connectHostedAgentMux } from '@agentmux/core/hosted'
import { folderSpaceFacts } from '@agentmux/core/space-folder'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '@agentmux/core/spatial-layout'
import {
  PAIRED_HEARTBEAT_MS,
  pairedHeartbeatBytes,
  PAIRED_RUN_COUNT,
  PAIRED_TAB_COUNT,
  REPRESENTATIVE_WORKSPACE_COUNT,
  REPRESENTATIVE_BURST_BYTES,
  REPRESENTATIVE_HISTORY_BYTES,
  REPRESENTATIVE_RUN_COUNT,
  REPRESENTATIVE_TAB_COUNT
} from '../src/main/representative-resource-budget.ts'

export function checkResourceIsolation(isolation, userData, pid) {
  const home = join(userData, 'home')
  assert.deepEqual(isolation, { pid,
    paths: { home, appData: join(userData, 'appData'), userData, sessionData: join(userData, 'sessionData') },
    store: join(userData, 'agent-sessions.json'), config: join(userData, 'agentmux.config.json'),
    scratch: join(home, '.agentmux', 'scratch'), notes: join(home, '.agentmux', 'notes'),
    motes: join(home, '.agentmux', 'motes'), topics: join(home, '.agentmux', 'topics'), connectors: join(userData, 'connectors') })
}

// Each original PTY has real retained output, a bounded stream, and a typed-key echo.
// Sequence numbers make these normal scrollback lines with multiple distinct frames.
async function terminalProgram(directory) {
  const path = join(directory, 'terminal-workload.cjs')
  await writeFile(path, String.raw`
let line = 0
function emit(minimumBytes) {
  const lines = []
  let total = 0
  while (total < minimumBytes) {
    const row = String(++line).padStart(6, '0') + ' compiling example module with a retained status line\r\n'
    lines.push(row); total += row.length
  }
  process.stdout.write(lines.join(''))
}
process.stdin.setRawMode(true)
process.stdin.on('data', bytes => {
  for (const key of bytes.toString()) {
    if (!'wapr'.includes(key)) continue
    if (key === 'p') emit(${REPRESENTATIVE_BURST_BYTES})
    process.stdout.write('resource-probe-echo:' + key + '\r\n')
  }
})
emit(${REPRESENTATIVE_HISTORY_BYTES})
const timer = setInterval(() => emit(4096), 500)
setTimeout(() => { clearInterval(timer); process.exit(0) }, 150_000).unref()
`, { mode: 0o600 })
  return path
}

export function representativeDistribution(mode) {
  const share = (total, i) => Math.floor(total / REPRESENTATIVE_WORKSPACE_COUNT) + Number(i < total % REPRESENTATIVE_WORKSPACE_COUNT)
  return Array.from({ length: REPRESENTATIVE_WORKSPACE_COUNT }, (_, i) => ({
    tabs: share(mode ? PAIRED_TAB_COUNT : REPRESENTATIVE_TAB_COUNT, i),
    runs: share(mode ? PAIRED_RUN_COUNT : REPRESENTATIVE_RUN_COUNT, i)
  }))
}

// The first Run uses the Core CLI fixture's real hook, native record and handshake.
// Install the same bounded workload only after that protocol has established the Agent.
export async function preparePairedProgram(directory, environment) {
  const program = join(directory, 'resource-workload.cjs')
  const executable = join(directory, 'resource-agent')
  const agent = join(directory, 'resource-agent.mjs')
  const inputPath = join(directory, 'resource-input.jsonl')
  const fake = join(import.meta.dirname, '../../../packages/core/test/fixtures/fake-codex-cli.mjs')
  await writeFile(program, String.raw`
const { appendFileSync } = require('node:fs')
const primary = Boolean(process.env.AGENTMUX_AGENT_SESSION_ID)
const periodBytes = primary ? ${pairedHeartbeatBytes(0)} : Number(process.argv[2])
let line = 0, sequence = 0
function emit(bytes) {
  const lines = []
  while (bytes > 0) {
    const width = Math.min(64, bytes)
    lines.push((String(++line).padStart(8, '0') + ' compiling example module').padEnd(width - 2, '.').slice(0, width - 2) + '\r\n')
    bytes -= width
  }
  process.stdout.write(lines.join(''))
}
process.stdin.setRawMode(true)
require('node:child_process').execFileSync('/bin/stty', ['-opost'], {stdio:['inherit','ignore','ignore']})
process.stdin.on('data', chunk => {
  const key = chunk.toString()
  if (!primary || !['w','p','r'].includes(key)) return
  const receivedAt = Date.now()
  if (key === 'p') emit(${REPRESENTATIVE_BURST_BYTES})
  const marker = '\r\nresource-probe-echo:' + key + ':' + (++sequence) + '\r\n'
  const receipt = { key, sequence, receivedAt, pid: process.pid, agentSessionId: process.env.AGENTMUX_AGENT_SESSION_ID }
  process.stdout.write(marker, () => appendFileSync(${JSON.stringify(inputPath)}, JSON.stringify({...receipt, flushedAt: Date.now()}) + '\n', { mode: 0o600 }))
})
emit(${REPRESENTATIVE_HISTORY_BYTES})
setInterval(() => emit(periodBytes), ${PAIRED_HEARTBEAT_MS})
setTimeout(() => process.exit(1), 120 * 60 * 1000).unref()
`, { flag: 'wx', mode: 0o600 })
  await writeFile(agent, `import ${JSON.stringify(pathToFileURL(fake).href)}\nawait import(${JSON.stringify(pathToFileURL(program).href)})\n`, { flag: 'wx', mode: 0o600 })
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
  await writeFile(executable, `#!/bin/sh\nif [ "$1" = '--version' ]; then echo 'Private codex fixture 1'; exit 0; fi\nexec ${quote(process.execPath)} ${quote(agent)} "$@"\n`, { flag: 'wx', mode: 0o700 })
  const env = { CODEX_HOME: environment.CODEX_HOME, AGENTMUX_FAKE_READY_MODE: 'before',
    AGENTMUX_FAKE_NATIVE_RECORD: '1', AGENTMUX_FAKE_NATIVE_RECORD_DIRECTORY: join(environment.CODEX_HOME, 'sessions') }
  return { program, inputPath, executor: { label: 'Private Resource Agent', providerId: 'codex', command: executable, args: [], env, injectAgentMuxGuide: false } }
}

export async function seedRepresentativeWorkface({ rpc, storePath, directory, workspaces, fixturePath, mode, paired }) {
  if (workspaces.length !== REPRESENTATIVE_WORKSPACE_COUNT) throw new Error('Expected three distinct workspaces')
  const client = await connectHostedAgentMux({ rpc, expectedStorePath: storePath, connectOnDemand: true })
  try {
    const command = mode ? paired.program : await terminalProgram(directory)
    const graph = { spaces: [], zones: [], bindings: [], tabs: [], regions: [], layouts: {}, tabLayouts: {}, resources: {} }
    const tabs = [], runs = []
    const allocation = representativeDistribution(mode)
    async function confirmHistory(terminal) {
      let latestOutputBytes = 0
      const until = Date.now() + (terminal.agentSessionId ? 30_000 : 5_000)
      while (Date.now() < until) {
        const { run } = await client.runtimeSubject(terminal.agentSessionId ? { kind: 'agent-session', agentSessionId: terminal.agentSessionId }
          : { kind: 'terminal-run', runId: terminal.runId })
        if (!run || !run.pid || run.runId !== terminal.runId || run.pid !== terminal.pid || run.state !== 'running') throw new Error(`Fixture Run ${terminal.runId} changed identity before save.`)
        latestOutputBytes = run.latestOutputBytes
        if (run.latestOutputBytes >= REPRESENTATIVE_HISTORY_BYTES) {
          terminal.seededOutputBytes = run.latestOutputBytes
          return
        }
        await delay(100)
      }
      throw new Error(`Fixture Run ${terminal.runId} retained only ${latestOutputBytes} bytes.`)
    }
    for (const [workspaceIndex, workspace] of workspaces.entries()) {
      const { space, zone } = folderSpaceFacts(workspace)
      graph.spaces.push(space)
      graph.zones.push(zone)
      graph.bindings.push({ spaceId: space.spaceId, zoneId: zone.zoneId })
      graph.resources[`zone:${zone.zoneId}`] = { spaceId: space.spaceId, workspaceId: workspace.id, workspacePath: workspace.path }
      const groupId = `resource-group-${workspaceIndex}`
      const { tabs: count, runs: runsPerWorkspace } = allocation[workspaceIndex]
      const filesPath = join(workspace.path, 'modules')
      await mkdir(filesPath)
      const tabIds = []
      for (let index = 0; index < count; index++) {
        const id = `resource-tab-${workspaceIndex}-${index}`
        const regionId = `${id}-region`
        const terminal = index < runsPerWorkspace
        const agent = mode && !runs.length ? await client.createAgent({ createOperationId: randomUUID(),
          providerId: paired.executor.providerId, executorId: 'resource-agent', commandOverride: paired.executor.command,
          workspacePath: workspace.path, env: paired.executor.env, injectAgentMuxGuide: false, cols: 100, rows: 28 }) : null
        const run = agent ? (await client.runtimeSubject({ kind: 'agent-session', agentSessionId: agent.agentSessionId })).run :
          terminal ? await client.createTerminal({ workspacePath: workspace.path, command: process.execPath, args: mode ? [command, String(pairedHeartbeatBytes(runs.length))] : [command], cols: 100, rows: 28 }) : null
        if (agent && (!run || run.runId !== agent.run.runId)) throw new Error('Missing original Agent Run')
        if (run) runs.push({ runId: run.runId, pid: run.pid, workspaceId: workspace.id, regionId,
          ...(agent ? { agentSessionId: agent.agentSessionId } : {}) })
        if (agent) await confirmHistory(runs[0])
        const path = `modules/example-${index}.ts`
        if (!run) {
          const rules = Array.from({ length: 220 }, (_, row) => `export const rule${row} = { module: ${index}, row: ${row}, enabled: true }\n`)
          await writeFile(join(workspace.path, path), rules.join(''))
        }
        const region = { tabId: id, regionId, kind: agent ? 'agent' : run ? 'terminal' : 'file', agentSessionId: agent?.agentSessionId ?? null,
          runId: run?.runId ?? null, execution: run ? { hostId: workspace.hostId, cwd: workspace.path } : null,
          ...(run ? {} : { file: { workspaceId: workspace.id, path, zoneRelativePath: path } }) }
        graph.tabs.push({ tabId: id, workspaceId: workspace.id, zoneId: zone.zoneId, name: null, regionIds: [regionId] })
        graph.regions.push(region)
        graph.tabLayouts[id] = createWorkbenchViewLayout(regionId)
        graph.resources[`tab:${id}`] = { titleRegionId: regionId, space: { spaceId: space.spaceId, zoneId: zone.zoneId } }
        graph.resources[`region:${regionId}`] = agent ? { workspaceId: workspace.id, phase: 'attached',
          agentPresentation: { hostId: workspace.hostId, agentSessionId: agent.agentSessionId, sessionId: agent.agentSessionId } } :
          run ? { workspaceId: workspace.id, phase: 'attached', sessionId: run.runId } : { workspaceId: workspace.id, path }
        tabIds.push(id)
        tabs.push({ id, workspaceId: workspace.id, groupId, regionId })
      }
      graph.layouts[workspace.id] = createWorkspaceLayout(groupId, tabIds)
    }
    if (tabs.length !== (mode ? PAIRED_TAB_COUNT : REPRESENTATIVE_TAB_COUNT) ||
        runs.length !== (mode ? PAIRED_RUN_COUNT : REPRESENTATIVE_RUN_COUNT)) throw new Error('Representative fixture cardinality differs from its contract.')
    await Promise.all(runs.filter(run => !run.agentSessionId).map(confirmHistory))
    const { state } = await rpc.call('space.commit', { expectedRevision: 0, graph }, { signal: AbortSignal.timeout(15_000) })
    if (state.revision <= 0) throw new Error('Representative fixture durable layout was not confirmed.')
    const fixture = { revision: state.revision, tabs, runs, ...(mode ? { mode, draft: `Pending resource draft ${randomUUID()}` } : {}) }
    await writeFile(fixturePath, JSON.stringify(fixture) + '\n', { mode: 0o600, flag: 'wx' })
    return fixture
  } finally {
    await client.dispose()
  }
}

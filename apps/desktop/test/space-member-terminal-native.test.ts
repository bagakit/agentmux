import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxSpatialStateStore, connectAgentMuxRpc } from '@agentmux/core'
import { headlessFixture, until } from '../../../packages/core/test/helpers/headless-runtime-fixture'
import { connectMobileMember } from '../../mobile/src/conversation/mobile-member'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { spaceMemberTerminalSource } from '../src/renderer/src/lib/space-member-terminal'
import { spaceMountTransport } from './helpers/space-mount-fixture'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const release of cleanup.splice(0).reverse()) await release() })

it('reads, types and resizes the original member PTY through Desktop and Mobile', async () => {
  const scope = await headlessFixture({ ownerEntry: process.env.AGENTMUX_TEST_OWNER_ENTRY ?? resolve(import.meta.dirname, 'fixtures/space-member-runtime.mjs') })
  cleanup.push(() => scope.cleanup())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: scope.socketPath } })
  cleanup.push(() => rpc.dispose())
  const owner = await scope.client(), runtimeId = scope.owner.runtimeId
  const command = join(scope.root, 'member-echo')
  await writeFile(command, [
    '#!/usr/bin/env node', 'process.stdin.setRawMode(true)', 'process.stdout.write("ready\\n")',
    'process.stdin.on("data", bytes => process.stdout.write("echo:" + bytes.toString() + "\\n"))'
  ].join('\n'), { mode: 0o700 })
  const original = await owner.createAgent({ providerId: 'codex', executorId: 'member-echo', workspacePath: scope.root,
    commandOverride: command, injectAgentMuxGuide: false, createOperationId: 'create-native-member' })
  const sid = original.agentSessionId, run = original.run
  cleanup.push(() => owner.stopAgent(sid, run))
  const spatial = new AgentMuxSpatialStateStore(join(scope.env.AGENTMUX_STATE_DIRECTORY!, 'spatial.json'))
  const workspaceId = 'member-project'
  const workspace = await spatial.registerFolder({ id: workspaceId, path: scope.root, hostId: 'local', name: 'Member project' })
  const opened = await spatial.admitAgentOpen({ request: { schemaVersion: 5, requestId: 'open-native-member', operation: 'agent.open',
    content: { kind: 'new-agent', executorId: 'member-echo' }, destination: { spaceId: workspace.spaceId, zoneId: workspace.zoneId, newTab: true }, focus: false },
    agentSessionId: sid, execution: { hostId: 'local', runtimeId, executorRevision: 'echo', workspaceId, workspacePath: scope.root }, regionResource: {} })
  const target = { reference: { runtimeId, spaceId: workspace.spaceId }, regionId: opened.record.address.regionId, agentSessionId: sid, runtimeId,
    expectedRun: run, expectedAdmission: { kind: 'creation' as const, operationId: opened.record.requestId } }
  const carrier = { forwardRpc: rpc.call.bind(rpc), subscribeRpc: rpc.subscribe.bind(rpc) }
  const main = spaceMountTransport(cleanup, [{ id: 'member-host', carrier }], structuredClone(DEFAULT_CONFIG))
  const surface = await main.api.member({ hostId: 'member-host', target }, () => {})
  cleanup.push(() => surface.dispose())
  const snapshot = await surface.call('read', {}), desktop = spaceMemberTerminalSource(surface, target, () => () => {})
  const lease = await desktop.sessions.attach(snapshot.control, 0)
  const originalPid = (await owner.statusAgent(sid)).run.pid
  expect(originalPid).toBeGreaterThan(1)
  await desktop.sessions.write(snapshot.control, 'desktop-keyboard', 'user')
  await expect(desktop.sessions.resize(lease.attachmentId, 103, 31)).resolves.toEqual({ cols: 103, rows: 31 })
  await expect(owner.statusAgent(sid)).resolves.toMatchObject({ run: { runId: run.runId, pid: originalPid, cols: 103, rows: 31 } })
  const mobile = (await connectMobileMember(owner, { sourceRuntimeId: runtimeId, target })).client
  cleanup.push(() => mobile.dispose!())
  await expect(mobile.resizeAgent!('other-session', run, 104, 32)).rejects.toMatchObject({ code: 'SPACE_MEMBER_TARGET_MISMATCH' })
  await expect(mobile.resizeAgent!(sid, { runId: 'other-run' }, 104, 32)).rejects.toMatchObject({ code: 'SPACE_MEMBER_TARGET_MISMATCH' })
  await mobile.writeAgent!({ agentSessionId: sid, expectedRun: run, data: 'mobile-keyboard', source: 'user' })
  await expect(mobile.resizeAgent!(sid, run, 111, 35)).resolves.toMatchObject({ cols: 111, rows: 35 })
  const output = async () => Buffer.concat((await desktop.sessions.replay(lease.attachmentId, 0)).replay.map(event => event.dataBytes)).toString('utf8')
  const history = await until(output, text => text.includes('echo:desktop-keyboard') && text.includes('echo:mobile-keyboard'), 'original terminal echo')
  const final = (await owner.statusAgent(sid)).run
  expect(final).toMatchObject({ runId: run.runId, pid: originalPid, cols: 111, rows: 35 })
  await expect(owner.attachTerminal(run.runId)).rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
  await desktop.sessions.detach(lease.attachmentId)
  if (process.env.AGENTMUX_MEMBER_TERMINAL_RECEIPT) await writeFile(process.env.AGENTMUX_MEMBER_TERMINAL_RECEIPT, JSON.stringify({
    agentSessionId: sid, runId: run.runId, pid: final.pid, initialPid: originalPid, ownerPid: scope.owner.processId,
    nativePid: scope.nativeProcessId, desktopSize: [103, 31], mobileSize: [final.cols, final.rows], history
  }, null, 2) + '\n')
}, 60000)

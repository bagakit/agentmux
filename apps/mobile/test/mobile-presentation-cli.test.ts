// @vitest-environment node
import { expect, it } from 'vitest'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { readAgentPresentation } from '../../desktop/src/renderer/src/lib/mobile-presentation'

it('the actual CLI consumes the original App project grouping, state shapes and authoritative nameSource through the strict public service', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mobile-presentation-cli-'))
  const now = Date.now()
  const makeSession = (id: string, label: string) => ({ kind: 'agent', id, label, providerId: 'codex', executorId: 'original', hostId: 'local', workspacePath: root, processState: 'running', capabilities: {}, status: { state: 'running', source: 'run-process', observedAt: now }, control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: 'run-' + id } } })
  const state = { config: { workspaces: [{ id: 'project-original', hostId: 'local', path: root, name: 'Original Project', kind: 'folder' }], executors: {}, appearance: {} },
    sessions: [
      makeSession('original-session', 'Original Agent'),
      makeSession('derived-session', 'Codex · Original Project'),
      makeSession('unconfirmed-override', 'Codex · Original Project'),
      makeSession('prompt-session', 'Codex · Original Project'),
      makeSession('prompt-title-session', 'Codex · Original Project')
    ],
    timelines: {
      'prompt-session': { agentSessionId: 'prompt-session', revision: 1, items: [{ id: 'p1', agentSessionId: 'prompt-session', kind: 'user_message', source: 'captured', status: 'complete', title: 'Prompt', content: 'First prompt sentence for unnamed session', createdAt: 1, updatedAt: 1 }] }
    },
    sessionNameMetadata: {
      [JSON.stringify(['local', 'prompt-title-session'])]: { hostId: 'local', agentSessionId: 'prompt-title-session', promptTitle: 'Committed prompt head title' }
    },
    agentNames: { 'derived-session': '[AMUX] 自命名优化', 'unconfirmed-override': 'Unconfirmed Local Name' },
    nameLabels: {
      [JSON.stringify(['agent-session', 'derived-session'])]: { target: { kind: 'agent-session', id: 'derived-session' }, value: '[AMUX] 自命名优化', source: 'derived', nameRevision: 1, operationId: 'op-derived' }
    },
    scratchTopicSnapshots: {}, spaceObjectIcons: {}, spaceZoneBindings: {}, tabs: {} } as any
  const catalog = { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [], agentPresentation: readAgentPresentation(state) }
  let compiled: string | undefined
  const server = new AgentMuxControlServer({ execute: async request => ({ operation: request.operation, catalog } as never) }, join(root, 'rpc.sock'))
  try {
    const require = createRequire(resolve(import.meta.dirname, '../../desktop/package.json')), { build } = createRequire(require.resolve('vite'))('esbuild')
    await mkdir(resolve(import.meta.dirname, '../../../packages/core/.tmp'), { recursive: true })
    compiled = await mkdtemp(resolve(import.meta.dirname, '../../../packages/core/.tmp/mobile-cli-'))
    const cli = join(compiled, 'cli.mjs')
    await build({ absWorkingDir: resolve(import.meta.dirname, '../../..'), entryPoints: ['packages/core/src/agentmux.ts'], outfile: cli, bundle: true, packages: 'external', platform: 'node', target: 'node22', format: 'esm', logLevel: 'silent' })
    await server.start()
    const result = await promisify(execFile)(process.execPath, [cli, 'space', 'ls', '--presentation'], { env: { PATH: process.env.PATH, AGENTMUX_RPC_ENDPOINT: 'unix:' + server.path, AGENTMUX_RUNTIME_DIRECTORY: join(root, 'runtime'), AGENTMUX_STATE_DIRECTORY: join(root, 'state'), AGENTMUX_AGENT_SESSION_STORE: join(root, 'sessions.json') } })
    const receipt = JSON.parse(result.stdout)
    expect(receipt.ok).toBe(true)
    expect(receipt.result.catalog.agentPresentation).toEqual(catalog.agentPresentation)
    const byId = new Map<string, any>(receipt.result.catalog.agentPresentation.map((row: any) => [row.agentSessionId, row]))
    expect(byId.get('original-session')).toMatchObject({ projectGroup: { projectId: 'project-original' }, stateMark: 'unknown', nameSource: 'fallback' })
    expect(byId.get('derived-session')).toMatchObject({ name: '[AMUX] 自命名优化', nameSource: 'derived' })
    expect(byId.get('prompt-session')).toMatchObject({ nameSource: 'prompt' })
    expect(byId.get('prompt-title-session')).toMatchObject({ name: 'Committed prompt head title', nameSource: 'prompt' })
    expect(byId.get('unconfirmed-override')).toMatchObject({ name: 'Unconfirmed Local Name' })
    expect(Object.hasOwn(byId.get('unconfirmed-override'), 'nameSource')).toBe(false)
  } finally { await server.stop(); await rm(root, { recursive: true, force: true }); if (compiled) await rm(compiled, { recursive: true, force: true }) }
}, 30_000)

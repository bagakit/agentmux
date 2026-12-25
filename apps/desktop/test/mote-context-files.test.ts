import { parseAgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import { composeAgentLaunchPrompt } from '@agentmux/core/agent-outbound-message'
import { preparedContext } from './helpers/prepared-topic-context'
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
const { fixtureCivil: _hygiene_fixtureCivil } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
const { build } = createRequire(resolve('packages/core/package.json'))('esbuild')
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { ScratchTopics } from '../src/main/scratch-topics'
import { SCRATCH_WORKSPACE_ID, SCRATCH_TOPIC_WIKI_PATH, SCRATCH_TOPIC_WIKI_STATE_PATH, DEFAULT_MOTE_AGENT_INSTRUCTIONS, DEFAULT_TOPIC_AGENT_INSTRUCTIONS, DEFAULT_MOTE_MEMORY } from '@agentmux/host/mote-model'
import { getAmuxProtocolTemplate } from '@agentmux/core/amux-protocol'
import { goalRoleGuidanceContract } from '@agentmux/core/goal-role-guidance'
import { AGENT_LAUNCH_CONTEXT_BUDGET_BYTES } from '@agentmux/core/agent-prompt-budget'
import type { WorkspaceRecord } from '../src/shared/contracts'

vi.mock('electron', () => ({ nativeImage: {}, app: { getPath: () => _hygiene_fixturePath("not-used-by-this-test") } }))
const readFault = vi.hoisted(() => ({ grow: false, soulReads: 0 }))
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args)
    if (String(args[0]).endsWith('/SOUL.md') && !(Number(args[1]) & actual.constants.O_CREAT)) readFault.soulReads++
    if (String(args[0]).endsWith('/AGENTS.md')) {
      const read = handle.read.bind(handle)
      handle.read = (async (...values: any[]) => {
        const result = await (read as any)(...values)
        if (readFault.grow) { readFault.grow = false; await actual.appendFile(args[0], 'Concurrent original edit.\n') }
        return result
      }) as typeof handle.read
    }
    return handle
  } }
})
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true, maxRetries: 3 }))) })
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-context-'))); roots.push(root)
  const path = join(root, 'scratch'); await mkdir(path)
  const workspace: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path, kind: 'folder' }
  return { root, workspace, owner: new ScratchTopics() }
}

function expectMemoryNavigation(context: string, directory: string, original: string) {
  const version = createHash('sha256').update(original).digest('hex').slice(0, 16)
  expect(context.split('Original MEMORY.md ')).toHaveLength(2)
  expect(context).toContain(`Original MEMORY.md omitted. Navigation only (version ${version}).`)
  expect(context).toContain(join(directory, 'MEMORY.md'))
  expect(context).not.toContain(original)
}

it.each(['blank', 'single-memory', 'large-map', 'combined', 'escaped', 'personality-wiki'] as const)(
  'launches the original short question through final Core budget with %s sources', async mode => {
  const { injectedContextCore } = await import('./helpers/injected-context-core')
  const { RuntimeController } = await import('../src/main/runtime-controller')
  const { DEFAULT_CONFIG } = await import('../src/main/config-store')
  const h = await fixture(), mote = await h.owner.ensureMote(h.workspace, 'launcher:budget-' + mode)
  const directory = mote.physicalDirectoryPath!
  const edits: Record<string, string> = mode === 'single-memory' ? { 'MEMORY.md': 'm'.repeat(AGENT_LAUNCH_CONTEXT_BUDGET_BYTES) }
    : mode === 'large-map' ? { 'MEMORY.md': '- [A](refs/current.md)\n' + '- [Archived](refs/old.md)\n'.repeat(3000) }
    : mode === 'combined' ? { 'AGENTS.md': '甲'.repeat(11000), 'MEMORY.md': '乙'.repeat(11000) }
    : mode === 'escaped' ? { 'MEMORY.md': '<&>'.repeat(6000) }
    : mode === 'personality-wiki' ? { 'SOUL.md': '# SOUL\n' + '甲<&>'.repeat(15000), '.agentmux/topic-wiki.md': '乙<&>'.repeat(15000) } : {}
  for (const [path, content] of Object.entries(edits)) await writeFile(join(directory, path), content)
  const paths = ['AGENTS.md', 'MEMORY.md', 'SOUL.md', 'BEHAVIOR.md', '.agentmux/topic-wiki.md']
  const originals = await Promise.all(paths.map(path => readFile(join(directory, path))))
  const coreRoot = join(h.root, 'private-core'); await mkdir(coreRoot)
  const f = await injectedContextCore(coreRoot)
  const runtime = new RuntimeController(f.store, async () => { throw new Error('Unrelated Host must not be connected') })
  const config = { ...structuredClone(DEFAULT_CONFIG), workspaces: [h.workspace], executors: {
    fixture: { providerId: 'claude' as const, label: 'Private fixture', command: 'private-fixture', args: [], env: {}, injectAgentMuxGuide: true } } }
  runtime.commit({ hosts: [{ id: 'local', config: config.hosts.find(host => host.id === 'local')!, client: f.core,
    executionHost: { kind: 'local', dispose: vi.fn() } as never }], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  const create = vi.spyOn(f.core, 'createAgentWithDelivery')
  const user = '  继续我的原问题 <原文> &amp;\r\n保留空白。  \n'
  try {
    const result = await runtime.launchAgent({ hostId: 'local', executorId: 'fixture', workspacePath: h.workspace.path,
      agentSessionId: 'budget-session', scratchTopicId: mote.id, createOperationId: 'budget-create', prompt: user }, config)
    const timeline = await f.core.sessionTimeline(result.created.agentSessionId)
    const system = timeline.items.filter(item => item.kind === 'system_message').map(item => item.content).join('\n\n')
    expect(system).toContain('AgentMux runtime guide:')
    expect(system).toContain('Your persistent Mote identity is ' + mote.id)
    expect(system).toContain('mote --skill')
    expect(timeline.items.filter(item => item.kind === 'user_message').map(item => item.content)).toEqual([user])
    const wire = (f.start.mock.calls[0]![0] as unknown as { args: string[] }).args.find(arg => arg.startsWith('<amux>'))!
    expect(Buffer.byteLength(wire)).toBeLessThanOrEqual(AGENT_LAUNCH_CONTEXT_BUDGET_BYTES)
    const parsed = parseAgentMuxMessagePrefix(wire)
    expect(parsed?.declaredHumanMessageId).toBeTruthy()
    expect(parsed?.body).toBe(user)
    const memory = edits['MEMORY.md'] ?? DEFAULT_MOTE_MEMORY
    expectMemoryNavigation(system, directory, memory)
    expectMemoryNavigation(wire, directory, memory)
    if (mode === 'blank') {
      expect(system).toContain(DEFAULT_MOTE_AGENT_INSTRUCTIONS)
      expect(system).not.toContain('## Confirmed knowledge')
      expect(system).not.toContain('final message budget')
    } else if (mode === 'personality-wiki') {
      for (const path of ['SOUL.md', '.agentmux/topic-wiki.md']) {
        expect(system).toContain('Original ' + path + ' was not loaded into this new Session')
        expect(system).toContain(join(directory, path))
        expect(system).not.toContain(edits[path])
      }
    } else if (mode === 'large-map') {
      expect(system).toContain('refs/current.md')
      expect(system.split('refs/old.md')).toHaveLength(2)
      expect(system).not.toContain('Archived')
    } else {
      expect(system).not.toContain(memory.slice(0, 24))
      if (mode === 'combined') expect(system).toContain(edits['AGENTS.md'])
    }
    for (const [index, path] of paths.entries()) expect(await readFile(join(directory, path))).toEqual(originals[index])
    const originalIntent = create.mock.calls[0]![0]
    const fresh = await f.make()
    const retry = await fresh.core.createAgentWithDelivery(originalIntent)
    expect(retry.session.run).toEqual(result.created.run)
    expect(f.start).toHaveBeenCalledTimes(1)
    for (const optionalContext of [
      originalIntent.optionalContext!.map((part, index) => index ? part : { ...part, text: part.text + 'changed' }),
      originalIntent.optionalContext!.map((part, index) => index ? part : { ...part, omittedText: part.omittedText + 'changed' }),
      [...originalIntent.optionalContext!].reverse()
    ]) await expect(fresh.core.createAgentWithDelivery({ ...originalIntent, optionalContext })).rejects.toMatchObject({ code: 'AGENT_FORK_OPERATION_CONFLICT' })
    expect(f.start).toHaveBeenCalledTimes(1); expect(f.stop).not.toHaveBeenCalled()
  } finally { await runtime.dispose(); await f.dispose(); vi.unstubAllEnvs() }
})

it('creates distinct short Topic and Mote entry points and delivers them even when Wiki injection is disabled', async () => {
  const h = await fixture()
  for (const mote of [false, true]) {
    const topic = await h.owner.ensure(h.workspace, 'launcher:entry-' + mote, undefined, mote)
    const expected = mote ? DEFAULT_MOTE_AGENT_INSTRUCTIONS : DEFAULT_TOPIC_AGENT_INSTRUCTIONS
    expect(await readFile(join(topic.physicalDirectoryPath!, 'AGENTS.md'), 'utf8')).toBe(expected)
    await h.owner.setWikiEnabled(h.workspace, topic.id, false)
    const prepared = await h.owner.prepareAgent(h.workspace, topic.id, { providerId: 'codex', sessionId: 'new-' + mote })
    expect(preparedContext(prepared)).toContain(expected)
    if (mote) {
      expect(preparedContext(prepared).split('mote --skill')).toHaveLength(2)
      expect(expected).toContain('"$AGENTMUX_CLI" --skill')
      expect(expected).toContain('[MEMORY.md](./MEMORY.md)')
    }
    expect(preparedContext(prepared)).toMatch(/Original AGENTS.md \(version [0-9a-f]{16}; loaded for this new Session only\)/)
    expect(preparedContext(prepared)).toContain('Topic Wiki injection is disabled')
    expect(prepared.prompt).toContain('Inspect .agents/ to discover collaborators.')
    const resource = getAmuxProtocolTemplate('topic-context', mote ? 'mote-resource' : 'topic-resource')
    const other = getAmuxProtocolTemplate('topic-context', mote ? 'topic-resource' : 'mote-resource')
    expect(prepared.prompt).toContain(resource)
    expect(prepared.prompt).not.toContain(other)
    if (!mote) expect(preparedContext(prepared)).not.toContain('## Remember usefully')
  }
})

it('keeps custom entry, personality, behavior, settings and evidence byte-for-byte after repeated ensure', async () => {
  const h = await fixture(), topic = await h.owner.ensureMote(h.workspace, 'launcher:custom-entry')
  const files = { 'AGENTS.md': '# My guide\r\n\r\nPreserve my exact custom rule.\r\n', 'SOUL.md': '# My SOUL\nCustom identity.\n',
    'BEHAVIOR.md': '# Original preferences\n', 'MOTE.md': '# Original settings\n', 'MEMORY.md': '# Custom memory\r\nKeep my source and organization.\r\n', 'outcome/result.md': '# Original result\n' }
  for (const [path, bytes] of Object.entries(files)) await writeFile(join(topic.physicalDirectoryPath!, path), bytes)
  const fresh = new ScratchTopics()
  await fresh.ensureMote(h.workspace, topic.id); await fresh.ensureMote(h.workspace, topic.id)
  const prepared = await fresh.prepareAgent(h.workspace, topic.id, { providerId: 'claude', sessionId: 'custom-entry-new' })
  expect(preparedContext(prepared)).toContain(files['AGENTS.md']); expect(preparedContext(prepared)).toContain(files['SOUL.md'])
  expectMemoryNavigation(preparedContext(prepared), topic.physicalDirectoryPath!, files['MEMORY.md'])
  expect(preparedContext(prepared)).not.toContain('Keep my source and organization.')
  for (const [path, bytes] of Object.entries(files)) expect(await readFile(join(topic.physicalDirectoryPath!, path), 'utf8')).toBe(bytes)
})

it('prepares an old non-primary Mote with missing AGENTS from its original kind, not the default ensure flag', async () => {
  const h = await fixture(), mote = await h.owner.ensureMote(h.workspace, 'launcher:old-mote-without-entry')
  await rm(join(mote.physicalDirectoryPath!, 'AGENTS.md'))
  const prepared = await new ScratchTopics().prepareAgent(h.workspace, mote.id, { providerId: 'codex', sessionId: 'old-new' })
  expect(prepared.snapshot.kind).toBe('mote')
  expect(preparedContext(prepared)).toContain(DEFAULT_MOTE_AGENT_INSTRUCTIONS)
  expect(preparedContext(prepared)).not.toContain('This is a shared Topic, not a persistent Mote persona.')
})

it('does not guess Topic instructions when the original object kind is unknown', async () => {
  const h = await fixture(), mote = await h.owner.ensureMote(h.workspace, 'launcher:unknown-kind')
  await rm(join(mote.physicalDirectoryPath!, 'AGENTS.md')); await rm(join(mote.physicalDirectoryPath!, 'SOUL.md'))
  const outside = join(h.root, 'outside-soul'); await writeFile(outside, '# foreign'); await symlink(outside, join(mote.physicalDirectoryPath!, 'SOUL.md'))
  const prepared = await h.owner.prepareAgent(h.workspace, mote.id, { providerId: 'codex', sessionId: 'unknown-kind-new' })
  expect(prepared.snapshot.kind).toBeUndefined()
  expect(prepared.prompt).toContain('Inspect .agents/ to discover collaborators.')
  expect(prepared.prompt).not.toContain(getAmuxProtocolTemplate('topic-context', 'topic-resource'))
  expect(prepared.prompt).not.toContain(getAmuxProtocolTemplate('topic-context', 'mote-resource'))
  expect(preparedContext(prepared)).toContain('Original AGENTS.md was not loaded:')
  expect(preparedContext(prepared)).not.toContain(DEFAULT_TOPIC_AGENT_INSTRUCTIONS)
  expect(preparedContext(prepared)).not.toContain('"$AGENTMUX_CLI" topic --skill')
  expect(preparedContext(prepared)).not.toContain('"$AGENTMUX_CLI" mote --skill')
})

it('reports a concurrent context edit as unloaded and preserves the actual later bytes', async () => {
  const h = await fixture(), mote = await h.owner.ensureMote(h.workspace, 'launcher:read-drift')
  readFault.grow = true
  const prepared = await h.owner.prepareAgent(h.workspace, mote.id, { providerId: 'codex', sessionId: 'drift-new' })
  expect(readFault.grow).toBe(false)
  expect(preparedContext(prepared)).toContain('The original context file changed during reading')
  expect(preparedContext(prepared)).not.toContain(DEFAULT_MOTE_AGENT_INSTRUCTIONS)
  expect(await readFile(join(mote.physicalDirectoryPath!, 'AGENTS.md'), 'utf8')).toContain('Concurrent original edit.')
})

it.each(['topic', 'mote'] as const)('keeps the $0 platform entry when final overhead omits the exact 64 KiB original AGENTS', async kind => {
  const h = await fixture(), topic = await h.owner.ensure(h.workspace, 'launcher:boundary-entry-' + kind, undefined, kind === 'mote')
  const content = 'x'.repeat(65535) + '\n'; await writeFile(join(topic.physicalDirectoryPath!, 'AGENTS.md'), content)
  const prepared = await h.owner.prepareAgent(h.workspace, topic.id, { providerId: 'codex', sessionId: 'boundary-new' })
  expect(preparedContext(prepared)).not.toContain(content)
  expect(preparedContext(prepared)).toContain('Original AGENTS.md was not loaded into this new Session because the complete context exceeds the final message budget.')
  expect(preparedContext(prepared)).toContain(join(topic.physicalDirectoryPath!, 'AGENTS.md'))
  expect(preparedContext(prepared)).toContain('"$AGENTMUX_CLI" ' + kind + ' --skill')
  expect(await readFile(join(topic.physicalDirectoryPath!, 'AGENTS.md'), 'utf8')).toBe(content)
})

it.each([
  { kind: 'topic', custom: false }, { kind: 'topic', custom: true },
  { kind: 'mote', custom: false }, { kind: 'mote', custom: true }
] as const)('delivers current $kind methods with custom=$custom through real RuntimeController and Core, preserving originals', async ({ kind, custom }) => {
  const { injectedContextCore } = await import('./helpers/injected-context-core')
  const { RuntimeController } = await import('../src/main/runtime-controller')
  const { DEFAULT_CONFIG } = await import('../src/main/config-store')
  const h = await fixture(), topic = await h.owner.ensure(h.workspace, 'launcher:actual-context-consumer', undefined, kind === 'mote')
  const text = custom ? '# Actual guide\r\nKeep the source distinction and my existing organization.\r\n'
    : await readFile(join(topic.physicalDirectoryPath!, 'AGENTS.md'), 'utf8')
  const memory = ("# Memory\nConfirmed scoped choice, source original fixture, " + _hygiene_fixtureCivil(10, 12) + ".\n")
  const originalResult = '# Existing result\r\nOriginal scope and source stay here.\r\n'
  await writeFile(join(topic.physicalDirectoryPath!, 'outcome/retained.md'), originalResult)
  if (kind === 'mote') await writeFile(join(topic.physicalDirectoryPath!, 'MEMORY.md'), memory)
  if (custom) {
    await writeFile(join(topic.physicalDirectoryPath!, 'AGENTS.md'), text)
    await h.owner.setWikiEnabled(h.workspace, topic.id, false)
  }
  else {
    // The default file is a discoverable entry, while the full contract stays with the Goal owner.
    // Compare against the independent canonical module, not a second copy of the entry's prose.
    expect(text).not.toContain(goalRoleGuidanceContract())
    expect(text).not.toContain('## Executor responsibilities')
    expect(text).not.toContain('## Management responsibilities')
    // The standalone Mote file points at discovery. The launch below supplies its exact module.
    expect(text).toContain(kind === 'mote' ? '"$AGENTMUX_CLI" --skill' : '"$AGENTMUX_CLI" topic --skill')
  }
  const originalTopic = await readFile(join(topic.physicalDirectoryPath!, 'topic.md'))
  const originalWiki = await readFile(join(topic.physicalDirectoryPath!, '.agentmux/topic-wiki.md'))
  const originalSoul = kind === 'mote' ? await readFile(join(topic.physicalDirectoryPath!, 'SOUL.md')) : null
  const coreRoot = join(h.root, 'private-core'); await mkdir(coreRoot)
  const f = await injectedContextCore(coreRoot)
  const runtime = new RuntimeController(f.store, async () => { throw new Error('Unrelated Host connection must not be created') })
  const config = { ...structuredClone(DEFAULT_CONFIG), workspaces: [h.workspace], executors: {
    fixture: { providerId: 'claude' as const, label: 'Private fixture', command: 'private-fixture', args: [], env: {}, injectAgentMuxGuide: false } } }
  runtime.commit({ hosts: [{ id: 'local', config: config.hosts.find(host => host.id === 'local')!, client: f.core,
    executionHost: { kind: 'local', dispose: vi.fn() } as never }], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  const create = vi.spyOn(f.core, 'createAgentWithDelivery')
  const userInput = '  比较当前决定与更正。 <original> & &amp;\r\nKeep my exact request.  \n'
  try {
    const result = await runtime.launchAgent({ hostId: 'local', executorId: 'fixture', workspacePath: h.workspace.path,
      agentSessionId: 'actual-context-session', scratchTopicId: topic.id, createOperationId: 'actual-context-create', prompt: userInput }, config)
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]![0]).toMatchObject({ prompt: userInput, workspacePath: topic.physicalDirectoryPath })
    expect(create.mock.calls[0]![0].optionalContext?.some(part => part.text.includes(text))).toBe(true)
    const saved = f.core.agentSession(result.created.agentSessionId)
    const timeline = await f.core.sessionTimeline(result.created.agentSessionId)
    const system = timeline.items.filter(item => item.kind === 'system_message').map(item => item.content).join('\n\n')
    expect(system).toContain(text)
    expect(system).toContain('"$AGENTMUX_CLI" ' + kind + ' --skill')
    if (kind === 'topic') expect(system).toMatch(/confirmed[\s\S]*decision[\s\S]*correction[\s\S]*result/i)
    if (kind === 'topic') expect(system).toMatch(/maintain|update/i)
    if (kind === 'mote') {
      const authority = 'Current user instructions, authorization, actual capabilities and authoritative Runtime, permission, Project, Goal, Session and Run facts take precedence over defaults, saved context and history.'
      expect(system.split(authority)).toHaveLength(2)
      expect(system).not.toContain('Current user instructions, authorization, actual capabilities and authoritative Runtime, permission, Session, Project and Run facts take precedence over saved context.')
      expect(system).toContain('This identity is independent of the current execution Session and selected Folder or Topic.')
      expect(system).toContain('Saved context, when included, applies only to this new Session. Recovery retains the Session\'s existing context; editing the file does not hot-update a running Session.')
      expectMemoryNavigation(system, topic.physicalDirectoryPath!, memory)
      expect(system).not.toContain('Confirmed scoped choice')
      expect(system).toContain('Capture confirmed decisions, preferences, corrections and withdrawals in their actual scope')
      expect(system).toContain('Use the current original and any later decisions. Skip withdrawn methods. Hold conflicts.')
      if (!custom) expect(system.split('mote --skill')).toHaveLength(2)
      expect(system).not.toContain('"$AGENTMUX_CLI" topic --skill')
    } else {
      expect(system).not.toContain('Knowledge for Mote')
      expect(system).not.toContain('"$AGENTMUX_CLI" mote --skill')
    }
    if (custom) {
      expect(system).toContain('Topic Wiki injection is disabled')
      expect(system).not.toContain('## Routing')
    }
    // Detailed methods stay in the public module rather than repeating an entire handbook at launch.
    expect(system).not.toContain('## Remember at useful moments')
    expect(timeline.items.filter(item => item.kind === 'user_message').map(item => item.content)).toEqual([userInput])
    expect(saved.workspacePath).toBe(topic.physicalDirectoryPath)
    expect(await readFile(join(topic.physicalDirectoryPath!, 'AGENTS.md'), 'utf8')).toBe(text)
    expect(await readFile(join(topic.physicalDirectoryPath!, 'topic.md'))).toEqual(originalTopic)
    expect(await readFile(join(topic.physicalDirectoryPath!, '.agentmux/topic-wiki.md'))).toEqual(originalWiki)
    expect(await readFile(join(topic.physicalDirectoryPath!, 'outcome/retained.md'), 'utf8')).toBe(originalResult)
    if (kind === 'mote') {
      expect(await readFile(join(topic.physicalDirectoryPath!, 'SOUL.md'))).toEqual(originalSoul)
      expect(await readFile(join(topic.physicalDirectoryPath!, 'MEMORY.md'), 'utf8')).toBe(memory)
    } else expect(await readFile(join(topic.physicalDirectoryPath!, 'MEMORY.md')).catch(error => error.code)).toBe('ENOENT')
    expect(f.start).toHaveBeenCalledTimes(1); expect(f.stop).not.toHaveBeenCalled()
  } finally { await runtime.dispose(); await f.dispose(); vi.unstubAllEnvs() }
})

it.each(['symlink', 'oversized', 'invalid-utf8', 'directory'] as const)('keeps new-session input available with explicit unloaded AGENTS: %s', async kind => {
  const h = await fixture(), topic = await h.owner.ensureMote(h.workspace, 'launcher:bad-entry-' + kind)
  const file = join(topic.physicalDirectoryPath!, 'AGENTS.md'); await rm(file)
  if (kind === 'symlink') { const outside = join(h.root, 'outside.md'); await writeFile(outside, 'FOREIGN PRIVATE CONTEXT'); await symlink(outside, file) }
  else if (kind === 'directory') await mkdir(file)
  else await writeFile(file, kind === 'oversized' ? 'x'.repeat(1024 * 1024 + 1) : Buffer.from([0xc3, 0x28]))
  const prepared = await h.owner.prepareAgent(h.workspace, topic.id, { providerId: 'codex', sessionId: 'bad-new-' + kind })
  expect(preparedContext(prepared)).toContain('Original AGENTS.md was not loaded:')
  expect(preparedContext(prepared)).toContain(`Read the original file at ${file} when you need its contents.`)
  expect(preparedContext(prepared)).not.toContain('FOREIGN PRIVATE CONTEXT')
  expect(prepared.absolutePath).toBe(topic.physicalDirectoryPath)
})

it('uses the current exact Mote guide without crossing Mote homes or rewriting a previous prepared context', async () => {
  const h = await fixture(), a = await h.owner.ensureMote(h.workspace, 'launcher:guide-a'), b = await h.owner.ensureMote(h.workspace, 'launcher:guide-b')
  await writeFile(join(a.physicalDirectoryPath!, 'AGENTS.md'), '# Guide A\nExact original knowledge A.\n')
  await writeFile(join(b.physicalDirectoryPath!, 'AGENTS.md'), '# Guide B\nForeign knowledge B.\n')
  const first = await h.owner.prepareAgent(h.workspace, a.id, { providerId: 'codex', sessionId: 'first' })
  await writeFile(join(a.physicalDirectoryPath!, 'AGENTS.md'), '# Guide A updated\nCorrected knowledge A.\n')
  const second = await new ScratchTopics().prepareAgent(h.workspace, a.id, { providerId: 'claude', sessionId: 'second' })
  expect(preparedContext(first)).toContain('Exact original knowledge A.'); expect(preparedContext(first)).not.toContain('Corrected knowledge A.')
  expect(preparedContext(second)).toContain('Corrected knowledge A.'); expect(preparedContext(second)).not.toContain('Exact original knowledge A.')
  expect(preparedContext(first) + preparedContext(second)).not.toContain('Foreign knowledge B.')
})


it('supplements only missing Mote memory including old non-primary Motes, without creating Topic memory', async () => {
  const h = await fixture(), a = await h.owner.ensureMote(h.workspace, 'launcher:old-memory'), topic = await h.owner.ensure(h.workspace, 'launcher:ordinary-context')
  expect(await readFile(join(a.physicalDirectoryPath!, 'MEMORY.md'), 'utf8')).toBe(DEFAULT_MOTE_MEMORY)
  expect(await readFile(join(topic.physicalDirectoryPath!, 'MEMORY.md')).catch(error => error.code)).toBe('ENOENT')
  await writeFile(join(topic.physicalDirectoryPath!, 'MEMORY.md'), 'A Topic file is not Mote recall.')
  const ordinary = await h.owner.prepareAgent(h.workspace, topic.id, {providerId:'codex',sessionId:'ordinary-new'})
  expect(preparedContext(ordinary)).not.toContain('A Topic file is not Mote recall.')
  expect(preparedContext(ordinary)).not.toContain('Original MEMORY.md')
  await rm(join(a.physicalDirectoryPath!, 'MEMORY.md'))
  const fresh = await new ScratchTopics().prepareAgent(h.workspace, a.id, {providerId:'codex',sessionId:'old-memory-new'})
  expect(await readFile(join(a.physicalDirectoryPath!, 'MEMORY.md'), 'utf8')).toBe(DEFAULT_MOTE_MEMORY)
  expectMemoryNavigation(preparedContext(fresh), a.physicalDirectoryPath!, DEFAULT_MOTE_MEMORY)
  expect(preparedContext(fresh)).toContain('Knowledge for Mote ' + a.id)
})

it('freezes only current memory navigation and keeps other Motes and withdrawn paths isolated', async () => {
  const h = await fixture(), a = await h.owner.ensureMote(h.workspace, 'launcher:memory-a'), b = await h.owner.ensureMote(h.workspace, 'launcher:memory-b')
  const file = join(a.physicalDirectoryPath!, 'MEMORY.md')
  const original = '# Memory A\nWithdraw this exact knowledge. [Before](refs/before.md)\n'
  const correction = '# Memory A\nCorrection: use the current confirmed choice. Source: user correction. [After](refs/after.md)\n'
  const withdrawal = '# Memory A\nWithdrawn source: memory-first. No recall text.\n'
  await writeFile(file, original)
  await writeFile(join(b.physicalDirectoryPath!, 'MEMORY.md'), '# Memory B\nFOREIGN MOTE MEMORY [Other](refs/other.md)\n')
  const first = await h.owner.prepareAgent(h.workspace, a.id, {providerId:'codex',sessionId:'memory-first'})
  await writeFile(file, correction)
  const corrected = await new ScratchTopics().prepareAgent(h.workspace, a.id, {providerId:'claude',sessionId:'memory-corrected'})
  await writeFile(file, withdrawal)
  const withdrawn = await h.owner.prepareAgent(h.workspace, a.id, {providerId:'codex',sessionId:'memory-withdrawn'})
  for (const [prepared, body, paths] of [[first, original, ['refs/before.md']], [corrected, correction, ['refs/after.md']], [withdrawn, withdrawal, []]] as const) {
    const context = preparedContext(prepared)
    expectMemoryNavigation(context, a.physicalDirectoryPath!, body)
    expect(context.match(/refs\/(?:before|after|other)\.md/g) ?? []).toEqual(paths)
    expect(context).not.toContain(b.physicalDirectoryPath)
    expect(context).not.toMatch(/# Memory A|Withdraw this exact knowledge|Correction: use the current confirmed choice|Withdrawn source: memory-first|FOREIGN MOTE MEMORY/)
  }
})

it.each(['symlink', 'oversized', 'invalid-utf8', 'directory'] as const)('keeps original input available when memory cannot be loaded: %s', async kind => {
  const h = await fixture(), mote = await h.owner.ensureMote(h.workspace, 'launcher:bad-memory-' + kind)
  const file = join(mote.physicalDirectoryPath!, 'MEMORY.md'); await rm(file)
  if (kind === 'symlink') { const outside = join(h.root, 'foreign-memory'); await writeFile(outside, 'FOREIGN MEMORY SECRET'); await symlink(outside, file) }
  else if (kind === 'directory') await mkdir(file)
  else await writeFile(file, kind === 'oversized' ? 'x'.repeat(1024 * 1024 + 1) : Buffer.from([0xc3, 0x28]))
  const prepared = await h.owner.prepareAgent(h.workspace, mote.id, {providerId:'codex',sessionId:'bad-memory-new-' + kind})
  expect(preparedContext(prepared)).toContain('Original MEMORY.md was not loaded:')
  expect(preparedContext(prepared)).not.toContain('FOREIGN MEMORY SECRET')
  expect(preparedContext(prepared)).toContain(DEFAULT_MOTE_AGENT_INSTRUCTIONS)
  expect(prepared.absolutePath).toBe(mote.physicalDirectoryPath)
})

it('keeps original memory available across actual private client process restarts', async () => {
  const { execFile } = await import('node:child_process'), { promisify } = await import('node:util')
  const h = await fixture(), mote = await h.owner.ensureMote(h.workspace, 'launcher:process-memory')
  const output = resolve('apps/desktop/.tmp/mote-memory/new-session-child.mjs'), stub = resolve('.tmp/mote-memory/electron-stub.mjs')
  await mkdir(resolve('apps/desktop/.tmp/mote-memory'), {recursive:true}); await mkdir(resolve('.tmp/mote-memory'), {recursive:true}); await writeFile(stub, 'export const nativeImage = {};')
  await build({stdin:{contents:`import {ScratchTopics} from './apps/desktop/src/main/scratch-topics.ts'; import {preparedContext} from './apps/desktop/test/helpers/prepared-topic-context.ts';
    const input=JSON.parse(process.argv[2]);const prepared=await new ScratchTopics().prepareAgent(input.workspace,input.id,{providerId:'codex',sessionId:input.sessionId});console.log(JSON.stringify({pid:process.pid,prompt:preparedContext(prepared)}));`,resolveDir:process.cwd(),loader:'ts'},
    outfile:output,platform:'node',format:'esm',bundle:true,packages:'external',alias:{electron:stub},logLevel:'silent'})
  const run = promisify(execFile), memory = join(mote.physicalDirectoryPath!, 'MEMORY.md')
  const original = '# Memory\nOriginal process knowledge.\n', corrected = '# Memory\nCorrected after process exit.\n'
  await writeFile(memory, original)
  const one = JSON.parse((await run(process.execPath,[output,JSON.stringify({workspace:h.workspace,id:mote.id,sessionId:'process-one'})],{timeout:15000})).stdout)
  await writeFile(memory, corrected)
  const two = JSON.parse((await run(process.execPath,[output,JSON.stringify({workspace:h.workspace,id:mote.id,sessionId:'process-two'})],{timeout:15000})).stdout)
  expect(one.pid).not.toBe(two.pid)
  expectMemoryNavigation(one.prompt, mote.physicalDirectoryPath!, original)
  expectMemoryNavigation(two.prompt, mote.physicalDirectoryPath!, corrected)
  expect(one.prompt + two.prompt).not.toMatch(/Original process knowledge|Corrected after process exit/)
  expect(await readFile(memory, 'utf8')).toBe(corrected)
})

it.each(['SOUL.md', 'BEHAVIOR.md'])('isolates unreadable %s from identity, input and other context', async file => {
  const h = await fixture(), mote = await h.owner.ensureMote(h.workspace, 'launcher:bounded')
  const directory = mote.physicalDirectoryPath!, path = join(directory, file)
  const original = await readFile(path)
  await writeFile(join(directory, 'MEMORY.md'), '[local](refs/help.md)')
  for (const bytes of [Buffer.from([0xc3, 0x28]), Buffer.alloc(1024 * 1024 + 1, 65)]) {
    await writeFile(path, bytes)
    readFault.soulReads = 0
    const prepared = await h.owner.prepareAgent(h.workspace, mote.id, { providerId: 'codex', sessionId: 'partial' })
    expect(readFault.soulReads).toBe(1)
    const { text: context } = composeAgentLaunchPrompt('Keep my question.', false, prepared.prompt, prepared.optionalContext)
    expect(context).toContain('Keep my question.')
    expect(prepared.snapshot.readError).toBeUndefined()
    expect(prepared.snapshot.kind).toBe('mote')
    expect(context).toContain(file)
    expect(context).toContain(bytes.length > 2 ? 'at most 1024 KiB' : 'utf-8')
    expect(context).toContain('refs/help.md')
    expect(await readFile(path)).toEqual(bytes)
  }
  await writeFile(path, original)
  expect(preparedContext(await h.owner.prepareAgent(h.workspace, mote.id, { providerId: 'codex', sessionId: 'repaired' })))
    .not.toContain('could not be read')
})

it('keeps unconfirmed Wiki settings out of launch and respects an explicit repair', async () => {
  const h = await fixture(), topic = await h.owner.ensure(h.workspace, 'launcher:wiki')
  const directory = topic.physicalDirectoryPath!, state = join(directory, SCRATCH_TOPIC_WIKI_STATE_PATH)
  await writeFile(join(directory, SCRATCH_TOPIC_WIKI_PATH), 'Local instruction')
  const launch = async () => preparedContext(await h.owner.prepareAgent(h.workspace, topic.id, { providerId: 'codex', sessionId: 'wiki' }))
  for (const broken of ['{', '{"enabled":"false"}']) {
    await writeFile(state, broken)
    const context = await launch()
    const snapshot = await h.owner.read(h.workspace, topic.id)
    expect(snapshot?.readError).toBeUndefined()
    expect(snapshot?.wikiIssue).toContain(SCRATCH_TOPIC_WIKI_STATE_PATH)
    expect(snapshot?.wiki?.enabled).toBe(false)
    const { observeClientRpcSnapshot } = await import('../../host/src/snapshot-observation')
    const rpc = await observeClientRpcSnapshot({ workspaces: [h.workspace] }, h.owner, { include: ['topics'] })
    expect(rpc.topics?.find(record => record.topicId === topic.id)).not.toHaveProperty('wiki')
    expect(rpc.unavailable?.some(issue => issue.message.includes(SCRATCH_TOPIC_WIKI_STATE_PATH))).toBe(true)
    expect(context).toContain('enabled state are unknown')
    expect(context).not.toContain('Local instruction')
    expect(await readFile(state, 'utf8')).toBe(broken)
  }
  await h.owner.setWikiEnabled(h.workspace, topic.id, true)
  expect(await launch()).toContain('Local instruction')
})

it('keeps a concurrent Topic body edit when saving a title', async () => {
  const h = await fixture(), topic = await h.owner.ensure(h.workspace, 'launcher:concurrent')
  const path = join(topic.physicalDirectoryPath!, 'topic.md')
  h.owner.setNameAudit({ async run(_changes, apply) {
    await writeFile(path, '# Original\nNew decision')
    return apply()
  } })
  await expect(h.owner.renameTitle(h.workspace, topic.id, 'Later')).rejects.toThrow('changed')
  expect(await readFile(path, 'utf8')).toBe('# Original\nNew decision')
  await writeFile(path, '\uFEFF# Original\r\nNew decision')
  expect((await new ScratchTopics().renameTitle(h.workspace, topic.id, 'Current $&')).title).toBe('Current $&')
  expect(await readFile(path, 'utf8')).toBe('\uFEFF# Current $&\r\nNew decision')
})

// Multiple real CLI processes and Core discussions need a liveness deadline, separate from performance assertions.
it('starts with blank Mote defaults, then carries public Files corrections across actual Core discussions', async () => {
  const { AgentMuxControlServer } = await import('../../../packages/core/src/public-rpc-server')
  const { connectAgentMuxRpc } = await import('../../../packages/core/src/public-rpc-client')
  const { FileReadOwner } = await import('@agentmux/host/file-read-owner'), { WorkspaceFiles } = await import('../src/main/workspace-files')
  const { FilePathMutations } = await import('../../host/src/file-path-mutations.js')
  const { OrdinaryWorkspaceFiles } = await import('@agentmux/host/ordinary-files')
  const { DEFAULT_MOTE_SOUL } = await import('@agentmux/host/mote-model')
  const { DEFAULT_MOTE_BEHAVIOR } = await import('@agentmux/host/mote-model')
  const h = await fixture(), mote = await h.owner.ensureMote(h.workspace, 'launcher:public-memory')
  const {homeZoneId,directoryIdentity}=await import('../src/shared/space-addresses')
  const zone = {zoneId:homeZoneId(directoryIdentity('local',mote.identityDirectoryPath!)),kind:'temporary',workspaceId:h.workspace.id,hostId:'local',directoryPath:mote.physicalDirectoryPath!}
  const files = new WorkspaceFiles(id => ({id,kind:'local',label:'Private local',run:vi.fn(),dispose:async()=>{}}))
  const paths = new FilePathMutations({ directory: join(h.root, 'file-path-mutations'), noteLease: work => work(),
    files: new OrdinaryWorkspaceFiles({ helperPath: resolve('apps/desktop/resources/bin/agentmux-workspace-move') }) })
  const owner = new FileReadOwner({catalog:async()=>({zones:[zone],bindings:[]} as any),workspace:id=>id===h.workspace.id?h.workspace:undefined,topicForDirectory:(workspace,directory)=>h.owner.readForDirectory(workspace,directory),files,paths})
  let discussionCore: import('@agentmux/core').AgentMuxClient | null = null
  const server = new AgentMuxControlServer({socketPath:join(h.root,'memory.sock'),files:owner,
    coreClients:()=>discussionCore ? [{hostId:'local',client:discussionCore}] : []})
  await server.start()
  const client = await connectAgentMuxRpc({endpoint:{transport:'unix',path:server.path}})
  try {
    const params = {zoneId:zone.zoneId,path:'MEMORY.md',expectedResource:{hostId:'local',workspaceId:h.workspace.id,workspacePath:h.workspace.path}}
    const original = await client.call('file.read',params)
    expect(original.result.status).toBe('read'); if(original.result.status!=='read'||!original.resource)throw Error('Expected original memory')
    expect(original.resource.zonePath).toBe(mote.physicalDirectoryPath)
    const defaults = { 'SOUL.md': DEFAULT_MOTE_SOUL, 'AGENTS.md': DEFAULT_MOTE_AGENT_INSTRUCTIONS,
      'MEMORY.md': DEFAULT_MOTE_MEMORY, 'BEHAVIOR.md': DEFAULT_MOTE_BEHAVIOR }
    for (const [name, content] of Object.entries(defaults)) expect(await readFile(join(mote.physicalDirectoryPath!, name), 'utf8')).toBe(content)
    expect(original.result.document.content).toBe(DEFAULT_MOTE_MEMORY)
    // Exercise the same compiled command as other public CLI consumers; bundling a second CLI
    // changes its module initialization semantics and does not qualify the shipped artifact.
    const cli = process.env.AGENTMUX_TEST_OBJECT_CLI ?? resolve('packages/core/bin/amux')
    const preference = 'Preference: start with the conclusion.'
    const correction = 'Preference: start with one concrete example.'
    const withdrawal = 'Withdrawn source: the earlier preference. No recall text.'
    const commitment = 'Open commitment: review the original experiment when its result is ready.'
    const source = 'Source: explicit user choice, ' + _hygiene_fixtureCivil(10, 12) + ', this Mote only.'
    const methodPath = 'outcome/compare-experiments.md'
    const methodLink = '[Compare small experiments](' + methodPath + ')'
    const method = '# Compare small experiments\n\nSource: explicit correction in this private discussion, ' + _hygiene_fixtureCivil(10, 12) + ', this Mote only.\n\nApplicability: early comparison when an observable baseline is available.\nMethod: compare one measurable outcome before broadening the experiment.\nCounterexamples: none recorded yet; do not infer universal applicability.\n\nRetained evidence: the original two experiment descriptions remain with their source.\n'
    const revisedMethod = method.replace('Applicability: early comparison when an observable baseline is available.',
      'Applicability: early comparison only when the same observable baseline and observation window are available.')
      .replace('Counterexamples: none recorded yet; do not infer universal applicability.',
        'Counterexample: unequal observation windows made the first comparison misleading. Source: the later private experiment result. Align the windows before applying this method; otherwise leave the comparison unknown.')
    const content = '# Memory\n' + preference + '\n' + source + '\n\n' + commitment + '\nSource: explicit request, ' + _hygiene_fixtureCivil(10, 12) + ', this private discussion in this Mote only.\n\nMethod: ' + methodLink + ' — early comparisons with an observable baseline; read current applicability and counterexamples before reuse.\n'
    const {spawn}=await import('node:child_process')
    const writes: string[] = []
    type Caller = { agentSessionId: string; capability: string }
    async function command(args:string[], input = '', caller?:Caller) {
      return await new Promise<{code:number|null;body:any}>((resolve,reject)=>{
        const child=spawn(process.execPath,['--disable-warning=ExperimentalWarning',cli,...args],{env:{...process.env,AGENTMUX_RPC_ENDPOINT:'unix:'+server.path,
          AGENTMUX_AGENT_SESSION_ID:caller?.agentSessionId,AGENTMUX_AGENT_CAPABILITY:caller?.capability,AGENTMUX_ENV:undefined},stdio:['pipe','pipe','pipe']})
        let output='',errors='';child.stdout.on('data',bytes=>output+=bytes);child.stderr.on('data',bytes=>errors+=bytes);child.on('error',reject)
        child.on('close',code=>{try{resolve({code,body:JSON.parse(output||errors)})}catch{reject(Error(errors||output))}});child.stdin.end(input)
      })
    }
    async function save(text:string, expectedRevision:string) {
      writes.push(text)
      return command(['file','write','--zone',zone.zoneId,'--path','MEMORY.md','--resource',JSON.stringify(original.resource),'--expected-revision',expectedRevision],text)
    }
    const { injectedContextCore } = await import('./helpers/injected-context-core')
    const { RuntimeController } = await import('../src/main/runtime-controller')
    const { DEFAULT_CONFIG } = await import('../src/main/config-store')
    const coreRoot = join(h.root, 'original-discussions'); await mkdir(coreRoot)
    const f = await injectedContextCore(coreRoot)
    discussionCore = f.core
    const authorize = vi.spyOn(f.core, 'authorizeRetainedAgentCaller')
    const runtime = new RuntimeController(f.store, async () => { throw Error('No unrelated Host') })
    const config = { ...structuredClone(DEFAULT_CONFIG), workspaces: [h.workspace], executors: {
      fixture: { providerId: 'claude' as const, label: 'Private context fixture', command: 'private-fixture', args: [], env: {}, injectAgentMuxGuide: false } } }
    runtime.commit({ hosts: [{ id: 'local', config: config.hosts.find(host => host.id === 'local')!, client: f.core,
      executionHost: { kind: 'local', dispose: vi.fn() } as never }], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
    const create = vi.spyOn(f.core, 'createAgentWithDelivery')
    const userInput = '  帮我比较两个实验方案。 <original> & &amp;\r\nKeep my exact request.  \n'
    const launch = async (id: string, body: string | null, topic = mote) => {
      const result = await runtime.launchAgent({ hostId: 'local', executorId: 'fixture', workspacePath: h.workspace.path,
        agentSessionId: id, scratchTopicId: topic.id, createOperationId: 'create-' + id, prompt: userInput }, config)
      const input = create.mock.calls.at(-1)![0]
      expect(input.prompt).toBe(userInput)
      expect(input.workspacePath).toBe(topic.physicalDirectoryPath)
      const timeline = await f.core.sessionTimeline(result.created.agentSessionId)
      const system = timeline.items.filter(item => item.kind === 'system_message').map(item => item.content).join('\n\n')
      expect(system.length).toBeGreaterThan(0)
      expect(timeline.items.filter(item => item.kind === 'user_message').map(item => item.content)).toEqual([userInput])
      expect(f.core.agentSession(result.created.agentSessionId).workspacePath).toBe(topic.physicalDirectoryPath)
      const nativeInput = f.start.mock.calls.at(-1)![0] as { cwd: string; args: string[]; env: Record<string,string> }
      const wire = nativeInput.args.find(arg => arg.startsWith('<amux>'))!
      expect(parseAgentMuxMessagePrefix(wire)?.body).toBe(userInput)
      for (const context of [input.optionalContext!.map(part => part.text).join('\n\n'), system, wire]) {
        if (body === null) expect(context).not.toContain('Original MEMORY.md')
        else expectMemoryNavigation(context, topic.physicalDirectoryPath!, body)
      }
      const delivered = [JSON.stringify(input.optionalContext), system, wire].join('\n')
      for (const prose of [preference, correction, withdrawal, source, commitment, 'Compare small experiments', 'early comparisons with an observable baseline']) {
        expect(delivered).not.toContain(prose)
      }
      expect(nativeInput.env.AGENTMUX_AGENT_SESSION_ID).toBe(result.created.agentSessionId)
      expect(nativeInput.env.AGENTMUX_AGENT_CAPABILITY).toEqual(expect.any(String))
      return { sid: result.created.agentSessionId, system, timeline: JSON.stringify(timeline),
        caller: { agentSessionId: nativeInput.env.AGENTMUX_AGENT_SESSION_ID!, capability: nativeInput.env.AGENTMUX_AGENT_CAPABILITY! } }
    }
    async function readOriginal(discussion: Awaited<ReturnType<typeof launch>>, path: string, expected: string, revision: string,
      resource: import('@agentmux/core').FileReadResource) {
      if (path === methodPath) expect(discussion.system.split(methodPath)).toHaveLength(2)
      expect(discussion.system).not.toContain(expected)
      authorize.mockClear()
      const read = await command(['file','read','--zone',zone.zoneId,'--path',path,'--host','local',
        '--workspace',h.workspace.id,'--workspace-path',h.workspace.path], '', discussion.caller)
      expect(read.code).toBe(0)
      expect(read.body.result.resource).toEqual(resource)
      expect(read.body.result.result).toMatchObject({status:'read',document:{content:expected,revision}})
      expect(authorize.mock.calls.at(-1)?.[1]).toBe(discussion.sid)
      return read.body.result.result.document.content
    }
    try {
      // Controlled file writes prove delivery, not autonomous model memory.
      // This is the first actual Core Session, before any preference/knowledge save.
      expect(writes).toEqual([]); expect(create).not.toHaveBeenCalled()
      const blank = await launch('blank-first-discussion', DEFAULT_MOTE_MEMORY)
      expect(blank.system).toContain(DEFAULT_MOTE_SOUL)
      expect(blank.system).toContain(DEFAULT_MOTE_AGENT_INSTRUCTIONS)
      const defaultIndex = await readOriginal(blank, 'MEMORY.md', DEFAULT_MOTE_MEMORY, original.result.document.revision, original.resource)
      for (const guidance of ['decision and its scope to the current note', 'Check the relevant originals even if this index is empty.']) {
        expect(defaultIndex).toContain(guidance)
        expect(blank.system).not.toContain(guidance)
      }
      expect(blank.system).toContain('Capture confirmed decisions, preferences, corrections and withdrawals in their actual scope')
      expect(blank.system).toContain('Use the current original and any later decisions. Skip withdrawn methods. Hold conflicts.')
      expect(blank.system.split('mote --skill')).toHaveLength(2)
      expect(blank.system).not.toContain('## Remember at useful moments')
      expect(blank.system).not.toContain('## Agree on the work')
      expect(blank.system).not.toContain(goalRoleGuidanceContract())
      expect(blank.system).not.toContain(preference); expect(blank.system).not.toContain(commitment)
      expect(writes).toEqual([]); expect(create).toHaveBeenCalledTimes(1); expect(f.start).toHaveBeenCalledTimes(1)
      for (const [name, text] of Object.entries(defaults)) expect(await readFile(join(mote.physicalDirectoryPath!, name), 'utf8')).toBe(text)

      // The harness writes the method, then uses each real Core-issued identity to read it.
      // No model or extra Agent is involved; a successful read is not evidence of adherence.
      const absent = await client.call('file.read',{...params,path:methodPath})
      expect(absent.result.status).toBe('deleted'); expect(absent.resource).not.toBeNull()
      const createdMethod = await command(['file','create','--input','-'], JSON.stringify({zoneId:zone.zoneId,path:methodPath,
        expectedResource:absent.resource,expectedRevision:null,content:method}))
      expect(createdMethod.code).toBe(0); expect(createdMethod.body.result.result.status).toBe('written')
      const methodRead = await client.call('file.read',{...params,path:methodPath})
      expect(methodRead.resource).toEqual(absent.resource)
      expect(methodRead.result).toMatchObject({status:'read',document:{content:method,revision:createdMethod.body.result.result.revision}})

      const saved=await save(content, original.result.document.revision)
      expect(saved.code).toBe(0);expect(saved.body.result.result.status).toBe('written')
      const confirmed=await client.call('file.read',params)
      expect(confirmed.resource).toEqual(original.resource)
      expect(confirmed.result).toMatchObject({status:'read',document:{content,revision:saved.body.result.result.revision}})
      const first = await launch('memory-before-correction', content)
      authorize.mockClear()
      const stat = await command(['file','stat','--input','-'], JSON.stringify(params), first.caller)
      expect(stat.code).toBe(0)
      expect(stat.body.result.resource).toEqual(original.resource)
      expect(stat.body.result.result).toMatchObject({status:'observed',observation:{entry:{kind:'file'}}})
      expect(stat.body.result.result).not.toHaveProperty('document')
      expect(stat.body.result.result.observation).not.toHaveProperty('revision')
      expect(JSON.stringify(stat.body)).not.toContain(preference)
      expect(authorize.mock.calls.at(-1)?.[1]).toBe(first.sid)
      expect(await readOriginal(first, 'MEMORY.md', content, saved.body.result.result.revision, original.resource)).toContain(methodLink)
      await readOriginal(first, methodPath, method, createdMethod.body.result.result.revision, absent.resource!)
      const denied = await command(['file','read','--zone',zone.zoneId,'--path',methodPath,'--host','local',
        '--workspace',h.workspace.id,'--workspace-path',h.workspace.path], '', {...first.caller,capability:'not-an-issued-capability'})
      expect(denied.code).not.toBe(0); expect(denied.body.error.code).toBe('AGENT_CAPABILITY_INVALID')
      const stale=await save('Old revision must not resurrect removed knowledge.', original.result.document.revision)
      expect(stale.code).toBe(1);expect(stale.body.result.result.status).toBe('conflict')
      expect(await readFile(join(mote.physicalDirectoryPath!,'MEMORY.md'),'utf8')).toBe(content)

      const corrected = content.replace(preference, correction)
      const methodChange = await command(['file','write','--zone',zone.zoneId,'--path',methodPath,'--resource',JSON.stringify(absent.resource),
        '--expected-revision',createdMethod.body.result.result.revision], revisedMethod, first.caller)
      expect(methodChange.code).toBe(0); expect(methodChange.body.result.result.status).toBe('written')
      const currentMethod = await client.call('file.read',{...params,path:methodPath})
      expect(currentMethod.resource).toEqual(absent.resource)
      expect(currentMethod.result).toMatchObject({status:'read',document:{content:revisedMethod,revision:methodChange.body.result.result.revision}})
      const staleMethod = await command(['file','write','--zone',zone.zoneId,'--path',methodPath,'--resource',JSON.stringify(absent.resource),
        '--expected-revision',createdMethod.body.result.result.revision], method, first.caller)
      expect(staleMethod.code).toBe(1); expect(staleMethod.body.result.result.status).toBe('conflict')
      const changed = await save(corrected, saved.body.result.result.revision)
      expect(changed.code).toBe(0); expect(changed.body.result.result.status).toBe('written')
      const reread = await client.call('file.read', params)
      expect(reread.resource).toEqual(original.resource)
      expect(reread.result).toMatchObject({ status: 'read', document: { content: corrected, revision: changed.body.result.result.revision } })
      const second = await launch('memory-after-correction', corrected)
      expect(await readOriginal(second, 'MEMORY.md', corrected, changed.body.result.result.revision, original.resource)).toContain(methodLink)
      await readOriginal(second, methodPath, revisedMethod, methodChange.body.result.result.revision, absent.resource!)
      expect(await readFile(join(mote.physicalDirectoryPath!,methodPath),'utf8')).toBe(revisedMethod)
      const withdrawn = corrected.replace(correction, withdrawal)
      const removed = await save(withdrawn, changed.body.result.result.revision)
      expect(removed.code).toBe(0); expect(removed.body.result.result.status).toBe('written')
      const withdrawalRead = await client.call('file.read', params)
      expect(withdrawalRead.resource).toEqual(original.resource)
      expect(withdrawalRead.result).toMatchObject({ status: 'read', document: { content: withdrawn, revision: removed.body.result.result.revision } })
      const third = await launch('memory-after-withdrawal', withdrawn)
      expect(third.system).toContain(methodPath)
      expect(await readOriginal(third, 'MEMORY.md', withdrawn, removed.body.result.result.revision, original.resource)).toContain(withdrawal)
      expect(JSON.stringify(await f.core.sessionTimeline(blank.sid))).toBe(blank.timeline)
      expect(JSON.stringify(await f.core.sessionTimeline(first.sid))).toBe(first.timeline)
      expect(JSON.stringify(await f.core.sessionTimeline(second.sid))).toBe(second.timeline)
      expect(await readFile(join(mote.physicalDirectoryPath!, 'MEMORY.md'), 'utf8')).toBe(withdrawn)
      const oldWrite = await save(corrected, changed.body.result.result.revision)
      expect(oldWrite.code).toBe(1); expect(oldWrite.body.result.result.status).toBe('conflict')
      expect((await client.call('file.read', params)).result).toMatchObject({ status: 'read', document: { content: withdrawn, revision: removed.body.result.result.revision } })

      const foreignMote = await h.owner.ensureMote(h.workspace, 'launcher:foreign-blank-memory')
      const foreign = await launch('foreign-mote-discussion', DEFAULT_MOTE_MEMORY, foreignMote)
      const plainTopic = await h.owner.ensure(h.workspace, 'launcher:plain-memory-isolation')
      const ordinary = await launch('ordinary-topic-discussion', null, plainTopic)
      expect(foreign.system).toContain(DEFAULT_MOTE_AGENT_INSTRUCTIONS)
      expect(ordinary.system).toContain(DEFAULT_TOPIC_AGENT_INSTRUCTIONS)
      expect(ordinary.system).not.toContain('Knowledge for Mote')
      expect(ordinary.system).not.toContain('"$AGENTMUX_CLI" mote --skill')
      expect([foreign.system, ordinary.system]).toHaveLength(2)
      for (const system of [foreign.system, ordinary.system]) {
        expect(system).not.toContain(join(mote.physicalDirectoryPath!, 'MEMORY.md'))
        expect(system).not.toContain(methodPath); expect(system).not.toContain(method); expect(system).not.toContain(revisedMethod)
      }
      expect(new Set([blank.sid, first.sid, second.sid, third.sid, foreign.sid, ordinary.sid]).size).toBe(6)
      expect(create).toHaveBeenCalledTimes(6); expect(f.start).toHaveBeenCalledTimes(6); expect(f.stop).not.toHaveBeenCalled()
      for (const name of ['SOUL.md', 'AGENTS.md', 'BEHAVIOR.md'] as const) expect(await readFile(join(mote.physicalDirectoryPath!, name), 'utf8')).toBe(defaults[name])
    } finally { await runtime.dispose(); await f.dispose(); vi.unstubAllEnvs() }
  }finally{await client.dispose();await server.stop()}
}, 30000)

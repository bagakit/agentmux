import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { rpcControlRequest } from '../src/rpc-business-codec.js'
import { parseAgentContextParams } from '../src/agent-context.js'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'

function help(path: string) {
  const page = agentMuxCommandHelp(path)
  expect(page).toContain('Usage: amux ' + path.replaceAll('.', ' '))
  return page!
}
const usage = (path: string) => help(path).split('Usage: ')[1]!.split('\n\n')[0]!
const parse = async (path: string, ...args: string[]) => {
  const invocation = await parseAgentMuxCliInvocation([...path.split('.'), ...args])
  expect(invocation.command.method).toBe(path)
  return invocation.params
}
async function carrier() {
  const dir = await mkdtemp(join(tmpdir(), 'amux-help-contracts-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  let index = 0
  return async (value: unknown) => {
    const path = join(dir, String(++index) + '.json')
    await writeFile(path, JSON.stringify(value))
    return path
  }
}

it.each(['space.bind', 'space.unbind'])('%s only advertises and parses legal binding targets', async path => {
  const page = help(path)
  expect(page).toContain('--display-workspace')
  expect(page).not.toContain('--region')
  const zone = ['--zone', 'zone', '--space', 'space']
  const tab = ['--tab', 'tab', '--display-workspace', 'display', '--group', 'group']
  expect((await parse(path, ...zone)).binding).toEqual({ kind: 'zone-space', zoneId: 'zone', spaceId: 'space' })
  expect((await parse(path, ...tab)).binding).toEqual({ kind: 'tab-group', tabId: 'tab', displayWorkspaceId: 'display', groupId: 'group' })
  await expect(parse(path, ...zone, '--region', 'leaf')).rejects.toMatchObject({ code: 'INVALID_CLI_ARGUMENT' })
  await expect(parse(path, ...tab, '--space', 'space')).rejects.toThrow(/combine/)
})

it('documents and enforces the per-source context range at the original RPC boundary', async () => {
  const path = 'agent.context'
  expect(help(path)).toMatch(/--limit.*1 to 100 entries per source.*default 30.*nextCursor.*--host.*--session/)
  const request = (...flags: string[]) => parse(path, '--host', 'owner', '--session', 'original', ...flags).then(parseAgentContextParams)
  expect(await request()).toEqual({ hostId: 'owner', agentSessionId: 'original', limit: 30 })
  for (const limit of [1, 100]) expect(await request('--limit', String(limit), '--cursor', 'page')).toMatchObject({ limit, cursor: 'page' })
  for (const limit of [0, 1.5, 101, 500]) {
    await expect(request('--limit', String(limit))).rejects.toMatchObject({
      code: 'INVALID_CONTROL_REQUEST',
      message: expect.stringMatching(/--limit.*1 to 100 entries per source.*default 30.*nextCursor.*same Host and Session/)
    })
  }
})

it('allows a Mesh domain once in either carrier and keeps the selected operator target', async () => {
  const file = await carrier(), path = 'mesh.group.inspect'
  expect(usage(path)).toContain('[--input FILE|-]')
  expect(help(path)).toContain('domain once')
  const target = { hostId: 'operator', expectedRuntimeId: 'runtime' }
  const json = await file({ target, domain: 'domain' })
  expect(await parse(path)).toEqual({})
  expect(await parse(path, '--input', json)).toEqual({ target, domain: 'domain' })
  expect(await parse(path, '--input', await file({ target }), '--domain', 'domain')).toEqual({ target, domain: 'domain' })
  await expect(parse(path, '--input', json, '--domain', 'domain')).rejects.toThrow(/domain once/)
})

it('keeps direct Skill preview pins independent and adopted routes managed', async () => {
  const file = await carrier(), path = 'skill.preview'
  expect(usage(path)).toContain('(--cwd ABSOLUTE_PATH|--managed) [--executor-revision REV] [--runtime ID]')
  const base = ['--host', 'host', '--executor', 'executor', '--cwd', '/work']
  expect(await parse(path, ...base, '--executor-revision', 'rev')).toEqual({ hostId: 'host', executorId: 'executor', workspacePath: '/work', executorRevision: 'rev' })
  expect(await parse(path, ...base, '--runtime', 'rt')).toEqual({ hostId: 'host', executorId: 'executor', workspacePath: '/work', expectedRuntimeId: 'rt' })
  await expect(parse(path, ...base, '--managed')).rejects.toThrow(/exactly one/)
  const source = { runtimeId: 'origin', publicKey: 'original', fingerprint: 'origin-key' }
  const adoptedRoute = { source, hops: [{ edgeId: 'edge', target: { runtimeId: 'rt', publicKey: 'target', fingerprint: 'target-key' } }] }
  const input = { hostId: 'host', executorId: 'executor', workspacePath: null, expectedRuntimeId: 'rt', adoptedRoute }
  expect(await parse(path, '--input', await file(input))).toEqual(input)
  await expect(parse(path, '--input', await file({ ...input, workspacePath: '/work' }))).rejects.toThrow(/managed/)
})

it('routes the documented split destination through the control codec and refuses a missing Region', async () => {
  const path = 'agent.open'
  expect(help(path)).toContain('--region REGION --split down')
  const command = ['--executor', 'exec', '--split', 'down']
  const split = await parse(path, ...command, '--region', 'leaf')
  expect(rpcControlRequest(path, split)).toMatchObject({ operation: path, destination: { regionId: 'leaf', split: 'down' } })
  const missing = await parse(path, ...command)
  expect(() => rpcControlRequest(path, missing)).toThrow(/exact Region/)
})

it('separates creation and takeover and retains independent transfer and Stop identities', async () => {
  const path = 'agent.open', file = await carrier()
  const [ordinary, takeover] = usage(path).split('\n')
  expect(ordinary).toContain('[--operation-id ID]')
  expect(takeover).toContain('--executor ID --takeover-source FILE|- --operation-id ID <existing background destination>')
  expect(takeover).not.toContain('--focus')
  expect(help(path)).toMatch(/automationOperationId.*closeOperationId.*expectedRun.*before Stop.*space inspect --operation-id.*agent stop inspect/)
  const base = ['--executor', 'exec', '--zone', 'zone', '--new-tab']
  expect(await parse(path, ...base)).toMatchObject({ content: { kind: 'new-agent', executorId: 'exec' }, focus: false })
  const original = { hostId: 'owner', agentSessionId: 'original', organization: null }
  const source = await file(original)
  const accept = (pathToSource: string, ...extra: string[]) => parse(path, ...base, '--takeover-source', pathToSource, '--operation-id', 'open', ...extra)
  expect(await accept(source)).toEqual({ operationId: 'open', focus: false, destination: { zoneId: 'zone', newTab: true },
    content: { kind: 'takeover-agent', executorId: 'exec', source: original } })
  await expect(parse(path, ...base, '--takeover-source', source)).rejects.toThrow(/--operation-id/)
  await expect(parse(path, ...base.slice(2), '--takeover-source', source, '--operation-id', 'open')).rejects.toThrow(/--executor/)
  await expect(accept(source, '--focus')).rejects.toThrow(/background/)
  await expect(accept(source, '--prompt', 'other')).rejects.toThrow(/--prompt/)
  await expect(accept(source, '--new-zone')).rejects.toThrow(/existing/)
  const both = { ...original, expectedRun: { runId: 'original-run' }, closeOperationId: 'stop', automationOperationId: 'transfer' }
  expect(rpcControlRequest(path, await accept(await file(both)))).toMatchObject({ requestId: 'open', content: { source: both } })
  await expect(accept(await file({ ...both, expectedRun: undefined }))).rejects.toThrow(/Session and Run/)
  await expect(accept(await file({ ...both, automationOperationId: 'stop' }))).rejects.toThrow(/distinct/)
})

it('preserves background reads on every inspect page and separates interactive and original modes', async () => {
  const path = 'agent.conversation.inspect', file = await carrier()
  expect(help(path)).toMatch(/background:true.*every page.*continuations.*Omit.*interactive.*do not retry/)
  const ref = { hostId: 'owner', agentSessionId: 'session' }
  const read = async (extra: object) => parse(path, '--input', await file({ ...ref, ...extra }))
  expect(await read({ background: true })).toEqual({ ...ref, background: true })
  expect(await read({ background: true, cursor: 'page' })).toEqual({ ...ref, background: true, cursor: 'page' })
  await expect(read({ background: false })).rejects.toThrow(/only true/)
  expect(await read({ retainLatest: true })).toEqual({ ...ref, retainLatest: true })
  expect(await parse(path, '--host', 'owner', '--session', 'session', '--process-details', 'outline')).toEqual({ ...ref, processDetails: 'outline' })
  await expect(parse(path, '--input', await file(ref), '--host', 'owner')).rejects.toThrow(/cannot be combined/)
  const record = { ...ref, source: { kind: 'captured', recordId: 'item' } }
  expect(await read({ record })).toEqual({ ...ref, record })
  await expect(read({ record, retainLatest: true })).rejects.toThrow(/ordinary reading window/)
  await expect(read({ preserveCurrent: true })).rejects.toThrow(/adjacent cursor/)
})

it.each(['action', 'update'])('shows an absolute nextCheckAt in the parseable progress %s example', async action => {
  const path = 'agent.progress.' + action, file = await carrier()
  const page = help(path)
  expect(page).toContain('absolute Unix timestamp in milliseconds')
  expect(page).toContain('entire current loop from agent progress list')
  const example = JSON.parse(/Example JSON: (\{[^\n]*\})/.exec(page)![1]!)
  expect(example.expectedLoop.nextCheckAt).toBeGreaterThan(Date.UTC(2000, 0, 1))
  expect(await parse(path, '--data', await file(example))).toEqual(example)
})

it('keeps group source access exclusive to diagnosis and preserves private reply lookup', async () => {
  const file = await carrier()
  const target = { spaceId: 'space', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: '/home' } }
  const application = { domain: 'chat.example', appId: 'bot' }
  const actor = { application, idType: 'open_id', userId: 'guest' }
  const receipt = { operationId: 'reply', sourceMessageId: 'original' }
  const read = async (action: string, input: object) => parse('space.mote.chat.' + action, '--input', await file(input))
  const group = { target, conversationKind: 'group', includeSource: true }
  expect(help('space.mote.chat.diagnose')).toContain('includeSource:true')
  expect(await read('diagnose', group)).toEqual(group)
  await expect(read('diagnose', { target, includeSource: true })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const values = { enabled: false, connection: null, conversationIdleMs: 1000, strangerMessageLimit: 1 }
  for (const [action, input, field] of [
    ['configure', { target, values, operationId: 'configure', expectedRevision: null, expectedConnectionRevision: null }, 'groupsEnabled'],
    ['inspect', receipt, 'includePresentation'],
    ['history', { target, conversationKind: 'group', group: { application, externalConversationId: 'room' } }, 'externalConversationId'],
    ['audience', { target, limit: 1 }, 'cursor'],
    ['allocate', { target, actor, operationId: 'allocate', expectedConfigurationRevision: 1, expectedPersonRevision: 1, total: 3 }, 'expectedPersonRevision'],
    ['events', { target, order: 'recent' }, 'unreviewed'],
    ['review', { target, through: 3 }, 'through'],
    ['reply', { ...receipt, ingressId: 'private', body: 'Response', mention: { kind: 'requester' } }, 'ingressId']
  ] as const) {
    const page = help('space.mote.chat.' + action)
    expect(page).toContain(field)
    expect(page).not.toContain('includeSource')
    expect(await read(action, input)).toMatchObject(input)
    await expect(read(action, { ...input, includeSource: true })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  }
  expect(help('space.mote.chat.reply')).toContain('space mote chat inspect --input')
  expect(help('space.mote.chat.reply')).not.toContain('refreshCreator')
})

it('surfaces actual Goal routing, message identity and source placement flags', async () => {
  expect(usage('goal.create')).toContain('[--risk low|medium|high|unknown] [--confirm automatic|user|pending] [--wiki-version ID]')
  expect(help('goal.create')).toContain('do not authorize a write')
  expect(await parse('goal.create', '--title', 'Plan', '--risk', 'medium', '--confirm', 'pending', '--wiki-version', 'wiki'))
    .toMatchObject({ title: 'Plan', risk: 'medium', confirmation: 'pending', wikiVersion: 'wiki' })
  expect(usage('agent.send')).toContain('[--message-id MID] [--operation-id ID] [--thread ID] [--correlation ID] [--reply-to MID]')
  expect(await parse('agent.send', '--to-session', 'sid', '--text', 'text', '--message-id', 'mid', '--operation-id', 'send', '--thread', 'thread', '--correlation', 'correlation', '--reply-to', 'source'))
    .toMatchObject({ messageId: 'mid', operationId: 'send', threadId: 'thread', correlationId: 'correlation', replyTo: 'source' })
  const example = 'amux space mv --from-region REGION --expect-session SID --zone ZONE --new-tab'
  expect(help('space.mv')).toContain(example)
  expect(usage('space.mv')).toContain('--from-display-workspace ID --from-group ID')
  expect(await parse('space.mv', ...example.split(' ').slice(3), '--from-display-workspace', 'display', '--from-group', 'group'))
    .toMatchObject({ fromRegionId: 'REGION', expectedAgentSessionId: 'SID', fromLocation: { displayWorkspaceId: 'display', groupId: 'group' }, destination: { zoneId: 'ZONE', newTab: true } })
})

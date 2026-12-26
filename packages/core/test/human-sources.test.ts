import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentMuxCliGroupHelp, agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { agentMuxModuleSkill } from '../src/agentmux-cli-module-skills.js'
import { parseUserContextParams as params, parseUserContextResult as result, requiresLocalContextUser, type UserContextPort } from '../src/context/amux.js'
import { contextCapabilitiesForReader, supportsPersonalChecks } from '../src/context/capabilities.js'
import { parseContextSignal } from '../src/context/human.js'
import { humanConversationMatcher } from '../src/context/discovery.js'
import type { HumanSource, HumanSourceParamsMap, HumanSourceResultMap } from '../src/context/human-sources.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const source = { adapterId: 'example', accountId: 'person', channelId: 'discussion' }
const other = { ...source, accountId: 'different' }
const backgroundSource = { ...source, adapterId: 'independent', accountId: 'verified' }
const range = { from: 1000, to: 2000 }
const policy = { source, enabled: true, retention: 'metadata' } as const
const status: HumanSource = { ...policy, revision: 'current', collectedAt: null, issue: null, more: false, coverage: 'unknown', range: null }
const event = { id: 'msg', at: range.from, updatedAt: 1100, kind: 'text', senderId: 'author', text: 'Saved content' } as const
const preview = { ...event, sequence: 3, truncated: false }
const history = { source, events: [preview], next: 3 }
const inputs = {
  'context.link': { source, message: { id: event.id, sequence: preview.sequence } },
  'context.resolve-link': { url: 'amux://context/human/chat/123456789ABC/message/123456789DEF' },
  'context.search': { sources: [source], text: 'saved' },
  'context.query': { sources: [source] },
  'context.around': { ref: { source, sequence: 3 } },
  'context.discover': { adapterId: source.adapterId, accountId: source.accountId },
  'context.accounts': { adapterId: source.adapterId },
  'context.account': { adapterId: source.adapterId, accountId: source.accountId },
  'context.connectors': {},
  'context.background-source': { source, expectedRevision: 'current' },
  'context.source': { ...policy, expectedPolicy: { enabled: false, retention: 'full' }, cancelRange: range },
  'context.sources': {},
  'context.collect': { source, range, expectedRevision: 'before' },
  'context.history': { source, after: 1, limit: 1, range },
  'context.item': { source, sequence: 3 },
  'context.versions': { source, sequence: 3 },
  'context.media-archive': { source },
  'context.resource': { source, sequence: 3, resourceId: 'media' }
} satisfies HumanSourceParamsMap
const outputs = {
  'context.link': inputs['context.resolve-link'],
  'context.resolve-link': inputs['context.link'],
  'context.search': {
    items: [{ ref: inputs['context.item'], version: 'a'.repeat(64), at: event.at, kind: event.kind, senderId: event.senderId,
      field: 'body', snippet: event.text, start: 0, length: 5, mediaCount: 0 }],
    checked: 1, sourceCount: 1, next: null
  },
  'context.query': { sources: [status], items: [], through: 0, more: false },
  'context.around': { items: [{ ref: inputs['context.around'].ref, event, truncated: false }], moreBefore: false, moreAfter: false },
  'context.discover': { ...inputs['context.discover'], conversations: [{ channelId: source.channelId }], next: null },
  'context.accounts': { adapterId: source.adapterId, accountIds: [source.accountId], custom: false, hasDefault: false },
  'context.account': { adapterId: source.adapterId, accountId: source.accountId },
  'context.connectors': { connectors: [
    { adapterId: 'example', identity: 'agent', capabilities: ['ingress', 'publish', 'rooms', 'api'] },
    { adapterId: 'example', identity: 'human', capabilities: ['account', 'history', 'range', 'edits', 'deletions', 'send'] }
  ] },
  'context.source': status,
  'context.background-source': { ...status, source: backgroundSource, continuous: true },
  'context.sources': { sources: [status], next: source },
  'context.collect': { ...status, range, more: true, coverage: 'partial', collectedAt: 3000, page: { received: 2, written: 1 } },
  'context.history': history,
  'context.item': { source, sequence: 3, event },
  'context.versions': { source, sequence: 3, versions: [{ sequence: 3, at: event.at, text: event.text }], next: null },
  'context.media-archive': { source, enabled:false, quotaBytes:1048576, usedBytes:0, count:0, state:'off', revision:0 },
  'context.resource': { ...inputs['context.resource'], mimeType: 'application/octet-stream', base64: 'YWJj' }
} satisfies HumanSourceResultMap
const methods = Object.keys(inputs) as (keyof typeof inputs)[]

it('accepts an adapter display discriminator only on unclassified full originals', () => {
  const original = { ...event, kind:'other', nativeType:'saved_note' }
  expect(parseContextSignal(original)).toEqual(original)
  expect(() => result('context.item',{ ...outputs['context.item'], event:original },inputs['context.item'])).toThrow()
  for (const extra of [{kind:'text'}, {text:'',deleted:true}, {text:'',retained:'metadata'},
    {nativeType:' '}, {nativeType:'note/read'}, {nativeType:'x'.repeat(65)}, {nativeType:[]}
  ]) expect(() => parseContextSignal({ ...original,...extra })).toThrow()
})

it('negotiates structured bodies and confines columns and disclosures to their containing range', () => {
  const request = params('context.item', { ...inputs['context.item'], rich:'structured' })
  const page = (canReadRichHistory: unknown) => ({ sources: [{ ...status, canReadRichHistory }], next:null })
  for (const format of [true,'styled','detailed','structured']) {
    expect(result('context.sources', page(format), {source,rich:'structured'})).toEqual(page(format))
  }
  expect(() => result('context.sources', page('structured'), {source,rich:'detailed'})).toThrow()
  const column = { kind:'columns', sizes:[1,2], weights:[1,3] }
  const title = { kind:'text', text:'News', style:{role:'title',level:2,align:'center'}, disclosure:{expanded:true,size:1} }
  const tag = { kind:'text', text:'Ready', style:{role:'tag',tone:'teal'} }
  const grid = { kind:'table', header:['Score'], rows:[['5']], align:['right'] }
  const code = { kind:'text', format:'code', language:'C++', text:'std::cout' }
  const row = (parts: unknown[]) => ({ ...outputs['context.item'], parts })
  const body = row([column, tag, title, grid, code])
  expect(parseRpcNativeResult('context.item',body,request)).toEqual(body)
  for (const parts of [[column,tag,title,grid],[tag],[grid],[code],[{ ...title, disclosure:{expanded:false,size:1} }, tag]]) {
    expect(() => result('context.item', row(parts), { ...request, rich:'detailed' })).toThrow()
  }
  for (const parts of [
    [column, title, tag, grid], [column, tag, title], [title, column, tag, tag, tag],
    [{...column, sizes:[1,0]},tag], [{...column, weights:[1]},tag,tag,tag],
    [{...column, weights:[1,0]},tag,tag,tag], [{...grid,align:['left',null]}],
    [{...grid,align:['diagonal']}], [{...tag,style:{level:7}}], [{...tag,style:{align:'auto'}}],
    [{...code,language:'x y'}], [{...tag,language:'js'}], [{...tag,style:{role:'tag',css:'hidden'}}]
  ]) expect(() => result('context.item',row(parts),request)).toThrow()
})

it('binds the advertised reading format to the directory request and accepts a less capable source', () => {
  const page = (canReadRichHistory: unknown) => ({ sources: [{ ...status, canReadRichHistory }], next: null })
  const detailed = params('context.sources', { source, rich: 'detailed' })
  expect(detailed).toEqual({ source, rich: 'detailed' })
  for (const rich of [true, 'styled', 'detailed'] as const) {
    expect(parseRpcNativeResult('context.sources', page(rich), detailed)).toEqual(page(rich))
    expect(result('context.sources', page(rich), { source, rich })).toEqual(page(rich))
    expect(() => result('context.sources', page(rich), { source })).toThrow()
    expect(() => params('context.history', { source, recent: true, rich })).toThrow()
  }
  expect(() => result('context.sources', page('detailed'), { source, rich: 'styled' })).toThrow()
  expect(() => result('context.sources', page('detailed'), { source, rich: true })).toThrow()
  expect(() => result('context.sources', page('styled'), { source, rich: true })).toThrow()
  expect(() => result('context.source', { ...status, canReadRichHistory: 'detailed' }, policy)).toThrow()
  for (const rich of [false, 'full', 'detailed ', null]) {
    expect(() => params('context.sources', { source, rich })).toThrow()
    expect(() => params('context.history', { source, recent: true, bodies: true, rich })).toThrow()
    expect(() => params('context.item', { source, sequence: 3, rich })).toThrow()
    expect(() => result('context.sources', page(rich), detailed)).toThrow()
  }
})

it('accepts an optional source-local self sender only in receipts', () => {
  const parse = (selfSenderId: unknown) => result('context.sources', { sources: [{ ...status, selfSenderId }], next: null }, { source })
  expect(parse('user').sources[0]?.selfSenderId).toBe('user')
  for (const bad of [undefined, null, false, 1, '', '  ', 'a\nb', 'x'.repeat(4097)]) expect(() => parse(bad)).toThrow()
  expect(() => params('context.source', { ...policy, selfSenderId: 'user' })).toThrow()
  expect(result('context.source', status, policy)).not.toHaveProperty('selfSenderId')
})

it('distinguishes an unknown saved span from an empty archive and inclusive event times', () => {
  const parse = (entry: unknown) => result('context.sources', { sources: [entry], next: null }, { source }).sources[0]
  expect(parse(status)).not.toHaveProperty('savedSpan')
  for (const savedSpan of [null, { earliestAt: 0, latestAt: 0 }, { earliestAt: 10, latestAt: 20 }]) {
    const entry = { ...status, savedSpan }
    expect(parse(entry)).toEqual(entry)
    expect(result('context.source', entry, policy)).toEqual(entry)
  }
  for (const savedSpan of [undefined, {}, { earliestAt: 0 }, { earliestAt: 2, latestAt: 1 },
    { earliestAt: -1, latestAt: 0 }, { earliestAt: 1, latestAt: 1.5 }, { earliestAt: 1, latestAt: 2, extra: true }])
    expect(() => parse({ ...status, savedSpan })).toThrow()
})

it('checks one exact source independently of pagination, including a missing source', () => {
  const input = params('context.sources', { source })
  expect(input).toEqual({ source })
  for (const sources of [[], [status]]) {
    const page = { sources, next: null }
    expect(result('context.sources', page, input)).toEqual(page)
  }
  for (const wrong of [other, { ...source, adapterId: 'other' }, { ...source, channelId: 'other' }])
    expect(() => result('context.sources', { sources: [{ ...status, source: wrong }], next: null }, input)).toThrow()
  expect(() => result('context.sources', { sources: [status], next: source }, input)).toThrow()
  expect(() => params('context.sources', { source, after: other })).toThrow()
  expect(() => params('context.sources', { source: { channelId: 'discussion' } })).toThrow()
})

it('checks the observed revision and a separate metadata-only source for the exact conversation', () => {
  const method = 'context.background-source'
  const request = inputs[method]
  const created = outputs[method]
  const page = { sources: [{ ...status, backgroundSource }], next: null }
  expect(result('context.sources', page, { source })).toEqual(page)
  const existing = { ...created, continuous: false, enabled: false, retention: 'full', existing: true }
  expect(result(method, existing, request)).toEqual(existing)
  for (const wrong of [source, other, { ...backgroundSource, channelId: 'wrong' }, { ...backgroundSource, accountId: '' }]) {
    expect(() => result(method, { ...created, source: wrong }, request)).toThrow()
    expect(() => result('context.source', { ...status, backgroundSource: wrong }, policy)).toThrow()
  }
  for (const bad of [{ source }, { ...request, expectedRevision: '' }, { ...request, backgroundSource }, { ...request, retention: 'full' }])
    expect(() => params(method, bad)).toThrow()
  for (const extra of [{ continuous: false }, { retention: 'full' }, { enabled: false }, { existing: false }])
    expect(() => result(method, { ...created, ...extra }, request)).toThrow()
})

it('discovers each local-only source method in the group, offline help and module guide', () => {
  const group = agentMuxCliGroupHelp('context'), guide = agentMuxModuleSkill('context')
  expect(agentMuxCommandHelp('context.discover', 'full')).toContain('groupQuery')
  expect(agentMuxCommandHelp('context.discover', 'full')).toContain('directQuery')
  expect(guide).toContain('search-direct')
  expect(guide).toContain('search joined groups')
  expect(guide).toContain('local-only query field is rejected')
  expect(agentMuxCommandHelp('context.source', 'full')).toContain('expectedPolicy')
  expect(agentMuxCommandHelp('context.source', 'full')).toContain('displayName')
  expect(guide).toContain('displayName')
  expect(agentMuxCommandHelp('context.subscribe', 'full')).toContain('expectedRetention')
  expect(guide).toContain('expectedRetention')
  expect(guide).toContain('expectedPolicy')
  expect(guide).toContain('beforeAt')
  expect(agentMuxCommandHelp('context.history', 'full')).toContain('beforeAt')
  expect(agentMuxCommandHelp('context.sources', 'full')).toContain('order:"sent"')
  for (const field of ['page.received', 'page.written']) {
    expect(guide).toContain(field)
    expect(agentMuxCommandHelp('context.collect', 'full')).toContain(field)
  }
  for (const method of methods) {
    const command = method.replace('.', ' ')
    expect(group).toContain(command)
    expect(agentMuxCommandHelp(method, 'full')).toContain('Local user only')
    expect(guide).toContain('amux ' + command + ' --input FILE|-')
    expect(params(method, inputs[method])).toEqual(inputs[method])
    expect(parseRpcNativeResult(method, outputs[method], inputs[method])).toEqual(outputs[method])
  }
})

it('accepts unconditional source updates or an exact observed policy, never a partial comparison', () => {
  expect(params('context.source', policy)).toEqual(policy)
  const expected = inputs['context.source'].expectedPolicy
  for (const expectedPolicy of [null, {}, { enabled: true }, { retention: 'full' }, { ...expected, enabled: 1 },
    { ...expected, retention: 'none' }, { ...expected, source }, { ...expected, token: 'private' }])
    expect(() => params('context.source', { ...policy, expectedPolicy })).toThrow()
  expect(() => params('context.collect', { source, expectedPolicy: expected })).toThrow()
  expect(() => result('context.source', { ...status, ...expected }, inputs['context.source'])).toThrow()
})

it('checks a private display name on the exact source without extending identity or policy', () => {
  const displayName = '设计评审 👋'
  const request = { ...policy, displayName }
  const named = { ...status, displayName }
  expect(params('context.source', request)).toEqual(request)
  expect(result('context.source', named, request)).toEqual(named)
  expect(() => result('context.source', status, request)).toThrow()
  expect(() => result('context.source', { ...named, displayName: 'different' }, request)).toThrow()
  const original = { ...status, existing: true }
  expect(result('context.source', original, { ...request, createOnly: true })).toEqual(original)
  expect(() => result('context.source', original, request)).toThrow()
  for (const displayName of [null, 7, ' ', 'bad\nname', 'bad\ud800', 'x'.repeat(4097)]) {
    expect(() => params('context.source', { ...policy, displayName })).toThrow()
    expect(() => result('context.sources', { sources: [{ ...status, displayName }], next: null }, {})).toThrow()
  }
  expect(() => params('context.source', { ...policy, source: { ...source, displayName } })).toThrow()
  expect(() => params('context.source', { ...policy, expectedPolicy: { ...inputs['context.source'].expectedPolicy, displayName } })).toThrow()
  expect(() => params('context.collect', { source, displayName })).toThrow()
})

it('validates opaque source revisions on both mutations and every returned row', () => {
  for (const method of ['context.source', 'context.collect'] as const) {
    expect(agentMuxCommandHelp(method, 'full')).toContain('expectedRevision')
    const request = { ...inputs[method], expectedRevision: 'observed' }
    expect(params(method, request)).toEqual(request)
    for (const revision of [null, '', ' ', 0, {}, 'unsafe\nvalue']) {
      expect(() => params(method, { ...inputs[method], expectedRevision: revision })).toThrow()
      expect(() => result(method, { ...outputs[method], revision }, inputs[method])).toThrow()
    }
  }
  expect(() => result('context.sources', { sources: [{ ...status, revision: undefined }], next: null }, {})).toThrow()
})

it('requires a person even when a source and an existing Mote subscription name the same conversation', () => {
  expect(requiresLocalContextUser('context.events')).toBe(false)
  for (const method of methods) expect(requiresLocalContextUser(method), method).toBe(true)
})

it('keeps all personal methods behind the authenticated local user at the Unix service and real CLI', async () => {
  const f = await rpcOwnerFixture(['caller'])
  const call = vi.fn(async (method: keyof HumanSourceParamsMap) => outputs[method])
  const userContext = { call } as unknown as UserContextPort
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'context.sock'), coreClients: f.coreClients, userContext })
  try {
    await server.start()
    const endpoint = { transport: 'unix' as const, path: server.path }
    const agent = await connectAgentMuxRpc({ endpoint, credentials: f.credentials })
    try {
      for (const method of methods) {
        await expect(agent.call(method, inputs[method])).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      }
      expect(call).not.toHaveBeenCalled()
    } finally { agent.dispose() }
    const user = await connectAgentMuxRpc({ endpoint })
    try {
      for (const method of methods) {
        await expect(user.call(method, inputs[method])).resolves.toEqual(outputs[method])
        expect(call).toHaveBeenLastCalledWith(method, inputs[method], expect.objectContaining({ assertCurrent: expect.any(Function) }))
      }
    } finally { user.dispose() }
    const cli = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'context', 'history', '--input', '-'],
      objectCliEnvironment(f.root), JSON.stringify(inputs['context.history']), 30_000)
    expect(cli.code, cli.stdout + cli.stderr).toBe(0)
    expect(JSON.parse(cli.stdout).result).toEqual(history)
    expect(call).toHaveBeenCalledTimes(methods.length + 1)
    const sent = { source, recent:true, bodies:true, order:'sent', after:1, beforeAt:1500 }
    const sentCli = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'context', 'history', '--input', '-'],
      objectCliEnvironment(f.root), JSON.stringify(sent), 30_000)
    expect(sentCli.code, sentCli.stdout + sentCli.stderr).toBe(0)
    expect(JSON.parse(sentCli.stdout).result).toEqual(history)
    expect(call).toHaveBeenLastCalledWith('context.history', sent, expect.anything())
    for (const command of ['media-archive', 'resource'] as const) {
      const first = command === 'resource' ? { ...inputs['context.resource'], transfer:{offset:0} } : { source }
      const receipt = command === 'resource' ? { ...outputs['context.resource'], transfer:{ id:'test',offset:0,done:false } } : outputs['context.media-archive']
      call.mockResolvedValueOnce(receipt)
      const page = await runCompiledObjectCli(['--endpoint','unix:' + server.path,'context',command,'--input','-'],
        objectCliEnvironment(f.root), JSON.stringify(first), 30_000)
      expect(page.code,page.stderr).toBe(0)
      expect(JSON.parse(page.stdout).result).toEqual(receipt)
    }
  } finally {
    await server.stop()
    await f.close()
  }
}, 45_000)

it('does not trust missing, device, forwarded transport or mismatched local user authority', async () => {
  const call = vi.fn()
  const service = new AgentMuxRpcService({ userContext: { call } })
  const principal = { kind: 'user', id: `local-user:${process.getuid?.() ?? 'current'}` } as const
  for (const context of [{ transport: 'unix' }, { transport: 'unix', principal: { ...principal, kind: 'device' } },
    { transport: 'unix', principal: { ...principal, id: 'other' } }, { transport: 'http', principal }, { transport: 'relay', principal }] as const) {
    await expect(service.call('context.collect', { source }, context)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  }
  expect(call).not.toHaveBeenCalled()
})

it('rejects forged authority, platform cursors, conflicting windows and invalid bounds', () => {
  for (const method of methods) {
    for (const extra of [{ agentSessionId: 'caller' }, { subscriptionId: 'shared' }, { token: 'private' }])
      expect(() => params(method, { ...inputs[method], ...extra })).toThrow()
  }
  for (const bad of [{ from: 2, to: 1 }, { from: 0, to: 0 }, { from: 1, to: 1.5 }, { from: -1, to: 2 },
    { from: 0, to: Number.MAX_SAFE_INTEGER + 1 }, { from: 0, to: '2' }, { ...range, cursor: 'other' }, null]) {
    for (const method of ['context.collect', 'context.history'] as const)
      expect(() => params(method, { source, range: bad })).toThrow()
  }
  expect(params('context.collect', { source, restartWindow: true })).toEqual({ source, restartWindow: true })
  for (const extra of [{ restartWindow: false }, { restartWindow: true, range }, { cursor: 'raw' }])
    expect(() => params('context.collect', { source, ...extra })).toThrow()
  for (const extra of [{ enabled: 1 }, { retention: 'none' }, { source: { ...source, channelId: '' } }])
    expect(() => params('context.source', { ...policy, ...extra })).toThrow()
  expect(() => params('context.sources', { after: 'platform page' })).toThrow()
  expect(params('context.discover', { ...inputs['context.discover'], groupQuery: '  VCA  ' }))
    .toEqual({ ...inputs['context.discover'], groupQuery: 'VCA' })
  expect(() => params('context.discover', { ...inputs['context.discover'], query: 'local only' })).toThrow()
  for (const groupQuery of ['', ' '.repeat(2), 'x'.repeat(65), 'VCA\n'])
    expect(() => params('context.discover', { ...inputs['context.discover'], groupQuery })).toThrow()
  for (const extra of [{ limit: 0 }, { limit: 21 }, { after: -1 }, { after: 0.1 }])
    expect(() => params('context.history', { source, ...extra })).toThrow()
  expect(() => params('context.item', { source, sequence: 0 })).toThrow()
})

it('binds existing direct chat search to a single explicit keyword and minimised results', () => {
  const account = { adapterId: source.adapterId, accountId: source.accountId }
  const input = { ...account, directQuery: '名'.repeat(49) + '🙂' }
  expect(params('context.discover', { ...input, directQuery: '  ' + input.directQuery })).toEqual(input)
  for (const bad of [{ after: 'opaque' }, { groupQuery: 'team' }, { directQuery: ' ' }, { directQuery: 'x\n' }, { directQuery: 'x'.repeat(51) }])
    expect(() => params('context.discover', { ...input, ...bad })).toThrow()
  const page = { ...account, conversations: [{ channelId: 'oc_peer', name: 'Alex' }], next: null, refine: true }
  expect(result('context.discover', page, input)).toEqual(page)
  expect(() => result('context.discover', page, account)).toThrow()
  const partial = { ...page, partial: true }
  expect(result('context.discover', partial, input)).toEqual(partial)
  for (const bad of [{ partial: 1 }, { partial: true, conversations: [] }, { next: 'cursor' }, { refine: 'true' }, { conversations: [{ channelId: 'oc_p', email: 'private' }] },
    { conversations: Array.from({ length: 31 }, (_, i) => ({ channelId: 'oc_' + i })) }])
    expect(() => result('context.discover', { ...page, ...bad }, input)).toThrow()
})

it('matches conversation terms across names and IDs with one shared local rule', () => {
  const item = { name: 'Design 评审', channelId: 'oc_room123' }
  expect(humanConversationMatcher('  OC_ROOM123 ')(item)).toBe('id')
  expect(humanConversationMatcher('design 评审')(item)).toBe('name')
  expect(humanConversationMatcher('Design')(item)).toBe('prefix')
  expect(humanConversationMatcher(' DESign　 123 ')(item)).toBe('contains')
  expect(humanConversationMatcher('评审 room')(item)).toBe('contains')
  expect(humanConversationMatcher('design missing')(item)).toBeUndefined()
  expect(humanConversationMatcher('room')({ channelId: 'oc_room123' })).toBe('contains')
  expect([item].filter(humanConversationMatcher('   '))).toEqual([item])
})

it('binds bounded page counts to the committed personal collect response only', () => {
  const response = outputs['context.collect']
  const parse = (value: unknown) => result('context.collect', value, inputs['context.collect'])
  for (const page of [{received:0,written:0}, {received:50,written:0}, {received:50,written:50}])
    expect(parse({ ...response, page }).page).toEqual(page)
  expect(parse({ ...status, range })).not.toHaveProperty('page')
  for (const page of [null, undefined, {}, {received:1}, {received:0,written:1}, {received:51,written:1},
    {received:1.5,written:0}, {received:1,written:-1}, {received:1,written:0,cursor:'private'}])
    expect(() => parse({ ...response, page })).toThrow()
  for (const changed of [{ enabled:false }, { collectedAt:null }, { issue:'retry' }, {source:other}])
    expect(() => parse({ ...response, ...changed })).toThrow()
  expect(() => result('context.source', response, policy)).toThrow()
  expect(() => result('context.sources', { sources:[response],next:null }, {})).toThrow()
})

it('keeps both connector identities distinct and verifies source, policy and paging receipts', () => {
  const connectors = outputs['context.connectors'].connectors
  for (const extra of [{ identity: 'either' }, { token: 'private' }, { capabilities: ['unknown'] }, { capabilities: ['send', 'send'] }])
    expect(() => result('context.connectors', { connectors: [{ ...connectors[0], ...extra }] }, {})).toThrow()
  expect(() => result('context.connectors', { connectors: [...connectors, connectors[0]] }, {})).toThrow()
  for (const extra of [{ source: other }, { retention: 'full' }, { enabled: false }, { coverage: 'complete' }, { range: {} },
    { more: 1 }, { issue: false }, { collectedAt: -1 }, { token: 'private' }])
    expect(() => result('context.source', { ...status, ...extra }, policy)).toThrow()
  expect(() => result('context.collect', { ...status, source: other }, { source })).toThrow()
  expect(() => result('context.collect', status, { source, range })).toThrow()
  expect(() => result('context.collect', { ...status, range: { ...range, to: range.to + 1 } }, { source, range })).toThrow()
  const rows = Array.from({ length: 51 }, (_, i) => ({ ...status, source: { ...source, channelId: String(i) } }))
  expect(result('context.sources', { sources: rows.slice(0, 50), next: rows[49]!.source }, {}).sources).toHaveLength(50)
  for (const page of [{ sources: rows, next: null }, { sources: [status, status], next: null },
    { sources: [status], next: other }, { sources: [], next: source }])
    expect(() => result('context.sources', page, {})).toThrow()
  expect(() => result('context.sources', { sources: [status], next: null }, { after: source })).toThrow()
})

it('binds history to the exact source, half-open range, page limit, cursor and item sequence', () => {
  const request = inputs['context.history']
  const rows = [{ ...preview, sequence: 2 }, preview]
  for (const extra of [{ source: other }, { events: rows }, { next: 4 }, { events: [], next: 1 }])
    expect(() => parseRpcNativeResult('context.history', { ...history, ...extra }, request)).toThrow()
  for (const extra of [{ at: range.to }, { at: range.from - 1 }, { text: 'a'.repeat(241) }, { sequence: 1 }, { truncated: 'true' }])
    expect(() => result('context.history', { ...history, events: [{ ...preview, ...extra }] }, request)).toThrow()
  expect(() => result('context.history', { source, events: rows.reverse(), next: null }, { source })).toThrow()
  for (const extra of [{ source: other }, { sequence: 2 }, { event: { ...event, token: 'private' } }])
    expect(() => result('context.item', { ...outputs['context.item'], ...extra }, inputs['context.item'])).toThrow()
})

it('preserves edits and rejects content in deleted or metadata-only signals at both receipt depths', () => {
  expect(parseContextSignal(event)).toEqual(event)
  for (const extra of [{ deleted: false }, { retained: 'full' }, { updatedAt: -1 }, { updatedAt: 1.5 }])
    expect(() => parseContextSignal({ ...event, ...extra })).toThrow()
  for (const marker of [{ deleted: true }, { retained: 'metadata' }]) {
    const safe = { ...event, text: '', ...marker }
    expect(parseContextSignal(safe)).toEqual(safe)
    for (const extra of [{ text: 'private' }, { mentions: ['person'] }, { resources: ['file'] }]) {
      const leaked = { ...safe, ...extra }
      expect(() => result('context.item', { source, sequence: 3, event: leaked }, inputs['context.item'])).toThrow()
      expect(() => result('context.history', { ...history, events: [{ ...preview, ...leaked }] }, { source })).toThrow()
    }
  }
})

it('accepts source previews only on request and keeps the original source policy shape strict', () => {
  const request = params('context.sources', { previews: true, source })
  const list = { sources: [{ ...status, latest: preview }], next: null }
  expect(parseRpcNativeResult('context.sources', list, request)).toEqual(list)
  expect(() => result('context.sources', list, { source })).toThrow()
  expect(() => result('context.source', list.sources[0], policy)).toThrow()
  expect(() => params('context.sources', { previews: false })).toThrow()
  for (const latest of [null, { ...preview, text: 'a'.repeat(241) }, { ...preview, sequence: 0 }, { ...preview, hooks: [] }])
    expect(() => result('context.sources', { sources: [{ ...status, latest }], next: null }, request)).toThrow()
})

it('binds newest-first cursors and bounded exact-version receipts to personal history only', () => {
  const request = params('context.history', { source, recent: true, after: 5, range })
  const hit = { receiptId: 5, subscriptionId: 'one', at: 1222, event: 'group', status: 'accepted' }
  const page = { source, events: [{ ...preview, sequence: 4, hooks: [hit] }, preview], next: 3 }
  expect(parseRpcNativeResult('context.history', page, request)).toEqual(page)
  expect(() => result('context.history', { ...page, events: [page.events[0]] ,next: null }, { source })).toThrow()
  for (const args of [{ recent: 'true' }, { recent: true, after: 0 }, { recent: true, limit: 21 }])
    expect(() => params('context.history', { source, ...args })).toThrow()
  for (const bad of [{ next:4 }, { events:page.events.slice().reverse() }, { events:[{ ...preview, sequence:5 }, preview] }])
    expect(() => result('context.history', { ...page, ...bad }, request)).toThrow()
  const invalidHooks = [
    [], [hit, hit], [hit, { ...hit, receiptId:6, subscriptionId:'two' }],
    ...[{ at:-1 }, { subscriptionId:'' }, { receiptId:0 }, { status:'done' }, { event:'everything' }, { prompt:'private' }]
      .map(fields => [{ ...hit, ...fields }])
  ]
  const hooks = Array.from({ length: 6 }, (_, i) => ({ ...hit, subscriptionId:'s'+i, receiptId: 6-i }))
  for (const bad of [{ moreHooks:true }, { moreHooks:true, hooks:[hit] }, { hooks }, { hooks:[hit], deleted:true, text:'' },
    ...invalidHooks.map(hooks => ({ hooks }))])
    expect(() => result('context.history', { ...history, events:[{ ...preview, ...bad }] }, request)).toThrow()
  const full = { ...history, events:[{ ...preview, hooks:hooks.slice(0,5), moreHooks:true }] }
  expect(result('context.history', full, request)).toEqual(full)
})

it('uses the exact sent timestamp and sequence together for conversation order', () => {
  const base = { source, recent:true, order:'sent' } as const
  const cursor = { ...base, beforeAt:1200, after:2 }
  for (const request of [base, cursor, { ...cursor, beforeAt:0 }])
    expect(params('context.history', request)).toEqual(request)
  for (const bad of [{ order:'sent' }, { recent:true, beforeAt:1200, after:2 }, { ...base, order:'local' },
    { ...base, after:2 }, { ...base, beforeAt:1200 }, { ...cursor, after:0 },
    ...[-1, 0.5, 2 ** 53, undefined, null, '1'].map(beforeAt => ({ ...cursor, beforeAt }))])
    expect(() => params('context.history', { source, ...bad })).toThrow()
  const tie = { ...preview, sequence:1, at:1200 }
  const page = { source, events:[tie, preview], next:preview.sequence }
  expect(parseRpcNativeResult('context.history', page, cursor)).toEqual(page)
  for (const events of [[{ ...tie, at:1201 }], [{ ...tie, sequence:2 }], [{ ...tie, sequence:3 }],
    [tie, { ...preview, sequence:1 }], [preview, tie], [tie, { ...preview, at:1200 }]])
    expect(() => result('context.history', { source, events, next:null }, cursor)).toThrow()
  expect(() => result('context.history', { ...page, next:tie.sequence }, cursor)).toThrow()
  const request = params('context.sources', { source, previews:true, order:'sent' })
  for (const bad of [{ order:'sent' }, { previews:true, order:'at' }, { previews:true, beforeAt:0 }])
    expect(() => params('context.sources', bad)).toThrow()
  const latest = { ...status, latest:tie, savedSpan:{ earliestAt:1000, latestAt:1200 } }
  const list = { sources:[latest], next:null }
  expect(parseRpcNativeResult('context.sources', list, request)).toEqual(list)
  const earlier = { sources:[{ ...latest, latest:preview }], next:null }
  expect(() => result('context.sources', earlier, request)).toThrow()
  expect(result('context.sources', earlier, { source, previews:true })).toEqual(earlier)
})

it('negotiates scheduled personal history without granting an unknown or on-demand reader broader access', () => {
  const capabilities = ['history', 'on-demand', 'scheduled-history'] as const
  const acceptCapabilities = ['scheduled-history']
  const directory = { connectors: [{ identity: 'human', adapterId: source.adapterId, capabilities }] }
  const page = { sources: [{ ...status, capabilities }], next: null }
  const read = { source, includeCapabilities: true, acceptCapabilities }
  expect(parseRpcNativeResult('context.connectors', directory, { acceptCapabilities })).toEqual(directory)
  expect(parseRpcNativeResult('context.sources', page, read)).toEqual(page)
  for (const legacy of [{}, { acceptCapabilities: ['message-reactions'] }]) {
    expect(() => parseRpcNativeResult('context.connectors', directory, legacy)).toThrow()
    expect(() => parseRpcNativeResult('context.sources', page, { source, includeCapabilities: true, ...legacy })).toThrow()
    const visible = contextCapabilitiesForReader(capabilities, legacy.acceptCapabilities)
    expect(visible).toEqual(['history', 'on-demand'])
    expect(supportsPersonalChecks(visible)).toBe(false)
  }
  expect(supportsPersonalChecks(undefined)).toBe(false)
  expect(supportsPersonalChecks(['on-demand', 'scheduled-history'])).toBe(false)
  expect(supportsPersonalChecks(capabilities)).toBe(true)
  expect(supportsPersonalChecks(['history'])).toBe(true)
  expect(supportsPersonalChecks(['document'])).toBe(true)
  expect(() => params('context.source', { ...policy, continuous: true, acceptCapabilities })).toThrow()
})

it('confines channel capabilities to an explicitly requested directory projection', () => {
  const request = params('context.sources', { source, includeCapabilities: true })
  const page = (capabilities: unknown) => ({ sources: [{ ...status, capabilities }], next: null })
  for (const capabilities of [[], ['document'], ['history', 'on-demand', 'document']]) {
    expect(parseRpcNativeResult('context.sources', page(capabilities), request)).toEqual(page(capabilities))
    expect(() => result('context.sources', page(capabilities), { source })).toThrow()
    expect(() => result('context.source', { ...status, capabilities }, policy)).toThrow()
    expect(() => params('context.source', { ...policy, capabilities })).toThrow()
  }
  const missing = { sources: [status], next: null }
  expect(result('context.sources', missing, request)).toEqual(missing)
  for (const value of [null, false, 0, 'document', ['unknown'], ['document', 'document'], [{}]]) {
    expect(() => params('context.sources', { includeCapabilities: value })).toThrow()
    expect(() => result('context.sources', page(value), request)).toThrow()
  }
})

it('negotiates an all-history first window only when adding an enabled source', () => {
  const request = { source, enabled: true, retention: 'full', createOnly: true, initialHistory: 'all' }
  expect(params('context.source', request)).toEqual(request)
  for (const invalid of [{ enabled:false }, {createOnly:undefined}, {initialHistory:true}, {initialHistory:'all-time'}, {expectedRevision:'later'}])
    expect(() => params('context.source', { ...request, ...invalid })).toThrow()
  const capabilities = ['history','all-history'] as const
  expect(contextCapabilitiesForReader(capabilities)).toEqual(['history'])
  expect(contextCapabilitiesForReader(capabilities,['all-history'])).toEqual(capabilities)
})

it('negotiates automatic check progress separately from the saved policy and a manual date window', () => {
  const request = { source, includeCheckStatus: true } as const
  const automatic = { ...status, continuous: true, coverage: 'partial', range, issue: 'Backfill needs attention.' }
  const page = (checkStatus: unknown, row = automatic) => ({ sources: [{ ...row, checkStatus }], next: null })
  expect(params('context.sources', request)).toEqual(request)
  expect(() => params('context.sources', { includeCheckStatus: false })).toThrow()
  for (const snapshot of [{ nextAt: 0 }, { startedAt: 100 }, { issue: 'Read failed.', nextAt: 200 },
    { lastSuccessAt: 120, received: 0, written: 0, more: false, nextAt: 60100 },
    { lastSuccessAt: 180, received: 50, written: 2, more: true, startedAt: 220 }]) {
    const listed = page(snapshot)
    expect(parseRpcNativeResult('context.sources', listed, request)).toEqual(listed)
    expect(() => result('context.sources', listed, { source })).toThrow()
    expect(() => result('context.sources', page(snapshot, { ...automatic, continuous: false }), request)).toThrow()
    expect(() => result('context.source', listed.sources[0], policy)).toThrow()
  }
  const legacy = { sources: [automatic], next: null }
  expect(result('context.sources', legacy, request)).toEqual(legacy)
  for (const malformed of [null, { startedAt: -1 }, { nextAt: Number.MAX_SAFE_INTEGER }, { issue: '' },
    { more: 1 }, { written: 0, received: 0 }, { lastSuccessAt: 100, received: 3 },
    { lastSuccessAt: 100, received: 1, written: 2 }, { lastSuccessAt: 100, received: 51, written: 2 },
    { cursor: 'private' }]) expect(() => result('context.sources', page(malformed), request)).toThrow()
})

it('checks local media quota, policy revisions and receipts on the exact source', () => {
  const method = 'context.media-archive'
  const update = {enabled:true,expectedRevision:0,quotaBytes:1048576}
  const input = params(method,{source,update})
  const status = { ...outputs[method], revision:1, enabled:true, state:'running' }
  expect(result(method,status,input)).toEqual(status)
  for (const patch of [{quotaBytes:1048575},{quotaBytes:Infinity},{expectedRevision:-1},{enabled:1},{path:'bad'}])
    expect(() => params(method,{source,update:{...update,...patch}})).toThrow()
  expect(() => params(method,{...input,rescan:true})).toThrow()
  for (const patch of [{source:other},{quotaBytes:2048576},{count:1},{revision:0},{state:'off'},{state:'error'}])
    expect(() => result(method,{...status,...patch},input)).toThrow()
})

it('validates stream targets, offsets, terminal frames and the actual decoded byte limit', () => {
  const target = inputs['context.resource']
  for (const transfer of [{ offset:1 }, { offset:'0' }, { offset:-1,id:'t' }, { offset:0,cancel:true }, { offset:0, url:'bad' }])
    expect(() => params('context.resource',{...target,transfer})).toThrow()
  expect(() => params('context.resource',{...target,transfer:{offset:0},purpose:'preview'})).toThrow()
  const transfer = { id:'abc', offset:12 }
  const input = params('context.resource',{...target,transfer})
  const chunk = { ...outputs['context.resource'], transfer:{...transfer,done:false} }
  expect(result('context.resource',chunk,input)).toEqual(chunk)
  for (const patch of [{base64:''}, {base64:Buffer.alloc(256 * 1024 + 1).toString('base64')}, {mimeType:'image/png'},
    {transfer:{...transfer,done:true}},{transfer:{...chunk.transfer,id:'other'}},{transfer:{...chunk.transfer,offset:10}},
    {transfer:{...chunk.transfer,pending:true}},{transfer:{...chunk.transfer,cancelled:true}}, {transfer:undefined}])
    expect(() => result('context.resource',{...chunk,...patch},input)).toThrow()
  expect(() => result('context.resource',chunk,target)).toThrow()
  expect(() => result('context.resource',{...chunk,base64:'',transfer:{ id:'a',offset:0,done:true }},{...target,transfer:{offset:0}})).toThrow()
})


it('binds private edit pages to the current version and accepts only descending bounded comparison text', () => {
  const method = 'context.versions'
  const input = inputs[method], page = outputs[method], first = page.versions[0]!
  for (const extra of [{ sequence:0 },{ before:0 },{ before:4 },{ limit:0 },{ limit:21 },{ rich:true }])
    expect(() => params(method, { ...input, ...extra })).toThrow()
  const older = { ...first, sequence:2, updatedAt:1200, truncated:true }
  const request = params(method, { ...input, before:3, limit:1 })
  const next = { ...page, versions:[older], next:2 }
  expect(parseRpcNativeResult(method,next,request)).toEqual(next)
  expect(result(method,{ ...page, versions:[] },request)).toMatchObject({ next:null })
  expect(() => result(method,page,request)).toThrow()
  expect(() => result(method,next,input)).toThrow()
  for (const patch of [
    { source:other }, { sequence:2 }, { versions:[] }, { versions:[first,first] }, { next:1 },
    { versions:[first,{ ...older, at:99 }] }, { versions:[{ ...first, resources:['secret'] }] },
    { versions:[{ ...first, truncated:false }] }, { versions:[{ ...first, text:'x'.repeat(16_385) }] }
  ]) expect(() => result(method,{ ...page, ...patch },input)).toThrow()
})

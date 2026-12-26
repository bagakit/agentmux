import { expect, it } from 'vitest'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { parseUserContextParams as params, parseUserContextResult as result, requiresLocalContextUser } from '../src/context/amux.js'
import { formatAmuxObjectLink } from '../src/sharing.js'

const source = { adapterId: 'fixture', accountId: 'account', channelId: 'chat' }
const message = { sequence: 1, id: 'original' }
const chat = { kind: 'human-chat' as const, chatId: '123456789ABC' }
const link = { url: formatAmuxObjectLink(chat) }
const detail = { url: formatAmuxObjectLink({ ...chat, messageId: '123456789DEF' }) }

it('limits both personal address methods to the original local user', () => {
  for (const m of ['context.link', 'context.resolve-link'] as const) {
    expect(requiresLocalContextUser(m)).toBe(true)
    expect(agentMuxCommandHelp(m, 'full')).toContain('Local user only')
  }
  for (const [address, url] of [[{source}, link], [{source, message}, detail]] as const) {
    expect(params('context.link', address)).toEqual(address)
    expect(params('context.resolve-link', url)).toEqual(url)
    expect(result('context.link', url, address)).toEqual(url)
    expect(result('context.resolve-link', address, url)).toEqual(address)
  }
})

it('rejects invented credentials and ambiguous or malformed targets on either side of the wire', () => {
  for (const address of [
    { source, grant: true }, { source: { ...source, token: 'secret' } }, { source, message: null },
    ...[{ id: 'm' }, { sequence: 1 }, { ...message, id: '' }, { ...message, sequence: 0 },
      { ...message, sequence: 1.25 }, { ...message, text: 'body' }].map(message => ({ source, message }))
  ]) {
    expect(() => params('context.link', address)).toThrow(expect.objectContaining({code:'INVALID_CONTROL_REQUEST'}))
    expect(() => result('context.resolve-link', address, detail)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
  }
  for (const input of [{ url: 'amux://agent/123456789ABC' }, { url: link.url + '?extra' }, { ...link, source }, {url: 3}]) {
    expect(() => params('context.resolve-link', input)).toThrow(expect.objectContaining({code:'INVALID_CONTROL_REQUEST'}))
    expect(() => result('context.link', input, { source })).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
  }
  for (const [address, url] of [[{source}, detail], [{source, message}, link]] as const) {
    expect(() => result('context.link', url, address)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
    expect(() => result('context.resolve-link', address, url)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
  }
})

it('routes only a single valid archive address through the compiled focus CLI', async () => {
  const { ObjectCliProbe } = await import('./helpers/object-cli-rpc.js')
  const probe = new ObjectCliProbe()
  try {
    await probe.start()
    const run = (...flags: string[]) => probe.run(['app', 'focus', '--human-chat', detail.url, ...flags])
    expect(JSON.parse((await run()).stderr).error.code).toBe('CLI_ROUTE_PROBE')
    expect(probe.requests).toEqual([expect.objectContaining({ method: 'app.focus', params: expect.objectContaining({
      target: { ...chat, messageId: '123456789DEF' }, inputPolicy: 'preserve'
    }) })])
    expect(JSON.parse((await run('--surface','survey')).stderr).error.code).toBe('INVALID_CLI_ARGUMENT')
    expect(probe.requests).toHaveLength(1)
  } finally { await probe.stop() }
})

it('requires visible evidence of the exact personal archive target in focus receipts', async () => {
  const { parseDesktopFocusRequest, parseDesktopFocusSuccessReceipt } = await import('../src/desktop-focus-parser.js')
  const { focusFacts } = await import('./fixtures/desktop-focus-facts.js')
  const metadata = { schemaVersion: 5, requestId: 'chat', operation: 'focus' }
  const target = { ...chat, messageId: '123456789DEF' }
  const request = parseDesktopFocusRequest({ ...metadata, target })
  const { operation: _op, ...facts } = focusFacts(request)
  const humanChat = { chatId: target.chatId, messageId: target.messageId }
  const result = { ...facts, navigation: { ...facts.navigation, selection: { ...facts.navigation.selection,
    mainSurface: 'human-context', surface: 'human-context' } },
    presentation: { ...facts.presentation, state: 'main-visible', provenance: 'observed', tabId: null, regionId: null, humanChat } }
  const receipt = { ...metadata, ok: true, result }
  expect(parseDesktopFocusSuccessReceipt(receipt)).toEqual(receipt)
  for (const change of [{ humanChat: { chatId: target.chatId } }, { state: 'covered' }, { humanChat: { ...humanChat, chatId: 'abcdef123456' } }])
    expect(() => parseDesktopFocusSuccessReceipt({ ...receipt, result: { ...result, presentation: { ...result.presentation, ...change } } })).toThrow()
  expect(() => parseDesktopFocusRequest({ ...metadata, target: { ...target, source } })).toThrow()
})

it('pins one locally approved message and rejects aliases, unrequested data and a different receipt', () => {
  const approval = { ...detail, agentSessionId: '123456789XYZ', sequence: 5, allow: true }
  const receipt = { ...detail, agentSessionId: approval.agentSessionId, sequence: 5, allowed: true, expiresAt: 10000 }
  const saved = { ...detail, sequence: 5, kind: 'text', at: 20, text: 'saved', truncated: false, hasParent: true, hasThreadKey: false }
  expect(params('context.share-link', approval)).toEqual(approval)
  expect(params('context.read-link', detail)).toEqual(detail)
  expect(result('context.share-link', receipt, approval)).toEqual(receipt)
  expect(result('context.read-link', saved, detail)).toEqual(saved)
  for (const value of [link, approval, { ...detail, previous: true }, { url: detail.url + '?thread=1' }])
    expect(() => params('context.read-link', value)).toThrow(expect.objectContaining({code:'INVALID_CONTROL_REQUEST'}))
  for (const value of [detail, { ...approval, ...link }, { ...approval, sequence: 0 }, { ...approval, agentSessionId: 'x' }, { ...approval, allow: 1 }])
    expect(() => params('context.share-link', value)).toThrow(expect.objectContaining({code:'INVALID_CONTROL_REQUEST'}))
  for (const diff of [{ ...link }, { sequence: 6 }, { expiresAt: null }, { agentSessionId: '123456789DEF' }, { allowed: false }, {text:'no'}])
    expect(() => result('context.share-link', { ...receipt, ...diff }, approval)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
  for (const diff of [{ ...link }, { source }, { text: 'x'.repeat(16385) }, { kind: 'document' }, { hasParent: 1 }, { hasThreadKey: null }, { updatedAt: -1 }])
    expect(() => result('context.read-link', { ...saved, ...diff }, detail)).toThrow(expect.objectContaining({code:'CONTROL_PROTOCOL_ERROR'}))
})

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

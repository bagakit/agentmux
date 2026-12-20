import { fixturePath } from './helpers/fixture-values.js'
import { describe, expect, it } from 'vitest'
import { formatAmuxSharing, formatSessionAddress, formatRegionAddress, formatTabAddress,
  formatSpaceAddress, formatZoneAddress, formatMoteAddress, formatHostAddress, formatAmuxObjectLink, parseAmuxObjectLink, type AmuxObjectLinkTarget } from '../src/sharing.js'

describe('amux object sharing', () => {
  it('keeps chat and message addresses opaque and canonical', () => {
    const chat = { kind: 'human-chat' as const, chatId: 'Kzd5Qt1abCSX' }
    const url = 'amux://context/human/chat/Kzd5Qt1abCSX'
    expect(formatAmuxObjectLink(chat)).toBe(url)
    expect(parseAmuxObjectLink(url)).toEqual(chat)
    const message = { ...chat, messageId: 'RZKvsfW7q8xy' }
    expect(formatAmuxObjectLink(message)).toBe(url + '/message/RZKvsfW7q8xy')
    expect(parseAmuxObjectLink(formatAmuxObjectLink(message))).toEqual(message)
    for (const value of [url + '/message/', url + '/message/01', url + '/other', url + '?access=read', url + '#text', url.replace('K', '%4B')])
      expect(() => parseAmuxObjectLink(value)).toThrow()
    expect(() => formatAmuxObjectLink({ ...chat, chatId: 'account/channel' })).toThrow()
  })

  it('round-trips one original Group and rejects authority or execution additions', () => {
    const original = { kind: 'mote-group' as const, groupId: 'original/group' }
    expect(formatAmuxObjectLink(original)).toBe('amux://mote-group/original%2Fgroup')
    expect(parseAmuxObjectLink('amux://mote-group/original%2Fgroup')).toEqual(original)
    for (const link of ['amux://mote-group/original/thread/later', 'amux://mote-group/original?runtime=other', 'amux://mote-group/%6Friginal'])
      expect(() => parseAmuxObjectLink(link)).toThrow()
  })
  it('keeps published aliases separate from original Runtime and nested resource identities', () => {
    for (const runtimeId of [undefined, 'Original/Runtime ?#']) {
      const base = { alias: 'studio-mac', ...(runtimeId === undefined ? {} : { runtimeId }) }
      for (const resource of [undefined, { kind: 'agent' as const, agentSessionId: 'SID/Original' }, { kind: 'capsule' as const, capsuleId: 'CID ?#' }]) {
        const address = { ...base, ...(resource === undefined ? {} : { resource }) }
        expect(parseAmuxObjectLink(formatHostAddress(address))).toEqual({ kind: 'host', ...address })
      }
    }
    expect(formatHostAddress({ alias: 'studio-mac', runtimeId: 'Original' })).toBe('amux://host/studio-mac?runtime=Original')
    for (const raw of ['amux://host/Studio', 'amux://host/studio/', 'amux://host/%73tudio', 'amux://host/studio/agent/',
      'amux://host/studio/agent/%2f', 'amux://host/studio?runtime=', 'amux://host/studio?runtime=A&exec=run',
      'amux://host/studio?runtime=A#x', 'amux://host/studio/terminal/ID', 'amux://host/studio/agent/A/thread/B']) {
      expect(() => parseAmuxObjectLink(raw), raw).toThrow()
    }
  })
  it('copies one original typed link without metadata, instructions or a guessed location', () => {
    expect(formatSessionAddress('original')).toBe('amux://agent/original')
    expect(formatRegionAddress('region:original')).toBe('amux://region/region%3Aoriginal')
    expect(formatTabAddress('tab:original')).toBe('amux://tab/tab%3Aoriginal')
    expect(formatSpaceAddress({ spaceId: 'space/original' })).toBe('amux://space/space%2Foriginal')
    expect(formatZoneAddress({ zoneId: 'zone/original' })).toBe('amux://zone/zone%2Foriginal')
    const unrelated = { spaceId: 'original', kind: 'agent', agentSessionId: 'other', label: 'ID: forged' }
    expect(formatSpaceAddress(unrelated)).toBe('amux://space/original')
  })

  it('round-trips opaque original identities independently for all five object kinds', () => {
    for (const id of ['original', '中文 🍃', ("[\"host\",\"" + (fixturePath("root/topic")) + "\"]"), 'a?b#c%d|e', "a'b", '\n']) {
      const targets: AmuxObjectLinkTarget[] = [{ kind: 'agent', agentSessionId: id }, { kind: 'region', regionId: id },
        { kind: 'tab', tabId: id }, { kind: 'space', spaceId: id }, { kind: 'zone', zoneId: id }]
      expect(targets).toHaveLength(5)
      for (const target of targets) expect(parseAmuxObjectLink(formatAmuxObjectLink(target))).toEqual(target)
    }
    expect(parseAmuxObjectLink('amux://agent/a%2Fb%25%20%23')).toEqual({ kind: 'agent', agentSessionId: 'a/b% #' })
  })

  it('rejects unknown kinds, executable additions and noncanonical or malformed identities', () => {
    const invalid = ['amux://run/S', 'amux://agent/', 'amux://zone/A/B', 'amux://agent/A?text=run',
      'amux://space/A#x', 'amux://user@zone/A', 'amux://zone:80/A', 'amux://zone/%',
      'amux://zone/%FF', 'amux://zone/%41', 'amux://zone/%2f', 'amux://ZONE/A', ' amux://zone/A', 'https://zone/A']
    expect(invalid).toHaveLength(14)
    for (const raw of invalid) expect(() => parseAmuxObjectLink(raw), raw).toThrow()
    expect(() => parseAmuxObjectLink(null as unknown as string)).toThrow()
    expect(() => formatAmuxObjectLink({ kind: 'zone', zoneId: '' })).toThrow()
    expect(() => formatAmuxObjectLink({ kind: 'unknown', zoneId: 'S' } as unknown as AmuxObjectLinkTarget)).toThrow()
  })

  it('keeps File and Browser content sharing byte-for-byte in its original frame', () => {
    const original = ' path:3-9\n\n```ts\n  x\n```\n'
    expect(formatAmuxSharing('File', original)).toBe('--- amux : File ---\n' + original + '\n-----')
    expect(formatAmuxSharing('Browser', original)).toBe('--- amux : Browser ---\n' + original + '\n-----')
  })

  it('addresses a persistent Mote independently of its current Agent and scopes each thread to its original Space', () => {
    const spaceId = '["original-host","identity/directory"]', eventId = 'work/thread ?#中文'
    const main = formatMoteAddress({ spaceId }), thread = formatMoteAddress({ spaceId, eventId })
    expect(main).toBe(`amux://mote/${encodeURIComponent(spaceId)}`)
    expect(thread).toBe(`${main}/thread/${encodeURIComponent(eventId)}`)
    expect(parseAmuxObjectLink(main)).toEqual({ kind: 'mote', spaceId })
    expect(parseAmuxObjectLink(thread)).toEqual({ kind: 'mote', spaceId, eventId })
    expect(formatMoteAddress({ spaceId: 'another-host-same-topic', eventId })).not.toBe(thread)
    expect(() => formatMoteAddress({ spaceId, eventId: '' })).toThrow()
    const invalid = ['amux://mote/A/thread/', 'amux://mote/A/agent/B', 'amux://mote/A/B',
      'amux://mote/A/thread/%42', 'amux://mote/A/thread/%2f', 'amux://mote/A/thread/%ZZ',
      'amux://mote/A?host=other', 'amux://mote/A/thread/B?host=other', 'amux://mote/A/thread/B#x',
      'amux://agent/A/thread/B', 'amux://space/A/thread/B', `${thread}/`]
    expect(invalid).toHaveLength(12)
    for (const uri of invalid) expect(() => parseAmuxObjectLink(uri), uri).toThrow()
  })
})

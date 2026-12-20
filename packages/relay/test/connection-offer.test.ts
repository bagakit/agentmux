import { describe, expect, it } from 'vitest'
import { buildRelayWebSocketUrl, parseHostPort } from '../src/daemon-endpoints.js'
import { connectionOfferUrl, connectionLinkUrl, hasConnectionOffer, parseConnectionLinkUrl, parseConnectionOffer, parseConnectionOfferUrl, type ConnectionOffer } from '../src/connection-offer.js'

const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i * 7 + 3)).toString('base64')
const offer = (serverId: string, endpoint: string, useTls = false): ConnectionOffer => ({ v: 2, serverId, daemonPublicKeyB64: key, relay: { endpoint, useTls } })

it('keeps bounded, distinct alternate addresses within the original offer transport policy', () => {
  const original = offer('original-host', '10.0.0.2:8443')
  const alternate = (endpoint: string, useTls = false) => ({ endpoint, useTls })
  const enriched = { ...original, alternateRelays: [alternate('10.0.0.3:8443'), alternate('gateway.example.test', true)] }
  expect(parseConnectionOffer(enriched)).toEqual(enriched)
  expect(parseConnectionOffer(original)).toEqual(original)
  for (const endpoints of [
    ['10.0.0.2:8443'], ['10.0.0.3:8443', '10.0.0.3:8443'], ['203.0.113.4:8443'],
    ['10.0.0.3:8443/elsewhere'], ['10.0.0.3:8443#fragment'], ['user@10.0.0.3:8443'],
    ['10.0.0.3:8443', '10.0.0.4:8443', '10.0.0.5:8443', '10.0.0.6:8443']
  ]) expect(() => parseConnectionOffer({ ...original, alternateRelays: endpoints.map(endpoint => alternate(endpoint)) })).toThrow()
  expect(() => parseConnectionOffer({ ...original, alternateRelays: [{ ...alternate('10.0.0.3:8443'), arbitrary: true }] })).toThrow()
})

describe('the compact phone connection link', () => {
  it.each([
    ['https://gateway.example.test/', 'gateway.example.test', 'wss://gateway.example.test'],
    ['https://mobile.example.test/', 'gateway.example.test', 'wss://gateway.example.test'],
    ['https://mobile.example.test/', 'gateway.example.test:443', 'wss://gateway.example.test'],
    ['https://[2001:db8::1]/', '[2001:db8::1]', 'wss://[2001:db8::1]'],
    ['https://gateway.example.test:8444/', 'gateway.example.test:8444', 'wss://gateway.example.test:8444'],
    ['http://localhost/', 'localhost', 'ws://localhost'],
    ['http://[::1]:8080/', '[::1]:8080', 'ws://[::1]:8080']
  ])('dials the original scoped endpoint from %s through %s', (page, endpoint, expectedOrigin) => {
    const original = { ...offer('original-host', endpoint, page.startsWith('https:')), originPeerId: 'a'.repeat(64) }
    const parsed = parseConnectionOfferUrl(connectionOfferUrl(page, original))!
    const url = new URL(buildRelayWebSocketUrl({ ...parsed.relay, role: 'client', serverId: parsed.serverId, originPeerId: parsed.originPeerId }))
    expect(url.origin + url.pathname).toBe(expectedOrigin + '/ws')
    expect(Object.fromEntries(url.searchParams)).toEqual({ role: 'client', serverId: original.serverId, v: '2', originPeerId: original.originPeerId })
  })

  it('keeps explicit host:port parsing strict and refuses non-authorities when dialing', () => {
    expect(() => parseHostPort('gateway.example.test')).toThrow()
    for (const endpoint of ['', ':443', 'host:', 'host:0', 'host:65536', 'user@host', 'host/path', 'host?query', 'host#fragment', 'host\\path']) {
      expect(() => buildRelayWebSocketUrl({ endpoint, useTls: true, role: 'client', serverId: 'original-host' })).toThrow()
    }
  })

  it('round-trips the full key and exact Host identity, and omits a Relay endpoint equal to the page', () => {
    const value = offer('ff7c2a51-0d4e-4f3b-9a8c-1b2c3d4e5f60', '10.20.30.100:8443')
    const url = connectionOfferUrl('http://10.20.30.100:8443/', value)
    expect(url.length).toBeLessThanOrEqual(125)
    expect(url).not.toContain('offer=')
    expect(hasConnectionOffer(url)).toBe(true)
    expect(parseConnectionOfferUrl(url)).toEqual(value)
    // A 12-character object ID makes it shorter still.
    expect(connectionOfferUrl('http://10.20.30.100:8443/', offer('Ab3dEf6hJk9m', '10.20.30.100:8443')).length).toBeLessThanOrEqual(92)
  })

  it('writes out a Relay on another host, and keeps TLS from the page', () => {
    const remote = offer('Ab3dEf6hJk9m', 'relay.example.org', true)
    const url = connectionOfferUrl('https://app.example.org/mobile/', remote)
    expect(parseConnectionOfferUrl(url)).toEqual(remote)
    // A plain local Relay behind an HTTPS page cannot be expressed, because TLS follows the page.
    expect(() => connectionOfferUrl('https://app.example.org/', offer('Ab3dEf6hJk9m', '10.0.0.5:8443', false))).toThrow(/same TLS/)
  })

  it('reads every field its encoder can write, including a long Host identity and an international Relay name', () => {
    const endpoint = ['a'.repeat(62), 'b'.repeat(62), 'c'.repeat(62), 'd'.repeat(62)].join('.')
    for (const value of [offer('h'.repeat(160), endpoint, true), offer('Ab3dEf6hJk9m', '例子.测试', true)]) {
      const url = connectionOfferUrl('https://app.example.org/', value)
      let parsed: ConnectionOffer | null = null
      expect(() => { parsed = parseConnectionOfferUrl(url) }).not.toThrow()
      expect(parsed).toEqual(value)
    }
  })

  it('recognises the format byte before validating the rest, so damage does not select a saved connection', () => {
    for (const endpoint of ['10.0.0.2:8443', '10.0.0.3:8443']) {
      const url = connectionOfferUrl('http://10.0.0.2:8443/', offer('Ab3dEf6hJk9m', endpoint))
      const page = url.slice(0, url.indexOf('#') + 1), fragment = new URL(url).hash.slice(1)
      for (const damaged of [fragment.slice(0, 2), fragment.slice(0, 20), fragment + '=', fragment.slice(0, 10) + '!' + fragment.slice(11)]) {
        expect(hasConnectionOffer(page + damaged)).toBe(true)
        expect(() => parseConnectionOfferUrl(page + damaged)).toThrow('Invalid connection link.')
      }
    }
    // A scoped origin adds bit 0x08 to either endpoint encoding. A damaged
    // explicit offer must never be mistaken for an absent offer.
    const explicit = new Set([2, 3, 4, 5, 6, 7, 10, 11])
    for (let format = 0; format < 256; format++) {
      const fragment = Buffer.from([format, ...new Uint8Array(50)]).toString('base64url')
      expect(hasConnectionOffer('http://10.0.0.2:8443/#' + fragment), String(format)).toBe(explicit.has(format))
    }
  })

  it('leaves other fragments to the page and refuses a damaged or old-format link', () => {
    for (const other of ['http://10.0.0.2:8443/', 'http://10.0.0.2:8443/#amux-update', 'http://10.0.0.2:8443/#section']) {
      expect(hasConnectionOffer(other), other).toBe(false); expect(parseConnectionOfferUrl(other), other).toBeNull()
    }
    const good = connectionOfferUrl('http://10.0.0.2:8443/', offer('Ab3dEf6hJk9m', '10.0.0.2:8443'))
    const fragment = new URL(good).hash.slice(1)
    // Known old input is refused, never treated as an absent link that selects a saved Mac.
    for (const payload of ['', 'damaged', Buffer.from(JSON.stringify(offer('Ab3dEf6hJk9m', '10.0.0.2:8443'))).toString('base64url')]) {
      const legacy = 'http://10.0.0.2:8443/#offer=' + payload
      expect(hasConnectionOffer(legacy)).toBe(true)
      expect(() => parseConnectionOfferUrl(legacy)).toThrow('This connection link format is no longer supported.')
    }
    // Truncated, padded with trailing bytes, or with a wrong format byte.
    expect(() => parseConnectionOfferUrl('http://10.0.0.2:8443/#' + fragment.slice(0, -6))).toThrow()
    expect(() => parseConnectionOfferUrl('http://10.0.0.2:8443/#' + fragment + 'AAAA')).toThrow()
    const bytes = Buffer.from(fragment, 'base64url'); bytes[0] = 0x08
    expect(parseConnectionOfferUrl('http://10.0.0.2:8443/#' + bytes.toString('base64url'))).toBeNull()
    bytes[0] = 0x02; bytes[33] = 3
    expect(() => parseConnectionOfferUrl('http://10.0.0.2:8443/#' + bytes.toString('base64url'))).toThrow()
  })

  it('keeps the same local-network and HTTPS rules for the page and the Relay', () => {
    expect(() => connectionOfferUrl('http://203.0.113.9:8443/', offer('Ab3dEf6hJk9m', '203.0.113.9:8443'))).toThrow(/HTTPS/)
    const url = connectionOfferUrl('http://10.0.0.2:8443/', offer('Ab3dEf6hJk9m', '10.0.0.2:8443'))
    const moved = url.replace('10.0.0.2', '203.0.113.9')
    expect(() => parseConnectionOfferUrl(moved)).toThrow(/local network/)
  })
})

 it('same-origin pin links keep the complete key while full independent Relay offers remain exact', () => {
  const original = offer('original-host', '10.0.0.2:8443'), full = connectionOfferUrl('http://10.0.0.2:8443/', original)
  const short = connectionLinkUrl('http://10.0.0.2:8443/', original)
  expect(new URL(short).hash.slice(1)).toHaveLength(44)
  expect(short.length).toBeLessThan(full.length)
  expect(parseConnectionLinkUrl(short)).toEqual({ kind: 'pin', pin: { daemonPublicKeyB64: original.daemonPublicKeyB64 } })
  expect(() => parseConnectionOfferUrl(short)).toThrow('requires its original Host')
  for (const damaged of [short.slice(0,-1), short + '=', short + 'A']) { expect(hasConnectionOffer(damaged)).toBe(true); expect(() => parseConnectionLinkUrl(damaged)).toThrow() }
  const independent = offer('original-host', 'relay.example.org', true)
  expect(parseConnectionLinkUrl(connectionLinkUrl('https://app.example.org/', independent))).toEqual({ kind: 'offer', offer: independent })
 })

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { exportPublicKey, generateKeyPair } from '@agentmux/relay/e2ee'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { DeviceAuthority } from '../src/device-authority.js'
import { createDeviceAdministration } from '../src/device-administration.js'
import { parseAgentMuxRpcDeviceParams, parseAgentMuxRpcDeviceResult } from '../src/public-rpc-device.js'

it('verifies the reviewed registration inside the original write and authenticates its receipt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'device-revoke-'))
  const path = join(root, 'authority.json')
  const owner = await DeviceAuthority.open(path)
  const admin = createDeviceAdministration(async () => owner, () => ({ state: 'connected', message: '' }), async () => { throw Error('unexpected link') })
  try {
    const original = exportPublicKey(generateKeyPair().publicKey)
    const phone = await owner.authorizeKey(original)
    const other = await owner.authorizeKey(exportPublicKey(generateKeyPair().publicKey))
    const list = await admin.call('device.ls', {}, {})
    const expected = { hostId: list.hostId, createdAt: phone.createdAt, keyFingerprint: phone.keyFingerprint! }
    const { deviceId } = phone
    const fixture = join(root, 'review.json')
    await writeFile(fixture, JSON.stringify(expected))
    const argv = ['device', 'revoke', '--device', deviceId]
    expect((await parseAgentMuxCliInvocation(argv)).params).toEqual({ deviceId })
    const command = await parseAgentMuxCliInvocation([...argv, '--expected', fixture])
    const request = parseAgentMuxRpcDeviceParams('device.revoke', command.params)
    expect(request).toEqual({ deviceId, expected })
    const before = await readFile(path, 'utf8')
    for (const change of [{ hostId: 'another-host' }, { createdAt: phone.createdAt + 1 }, { keyFingerprint: other.keyFingerprint! }, { keyFingerprint: null }]) {
      await expect(admin.call('device.revoke', { deviceId, expected: { ...expected, ...change } }, {}))
        .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    }
    expect(await readFile(path, 'utf8')).toBe(before)
    const reader = owner.observe(phone)
    const reply = await admin.call('device.revoke', request, {})
    expect(parseAgentMuxRpcDeviceResult('device.revoke', reply, request).device.revokedAt).toBeDefined()
    expect(reader.signal.aborted).toBe(true)
    expect(() => parseAgentMuxRpcDeviceResult('device.revoke', { ...reply, hostId: 'another-host' }, request)).toThrow()
    await expect(owner.authorizeKey(original)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    expect(owner.devices().find(device => device.deviceId === other.deviceId)?.revokedAt).toBeUndefined()
  } finally {
    owner.close()
    await owner.flush()
    await rm(root, { recursive: true, force: true })
  }
})

it('never silently downgrades malformed registration evidence to ID-only revocation', () => {
  const expected = { hostId: 'original', createdAt: 10, keyFingerprint: null }
  for (const value of [null, {}, { ...expected, createdAt: -1 }, { ...expected, keyFingerprint: 'truncated' },
    { ...expected, ignored: true }, { hostId: 'original', createdAt: 10 }]) {
    expect(() => parseAgentMuxRpcDeviceParams('device.revoke', { deviceId: 'device', expected: value })).toThrow()
  }
  const request = { deviceId: 'device', expected }
  expect(parseAgentMuxRpcDeviceParams('device.revoke', request)).toEqual(request)
})

it('keeps revoked history readable when the original Host has 100 active devices', () => {
  const devices = Array.from({ length: 100 }, (_, i) => ({ deviceId: 'phone-' + i, name: 'iPhone', createdAt: 10 }))
  const list = { hostId: 'original', mobileAccess: { state: 'connected', message: '' }, devices: [
    { deviceId: 'old', name: 'iPhone', createdAt: 1, revokedAt: 5 }, ...devices
  ] }
  expect(parseAgentMuxRpcDeviceResult('device.ls', list, {}).devices).toHaveLength(101)
  expect(() => parseAgentMuxRpcDeviceResult('device.ls', { ...list, devices: [...list.devices, { deviceId: 'over', name: 'other', createdAt: 20 }] }, {})).toThrow()
})

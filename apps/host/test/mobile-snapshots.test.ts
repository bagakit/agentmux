import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MobileSnapshotRead, MobileSnapshotShare } from '@agentmux/core/mobile-web'
import { MobileSnapshots } from '../src/mobile-snapshots.js'

const now = fixtureEpoch(20833, 28800), tenMinutes = 600_000
const phone = 'mac:phone', other = 'mac:other'
const key = (n: number) => ({ shareId: n.toString(16).padStart(32, '0') })
const read = ({ readId, hostId }: MobileSnapshotRead) => ({ readId, hostId })
const missing = (request: MobileSnapshotRead) => ({ ...read(request), status: 'not-retained' })
const share = (n: number): MobileSnapshotShare => ({ ...key(n), documentId: 'abc123456789', buildId: 'original',
  namespaceDigest: null, observedAt: now - 30_000, jpegBase64: '/9j/2Q==' })
let owner: MobileSnapshots
beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  owner = new MobileSnapshots()
})
afterEach(() => { owner.dispose(); vi.useRealTimers() })

it('retains an immutable share, returns a pixel-free receipt, and rejects conflicting replays', () => {
  const input = share(1)
  const receipt = owner.share(input, phone)
  expect(receipt.readId).toMatch(/^[0-9a-f]{32}$/u)
  expect(receipt.readId).not.toBe(input.shareId)
  const expected = { ...key(1), hostId: 'local', readId: receipt.readId, receivedAt: now, expiresAt: now + tenMinutes,
    producer: { devicePrincipalId: phone, documentId: input.documentId } }
  expect(receipt).toEqual(expected)
  receipt.producer.documentId = 'mutated'
  input.jpegBase64 = 'mutated'
  const found = owner.read(read(receipt))
  expect(found).toEqual({ ...expected, ...share(1), status: 'found' })
  if (found.status !== 'found') throw Error('Missing original image')
  found.producer.devicePrincipalId = other
  found.jpegBase64 = 'mutated'
  vi.advanceTimersByTime(tenMinutes - 1)
  for (const change of [{ documentId: 'other' }, { observedAt: now }, { buildId: null },
    { namespaceDigest: 'sha256:' + '1'.repeat(64) }, { jpegBase64: '/9gA/9k=' }]) {
    expect(() => owner.share({ ...share(1), ...change }, phone)).toThrowError(expect.objectContaining({ code: 'INVALID_CONTROL_REQUEST' }))
  }
  expect(owner.share(share(1), phone)).toEqual(expected)
  expect(owner.read(read(receipt))).toEqual({ ...expected, ...share(1), status: 'found' })
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(1)
  expect(vi.getTimerCount()).toBe(0)
  expect(owner.read(read(receipt))).toEqual(missing(receipt))
  expect(() => owner.share(share(1), phone)).toThrowError(expect.objectContaining({ code: 'INVALID_CONTROL_REQUEST' }))
})

it('checks expiry even when timer callbacks are delayed or the wall clock moves back', () => {
  const first = owner.share(share(1), phone)
  vi.setSystemTime(now + tenMinutes)
  expect(owner.read(read(first))).toEqual(missing(first))
  expect(vi.getTimerCount()).toBe(0)
  const second = owner.share(share(2), phone)
  vi.setSystemTime(now - tenMinutes)
  vi.advanceTimersByTime(tenMinutes)
  expect(owner.read(read(second))).toEqual(missing(second))
})

it('only withdraws the original device share and never resolves a different Host or ID', () => {
  const receipt = owner.share(share(1), phone)
  const forbidden = expect.objectContaining({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(() => owner.share(share(1), other)).toThrowError(forbidden)
  expect(() => owner.revoke(key(1), other)).toThrowError(forbidden)
  expect(() => owner.read({ ...read(receipt), hostId: 'other' })).toThrowError(forbidden)
  const phoneChosenId = { hostId: 'local', readId: receipt.shareId }
  expect(owner.read(phoneChosenId)).toEqual(missing(phoneChosenId))
  expect(owner.read(read(receipt))).toEqual({ ...receipt, ...share(1), status: 'found' })
  vi.advanceTimersByTime(tenMinutes - 1)
  expect(owner.revoke(key(1), phone)).toEqual({ ...key(1), status: 'withdrawn' })
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(2)
  expect(owner.revoke(key(1), phone)).toEqual({ ...key(1), status: 'withdrawn' })
  expect(() => owner.share(share(1), phone)).toThrow()
  expect(owner.read(read(receipt))).toEqual(missing(receipt))
})

it('keeps an early cancellation scoped to the original phone even if the upload arrives later', () => {
  expect(owner.revoke(key(1), phone)).toEqual({ ...key(1), status: 'not-retained' })
  vi.advanceTimersByTime(tenMinutes - 1)
  expect(owner.revoke(key(1), phone)).toEqual({ ...key(1), status: 'not-retained' })
  expect(() => owner.share(share(1), phone)).toThrow()
  expect(vi.getTimerCount()).toBe(0)
  const unrelated = owner.share(share(1), other)
  expect(owner.read(read(unrelated))).toEqual({ ...unrelated, ...share(1), status: 'found' })
})

it('protects a full set of images, preserves duplicate receipts and releases capacity on withdrawal or expiry', () => {
  const full = expect.objectContaining({ code: 'CONTROL_UNAVAILABLE' })
  const first = owner.share(share(1), phone)
  for (let i = 2; i <= 4; i++) owner.share(share(i), phone)
  expect(() => owner.share(share(5), phone)).toThrowError(full)
  for (let i = 5; i <= 16; i++) owner.share(share(i), 'device' + i)
  expect(vi.getTimerCount()).toBe(16)
  expect(() => owner.share(share(17), other)).toThrowError(full)
  expect(owner.share(share(1), phone)).toEqual(first)
  expect(owner.read(read(first))).toEqual({ ...first, ...share(1), status: 'found' })
  vi.advanceTimersByTime(1)
  expect(owner.revoke(key(2), phone).status).toBe('withdrawn')
  const admitted = owner.share(share(17), phone)
  vi.advanceTimersByTime(tenMinutes - 1)
  expect(vi.getTimerCount()).toBe(1)
  expect(owner.read(read(admitted))).toEqual({ ...admitted, ...share(17), status: 'found' })
  expect(owner.read(read(first))).toEqual(missing(first))
  expect(owner.share(share(18), phone)).toMatchObject(key(18))
})

it('reserves withdrawal capacity across a cancellation burst and reclaims expired replay markers', () => {
  const full = expect.objectContaining({ code: 'CONTROL_UNAVAILABLE' })
  const first = owner.share(share(1), phone)
  for (let i = 2; i <= 32; i++) owner.revoke(key(i), phone)
  expect(() => owner.revoke(key(33), phone)).toThrowError(full)
  for (let i = 33; i <= 128; i++) owner.revoke(key(i), 'device' + i)
  expect(() => owner.share(share(129), other)).toThrowError(full)
  expect(owner.revoke(key(1), phone).status).toBe('withdrawn')
  expect(owner.read(read(first))).toEqual(missing(first))
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(tenMinutes)
  const admitted = owner.share(share(129), phone)
  expect(owner.read(read(admitted))).toMatchObject({ status: 'found', ...key(129) })
})

it('never resolves an old read ID to new pixels after the phone operation becomes reusable', () => {
  const first = owner.share(share(1), phone)
  vi.advanceTimersByTime(2 * tenMinutes)
  const replacement = { ...share(1), jpegBase64: '/9j/AP/Z' }
  const second = owner.share(replacement, phone)
  expect(second.readId).not.toBe(first.readId)
  expect(owner.read(read(first))).toEqual(missing(first))
  expect(owner.read(read(second))).toEqual({ ...replacement, ...second, status: 'found' })
})

it('drops all timers on Host disposal and keeps former read IDs invalid after a restart', () => {
  const first = owner.share(share(1), phone)
  owner.share(share(2), other)
  owner.dispose()
  expect(vi.getTimerCount()).toBe(0)
  expect(() => owner.share(share(3), phone)).toThrowError(expect.objectContaining({ code: 'CONTROL_UNAVAILABLE' }))
  owner = new MobileSnapshots()
  expect(owner.read(read(first))).toEqual(missing(first))
  const replacement = { ...share(1), jpegBase64: '/9j/AP/Z' }
  const second = owner.share(replacement, other)
  expect(second.readId).not.toBe(first.readId)
  expect(owner.read(read(first))).toEqual(missing(first))
  expect(owner.read(read(second))).toEqual({ ...replacement, ...second, status: 'found' })
})

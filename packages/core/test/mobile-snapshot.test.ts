import { expect, it } from 'vitest'
import { parseMobileSnapshotRead, parseMobileSnapshotReceipt, parseMobileSnapshotResult, parseMobileSnapshotRevoke,
  parseMobileSnapshotShare, parseMobileSnapshotWithdrawal } from '../src/mobile-web-codec.js'

const key = { shareId: '0f'.repeat(16) }
const query = { hostId: 'local', readId: 'e1'.repeat(16) }
const image = { ...key, documentId: 'page', observedAt: 5, namespaceDigest: null, buildId: 'web', jpegBase64: '/9j/2Q==' }
const receipt = { ...query, ...key, producer: { documentId: image.documentId, devicePrincipalId: 'original' }, receivedAt: 12, expiresAt: 600012 }

it('separates write and retrieval identities and limits opaque JPEG bytes before admission', () => {
  expect(parseMobileSnapshotRead(query)).toEqual(query)
  expect(parseMobileSnapshotRevoke(key)).toEqual(key)
  expect(() => parseMobileSnapshotRead({ ...query, ...key })).toThrow()
  expect(() => parseMobileSnapshotRevoke({ readId: query.readId })).toThrow()
  expect(() => parseMobileSnapshotShare({ ...image, devicePrincipalId: 'forged' })).toThrow()
  for (const extra of [0, 1]) {
    const bytes = Buffer.alloc(512 * 1024 + extra)
    bytes.set([255, 216, 255])
    bytes.set([255, 217], bytes.length - 2)
    const read = () => parseMobileSnapshotShare({ ...image, jpegBase64: bytes.toString('base64') })
    if (extra) expect(read).toThrow()
    else expect(read).not.toThrow()
  }
})

it('binds each response to the original request and disallows pixels in acknowledgements or missing results', () => {
  for (const invalid of [{ readId: key.shareId }, { shareId: query.readId }, { expiresAt: receipt.expiresAt + 1 },
    { jpegBase64: image.jpegBase64 }, { producer: { ...receipt.producer, documentId: 'foreign' } }]) {
    expect(() => parseMobileSnapshotReceipt({ ...receipt, ...invalid }, image)).toThrow()
  }
  expect(() => parseMobileSnapshotWithdrawal({ ...key, status: 'found' }, key)).toThrow()
  const found = { ...image, ...receipt, status: 'found' }
  expect(parseMobileSnapshotResult(found, query)).toEqual(found)
  expect(() => parseMobileSnapshotResult(found, { ...query, readId: key.shareId })).toThrow()
  expect(() => parseMobileSnapshotResult({ ...found, status: 'not-retained' }, query)).toThrow()
})

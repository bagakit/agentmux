import { expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { exportPublicKey, generateKeyPair } from '@agentmux/relay/e2ee'
import { loadNativeRelayClientKeyPair } from '@agentmux/core/relay-identity'
import { sourceFilesIpcBridge } from './helpers/source-files-ipc-bridge'

vi.mock('@agentmux/core/relay-identity', () => ({ loadNativeRelayClientKeyPair: vi.fn() }))

it('returns only a fingerprint of the existing native public key and does not generate one on failure', async () => {
  const cleanup: Array<() => unknown> = []
  const pair = generateKeyPair()
  const read = vi.mocked(loadNativeRelayClientKeyPair).mockResolvedValueOnce(pair).mockRejectedValueOnce(new Error('No existing identity'))
  const { spaces } = sourceFilesIpcBridge({} as never, cleanup)
  try {
    const fingerprint = 'sha256:' + createHash('sha256').update(exportPublicKey(pair.publicKey)).digest('hex')
    expect(await spaces.call('meshAccessFingerprint', {})).toBe(fingerprint)
    await expect(spaces.call('meshAccessFingerprint', {})).rejects.toThrow('No existing identity')
    expect(read).toHaveBeenCalledTimes(2)
    for (const [options] of read.mock.calls) expect(options?.createIfMissing).toBe(false)
  } finally { for (const close of cleanup.reverse()) await close() }
})

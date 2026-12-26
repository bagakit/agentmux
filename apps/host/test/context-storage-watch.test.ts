import { mkdtempSync, mkdirSync, rmSync, writeFileSync, type FSWatcher } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentMuxStorageRecovery } from '@agentmux/core/storage-recovery'
import { createHostContextStorageRecoverySource } from '../src/context/storage-recovery.js'

// Preserve native change delivery. Inject only the asynchronous error, without exhausting process descriptors.
const watches = vi.hoisted(() => new Map<string, FSWatcher>())
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, watch(...args: Parameters<typeof fs.watch>) {
    const watcher = fs.watch(...args)
    watches.set(String(args[0]), watcher)
    return watcher
  } }
})

it('recovers Host Context after an asynchronous watch failure without restarting another source', async () => {
  const root = mkdtempSync(join(tmpdir(), 'context-watch-'))
  const directory = join(root, 'context')
  mkdirSync(directory)
  const context = createHostContextStorageRecoverySource(directory)
  const sibling = { id: 'sibling', subscribe: vi.fn(() => () => {}), capture: async () => ({ revision: 'stable', members: [], gaps: [] }) }
  const recovery = new AgentMuxStorageRecovery(join(root, 'recovery'), 'original', [context, sibling])
  try {
    recovery.start({ automatic: true })
    await recovery.capture()
    const original = watches.get(directory)!
    const released = vi.fn()
    original.once('close', released)
    expect(recovery.status()).toMatchObject({ state: 'idle', pending: false })
    original.emit('error', Object.assign(new Error('watch unavailable'), { code: 'EMFILE' }))
    expect(recovery.status()).toMatchObject({ state: 'unavailable', issue: 'EMFILE', pending: true })

    await recovery.capture({ changedOnly: true })
    expect(recovery.status()).toMatchObject({ state: 'idle', pending: false })
    expect(released).toHaveBeenCalledOnce()
    expect(watches.get(directory)).not.toBe(original)
    expect(sibling.subscribe).toHaveBeenCalledTimes(1)
    writeFileSync(join(directory, 'user-context.sqlite.sqlite-identity'), 'written after recovery')
    await vi.waitFor(() => expect(recovery.status().pending).toBe(true))
    expect(await recovery.capture({ changedOnly: true })).toMatchObject({
      gaps: [{ sourceId: 'host.context', memberId: 'user-context.sqlite', code: 'RECOVERY_SOURCE_MEMBER_MISSING' }], memberCount: 1
    })
  } finally {
    await recovery.dispose()
    watches.clear()
    rmSync(root, { recursive: true, force: true })
  }
})

import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { connectBrowserSdk } from '@agentmux/core/browser-sdk'
import { BrowserOperationFileStore, BrowserOperationJournal } from '../src/browser-operation-journal.js'
import { serveStandaloneBrowser } from '../src/standalone.js'

it('records a failed native spawn and allows a fresh explicit create after restarting the public service', async () => {
  vi.stubEnv('AGENTMUX_AGENT_SESSION_ID', undefined)
  vi.stubEnv('AGENTMUX_AGENT_CAPABILITY', undefined)
  const directory = await mkdtemp(join(tmpdir(), 'amux-browser-'))
  const socketPath = join(directory, 'rpc')
  const options = { directory, socketPath, executablePath: join(directory, 'missing-engine') }
  const create = async (id: string, expected: 'not-created' | 'unknown') => {
    const host = await serveStandaloneBrowser(options)
    try {
      const client = await connectBrowserSdk({ endpoint: { transport: 'unix', path: socketPath } })
      try {
        const { receipt } = await client.call('browser.create', { operationId: id, url: 'about:blank' })
        expect(receipt).toMatchObject({ operationId: id, status: expected })
        const original = await client.call('browser.inspect', { operationId: 'first-operation' })
        expect(original.runOperation?.lifecycleReceipt).toMatchObject({ operationId: 'first-operation', status: 'not-created' })
      } finally { await client.dispose() }
    } finally { await host.stop() }
  }
  try {
    await create('first-operation', 'not-created')
    await create('next-operation', 'not-created')
    const registryPath = join(directory, 'browser-targets.json')
    const registry = JSON.parse(await readFile(registryPath, 'utf8'))
    expect(registry.engine).toBeNull()
    // A previous native launch without a confirmed endpoint still belongs to the original engine.
    await writeFile(registryPath, JSON.stringify({ ...registry, engine: { profileDirectory: join(directory, 'engine-profile') } }))
    await create('indeterminate-operation', 'unknown')
    expect(JSON.parse(await readFile(registryPath, 'utf8')).engine).toEqual({ profileDirectory: join(directory, 'engine-profile') })
  } finally { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }) }
})

it('returns known scoped operations and an explicit gap, then rereads the restored original journal', async () => {
  vi.stubEnv('AGENTMUX_AGENT_SESSION_ID', undefined)
  vi.stubEnv('AGENTMUX_AGENT_CAPABILITY', undefined)
  const directory = await mkdtemp(join(tmpdir(), 'amux-history-'))
  const path = join(directory, 'browser-operation-journal.json'), originalPath = join(directory, 'original-history')
  const socketPath = join(directory, 'rpc')
  try {
    await writeFile(path, '{damaged')
    const host = await serveStandaloneBrowser({ directory, socketPath, executablePath: join(directory, 'unused-engine') })
    try {
      const client = await connectBrowserSdk({ endpoint: { transport: 'unix', path: socketPath } })
      try {
        await expect(client.call('browser.create', { operationId: 'live', url: 'about:blank' })).rejects.toThrow()
        const live = (await client.call('browser.inspect', { operationId: 'live' })).runOperation!
        const partial = await client.call('browser.history', { browserId: live.browserId })
        expect(partial).toMatchObject({ operations: [{ id: 'live', phase: 'preparing' }], warning: expect.stringContaining('history') })
        expect((await client.call('browser.history', { browserId: 'unrelated' })).operations).toEqual([])
        expect(await readFile(path, 'utf8')).toBe('{damaged')
        const seed = new BrowserOperationJournal(new BrowserOperationFileStore(originalPath))
        await seed.start({ id: 'before', browserId: live.browserId, operator: { id: 'owner', name: 'Owner' }, summary: 'Original operation', url: 'about:blank' })
        await rename(originalPath, path)
        const restored = await client.call('browser.history', { browserId: live.browserId })
        expect(restored.operations.map(row => [row.id, row.phase])).toEqual([['before', 'indeterminate'], ['live', 'preparing']])
        expect(restored).not.toHaveProperty('warning')
        const reopened = new BrowserOperationJournal(new BrowserOperationFileStore(path))
        expect((await reopened.list(live.browserId)).map(row => row.id)).toEqual(['before', 'live'])
      } finally { await client.dispose() }
    } finally { await host.stop() }
  } finally { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }) }
})

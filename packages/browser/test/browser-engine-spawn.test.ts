import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { connectBrowserSdk } from '@agentmux/core/browser-sdk'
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

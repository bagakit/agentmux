import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import { AgentMuxControlServer, AgentMuxError, type AgentMuxRpcMethod } from '@agentmux/core'
import { expect, it, vi } from 'vitest'
import { createBrowserMcpServer } from '../src/index.js'

it.each([true, false])('preserves the successful discovery observation through the MCP tool (catalog available: %s)', async catalogAvailable => {
  vi.stubEnv('AGENTMUX_AGENT_SESSION_ID', undefined)
  vi.stubEnv('AGENTMUX_AGENT_CAPABILITY', undefined)
  const directory = await mkdtemp(join(tmpdir(), 'amux-mcp-')), socketPath = join(directory, 'rpc')
  const exposedMethods = new Set<AgentMuxRpcMethod>(['browser.targets'])
  if (catalogAvailable) exposedMethods.add('system.endpoint')
  const rpc = new AgentMuxControlServer({ socketPath, exposedMethods, coreClients: () => [],
    execute: async request => {
      if (request.operation === 'browser.targets' && !catalogAvailable) return { operation: 'browser.targets', targets: [], coverage: 'complete' }
      throw new AgentMuxError('The target observation is unavailable.', 'CONTROL_UNAVAILABLE')
    } })
  const client = new Client({ name: 'browser-discovery-test', version: '1' })
  try {
    await rpc.start()
    const adapter = await createBrowserMcpServer({ endpoint: { transport: 'unix', path: socketPath } })
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
    try {
      await adapter.connect(serverTransport)
      await client.connect(clientTransport)
      const call = (await client.listTools()).tools.find(tool => tool.name === 'browser_call')
      expect(call?.description).toMatch(/browser\.run.*isError.*structuredContent\.result\.outcome\.kind/)
      expect(call?.description).toMatch(/completed.*site/)
      expect(call?.description).toMatch(/script-failed.*stopped.*indeterminate.*structuredContent\.result\.runOperation\.id/)
      const result = await client.callTool({ name: 'browser_discover', arguments: {} })
      expect(result.isError).not.toBe(true)
      if (catalogAvailable) {
        expect(result.structuredContent).toMatchObject({ availability: 'advertised', methods: ['browser.targets'], targetError: { code: 'CONTROL_UNAVAILABLE' } })
        expect(result.structuredContent).not.toHaveProperty('targets')
      } else {
        expect(result.structuredContent).toMatchObject({ availability: 'unknown', methodError: { code: 'HOST_CAPABILITY_UNAVAILABLE' }, targets: { targets: [], coverage: 'complete' } })
      }
    } finally { await client.close(); await adapter.close() }
  } finally { await rpc.stop(); vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }) }
})

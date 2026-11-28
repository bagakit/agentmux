import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { defineAgentProvider } from '../src/agent-provider.js'
import { BUILT_IN_AGENT_PROVIDER_IDS } from '../src/agent-provider-id.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import type { AgentCatalogEntry } from '../src/types.js'
import { nativeHistoryFixture } from './fixtures/native-history-session.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

it('keeps every registered Provider readable through the public CLI catalog', async () => {
  const fixture = await nativeHistoryFixture('claude', '')
  const socketPath = join(fixture.root, 'control.sock')
  const server = new AgentMuxControlServer({ socketPath, coreClients: () => [{ hostId: 'local', client: fixture.client }] })
  try {
    await server.start()
    const result = await runCompiledObjectCli(['agent', 'provider', 'ls', '--host', 'local'], objectCliEnvironment(fixture.root))
    expect(result.code, result.stderr).toBe(0)
    const declarations = JSON.parse(result.stdout).result
    expect(declarations).toMatchObject({ routeHostId: 'local', catalog: fixture.client.catalog() })
    const catalog = declarations.catalog as AgentCatalogEntry[]
    expect(new Set(catalog.map(entry => entry.id))).toEqual(new Set(BUILT_IN_AGENT_PROVIDER_IDS))
    const providers = new Map(catalog.map(entry => [entry.id, entry]))
    expect(providers.get('grok')).toMatchObject({ capabilities: { permission: 'observe' }, structuredSession: { transport: 'acp', permission: 'respond' } })
    expect(providers.get('dsh')).toMatchObject({ capabilities: { permission: 'none' }, structuredSession: { transport: 'acp', permission: 'respond' } })
    expect(providers.get('mimo-code')).toMatchObject({ label: 'MiMo Code', executable: 'mimo',
      structuredSession: { transport: 'acp', permission: 'respond' } })
    expect(providers.get('minimax-code')).toMatchObject({ label: 'MiniMax Code', executable: 'code-acp' })
    expect(providers.get('fx')).toMatchObject({ label: 'Vercel fx', executable: 'fx', capabilities: { permission: 'none' },
      structuredSession: { transport: 'acp', permission: 'respond' } })
    expect(providers.get('pi')).toMatchObject({ capabilities: { permission: 'none' }, structuredSession: { transport: 'native-rpc', permission: 'none' } })
    expect(providers.get('claude')?.structuredSession).toBeUndefined()

    const extension = defineAgentProvider({
      catalog: {
        id: 'community-example', label: 'Community Provider', executable: 'community-agent', expectedProcess: 'community-agent',
        promptDelivery: 'post-launch-only', readySignal: { kind: 'foreground-process', expectedProcess: 'community-agent' },
        hookStrategy: { kind: 'none' }, resumeStrategy: { kind: 'none' }, acpStrategy: { kind: 'none' },
        capabilities: { terminal: true, timeline: 'unavailable', permission: 'none', providerResume: false, replyCorrelation: 'none' }
      },
      buildArgs: (_prompt, args) => [...args],
      hook: { rules: [] }
    })
    expect(() => fixture.client.providers.register({ ...extension, catalog: { ...extension.catalog,
      structuredSession: { transport: 'native-rpc', permission: 'none' } } })).toThrow('must match its registered adapter')
    fixture.client.providers.register(extension)
    const external = await runCompiledObjectCli(['agent', 'provider', 'ls', '--host', 'local', '--provider', extension.id], objectCliEnvironment(fixture.root))
    expect(external.code, external.stderr).toBe(0)
    expect(JSON.parse(external.stdout).result).toMatchObject({ routeHostId: 'local', catalog: [extension.catalog] })
    for (const control of fixture.controls) expect(control).not.toHaveBeenCalled()
  } finally {
    try { await server.stop() } finally { await fixture.close() }
  }
})

it('rejects malformed declarations through the original RPC client', async () => {
  const fixture = await nativeHistoryFixture('claude', '')
  const socketPath = join(fixture.root, 'control.sock')
  const server = new AgentMuxControlServer({ socketPath, coreClients: () => [{ hostId: 'local', client: fixture.client }] })
  try {
    await server.start()
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
    try {
      const params = { hostId: 'local', providerId: 'claude' }
      const valid = fixture.client.catalog().find(entry => entry.id === 'claude')!
      const read = vi.spyOn(fixture.client, 'catalog')
      for (const declaration of [
        { ...valid, capabilities: { ...valid.capabilities, timeline: 'unknown' } },
        { ...valid, capabilities: { ...valid.capabilities, nativeConversationInput: { managedRuns: false } } },
        { ...valid, capabilities: { ...valid.capabilities, providerResume: false } },
        { ...valid, hookStrategy: { kind: 'native' } },
        { ...valid, readySignal: { ...valid.readySignal, expectedProcess: null } },
        { ...valid, resumeStrategy: { kind: 'provider-native', locator: 'latest' } },
        { ...valid, acpStrategy: { kind: 'automatic' } },
        { ...valid, structuredSession: { transport: 'acp', permission: 'respond' } },
        { ...valid, structuredSession: { transport: 'native-rpc', permission: 'none' } },
        { ...valid, structuredSession: { transport: 'native-rpc', permission: 'respond', runtime: 'ready' } }
      ]) {
        read.mockReturnValueOnce([declaration as AgentCatalogEntry])
        await expect(client.call('agent.provider.ls', params)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
      }
      await expect(client.call('agent.provider.ls', params)).resolves.toMatchObject({ catalog: [valid] })
      for (const control of fixture.controls) expect(control).not.toHaveBeenCalled()
    } finally { await client.dispose() }
  } finally {
    try { await server.stop() } finally { await fixture.close() }
  }
})

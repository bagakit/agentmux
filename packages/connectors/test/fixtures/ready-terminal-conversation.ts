import type { rpcOwnerFixture } from '../../../core/test/helpers/public-rpc-owner.js'

type Fixture = Pick<Awaited<ReturnType<typeof rpcOwnerFixture>>, 'client' | 'store' | 'inner'>

/** The platform journey supplies an already-started Agent and a PTY port. */
export async function readyTerminalConversation(fixture: Fixture, agentSessionId: string): Promise<void> {
  const original = await fixture.store.readMetadata(agentSessionId)
  if (original?.nativeHandle?.kind !== 'provider') throw new Error('The fixture needs its original Provider session')
  const provider = fixture.client.providers.get(original.providerId)
  const { nativeConversationInput: _native, asyncQuestionReply: _question, ...capabilities } = provider.catalog.capabilities
  fixture.client.providers.replace({ ...provider, catalog: { ...provider.catalog, capabilities }, prepareNativeInput: undefined })
  await fixture.store.compareAndSwapMetadata(original, { ...original,
    nativeBinding: { source: 'native-hook', run: original.run, observedAt: original.updatedAt } })
  await fixture.inner.registry.refresh(agentSessionId, original.run)
}

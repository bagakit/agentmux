import type { rpcOwnerFixture } from '../../../core/test/helpers/public-rpc-owner.js'

export async function useFixturePtyInput(h: Awaited<ReturnType<typeof rpcOwnerFixture>>) {
  // This known-started source has only the fixture's PTY port. Do not advertise a
  // native input transport whose actor/channel this journal fixture never supplies.
  if (!('providers' in h.client)) throw new Error('Fixture needs the original AgentMuxClient')
  const provider = h.client.providers.get('claude')
  const { nativeConversationInput: _native, asyncQuestionReply: _reply, ...capabilities } = provider.catalog.capabilities
  const { prepareNativeInput: _prepare, ...terminal } = provider
  h.client.providers.replace({ ...terminal, catalog: { ...provider.catalog, capabilities },
    planPromptInput: text => ({ kind: 'single-phase', data: text + '\r' }) })
  const current = (await h.store.readMetadata('original-agent'))!
  await h.store.compareAndSwapMetadata(current, { ...current,
    nativeBinding: { source: 'native-hook', run: current.run, observedAt: current.updatedAt } })
  await (h.client as any).registry.refresh(current.agentSessionId, current.run)
}

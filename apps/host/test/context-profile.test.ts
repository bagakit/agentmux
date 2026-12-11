import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { profileAgentContext } from '../src/context/human/profile.js'
import { fixture, ref, source, target } from './helpers/context-heartbeat.js'

it('keeps launch text frozen while the private Main can query the latest profile through each enabled subscription', async () => {
  const context = fixture()
  const core = await rpcOwnerFixture(['private', 'worker'])
  const rpc = new AgentMuxRpcService({ coreClients: core.coreClients, userContext: context.host.owner })
  onTestFinished(async () => { await rpc.dispose(); await core.close() })
  const person = { transport: 'unix', principal: { kind: 'user', id: `local-user:${process.getuid?.() ?? 'current'}` } } as const
  const main = { transport: 'unix', caller: core.credentials } as const
  const history = { subscriptionId: 'archive' }
  const denied = { code: 'CONTROL_PERMISSION_DENIED' }
  const profile = { displayName: 'Rui', about: 'Original preferences', avatar: '', shareWithAgents: true }
  const save = () => writeFile(join(dirname(context.path), 'configuration.json'), JSON.stringify({ profile }))
  await save()
  const snapshot = profileAgentContext(profile)
  await expect(rpc.call('context.profile', ref, main)).rejects.toMatchObject(denied)
  await rpc.call('context.subscribe', { ...ref, userId: 'local', target, source, scope: { read: 'metadata' } }, person)
  await rpc.call('context.subscribe', { ...history, userId: 'local', target, source: { ...source, channelId: 'past' },
    scope: { read: 'full', range: { from: 1000, to: 2000 } } }, person)
  await expect(rpc.call('context.profile', ref, { ...main, caller: { ...core.credentials, agentSessionId: 'worker' } })).rejects.toMatchObject(denied)
  context.assertOwnAgent.mockRejectedValueOnce(Object.assign(new Error('External audience'), denied))
  await expect(rpc.call('context.profile', ref, main)).rejects.toMatchObject(denied)
  expect((await rpc.call('context.profile', ref, main)).profile?.about).toBe('Original preferences')

  profile.about = 'Updated preferences'
  await save()
  const latest = { userId: 'local', profile: { displayName: profile.displayName, about: profile.about } }
  expect(await rpc.call('context.profile', ref, main)).toEqual(latest)
  await rpc.call('context.delivery', { ...ref, target, receiving: false, expectedRevision: 0 }, person)
  await expect(rpc.call('context.profile', ref, main)).rejects.toMatchObject(denied)
  expect(await rpc.call('context.profile', history, main)).toEqual(latest)

  profile.shareWithAgents = false
  await save()
  expect(await rpc.call('context.profile', history, main)).toEqual({ userId: 'local', profile: null })
  expect(await rpc.call('context.profile', history, person)).toEqual(latest)
  expect(profileAgentContext(profile)).toBeUndefined()
  expect(snapshot).toContain('Original preferences')
  await rpc.call('context.revoke', history, person)
  await expect(rpc.call('context.profile', history, main)).rejects.toMatchObject(denied)
  expect(context.collect).not.toHaveBeenCalled()
  expect(context.send).not.toHaveBeenCalled()
})

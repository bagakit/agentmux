import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { AgentMuxPluginRegistry, createBuiltInAgentMuxPlugin } from '../src/agent-plugin.js'
import { continuousProgressRequestDigest } from '../src/continuous-progress-scheduler.js'
import { ObjectCliProbe } from './helpers/object-cli-rpc.js'

it('binds official schedules to the declaration loaded from the bundled resource', () => {
  const bundled = createBuiltInAgentMuxPlugin()
  const registry = new AgentMuxPluginRegistry([bundled])
  const official = registry.scheduleCatalog().find(entry => entry.management === 'mote-heartbeat')
  expect(official).toMatchObject({ source: 'official', reference: { pluginId: bundled.id } })
  const dream = registry.scheduleCatalog().find(entry => entry.reference.scheduleId === 'dreaming-rsi')!
  expect(registry.scheduleDefinition(dream.reference)?.prompt).toContain('amux knowledge playbook dream')
  expect(bundled.schedules!.find(schedule => schedule.id === 'weekly-work-review')?.prompt).toContain('an outcome someone can use')
  registry.unregister(bundled.id)

  const external = { id: bundled.id, version: bundled.version, schedules: bundled.schedules! }
  expect(() => registry.register(external)).toThrow('reserved')
  const changed = createBuiltInAgentMuxPlugin()
  changed.schedules = changed.schedules!.map(schedule => ({ ...schedule, prompt: 'A separate task' }))
  expect(() => registry.register(changed)).toThrow('reserved')

  const basic = bundled.schedules!.find(schedule => !schedule.management)!
  registry.register({ id: 'external.calendar', version: '1', schedules: [basic] })
  expect(registry.scheduleCatalog()).toHaveLength(1)
  expect(registry.scheduleCatalog()[0]).toMatchObject({ source: 'third-party', reference: { pluginId: 'external.calendar' } })
})

it('returns cleaned previews and the original identities through catalog, subscribe, list, and inspect', async () => {
  const definition = { reference: { pluginId: 'external.calendar', version: '1', scheduleId: 'weekly', digest: 'a'.repeat(64) },
    title: 'Weekly review', description: 'Review current work.', defaultTiming: { everyMs: 60_000 }, source: 'third-party',
    preview: { calendar: true, image: 'unrenderable' } }
  const target = { hostId: 'local', agentSessionId: 'original', providerId: 'generic', workspacePath: tmpdir() }
  const subscription = { target, definition: definition.reference, operationId: 'create-weekly' }
  const schedule = { ...target,
    loopId: 'original-arrangement', intervalMs: 60_000, everyMs: 60_000, nextCheckAt: 60_000, prompt: 'Review current work.',
    status: 'active', revision: 1, creationOperationId: 'create-weekly', futureIntentId: 'original-intent',
    subscription: { definition, requestDigest: continuousProgressRequestDigest(subscription) } }
  const probe = new ObjectCliProbe(({ method }) => {
    const scope = { executionScope: 'connected-host' }
    if (method === 'schedule.catalog') return { ...scope, definitions: [definition], issues: [] }
    if (method === 'schedule.subscribe') return { ...scope, schedule, diskDurability: 'confirmed' }
    if (method === 'schedule.list') return { ...scope, schedules: [schedule] }
    if (method === 'schedule.inspect') return { ...scope, schedule }
    throw new Error('Unexpected method ' + method)
  })
  try {
    await probe.start()
    for (const action of ['catalog', 'subscribe', 'list', 'inspect'] as const) {
      const args = ['--endpoint', 'unix:' + probe.socketPath, 'schedule', action]
      const input = action === 'inspect' ? { scheduleId: schedule.loopId } : action === 'subscribe' ? subscription : undefined
      if (input) args.push('--data', '-')
      const reply = await probe.run(args, input ? JSON.stringify(input) : '')
      expect(reply.code, reply.stderr).toBe(0)
      const result = JSON.parse(reply.stdout).result
      const entry = action === 'catalog' ? result.definitions[0]
        : (action === 'list' ? result.schedules[0] : result.schedule).subscription.definition
      expect(entry.reference).toEqual(definition.reference)
      expect(entry.preview).toEqual({ calendar: true })
    }
  } finally { await probe.stop() }
})

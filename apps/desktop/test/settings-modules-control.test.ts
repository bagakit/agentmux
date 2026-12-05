import { DEFAULT_PERFORMANCE_PREFERENCES, PERFORMANCE_STATUS_METRICS } from '../src/shared/toolkit-preferences.js'
import { configOwnerFixture } from './helpers/config-owner-fixture.js'
import { expect, it } from 'vitest'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core'
import { executeSettingsControl } from '../src/main/settings-control.js'
import { scalarSettingsSchemaKeys } from './helpers/settings-schema-keys.js'

const envelope = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: 'module-composition' } as const

it('composes every durable scalar once, groups the public list and keeps the original target contract', async () => {
  const { owner, store, bytes, save, runtime, disk } = await configOwnerFixture({ startup: { skipAgentAvailabilityCheckWait: true } })
  const before = await bytes()
  const result = await executeSettingsControl({ ...envelope, operation: 'settings.get' }, owner)
  if (result.operation !== 'settings.get') throw new Error('Expected settings.get')
  const keys = result.entries.map(entry => entry.key)
  expect(keys.length).toBeGreaterThan(0)
  expect(new Set(keys).size).toBe(keys.length)
  expect(keys).not.toContain('startup.skipAgentAvailabilityCheckWait')
  expect((await disk()).startup).toEqual({ skipAgentAvailabilityCheckWait: true })
  const statusMetrics = Object.fromEntries(PERFORMANCE_STATUS_METRICS.map(({ id }) => [id, true]))
  expect(Object.keys(statusMetrics).length).toBeGreaterThan(0)
  const config = await disk()
  expect(store.validate({ ...config, toolkit: { ...config.toolkit, performance: {
    ...DEFAULT_PERFORMANCE_PREFERENCES, ...config.toolkit?.performance, statusMetrics } } }).toolkit?.performance?.statusMetrics).toEqual(statusMetrics)
  expect([...keys].sort()).toEqual((await scalarSettingsSchemaKeys()).sort())
  const groups = keys.map(key => key.startsWith('profile.') ? 'profile' : key.startsWith('focus.') ? 'focus' : key.startsWith('goals.') || key.startsWith('goalsCommonActions.') ? 'goals' : key.startsWith('notes.') ? 'notes' : key.startsWith('markdown.') ? 'markdown' : key.startsWith('promotion.') || key.startsWith('topicDirectory') ? 'topic' : key.startsWith('continuity.') ? 'continuity' : key.startsWith('automation.') ? 'automation' : key.startsWith('a2a.') ? 'a2a' : key.startsWith('appearance.') ? 'appearance'
    : key.startsWith('notifications.') ? 'notifications' : key.startsWith('browser.') ? 'browser' : key.startsWith('toolkit.') ? 'toolkit' : 'general')
  expect(groups.filter((group, index) => index === 0 || groups[index - 1] !== group)).toEqual(['profile', 'focus', 'goals', 'notes', 'markdown', 'topic', 'continuity', 'automation', 'a2a', 'appearance', 'general', 'notifications', 'browser', 'toolkit'])
  for (const target of ['continuity', 'automation', 'a2a', 'notes', 'markdown', 'goals', 'goalsCommonActions', 'appearance', 'notifications', 'browser', 'browser.toolbar']) {
    const expected = result.entries.filter(entry => entry.key.startsWith(`${target}.`))
    expect(expected.length).toBeGreaterThan(0)
    expect(await executeSettingsControl({ ...envelope, operation: 'settings.get', target }, owner))
      .toEqual({ operation: 'settings.get', partial: true, entries: expected })
  }
  await expect(executeSettingsControl({ ...envelope, operation: 'settings.get', target: 'general' }, owner))
    .rejects.toMatchObject({ code: 'UNSUPPORTED_SETTING' })
  expect(await bytes()).toBe(before)
  expect(save).not.toHaveBeenCalled()
  expect(runtime.prepare).not.toHaveBeenCalled()
})

import { expect, it } from 'vitest'
import { initialConnectionHost, initialConnectionPage, sameBotHost } from '../src/renderer/src/lib/connection-settings-recovery'
import { botTaskSelectionKey } from '../src/renderer/src/lib/bot-task-selection'
import { manualConnectionScope, type ManualConnectionDraft } from '../src/renderer/src/lib/manual-connection-intent'

const original = { hostId: 'remote', runtimeId: 'first' }
const replacement = { hostId: 'remote', runtimeId: 'second' }
const application = { appId: 'app', domain: 'feishu', issuer: 'service' }
const connection = { connectionId: 'bot', adapterId: 'lark', application }
const management = botTaskSelectionKey({ kind: 'management', ...connection, ...application })
const task = { operationId: 'op', hostingTarget: original }
const retained = { management, [management]: task }
const empty = { botTaskSelections: {}, manualConnectionSelections: {}, manualConnectionIntents: {} }
function saved(view: ManualConnectionDraft['view'], target = original, issuer = application.issuer) {
  const draft = { view, selectedConnectionId: 'bot', selectedAdapterId: 'lark', label: 'mine', enabled: true, ...application, issuer }
  return { botTaskSelections: retained, manualConnectionSelections: { lark: target },
    manualConnectionIntents: { [manualConnectionScope('lark', target)]: { channel: 'lark', target, draft } } }
}

it('distinguishes discovery, an unknown owner, and an explicitly requested application', () => {
  const state = { ...empty, botTaskSelections: { enrollment: 'old-id' } }
  expect(initialConnectionHost('lark', empty)).toBeUndefined()
  expect(initialConnectionHost('lark', state)).toBeNull()
  expect(initialConnectionHost('other', state)).toBeUndefined()
  expect(initialConnectionPage('lark', null, state).unconfirmed).toEqual({ kind: 'enrollment', operationId: 'old-id' })
  expect(initialConnectionPage('lark', original, state).view).toBe('loading')
  expect(initialConnectionHost('lark', state, { section: 'lark', hostId: 'remote' })).toBeUndefined()
  expect(initialConnectionHost('lark', state, { section: 'lark', botOrigin: { connection, hostingTarget: original } })).toEqual(original)
})

it.each(['new', 'edit'] as const)('keeps a %s draft on its selected Runtime ahead of an earlier task', view => {
  expect(initialConnectionHost('lark', saved(view, replacement))).toEqual(replacement)
  expect(initialConnectionPage('lark', original, saved(view))).toMatchObject({ view, management: null, draft: { label: 'mine' } })
})

it('resumes only the original application and Host, independent of property order', () => {
  expect(sameBotHost(original, { runtimeId: 'first', hostId: 'remote' })).toBe(true)
  expect(sameBotHost(original, replacement)).toBe(false)
  expect(sameBotHost(null, null)).toBe(false)
  expect(initialConnectionHost('lark', saved('library', replacement))).toEqual(original)
  expect(initialConnectionPage('lark', original, saved('saved'))).toMatchObject({ view: 'management', management: task })
  expect(initialConnectionPage('lark', original, saved('saved', original, 'other')).view).toBe('saved')
  expect(initialConnectionPage('lark', replacement, saved('library', replacement)).view).toBe('library')
  expect(initialConnectionPage('lark', original, saved('saved'), { section: 'lark', botOrigin: { connection, hostingTarget: original } }).view).toBe('saved')
})

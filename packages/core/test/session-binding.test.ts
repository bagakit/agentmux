import { expect, it } from 'vitest'
import { catalogSessionRun, retiredSessionBinding, sameSessionAuthority, sessionRunBinding } from '../src/space-sessions.js'

const authority = { runtimeId: 'original', ownerInstanceId: 'one' }
const expected = { authority, agentSessionId: 'session', runId: 'run' }
const session = { hostId: 'local', agentSessionId: 'session', run: { runId: 'run' } }
const source = { hostId: 'local', agentSessionId: 'session', state: 'retired' as const, retiredAt: 19 }
const stop = { phase: 'retired' as const, agentSessionId: 'session', expectedRun: session.run, retiredAt: 19 }

it('separates the original authority, Session, creation without Run and the observed Run', () => {
  expect(sessionRunBinding(expected, { authority, session })).toBe('matched')
  for (const other of [{ ...authority, runtimeId: 'other' }, { ...authority, ownerInstanceId: 'next' }]) {
    expect(sameSessionAuthority(authority, other)).toBe(false)
    expect(sessionRunBinding(expected, { authority: other, session })).toBe('otherAuthority')
  }
  expect(sessionRunBinding(expected, { authority, session: { ...session, hostId: 'remote' } })).toBe('otherSession')
  expect(sessionRunBinding(expected, { authority, session: { ...session, agentSessionId: 'other' } })).toBe('otherSession')
  expect(sessionRunBinding({ ...expected, runId: null }, { authority, session })).toBe('sessionOnly')
  const saved = { ...expected, runId: 'previous' }
  const resumed = { ...session, retiredRuns: [{ runId: 'previous' }] }
  expect(sessionRunBinding(saved, { authority, session })).toBe('otherRun')
  expect(sessionRunBinding(saved, { authority, session: resumed })).toBe('priorRun')
  expect(catalogSessionRun(resumed, saved)).toBe(false)
  expect(sessionRunBinding(saved, { authority: { ...authority, ownerInstanceId: 'next' }, session: resumed })).toBe('otherAuthority')
})

it('qualifies only a pair from the same catalogue row', () => {
  expect(catalogSessionRun(session, expected)).toBe(true)
  for (const row of [null, { ...expected, agentSessionId: 'other' }, { ...expected, runId: 'other' }])
    expect(catalogSessionRun(session, row)).toBe(false)
})

it('requires positive retirement of the original Run even without retained creation metadata', () => {
  expect(retiredSessionBinding(expected, source)).toBe('inspectStop')
  expect(retiredSessionBinding(expected, source, stop)).toBe('finalRun')
  for (const receipt of [null, { ...stop, phase: 'unconfirmed' as const }, { ...stop, retiredAt: 20 },
    { ...stop, agentSessionId: 'other' }, { ...stop, expectedRun: { runId: 'previous' } }])
    expect(retiredSessionBinding(expected, source, receipt)).toBe('unconfirmed')
  for (const changed of [{ ...source, pendingReopen: {} }, { ...source, hostId: 'other' }, { ...source, agentSessionId: 'other' },
    { ...source, state: 'active' as const }, { ...source, state: 'deleted' as const }])
    expect(retiredSessionBinding(expected, changed, stop)).toBe('unconfirmed')
})

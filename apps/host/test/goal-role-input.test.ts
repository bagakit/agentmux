import { expect, it } from 'vitest'
import { goalRoleInputNote } from '../src/goal-role-input.js'

it('an existing claim without a system segment retains that original source instead of claiming updated guidance adoption', () => {
  expect(goalRoleInputNote('New note', { role: 'manager', goalId: 'goal' }, { agentSessionId: 'manager', run: { runId: 'original-run' } })).toBeUndefined()
})

it('a frozen original application segment survives guidance changes verbatim', () => {
  const original = 'Original application context <literal>\r\n '
  const run = { runId: 'original-run' }
  expect(goalRoleInputNote('Later note', { role: 'executor', goalId: 'goal' }, {
    agentSessionId: 'worker', run, admission: {
      operationId: 'original', startByte: 0, endByte: 4,
      intent: { run, ownerInstanceId: 'owner', prompt: 'body', plan: { kind: 'single-phase', data: 'body' },
        message: { userContent: 'body', systemContext: original } }
    }
  })).toBe(original)
})

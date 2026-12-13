import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

export function goalProofOutput(options = {}) {
  const { values } = parseArgs({ options: { ...options, evidence: { type: 'string' } } })
  const directory = values.evidence ?? process.env.AGENTMUX_GOALS_EVIDENCE_ROOT
  assert.ok(directory, 'Supply --evidence DIR for Goals capture output.')
  return { ...values, evidence: resolve(directory) }
}

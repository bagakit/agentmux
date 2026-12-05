import { expect, it } from 'vitest'
import { pageStepEvidence } from '../src/browser-step-evidence.js'

it('distinguishes an empty change list from an empty page without retaining field states', () => {
  const page = { url: 'https://example.invalid/?private', title: 'Settings', navigationId: 'n', nodes: [], missingFrames: [] }
  const changes = { kind: 'delta', added: 0, updated: 0, removed: 0 } as const
  expect(pageStepEvidence(page)).toMatchObject({ text: 'Settings\n' })
  expect(pageStepEvidence({ ...page, changes })).toMatchObject({ text: 'Settings\nChanges only (0 added, 0 updated, 0 removed)' })
  expect(pageStepEvidence({ ...page, changes: { kind: 'full', reason: 'incomplete' } }))
    .toMatchObject({ text: 'Settings\nComparison unavailable (incomplete)' })
  const node = { ref: '@e1', role: 'checkbox', name: 'Updates', depth: 0, backendNodeId: 73, state: { checked: true } }
  const excerpt = pageStepEvidence({ ...page, changes: { ...changes, updated: 1 }, nodes: [node] })
  expect(excerpt).toEqual({ kind: 'page', truncated: false, text: 'Settings\nChanges only (0 added, 1 updated, 0 removed)\n@e1 checkbox: Updates' })
})

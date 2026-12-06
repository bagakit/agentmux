import { expect, it } from 'vitest'
import { contextRetentionNotice } from '../src/renderer/src/components/settings/context/ContextSettings'

it('keeps source retention separate from Mote reading scope', () => {
  expect(contextRetentionNotice(undefined, 'metadata')).toContain('Host may keep full messages locally')
  expect(contextRetentionNotice(undefined, 'metadata')).toContain('metadata only')
  expect(contextRetentionNotice('metadata', 'full')).toContain('full message bodies are unavailable')
})

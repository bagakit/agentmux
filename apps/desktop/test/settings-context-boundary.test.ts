import { hasContextAuthor, isDocumentOnlyChannel } from '@agentmux/core/context-capabilities'
import { expect, it } from 'vitest'
import { contextRetentionNotice } from '../src/renderer/src/components/settings/context/grantPolicy'

it('keeps source retention separate from Mote reading scope', () => {
  expect(contextRetentionNotice(undefined, 'metadata')).toContain('Host may keep full messages locally')
  expect(contextRetentionNotice(undefined, 'metadata')).toContain('metadata only')
  expect(contextRetentionNotice('metadata', 'full')).toContain('full message bodies are unavailable')
})

it('distinguishes document-only from mixed and unknown channel descriptions', () => {
  expect(isDocumentOnlyChannel(['document', 'automation'])).toBe(true)
  for (const capabilities of [undefined, [], ['history'], ['document', 'history']] as const)
    expect(isDocumentOnlyChannel(capabilities)).toBe(false)
})

it('offers an author profile only for a confirmed message author', () => {
  const event = { senderId: 'person', kind: 'text' } as const
  expect(hasContextAuthor(event)).toBe(true)
  for (const change of [{ deleted: true }, { retained: 'metadata' }, { kind: 'document' }, { senderId: 'system' }] as const)
    expect(hasContextAuthor({ ...event, ...change })).toBe(false)
})

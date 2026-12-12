import { expect, it, vi } from 'vitest'
import { readSiteNote, siteNoteHostname, writeSiteNote } from '../src/knowledge-site.js'
import { parseTopicParams } from '../src/public-rpc-topics.js'
import { SURVEY_SITE_NOTES_KEY } from '../src/survey-site-notes.js'

const hostname = 'docs.example.test'
const topicId = '6u9wznB3GqsH'
const resource = { hostId: 'local', workspaceId: 'scratch', workspacePath: 'workspace', zoneId: 'guide', zonePath: 'guide' }
const revision = 'sha256:' + 'a'.repeat(64)
const target = { hostname, topicId, expectedResource: resource, expectedRevision: revision }
const entry = { scope: hostname, title: 'Guide', form: 'derived', certainty: 'inference', sources: [], content: 'Check the chip.', revision }

function fixture(note: unknown = entry) {
  const call = vi.fn().mockResolvedValueOnce({ entries: [{ key: SURVEY_SITE_NOTES_KEY, value: topicId }] })
    .mockResolvedValueOnce({ resource, entry: note })
  return { call }
}

it('normalizes only a hostname, without accepting private URL components or joining subdomains', () => {
  expect(siteNoteHostname('DOCS.Example.Test.')).toBe(hostname)
  expect(siteNoteHostname('例子.test')).toBe('xn--fsqu00a.test')
  expect(siteNoteHostname('[::1]')).toBe('[::1]')
  for (const raw of ['https://' + hostname, 'user@host', 'a/b', 'a\\b', 'host?query', 'host#anchor', 'host:9090',
    'a%2Eb', 'a\nb', 'a..b', 'a'.repeat(64) + '.test', '']) expect(() => siteNoteHostname(raw)).toThrow()
})

it('keeps malformed drafts out of the lazy creation path', async () => {
  const client = fixture()
  for (const content of ['', ' ', 'x\0y', '界'.repeat(44000)])
    await expect(writeSiteNote(client, { target, content })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(client.call).not.toHaveBeenCalled()
})

it('does not replace a different scope, accept an unobserved custom target or erase a concurrent edit', async () => {
  await expect(readSiteNote(fixture({ ...entry, scope: 'help.example.test' }), hostname))
    .rejects.toMatchObject({ code: 'TOPIC_SCOPE_UNCONFIRMED' })
  const client = fixture(null)
  await expect(writeSiteNote(client, { target: { ...target, expectedResource: null, expectedRevision: null }, content: 'Draft' }))
    .rejects.toMatchObject({ code: 'TOPIC_SCOPE_UNCONFIRMED' })
  expect(client.call).toHaveBeenCalledTimes(2)
  const stale = fixture()
  await expect(writeSiteNote(stale, { target: { ...target, expectedRevision: null }, content: entry.content }))
    .rejects.toMatchObject({ code: 'TOPIC_CONTENT_CONFLICT' })
  expect(stale.call).toHaveBeenCalledTimes(2)
})

it('retains authored metadata and reports an uncertain save without replaying it', async () => {
  const client = fixture()
  client.call.mockResolvedValueOnce({ entry })
  await expect(writeSiteNote(client, { target, content: 'New check' })).rejects.toMatchObject({ code: 'TOPIC_SAVE_UNCONFIRMED' })
  expect(client.call).toHaveBeenCalledTimes(3)
  const [method, params] = client.call.mock.calls[2]!
  expect(method).toBe('topic.knowledge.write')
  expect(params).toMatchObject({ ordinaryTopic: true, expectedResource: resource, expectedRevision: revision,
    title: entry.title, certainty: entry.certainty, scope: hostname, content: 'New check' })
  expect(parseTopicParams(method, params)).toEqual(params)
  const { expectedResource, ...unbound } = params
  expect(() => parseTopicParams(method, unbound)).toThrow()
})

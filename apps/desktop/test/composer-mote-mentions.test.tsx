// @vitest-environment happy-dom
import { act, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { beforeEach, expect, it, vi } from 'vitest'
import { ComposerCompletionEditor } from '@agentmux/client-ui/components/ComposerCompletionEditor'
import { expandSemanticReferences, parseComposerDraft } from '@agentmux/client-ui/composer-semantic-reference'
import { formatAmuxObjectLink, parseAmuxObjectLink } from '@agentmux/core/sharing'
import { SCRATCH_WORKSPACE_ID, scratchTopicPhysicalPath } from '@agentmux/host/mote-model'
import { knownTopicContentSpaceId } from '@agentmux/host/topic-categories'
import type { ScratchTopicSnapshot } from '../src/shared/contracts'
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import * as floating from '../src/renderer/src/lib/pmo-teams-topic-floating'
import * as snapshots from '../src/renderer/src/lib/scratch-topic-snapshots'
import { useComposerMoteMentions } from '../src/renderer/src/lib/use-composer-mote-mentions'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const workspace = composerConfig.workspaces[0]!
const mote: ScratchTopicSnapshot = { id: 'release', title: 'Release', directoryPath: 'release', kind: 'mote',
  topicPath: 'release/topic.md', summary: '', collaborators: [] }
const expected = knownTopicContentSpaceId(workspace, mote)!
const remote = { runtimeId: 'OfficeRuntime', linkId: '222222222222' }
const local = { runtimeId: 'OriginalRuntime', linkId: '111111111111' }
function publish(input: Parameters<typeof api.spatial.ensureLink>[0]) {
  return { target: { runtimeId: local.runtimeId, spaceId: input.spaceId, ...(input.eventId ? { eventId: input.eventId } : {}) }, address: local,
    url: formatAmuxObjectLink({ kind: 'mote', address: local }), operationId: input.operationId,
    source: { runtimeId: local.runtimeId, ownerInstanceId: 'owner' }, diskDurability: 'confirmed' as const }
}
function directory(topics: ScratchTopicSnapshot[]) {
  useAppStore.setState({ scratchTopicSnapshots: { [workspace.id]: {
    scope: snapshots.scratchTopicsScope(workspace), topics, revision: 0, error: null, reading: false
  } } })
}
beforeEach(() => {
  vi.spyOn(api.continuousProgress, 'list').mockResolvedValue({ loops: [] })
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  useAppStore.setState({ agentComposerDrafts: { 'agent-1': '' } })
  directory([mote, { ...mote, id: 'notes', kind: 'topic', directoryPath: 'notes' },
    { ...mote, id: 'old', directoryPath: 'old', moteArchive: { state: 'archived', version: '1' } }])
  vi.spyOn(api.spatial, 'ensureLink').mockImplementation(async input => publish(input))
  const original = { open: false, preview: false, linkedMotes: [{
    hostId: 'work', name: mote.title, baseName: 'Office', workspaceName: 'Team', address: remote,
    reference: { runtimeId: remote.runtimeId, spaceId: expected }
  }] }
  vi.spyOn(floating, 'readPmoTeamsTopicFloatingState').mockReturnValue(original)
})
function Completion() {
  const [query, setQuery] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const { items: references } = useComposerMoteMentions(query !== null, query ?? '', 'test')
  return <><ComposerCompletionEditor aria-label="Test" value={draft} disabled={false} placeholder=""
    references={references} onCompletionQuery={next => setQuery(next?.kind === 'reference' ? next.query : null)}
    onValueChange={setDraft} onKeyDown={() => {}} /><output>{draft}</output></>
}
const value = () => dom.draft()!
const options = () => [...document.querySelectorAll<HTMLButtonElement>('.composer__suggestions [role="option"]')]
async function type(text: string) {
  const editor = (dom.editor() as HTMLElement & { editor: Editor }).editor
  await act(async () => {
    editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
    editor.commands.setTextSelection(text.length + 1)
  })
}
it('publishes only the chosen Mote, rejects a wrong target and reuses the operation on explicit retry', async () => {
  const publishLink = vi.mocked(api.spatial.ensureLink)
  publishLink.mockImplementationOnce(async input => publish({ ...input, spaceId: 'other' }))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await type('Ask @Release')
  expect(options()).toHaveLength(3)
  expect(options().filter(row => row.getAttribute('aria-label') === 'Release · 讨论串')).toHaveLength(1)
  const choose = () => act(async () => options().find(button => button.textContent!.includes('Project'))!.click())
  expect(publishLink).not.toHaveBeenCalled()
  await choose()
  expect(value()).toBe('Ask @Release')
  expect(document.body.textContent).toContain('retry')
  await choose()
  expect(publishLink).toHaveBeenCalledTimes(2)
  expect(publishLink.mock.calls[0]![0].spaceId).toBe(expected)
  expect(publishLink.mock.calls[1]).toEqual(publishLink.mock.calls[0])
  expect(parseComposerDraft(value())[1]).toMatchObject({ reference: { kind: 'mention', label: 'Release' } })
  expect(parseAmuxObjectLink(expandSemanticReferences(value()).slice(4).trim())).toEqual({ kind: 'mote', address: local })
})
it('keeps the new draft when the user edits during original link publication', async () => {
  let complete!: () => void
  const wait = new Promise<void>(resolve => { complete = resolve })
  vi.mocked(api.spatial.ensureLink).mockImplementationOnce(async input => { await wait; return publish(input) })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await type('@Release')
  await act(async () => options().find(button => button.textContent!.includes('Project'))!.click())
  expect(api.spatial.ensureLink).toHaveBeenCalledOnce()
  await type('My next thought')
  await act(async () => complete())
  expect(value()).toBe('My next thought')
})

it('preserves the saved issuer for a linked Mote, even when its name and Space ID collide locally', async () => {
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await type('@office')
  expect(options()).toHaveLength(1)
  await act(async () => options()[0]!.click())
  expect(parseAmuxObjectLink(expandSemanticReferences(value()).trim())).toEqual({ kind: 'mote', address: remote })
  expect(api.spatial.ensureLink).not.toHaveBeenCalled()
})
it('never guesses a path when the original identity is unknown, and ignores a directory from a different Host', async () => {
  directory([{ ...mote, id: 'unknown', title: 'Pending', readError: 'offline' }])
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await type('@Pending')
  expect(options()).toHaveLength(1)
  expect(options()[0]!.disabled).toBe(true)
  await act(async () => { useAppStore.setState({ config: { ...composerConfig, workspaces: [{ ...workspace, hostId: 'other' }] } }) })
  expect(options()).toHaveLength(0)
  expect(api.spatial.ensureLink).not.toHaveBeenCalled()
})
it('ignores unrelated store traffic and only reads the Mote directory while a mention is open', async () => {
  const reads = vi.spyOn(snapshots, 'scratchTopicsForWorkspace')
  await dom.render(<Completion />)
  await type('Just text')
  expect(reads).not.toHaveBeenCalled()
  expect(floating.readPmoTeamsTopicFloatingState).not.toHaveBeenCalled()
  await type('@R')
  const count = reads.mock.calls.length
  expect(count).toBeGreaterThan(0)
  await type('@Re')
  await act(async () => { for (let i = 0; i < 100; i++) useAppStore.setState({ agentNames: { other: 'item' + i } }) })
  expect(reads).toHaveBeenCalledTimes(count)
  await type('Done')
  await act(async () => directory([mote]))
  expect(reads).toHaveBeenCalledTimes(count)
  expect(api.spatial.ensureLink).not.toHaveBeenCalled()
})

it('offers the Mote main once across executor generations and preserves an unrelated namesake', async () => {
  const scratch = { ...workspace, id: SCRATCH_WORKSPACE_ID, path: workspace.path + '/scratch' }
  const original = { ...mote, physicalDirectoryPath: scratch.path + '/private-mote' }
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace, scratch] },
    scratchTopicSnapshots: { [scratch.id]: { scope: snapshots.scratchTopicsScope(scratch), topics: [original], revision: 0, error: null, reading: false } } })
  const history = Array.from({ length: 12 }, (_, index) => ({
    ...composerSession('previous-' + index), workspacePath: scratchTopicPhysicalPath(scratch, original)
  }))
  useAppStore.setState({ sessions: [composerSession(), ...history, composerSession('outside')],
    agentNames: { outside: mote.title } })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await type('@Release')
  const choices = options().filter(row => !row.hasAttribute('aria-label'))
  expect(choices.map(row => row.textContent)).not.toEqual(expect.arrayContaining([expect.stringContaining('previous-')]))
  expect(choices).toHaveLength(3)
  expect(choices.filter(row => row.textContent?.includes('主对话'))).toHaveLength(2)
  expect(options().some(row => row.title.includes(history[0]!.workspacePath))).toBe(false)
  expect(api.spatial.ensureLink).not.toHaveBeenCalled()
  await act(async () => choices.find(row => row.closest('[aria-label="Agents"]'))!.click())
  expect(expandSemanticReferences(value()).trim()).toBe('amux://agent/outside')
})

function threadDirectory() {
  const work = vi.spyOn(api.moteDialogue, 'read').mockImplementation(async ({ target }) => {
    const identity = { hostId: workspace.hostId, moteId: target.spaceId }
    return {
      main: { target, identity, status: 'ready', resource: null, documentRevision: null, roleRevision: null, current: null, issue: null },
      links: [3, 2, 1].map(sequence => ({
        sequence, identity, operationId: 'op' + sequence, associatedAt: sequence, kind: 'work' as const,
        eventId: sequence === 1 ? 'prepare' : 'verify', mainRoleRevision: 'r', main: { hostId: 'local', agentSessionId: 'sender' },
        origin: { hostId: 'local', messageId: 'm' + sequence, threadId: 'thread', senderSessionId: 'sender',
          recipientSessionId: 'recipient' + sequence, createdAt: sequence }
      })),
      incarnation: 'generation', throughSequence: 3, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null
    }
  })
  const handson = vi.spyOn(api.moteDialogue.handson, 'list').mockImplementation(async ({ target, before }) => ({
    threads: [{ sequence: before ? 1 : 2, target, operationId: before ? 'review' : 'deploy', title: before ? '评审' : '发布',
      project: { spaceId: 'project', zoneId: 'zone', displayWorkspaceId: 'workspace', groupId: null },
      state: 'pending', agent: null, address: null, issue: null }],
    next: before ? null : 2
  }))
  return { work, handson }
}
const openThreads = () => act(async () => options().find(row => row.getAttribute('aria-label') === 'Release · 讨论串')!.click())
const clickRow = (text: string) => act(async () => options().find(row => row.textContent?.includes(text))!.click())

it('reads only the selected Mote and publishes one exact work event across recipients', async () => {
  const { work, handson } = threadDirectory()
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await type('Ask @Release')
  expect(work).not.toHaveBeenCalled()
  expect(handson).not.toHaveBeenCalled()
  await openThreads()
  expect(work).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'work', target: expect.objectContaining({ spaceId: expected }) }))
  expect(handson).toHaveBeenCalledOnce()
  expect(value()).toBe('Ask @Release')
  expect(options().filter(row => row.textContent?.includes('verify'))).toHaveLength(1)
  expect(options().some(row => row.textContent?.includes('prepare'))).toBe(true)
  expect(api.spatial.ensureLink).not.toHaveBeenCalled()
  await clickRow('verify')
  expect(api.spatial.ensureLink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ spaceId: expected, eventId: 'verify' }))
  expect(parseAmuxObjectLink(expandSemanticReferences(value()).slice(4).trim())).toEqual({ kind: 'mote', address: local })
})

it('keeps Main usable during partial failures and pages Handson by operation, without publishing navigation', async () => {
  const { work, handson } = threadDirectory()
  work.mockRejectedValueOnce(new Error('offline'))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await type('@Release')
  await openThreads()
  expect(options().some(row => row.textContent?.includes('主对话') && !row.disabled)).toBe(true)
  await clickRow('重新读取工作讨论')
  expect(work).toHaveBeenCalledTimes(2)
  await clickRow('更多 Handson')
  expect(handson).toHaveBeenLastCalledWith(expect.objectContaining({ before: 2 }))
  expect(options().some(row => row.textContent?.includes('发布'))).toBe(true)
  expect(api.spatial.ensureLink).not.toHaveBeenCalled()
  await clickRow('评审')
  expect(api.spatial.ensureLink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ spaceId: expected, eventId: 'handson:review' }))
  expect(parseComposerDraft(value())[0]).toMatchObject({ reference: { kind: 'mention', label: 'Release · 评审' } })
})

it('discards late thread results after leaving the selected Mote', async () => {
  const { handson } = threadDirectory()
  let complete!: () => void
  const wait = new Promise<void>(resolve => { complete = resolve })
  const list = handson.getMockImplementation()!
  handson.mockImplementationOnce(async request => { await wait; return list(request) })
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await type('@Release')
  await openThreads()
  await clickRow('返回')
  await type('@Office')
  await act(async () => complete())
  expect(options()).toHaveLength(1)
  expect(options()[0]?.textContent).toContain('Office')
  expect(api.spatial.ensureLink).not.toHaveBeenCalled()
  expect(value()).toBe('@Office')
})

it('allows keyboard navigation to threads without inserting or sending the main mention', async () => {
  const { work } = threadDirectory()
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await type('@Release')
  const related = options().find(button => button.getAttribute('aria-label') === 'Release · 讨论串')!
  await dom.press('Tab')
  expect(document.activeElement).toBe(options()[0])
  await dom.press('Tab', {}, options()[0])
  expect(document.activeElement).toBe(related)
  await dom.press('Enter', {}, related)
  expect(work).toHaveBeenCalledOnce()
  expect(api.spatial.ensureLink).not.toHaveBeenCalled()
  expect(value()).toBe('@Release')
  await dom.press('Escape')
  expect(options()).toHaveLength(0)
  expect(value()).toBe('@Release')
})

it('keeps identically named Motes in one location distinguishable and rejects threads from a different target', async () => {
  directory([mote, { ...mote, id: 'another', directoryPath: 'another' }])
  const { handson } = threadDirectory()
  const list = handson.getMockImplementation()!
  handson.mockImplementationOnce(request => list({ ...request, target: { ...request.target, spaceId: 'wrong' } }))
  await dom.render(<AgentSessionComposer sessionId="agent-1" />)
  await type('@Release')
  const localMains = options().filter(button => button.textContent?.includes('Project'))
  expect(localMains).toHaveLength(2)
  expect(localMains[0]!.textContent).not.toBe(localMains[1]!.textContent)
  await openThreads()
  expect(options().some(button => button.textContent?.includes('发布'))).toBe(false)
  await clickRow('重新读取 Handson')
  await clickRow('发布')
  expect(api.spatial.ensureLink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ spaceId: expected, eventId: 'handson:deploy' }))
})

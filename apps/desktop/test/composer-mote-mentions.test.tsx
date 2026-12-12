// @vitest-environment happy-dom
import { act, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { beforeEach, expect, it, vi } from 'vitest'
import { ComposerCompletionEditor } from '@agentmux/client-ui/components/ComposerCompletionEditor'
import { expandSemanticReferences, parseComposerDraft } from '@agentmux/client-ui/composer-semantic-reference'
import { formatAmuxObjectLink, parseAmuxObjectLink } from '@agentmux/core/sharing'
import { knownTopicContentSpaceId } from '@agentmux/host/topic-categories'
import type { ScratchTopicSnapshot } from '../src/shared/contracts'
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import * as floating from '../src/renderer/src/lib/pmo-teams-topic-floating'
import * as snapshots from '../src/renderer/src/lib/scratch-topic-snapshots'
import { useComposerMoteMentions } from '../src/renderer/src/lib/use-composer-mote-mentions'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const workspace = composerConfig.workspaces[0]!
const mote: ScratchTopicSnapshot = { id: 'release', title: 'Release', directoryPath: 'release', kind: 'mote',
  topicPath: 'release/topic.md', summary: '', collaborators: [] }
const expected = knownTopicContentSpaceId(workspace, mote)!
const remote = { runtimeId: 'OfficeRuntime', linkId: '222222222222' }
const local = { runtimeId: 'OriginalRuntime', linkId: '111111111111' }
function publish(input: Parameters<typeof api.spatial.ensureLink>[0]) {
  return { target: { runtimeId: local.runtimeId, spaceId: input.spaceId }, address: local,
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
  const references = useComposerMoteMentions(query !== null, query ?? '')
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
  expect(options()).toHaveLength(2)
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

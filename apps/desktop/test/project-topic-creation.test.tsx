// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { UNCLASSIFIED_TOPIC_CATEGORY_ID } from '@agentmux/host/topic-categories'
import { directoryIdentity } from '../src/shared/space-addresses'
import type { ScratchTopicSnapshot, WorkspaceRecord } from '../src/shared/contracts'
import { SpaceCreateMenu } from '../src/renderer/src/components/SpaceCreateMenu'
import { useProjectTopicCreation } from '../src/renderer/src/hooks/useProjectTopicCreation'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const dom = composerDOM()
const workspace: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', kind: 'folder', path: fixturePath('topic-creation') }
const directoryPath = fixturePath('inbox')
const inbox = { categoryId: UNCLASSIFIED_TOPIC_CATEGORY_ID, spaceId: directoryIdentity('local', directoryPath),
  hostId: 'local', title: 'Inbox', revision: 'one', directoryPath }
const otherSpaceId = directoryIdentity('local', fixturePath('second'))
const topic: ScratchTopicSnapshot = { id: 'view:created', title: 'New Topic', summary: '', collaborators: [],
  directoryPath: fixturePath('created'), topicPath: fixturePath('created/topic.md') }

function prepare() {
  const create = vi.fn<ReturnType<typeof useAppStore.getState>['createScratchTopic']>().mockResolvedValue(topic)
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace] }, topicCategories: [inbox],
    createScratchTopic: create, reportError: vi.fn() })
  return create
}

it('shares the renamed default project with the global menu and leaves unrelated actions enabled', async () => {
  const create = prepare()
  let release!: (value: ScratchTopicSnapshot) => void
  create.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  function Menu() {
    const current = useProjectTopicCreation(workspace, inbox.spaceId)
    const other = useProjectTopicCreation(workspace, otherSpaceId)
    return <>
      <SpaceCreateMenu onOpenFolder={vi.fn()} />
      <button disabled={current.creating} onClick={() => void current.createTopic()}>Inbox</button>
      <button disabled={other.creating} onClick={() => void other.createTopic()}>Other</button>
    </>
  }
  await dom.render(<Menu />)
  const button = (name: string) => [...dom.container.querySelectorAll('button')].find(node => node.textContent === name)!
  await act(async () => button('Inbox').click())
  expect(button('Inbox').disabled).toBe(true)
  await act(async () => button('Other').click())
  expect(create).toHaveBeenCalledWith(undefined, undefined, { spaceId: otherSpaceId })
  expect(button('Inbox').disabled).toBe(true)
  await act(async () => dom.container.querySelector('[aria-label="Add Space"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const menu = (label: string) => [...document.querySelectorAll('[role="menuitem"]')].find(node => node.textContent === label)!
  expect(menu('New Topic in Inbox').getAttribute('aria-disabled')).toBe('true')
  expect(menu('Create Mote').getAttribute('aria-disabled')).not.toBe('true')
  expect(menu('Open Folder As a Project').getAttribute('aria-disabled')).not.toBe('true')
  await act(async () => release(topic))
  expect(menu('New Topic in Inbox').getAttribute('aria-disabled')).not.toBe('true')
  expect(button('Inbox').disabled).toBe(false)
  await act(async () => (menu('New Topic in Inbox') as HTMLElement).click())
  expect(create).toHaveBeenCalledTimes(3)
  expect(create).toHaveBeenLastCalledWith()
})

it('joins the original receipt before repaint, releases a failure and accepts a later independent creation', async () => {
  const create = prepare()
  create.mockRejectedValueOnce(new Error('Write rejected'))
  let first!: ReturnType<typeof useProjectTopicCreation>, second!: typeof first
  function Commands() {
    first = useProjectTopicCreation(workspace)
    second = useProjectTopicCreation(workspace, inbox.spaceId)
    return null
  }
  await dom.render(<Commands />)
  await act(async () => {
    const settled = await Promise.allSettled([first.createTopic(), second.createTopic()])
    expect(settled.map(result => result.status)).toEqual(['rejected', 'rejected'])
  })
  expect(create).toHaveBeenCalledExactlyOnceWith()
  expect(second.creating).toBe(false)
  await act(async () => { await second.createTopic() })
  expect(create).toHaveBeenCalledTimes(2)
  expect(create).toHaveBeenLastCalledWith(undefined, undefined, { spaceId: inbox.spaceId })
})

it.each([
  { change: 'path', destination: { ...workspace, path: fixturePath('other') } },
  { change: 'host', destination: { ...workspace, hostId: 'other' } }
])('does not retarget a queued click after a workspace $change change', async ({ destination }) => {
  const create = prepare()
  let action!: ReturnType<typeof useProjectTopicCreation>
  function Command() { action = useProjectTopicCreation(workspace); return null }
  await dom.render(<Command />)
  await act(async () => {
    const request = action.createTopic()
    useAppStore.setState({ config: { ...composerConfig, workspaces: [destination] } })
    await expect(request).rejects.toThrow('workspace changed')
  })
  expect(create).not.toHaveBeenCalled()
  expect(action.creating).toBe(false)
})

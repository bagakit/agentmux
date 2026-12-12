// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { projectTopicMaterialsPath, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { projectTemplateEntries, type ProjectTemplateParams, type ProjectTemplateResult } from '@agentmux/core/control'
import { api } from '../src/renderer/src/lib/api'
import { ProjectKnowledgeTemplate } from '../src/renderer/src/components/ProjectKnowledgeTemplate'
import { composerDOM } from './helpers/composer-dom-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const dom = composerDOM()
const resource = { hostId: 'local', workspaceId: 'repo', workspacePath: fixturePath('workspace'),
  zoneId: 'worktree', zonePath: fixturePath('workspace/feature') }
const target = { spaceId: 'project', resource }
const preview = 'b'.repeat(64)
const reply = (action: ProjectTemplateResult['action'], status: ProjectTemplateResult['items'][number]['status']): ProjectTemplateResult =>
  ({ ...target, action, items: ['README.md','refs','outcome'].map(path => ({ path, kind: path === 'README.md' ? 'file' : 'directory', status })) })
async function click(label: string) {
  const button = Array.from(dom.container.querySelectorAll('button')).find(item => item.textContent === label)
  expect(button, label).toBeDefined()
  await act(async () => button!.click())
}

it('previews only the selected worktree, cancels without writing and checks a lost response without replay', async () => {
  const call = vi.spyOn(api.topics, 'call')
    .mockResolvedValueOnce({ ...reply('preview', 'absent'), preview })
    .mockResolvedValueOnce({ ...reply('preview', 'absent'), preview })
    .mockRejectedValueOnce(new Error('Lost reply'))
    .mockImplementationOnce(async (_method, params) => ({
      ...reply('inspect', 'exists'), ...('operationId' in params ? { operationId: params.operationId } : {})
    }))
  const onCreated = vi.fn()
  await dom.render(<ProjectKnowledgeTemplate {...target} onCreated={onCreated} />)
  expect(call).not.toHaveBeenCalled()
  await click('Preview knowledge template')
  expect(dom.container.textContent).toContain(resource.zonePath)
  expect(dom.container.textContent).toContain('README.md')
  await click('Cancel')
  expect(call).toHaveBeenCalledTimes(1)
  await click('Preview knowledge template')
  await click('Create files')
  expect(dom.container.textContent).toContain('Lost reply')
  const submission = call.mock.calls[2]![1] as ProjectTemplateParams
  expect(submission).toEqual({ ...target, action: 'apply', expectedPreview: preview, operationId: expect.any(String) })
  await dom.render(<ProjectKnowledgeTemplate {...target} resource={{ ...resource, zoneId: 'different' }} onCreated={onCreated} />)
  expect(dom.container.textContent).not.toContain('Check files')
  await dom.render(<ProjectKnowledgeTemplate {...target} onCreated={onCreated} />)
  await click('Check files')
  expect(call.mock.calls[3]).toEqual(['topic.knowledge.template', { ...target, action: 'inspect',
    operationId: submission.action === 'apply' && submission.operationId }])
  expect(onCreated).not.toHaveBeenCalled()
  expect(dom.container.textContent).not.toContain('Knowledge files created')
  expect(call).toHaveBeenCalledTimes(4)
  await click('Close')
})

it('does not apply a stale preview across two same-name directories', async () => {
  const call = vi.spyOn(api.topics, 'call').mockResolvedValueOnce({ ...reply('preview', 'absent'), preview })
  const onCreated = vi.fn()
  await dom.render(<ProjectKnowledgeTemplate {...target} onCreated={onCreated} />)
  await click('Preview knowledge template')
  await dom.render(<ProjectKnowledgeTemplate {...target} resource={{ ...resource, zoneId: 'other' }} onCreated={onCreated} />)
  expect(dom.container.textContent).not.toContain('Create files')
  expect(call).toHaveBeenCalledTimes(1)
})

const topicId = '23456789ABCD'
const folder = { topicId, title: 'Research', path: projectTopicMaterialsPath(topicId),
  template: true, overview: projectTopicMaterialsPath(topicId) + '/README.md', include: <button>Add only folder</button>, onOpen: vi.fn() }
const original = { ...target, topicId, resource: { ...resource, zoneId: projectTopicZoneId(topicId) } }
function receipt(params: ProjectTemplateParams): ProjectTemplateResult {
  return {
    ...original, action: params.action,
    ...(params.action === 'preview' ? { preview } : { operationId: params.operationId }),
    items: projectTemplateEntries(topicId).map(({ path, kind, reusable }) => ({
      path, kind, status: reusable || params.action === 'inspect' ? 'exists' : params.action === 'apply' ? 'created' : 'absent'
    }))
  }
}

it('keeps a delayed folder receipt in its original project even when the new project shares the directory', async () => {
  const onCreated = vi.fn()
  let finish!: () => void
  const held = new Promise<void>(resolve => { finish = resolve })
  const call = vi.spyOn(api.topics, 'call').mockImplementation(async (_method, input) => {
    const params = input as ProjectTemplateParams
    if (params.action === 'apply') await held
    return receipt(params)
  })
  await dom.render(<ProjectKnowledgeTemplate {...original} materials={folder} onCreated={onCreated} />)
  await click('Preview Topic folder')
  expect(call).toHaveBeenCalledExactlyOnceWith('topic.knowledge.template', { ...original, action: 'preview' })
  await click('Create Topic folder')
  await dom.render(<ProjectKnowledgeTemplate {...original} spaceId="another" materials={folder} onCreated={onCreated} />)
  await act(async () => { finish(); await held })
  expect(dom.container.textContent).toContain('Preview Topic folder')
  expect(dom.container.textContent).not.toContain('Open README')
  expect(dom.container.textContent).not.toContain('Check files')
  expect(onCreated).not.toHaveBeenCalled()
})

it.each(['partial', 'wrong project', 'wrong operation'] as const)('checks the original Topic folder after a %s reply without opening or adding it', async failure => {
  const call = vi.spyOn(api.topics, 'call').mockImplementation(async (_method, input) => {
    const params = input as ProjectTemplateParams
    const result = receipt(params)
    if (params.action === 'apply') {
      if (failure === 'wrong project') result.spaceId = 'foreign'
      if (failure === 'wrong operation') result.operationId = 'other-operation'
      if (failure === 'partial') {
        result.items.at(-1)!.status = 'unknown'
        result.issue = 'Check the original folder.'
      }
    }
    return result
  })
  const onCreated = vi.fn()
  await dom.render(<ProjectKnowledgeTemplate {...original} materials={folder} onCreated={onCreated} />)
  await click('Preview Topic folder')
  await click('Create Topic folder')
  expect(dom.container.querySelector('[role="status"]')?.textContent).toContain(failure === 'partial' ? 'original folder' : 'template receipt')
  expect(dom.container.textContent).not.toContain('Open README')
  expect(dom.container.textContent).not.toContain('Add only folder')
  const submission = call.mock.calls[1]![1] as ProjectTemplateParams
  expect(submission).toEqual({ ...original, action: 'apply', expectedPreview: preview, operationId: expect.any(String) })
  await dom.render(<ProjectKnowledgeTemplate {...original} onCreated={onCreated} />)
  expect(dom.container.textContent).toContain('Preview knowledge template')
  expect(dom.container.textContent).not.toContain('Check files')
  await dom.render(<ProjectKnowledgeTemplate {...original} materials={folder} onCreated={onCreated} />)
  await click('Check files')
  expect(call).toHaveBeenCalledTimes(3)
  expect(call.mock.calls[2]).toEqual(['topic.knowledge.template', { ...original,
    action: 'inspect', operationId: submission.action === 'apply' && submission.operationId }])
  expect(dom.container.textContent).not.toContain('Topic folder created')
  expect(dom.container.textContent).not.toContain('Add only folder')
  await click('Close')
})

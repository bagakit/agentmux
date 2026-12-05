// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { ProjectTemplateParams, ProjectTemplateResult } from '@agentmux/core/control'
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
    .mockResolvedValueOnce(reply('inspect', 'exists'))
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

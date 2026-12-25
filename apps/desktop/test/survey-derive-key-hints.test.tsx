// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { SurveyDeriveTools, SurveyDeriveWorkspace, useSurveyDerive, type Workspace } from '../src/renderer/src/components/SurveyDeriveWorkspace'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const button = (name: string) => dom.container.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]')!

it('shows available shortcuts in expanded tools and walks the task help, selection and preview back in order', async () => {
  const history = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValue([{
    operationId: 'request', target: { hostId: 'local', sessionId: 'reader', presentationSessionId: 'view' },
    createdAt: 10, agentName: 'Reader', label: 'Compare tabs', pageCount: 1, citations: true,
    promptHash: 'a'.repeat(64), materialStart: 3, materialLength: 8
  }])
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
  const snapshot = await api.browser.create('page', 'https://example.test/', 'workspace')
  const tab = createWorkbenchTab('page', { ...snapshot, kind: 'browser', workspaceId: 'workspace', regionId: 'r', browserId: snapshot.id })
  let work!: Workspace
  function Survey({ collapsed }: { collapsed: boolean }) {
    work = useSurveyDerive('work', 'Work', new Map(), 'work', true)
    return <>
      <SurveyDeriveTools work={work} collapsed={collapsed} visible resume={vi.fn()} sources={[{ kind: 'tab', tab, zoneId: null }]} />
      <SurveyDeriveWorkspace work={work} visible onPage={vi.fn()} />
    </>
  }
  await dom.render(<Survey collapsed />)
  expect(dom.container.querySelector('.survey-derive-tools kbd')).toBeNull()
  await dom.render(<Survey collapsed={false} />)
  expect(button('Review Derive tasks').querySelector('kbd')?.textContent).toBe('T')
  expect(button('Derive selected pages').querySelector('kbd')?.textContent).toBe('D')
  await act(async () => work.findTasks())
  const trigger = button('Keyboard shortcuts')
  expect(trigger.textContent).toContain('Shortcuts')
  expect(trigger.querySelector('kbd')?.textContent).toBe('?')
  const press = (key: string) => dom.press(key, {}, document.activeElement as HTMLElement)
  await press('ArrowDown')
  expect(document.activeElement?.matches('.survey-task')).toBe(true)
  await press('p')
  await press(' ')
  await press('?')
  const guide = document.getElementById(trigger.getAttribute('aria-controls')!)
  expect(guide?.getAttribute('aria-label')).toBe('Survey shortcuts')
  expect(guide?.tabIndex).toBe(0)
  guide!.focus()
  const preview = () => dom.container.querySelector('.survey-task-toggle')?.getAttribute('aria-expanded')
  const selected = () => dom.container.querySelector('.survey-task-pick input:checked')
  await press('Escape')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(guide?.isConnected).toBe(false)
  expect(document.activeElement).toBe(trigger)
  expect(selected()).toBeTruthy()
  expect(preview()).toBe('true')
  await press('Escape')
  expect(selected()).toBeNull()
  expect(preview()).toBe('true')
  await press('Escape')
  expect(preview()).toBe('false')
  expect(work.listing).toBe(true)
  expect(history).toHaveBeenCalledOnce()
})

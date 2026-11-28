// @vitest-environment happy-dom
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { DEFAULT_NOTEBOOK_ID, type NotebookPage } from '@agentmux/core/notebook-catalog'
import { fixtureEpoch, fixturePath } from '../../../test/fixture-values.mjs'
import { NotebookHome, NotebookNavigation } from '../src/renderer/src/components/NotebookNavigation'
import type { NotebookDirectoryView } from '../src/renderer/src/components/NotebookViews'
import { RecallLocationReview } from '../src/renderer/src/components/RecallLocationReview'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const notebook = { notebookId: DEFAULT_NOTEBOOK_ID, name: 'Field notes', createdAt: fixtureEpoch(1) }
const parent: NotebookPage = {
  noteId: 'week-one', notebookId: notebook.notebookId, parentNoteId: null, title: 'Week one',
  resource: { workspaceId: 'notes', hostId: 'local', workspacePath: fixturePath('notes'), path: 'week-one.recall.md' },
  sources: [], topics: [], createdAt: fixtureEpoch(1), updatedAt: fixtureEpoch(4)
}
const duplicate = (noteId: string): NotebookPage => ({ ...parent, noteId, parentNoteId: parent.noteId,
  title: 'Interview', resource: { ...parent.resource, path: `research/${noteId}/fieldwork/interview.recall.md` } })
const interviews = [duplicate('pointer'), duplicate('zoom')]
const journalDay = new Date(fixtureEpoch(2)).toISOString().slice(0, 10)
const daily: NotebookPage = { ...parent, noteId: `daily-${journalDay}`, title: 'Daily', resource: { ...parent.resource, path: 'daily.recall.md' } }
const pages = [parent, ...interviews, daily]

it('keeps one Notebook identity, scope and keyboard mode switch across the directory presentations', async () => {
  function Directory() {
    const [view, setView] = useState<NotebookDirectoryView>('tree')
    return <NotebookHome notebook={notebook} pages={pages} pending={false} onCreate={vi.fn()} onOpen={vi.fn()} query=""
      active={false} view={view} onViewChange={setView} archived />
  }
  await dom.render(<Directory />)
  const title = dom.container.querySelector('h1')
  const controls = dom.container.querySelector('[aria-label="Notebook presentation"]')
  const header = title?.closest('header')
  expect(title?.textContent).toBe(notebook.name)
  expect(header?.textContent).toContain('Archived')
  expect(controls?.closest('header')).toBe(header)
  for (const view of ['Cards', 'Graph', 'Tree']) {
    await dom.click(`[aria-label="${view} view"]`)
    expect(dom.container.querySelector('h1')).toBe(title)
    expect(dom.container.querySelector('[aria-label="Notebook presentation"]')).toBe(controls)
    expect(controls?.querySelector(`[aria-label="${view} view"]`)?.getAttribute('aria-selected')).toBe('true')
    expect(header?.textContent).toContain('Archived')
  }
})

it('keeps the directory destination distinct from archive scope and shows a single first-page action', async () => {
  const create = vi.fn(), select = vi.fn(), changeScope = vi.fn()
  await dom.render(<><NotebookNavigation notebooks={[notebook]} pages={[]} selectedId={notebook.notebookId}
    selectedNoteId={null} onSelect={select} onOpen={vi.fn()} onCreateChild={vi.fn()} query="" onQuery={vi.fn()}
    onCreate={create} pending={false} actions={null} archived={false} onArchivedChange={changeScope} directoryOpen directoryActive />
  <NotebookHome notebook={notebook} pages={[]} pending={false} onCreate={create} onOpen={vi.fn()} query="" navigationVisible /></>)
  const entry = dom.container.querySelector(`[aria-label="Notebook directory: ${notebook.name}"]`)
  const scopes = dom.container.querySelector('[aria-label="Page scope"]')
  expect(entry?.textContent).toBe('Directory')
  expect(scopes?.querySelector('[aria-pressed="true"]')?.textContent).toBe('Active')
  await dom.click('[aria-label="Archived pages"]')
  expect(changeScope).toHaveBeenCalledExactlyOnceWith(true)
  expect(select).not.toHaveBeenCalled()
  const newPage = `[aria-label="Write first page in ${notebook.name}"]`
  expect(dom.container.querySelectorAll(newPage)).toHaveLength(1)
  await dom.click(newPage)
  expect(create).toHaveBeenCalledOnce()
})

it('uses the shortest distinguishable paths in both Notebook views and opens the exact page without reading Note bodies', async () => {
  const open = vi.fn(), read = vi.spyOn(api.notebooks, 'content')
  for (const view of ['tree', 'cards'] as const) {
    await dom.render(<NotebookHome notebook={notebook} pages={pages} pending={false} onCreate={vi.fn()} onOpen={open} query="" view={view} />)
    const directory = dom.container.querySelector(view === 'cards' ? '.recall-note-cards' : '.notebook-page-directory')!
    for (const interview of interviews) {
      const item = directory.querySelector(`[data-note-id="${interview.noteId}"]`)
      expect(item?.textContent).toContain(`${interview.noteId}/fieldwork/interview.recall.md`)
      expect(item?.textContent).not.toContain('research/')
      if (view === 'cards') {
        expect(item?.textContent).toContain('In Week one')
        expect(item?.querySelector('time')?.textContent).toContain('Catalog updated')
      } else {
        expect(item?.querySelector('time')?.textContent).not.toContain('Catalog updated')
        expect(item?.querySelector('time')?.getAttribute('aria-label')).toContain('Catalog updated')
      }
    }
    expect(directory.textContent).not.toContain('Original note')
    const day = directory.querySelector(`[data-note-id="${daily.noteId}"] time`)
    expect(day?.getAttribute('datetime')).toBe(journalDay)
    await dom.click(`[data-note-id="${interviews[1]!.noteId}"]`)
    expect(open).toHaveBeenLastCalledWith(interviews[1])
  }
  expect(open).toHaveBeenCalledTimes(2)
  expect(read).not.toHaveBeenCalled()
})

it('distinguishes sidebar names even when only the main directory shows their different metadata', async () => {
  const open = vi.fn(), createChild = vi.fn()
  const readNote = vi.spyOn(api.notebooks, 'content'), readFile = vi.spyOn(api.files, 'readPublic')
  const second = { ...interviews[1]!, sources: [{ sourceId: 'reference', title: 'Fieldwork', url: 'https://example.test', recordedAt: fixtureEpoch(4) }] }
  const other = { ...duplicate('other'), notebookId: 'other-book', parentNoteId: null }
  for (const query of ['', 'Interview']) {
    await dom.render(<NotebookNavigation notebooks={[notebook]} pages={[parent, interviews[0]!, second, daily, other]}
      selectedId={notebook.notebookId} selectedNoteId={second.noteId} onSelect={vi.fn()} onOpen={open}
      onCreateChild={createChild} query={query} onQuery={vi.fn()} onCreate={vi.fn()} pending={false} actions={null}
      archived={false} onArchivedChange={vi.fn()} />)
    const names = [...dom.container.querySelectorAll('.survey-notebook-page small')].map(item => item.textContent)
    expect(names).toEqual(['pointer/fieldwork/interview.recall.md', 'zoom/fieldwork/interview.recall.md'])
    const selected = dom.container.querySelector<HTMLButtonElement>('[aria-current="page"]')!
    expect(selected.title).toBe('Interview · zoom/fieldwork/interview.recall.md')
    await dom.click('[aria-current="page"]')
    expect(open).toHaveBeenLastCalledWith(second)
    await dom.click('[aria-label="Add subpage to Interview · zoom/fieldwork/interview.recall.md"]')
    expect(createChild).toHaveBeenLastCalledWith(second)
  }
  expect(readFile).not.toHaveBeenCalled()
  expect(readNote).not.toHaveBeenCalled()
})

it('keeps file review on demand and signals an unresolved check when details are closed', async () => {
  const graph = vi.spyOn(api.notebooks, 'graph').mockRejectedValue(new Error('Original file locations could not be confirmed'))
  await dom.render(<RecallLocationReview />)
  const disclosure = dom.container.querySelector('details')!
  expect(disclosure.open).toBe(false)
  expect(graph).not.toHaveBeenCalled()
  disclosure.open = true
  await dom.click('.recall-location-actions button')
  expect(graph).toHaveBeenCalledExactlyOnceWith({ reviewFileIdentities: true })
  expect(disclosure.querySelector('p[role="status"]')?.textContent).toBe('Original file locations could not be confirmed')
  disclosure.open = false
  expect(disclosure.querySelector('summary [role="status"]')?.textContent).toBe('Needs attention')
})

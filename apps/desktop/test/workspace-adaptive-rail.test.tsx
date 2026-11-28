// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { SourceFilesAccess } from '../src/renderer/src/components/SourceFilesAccess'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import type { WorkspaceRecord } from '../src/shared/contracts'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const root = fixturePath('home')
const folder = (id: string, path: string): WorkspaceRecord => ({ id, name: id, hostId: 'local', path: root + path, kind: 'folder' })
const home = folder('home', ''), persona = folder('persona', '/code/nwverse/persona')
const original = folder('open-lark', '/projects/open-lark'), moved = { ...original, path: root + '/code/nwverse/open-lark' }
const groupKey = JSON.stringify(['local', root + '/code/nwverse'])

it('opening an original Workspace applies the confirmed path and regroups its existing row', async () => {
  const initial = useAppStore.getState(), drafts = initial.agentComposerDrafts
  useAppStore.setState({ config: { ...initial.config!, workspaces: [home, persona, original] }, activeWorkspaceId: home.id })
  const check = vi.spyOn(api.workspaces, 'checkLocalFolder').mockResolvedValue({ status: 'updated', workspace: moved })
  await dom.render(<WorkspaceSidebar />)
  const query = (id: string) => dom.container.querySelector<HTMLButtonElement>(`[data-workspace-id="${id}"]`)
  const section = () => [...dom.container.querySelectorAll<HTMLButtonElement>('.project-rail-group__header')].find(button => button.dataset.spaceNav === groupKey)
  expect(query(original.id)?.dataset.spaceParent).toBe(JSON.stringify(['local', root]))
  expect(section()).toBeUndefined()
  await dom.click(`[data-workspace-id="${original.id}"]`)
  expect(check).toHaveBeenCalledExactlyOnceWith(original.id)
  expect(query(original.id)?.dataset.spaceParent).toBe(groupKey)
  expect(query(original.id)?.getAttribute('aria-current')).toBe('page')
  expect(query(persona.id)?.dataset.spaceParent).toBe(groupKey)
  expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
  expect(useAppStore.getState().config?.workspaces).toEqual([home, persona, moved])
  expect(section()?.getAttribute('aria-expanded')).toBe('true')
  await act(async () => section()!.click())
  expect(section()?.getAttribute('aria-expanded')).toBe('false')
  expect(query(original.id)).toBeNull()
  expect(query(home.id)).not.toBeNull()
})

it('opens the original Workspace directory chooser when a known path is no longer its original folder', async () => {
  const current = useAppStore.getState()
  useAppStore.setState({ config: { ...current.config!, workspaces: [home, persona, original] }, activeWorkspaceId: original.id })
  const check = vi.spyOn(api.workspaces, 'checkLocalFolder')
    .mockResolvedValueOnce({ status: 'unconfirmed', message: 'The registered path now points to a different folder.' })
    .mockResolvedValue({ status: 'current', workspace: moved })
  const choose = vi.spyOn(api.workspaces, 'rebindLocalFolder').mockResolvedValue(moved)
  await dom.render(<SourceFilesAccess workspace={original} visible />)
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Choose new folder')
  expect(button).toBeDefined()
  await act(async () => button!.click())
  expect(choose).toHaveBeenCalledExactlyOnceWith(original.id, undefined)
  expect(check).toHaveBeenCalledTimes(2)
  expect(useAppStore.getState().config?.workspaces).toEqual([home, persona, moved])
  expect(useAppStore.getState().activeWorkspaceId).toBe(original.id)
})

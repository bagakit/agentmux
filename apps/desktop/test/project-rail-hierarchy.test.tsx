// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { workspaceProjectId } from '../src/renderer/src/lib/workspace-projects'
import { allStyles } from './helpers/styles'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { qualityTopics, seedTopicNavigation, topicConfig, topicCategory, topicWorkspace } from './fixtures/topics-navigation-quality'

const initial = useAppStore.getState()
let root: Root | undefined
let container: HTMLDivElement | undefined

const alpha = { id: 'alpha', name: 'Alpha', hostId: 'local', path: fixturePath('work/alpha'), kind: 'folder' as const }
const core = { id: 'core', name: 'Core', hostId: 'local', path: fixturePath('work/alpha/core'), kind: 'folder' as const }
const beta = { id: 'beta', name: 'Beta', hostId: 'local', path: fixturePath('work/beta'), kind: 'folder' as const }
const solo = { id: 'solo', name: 'Solo', hostId: 'local', path: fixturePath('elsewhere/solo'), kind: 'folder' as const }
const groupKey = JSON.stringify(['local', fixturePath('work')])

function navigationRow(value: string): HTMLButtonElement {
  const row = [...container!.querySelectorAll<HTMLButtonElement>('button[data-space-nav]')]
    .find(node => node.dataset.spaceNav === value)
  expect(row, value).not.toBeUndefined()
  return row!
}

async function key(target: HTMLElement, value: string): Promise<void> {
  await act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })))
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  container?.remove()
  root = undefined
  container = undefined
  vi.restoreAllMocks()
  useAppStore.setState(initial, true)
})

async function mount(): Promise<void> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'directory', icon: null })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(qualityTopics)
  seedTopicNavigation()
  useAppStore.setState({
    config: { ...topicConfig, workspaces: [...topicConfig.workspaces, alpha, core, beta, solo] },
    activeWorkspaceId: alpha.id, collapsedProjectGroups: {}, pinnedItems: {}, workspaceFileRevisions: {},
    projectGroups: [{ groupId: 'work-group', name: 'Work', projectIds: [workspaceProjectId(alpha), workspaceProjectId(beta)] }]
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(createElement(WorkspaceSidebar)))
}

it('aligns TopicProjectEntry with ordinary project rows and keeps its exact owner selection', async () => {
  await mount()
  const topicButton = [...container!.querySelectorAll<HTMLElement>('[data-project-entry-space]')]
    .find(entry => entry.dataset.projectEntrySpace === topicCategory.spaceId)!
  const topicEntry = topicButton.closest<HTMLElement>('.project-rail-entry')!
  const topicShell = topicEntry.querySelector<HTMLElement>('.project-rail-row-shell')!
  const projectShell = container!.querySelector<HTMLElement>('[data-workspace-id="alpha"]')!.closest<HTMLElement>('.project-rail-row-shell')!
  expect(topicShell.style.getPropertyValue('--rail-depth')).toBe('1')
  expect(projectShell.style.getPropertyValue('--rail-depth')).toBe('2')
  expect(topicEntry.querySelector('.project-rail-row__icon')).not.toBeNull()
  expect(topicButton.classList.contains('project-rail-row')).toBe(true)
  expect(topicButton.getAttribute('aria-current')).toBeNull()
  await act(async () => topicButton.click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({
    spaceId: topicCategory.spaceId, zoneId: null, workspaceId: topicWorkspace.id, topicId: null
  })
})

it('keeps project query filtering and disclosure keyboard navigation on real rail rows', async () => {
  await mount()
  const input = container!.querySelector<HTMLInputElement>('[aria-label="Find Spaces"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Knowledge')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(container!.querySelectorAll('[data-project-entry-space]')).toHaveLength(1)
  expect(container!.querySelectorAll('[data-workspace-id]')).toHaveLength(0)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const group = navigationRow(groupKey)
  group.focus()
  await key(group, 'ArrowRight')
  expect(document.activeElement).toBe(container!.querySelector('[data-workspace-id="alpha"]'))
  await key(document.activeElement as HTMLElement, 'ArrowRight')
  await key(document.activeElement as HTMLElement, 'ArrowRight')
  expect(document.activeElement).toBe(container!.querySelector('[data-workspace-id="core"]'))
  await key(document.activeElement as HTMLElement, 'ArrowLeft')
  await key(document.activeElement as HTMLElement, 'ArrowLeft')
  await key(document.activeElement as HTMLElement, 'ArrowLeft')
  expect(document.activeElement).toBe(group)
})

it('weakens continuous path groups without removing their project identity or collapse control', async () => {
  await mount()
  expect(container!.querySelector('[aria-label="Project groups"]')).not.toBeNull()
  expect(container!.querySelector('[data-project-group="work-group"]')).not.toBeNull()
  expect([...container!.querySelectorAll<HTMLElement>('[data-project-group-member]')]
    .some(node => node.dataset.projectGroupMember === workspaceProjectId(alpha))).toBe(true)
  const group = navigationRow(groupKey)
  expect(group.className).toContain('project-rail-group__header')
  expect(group.getAttribute('aria-label')).toContain('2 projects')
  expect(group.getAttribute('aria-expanded')).toBe('true')
  const styles = allStyles()
  const header = styles.match(/\.project-rail-group__header\s*\{([^}]*)\}/)?.[1] ?? ''
  expect(header).toContain('opacity: .72')
  expect(header).toContain('min-height: calc(var(--rail-row-min) - 2px)')
  expect(container!.querySelectorAll('[data-workspace-id]')).toHaveLength(4)
  await act(async () => group.click())
  expect(container!.querySelectorAll('[data-workspace-id]')).toHaveLength(1)
  expect(container!.querySelector('[data-workspace-id="solo"]')).not.toBeNull()
  expect(container!.querySelector('[data-workspace-id="beta"]')).toBeNull()
})

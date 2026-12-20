// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { usePathDisplay } from '../src/renderer/src/hooks/usePathDisplay'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'

const dom = composerDOM()
const station = { kind: 'ssh' as const, id: 'station', hostname: 'station.invalid', label: 'Studio', runtimeId: 'studio' }
const folder = (hostId: string, name: string, path: string) => ({ id: hostId + name, hostId, path, name, kind: 'folder' as const })
const root = '/studio'
const config = { ...composerConfig, hosts: [...composerConfig.hosts, station],
  workspaces: ['local', 'station'].flatMap(host => [folder(host, 'Studio', root), folder(host, 'Library', root + '/code'),
    folder(host, 'Other', root + '-other/code')]) }
const rows = (id: string) => [...dom.container.querySelectorAll<HTMLButtonElement>('[data-folder-host="' + id + '"] .project-rail-row')]
const row = (id: string, name: string) => rows(id).find(button => button.querySelector('strong')?.textContent === name)!
const path = (id: string, name: string) => row(id, name).getAttribute('aria-description')!.split('\n')[1]
async function search(value: string) {
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Find Spaces"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
afterEach(() => vi.restoreAllMocks())

it('indexes one immutable Host list for all directory path consumers', async () => {
  let reads = 0
  const hosts = Array.from({ length: 96 }, (_, i) => ({ ...station, get id() { reads++; return 'ssh-' + i } }))
  useAppStore.setState({ config: { ...composerConfig, hosts } })
  const ids = hosts.map(host => host.id)
  function Paths() {
    const display = usePathDisplay()
    return <span>{ids.map(id => display(root, id)).join(',')}</span>
  }
  reads = 0
  await dom.render(<><Paths /><Paths /></>)
  expect(dom.container.querySelector('span')?.textContent).toBe(ids.map(() => root).join(','))
  expect(reads).toBeLessThanOrEqual(hosts.length * 4)
})

it.each([false, true])('opens the only worktree matching the displayed path with reversed order %s', async reverse => {
  const project = folder('local', 'Library', root + '/code')
  const checkout = (id: string) => ({ ...folder('local', id, root + '/trees/' + id), kind: 'worktree' as const,
    repoPath: project.path, branch: id })
  const current = checkout('current')
  const target = checkout('review')
  const workspaces = [project, current, target]
  const select = vi.spyOn(useAppStore.getState(), 'selectWorkspace').mockResolvedValue(undefined)
  useAppStore.setState({ config: { ...composerConfig, workspaces: reverse ? workspaces.reverse() : workspaces },
    localHome: root, activeWorkspaceId: current.id, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  for (const query of ['~/trees/review', target.path, 'Library trees/review']) {
    await search(query)
    const result = row('local', project.name)
    expect(result.querySelector('small')?.textContent).toBe('~/trees/review')
    await act(async () => result.click())
    expect(select).toHaveBeenCalledExactlyOnceWith(target.id)
    expect(path('local', project.name)).toBe('~/trees/review')
    expect(result.dataset.workspaceId).toBe(target.id)
    expect(result.hasAttribute('aria-current')).toBe(false)
    select.mockClear()
  }
  for (const query of ['~/trees', 'Library', '']) {
    await search(query)
    const result = row('local', project.name)
    expect(result.querySelector('small')).toBeNull()
    expect(result.dataset.workspaceId).toBe(current.id)
    expect(result.getAttribute('aria-current')).toBe('page')
    await act(async () => result.click())
    expect(select).toHaveBeenCalledExactlyOnceWith(current.id)
    select.mockClear()
  }
})

it('keeps the opened checkout selected after clearing a path search', async () => {
  const project = folder('local', 'Library', root + '/code')
  const checkout = { ...folder('local', 'Review', root + '/trees/review'), kind: 'worktree' as const, repoPath: project.path }
  vi.spyOn(api.workspaces, 'checkLocalFolder').mockResolvedValue({ status: 'current' })
  useAppStore.setState({ config: { ...composerConfig, workspaces: [project, checkout] },
    localHome: root, activeWorkspaceId: project.id, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  const before = useAppStore.getState()
  await search('~/trees/review')
  expect(useAppStore.getState().activeWorkspaceId).toBe(project.id)
  await act(async () => row('local', project.name).click())
  expect(useAppStore.getState().activeWorkspaceId).toBe(checkout.id)
  await dom.click('[aria-label="Clear Space search"]')
  expect(row('local', project.name).dataset.workspaceId).toBe(checkout.id)
  expect(row('local', project.name).getAttribute('aria-current')).toBe('page')
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it.each([false, true])('keeps same-path devices independent when remote absolute is %s', async absolute => {
  const read = vi.spyOn(api.spaceMounts, 'call').mockResolvedValue({ runtimeId: 'studio', home: root, copyPathsAsAbsolute: absolute } as never)
  const original = { ...config, copyPathsAsAbsolute: !absolute }
  useAppStore.setState({ config: original, localHome: root, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  const remote = absolute ? root : '~'
  const local = absolute ? '~' : root
  for (const [id, expected] of [['station', remote], ['local', local]] as const) {
    expect(path(id, 'Studio')).toBe(expected)
    expect(path(id, 'Library')).toBe(expected + '/code')
    expect(row(id, 'Library').querySelector('small')).toBeNull()
    expect(row(id, 'Library').title).toBe('')
    expect(path(id, 'Other')).toBe('/studio-other/code')
  }
  await search('~/code')
  expect(row(absolute ? 'local' : 'station', 'Library').querySelector('small')?.textContent).toBe('~/code')
  expect(rows(absolute ? 'local' : 'station')).toHaveLength(2)
  expect(rows(absolute ? 'station' : 'local')).toHaveLength(0)
  await search('/studio/code')
  expect(rows('local')).toHaveLength(2)
  expect(rows('station')).toHaveLength(2)
  expect(read.mock.calls.map(([method, input]) => [method, input])).toEqual([
    ['pathStyle', { hostId: station.id, expectedRuntimeId: station.runtimeId }]
  ])
  expect(useAppStore.getState().config).toBe(original)
})

it('discards stale display facts on a changed route and releases the visible read', async () => {
  const reads: Array<{ signal: AbortSignal; finish(home: string): void }> = []
  vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (_, _input, signal) => new Promise<never>(resolve => {
    reads.push({ signal: signal!, finish: home => resolve({ runtimeId: 'studio', home } as never) })
  }))
  useAppStore.setState({ config, localHome: root, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  expect(path('station', 'Library')).toBe('/studio/code')
  const update = async (host: typeof station) => act(async () => {
    useAppStore.setState({ config: { ...config, hosts: [...composerConfig.hosts, host] } })
  })
  await update({ ...station, label: 'Renamed' })
  expect(reads).toHaveLength(1)
  await update({ ...station, hostname: 'replacement.invalid' })
  expect(reads[0]!.signal.aborted).toBe(true)
  await act(async () => reads[1]!.finish('/studio/code'))
  await act(async () => reads[0]!.finish('/studio'))
  expect(path('station', 'Library')).toBe('~')
  await dom.render(<WorkspaceSidebar visible={false} />)
  expect(reads[1]!.signal.aborted).toBe(true)
  expect(useAppStore.getState().spacePathStyles.size).toBe(0)
})

it.each([1, 401])('uses one original device read for %i directories and none for empty Hosts', async count => {
  const read = vi.spyOn(api.spaceMounts, 'call').mockResolvedValue({ runtimeId: 'studio', home: root } as never)
  const workspaces = Array.from({ length: count }, (_, index) => folder(station.id, 'Folder ' + index, root + '/code/' + index))
  const hosts = [...config.hosts, { ...station, id: 'empty', runtimeId: 'empty', hostname: 'empty.invalid' }]
  useAppStore.setState({ config: { ...config, workspaces, hosts }, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  expect(path('station', 'Folder 0')).toBe('~/code/0')
  await search('~/code/0')
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0]?.[1]).toEqual({ hostId: 'station', expectedRuntimeId: 'studio' })
})

it.each(['missing', 'different'])('keeps real paths for %s remote evidence, even under the viewing user home', async mode => {
  const read = vi.spyOn(api.spaceMounts, 'call')
  if (mode === 'missing') read.mockRejectedValue(Error('Unavailable'))
  else read.mockResolvedValue({ runtimeId: 'another', home: root } as never)
  useAppStore.setState({ config, localHome: root, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  expect(path('station', 'Library')).toBe('/studio/code')
  expect(path('local', 'Library')).toBe('~/code')
})

it('retains the original paths and retries a failed style read on this device only', async () => {
  const read = vi.spyOn(api.spaceMounts, 'call').mockRejectedValueOnce(Error('Offline'))
    .mockResolvedValue({ runtimeId: 'studio', home: root } as never)
  useAppStore.setState({ config, localHome: root, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  expect(path('station', 'Library')).toBe('/studio/code')
  expect(row('station', 'Library').disabled).toBe(false)
  await dom.click('[aria-label="Retry path format on Studio"]')
  expect(path('station', 'Library')).toBe('~/code')
  expect(dom.container.querySelector('.mesh-space-notice')).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
})

it('distinguishes repeated names, shows keyboard details and keeps path search on the same tree', async () => {
  const workspaces = ['alpha', 'beta'].map(id => ({ ...folder('local', 'Library', root + '/' + id + '/src/code'), id }))
  useAppStore.setState({ config: { ...composerConfig, workspaces }, localHome: root, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  expect(rows('local').map(node => node.querySelector('small')?.textContent).sort()).toEqual(['…/alpha/src/code', '…/beta/src/code'])
  await search('~/alpha')
  const library = row('local', 'Library')
  expect(library.querySelector('small')?.textContent).toBe('~/alpha/src/code')
  await act(async () => library.focus())
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('~/alpha/src/code')
  await act(async () => library.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
})

it('keeps direct project matches ahead of Host ID fragments without losing device-only or combined search', async () => {
  const alpha = { ...station, id: 'lab-engine-81bf', label: 'Lab' }
  const beta = { ...station, id: 'lab-cn4', label: 'Lab', runtimeId: 'another' }
  const hosts = [alpha, beta]
  const read = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (_, { hostId }) =>
    ({ runtimeId: hosts.find(item => item.id === hostId)?.runtimeId, home: root }) as never)
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, ...hosts],
    workspaces: [folder(alpha.id, 'Engine', '/work/engine'), folder(alpha.id, 'Docs', '/work/docs'),
      folder(alpha.id, 'Tools', '/work/engine-utils'), folder(beta.id, 'Other', '/work/other')] }, collapsedProjectGroups: {} })
  await dom.render(<WorkspaceSidebar />)
  const badges = [...dom.container.querySelectorAll('.device-qualifier')]
  expect(badges.map(el => el.textContent).sort()).toEqual(['SSH · 81bf', 'SSH · cn4'])
  const heading = dom.container.querySelector<HTMLButtonElement>('[data-folder-host="lab-engine-81bf"] .space-section-label')!
  await act(async () => heading.focus())
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(alpha.id)
  await search('Engine')
  expect(row(alpha.id, 'Engine')).toBeTruthy()
  expect(row(alpha.id, 'Tools').querySelector('small')?.textContent).toBe('/work/engine-utils')
  expect(row(alpha.id, 'Docs')).toBeUndefined()
  expect(rows(beta.id)).toHaveLength(0)
  await search('81bf')
  expect(rows(alpha.id)).toHaveLength(3)
  await search('81bf Docs')
  expect(rows(alpha.id)).toEqual([row(alpha.id, 'Docs')])
  await search('')
  expect(rows(beta.id)).toHaveLength(1)
  expect(read).toHaveBeenCalledTimes(2)
})

it('keeps separate sources identifiable even when several pairs share their last ID segment', async () => {
  const hosts = ['north-build', 'south-build', 'west-test', 'east-test'].map(id => ({ ...station, id, runtimeId: id }))
  useAppStore.setState({ config: { ...composerConfig, hosts: [...composerConfig.hosts, ...hosts], workspaces: [] } })
  await dom.render(<WorkspaceSidebar />)
  const badges = [...dom.container.querySelectorAll('.device-qualifier')]
  expect(new Set(badges.map(el => el.textContent)).size).toBe(hosts.length)
  expect(badges.map(el => el.getAttribute('title')).sort()).toEqual(hosts.map(host => host.id).sort())
})

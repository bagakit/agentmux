// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { HostProjectsPane } from '../src/renderer/src/components/settings/HostProjectsPane'
import { api } from '../src/renderer/src/lib/api'
import type { AppConfig, SshHostConfig } from '../src/shared/contracts'
import type { ProjectMigrationResult } from '../src/shared/project-migration'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const original: SshHostConfig = { id: 'saved-original', label: 'Build host', kind: 'ssh', hostname: 'build.invalid', port: 2201, user: 'dev', runtimeId: 'former' }
const target: SshHostConfig = { ...original, id: 'saved-current', port: 22, runtimeId: 'current' }
const other: SshHostConfig = { ...original, user: 'other', id: 'other-user', runtimeId: 'third' }
const config: AppConfig = {
  ...composerConfig, hosts: [...composerConfig.hosts, original, other, target],
  workspaces: [original, other].map(host => ({ ...composerConfig.workspaces[0]!, id: host.id, hostId: host.id }))
}
const path = config.workspaces[0]!.path
const preview: ProjectMigrationResult = { planId: 'checked', items: [
  { name: 'Editor', path, status: 'ready' },
  { name: 'Docs', path: path + '/docs', status: 'skipped', detail: 'Folder unavailable' }
] }
const toggle = '[data-project-migration] .host-migration__toggle', apply = '.host-migration .primary-button'
const render = (saved = config, id = target.id) => dom.render(
  <HostProjectsPane config={saved} hostId={id} active hidden={false} connectionChanged={false} />)
beforeEach(() => {
  vi.spyOn(api.spaceMounts, 'call').mockRejectedValue(new Error('Original spaces unavailable'))
})

it('previews the unique matching saved source on demand and confirms the entire plan once', async () => {
  let finish!: (value: ProjectMigrationResult) => void
  const submit = new Promise<ProjectMigrationResult>(resolve => { finish = resolve })
  const migrate = vi.spyOn(api.workspaces, 'migrateProjects').mockResolvedValueOnce(preview).mockReturnValueOnce(submit)
  await render()
  expect(migrate).not.toHaveBeenCalled()
  await dom.click(toggle)
  expect(migrate).toHaveBeenCalledExactlyOnceWith({ source: original, target, step: 'preview' })
  const panel = dom.container.querySelector('[data-project-migration]')!
  for (const text of [original.id, target.id, 'Editor', 'Folder unavailable', 'Back up & migrate']) expect(panel.textContent).toContain(text)
  const button = dom.container.querySelector<HTMLButtonElement>(apply)!
  await act(async () => { button.click(); button.click() })
  expect(migrate).toHaveBeenCalledTimes(2)
  expect(migrate).toHaveBeenLastCalledWith({ source: original, target, step: 'apply', planId: preview.planId })
  await act(async () => finish({ ...preview, backupPath: path + '/backup.json', items: [{ name: 'Editor', path, status: 'added' }] }))
  expect(panel.textContent).toContain('1 project added')
  expect(panel.textContent).toContain(path + '/backup.json')
  expect(panel.querySelector('.primary-button')).toBeNull()
})

it('excludes unrelated connections, requires an explicit source if ambiguous and offers backup without additions', async () => {
  const alias = { ...target, id: 'same-runtime' }
  const second = { ...other, user: 'dev' }
  const multiple = { ...config, hosts: [original, second, alias, target],
    workspaces: [...config.workspaces, { ...config.workspaces[0]!, hostId: alias.id, id: 'alias' }] }
  const migrate = vi.spyOn(api.workspaces, 'migrateProjects').mockResolvedValue({ planId: 'backup', items: [
    { name: 'Editor', path, status: 'existing' }, { name: 'Copy', path, status: 'duplicate' }
  ] })
  await render(multiple)
  await dom.click(toggle)
  expect(migrate).not.toHaveBeenCalled()
  await dom.click('.host-migration .selection-field')
  const choices = [...document.querySelectorAll<HTMLButtonElement>('[role=option]')]
  expect(choices).toHaveLength(2)
  await act(async () => choices.find(choice => choice.textContent?.includes(second.id))!.click())
  expect(migrate).toHaveBeenCalledExactlyOnceWith({ source: second, target, step: 'preview' })
  expect(dom.container.querySelector(apply)?.textContent).toBe('Back up only')
  await dom.click(apply)
  expect(migrate).toHaveBeenLastCalledWith({ source: second, target, planId: 'backup', step: 'apply' })
  for (const id of ['local', 'unsaved']) {
    await render(config, id)
    expect(dom.container.querySelector(toggle)).toBeNull()
  }
  await render({ ...multiple, hosts: [target, alias] })
  expect(dom.container.querySelector(toggle)).toBeNull()
})

it('keeps stale previews off a changed destination and retries with the new saved binding', async () => {
  const changed = { ...target, port: 2233 }
  const migrate = vi.spyOn(api.workspaces, 'migrateProjects').mockResolvedValueOnce(preview)
    .mockRejectedValueOnce(new Error('Check destination')).mockResolvedValueOnce(preview)
  await render()
  await dom.click(toggle)
  await render({ ...config, hosts: [original, changed] })
  expect(dom.container.querySelector(apply)).toBeNull()
  await dom.click('.host-migration__actions .small-button')
  expect(dom.container.querySelector('.host-migration [role=alert]')?.textContent).toContain('Check destination')
  await dom.click('.host-migration__actions .small-button')
  expect(migrate).toHaveBeenLastCalledWith({ source: original, target: changed, step: 'preview' })
  expect(dom.container.querySelector(apply)).not.toBeNull()
})

it('ignores a late preview for the first source after a different source is selected', async () => {
  let finish!: (value: ProjectMigrationResult) => void
  const first = new Promise<ProjectMigrationResult>(resolve => { finish = resolve })
  const migrate = vi.spyOn(api.workspaces, 'migrateProjects').mockReturnValueOnce(first)
    .mockResolvedValue({ planId: 'second', items: [{ name: 'Second source', path, status: 'ready' }] })
  await render()
  await dom.click(toggle)
  await dom.click('.host-migration .selection-field')
  const choices = [...document.querySelectorAll<HTMLButtonElement>('[role=option]')]
  await act(async () => choices.find(choice => choice.textContent?.includes(other.id))!.click())
  await act(async () => finish(preview))
  const panel = dom.container.querySelector('[data-project-migration]')!
  expect(panel.textContent).toContain('Second source')
  expect(panel.textContent).not.toContain('Editor')
  await dom.click(apply)
  expect(migrate).toHaveBeenLastCalledWith({ source: other, target, step: 'apply', planId: 'second' })
})

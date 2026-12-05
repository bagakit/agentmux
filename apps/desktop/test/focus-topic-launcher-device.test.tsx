// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { SCRATCH_WORKSPACE_ID } from '../src/shared/contracts'
import { LauncherAgentDevice } from '../src/renderer/src/components/LauncherAgentDevice'
import { LauncherEnvironment } from '../src/renderer/src/components/LauncherEnvironment'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const hosts = [...composerConfig.hosts, { id: 'other', kind: 'ssh' as const, hostname: 'fixture.invalid', label: 'Development workstation for a very long project name' }]
const scratch = { ...composerConfig.workspaces[0]!, id: SCRATCH_WORKSPACE_ID, name: 'Topic' }
const settings = 'button[aria-label="Remote work settings"]'

it.each(hosts)('Topic shows the fixed device $id and offers a separate keyboard-accessible settings action', async host => {
  const workspace = { ...scratch, hostId: host.id }
  const select = vi.fn(), edit = vi.fn()
  const render = (active: boolean) => dom.render(<LauncherEnvironment workspace={workspace} host={host} check={undefined}
    displayPath={workspace.path} executionControl={<LauncherAgentDevice hosts={hosts} workspace={workspace}
      agentWorkspace={undefined} explicitAgentWorkspaceId={undefined} disabled={false} active={active}
      onSelect={select} onPreparingChange={vi.fn()} onEditArrangement={edit} />} />)
  await render(true)
  const device = dom.container.querySelector<HTMLElement>('.launcher-work-arrangement__fixed')!
  expect(device.dataset.agentHostId).toBe(host.id)
  expect(device.hasAttribute('data-same-device')).toBe(true)
  expect(device.textContent).toBe(host.label)
  expect(device.title).toBe(host.label)
  expect(device.closest('button, [aria-haspopup]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Agent location"]')).toBeNull()
  const button = dom.container.querySelector<HTMLButtonElement>(settings)!
  expect(button.type).toBe('button')
  expect(button.title).toContain('settings')
  expect(document.activeElement).not.toBe(button)
  button.focus()
  expect(document.activeElement).toBe(button)
  await dom.click(settings)
  expect(edit).toHaveBeenCalledTimes(1)
  await render(false)
  await dom.click(settings)
  expect(edit).toHaveBeenCalledTimes(1)
  expect(select).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})

it('a retained unknown Topic Agent location does not inherit the local label', async () => {
  await dom.render(<LauncherAgentDevice hosts={hosts} workspace={scratch} agentWorkspace={undefined}
    explicitAgentWorkspaceId="missing" disabled={false} active onSelect={vi.fn()} onPreparingChange={vi.fn()} />)
  expect(dom.container.textContent).toBe('Host unknown')
  expect(dom.container.querySelector('[data-same-device]')).toBeNull()
  expect(dom.container.querySelector(settings)).toBeNull()
})

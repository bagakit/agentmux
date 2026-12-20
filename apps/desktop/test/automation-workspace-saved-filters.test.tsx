// @vitest-environment happy-dom
import { fixtureEpoch, fixtureDay } from '../../../test/fixture-values.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { composerConfig } from './helpers/composer-dom-fixture'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { AutomationOverview } from '../src/renderer/src/components/automation/AutomationOverview'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AutomationWorkbench, type AutomationFilters, type AutomationSavedFiltersProps, type AutomationHostView } from '@agentmux/client-ui/automation'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { SavedFilters as Panel, useSavedFilterEditor } from '../src/renderer/src/components/automation/SavedFilters'
import { desktopUserFragments } from '../src/renderer/src/lib/desktop-user-state'
import { DESKTOP_FRAGMENT_KEYS } from '../src/renderer/src/lib/desktop-user-fragments'
import { createWorkbenchUserDocument } from '../src/renderer/src/lib/workbench-user-storage'

function SavedFilters({ hidden, ...props }: AutomationSavedFiltersProps & { hidden?: boolean }) {
  const editor = useSavedFilterEditor()
  return hidden ? null : <Panel {...props} editor={editor} />
}

const value: AutomationFilters = { query: 'Review', kind: 'schedule', hostId: 'studio', owner: 'runtime-a',
  target: JSON.stringify(['studio', 'runtime-a', 'studio', 'mote', 'editor']), role: 'assigned' }
const generic: AutomationFilters = { query: '', kind: 'heartbeat', hostId: '', target: 'agent', role: 'receiver' }
const member = 'automationSavedFilters'
const payload = (items: unknown[]) => JSON.stringify({ version: 1, items })
const toggle = 'button[aria-label="Saved filters"]'
const submit = 'button[type=submit]'
const apply = 'li > button:first-child'
let container: HTMLDivElement, root: Root, directory: string, database: WorkbenchUserStateStore
const initial = useAppStore.getState()
const documents: ReturnType<typeof createWorkbenchUserDocument>[] = []
const onApply = vi.fn()
const available = vi.fn((_filters: AutomationFilters) => true)
const write = vi.fn((raw: string) => database.write(raw))

function connect() {
  const owner = createWorkbenchUserDocument({
    readWorkbenchState: () => database.read(),
    importWorkbenchState: raw => database.importIfAbsent(raw),
    writeWorkbenchState: write
  }, () => localStorage, () => {})
  documents.push(owner)
  vi.spyOn(desktopUserFragments, 'load').mockImplementation(owner.load)
  vi.spyOn(desktopUserFragments, 'read').mockImplementation(owner.read)
  vi.spyOn(desktopUserFragments, 'write').mockImplementation(owner.write)
  vi.spyOn(desktopUserFragments, 'checkpoint').mockImplementation(owner.checkpoint)
  return owner
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  directory = await mkdtemp(join(tmpdir(), 'amux-filters-'))
  database = new WorkbenchUserStateStore(join(directory, 'workbench-user-state.json'))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  localStorage.clear()
  write.mockClear()
  onApply.mockClear()
  available.mockReset().mockReturnValue(true)
})

afterEach(async () => {
  try {
    await act(async () => root.unmount())
    await Promise.all(documents.splice(0).map(owner => owner.persistent.flush()))
  } finally {
    container.remove()
    useAppStore.setState(initial, true)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    localStorage.clear()
    await rm(directory, { recursive: true, force: true })
  }
})

async function setup(raw?: string) {
  await database.write(JSON.stringify({ state: { draft: 'untouched' }, version: 1,
    desktopFragments: { automationBatches: '[]', [member]: raw } }))
  const owner = connect()
  await owner.hydrate()
  return owner
}
const saved = async () => JSON.parse((await database.read())!)
const button = (selector: string) => container.querySelector<HTMLButtonElement>(selector)!
const click = (selector: string) => act(async () => { button(selector).click() })
const render = (filters = value) => act(async () => {
  root.render(<SavedFilters value={filters} onApply={onApply} available={available} />)
})
const name = (text: string) => act(async () => {
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Filter name"]')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const settle = () => act(async () => {
  await vi.waitFor(() => expect(documents.at(-1)?.persistent.pending()).toBe(false))
})

it('keeps focus through saving and cancelling deletion, then escapes back to the saved trigger', async () => {
  await setup()
  await render()
  await click(toggle)
  const field = button('input[aria-label="Filter name"]')
  expect(document.activeElement).toBe(field)
  await name('Morning')
  await click(submit)
  await settle()
  expect(document.activeElement).toBe(field)
  const escape = () => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
  })
  const remove = 'button[aria-label="Delete Morning"]'
  await click(remove)
  expect(document.activeElement).toBe(button('button[aria-label="Cancel"]'))
  await escape()
  expect(document.activeElement).toBe(button(remove))
  await escape()
  expect(button('.aw-saved')).toBeNull()
  expect(document.activeElement).toBe(button(toggle))
  expect(write).toHaveBeenCalledOnce()
})

it('cold reopens only the named predicate on disk and keeps the original owner across unavailable targets', async () => {
  const owner = await setup()
  const oldKey = DESKTOP_FRAGMENT_KEYS.automationSavedFilters
  localStorage.setItem(oldKey, 'never imported')
  expect(owner.pending()).toBe(false)
  const withPrivateData = { ...value, day: fixtureDay(20820), prompt: 'Draft', action: 'pause', receipt: 'ID' }
  await render(withPrivateData)
  expect(desktopUserFragments.load).not.toHaveBeenCalled()
  await click(toggle)
  expect(owner.read(member)).toBeNull()
  await name('  Editorial  ')
  await click(submit)
  await settle()
  const original = (await saved()).desktopFragments
  expect(original.automationBatches).toBe('[]')
  expect(JSON.parse(original[member])).toEqual({ version: 1, items: [{ name: 'Editorial', filters: value }] })
  expect(localStorage.getItem(oldKey)).toBe('never imported')
  expect(onApply).not.toHaveBeenCalled()

  await act(async () => root.render(null))
  const cold = connect()
  await cold.hydrate()
  available.mockImplementation(filters => filters.owner !== 'runtime-a')
  await render(generic)
  await click(toggle)
  expect(button(apply).textContent).toContain('Target unavailable')
  expect(button(apply).disabled).toBe(true)
  await click(apply)
  expect(onApply).not.toHaveBeenCalled()
  available.mockReturnValue(true)
  await render(generic)
  await click(apply)
  expect(onApply.mock.calls).toEqual([[value]])
  expect(document.activeElement).toBe(button(toggle))
  expect(write).toHaveBeenCalledTimes(1)
  await click(toggle)
  await name('editorial')
  expect(button(submit).disabled).toBe(true)
  await click('button[aria-label="Delete Editorial"]')
  await click('li button:nth-child(2)')
  await settle()
  expect(await saved()).toMatchObject({ state: { draft: 'untouched' }, desktopFragments: { [member]: payload([]) } })
  expect(write).toHaveBeenCalledTimes(2)
})

it('retains the captured edit through a lost native ACK and retries it without applying a new predicate', async () => {
  await setup(payload([{ name: 'Original', filters: value }]))
  write.mockImplementationOnce(async raw => { await database.write(raw); throw Error('lost ACK') })
  await render(generic)
  await click(toggle)
  await name('Agents')
  await click(submit)
  await act(async () => { await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1)); await database.read() })
  expect(container.textContent).toContain('Save unconfirmed')
  expect(button(apply).textContent).toBe('Original')
  await act(async () => root.render(<SavedFilters hidden value={generic} available={available} onApply={onApply} />))
  await render(value)
  await click(toggle)
  expect(container.textContent).toContain('Save unconfirmed')
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Filter name"]')!.value).toBe('Agents')
  await click('[role=status] button')
  await settle()
  expect(JSON.parse((await saved()).desktopFragments[member]).items).toEqual([
    { name: 'Agents', filters: generic }, { name: 'Original', filters: value }
  ])
  expect(onApply).not.toHaveBeenCalled()
  expect(write).toHaveBeenCalledTimes(2)
})

it('keeps unreadable bytes intact and retries only the original member after repair', async () => {
  const invalid = payload([{ name: 'broken', filters: { ...value, owner: undefined } }])
  await setup(invalid)
  await render()
  await click(toggle)
  await act(async () => { await database.read() })
  expect(container.textContent).toContain('Could not read')
  expect((await saved()).desktopFragments[member]).toBe(invalid)
  expect(write).not.toHaveBeenCalled()
  const repaired = await saved()
  repaired.desktopFragments[member] = payload([{ name: 'Recovered', filters: value }])
  await database.write(JSON.stringify(repaired))
  await click('[role=status] button')
  await act(async () => { await database.read() })
  expect(button(apply).textContent).toBe('Recovered')
  expect(onApply).not.toHaveBeenCalled()
})

it('does not overwrite a concurrent change or persist an unbound Host or target', async () => {
  const owner = await setup()
  await render({ ...value, owner: undefined })
  await click(toggle)
  await name('New')
  expect(button(submit).disabled).toBe(true)
  await render({ ...value, target: JSON.stringify(['studio', null, 'studio', 'mote', 'editor']) })
  expect(button(submit).disabled).toBe(true)
  await render(value)
  const current = payload([{ name: 'Other', filters: generic }])
  owner.write(member, current)
  await click(submit)
  expect(container.textContent).toContain('Saved filters changed')
  expect(owner.read(member)).toBe(current)
  await click('[role=status] button')
  expect(button(apply).textContent).toBe('Other')
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Filter name"]')!.value).toBe('New')
})

it('keeps browsing read-only at a full list and admits the next explicit save after deleting one', async () => {
  await setup(payload(Array.from({ length: 100 }, (_, i) => ({ name: 'Desk ' + i, filters: generic }))))
  await render()
  await click(toggle)
  await name('Another')
  expect(container.querySelectorAll('li')).toHaveLength(100)
  expect(button(submit).disabled).toBe(true)
  await click(apply)
  for (let i = 0; i < 16; i++) await render({ ...value, query: String(i) })
  expect(desktopUserFragments.load).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
  await click(toggle)
  await click('button[aria-label="Delete Desk 3"]')
  await click('li:nth-child(4) button:nth-child(2)')
  await settle()
  await click(submit)
  await settle()
  const { items } = JSON.parse((await saved()).desktopFragments[member])
  expect(items).toHaveLength(100)
  expect(items[0]).toEqual({ name: 'Another', filters: { ...value, query: '15' } })
  expect(write).toHaveBeenCalledTimes(2)
})

it('uses a saved scope only on the same live owner, across connection generations in the real workbench', async () => {
  await setup()
  const action = vi.fn()
  async function workbench(connectionKey: string, ownerRuntimeId: string) {
    const host: AutomationHostView = {
      hostId: 'studio', label: 'Studio', connectionKey, ownerRuntimeId,
      page: { asOf: 1, coverage: [{ source: 'timing', state: 'complete' }],
        rows: ['Editorial', 'Planning'].map(id => ({
          ref: { hostId: 'studio', kind: 'schedule', scheduleId: id },
          target: { kind: 'mote', label: id, id }, title: id + ' work', assignment: { kind: 'direct' },
          origin: 'manual', state: 'active', ruleLabel: 'Daily', basis: '1', actions: ['inspect']
        })) }
    }
    await act(async () => root.render(<AutomationWorkbench hosts={[host]} onManage={action} onRefresh={action}
      onCreate={action} renderSavedFilters={props => <SavedFilters {...props} />}
      renderCalendar={({ rows }) => <output>{rows.map(row => row.title).join(', ')}</output>} />))
  }
  await workbench('connection-1', 'runtime-a')
  await click('.aw-directory button[title^="Editorial"]')
  await click('.aw-filter-button')
  await click(toggle)
  await name('My target')
  expect(button(submit).disabled, container.querySelector('.aw-saved')?.textContent ?? '').toBe(false)
  await click(submit)
  await settle()
  const filter = JSON.parse((await saved()).desktopFragments[member]).items[0].filters
  expect(JSON.parse(filter.target)).toEqual(['studio', 'runtime-a', 'studio', 'mote', 'Editorial'])
  await click('.aw-directory button[title="All targets"]')
  await workbench('connection-2', 'runtime-b')
  expect(button(apply).disabled).toBe(true)
  expect(container.querySelector('output')!.textContent).toBe('Editorial work, Planning work')
  await workbench('connection-3', 'runtime-a')
  await click(apply)
  expect(container.querySelector('output')!.textContent).toBe('Editorial work')
  expect(document.activeElement).toBe(button('.aw-filter-button'))
  expect(action).not.toHaveBeenCalled()
})

it('opens the saved predicate from the Desktop calendar without another Host request or any delivery', async () => {
  const at = fixtureEpoch(20817, 37800)
  vi.spyOn(Date, 'now').mockReturnValue(at - 3600_000)
  await setup(payload([{ name: 'Reviews', filters: { ...generic, query: 'Review', kind: 'schedule' } }]))
  useAppStore.setState({ config: { ...composerConfig, automation: { calendarTimezone: 'UTC' } } })
  const host = vi.spyOn(api.automation, 'workspace').mockImplementation((async (_host, method) => {
    if (method !== 'automation.list') throw Error('Unexpected action')
    return { asOf: at - 1000, coverage: [{ source: 'timing', state: 'complete' }],
      rows: ['Review', 'Planning'].map(id => ({
        ref: { hostId: 'local', kind: 'schedule', scheduleId: id }, title: id, nextEligibleAt: at,
        target: { kind: 'agent', label: id, id }, origin: 'manual', state: 'active', ruleLabel: 'Daily',
        forecastBlocked: false, occurrences: [{ kind: 'next-due', at, scheduleId: id }],
        basis: '1', actions: ['inspect']
      })) }
  }) as typeof api.automation.workspace)
  await act(async () => root.render(<AutomationOverview onClose={vi.fn()} onBack={undefined} onOpenHooks={vi.fn()} />))
  const legend = () => container.querySelector('.team-calendar__legend')?.textContent
  expect(legend()).toContain('2 planned')
  await click('.aw-filter-button')
  await click(toggle)
  expect(button(apply).textContent).toBe('Reviews')
  await click(apply)
  expect(legend()).toContain('1 planned')
  expect(container.querySelector('.team-calendar__canvas')?.textContent).toContain('Review')
  expect(host.mock.calls.map(([, method]) => method)).toEqual(['automation.list'])
  expect(write).not.toHaveBeenCalled()
})

it('keeps missing native filters empty after a fenced reread and accepts the first explicit save', async () => {
  const owner = await setup()
  await render()
  await click(toggle)
  await click(toggle)
  await owner.rereadFencedRoot()
  await click(toggle)
  await name('After recovery')
  expect(button(submit).disabled).toBe(false)
  expect(write).not.toHaveBeenCalled()
  await click(submit)
  await settle()
  expect(JSON.parse((await saved()).desktopFragments[member]).items).toEqual([{ name: 'After recovery', filters: value }])
})

it('bounds the encoded fragment on the Desktop checkpoint path without trimming a filter or blocking deletion', async () => {
  const filters = { ...value, query: '测'.repeat(4096) }
  const original = payload(Array.from({ length: 5 }, (_, i) => ({ name: 'Saved ' + i, filters })))
  const owner = await setup(original)
  await render(filters)
  await click(toggle)
  await name('Another')
  await click(submit)
  expect(container.textContent).toContain('Saved filters are full')
  expect(owner.read(member)).toBe(original)
  expect(write).not.toHaveBeenCalled()
  await click('button[aria-label="Delete Saved 0"]')
  await click('li:first-child button:nth-child(2)')
  await settle()
  await click(submit)
  await settle()
  expect(JSON.parse((await saved()).desktopFragments[member]).items[0].filters).toEqual(filters)
  await owner.load('automationBatches', () => {})
  owner.write('automationBatches', '[]')
  await owner.checkpoint('automationBatches')
  const unrelated = JSON.parse(write.mock.calls.at(-1)![0]).desktopFragments[member]
  expect(Buffer.byteLength(JSON.stringify(unrelated))).toBeLessThanOrEqual(64 * 1024)
})

it('reopens a multi-selection only after every original host and target returns, alongside old single filters', async () => {
  await setup(payload([{ name: 'First', filters: generic }]))
  const operation = vi.fn()
  async function workbench(generation: string, runtime: string, available = true) {
    const hosts: AutomationHostView[] = ['local', 'studio', 'lab'].map(hostId => ({
      hostId, label: hostId, connectionKey: generation + hostId, ownerRuntimeId: hostId === 'studio' ? runtime : hostId,
      page: { asOf: 1, coverage: [{ source: 'timing', state: 'complete' }],
        rows: ['review', 'digest'].filter(id => available || hostId !== 'studio' || id !== 'review').map(id => ({
          ref: { hostId, kind: 'schedule', scheduleId: id },
          target: { kind: 'mote', label: id, id }, title: hostId + '-' + id, forecastBlocked: false,
          ...(hostId === 'studio' && { assignment: { kind: 'direct' as const } }),
          origin: hostId === 'local' ? 'manual' : 'heartbeat', state: 'active', ruleLabel: 'Daily', basis: '1', actions: ['inspect']
        })) }
    }))
    await act(async () => root.render(<AutomationWorkbench hosts={hosts} onManage={operation} onRefresh={operation}
      onCreate={operation} renderSavedFilters={props => <SavedFilters {...props} />}
      renderCalendar={({ rows }) => <output>{rows.map(row => row.title).join(', ')}</output>} />))
  }
  const shown = () => container.querySelector('output')!.textContent
  await workbench('window-one', 'original')
  await click('.aw-filter-button')
  async function choose(group: string, ...ids: string[]) {
    const picker = '.aw-filter-choice[aria-label="' + group + '"]'
    await click(picker)
    for (const id of ids) await act(async () => {
      document.querySelector<HTMLButtonElement>('.aw-filter-options [data-value="' + id + '"]')!.click()
    })
    await click(picker)
  }
  await choose('Host', 'local', 'studio')
  await choose('Type', 'schedule', 'heartbeat')
  await choose('Target role', 'receiver', 'assigned')
  await click('.aw-multi-toggle')
  await click('.aw-directory button[title="review · local"]')
  await click('.aw-directory button[title="review · studio"]')
  expect(shown()).toBe('local-review, studio-review')
  await click(toggle)
  await name('Team')
  await click(submit)
  await settle()
  const raw = (await saved()).desktopFragments[member]
  expect(raw).not.toContain('window-one')
  expect(JSON.parse(raw).items).toEqual([
    { name: 'Team', filters: {
      query: '', hostId: 'local', owner: 'local', target: JSON.stringify(['local', 'local', 'local', 'mote', 'review']),
      kind: 'schedule', role: 'receiver', more: {
        hosts: [{ hostId: 'studio', owner: 'original' }], kinds: ['heartbeat'], roles: ['assigned'],
        targets: [JSON.stringify(['studio', 'original', 'studio', 'mote', 'review'])]
      }
    } },
    { name: 'First', filters: generic }
  ])
  await act(async () => root.render(null))
  await connect().hydrate()
  await workbench('window-two', 'replacement')
  await click('.aw-filter-button')
  await click(toggle)
  expect(button(apply).disabled).toBe(true)
  expect(shown()).toContain('lab-review')
  await workbench('window-three', 'original', false)
  expect(button(apply).disabled).toBe(true)
  await workbench('window-four', 'original')
  await click(apply)
  expect(shown()).toBe('local-review, studio-review')
  await workbench('window-four', 'replacement')
  expect(shown()).toBe('local-review')
  expect(container.textContent).toContain('Original host unavailable')
  expect(container.textContent).toContain('Loaded range only')
  expect(button('.aw-active-filter[data-filter=kind]')).toBeTruthy()
  await click('.aw-active-filter[data-filter=host] .aw-filter-clear')
  expect(button('.aw-active-filter[data-filter=host]')).toBeNull()
  expect(button('.aw-active-filter[data-filter=kind]')).toBeTruthy()
  expect(shown()).toBe('local-review')
  expect(container.textContent).toContain('Target unavailable')
  expect(operation).not.toHaveBeenCalled()
  expect(write).toHaveBeenCalledTimes(1)
})

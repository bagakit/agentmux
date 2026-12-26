// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
vi.mock('react-resizable-panels', async () => { const { createRequire } = await import('node:module'); return createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js') })
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div>Controlled terminal rendering</div> }))
vi.mock('electron', () => ({ app: {}, nativeImage: {} }))
import { connectorJourneyFixture } from './fixtures/connector-journey'
import { ExternalConnectionsSettings } from '../src/renderer/src/components/settings/ExternalConnectionsSettings'
import { retainConnectorRoomIntent, useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { copyConnectorIdentity } from './helpers/connector-identity-copy'
import { channelMetadataSubjectKey, parseConnectionParams, type ChannelMetadataSubject } from '@agentmux/core/connections'
import { ConnectorEntityIdentity, ConnectorIdentityField } from '../src/renderer/src/components/ConnectorEntityIdentity'
import { useConnectorEntityProfiles } from '../src/renderer/src/lib/use-connector-room-name'

const creatorId = 'ou_creator'
const f = connectorJourneyFixture({ platform: async request => {
  if (request.url?.endsWith('/bot/v3/info')) return { code: 0, bot: { open_id: 'ou_bot', app_name: 'Original bot' } }
  if (request.url?.includes('/application/v6/applications/')) return { code: 0, data: { app: { app_id: f.config.application.appId, creator_id: creatorId } } }
  if (request.url?.includes('/contact/v3/users/')) return { code: 0, data: { user: { open_id: creatorId, name: 'Ava', avatar: { avatar_240: 'https://cdn.example/ava-original.png' } } } }
  if (request.url?.endsWith('/members')) return { code: 0, data: { items: [{ member_id_type: 'open_id', member_id: creatorId, name: 'Ava' }, { member_id_type: 'open_id', member_id: 'ou_ben', name: 'Ben' }], has_more: false } }
  return { code: 0, data: { name: 'Original members group', chat_status: 'normal', chat_mode: 'group' } }
} })
const facts: Record<string, unknown> = {}
afterEach(async () => {
  if (process.env.APPLICATION_MEMBER_FACTS) { await mkdir(dirname(process.env.APPLICATION_MEMBER_FACTS), { recursive: true }); await writeFile(process.env.APPLICATION_MEMBER_FACTS, JSON.stringify(facts, null, 2) + '\n') }
})
const wait = (assertion: () => void) => vi.waitFor(async () => { await act(async () => {}); assertion() }, { timeout: 8000 })
const appRow = (id = creatorId) => [...document.querySelectorAll<HTMLElement>('[data-application-member-row]')].find(row => row.dataset.applicationMemberRow === JSON.stringify(['open_id', id]))!
const groupRow = (id = creatorId) => [...document.querySelectorAll<HTMLElement>('[data-member-row]')].find(row => row.dataset.memberRow === JSON.stringify(['open_id', id]))!
const choices = (row: HTMLElement) => [...row.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
async function click(node: HTMLElement) { expect(node).toBeDefined(); await act(async () => node.click()) }
async function changeSource(row: HTMLElement, source: 'application' | 'room') { const select = row.querySelector<HTMLSelectElement>('select')!; await act(async () => { select.value = source; select.dispatchEvent(new Event('change', { bubbles: true })) }) }
async function app() {
  await f.dom.render(<ExternalConnectionsSettings active hostingTarget={f.hostingTarget} />)
  await wait(() => expect(document.querySelector('[data-application-access-settings]') || document.querySelector('.connector-record__open')).not.toBeNull())
  if (!document.querySelector('[data-application-access-settings]')) await click(document.querySelector<HTMLElement>('.connector-record__open')!)
  await wait(() => expect(document.querySelector('[data-application-access-settings] > summary')).not.toBeNull())
  await click(document.querySelector<HTMLElement>('[data-application-access-settings] > summary')!)
  await wait(() => expect(appRow()).toBeDefined())
}
const actor = () => ({ application: f.config.application, idType: 'open_id', userId: creatorId })
const applicationWrites = () => f.calls.filter(call => call.method === 'connection.application.access.configure')

it('loads the first visible original person through Settings and copies their identity while a failed avatar preserves the original access proposal', async () => {
  const clipboard = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const forward = f.forward
  vi.mocked(api.connections.call).mockImplementation(async (method, input, owner) => {
    const result = await forward(method, input, owner)
    if (method === 'connection.metadata.get') {
      const reading = result as import('@agentmux/core/connections').ChannelMetadataResult
      return { ...reading, entry: { ...reading.entry, observation: { ...reading.entry.observation, freshness: 'stale' } } } as typeof result
    }
    return result
  })
  await app()
  await wait(() => expect(appRow().textContent).toContain('Profile update unconfirmed'))
  await wait(() => expect(appRow().querySelector('[data-entity-kind="person"] img')?.getAttribute('src')).toBe('https://cdn.example/ava-original.png'))
  const before = choices(appRow()).map(input => input.checked)
  await copyConnectorIdentity(appRow(), 'Copy person name', 'Ava')
  await copyConnectorIdentity(appRow(), 'Copy open_id', creatorId)
  const image = appRow().querySelector<HTMLImageElement>('[data-entity-kind="person"] img')!
  await act(async () => image.dispatchEvent(new Event('error')))
  expect(appRow().querySelector('[data-entity-kind="person"] img')).toBeNull()
  expect(appRow().querySelector('.connector-entity__name')?.textContent).toBe('Ava')
  expect(appRow().textContent).toContain(creatorId)
  expect(choices(appRow()).map(input => input.checked)).toEqual(before)
  expect(applicationWrites()).toHaveLength(0)
  expect(clipboard.mock.calls.map(call => call[0])).toEqual(['Ava', creatorId])
  facts.entityCopy = { originalName: 'Ava', originalId: creatorId, avatarFailurePreservedIdentity: true, capabilities: before, writes: applicationWrites().length }
})

it.each(['subject', 'hosting-owner'] as const)('keeps late entity profile observations inside their original %s and reads only a newly visible missing subject', async change => {
  const original: ChannelMetadataSubject = { kind: 'actor', actor: { application: f.config.application, idType: 'open_id', userId: creatorId } }
  const other: ChannelMetadataSubject = { kind: 'actor', actor: { ...original.actor, userId: 'ou_ben' } }
  await f.forward('connection.metadata.refresh', { connectionId: f.config.connectionId, expectedConnectionRevision: 1, subject: original }, f.hostingTarget)
  const nativeReads = f.platformCalls.length, localReads: unknown[] = [], released: Array<() => void> = []
  let held = false, release!: () => void, completed = 0
  const barrier = new Promise<void>(resolve => { release = resolve })
  const forward = f.forward
  vi.spyOn(api.connections, 'call').mockImplementation(async (method, input, owner) => {
    if (method === 'connection.metadata.get') localReads.push({ input, owner })
    if (owner?.hostId === 'different-profile-host') throw Error('Controlled different Host metadata unavailable')
    const result = await forward(method, input, owner)
    if (method === 'connection.metadata.get' && !held) { held = true; await barrier; completed++ }
    return result
  })
  vi.spyOn(api.connections, 'onMetadataChanged').mockImplementation((listener, observation, owner) => {
    // Delivery timing is controlled; the original metadata result still comes through Core/RPC/IPC.
    observation?.('ready')
    released.push(() => listener({ connectionId: f.config.connectionId, application: f.config.application, subject: original }))
    return () => {}
  })
  function People({ subjects, owner, active = true }: { subjects: readonly ChannelMetadataSubject[]; owner: typeof f.hostingTarget; active?: boolean }) {
    const profiles = useConnectorEntityProfiles(f.config, subjects, owner, active)
    return <>{subjects.map(subject => {
      if (subject.kind !== 'actor') throw Error('This fixture renders actual person identities')
      const key = channelMetadataSubjectKey(subject), profile = profiles.get(key)?.observation?.profile
      return <ConnectorEntityIdentity key={key} identityKey={key} kind="person" name={profile?.name} missingName="Profile not observed" avatarUrl={profile?.avatarUrl}
        secondary={<ConnectorIdentityField identityKey={key} label={subject.actor.idType} value={subject.actor.userId} />} />
    })}</>
  }
  try {
    await f.dom.render(<People subjects={[original]} owner={f.hostingTarget} />)
    await wait(() => expect(held).toBe(true))
    const subjects = change === 'subject' ? [other] : [original]
    const owner = change === 'hosting-owner' ? { ...f.hostingTarget, hostId: 'different-profile-host' } : f.hostingTarget
    await f.dom.render(<People subjects={subjects} owner={owner} />)
    await act(async () => release())
    await wait(() => expect(completed).toBe(1))
    expect(document.querySelector('.connector-entity__name')?.textContent).toBe('Profile not observed')
    expect(document.querySelector('[data-entity-kind="person"] img')).toBeNull()
    expect(document.querySelector('[data-identity-field="open_id"]')?.textContent).toContain(change === 'subject' ? 'ou_ben' : creatorId)
    expect(document.querySelector('[aria-label="Copy person name"]')).toBeNull()
    await wait(() => expect(f.platformCalls).toHaveLength(nativeReads + (change === 'subject' ? 1 : 0)))
    if (change === 'subject') expect(f.platformCalls.at(-1)?.url).toContain('/contact/v3/users/ou_ben')
    const before = localReads.length, nativeAfterChange = f.platformCalls.length
    await f.dom.render(<People subjects={subjects} owner={owner} active={false} />)
    await act(async () => { for (const staleCallback of released) staleCallback() })
    expect(localReads).toHaveLength(before)
    expect(f.platformCalls).toHaveLength(nativeAfterChange)
    expect(applicationWrites()).toHaveLength(0)
  } finally { release() }
})
async function setApp(capabilities: Array<'input' | 'answer' | 'permission'>) {
  return f.forward('connection.application.access.configure', { operationId: 'original-application-rule', connectionId: f.config.connectionId, expectedConnectionRevision: 1, grantId: 'application-creator', expectedRevision: null, actor: actor(), capabilities, state: capabilities.length ? 'active' : 'revoked' }, f.hostingTarget)
}
async function bind() {
  const result = await f.forward('connection.bind', { ...f.original.input, operationId: 'application-member-binding', bindingId: 'member-group', connectionId: f.config.connectionId, expectedConnectionRevision: 1, externalConversationId: 'oc_members' }, f.hostingTarget)
  expect(result.state).toBe('applied')
  if (result.state !== 'applied') throw Error('The original binding did not apply')
  return result.binding
}
async function settingsDraft() {
  await wait(() => expect(JSON.parse(localStorage.getItem('agentmux-workbench-v1')!).state.manualConnectionIntents).toBeDefined())
}

it('preselects only a confirmed absent creator proposal, keeps all cancelled choices and Discard through reopening, then explicitly saves all groups', async () => {
  await app()
  await wait(() => expect(choices(appRow()).map(input => input.checked)).toEqual([true, true, true]))
  expect(applicationWrites()).toHaveLength(0)
  for (const input of choices(appRow())) await click(input)
  facts.creatorCancelled = { selected: choices(appRow()).map(input => input.checked), writes: applicationWrites().length }
  expect(choices(appRow()).map(input => input.checked), 'Cancelling the creator choices must not reapply the preset').toEqual([false, false, false])
  expect(appRow().querySelector('[data-application-member-save]')).not.toBeNull()
  await click([...appRow().querySelectorAll<HTMLElement>('button')].find(button => button.textContent === 'Discard changes')!)
  expect(appRow().querySelector('[data-application-member-save]')).toBeNull()
  await settingsDraft()
  await wait(() => {
    const saved = JSON.parse(localStorage.getItem('agentmux-workbench-v1')!).state.manualConnectionIntents
    expect(Object.values(saved).some((entry: any) => Object.values(entry.applicationAccess?.drafts ?? {}).some((draft: any) => draft.decision === 'absent'))).toBe(true)
  })
  await f.dom.render(null); await useAppStore.persist.rehydrate(); await app()
  await wait(() => expect(appRow().dataset.memberState).toBe('saved'))
  expect(choices(appRow())).toHaveLength(0)
  expect(appRow().querySelector('.connector-member-row__saved')?.textContent).toContain('No Agent access')
  await click(appRow().querySelector<HTMLElement>('[data-member-edit]')!)
  expect(choices(appRow()).map(input => input.checked)).toEqual([false, false, false])
  expect(applicationWrites()).toHaveLength(0)
  for (const input of choices(appRow())) await click(input)
  expect(appRow().textContent).toContain('current and future groups')
  await click(appRow().querySelector<HTMLElement>('[data-application-member-save]')!)
  await wait(() => expect(appRow().dataset.memberState).toBe('saved'))
  expect(appRow().querySelector('.connector-member-row__saved')?.textContent).toContain('Send requests · Answer questions · Permission decisions')
  expect(applicationWrites()).toHaveLength(1)
  expect(appRow().querySelector('[data-application-member-save]')).toBeNull()
  const read = await f.forward('connection.application.access.get', { connectionId: f.config.connectionId }, f.hostingTarget)
  expect(read.grants[0]).toMatchObject({ actor: actor(), capabilities: ['input', 'answer', 'permission'], state: 'active' })
  await f.dom.render(null); await app()
  await wait(() => expect(appRow().dataset.memberState).toBe('saved'))
  expect(appRow().querySelector('[data-member-editor]')).toBeNull()
  expect(appRow().querySelector('.connector-member-row__saved')?.textContent).toContain('Send requests · Answer questions · Permission decisions')
  expect(appRow().querySelector('[data-application-member-save]')).toBeNull()
  facts.creatorSaved = { grant: read.grants[0], explicitWrites: applicationWrites().length, noBinding: (await f.forward('connection.binding.ls', {}, f.hostingTarget)).bindings.length }
})

it('preserves later application choices through an earlier ACK and inspects the same unknown request after remount', async () => {
  await app(); await wait(() => expect(choices(appRow()).every(input => input.checked)).toBe(true))
  const forward = f.forward
  let release!: () => void, held = true, failAccessRead = false, originalOperation = ''
  const barrier = new Promise<void>(resolve => { release = resolve })
  vi.mocked(api.connections.call).mockImplementation(async (method, input, target) => {
    const hold = method === 'connection.application.access.configure' && held
    if (method === 'connection.application.access.get' && failAccessRead) throw Error('Controlled access reading unavailable after the original receipt')
    const result = await forward(method, input, target)
    if (hold) { originalOperation = parseConnectionParams('connection.application.access.configure', input).operationId; await barrier; throw Error('Controlled lost original application ACK') }
    return result
  })
  try {
    await click(appRow().querySelector<HTMLElement>('[data-application-member-save]')!)
    await wait(() => expect(applicationWrites()).toHaveLength(1))
    await click(choices(appRow())[2]!)
    await act(async () => { held = false; release() })
    await wait(() => expect(appRow().textContent).toContain('Original result unconfirmed'))
    expect(appRow().querySelector('[data-application-member-save]')).toBeNull()
    const original = Object.values(useAppStore.getState().manualConnectionIntents).flatMap(item => Object.values(item.applicationAccess?.requests ?? {})).find(request => request.input.operationId === originalOperation)
    expect(original?.phase).toBe('may-have-dispatched')
    failAccessRead = true
    await f.dom.render(null); await app()
    await wait(() => expect(appRow().textContent).not.toContain('Original result unconfirmed'))
    expect(choices(appRow()).map(input => input.checked)).toEqual([true, true, false])
    expect(appRow().textContent).toContain('Unsaved')
    expect(appRow().textContent).toContain('Last confirmed · Send requests · Answer questions · Permission decisions')
    expect(appRow().textContent).not.toContain('Last confirmed · No Agent access')
    expect(applicationWrites()).toHaveLength(1)
    const actual = await forward('connection.application.access.get', { connectionId: f.config.connectionId }, f.hostingTarget)
    expect(actual.grants[0]?.capabilities).toEqual(['input', 'answer', 'permission'])
    facts.unknown = { originalOperation, originalInput: original?.input, preservedChoices: choices(appRow()).map(input => input.checked), actualGrant: actual.grants[0], lastConfirmed: appRow().textContent?.includes('Last confirmed · Send requests · Answer questions · Permission decisions'), writes: applicationWrites().length }
  } finally { held = false; release() }
})

it('checks the original member change on a replacement source without waiting for or replaying the earlier write', async () => {
  const original = api.connections.call
  let release!: () => void, accepted = false
  const pending = new Promise<void>(resolve => { release = resolve })
  vi.mocked(original).mockImplementation(async (method, input, target) => {
    const result = await f.forward(method, input, target)
    if (method === 'connection.application.access.configure') { accepted = true; await pending }
    return result
  })
  try {
    await app()
    await wait(() => expect(choices(appRow()).map(input => input.checked)).toEqual([true, true, true]))
    await click(appRow().querySelector<HTMLElement>('[data-application-member-save]')!)
    await wait(() => expect(accepted).toBe(true))
    const { operationId } = parseConnectionParams('connection.application.access.configure', applicationWrites()[0]!.input)
    const reads: unknown[] = []
    api.connections.call = async (method, input, target) => {
      if (method === 'connection.application.access.inspect') reads.push(input)
      return f.forward(method, input, target)
    }
    await f.dom.render(<ExternalConnectionsSettings active hostingTarget={f.hostingTarget} />)
    await wait(() => expect(reads).toEqual([{ operationId }]))
    await wait(() => expect(appRow().dataset.memberState).toBe('saved'))
    await act(async () => { release(); await pending })
    expect(appRow().dataset.memberState).toBe('saved')
    expect(applicationWrites()).toHaveLength(1)
  } finally { release(); api.connections.call = original }
})

it.each([{ capabilities: [] }, { capabilities: ['input'] }] as Array<{ capabilities: Array<'input' | 'answer' | 'permission'> }>)('keeps an original revoked or limited creator rule through late profile observation and dirty edits: %j', async ({ capabilities }) => {
  await setApp(capabilities)
  const forward = f.forward
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(api.connections, 'call').mockImplementation(async (method, input, target) => {
    const result = await forward(method, input, target)
    if (method === 'connection.profile.get') await barrier
    return result
  })
  try {
    await app()
    await wait(() => expect(appRow().dataset.memberState).toBe('saved'))
    expect(choices(appRow())).toHaveLength(0)
    expect(appRow().querySelector('.connector-member-row__saved')?.textContent).toContain(capabilities.length ? 'Send requests' : 'No Agent access')
    await click(appRow().querySelector<HTMLElement>('[data-member-edit]')!)
    await wait(() => expect(choices(appRow()).map(input => input.checked)).toEqual([capabilities.includes('input'), false, false]))
    await click(choices(appRow())[1]!)
    await act(async () => release())
    await wait(() => expect(appRow().textContent).toContain('Bot creator'))
    expect(choices(appRow()).map(input => input.checked)).toEqual([capabilities.includes('input'), true, false])
    expect(applicationWrites()).toHaveLength(1)
    expect(appRow().textContent).toContain('Unsaved')
    facts['existing-' + (capabilities.join('-') || 'revoked')] = { original: capabilities, dirtyAfterLateCreator: choices(appRow()).map(input => input.checked), writes: applicationWrites().length }
  } finally { release() }
})

it('uses the original effective source, saves an empty local override and explicitly inherits without touching the application rule', async () => {
  const binding = await bind(); await setApp(['input', 'answer', 'permission'])
  await f.mount(); await f.journey('details')
  await click(document.querySelector<HTMLElement>('[role="tab"][id$="-group-members-tab"]')!)
  await wait(() => expect(groupRow()).toBeDefined())
  await click(groupRow().querySelector<HTMLElement>('[data-member-edit]')!)
  await wait(() => expect(groupRow().querySelector<HTMLSelectElement>('select')?.value).toBe('application'))
  expect(choices(groupRow()).map(input => input.checked)).toEqual([true, true, true])
  expect(choices(groupRow()).some(input => input.disabled || input.closest('fieldset')?.disabled)).toBe(false)
  await click(choices(groupRow())[0]!)
  expect(groupRow().querySelector('select')?.value).toBe('room')
  expect(choices(groupRow()).map(input => input.checked)).toEqual([false, true, true])
  expect(groupRow().querySelector('.connector-member-row__saved')?.textContent).toContain('Send requests · Answer questions · Permission decisions')
  await changeSource(groupRow(), 'application')
  expect(choices(groupRow()).map(input => input.checked)).toEqual([true, true, true])
  expect(groupRow().querySelector('[data-member-save]')).toBeNull()
  for (const input of choices(groupRow())) await click(input)
  expect(groupRow().textContent).toContain('even if the bot allows it')
  expect(f.calls.some(call => call.method === 'connection.grant')).toBe(false)
  await click(groupRow().querySelector<HTMLElement>('[data-member-save]')!)
  await wait(() => expect(groupRow().dataset.memberState).toBe('saved'))
  expect(groupRow().querySelector('.connector-member-row__saved')?.textContent).toContain('No Agent access')
  const local = await f.forward('connection.binding.inspect', { bindingId: binding.bindingId }, f.hostingTarget)
  expect(local.access?.find(item => item.actor.userId === creatorId)?.local).toMatchObject({ kind: 'override', grant: { state: 'revoked', capabilities: [] } })
  await changeSource(groupRow(), 'application')
  expect(groupRow().textContent).toContain('Bot settings will apply after Save')
  await wait(() => expect(choices(groupRow()).map(input => input.checked)).toEqual([true, true, true]))
  expect(choices(groupRow()).every(input => input.closest('fieldset')?.disabled)).toBe(true)
  expect(groupRow().textContent).toContain('Permission requests and limited tool details')
  expect(groupRow().textContent).toContain('No Agent access')
  expect(f.calls.some(call => call.method === 'connection.binding.member.inherit')).toBe(false)
  const limit = await f.forward('connection.application.access.configure', {
    operationId: 'limit-application-rule', connectionId: f.config.connectionId, expectedConnectionRevision: 1,
    grantId: 'application-creator', expectedRevision: 1, actor: actor(), capabilities: ['answer'], state: 'active'
  }, f.hostingTarget)
  expect(limit.state).toBe('applied')
  await click(groupRow().querySelector<HTMLElement>('[data-member-save]')!)
  await wait(() => expect(groupRow().textContent).toContain('Bot settings changed'))
  expect(choices(groupRow()).map(input => input.checked)).toEqual([false, true, false])
  const stale = f.calls.find(call => call.method === 'connection.binding.member.inherit')!
  expect(stale.input).toMatchObject({ expectedApplication: { connectionRevision: 1, grant: { grantId: 'application-creator', revision: 1 } } })
  expect((await f.forward('connection.binding.inspect', { operationId: parseConnectionParams('connection.binding.member.inherit', stale.input).operationId }, f.hostingTarget)).operation)
    .toMatchObject({ state: 'refused', code: 'ROOM_APPLICATION_REVISION_CONFLICT' })
  await click(groupRow().querySelector<HTMLElement>('[data-member-save]')!)
  await wait(() => {
    expect(groupRow().dataset.memberState).toBe('saved')
    expect(groupRow().querySelector('select')?.value).toBe('application')
    expect(choices(groupRow()).map(input => input.checked)).toEqual([false, true, false])
    expect(groupRow().querySelector('[data-member-save]')).toBeNull()
  })
  const inherited = await f.forward('connection.binding.inspect', { bindingId: binding.bindingId }, f.hostingTarget)
  expect(inherited.access?.find(item => item.actor.userId === creatorId)).toMatchObject({ local: { kind: 'none', previousDecision: true }, effective: { capabilities: ['answer'], source: { kind: 'application' } } })
  expect(applicationWrites()).toHaveLength(2)
  expect(f.calls.filter(call => call.method === 'connection.grant')).toHaveLength(1)
  expect(f.calls.filter(call => call.method === 'connection.binding.member.inherit')).toHaveLength(2)
  facts.inheritance = { local: local.access, inherited: inherited.access, appWrites: applicationWrites().length }
})

it('reviews the bot rule before continuing the original undispatched inheritance', async () => {
  const binding = await bind()
  await setApp(['answer', 'permission'])
  const revoked = await f.forward('connection.grant', {
    operationId: 'revoke-for-group', bindingId: binding.bindingId, expectedBindingRevision: binding.revision,
    grantId: 'revoked-group-access', expectedRevision: null, actor: actor(), capabilities: [], state: 'revoked'
  }, f.hostingTarget)
  expect(revoked.state).toBe('applied')
  const input = { operationId: 'inherit-after-review', bindingId: binding.bindingId, expectedBindingRevision: binding.revision,
    actor: actor(), expectedGrant: { grantId: 'revoked-group-access', revision: 1 } }
  await f.mount()
  await act(async () => {
    const saved = await retainConnectorRoomIntent({ method: 'connection.binding.member.inherit',
      target: { executionHostId: binding.executionHostId, agentSessionId: binding.agentSessionId, ...(binding.regionAnchor && { regionAnchor: binding.regionAnchor }) },
      hostingTarget: f.hostingTarget, phase: 'not-dispatched', input })
    expect(saved.clientStateWritten).toBe(true)
  })
  await f.journey('details')
  await click(document.querySelector<HTMLElement>('[role="tab"][id$="-group-members-tab"]')!)
  await wait(() => expect(groupRow().textContent).toContain('Continue original change'))
  expect(choices(groupRow()).slice(-3).map(choice => choice.checked)).toEqual([false, true, true])
  const inheritance = () => f.calls.filter(call => call.method === 'connection.binding.member.inherit')
  expect(inheritance()).toHaveLength(0)
  await click(groupRow().querySelector<HTMLElement>('[data-member-save]')!)
  await wait(() => {
    expect(groupRow().dataset.memberState).toBe('saved')
    expect(groupRow().textContent).toContain('Answer questions · Permission decisions')
    expect(groupRow().querySelector('[data-member-editor]')).toBeNull()
  })
  await click(groupRow().querySelector<HTMLElement>('[data-member-edit]')!)
  expect(groupRow().querySelector('select')?.value).toBe('application')
  expect(inheritance().map(call => call.input)).toEqual([{ ...input, expectedApplication: { connectionRevision: 1, grant: { grantId: 'application-creator', revision: 1 } } }])
  const result = await f.forward('connection.binding.inspect', { bindingId: binding.bindingId }, f.hostingTarget)
  expect(result.access?.find(item => item.actor.userId === creatorId)?.effective?.source.kind).toBe('application')
})

it('keeps typed bot member IDs local until a profile is requested and preserves the access editor on a mismatch', async () => {
  await app()
  const reads = () => f.calls.filter(call => call.method === 'connection.metadata.refresh')
    .map(call => (call.input as { subject: ChannelMetadataSubject }).subject)
    .filter(subject => subject.kind === 'actor' && subject.actor.userId.startsWith('ou_test'))
  await f.fill('Application member ID type', 'open_id')
  for (const value of ['ou_test', 'ou_test_a', 'ou_test_ada']) await f.fill('Application member ID', value)
  expect(appRow('ou_test_ada')).toBeDefined()
  expect(reads()).toEqual([])
  await click(document.querySelector<HTMLElement>('[aria-label="Application member ID"]')!.closest('details')!.querySelector('button')!)
  await wait(() => expect(reads()).toEqual([{ kind: 'actor', actor: { ...actor(), userId: 'ou_test_ada' } }]))
  await wait(() => expect(document.querySelector('[aria-label="Application member ID"]')!.closest('details')?.textContent).toContain('No name available'))
  expect(appRow('ou_test_ada')?.textContent).not.toContain('Ava')
  await click(appRow('ou_test_ada')!.querySelector<HTMLElement>('[data-member-edit]')!)
  expect(choices(appRow('ou_test_ada')!)).toHaveLength(3)
  expect(applicationWrites()).toHaveLength(0)
})

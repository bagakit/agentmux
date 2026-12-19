import { expect, it } from 'vitest'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { DEVICE_WORKFACE_KEY, DeviceHostMismatchError, DeviceWorkfaceRecordChangedError, DeviceWorkfaceStore, emptyDeviceWorkface } from '../src/recovery/device-workface'

function device() {
  const values = new Map<string, string>()
  const writes: number[] = [], reads: number[] = []
  let refuseIndex = false
  const page = () => ({
    get length() { return values.size },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem(key: string) {
      const value = values.get(key)
      reads.push(value ? new TextEncoder().encode(value).byteLength : 0)
      return value ?? null
    },
    setItem(key: string, value: string) {
      if (refuseIndex && key === DEVICE_WORKFACE_KEY) throw new Error('Device storage did not commit the index')
      writes.push(new TextEncoder().encode(value).byteLength)
      values.set(key, value)
    },
    removeItem: (key: string) => { values.delete(key) }
  })
  return { values, writes, reads, page, refuse: (refuse: boolean) => { refuseIndex = refuse } }
}

const host = { origin: 'https://phone.test', hostId: 'host-original', runtimeId: 'runtime-original', deviceKeyFingerprint: 'sha256:' + 'a'.repeat(64) }
const navigation = { selectedSessionId: 'session-original', hostUrl: '', panel: 'conversation' } as const
const presentation = { primary: 'focus', showSession: true, showGoalWork: false, identity: null, profile: null } as const

it.each([20, 1536])('reopens an unchanged device without republishing %i KiB of unrelated drafts', async kib => {
  const disk = device(), first = new DeviceWorkfaceStore(disk.page)
  const seed = { ...emptyDeviceWorkface(), ...navigation, host, presentation }
  for (let left = kib; left > 0; left -= 64) seed.conversation.drafts.push(['other-' + left, 'x'.repeat(Math.min(left, 64) * 1024)])
  await first.replaceBackup(seed)
  const id = first.recordIdentity()
  await first.editConversation([{ bucket: 'drafts', key: 'focused', next: 'latest' }], id, true)
  const before = new Map(disk.values), next = new DeviceWorkfaceStore(disk.page)
  disk.writes.length = 0
  await next.confirmHost(host, id)
  const confirmation = disk.writes.splice(0)
  await next.updatePresentation(navigation, presentation, id)
  const bytes = (writes: number[]) => writes.reduce((total, size) => total + size, 0)
  expect({ confirmation: bytes(confirmation), navigation: bytes(disk.writes) }).toEqual({ confirmation: 0, navigation: 0 })
  expect(disk.values).toEqual(before)
  expect(new DeviceWorkfaceStore(disk.page).snapshot().record.conversation.drafts).toEqual([...seed.conversation.drafts, ['focused', 'latest']])
})

it('preserves a restored presentation when only the order of its object fields differs', async () => {
  const disk = device(), owner = new DeviceWorkfaceStore(disk.page)
  await owner.replaceBackup({ ...emptyDeviceWorkface(), ...navigation, host,
    presentation: { identity: { project: 'project', name: 'agent' }, profile: null, primary: 'focus', showSession: true, showGoalWork: false } })
  disk.writes.length = 0
  await owner.updatePresentation(navigation, { ...presentation, identity: { name: 'agent', project: 'project' } }, owner.recordIdentity())
  expect(disk.writes).toEqual([])
})

it('adopts a matching legacy record and repairs a stale synchronous view from the committed head', async () => {
  const seed = { ...emptyDeviceWorkface(), ...navigation, host, presentation, recordId: 'original' }
  const owner = new DeviceWorkfaceStore(() => localStorage)
  localStorage.setItem(DEVICE_WORKFACE_KEY, JSON.stringify(seed))
  await owner.confirmHost(host, seed.recordId)
  const committed = localStorage.getItem(DEVICE_WORKFACE_KEY)!
  expect(JSON.parse(committed).publication).toBeTruthy()
  localStorage.setItem(DEVICE_WORKFACE_KEY, JSON.stringify({ ...seed, selectedSessionId: 'stale' }))
  const reopened = new DeviceWorkfaceStore(() => localStorage)
  await reopened.updatePresentation(navigation, presentation, seed.recordId)
  expect(localStorage.getItem(DEVICE_WORKFACE_KEY)).toBe(committed)
  expect(reopened.snapshot().record).toEqual(seed)
})

it('rechecks a matching projection under the lock when another page replaces the record or changes its binding', async () => {
  const disk = device(), owner = new DeviceWorkfaceStore(disk.page)
  const seed = { ...emptyDeviceWorkface(), ...navigation, host, presentation, recordId: 'original' }
  const replace = (value: typeof seed) => disk.values.set(DEVICE_WORKFACE_KEY, JSON.stringify(value))
  replace(seed)
  const pin = owner.confirmHost(host, seed.recordId)
  replace({ ...seed, host: { ...host, runtimeId: 'other' } })
  await expect(pin).rejects.toBeInstanceOf(DeviceHostMismatchError)
  const save = owner.updatePresentation(navigation, presentation, seed.recordId)
  replace({ ...seed, recordId: 'replacement' })
  await expect(save).rejects.toBeInstanceOf(DeviceWorkfaceRecordChangedError)
  expect(disk.writes).toEqual([])
  expect(owner.recordIdentity()).toBe('replacement')
})

it('commits a binding upgrade and changed navigation and requires a real save to clear a write failure', async () => {
  const disk = device(), owner = new DeviceWorkfaceStore(disk.page)
  await owner.replaceBackup({ ...emptyDeviceWorkface(), ...navigation, presentation, host: { hostId: host.hostId, origin: host.origin } })
  const id = owner.recordIdentity()
  await owner.confirmHost(host, id)
  const changed = { ...navigation, selectedSessionId: 'other' }
  await owner.updatePresentation(changed, presentation, id)
  expect(new DeviceWorkfaceStore(disk.page).snapshot().record).toMatchObject({ ...changed, host })
  disk.refuse(true)
  await expect(owner.updatePresentation(changed, { ...presentation, showSession: false }, id)).rejects.toThrow()
  await expect(owner.confirmHost(host, id)).rejects.toThrow()
  expect(owner.snapshotIssue()).toBeTruthy()
  disk.refuse(false)
  await owner.updatePresentation(changed, { ...presentation, showSession: false }, id)
  expect(owner.snapshotIssue()).toBeNull()
  expect(new DeviceWorkfaceStore(disk.page).snapshot().record.presentation?.showSession).toBe(false)
})

it('persists a focused keystroke independently of unrelated draft bodies and restores it on a new page', async () => {
  const costs: number[] = []
  for (const [count, live] of [[0, false], [30, false], [30, true]] as const) {
    const disk = device(), page = disk.page(), reader = () => page, owner = new DeviceWorkfaceStore(reader)
    const initial = emptyDeviceWorkface()
    for (let i = 0; i < (live ? 0 : count); i++) initial.conversation.drafts.push(['other-' + i, 's'.repeat(30 * 1024)])
    await owner.replaceBackup(initial)
    const draft = createLocalDrafts(reader)
    if (live) for (let i = 0; i < count; i++) {
      const key = 'other-' + i, body = 's'.repeat(30 * 1024)
      draft.drafts.set(key, body)
      await draft.saveText(key, undefined)
      initial.conversation.drafts.push([key, body])
    }
    disk.writes.length = 0
    draft.drafts.set('focused', 'x')
    expect(await draft.saveText('focused', undefined)).toBe(true)
    costs.push(disk.writes.reduce((sum, size) => sum + size, 0))
    const cold = new DeviceWorkfaceStore(disk.page).snapshot().record
    expect(cold.conversation.drafts).toEqual([...initial.conversation.drafts, ['focused','x']])
    expect(JSON.parse(draft.exportBackup()).workface.conversation).toEqual(cold.conversation)
  }
  expect(Math.max(...costs)).toBeLessThan(1024)
  expect(Math.max(...costs) - Math.min(...costs)).toBeLessThan(48)
})

it('retains both writers, restores a legacy record, and publishes a draft and its Mote source atomically', async () => {
  const disk = device(), first = disk.page(), second = disk.page()
  const old = emptyDeviceWorkface()
  old.conversation.drafts.push(['original', 'old'])
  disk.values.set(DEVICE_WORKFACE_KEY, JSON.stringify(old))
  const a = createLocalDrafts(() => first), b = createLocalDrafts(() => second)
  a.drafts.set('a', 'one'); b.drafts.set('b', 'two')
  await Promise.all([a.saveText('a', undefined), b.saveText('b', undefined)])
  const before = new DeviceWorkfaceStore(disk.page).snapshot().record
  expect(new Map(before.conversation.drafts)).toEqual(new Map([['original','old'],['a','one'],['b','two']]))
  expect(JSON.parse(b.exportBackup()).workface.conversation.drafts).toEqual(before.conversation.drafts)
  b.drafts.set('unsubmitted','unsaved')
  expect(new Map(JSON.parse(b.exportBackup()).workface.conversation.drafts)).toEqual(new Map([...before.conversation.drafts, ['unsubmitted','unsaved']]))
  const value = JSON.stringify(['mote-main-start', 'mote'])
  a.drafts.set('a','changed'); a.moteTextSources.set('scope', value)
  disk.refuse(true)
  await a.saveText('a', 'one', { key: 'scope', expected: undefined, next: value })
  expect(a.notice).toContain('尚未持久保存')
  expect(new DeviceWorkfaceStore(disk.page).snapshot().record).toEqual(before)
  disk.refuse(false)
  expect(await a.saveText('a', 'one', { key: 'scope', expected: undefined, next: value })).toBe(true)
  b.drafts.set('a','competing')
  expect(await b.saveText('a', 'one')).toBe(true)
  const cold = new DeviceWorkfaceStore(disk.page).snapshot().record.conversation
  expect(new Map(cold.drafts).get('a')).toBe('changed')
  expect(cold.moteTextSources).toEqual([['scope',value]])
  expect(cold.conflicts).toContainEqual({ bucket: 'drafts', key: 'a', value: 'competing' })
})

it('can reread a temporarily missing draft page without replacing the stored index', async () => {
  const disk = device(), page = disk.page(), owner = new DeviceWorkfaceStore(() => page)
  await owner.replaceBackup(emptyDeviceWorkface())
  await owner.editConversation([{ bucket: 'drafts', key: 'subject', next: 'original text' }], owner.recordIdentity())
  const index = disk.values.get(DEVICE_WORKFACE_KEY)!
  const entry = [...disk.values].find(([, data]) => data === JSON.stringify('original text'))!
  disk.values.delete(entry[0])
  const reopened = new DeviceWorkfaceStore(disk.page)
  expect(reopened.snapshot().issue).toBeTruthy()
  expect(disk.values.get(DEVICE_WORKFACE_KEY)).toBe(index)
  disk.values.set(...entry)
  expect(reopened.snapshot()).toMatchObject({ issue: null, record: { conversation: { drafts: [['subject','original text']] } } })
})

it('retains an ordered attachment draft without rewriting other bodies or increasing metadata on retry', async () => {
  const costs: number[][] = []
  for (const count of [0, 30]) {
    const disk = device(), page = disk.page(), reader = () => page
    const seeded = emptyDeviceWorkface(), first = 'check both originals', next = 'a later edit'
    for (let index = 0; index < count; index++) seeded.conversation.drafts.push(['other-' + index, 'x'.repeat(30 * 1024)])
    await new DeviceWorkfaceStore(reader).replaceBackup(seeded)
    const local = createLocalDrafts(reader), key = 'send-from-original'
    const frozen = JSON.stringify({ sessionId: 'original', hostId: 'mac', runtimeId: 'one', runId: 'run', uploadIds: ['two', 'one'], body: first })
    local.drafts.set('current', first)
    await local.saveText('current', undefined)
    disk.reads.length = disk.writes.length = 0
    expect(await local.saveAttachmentDraft(key, undefined, frozen)).toBe(true)
    const pages = disk.values.size
    for (let i = 0; i < 8; i++) expect(await local.saveAttachmentDraft(key, undefined, frozen)).toBe(true)
    expect(disk.values.size).toBe(pages)
    local.drafts.set('current', next)
    await local.saveText('current', first)
    const size = (values: number[]) => values.reduce((sum, value) => sum + value, 0)
    costs.push([disk.reads.length, size(disk.reads), disk.writes.length, size(disk.writes)])
    const cold = new DeviceWorkfaceStore(disk.page).snapshot()
    expect(cold.issue).toBeNull()
    expect(cold.record.conversation.attachmentDrafts).toEqual([[key, frozen]])
    expect(cold.record.conversation.drafts).toEqual([...seeded.conversation.drafts, ['current', next]])
    expect(JSON.parse(local.exportBackup()).workface.conversation).toEqual(cold.record.conversation)
    expect(await local.saveAttachmentDraft(key, frozen, undefined)).toBe(true)
    expect(new DeviceWorkfaceStore(disk.page).snapshot().record.conversation.attachmentDrafts ?? []).toHaveLength(0)
  }
  const [small, large] = costs as [number[], number[]]
  expect(small[2]).toBeGreaterThan(0)
  expect(large[0]).toBe(small[0])
  expect(large[2]).toBe(small[2])
  expect(large[1]!).toBeLessThan(small[1]! + 128)
  expect(large[3]!).toBeLessThan(small[3]! + 128)
})

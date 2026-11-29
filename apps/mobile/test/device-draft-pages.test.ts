import { expect, it } from 'vitest'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { DEVICE_WORKFACE_KEY, DeviceWorkfaceStore, emptyDeviceWorkface } from '../src/recovery/device-workface'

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

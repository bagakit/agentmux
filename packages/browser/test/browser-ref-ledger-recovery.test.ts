import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { BrowserRefLedgerUnavailableError, type BrowserRefLedger } from '../src/browser-ref-ledger.js'
import { BrowserRefLedgerStore, MAX_TRACKED_BROWSERS } from '../src/browser-ref-ledger-store.js'

// Keep the real filesystem and count only reads of this test's ledger.
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})

const original: BrowserRefLedger = {
  url: 'https://page.invalid/', entries: [{ ref: '@e12', role: 'button', name: 'Private label', nth: 2 }]
}
const update: BrowserRefLedger = { url: 'https://other.invalid/', entries: [] }
const valid = JSON.stringify({ version: 1, byBrowserId: { original } })

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'browser-ref-recovery-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'refs.json')
  return { path, store: new BrowserRefLedgerStore(path) }
}

describe('shared Browser ref ledger recovery', () => {
  const badUtf8 = Buffer.from(valid)
  badUtf8[badUtf8.indexOf('Private label')] = 0xff

  it.each([
    ['malformed JSON', Buffer.from('{ "Private label"')],
    ['unsupported format', Buffer.from(JSON.stringify({ version: 2, byBrowserId: { original } }))],
    ['invalid record', Buffer.from(JSON.stringify({ version: 1, byBrowserId: { original, partial: {} } }))],
    ['invalid UTF-8 inside a label', badUtf8]
  ] as const)('preserves %s through failed reads and writes, then retries on the same owner', async (_, bytes) => {
    const { path, store } = await fixture()
    await writeFile(path, bytes)
    const failure = await store.read('original').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(BrowserRefLedgerUnavailableError)
    expect(String(failure)).not.toContain('Private label')
    expect(String(failure)).not.toContain(path)
    const rejected = await store.write('other', update).catch((error: unknown) => error)
    expect(await readFile(path)).toEqual(bytes)
    expect(rejected).toBeInstanceOf(BrowserRefLedgerUnavailableError)

    await writeFile(path, valid)
    await expect(store.read('original')).resolves.toEqual(original)
    await store.write('other', update)
    const reopened = new BrowserRefLedgerStore(path)
    expect(await reopened.read('original')).toEqual(original)
    expect(await reopened.read('other')).toEqual(update)
  })

  it('retries a transient I/O failure before merging two queued writes', async () => {
    const { path, store } = await fixture()
    await writeFile(path, valid)
    vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EIO' }))
    await expect(store.read('other')).rejects.toBeInstanceOf(BrowserRefLedgerUnavailableError)
    await Promise.all([store.write('one', update), store.write('two', update)])
    const reopened = new BrowserRefLedgerStore(path)
    expect(await reopened.read('original')).toEqual(original)
    expect(await reopened.read('one')).toEqual(update)
    expect(await reopened.read('two')).toEqual(update)
  })

  it('does not replace a link while the original target is missing', async () => {
    const { path, store } = await fixture()
    const target = path + '.saved'
    await symlink(target, path)
    await expect(store.read('original')).rejects.toBeInstanceOf(BrowserRefLedgerUnavailableError)
    await expect(store.write('other', update)).rejects.toBeInstanceOf(BrowserRefLedgerUnavailableError)
    expect((await lstat(path)).isSymbolicLink()).toBe(true)
    await writeFile(target, valid)
    expect(await store.read('original')).toEqual(original)
  })

  it('accepts confirmed absence but rechecks the source before the first replacement', async () => {
    const { path, store } = await fixture()
    expect(await store.read('original')).toBeNull()
    await writeFile(path, valid)
    await store.write('other', update)
    const reopened = new BrowserRefLedgerStore(path)
    expect(await reopened.read('original')).toEqual(original)
    expect(await reopened.read('other')).toEqual(update)
    expect(await reopened.read('absent')).toBeNull()
  })

  it.each([0, MAX_TRACKED_BROWSERS - 1])('shares a validated read with %i unrelated histories', async count => {
    const { path, store } = await fixture()
    const others = Object.fromEntries(Array.from({ length: count }, (_, index) => [`other-${index}`, update]))
    await writeFile(path, JSON.stringify({ version: 1, byBrowserId: { ...others, original } }))
    expect(await Promise.all([store.read('original'), store.read('absent')])).toEqual([original, null])
    expect(await store.read('original')).toEqual(original)
    await store.write('original', update)
    expect(await store.read('original')).toEqual(update)
    expect(vi.mocked(readFile).mock.calls.filter(([file]) => file === path)).toHaveLength(1)
    expect(await new BrowserRefLedgerStore(path).read('original')).toEqual(update)
  })
})

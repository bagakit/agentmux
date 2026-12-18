import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { NativeJsonlHistoryReader } from '../src/native-jsonl-history-reader.js'

const readers: NativeJsonlHistoryReader[] = []
const roots: string[] = []
afterEach(async () => {
  await Promise.all(readers.splice(0).map(reader => reader.close()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(data: string) {
  const root = await mkdtemp(join(tmpdir(), 'native-recent-'))
  roots.push(root)
  const path = join(root, 'history.jsonl')
  await writeFile(path, data)
  return {
    append: (text: string) => appendFile(path, text),
    async open(cursor?: string) {
      const budget = { bytesRead: 0, startedAt: Date.now() }
      const reader = await NativeJsonlHistoryReader.open({
        source: { providerId: 'native', nativeSessionId: 'original' }, transcriptPath: path,
        command: 'unused', args: [], env: {}, workspacePath: root, limit: 1, signal: new AbortController().signal
      }, budget)
      readers.push(reader)
      if (cursor) await reader.seekChanges(cursor)
      return { reader, budget }
    }
  }
}

const MiB = 1024 * 1024
const row = (value: number) => JSON.stringify({ usage: value }) + '\n'
async function scan(reader: NativeJsonlHistoryReader, bytes?: number) {
  const rows = []
  for await (const record of reader.recentChanges(['usage'], bytes)) rows.push(record)
  return rows
}

it('scans past unrelated large payloads without decoding or losing either neighboring receipt', async () => {
  const payload = JSON.stringify({ image: 'x'.repeat(15 * MiB) }) + '\n'
  const content = row(1) + payload + row(2)
  const source = await fixture(content)
  const { reader, budget } = await source.open()
  const before = budget.bytesRead
  expect(await scan(reader, 32 * MiB)).toEqual([{ usage: 2 }, { usage: 1 }])
  expect(reader.recentChangesClipped).toBe(false)
  expect(budget.bytesRead - before).toBe(Buffer.byteLength(content))
  const narrow = await source.open()
  expect(await scan(narrow.reader)).toEqual([{ usage: 2 }])
  expect(narrow.reader.recentChangesClipped).toBe(true)
  expect(narrow.budget.bytesRead).toBeLessThan(5 * MiB)
})

it('stops physical reads at a consumer boundary without reporting a scan budget gap', async () => {
  const source = await fixture('x'.repeat(6 * MiB) + '\n' + row(3))
  const { reader, budget } = await source.open()
  const first = reader.recentChanges(['usage'])
  expect((await first.next()).value).toEqual({ usage: 3 })
  await first.return(undefined)
  expect(reader.recentChangesClipped).toBe(false)
  expect(budget.bytesRead).toBeLessThan(MiB)
})

it('recognizes split and escaped hints, reports oversized candidates and resumes before them', async () => {
  const suffix = 'age":8}\n'
  const pad = ' '.repeat(128 * 1024 - suffix.length - 1)
  const source = await fixture(row(5) + '{"us' + suffix + pad + '\n')
  const { reader } = await source.open()
  expect(await scan(reader)).toEqual([{ usage: 8 }, { usage: 5 }])
  const cursor = await reader.changesCursor()
  await source.append('{"u\\u0073age":6}\n{"image":"' + 'x'.repeat(7 * MiB) + '","us' + suffix + pad + '\n')
  const next = await source.open(cursor)
  expect(await scan(next.reader, 10 * MiB)).toEqual([null, { usage: 6 }])
  expect(next.reader.recentChangesClipped).toBe(false)
})

it('never advances across unfinished data, even if the tail has no boundary inside the budget', async () => {
  const source = await fixture(row(1))
  const { reader } = await source.open()
  expect(await scan(reader)).toEqual([{ usage: 1 }])
  const cursor = await reader.changesCursor()
  await source.append('{"usage":7,"text":"' + 'x'.repeat(MiB))
  const split = await source.open(cursor)
  expect(await scan(split.reader, 64 * 1024)).toEqual([])
  expect(split.reader.recentChangesClipped).toBe(true)
  const resume = await split.reader.changesCursor()
  expect(resume).toBe(cursor)
  await source.append('"}\n' + row(9))
  const next = await source.open(resume)
  expect((await scan(next.reader)).map(record => record?.usage)).toEqual([9, 7])
  expect(next.reader.recentChangesClipped).toBe(false)
})

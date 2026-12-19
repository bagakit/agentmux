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
    async open(after?: string, cursor?: string) {
      const budget = { bytesRead: 0, startedAt: Date.now() }
      const reader = await NativeJsonlHistoryReader.open({
        ...(cursor && { cursor }),
        source: { providerId: 'native', nativeSessionId: 'original' }, transcriptPath: path,
        command: 'unused', args: [], env: {}, workspacePath: root, limit: 1, signal: new AbortController().signal
      }, budget)
      readers.push(reader)
      if (after) await reader.seekChanges(after)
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

it('distinguishes text from an oversized escaped field split between read blocks in a single pass', async () => {
  const body = 'x'.repeat(5 * MiB)
  const unrelated = JSON.stringify({ text: body + '\u001b[0m usage {"usage":900}' })
  const suffix = '75sa\\u0067e":8}\n'
  const pad = ' '.repeat(128 * 1024 - suffix.length - 1)
  const data = row(1) + unrelated + '\n' + row(2) + '{"image":"' + body + '","\\u00' + suffix + pad + '\n'
  const { reader, budget } = await (await fixture(data)).open()
  expect(await scan(reader, 16 * MiB)).toEqual([null, { usage: 2 }, { usage: 1 }])
  expect(reader.recentChangesClipped).toBe(false)
  expect(budget.bytesRead).toBe(Buffer.byteLength(data))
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

it('reads only predecessors of the pinned page and leaves both continuations intact across an append', async () => {
  const prefix = row(1) + row(2)
  const source = await fixture(prefix + row(3))
  const first = await source.open()
  expect((await first.reader.readPrevious())?.value).toEqual({ usage: 3 })
  const cursor = await first.reader.nextCursor()
  const after = await first.reader.historyChangesCursor()
  await source.append(row(4))

  const { reader, budget } = await source.open(after, cursor!)
  const before = budget.bytesRead
  const rows = []
  for await (const item of reader.recentBefore(['usage'])) rows.push(item)
  expect(rows).toEqual([{ usage: 2 }, { usage: 1 }])
  expect(budget.bytesRead - before).toBe(Buffer.byteLength(prefix))
  expect(reader.recentChangesClipped).toBe(false)
  expect(await reader.changesCursor()).toBe(after)
  expect(await reader.nextCursor()).toBe(cursor)
  expect((await reader.readPrevious())?.value).toEqual({ usage: 2 })
  expect(await scan((await source.open(after)).reader)).toEqual([{ usage: 4 }])
})

it('charges the requested lookback against the page frontier and stops at the first needed receipt', async () => {
  const source = await fixture(row(1) + JSON.stringify({ text: 'x'.repeat(6 * MiB) }) + '\n' + row(2) + row(3))
  const { reader, budget } = await source.open()
  expect((await reader.readPrevious())?.value).toEqual({ usage: 3 })
  const before = budget.bytesRead
  const rows = []
  for await (const item of reader.recentBefore(['usage'], 1024)) rows.push(item)
  expect(rows).toEqual([{ usage: 2 }])
  expect(reader.recentChangesClipped).toBe(true)
  expect(budget.bytesRead - before).toBe(1024)
  const prefix = reader.recentBefore(['usage'], 32 * MiB)
  expect((await prefix.next()).value).toEqual({ usage: 2 })
  await prefix.return(undefined)
  expect(reader.recentChangesClipped).toBe(false)
  expect(budget.bytesRead - before).toBeLessThan(MiB)
})

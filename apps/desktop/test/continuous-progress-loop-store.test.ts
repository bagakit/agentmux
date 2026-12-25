import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ContinuousProgressLoopStore } from '@agentmux/host/continuous-progress-loop-store'
import type { ContinuousProgressLoop } from '@agentmux/core'

const loop = (id: string, status: ContinuousProgressLoop['status'] = 'active'): ContinuousProgressLoop => ({
  loopId: id, hostId: 'local', agentSessionId: 'agent', providerId: 'codex', workspacePath: _hygiene_fixturePath("w"),
  intervalMs: 100, prompt: 'Original arrangement', nextCheckAt: 100, status
})

describe('ContinuousProgressLoopStore', () => {
  it('keeps the first save order when a later creation commits before the original retry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-loop-'))
    const path = join(dir, 'loops.json'), store = new ContinuousProgressLoopStore(path)
    const a = loop('A'), b = loop('B'), c = loop('C')
    try {
      await store.claimWriter()
      await store.save([loop('seed')])
      const db = new DatabaseSync(path)
      try {
        db.exec('BEGIN IMMEDIATE')
        await expect(store.save([a])).rejects.toThrow(/locked|busy/i)
        await expect(store.save([b])).rejects.toThrow(/locked|busy/i)
        await expect(store.save([a])).rejects.toThrow(/locked|busy/i)
        expect(await store.flush()).toEqual(['A', 'B'])
      } finally { db.close() }
      await store.save([c])
      expect(await store.load()).toEqual([loop('seed'), c])
      await store.save([b])
      await store.save([a])
      await store.save([{ ...b, nextCheckAt: 200 }])
      expect(await store.flush()).toEqual([])
      await store.releaseWriter()
      expect(await new ContinuousProgressLoopStore(path).load()).toEqual([loop('seed'), a, { ...b, nextCheckAt: 200 }, c])
    } finally { await store.releaseWriter(); await rm(dir, { recursive: true, force: true }) }
  })

  it('restores the original order after inserted rows roll back and retry in reverse', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-loop-'))
    const path = join(dir, 'loops.json'), store = new ContinuousProgressLoopStore(path)
    const seed = loop('seed'), a = loop('A'), b = loop('B'), c = loop('C')
    try {
      await store.claimWriter()
      await store.save([seed])
      const failure = new Error('batch confirmation failed')
      await expect(store.save([a, b], [], undefined, db => {
        expect(store.readArrangement(db, a.loopId)).toEqual(a)
        expect(store.readArrangement(db, b.loopId)).toEqual(b)
        throw failure
      })).rejects.toBe(failure)
      expect(await store.load()).toEqual([seed])
      await store.save([c])
      await store.save([b])
      expect(await store.flush()).toEqual([a.loopId])
      await store.save([a])
      expect(await store.flush()).toEqual([])
      await store.releaseWriter()
      expect(await new ContinuousProgressLoopStore(path).load()).toEqual([seed, a, b, c])
    } finally { await store.releaseWriter(); await rm(dir, { recursive: true, force: true }) }
  })

  it.each(['empty', 'legacy'])('reserves first save order before opening a database (%s source)', async source => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-loop-'))
    const path = join(dir, 'loops.json'), store = new ContinuousProgressLoopStore(path)
    try {
      const originals = source === 'legacy' ? [loop('original')] : []
      if (originals.length) await writeFile(path, JSON.stringify(originals))
      expect(await store.load()).toEqual(originals)
      await writeFile(path + '.identity', '')
      await expect(store.save([loop('A')])).rejects.toThrow('identity is unconfirmed')
      await rm(path + '.identity')
      await store.save([loop('B')])
      await store.save([loop('A')])
      expect(await new ContinuousProgressLoopStore(path).load()).toEqual([...originals, loop('A'), loop('B')])
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('appends after existing gaps and refreshes the upper bound when reclaiming a writer', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-loop-'))
    const path = join(dir, 'loops.json'), store = new ContinuousProgressLoopStore(path)
    const next = new ContinuousProgressLoopStore(path)
    try {
      await store.claimWriter()
      await store.save([loop('first')])
      await store.releaseWriter()
      const db = new DatabaseSync(path)
      try { db.exec('UPDATE arrangements SET position=20') } finally { db.close() }
      await next.claimWriter()
      await next.save([loop('second')])
      await next.releaseWriter()
      await store.claimWriter()
      await store.save([loop('third')])
      expect(await store.load()).toEqual([loop('first'), loop('second'), loop('third')])
    } finally {
      await next.releaseWriter()
      await store.releaseWriter()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('imports the exact saved order once and commits only the changed rows', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-loop-'))
    try {
      const path = join(dir, 'loops.json'), store = new ContinuousProgressLoopStore(path)
      const pending = { ...loop('pending'), pendingCompletion: { id: 'original', operationId: 'original', prompt: 'Frozen input' } }
      const cancelled = loop('cancelled', 'stopped'), original = JSON.stringify([pending, cancelled])
      await writeFile(path, original)
      expect(await store.load()).toEqual([pending, cancelled])
      const changed = { ...pending, status: 'paused' as const }
      await store.save([changed])
      const archive = (await readdir(dir)).find(name => name.startsWith('loops.json.original-'))
      expect(archive).toBeDefined()
      expect(await readFile(join(dir, archive!), 'utf8')).toBe(original)
      const db = new DatabaseSync(path)
      try {
        db.exec("CREATE TRIGGER preserve_other BEFORE UPDATE ON arrangements WHEN old.id='cancelled' BEGIN SELECT RAISE(ABORT, 'unrelated row rewritten'); END")
      } finally { db.close() }
      const reopened = new ContinuousProgressLoopStore(path)
      const next = { ...changed, nextCheckAt: 200 }
      const appended = loop('new')
      await Promise.all([reopened.save([next]), reopened.save([appended])])
      expect(await new ContinuousProgressLoopStore(path).load()).toEqual([next, cancelled, appended])
      expect((await readdir(dir)).filter(name => name.startsWith('loops.json.original-'))).toEqual([archive])
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('keeps a confirmed store identity when the original JSON reappears at its live address', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-loop-'))
    try {
      const path = join(dir, 'loops.json'), store = new ContinuousProgressLoopStore(path)
      const original = JSON.stringify([loop('old')])
      await writeFile(path, original)
      await store.save([loop('new')])
      await writeFile(path, original)
      const reopened = new ContinuousProgressLoopStore(path)
      await expect(reopened.load()).rejects.toThrow('missing or was replaced')
      await expect(reopened.save([loop('unrelated')])).rejects.toThrow()
      expect(await readFile(path, 'utf8')).toBe(original)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('does not treat an observed legacy source as a new store when the file vanishes before first write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-loop-'))
    try {
      const path = join(dir, 'loops.json'), displaced = join(dir, 'original-private-source'), store = new ContinuousProgressLoopStore(path)
      const original = JSON.stringify([loop('first'), loop('ended', 'stopped')])
      await writeFile(path, original)
      expect(await store.load()).toHaveLength(2)
      await rename(path, displaced)
      await expect(store.save([loop('first')])).rejects.toMatchObject({ code: 'SCHEDULE_STORAGE_SOURCE_CHANGED' })
      expect(await readFile(displaced, 'utf8')).toBe(original)
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('binds the writer to its observed database and excludes a second live owner at the original path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-loop-'))
    const path = join(dir, 'loops.json'), foreign = join(dir, 'foreign.json')
    const first = new ContinuousProgressLoopStore(path), second = new ContinuousProgressLoopStore(path)
    try {
      await first.claimWriter()
      await expect(second.claimWriter()).rejects.toMatchObject({ code: 'SCHEDULE_STORAGE_WRITER_BUSY' })
      await first.save([loop('first')])
      await first.releaseWriter()
      await second.claimWriter()
      expect(await second.load()).toEqual([loop('first')])
      const another = new ContinuousProgressLoopStore(foreign)
      await another.save([loop('foreign')])
      await rename(foreign, path)
      await rename(foreign + '.identity', path + '.identity')
      await expect(second.save([loop('first')])).rejects.toMatchObject({ code: 'SCHEDULE_STORAGE_SOURCE_CHANGED' })
      expect(await new ContinuousProgressLoopStore(path).load()).toEqual([loop('foreign')])
    } finally {
      await first.releaseWriter()
      await second.releaseWriter()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rolls a failing batch back and reports exactly the unconfirmed arrangements', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-loop-'))
    try {
      const path = join(dir, 'loops.json'), store = new ContinuousProgressLoopStore(path)
      await store.save([loop('first'), loop('blocked')])
      const db = new DatabaseSync(path)
      try {
        db.exec("CREATE TRIGGER stop_for_fixture BEFORE UPDATE ON arrangements WHEN old.id='blocked' BEGIN SELECT RAISE(ABORT, 'isolated write failure'); END")
        const next = { ...loop('first'), nextCheckAt: 200 }
        await expect(store.save([next, { ...loop('blocked'), nextCheckAt: 300 }])).rejects.toThrow('isolated write failure')
        expect(await store.load()).toEqual([loop('first'), loop('blocked')])
        expect(await store.flush()).toEqual(['first', 'blocked'])
        await store.save([next])
        expect(await store.flush()).toEqual(['blocked'])
      } finally { db.close() }
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('preserves the exact source when import cannot confirm unique identities', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentmux-loop-'))
    try {
      const path = join(dir, 'loops.json'), store = new ContinuousProgressLoopStore(path)
      const original = JSON.stringify([loop('same'), loop('same', 'stopped')])
      await writeFile(path, original)
      await expect(store.save([loop('new')])).rejects.toThrow('duplicate identities')
      expect(await readFile(path, 'utf8')).toBe(original)
      expect(await readdir(dir)).toEqual(['loops.json'])
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

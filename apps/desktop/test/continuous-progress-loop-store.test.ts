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

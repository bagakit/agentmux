import { execFileSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { scanStorage } from '../src/storage-scan.js'

const sandboxes: string[] = []
function fixture() {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'amux-storage-'))
  sandboxes.push(home)
  const userData = join(home, '.agentmux', 'desktop')
  mkdirSync(userData, { recursive: true })
  const put = (name: string, data: Buffer | string = Buffer.alloc(4096, 1)) => {
    const path = join(home, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
    return path
  }
  return { home, userData, put, scan: () => scanStorage({ home, userData }, () => {}) }
}
afterEach(() => { for (const path of sandboxes.splice(0)) rmSync(path, { recursive: true, force: true }) })

it('attributes a nested profile and hard links once with current data before history, without following links', () => {
  const { home, userData, put, scan } = fixture()
  const db = put('.agentmux/desktop/agent-sessions.sqlite', Buffer.alloc(8192, 17))
  put('.agentmux/desktop/agent-sessions.sqlite.cold/segment')
  put('.agentmux/state/test/ctxmux/replay/part')
  put('.agentmux/state/test/ctxmux/hooks/hook-runtime/agent')
  put('.agentmux/state/test/ctxmux-cold-1/state')
  put('.local/share/agentmux-private/data')
  const secret = put('unrelated/private-project-name')
  symlinkSync(home, join(userData, 'loop'))
  symlinkSync(secret, join(userData, 'file'))
  mkdirSync(join(home, '.agentmux/backups'))
  linkSync(db, join(home, '.agentmux/backups', 'db'))
  const result = scan()
  expect(result.complete).toBe(true)
  expect(result.files).toBe(7)
  expect(result.logicalBytes).toBe(9 * 4096)
  expect(result.allocatedBytes - result.sharedBytes).toBe(result.bytes)
  expect(result.groups.map(group => group.id).sort()).toEqual(['backups', 'cold', 'hooks', 'private', 'replay', 'runtimeHistory', 'session'])
  expect(result.groups[0]).toMatchObject({ id: 'session', bytes: statSync(db).blocks * 512 })
  expect(result.groups.at(-1)).toMatchObject({ id: 'backups', bytes: 0, sharedBytes: statSync(db).blocks * 512 })
  expect(JSON.stringify(result)).not.toContain(home)
  expect(JSON.stringify(result)).not.toContain('private-project-name')
})

it('reports invalid or redirected recovery metadata as incomplete and still counts accessible files', () => {
  const { home, userData, put, scan } = fixture()
  put('.agentmux/desktop/agent-sessions.sqlite')
  const manifest = put('.agentmux/desktop/recovery/generations/a.json', '{')
  expect(scan()).toMatchObject({ complete: false, files: 2 })
  rmSync(dirname(manifest), { recursive: true })
  symlinkSync(home, dirname(manifest))
  expect(scan()).toMatchObject({ complete: false, files: 1 })
  rmSync(userData, { recursive: true })
  expect(scan()).toMatchObject({ complete: false, files: 0 })
})

it('uses only eligible external originals as sharing evidence, without charging their lengths', () => {
  const { home, put } = fixture()
  const original = put('.codex/sessions/example', Buffer.alloc(8192, 10))
  const outside = put('project/file')
  const a = 'a'.repeat(64), b = 'b'.repeat(64)
  const manifest = put('.agentmux/desktop/recovery/generations/1.json', JSON.stringify({
    schema: 'agentmux.recovery-generation.v1', sources: [{ id: 'provider.native', members: [
      { target: original, sha256: a }, { target: outside, sha256: b }
    ] }]
  }))
  const objects = join(home, '.agentmux/desktop/recovery/objects')
  mkdirSync(objects)
  linkSync(original, join(objects, a))
  linkSync(outside, join(objects, b))
  const checked: number[] = []
  const result = scanStorage({ home, userData: join(home, '.agentmux/desktop') }, count => checked.push(count))
  expect(checked[0]).toBe(1)
  expect(checked.at(-1)).toBe(4)
  expect(result).toMatchObject({ complete: true, files: 3, logicalBytes: statSync(manifest).size + 12288 })
  expect(result.groups.find(group => group.id === 'nativeRecovery')).toMatchObject({
    files: 2, bytes: statSync(outside).blocks * 512, sharedBytes: statSync(original).blocks * 512
  })
})

it.runIf(process.platform === 'darwin')('maps a real APFS clone and charges a diverged block only once', () => {
  const { userData, put, scan } = fixture()
  const source = put('.agentmux/desktop/agent-sessions.sqlite', Buffer.alloc(512 * 1024, 85))
  const copy = join(userData, 'agent-sessions.sqlite.before-edit')
  execFileSync('/bin/cp', ['-c', source, copy])
  const bytes = statSync(source).blocks * 512
  expect(scan()).toMatchObject({ complete: true, files: 2, allocatedBytes: bytes * 2, bytes, sharedBytes: bytes, fallbackBytes: 0 })
  writeFileSync(copy, Buffer.alloc(4096, 9), { flag: 'r+' })
  const after = scan()
  expect(after.bytes).toBeGreaterThan(bytes)
  expect(after.bytes).toBeLessThan(bytes * 2)
  expect(after.sharedBytes + after.bytes).toBe(after.allocatedBytes)
  expect(after.fallbackBytes).toBe(0)
})

it('streams file progress without transferring paths or a row per file', () => {
  const { home, userData, put } = fixture()
  for (let i = 0; i < 257; i++) put('.agentmux/connectors/release/' + i, '')
  const messages: number[] = []
  let tick = 0
  const time = vi.spyOn(performance, 'now').mockImplementation(() => tick++)
  try {
    const snapshot = scanStorage({ home, userData }, value => messages.push(value))
    expect(snapshot).toMatchObject({ files: 257, complete: true, groups: [{ id: 'connectors', files: 257 }] })
    expect(messages).toEqual([1, 251, 257])
  } finally { time.mockRestore() }
})

it('never touches the default product or original roots for a custom profile', () => {
  const { home, userData, put } = fixture()
  put('.agentmux/connectors/private')
  put('.local/share/agentmux-private/work')
  const original = put('.codex/sessions/example')
  const hash = 'a'.repeat(64)
  put('.agentmux/desktop/recovery/generations/1.json', JSON.stringify({
    schema: 'agentmux.recovery-generation.v1', sources: [{ id: 'provider.native', members: [{ target: original, sha256: hash }] }]
  }))
  mkdirSync(join(userData, 'recovery/objects'))
  linkSync(original, join(userData, 'recovery/objects', hash))
  const result = scanStorage({ userData }, () => {})
  expect(result).toMatchObject({ complete: true, files: 2, sharedBytes: 0 })
  expect(result.groups.map(group => group.id).sort()).toEqual(['nativeRecovery', 'recovery'])
  expect(JSON.stringify(result)).not.toContain(home)
})

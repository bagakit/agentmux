import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AGENTMUX_CLI_COMMANDS } from '../src/agentmux-cli-commands.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { AgentMuxError } from '../src/errors.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

let root: string
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), 'sd-')) })
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }) })
const run = (args: readonly string[], input = '') => runCompiledObjectCli(args, objectCliEnvironment(root), input)
const commands = AGENTMUX_CLI_COMMANDS.filter(command => command.method.startsWith('schedule.'))

describe('compiled schedule discovery and invocation', () => {
  it('prints one usable syntax with parser-accurate inputs in every discovery surface', async () => {
    expect(commands).toHaveLength(15)
    const [catalog, brief, surface] = await Promise.all([run(['--help']), run(['schedule', '--help']), run(['--help', '--full', 'schedule'])])
    expect(brief.code, brief.stderr).toBe(0)
    expect(brief.stdout).toContain('amux --help --full schedule')
    expect(brief.stdout).toContain('amux schedule result')
    expect(catalog.code, catalog.stderr).toBe(0)
    expect(catalog.stdout.split('\n').map(line => line.trim())).toContain('amux schedule')
    expect(surface.code, surface.stderr).toBe(0)
    expect(surface.stdout.split('\n').map(line => line.trim())).toContain('amux schedule result')
    const resultSurface = await run(['--help', '--full', 'schedule', 'result'])
    expect(resultSurface.code, resultSurface.stderr).toBe(0)
    const occurrence = await run(['--help', '--full', 'schedule', 'occurrence'])
    expect(occurrence.code, occurrence.stderr).toBe(0)
    for (const command of commands) {
      let acceptsEmpty = false
      try { await command.parse([]); acceptsEmpty = true } catch (error) {
        expect(error).toMatchObject({ code: 'INVALID_CLI_ARGUMENT' })
      }
      const syntax = 'amux ' + command.method.replaceAll('.', ' ') +
        (command.method === 'schedule.catalog' ? '' : command.method === 'schedule.list'
          ? ' [--self | --data <FILE|->]' : command.method === 'schedule.create' ? ' --data <FILE|-> [--display-title <TITLE>]'
          : command.method === 'schedule.update' ? ' --data <FILE|-> [--scope single|future|all]' : acceptsEmpty ? ' [--data <FILE|->]' : ' --data <FILE|->')
      const parent = command.method.startsWith('schedule.result.') ? resultSurface : command.method.startsWith('schedule.occurrence.') ? occurrence : surface
      const lines = parent.stdout.split('\n').map(line => line.trim())
      const prefix = 'amux ' + command.method.replaceAll('.', ' ')
      expect(lines.filter(line => line === prefix || line.startsWith(prefix + ' '))).toEqual([syntax])
      const leaf = await run([...command.method.split('.'), '--help'])
      expect(leaf.code, leaf.stderr).toBe(0)
      expect(leaf.stdout.split('\n').find(line => line.startsWith('Usage: '))).toBe('Usage: ' + syntax)
      expect(leaf.stdout).toContain(command.details)
      if (command.method === 'schedule.create') {
        expect(leaf.stdout).toContain('displayTitle')
        expect(leaf.stdout).toContain('public')
      }
      if (['schedule.catalog', 'schedule.list', 'schedule.inspect', 'schedule.history'].includes(command.method))
        expect(leaf.stdout).not.toContain('Mutations require')
      if (command.method === 'schedule.history') {
        expect(leaf.stdout).toContain('Internal Mote Threads and direct Session inputs use recorded-inputs')
        expect(leaf.stdout).toContain('Published Mote assignments use recorded-publications')
      }
    }
    const guide = await run(['schedule', '--skill'])
    expect(guide.code, guide.stderr).toBe(0)
    expect(guide.stdout).toContain('The scheduler owns schedule identity')
    expect(guide.stdout).toContain('amux schedule list --self')
    expect(guide.stdout).toContain('amux schedule timeline')
    expect(guide.stdout).toContain('--display-title')
    expect(guide.stdout).toContain('displayTitle')
    expect(guide.stdout).toContain('action and subject')
    expect(guide.stdout).toContain('Never derive a title from the private prompt')
    expect(guide.stdout).toContain('amux schedule --help')
    expect(guide.stdout).toContain('recorded-publications')
    expect(guide.stdout).toContain('threadId')
    // Help is available offline and does not create state or start a service.
    expect(await readdir(root)).toEqual([])
  }, 30_000)

  it('rejects missing required data before contacting an owner', async () => {
    const required = commands.filter(command => !['schedule.list', 'schedule.catalog', 'schedule.timeline'].includes(command.method))
    expect(required).toHaveLength(12)
    for (const command of required) {
      const result = await run(command.method.split('.'))
      expect(result.code).toBe(1)
      expect(JSON.parse(result.stderr)).toMatchObject({ ok: false, error: { code: 'INVALID_CLI_ARGUMENT' } })
    }
    expect(await readdir(root)).toEqual([])
  }, 30_000)

  it('keeps self and explicit selectors mutually exclusive before contacting an owner', async () => {
    const flag = await run(['schedule', 'list', '--self', '--data', '-'], '{}')
    const json = await run(['schedule', 'list', '--data', '-'], JSON.stringify({ self: true, scope: { hostId: 'local', workspacePath: '/exact/workspace' } }))
    expect(JSON.parse(flag.stderr)).toMatchObject({ ok: false, error: { code: 'INVALID_CLI_ARGUMENT' } })
    expect(JSON.parse(json.stderr)).toMatchObject({ ok: false, error: { code: 'INVALID_CONTROL_REQUEST' } })
    expect(await readdir(root)).toEqual([])
  })

  it('rejects invalid relative timing through the actual CLI before contacting an owner', async () => {
    const target = { hostId: 'local', agentSessionId: 'original', providerId: 'generic', workspacePath: new URL('private/original', new URL('/', import.meta.url)).pathname }
    for (const timing of [{ afterMs: 0 }, { afterMs: -1 }, { afterMs: 1.5 }, { afterMs: Number.MAX_SAFE_INTEGER + 1 }, { afterMs: 90000, calendar: {} }, { afterMs: 90000, checkIn: {} }]) {
      const result = await run(['schedule', 'create', '--data', '-'], JSON.stringify({ target, prompt: 'original work', operationId: 'invalid-original', ...timing }))
      expect(result.code).toBe(1)
      expect(JSON.parse(result.stderr)).toMatchObject({ ok: false, error: { code: 'INVALID_CONTROL_REQUEST' } })
    }
    expect(await readdir(root)).toEqual([])
  })

  it('accepts a public title once and keeps the original private prompt separate at the RPC boundary', async () => {
    const owner = new AgentMuxControlServer({ socketPath: join(root, 'title.sock'), schedules: {
      call: async () => { throw new AgentMuxError('Stop at the private owner.', 'CONTROL_UNAVAILABLE') }
    } })
    const calls = vi.spyOn(AgentMuxRpcService.prototype, 'call')
    try {
      await owner.start()
      const base = ['--endpoint', 'unix:' + owner.path, 'schedule', 'create']
      const target = { hostId: 'local', agentSessionId: 'original', providerId: 'generic', workspacePath: root }
      const request = { target, prompt: 'Private input for the exact Agent.', afterMs: 60000, operationId: 'by-flag' }
      const title = '🪐'.repeat(80)
      const flag = await run([...base, '--display-title', '  ' + title + '  ', '--data', '-'], JSON.stringify(request))
      expect(JSON.parse(flag.stderr)).toMatchObject({ error: { code: 'CONTROL_UNAVAILABLE' } })
      const json = { ...request, operationId: 'by-json', displayTitle: '每周复盘' }
      const direct = await run([...base, '--data', '-'], JSON.stringify(json))
      expect(JSON.parse(direct.stderr)).toMatchObject({ error: { code: 'CONTROL_UNAVAILABLE' } })
      expect(calls.mock.calls.map(([method, input]) => [method, input])).toEqual([
        ['schedule.create', { ...request, displayTitle: title }], ['schedule.create', json]
      ])
      const duplicate = await run([...base, '--data', '-', '--display-title=Other'], JSON.stringify(json))
      expect(JSON.parse(duplicate.stderr)).toMatchObject({ error: { code: 'INVALID_CLI_ARGUMENT' } })
      for (const invalid of ['  ', 'two\nlines', title + 'x']) {
        const rejected = await run([...base, '--data', '-', '--display-title', invalid], JSON.stringify(request))
        expect(JSON.parse(rejected.stderr)).toMatchObject({ error: { code: 'INVALID_CONTROL_REQUEST' } })
      }
      expect(calls).toHaveBeenCalledTimes(2)
    } finally { calls.mockRestore(); await owner.stop() }
  })

  it('continues the exact bounded arrangement list through the compiled CLI', async () => {
    const target = { hostId: 'local', agentSessionId: 'original', providerId: 'generic', workspacePath: new URL('private/original', new URL('/', import.meta.url)).pathname }
    const cursor = 'a'.repeat(64) + ':0:1'
    const request = (position?: string) => ({ target, limit: 1, ...(position ? { cursor: position } : {}) })
    const observed = vi.fn()
    const owner = new AgentMuxControlServer({ socketPath: join(root, 'schedule-pagination.sock'), schedules: {
      call: async (method, input) => {
        observed(method, input)
        const page = input as import('../src/public-rpc-schedules.js').ScheduleParamsMap['schedule.list']
        const id = page.cursor ? 'second-original' : 'first-original'
        return { executionScope: 'connected-host', schedules: [{ ...target, loopId: id, intervalMs: 60_000, everyMs: 60_000,
          nextCheckAt: 60_000, status: 'active', prompt: 'Original input', revision: 1, futureIntentId: id, creationOperationId: id }],
          ...(page.cursor ? {} : { nextCursor: cursor }) } as never
      }
    } })
    try {
      await owner.start()
      const args = ['--endpoint', `unix:${owner.path}`, 'schedule', 'list', '--data', '-']
      const first = await run(args, JSON.stringify(request()))
      expect(first.code, first.stderr).toBe(0)
      const result = JSON.parse(first.stdout).result
      expect(result).toMatchObject({ schedules: [{ loopId: 'first-original' }], nextCursor: cursor })
      const next = await run(args, JSON.stringify(request(result.nextCursor)))
      expect(next.code, next.stderr).toBe(0)
      expect(JSON.parse(next.stdout).result).toMatchObject({ schedules: [{ loopId: 'second-original' }] })
      expect(JSON.parse(next.stdout).result).not.toHaveProperty('nextCursor')
      expect(observed.mock.calls).toEqual([['schedule.list', request()], ['schedule.list', request(cursor)]])
    } finally { await owner.stop() }
  })

  it('sends an explicit single before the Host parser can apply its own default', async () => {
    const owner = new AgentMuxControlServer({ socketPath: join(root, 'schedule-default.sock'), schedules: {
      call: async () => { throw new AgentMuxError('Probe ends at the owner.', 'CONTROL_UNAVAILABLE') }
    } })
    await owner.start()
    const calls = vi.spyOn(AgentMuxRpcService.prototype, 'call')
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: owner.path } })
    try {
      const request = { scheduleId: 'series', expectedRevision: 1, operationId: 'edit-next', prompt: 'Once' }
      await expect(rpc.call('schedule.update', request)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
      expect(calls).toHaveBeenCalledWith('schedule.update', { ...request, scope: 'single' }, expect.anything())
      expect(request).not.toHaveProperty('scope')
      const cli = await run(['--endpoint', 'unix:' + owner.path, 'schedule', 'update', '--data', '-'], JSON.stringify(request))
      expect(JSON.parse(cli.stderr)).toMatchObject({ error: { code: 'CONTROL_UNAVAILABLE' } })
      expect(calls).toHaveBeenNthCalledWith(2, 'schedule.update', { ...request, scope: 'single' }, expect.anything())
      const future = { ...request, operationId: 'edit-future' }
      const scoped = await run(['--endpoint', 'unix:' + owner.path, 'schedule', 'update', '--data', '-', '--scope=future'], JSON.stringify(future))
      expect(JSON.parse(scoped.stderr)).toMatchObject({ error: { code: 'CONTROL_UNAVAILABLE' } })
      expect(calls).toHaveBeenNthCalledWith(3, 'schedule.update', { ...future, scope: 'future' }, expect.anything())
    } finally { calls.mockRestore(); await rpc.dispose(); await owner.stop() }
  })

  it('uses the original dispatcher for listed syntax and preserves unavailable owner detail', async () => {
    const detail = 'Saved arrangements remain available; this private reader is unavailable.'
    const owner = new AgentMuxControlServer({ socketPath: join(root, 'schedule.sock'), schedules: {
      call: async () => { throw new AgentMuxError('Arrangement observation is unavailable.', 'CONTROL_UNAVAILABLE', detail) }
    } })
    const calls = vi.spyOn(AgentMuxRpcService.prototype, 'call')
    try {
      await owner.start()
      const endpoint = ['--endpoint', `unix:${owner.path}`]
      const list = await run([...endpoint, 'schedule', 'list'])
      expect(list.code).toBe(1)
      expect(JSON.parse(list.stderr)).toMatchObject({ ok: false, operation: 'schedule.list',
        error: { code: 'CONTROL_UNAVAILABLE', detail } })
      expect(calls).toHaveBeenNthCalledWith(1, 'schedule.list', {},
        expect.objectContaining({ transport: 'unix', principal: expect.objectContaining({ kind: 'user' }) }))
      const params = { scheduleId: 'literal --help arrangement' }
      const inspect = await run([...endpoint, 'schedule', 'inspect', '--data', '-'], JSON.stringify(params))
      expect(inspect.code).toBe(1)
      expect(JSON.parse(inspect.stderr)).toMatchObject({ ok: false, operation: 'schedule.inspect',
        error: { code: 'CONTROL_UNAVAILABLE', detail } })
      expect(calls).toHaveBeenNthCalledWith(2, 'schedule.inspect', params,
        expect.objectContaining({ transport: 'unix', principal: expect.objectContaining({ kind: 'user' }) }))
      const timer = { target: { hostId: 'local', agentSessionId: 'original', providerId: 'generic', workspacePath: new URL('private/original', new URL('/', import.meta.url)).pathname }, afterMs: 90000, prompt: 'same original work', operationId: 'same-timer' }
      const create = await run([...endpoint, 'schedule', 'create', '--data', '-'], JSON.stringify(timer))
      expect(create.code).toBe(1)
      expect(JSON.parse(create.stderr)).toMatchObject({ ok: false, operation: 'schedule.create', error: { code: 'CONTROL_UNAVAILABLE', detail } })
      expect(calls).toHaveBeenNthCalledWith(3, 'schedule.create', timer, expect.objectContaining({ transport: 'unix', principal: expect.objectContaining({ kind: 'user' }) }))
      expect(calls).toHaveBeenCalledTimes(3)
    } finally { calls.mockRestore(); await owner.stop() }
  })
})

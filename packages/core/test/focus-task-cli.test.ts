import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { parseFocusTaskReference, parseFocusParams, type AgentMuxFocusTaskReference } from '../src/focus-control.js'
import { focusTaskReadInputs, focusReadCommand, focusTaskHandoffNote, parseFocusHandoffNote, focusReferenceReadCommand } from '../src/focus-task-guidance.js'
import { agentMuxModuleSkill, agentMuxCliModuleCatalog } from '../src/agentmux-cli-module-skills.js'
import { composeAgentLaunchPrompt, composeAgentPrompt } from '../src/agent-outbound-message.js'
import { parseAgentMuxMessagePrefix } from '../src/agent-message-render.js'
import { ObjectCliProbe, type CliProbeRequest } from './helpers/object-cli-rpc.js'

const scope = { kind: 'project' as const, hostId: 'original-host', projectSpaceId: 'original-project' }
const member = (contextId: string) => ({ hostId: scope.hostId, contextId })
const task: AgentMuxFocusTaskReference = { scope, selection: { kind: 'members', references: [member('context-original')] } }
const page = { schemaVersion: 1, source: { clientId: 'original-client', rendererId: 'original-renderer', documentGeneration: 1 },
  readAt: 1, status: 'observed', items: [], nextCursor: null,
  coverage: { complete: true, total: 0, selected: 0, returned: 0, sourceStatuses: [] }, issues: [] }
let reply: ((request: CliProbeRequest) => unknown) | undefined
const probe = new ObjectCliProbe(request => {
  if (reply) return reply(request)
  if (request.method === 'focus.ls') return { ...page, items: [{ scope, name: 'Original project', identityStatus: 'confirmed', memberCount: 1 }],
    coverage: { ...page.coverage, total: 1, selected: 1, returned: 1 } }
  if (request.method === 'focus.read') return { ...page, scope: request.params.scope, selection: request.params.selection, status: 'unconfirmed',
    issues: [{ code: 'MEMBER_UNCONFIRMED', message: 'Original selected member is not currently observed.' }] }
  throw Error('Unexpected public method ' + request.method)
})
let root = '', executable = ''
const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'"
beforeAll(async () => {
  await probe.start(); root = await mkdtemp(join(tmpdir(), 'focus-cli-')); executable = join(root, 'original cli')
  await writeFile(executable, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(process.env.AGENTMUX_FOCUS_TEST_CLI!)} --endpoint ${quote('unix:' + probe.socketPath)} "$@"\n`, { mode: 0o700 })
})
afterAll(async () => { await probe.stop(); if (root) await rm(root, { recursive: true, force: true }) })
function run(args: string[], input = '', shell = false) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(shell ? '/bin/sh' : process.execPath, shell ? ['-c', args[0]!] : [process.env.AGENTMUX_FOCUS_TEST_CLI!, '--endpoint', 'unix:' + probe.socketPath, ...args],
      { env: probe.environment({ AGENTMUX_CLI: executable }), stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    const timer = setTimeout(() => { child.kill(); reject(Error('Private Focus CLI exceeded its test deadline')) }, 15000)
    child.stdout.setEncoding('utf8').on('data', data => { stdout += data }); child.stderr.setEncoding('utf8').on('data', data => { stderr += data })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }) }); child.stdin.on('error', () => {}); child.stdin.end(input)
  })
}

it('keeps every logical reference in exact bounded reads without collapsing Hosts or mutating the task', () => {
  const input: AgentMuxFocusTaskReference = { scope, selection: { kind: 'members', references: [
    ...Array.from({ length: 600 }, (_, i) => member('context-' + i)), member('context-1'), { hostId: 'other-host', contextId: 'context-1' }
  ] } }
  const before = structuredClone(input), normalized = parseFocusTaskReference(input), reads = focusTaskReadInputs(input)
  expect(reads.map(read => read.selection.kind === 'members' ? read.selection.references.length : -1)).toEqual([256, 256, 89])
  expect(reads.flatMap(read => read.selection.kind === 'members' ? read.selection.references : [])).toEqual(normalized.selection.kind === 'members' ? normalized.selection.references : [])
  expect(reads.every(read => JSON.stringify(read.scope) === JSON.stringify(scope))).toBe(true); expect(input).toEqual(before)
  expect(() => parseFocusParams('focus.read', input)).toThrowError(/at most 256/)
})

it('keeps an explicit empty cohort distinct from all and never guesses an unconfirmed Collection identity', () => {
  const collection = { kind: 'collection' as const, hostId: 'original-host', categorySpaceIds: [] }
  expect(focusTaskReadInputs({ scope: collection, selection: { kind: 'members', references: [] } })).toEqual([{ scope: collection, selection: { kind: 'members', references: [] } }])
  expect(focusTaskReadInputs({ scope, selection: { kind: 'all' } })).toEqual([{ scope, selection: { kind: 'all' } }])
})

it('formats hostile reference data as exact stdin for the real CLI without shell interpretation', async () => {
  const input = { scope: { ...scope, projectSpaceId: "project'$(printf INJECTED)\n`printf LOST`" },
    selection: { kind: 'members' as const, references: [member('context" $HOME \\ ; | end')] }, limit: 1, cursor: "cursor'$(printf WRONG)" }
  const before = probe.requests.length, result = await run([focusReadCommand(input)], '', true)
  expect(result.code, result.stderr).toBe(0)
  expect(probe.requests.slice(before)).toHaveLength(1)
  expect(probe.requests.at(-1)?.params).toEqual(parseFocusParams('focus.read', input))
  expect(JSON.parse(result.stdout).result.selection).toEqual(input.selection)
})

it('delivers the complete selection once alongside the untouched task in both Core composers', () => {
  const input = { scope, selection: { kind: 'members' as const, references: Array.from({ length: 257 }, (_, i) => member('reference-' + i)) } }
  const note = focusTaskHandoffNote(input)
  const body = '整理这组工作。\n  <amux>例子</amux>'
  const focusPrefix = '<amux:ref kind="focus-selection" read-via="focus read --ref -">'
  expect(note.startsWith(focusPrefix)).toBe(true)
  expect(note).toContain(scope.projectSpaceId)
  expect(note).toContain('original-host/reference-0、original-host/reference-1')
  const members = note.split('\n')[2]!.split('：')[1]!.split('、')
  expect(new Set(members)).toEqual(new Set(input.selection.references.map(({ hostId, contextId }) => `${hostId}/${contextId}`)))
  expect(note).not.toMatch(/<amux>|contextId|printf|cardFacts/)
  for (const message of [
    composeAgentPrompt(body, note),
    composeAgentLaunchPrompt(body, true, ['Project guidance.', note].join('\n\n'), [{ text: 'Additional context.', omittedText: 'Read more.' }])
  ]) {
    expect(message.text.split(focusPrefix)).toHaveLength(2)
    expect(message.text.endsWith(note + '\n\n' + body)).toBe(true)
    const reading = parseAgentMuxMessagePrefix(message.text)
    expect(reading?.declaredContexts?.at(-1)?.raw).toBe(note)
    expect(reading?.body).toBe('\n\n' + body)
  }
  expect(() => focusTaskHandoffNote({ ...task, cards: [] } as AgentMuxFocusTaskReference)).toThrow()
})

it('discovers the registered Focus module through actual CLI directory, local skill and leaf help without RPC', async () => {
  const before = probe.requests.length
  const directory = await run(['--skill']), skill = await run(['focus', '--skill']), help = await run(['focus', 'read', '--help'])
  for (const output of [directory, skill, help]) expect(output.code, output.stderr).toBe(0)
  expect(directory.stdout).toContain('amux focus --skill'); expect(skill.stdout.trim()).toBe(agentMuxModuleSkill('focus')!.trim())
  expect(skill.stdout).toContain('amux focus read --ref -'); expect(skill.stdout).toContain('amux agent context --host HOST --session SID')
  expect(help.stdout).toContain('scope'); expect(help.stdout).toContain('members'); expect(help.stdout).toContain('items[].pinned'); expect(help.stdout).toContain('Module guide (local, read-only): amux focus --skill')
  expect(agentMuxCliModuleCatalog().find(entry => entry.root === 'focus')?.summary).toBe('Find Agent references and read current Focus groups and members')
  expect(probe.requests).toHaveLength(before)
})

it('routes actual list flags and exact read file/stdin to the original public methods', async () => {
  const before = probe.requests.length, path = join(root, 'exact-read.json')
  await writeFile(path, JSON.stringify(task))
  for (const output of [await run(['focus', 'ls', '--limit', '1', '--cursor', 'original-cursor']),
    await run(['focus', 'read', '--input', path]), await run(['focus', 'read', '--input', '-'], JSON.stringify(task))]) {
    expect(output.code, output.stderr).toBe(0); expect(JSON.parse(output.stdout).ok).toBe(true)
  }
  expect(probe.requests.slice(before).map(({ method, params }) => ({ method, params }))).toEqual([
    { method: 'focus.ls', params: { limit: 1, cursor: 'original-cursor' } },
    { method: 'focus.read', params: task }, { method: 'focus.read', params: task }
  ])
})

it('rejects malformed scopes, forged card facts and oversized individual reads before any RPC', async () => {
  const before = probe.requests.length
  const invalid = [{ ...task, scope: { kind: 'project', hostId: 'original-host' } }, { ...task, facts: [] },
    { ...task, selection: { kind: 'members', references: Array.from({ length: 257 }, (_, i) => member('member-' + i)) } }]
  for (const input of invalid) {
    const result = await run(['focus', 'read', '--input', '-'], JSON.stringify(input))
    expect(result.code).toBe(1); expect(JSON.parse(result.stderr).ok).toBe(false)
  }
  expect(probe.requests).toHaveLength(before)
})

it('returns original unconfirmed read coverage and issues without inventing a healthy Agent control reference', async () => {
  const result = await run(['focus', 'read', '--input', '-'], JSON.stringify(task))
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).result).toMatchObject({ status: 'unconfirmed', ...task, items: [],
    coverage: { complete: true, returned: 0 }, issues: [{ code: 'MEMBER_UNCONFIRMED' }] })
})

it('the CLI preserves saved Pin and unknown for exact selected members', async () => {
  const input = { scope, selection: { kind: 'members' as const, references: ['pinned', 'unconfirmed', 'unpinned'].map(member) } }
  const observations = input.selection.references.map(reference => ({ reference,
    availability: reference.contextId === 'unconfirmed' ? 'unconfirmed' : 'observed', name: null, kind: 'agent',
    state: null, agent: null, excerpt: null, locations: { status: 'unconfirmed', occurrences: [] },
    ...(reference.contextId !== 'unconfirmed' ? { pinned: reference.contextId === 'pinned' } : {}) }))
  reply = request => ({ ...page, scope: request.params.scope, selection: request.params.selection, status: 'unconfirmed', items: observations,
    coverage: { ...page.coverage, complete: false, total: 2, selected: 3, returned: 3 } })
  try {
    const result = await run(['focus', 'read', '--ref', '-'], focusTaskHandoffNote(input))
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).result.items).toEqual(observations)
  } finally { reply = undefined }
})

it('reads precisely one reference, including frozen declarations and literal category or separator IDs', async () => {
  const category = { kind: 'collection' as const, hostId: 'remote：（x）', categorySpaceIds: ['未确认'] }
  const selected = { kind: 'members' as const, references: [member("same/%、\n'&lt;"), { hostId: 'other', contextId: 'same' }] }
  for (const group of [scope, category, { ...category, categorySpaceIds: [] }]) {
    for (const selection of [selected, { kind: 'all' as const }, { kind: 'members' as const, references: [] }]) {
      const input = parseFocusTaskReference({ scope: group, selection })
      expect(parseFocusHandoffNote(focusTaskHandoffNote(input))).toEqual(input)
    }
  }
  const shared = { scope: { ...category, categorySpaceIds: ['A', 'B'] }, selection: selected }
  const current = focusTaskHandoffNote(shared)
  expect(current).toContain('话题所属项目 Space ID：A、B')
  const frozen = current.replace('话题所属项目 Space ID：', 'Collection 类别 Space ID：')
  for (const note of [current, frozen, frozen.replace('read --ref -', 'read --help')]) {
    const result = await run(['focus', 'read', '--ref', '-'], note)
    expect(result.code, result.stderr).toBe(0)
    expect(probe.requests.at(-1)?.params).toMatchObject(parseFocusTaskReference(shared))
  }
  const original = focusTaskHandoffNote({ scope, selection: selected })
  const legacy = original.replace('read --ref -', 'read --help')
  const path = join(root, 'frozen reference.txt')
  await writeFile(path, legacy.replaceAll('\n', '\r\n') + '\r\n')
  const before = probe.requests.length
  for (const result of [await run(['focus', 'read', '--ref', path]), await run([focusReferenceReadCommand({ scope, selection: selected })], '', true)]) {
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).result.selection).toEqual(parseFocusTaskReference({ scope, selection: selected }).selection)
  }
  const after = probe.requests.length
  expect(after - before).toBe(2)
  const ambiguous = focusTaskHandoffNote({ scope: { ...category, categorySpaceIds: [] }, selection: selected }).replace('read --ref -', 'read --help')
  for (const invalid of [ambiguous, ambiguous.replace('话题所属项目 Space ID：', 'Collection 类别 Space ID：'), original.replace('focus-selection', 'agent-context'), original + '\n\nsecond task', original.replace('%2F', '%xx')]) {
    const result = await run(['focus', 'read', '--ref', '-'], invalid)
    expect(result.code).toBe(1)
  }
  expect((await run(['focus', 'read', '--input', '-', '--ref', '-'], original)).code).toBe(1)
  expect(probe.requests).toHaveLength(after)
})

function observedPage(request: CliProbeRequest) {
  const input = parseFocusParams('focus.read', request.params)
  const references = input.selection.kind === 'members' ? input.selection.references : [member('all-1'), member('all-2')]
  const offset = Number(input.cursor ?? 0)
  const slice = references.slice(offset, offset + input.limit!)
  const next = offset + slice.length
  const nextCursor = next < references.length ? String(next) : null
  return { ...page, scope: input.scope, selection: input.selection, nextCursor,
    coverage: { ...page.coverage, total: input.scope.kind === 'selection' ? references.length : 260,
      selected: references.length, returned: slice.length, complete: nextCursor === null },
    items: slice.map(reference => ({ reference, availability: 'observed', name: reference.contextId, kind: 'agent', state: null,
      agent: { hostId: reference.hostId, agentSessionId: 'session-' + reference.contextId, run: { runId: 'original-run' } },
      locations: { status: 'unconfirmed', occurrences: [] }, excerpt: null })) }
}

it('reads a cross-group selection through the compiled CLI without widening or merging same-ID Hosts', async () => {
  const reference = { scope: { kind: 'selection' as const }, selection: { kind: 'members' as const, references: [
    ...Array.from({ length: 256 }, (_, index) => member(String(index))), { hostId: 'other-host', contextId: '0' }
  ] } }
  reply = observedPage
  try {
    const before = probe.requests.length
    const result = await run(['focus', 'read', '--ref', '-'], focusTaskHandoffNote(reference))
    expect(result.code, result.stderr).toBe(0)
    const observation = JSON.parse(result.stdout).result
    expect(observation).toMatchObject({ scope: reference.scope, status: 'observed',
      coverage: { complete: true, total: 257, selected: 257, returned: 257, batches: 2 } })
    const selection = parseFocusTaskReference(reference).selection
    expect(observation.items.map((item: { reference: unknown }) => item.reference)).toEqual(selection.kind === 'members' ? selection.references : [])
    expect(probe.requests.slice(before).map(request => request.params.scope)).toEqual(Array.from({ length: 4 }, () => reference.scope))
    for (const input of [{ scope: reference.scope, selection: { kind: 'all' } }, { ...reference, scope: { ...reference.scope, hostId: 'local' } }]) {
      const invalid = await run(['focus', 'read', '--input', '-'], JSON.stringify(input))
      expect(invalid.code).toBe(1)
    }
    expect(probe.requests).toHaveLength(before + 4)
  } finally { reply = undefined }
})

it('follows each batch cursor and returns the entire selected cohort with canonical Agent identities', async () => {
  reply = observedPage
  try {
    for (const selection of [{ kind: 'members' as const, references: Array.from({ length: 260 }, (_, i) => member(String(i))) },
      { kind: 'members' as const, references: [] }, { kind: 'all' as const }]) {
      const before = probe.requests.length
      const result = await run(['focus', 'read', '--ref', '-'], focusTaskHandoffNote(parseFocusTaskReference({ scope, selection })))
      expect(result.code, result.stderr).toBe(0)
      const observation = JSON.parse(result.stdout).result
      const size = selection.kind === 'all' ? 2 : selection.references.length
      expect(observation.coverage).toMatchObject({ complete: true, selected: size, returned: size, pages: size === 260 ? 4 : 1 })
      expect(observation.items).toHaveLength(size)
      if (size) expect(observation.items[0].agent.agentSessionId).toBe('session-' + observation.items[0].reference.contextId)
      const reads = probe.requests.slice(before).map(r => parseFocusParams('focus.read', r.params))
      if (size === 260) expect(reads.map(r => r.cursor)).toEqual([undefined, '100', '200', undefined])
      expect(reads[0]!.selection.kind).toBe(selection.kind)
    }
    const group = await run(['focus', 'read', '--group', '-'], JSON.stringify(scope))
    expect(group.code, group.stderr).toBe(0)
    expect(JSON.parse(group.stdout).result).toMatchObject({ scope, selection: { kind: 'all' }, coverage: { complete: true, returned: 2 } })
  } finally { reply = undefined }
})

it('retains earlier evidence and reports incomplete coverage on missing sources, changed membership, source rollover or interrupted reads', async () => {
  const input = focusTaskHandoffNote({ scope, selection: { kind: 'members', references: Array.from({ length: 101 }, (_, i) => member(String(i))) } })
  for (const failure of ['unconfirmed', 'changed', 'source', 'transport', 'duplicate']) {
    reply = request => {
      const value = observedPage(request)
      if (!request.params.cursor && failure === 'unconfirmed') return { ...value, status: 'unconfirmed',
        coverage: { ...value.coverage, sourceStatuses: [{ source: 'mounted', status: 'unavailable' }] } }
      if (!request.params.cursor || failure === 'unconfirmed') return value
      if (failure === 'changed') return { ...value, status: 'changed', items: [], coverage: { ...value.coverage, returned: 0, complete: false },
        issues: [{ code: 'FOCUS_CONTINUATION_CHANGED', message: 'Membership changed.' }] }
      if (failure === 'source') return { ...value, source: { ...value.source, documentGeneration: 2 } }
      if (failure === 'duplicate') return observedPage({ ...request, params: { ...request.params, cursor: '0' } })
      throw Object.assign(Error('Read interrupted'), { code: 'CONTROL_TIMEOUT' })
    }
    try {
      const result = await run(['focus', 'read', '--ref', '-'], input)
      expect(result.code).toBe(['unconfirmed', 'changed'].includes(failure) ? 0 : 1)
      const observation = JSON.parse(result.stdout).result
      expect(observation.coverage.complete).toBe(false)
      expect(observation.items.length).toBe(failure === 'unconfirmed' ? 101 : 100)
      if (failure === 'unconfirmed') expect(observation.coverage.sourceStatuses).toContainEqual({ source: 'mounted', status: 'unavailable' })
      else expect(observation.issues.length).toBeGreaterThan(0)
    } finally { reply = undefined }
  }
})

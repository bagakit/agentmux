import { afterEach, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '../src/process-runner.js'
import { prepareCodexManagedLaunch } from '../src/providers/codex-native-input.js'
import { codexLaunchCli } from './helpers/codex-launch-cli.js'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

// Keep the executable and its label unchanged. A launcher can select a different
// backend for each project or environment, even between consecutive launches.
async function launcher() {
  const root = await mkdtemp(join(tmpdir(), 'protocol-'))
  roots.push(root)
  const command = join(root, 'launcher')
  const filename = 'codex_app_server_protocol.v2.schemas.json'
  await writeFile(command, codexLaunchCli(), { mode: 0o700 })
  const generated = await runProcess(command, ['app-server', 'generate-json-schema', '--out', root])
  expect(generated.exitCode).toBe(0)
  const schema = JSON.parse(await readFile(join(root, filename), 'utf8'))
  await writeFile(command, `#!/bin/sh
echo "$1" >> calls
case "$1" in
  --version) echo "codex-cli 1.0.0" ;;
  --remote) exit 0 ;;
  app-server)
    for directory in "$@"; do :; done
    cp "$DECLARATION" "$directory/${filename}" ;;
  *) exit 2 ;;
esac
`)
  const declare = (document: unknown, cwd = root, file = 'protocol') => writeFile(join(cwd, file), JSON.stringify(document))
  await declare(schema)
  const launch = (kind: 'create' | 'resume' | 'empty', options: string[] = [], cwd = root, declaration = 'protocol') => {
    const prompt = kind === 'create' ? 'Original request' : undefined
    const args = [...options, ...(kind === 'resume' ? ['resume', '00000000-0000-4000-8000-000000000001'] : prompt ? ['--', prompt] : [])]
    return prepareCodexManagedLaunch({ command, args, env: { DECLARATION: declaration } }, 'original', {
      kind: kind === 'empty' ? 'create' : kind, workspacePath: cwd, invocationArgs: args, ...(prompt && { prompt })
    })
  }
  return { root, schema, declare, launch }
}

const darwin = it.runIf(process.platform === 'darwin')
darwin('opens an empty terminal without running the protocol exporter or the release command', async () => {
  const { root, launch } = await launcher()
  expect((await launch('empty')).nativeActor).toBeUndefined()
  await expect(readFile(join(root, 'calls'))).rejects.toMatchObject({ code: 'ENOENT' })
})

darwin('shares a concurrent export only inside one execution context and discards it after use', async () => {
  const { root, schema, declare, launch } = await launcher()
  const other = join(root, 'other')
  await mkdir(other)
  await declare({}, other)
  await declare({}, root, 'alternate')
  const results = await Promise.all([launch('create'), launch('create'), launch('resume', [], other), launch('create', [], root, 'alternate')])
  expect(results.map(result => Boolean(result.nativeActor))).toEqual([true, true, false, false])
  expect((await readFile(join(root, 'calls'), 'utf8')).split('\n').filter(arg => arg === 'app-server')).toHaveLength(2)
  await declare({})
  expect((await launch('create')).nativeActor).toBeUndefined()
  await declare(schema)
  expect((await launch('create')).nativeActor).toBeDefined()
})

darwin('qualifies the minimal terminal join separately from a configured resume', async () => {
  const { schema, declare, launch } = await launcher()
  const resume = schema.definitions.ThreadResumeParams
  resume.required = ['threadId', 'cwd']
  await declare(schema)
  for (const kind of ['create', 'resume'] as const) expect((await launch(kind)).nativeActor).toBeUndefined()
  resume.required = ['threadId']
  resume.properties.excludeTurns = { type: 'integer' }
  await declare(schema)
  expect((await launch('create')).nativeActor).toBeUndefined()
  resume.properties.excludeTurns = { type: 'boolean' }
  delete resume.properties.cwd
  await declare(schema)
  expect((await launch('create')).nativeActor).toBeDefined()
  expect((await launch('resume')).nativeActor).toBeUndefined()
})

darwin('qualifies only declared output notifications without a separate probe or filtering control events', async () => {
  const { root, schema, declare, launch } = await launcher()
  const defs = schema.definitions
  defs.InitializeCapabilities.properties.optOutNotificationMethods = { type: ['array', 'null'], items: { type: 'string' } }
  defs.ServerNotification = { oneOf: ['item/agentMessage/delta', 'item/commandExecution/outputDelta', 'turn/started',
    'turn/completed', 'thread/settings/updated', 'item/newProtocol'].map(method => ({ properties: { method: { enum: [method] } } })) }
  await declare(schema)
  for (const kind of ['create', 'resume'] as const) {
    const prepared = await launch(kind)
    expect(prepared.nativeActor).toBeDefined()
    expect(JSON.parse(prepared.plan.args.at(-1)!).optOutNotificationMethods)
      .toEqual(['item/agentMessage/delta', 'item/commandExecution/outputDelta'])
  }
  defs.InitializeCapabilities.properties.optOutNotificationMethods.items.type = 'integer'
  await declare(schema)
  const unfiltered = await launch('create')
  expect(unfiltered.nativeActor).toBeDefined()
  expect(JSON.parse(unfiltered.plan.args.at(-1)!)).not.toHaveProperty('optOutNotificationMethods')
  expect((await readFile(join(root, 'calls'), 'utf8')).split('\n').filter(arg => arg === 'app-server')).toHaveLength(3)
})

darwin.each(['create', 'resume'] as const)('only requests timing for a declared open config map on %s', async kind => {
  const { schema, declare, launch } = await launcher()
  const other = kind === 'resume' ? 'create' : 'resume'
  const params = schema.definitions[kind === 'resume' ? 'ThreadResumeParams' : 'ThreadStartParams']
  for (const config of [undefined, { type: 'string' }, { type: 'object', additionalProperties: false }]) {
    if (config) params.properties.config = config
    else delete params.properties.config
    await declare(schema)
    const original = await launch(kind)
    expect(original.nativeActor).toBeDefined()
    expect(JSON.parse(original.plan.args.at(-1)!)).not.toHaveProperty('timing')
    const independent = await launch(other)
    expect(independent.nativeActor).toBeDefined()
    expect(JSON.parse(independent.plan.args.at(-1)!)).toHaveProperty('timing', true)
  }
})

darwin('checks selected settings and treats targeted steer separately from ordinary input', async () => {
  const { schema, declare, launch } = await launcher()
  const defs = schema.definitions
  delete defs.ThreadStartParams.properties.model
  delete defs.TurnSteerParams.properties.clientUserMessageId
  defs.Thread.properties.historyMode = { $ref: '#/definitions/ThreadHistoryMode' }
  await declare(schema)
  const prepared = await launch('create')
  expect(prepared.nativeActor).toBeDefined()
  expect(JSON.parse(prepared.plan.args.at(-1)!)).toMatchObject({ steer: false })
  expect((await launch('create', ['--model', 'selected'])).nativeActor).toBeUndefined()
  expect((await launch('resume', ['--model', 'selected'])).nativeActor).toBeDefined()
  defs.ThreadStartParams.properties.threadSource = { type: 'integer' }
  await declare(schema)
  expect((await launch('create')).nativeActor).toBeUndefined()
})

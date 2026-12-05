import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

it('compiles nested prompt links and rejects missing, parameterized, incomplete and cyclic links before publishing', async () => {
  const root = resolve(import.meta.dirname, '../../..')
  await mkdir(join(root, '.tmp'), { recursive: true })
  const dir = await mkdtemp(join(root, '.tmp/amux-include-'))
  try {
    const core = join(dir, 'core'), official = join(dir, 'official-schedules')
    for (const folder of ['scripts', 'protocols', 'src/generated']) await mkdir(join(core, folder), { recursive: true })
    await mkdir(official)
    const script = 'scripts/generate-amux-protocols.mjs'
    for (const path of [script, 'scripts/guide-sources.mjs', 'src/agentmux-cli-guide-commands.ts', 'guides']) {
      await cp(join(root, 'packages/core', path), join(core, path), { recursive: true })
    }
    await writeFile(join(official, 'definitions.json'), JSON.stringify([{ schedules: [{ promptTemplate: ['test', 'start'] }] }]))
    const include = (variant: string) => '[Use](test.amux.prompt.md#' + variant + ' "amux:include")'
    const compile = async (nested: string) => {
      const lines = ['---', 'tag: test', 'form: prompt', 'title: Test', 'description: Test', 'examples:', '  - label: Test', '    template: start', '---']
      for (const [name, body] of Object.entries({ start: include('nested'), nested, leaf: 'Verified', slot: '{{input}}' })) {
        lines.push('', '## ' + name, '', '~~~text', body, '~~~')
      }
      await writeFile(join(core, 'protocols/test.amux.prompt.md'), lines.join('\n') + '\n')
      return spawnSync(process.execPath, [join(core, script)], { encoding: 'utf8' })
    }
    const valid = await compile(include('leaf'))
    expect(valid.status, valid.stderr).toBe(0)
    const read = () => readFile(join(official, 'catalog.json'), 'utf8')
    const catalog = await read()
    expect(JSON.parse(catalog)[0].schedules[0].prompt).toBe('Verified')
    for (const [body, failure] of [
      [include('missing'), 'Invalid'], [include('slot'), 'Invalid'],
      [include('missing').replaceAll('"', "'"), 'Unresolved'], [include('start'), 'Cyclic'], [include('leaf').slice(0, -1), 'Unresolved']
    ] as const) {
      const invalid = await compile(body)
      expect(invalid.status).toBe(1)
      expect(invalid.stderr).toContain(failure === 'Unresolved' ? 'Unresolved amux:include' : failure + ' AMUX include')
      expect(await read()).toBe(catalog)
    }
    const reference = (path: string) => '[label is not the command](../guides/' + path + ' "amux:ref")'
    const validRead = await compile(reference('modules/mote.md') + ' then ' + reference('actions/knowledge-extract.md'))
    expect(validRead.status, validRead.stderr).toBe(0)
    const published = await read()
    expect(JSON.parse(published)[0].schedules[0].prompt).toBe('amux mote --skill then amux knowledge playbook extract')
    for (const body of [reference('modules/missing.md').replaceAll('"', "'"),
      reference('modules/missing.md').replace('"amux:ref"', '(amux:ref)'), reference('modules/missing.md'), reference('actions/agent-open.md'),
      reference('shared/mote-supervision.md'), reference('modules/mote.md#fragment'), reference('modules/mote.md').slice(0, -1)]) {
      const invalid = await compile(body)
      expect(invalid.status).toBe(1)
      expect(invalid.stderr).toMatch(/(Unknown local guide reference|Unresolved amux:ref) in test[/:]nested/)
      expect(await read()).toBe(published)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

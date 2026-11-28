import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const evidence = resolve(process.env.AGENTMUX_MUTATION_EVIDENCE_ROOT || join(root, '.tmp'), 'topic-knowledge-draft')
const config = 'apps/desktop/test/topic-knowledge-draft.config.mts'
const editor = 'apps/desktop/src/renderer/src/components/TopicKnowledgeEditor.tsx'
const navigation = 'apps/desktop/src/renderer/src/components/TopicNavigationPanel.tsx'
const drafts = 'apps/desktop/src/renderer/src/components/TopicKnowledgeDrafts.tsx'
const host = 'apps/host/src/topic-knowledge.ts'
const protocol = 'packages/core/src/public-rpc-topics.ts'
const panel = 'apps/desktop/src/renderer/src/components/TopicKnowledgePanel.tsx'
const spatial = 'apps/host/src/topic-spatial-owner.ts'
const session = 'apps/desktop/src/renderer/src/lib/knowledge-draft-session.ts'
const sources = [editor, navigation, drafts, host, protocol, panel, spatial, session]
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const hashes = async () => Object.fromEntries(await Promise.all(sources.map(async file =>
  [file, hash(await readFile(join(root, file)))])))
const original = await hashes()
await mkdir(evidence, { recursive: true })
const scenarios = [
  { name: 'baseline', expected: 34 },
  { name: 'forget-on-reopen', file: session, pattern: 'recovers a persisted draft after remount', expected: 1,
    failure: /The remounted Files editor must recover the original content/ },
  { name: 'consume-newer-input', file: editor, pattern: 'keeps newer input when the earlier confirmed write returns', expected: 1,
    failure: /Late save must keep newer input/ },
  { name: 'create-on-continue', file: editor, pattern: 'leaves no Topic or Zone', expected: 1,
    failure: /Continue must not create a destination/ },
  { name: 'direct-close', file: editor, pattern: 'keeps the original .* asks to close', expected: 4,
    failure: /expected '' to contain 'Discard knowledge draft\?'/ },
  { name: 'auto-confirm-observation', file: editor, pattern: 'does not attest a dropped submission', expected: 1,
    failure: /Matching resource content from a separate real write cannot attest the dropped original submission/ },
  { name: 'retarget-retained-result', file: panel, pattern: 'does not edit a retained old result', expected: 1,
    failure: /Editing the last confirmed A row must not write replacement B/ },
  { name: 'resolve-logical-write-late', file: host, pattern: 'never writes an alternate same-ID', expected: 1,
    failure: /The alternate physical directory received the original knowledge write/ },
  { name: 'absent-scope-looks-empty', file: host, pattern: 'does not return an empty read receipt', expected: 1,
    failure: /A vanished bound Topic must never confirm an empty original entry/ },
  { name: 'unknown-on-invalid', file: editor, pattern: 'allows a corrected draft after a public validation refusal', expected: 1,
    failure: /A proven before-write validation failure must allow a corrected explicit submission/ },
  { name: 'restored', expected: 34 },
]

const runs = []
for (const scenario of scenarios) {
  const trace = join(evidence, scenario.name + '-loaded.jsonl')
  const report = join(evidence, scenario.name + '.json')
  const log = join(evidence, scenario.name + '.log')
  const args = ['run', '--config', config, '--reporter=json', '--outputFile=' + report]
  if (scenario.pattern) args.push('-t', scenario.pattern)
  const env = { ...process.env, AMUX_TOPIC_DRAFT_TRACE: trace }
  delete env.AMUX_TOPIC_DRAFT_MUTATION
  if (scenario.file) env.AMUX_TOPIC_DRAFT_MUTATION = scenario.name
  await writeFile(trace, '')
  const run = spawnSync(join(root, 'node_modules/.bin/vitest'), args, {
    // The outer runner allows the original per-case Vitest budget plus process startup.
    cwd: root, env, encoding: 'utf8', timeout: 120_000 + scenario.expected * 20_000, maxBuffer: 4 * 1024 * 1024,
  })
  await writeFile(log, (run.stdout ?? '') + (run.stderr ?? ''))
  if (run.error) throw run.error
  const loaded = (await readFile(trace, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.deepEqual([...new Set(loaded.map(source => source.file))].sort(), [...sources].sort())
  for (const source of loaded) {
    assert.equal(source.original, original[source.file])
    if (source.file === scenario.file) assert.notEqual(source.loaded, source.original)
    else assert.equal(source.loaded, source.original)
  }
  const result = JSON.parse(await readFile(report, 'utf8'))
  const assertions = result.testResults.flatMap(suite => suite.assertionResults)
    .filter(test => !['pending', 'skipped'].includes(test.status))
  assert.equal(assertions.length, scenario.expected)
  assert.equal(run.status, scenario.file ? 1 : 0)
  for (const test of assertions) {
    assert.equal(test.status, scenario.file ? 'failed' : 'passed', test.fullName)
    if (scenario.failure) assert.match(test.failureMessages.join('\n'), scenario.failure)
  }
  assert.deepEqual(await hashes(), original)
  runs.push({ name: scenario.name, loaded, report, log, executed: assertions.length, exitCode: run.status })
  console.log(scenario.name, assertions.length, run.status)
}
const receipt = join(evidence, 'receipt.json')
await writeFile(receipt, JSON.stringify({ passed: true, original, runs }, null, 2) + '\n')
console.log(receipt)

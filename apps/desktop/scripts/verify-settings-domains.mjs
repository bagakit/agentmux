import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProbeProcess } from './probe-process.mjs'
import { desktopRequire, root } from './fixtures/settings-resource-library/environment.mjs'

const cache = await mkdtemp(join(tmpdir(), 'amux-domains-'))
try {
  for (const mode of ['original', 'domain', 'browserDomain', 'recallGuide', 'sectionJump', 'unfilteredSidebar', 'truncatedResults']) {
    const evidence = join(cache, mode)
    await mkdir(evidence)
    const log = []
    const args = [desktopRequire.resolve('vitest/vitest.mjs'), 'run', '--pool=threads', '--config', 'apps/desktop/scripts/fixtures/settings-home/vitest.config.mts']
    if (mode === 'domain') args.push('apps/desktop/test/settings-home.test.tsx', '-t', 'six domains keep')
    if (mode === 'browserDomain') args.push('apps/desktop/test/settings-home.test.tsx', '-t', 'collapses whole domains')
    if (mode === 'recallGuide') args.push('apps/desktop/test/settings-work-groups.test.tsx', '-t', 'Recall guide links')
    if (mode === 'sectionJump') args.push('apps/desktop/test/settings-interface-search.test.tsx', '-t', 'Capsule navigation')
    if (mode === 'unfilteredSidebar' || mode === 'truncatedResults') args.push('apps/desktop/test/settings-interface-search.test.tsx', '-t', 'projects catalog matches')
    const run = await runProbeProcess(process.execPath, args, {
      cwd: root, timeoutMs: 420000,
      env: { ...process.env, TMPDIR: evidence, TMP: evidence, TEMP: evidence, AGENTMUX_SETTINGS_HOME_EVIDENCE: evidence,
        AGENTMUX_SETTINGS_DOMAIN_TESTS: '1', AGENTMUX_SETTINGS_HOME_MUTANT: mode === 'original' ? '' : mode },
      onLine: line => log.push(line)
    })
    const output = log.join('\n')
    assert.equal(run.timedOut, false, output)
    if (mode === 'original') {
      assert.equal(run.exitCode, 0, output)
      console.log(output)
    } else {
      const mutation = JSON.parse(await readFile(join(evidence, 'mutation.jsonl'), 'utf8'))
      assert.equal(mutation.mutant, mode)
      assert.notEqual(mutation.original, mutation.consumed)
      assert.equal(run.exitCode, 1, output)
      const failure = {
        unfilteredSidebar: /AssertionError: Sidebar follows catalog/u,
        truncatedResults: /AssertionError: Search actions follow catalog/u,
        domain: /AssertionError: six domain landmarks/u,
        browserDomain: /AssertionError: Browser belongs to Infra/u,
        sectionJump: /AssertionError: Local jump focuses the requested field/u,
        recallGuide: /AssertionError: Recall guides stay out of navigation/u,
      }
      assert.match(output, failure[mode])
      console.log('Rejected incorrect SettingsPanel domain', mode, mutation)
    }
  }
} finally {
  await rm(cache, { recursive: true, force: true })
}

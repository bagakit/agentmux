import { beforeEach, afterEach, afterAll, onTestFinished } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Establish isolation before test modules import Core. A fixture's vi.unstubAllEnvs()
// can only restore this private baseline, never the launching user's journal.
// A restart worker borrows the original fixture. Never pass a root to an
// ordinary test, which creates and removes its own private directory.
const worker = process.env.AGENTMUX_WORKBENCH_CLOSE_NATIVE === '1' &&
  ['writer', 'reader'].includes(process.env.AGENTMUX_WORKBENCH_CLOSE_RESTART)
const fixtureOverrides = Object.fromEntries(['AGENTMUX_TEST_FEATURE_TRACKER_SCRIPT', 'AGENTMUX_TEST_OBJECT_CLI', 'AGENTMUX_TEST_CODEX_BINARY', 'AGENTMUX_TEST_CODEX_VERSION', 'AGENTMUX_WORKBENCH_CLOSE_NATIVE',
  ...worker ? ['AGENTMUX_WORKBENCH_CLOSE_RESTART', 'AGENTMUX_WORKBENCH_CLOSE_ROOT', 'AGENTMUX_WORKBENCH_CLOSE_UNPLACED',
    'AGENTMUX_SOURCE_CLOSE_RESTART', 'AGENTMUX_SOURCE_CLOSE_READER', 'AGENTMUX_SOURCE_CLOSE_INTERRUPTED'] : []]
  .flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]]]))
function selectPrivate(root) {
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/.test(key)) delete process.env[key]
  Object.assign(process.env, { AGENTMUX_RUNTIME_DIRECTORY: join(root, 'runtime'), AGENTMUX_STATE_DIRECTORY: join(root, 'state'),
    AGENTMUX_AGENT_SESSION_STORE: join(root, 'sessions.json'), AGENTMUX_MESSAGE_QUEUE_PATH: join(root, 'messages.ndjson'),
    ...fixtureOverrides })
}
const baseline = await mkdtemp(join(tmpdir(), 'amux-schedule-baseline-'))
selectPrivate(baseline)
const roots = new Set()
beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), 'amux-schedule-test-'))
  roots.add(root)
  selectPrivate(root)
  // Finish hooks run in reverse order, after afterEach. Let clients dispose
  // their observers before removing the directory those observers still own.
  onTestFinished(async () => {
    await rm(root, { recursive: true, force: true })
    roots.delete(root)
  })
})
afterEach(() => selectPrivate(baseline))
afterAll(async () => {
  // A dynamically skipped test can bypass its finish hooks.
  for (const root of roots) await rm(root, { recursive: true, force: true })
  await rm(baseline, { recursive: true, force: true })
})

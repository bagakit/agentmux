import { cleanupFixtureDaemons } from './helpers/fixture-daemons.js'
import { runFixtureWorker, withFixtureProgress } from './helpers/fixture-progress.js'
import contract from '../src/ctxmux-artifact-contract.json' with { type: 'json' }
import { fixturePath } from './helpers/fixture-values.js'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const repositoryRoot = resolve(import.meta.dirname, '../../..')
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => await rm(root, { recursive: true, force: true })))
})

describe.runIf(process.platform === 'darwin' && process.arch === 'arm64')(
  'AgentMux packaged-runtime reliability and resource composition',
  () => {
    it('bounds 16 Runs, slow replay, churn, daemon crash, and cleanup through public Core APIs', withFixtureProgress(120_000, async progress => {
      const root = await mkdtemp(fixturePath("tmp/agentmux-reliability-"))
      roots.push(root)
      const runtimeDirectory = join(root, 'runtime')
      const workspace = join(root, 'workspace')
      await Promise.all([
        mkdir(runtimeDirectory, { recursive: true, mode: 0o700 }),
        mkdir(workspace, { recursive: true })
      ])
      const [sourceCommit, trackedDiff] = await Promise.all([
        execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot }),
        execFileAsync('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: repositoryRoot })
      ])
      const daemonPath = resolve(repositoryRoot, 'packages/core/vendor/ctxmux/darwin-arm64/bin/ctxmuxd')
      const output = await runFixtureWorker(
        fileURLToPath(new URL('./fixtures/reliability-stress-worker.mjs', import.meta.url)), {
        cwd: repositoryRoot,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          AGENTMUX_RUNTIME_DIRECTORY: runtimeDirectory, AGENTMUX_STATE_DIRECTORY: join(runtimeDirectory, 'durable'),
          AGENTMUX_CORE_ENTRY: resolve(repositoryRoot, 'packages/core/dist/index.js'),
          AGENTMUX_DAEMON_PATH: daemonPath,
          AGENTMUX_RUN_KERNEL_WORKLOAD: fileURLToPath(
            new URL('./fixtures/run-kernel-workload.mjs', import.meta.url)
          ),
          AGENTMUX_RELIABILITY_WORKSPACE: workspace,
          AGENTMUX_SOURCE_COMMIT: sourceCommit.stdout.trim(),
          AGENTMUX_TRACKED_DIFF_CLEAN: trackedDiff.stdout.split('\n').every(
            (line) => !line || line.startsWith('?? .tmp/')
          ) ? '1' : '0'
        }
      }, progress).finally(() => cleanupFixtureDaemons(daemonPath, runtimeDirectory))
      const [finalCommit, finalStatus] = await Promise.all([
        execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot }),
        execFileAsync('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: repositoryRoot })
      ])
      expect(finalCommit.stdout).toBe(sourceCommit.stdout)
      expect(finalStatus.stdout).toBe(trackedDiff.stdout)
      const report = JSON.parse(output.trim())
      process.stdout.write(`T017_CORE_RESOURCE_RECEIPT=${JSON.stringify(report)}\n`)

      expect(report).toMatchObject({
        schema: 'agentmux.t017-reliability.v1',
        platform: 'darwin-arm64',
        identity: {
          agentmux: {
            sourceCommit: sourceCommit.stdout.trim(),
            trackedDiffClean: trackedDiff.stdout.split('\n').every(
              (line) => !line || line.startsWith('?? .tmp/')
            )
          },
          ctxmux: {
            sourceCommit: contract.sources['darwin-arm64'].commit,
            artifactPlatform: 'darwin-arm64',
            protocolVersion: contract.protocol
          }
        },
        correctness: {
          uniqueRuns: 16,
          attachDetachCycles: 32,
          slowConsumerGap: {
            requestedAfterByte: 0,
            firstAvailableByte: expect.any(Number)
          },
          crashDisposition: 'interrupted',
          crashChildGone: true,
          recoveredReplay: true
        }
      })
      expect(['applied', 'rejected-after-stop']).toContain(report.correctness.stopInputRace.status)
      expect(report.correctness.retainedReplayBytes).toBeLessThanOrEqual(4 * 1024 * 1024)
      // Report all measured overages together without skipping recovery or hiding any limit.
      const { samples, budgets } = report
      const { baseline, afterRuns, afterReplay, afterAttachments, afterCleanup } = samples
      function limit(measurement: string, actual: number, maximum: number) {
        expect.soft(actual, measurement).toBeLessThanOrEqual(maximum)
      }
      limit('daemon RSS after creation', afterRuns.daemon.rssKiB, budgets.maxDaemonRssKiB)
      limit('daemon RSS after replay', afterReplay.daemon.rssKiB, budgets.maxReplayDaemonRssKiB)
      for (const sample of [baseline, afterRuns, afterAttachments, afterCleanup, afterReplay, samples.recoveredSample])
        limit('client RSS ' + sample.label, sample.clientRssKiB, budgets.maxClientRssKiB)
      limit('disposed client RSS', samples.disposedClientRssKiB, Math.min(budgets.maxClientRssKiB, budgets.maxDisposedClientRssKiB))
      limit('client RSS per attachment', (afterAttachments.clientRssKiB - afterRuns.clientRssKiB) / budgets.runCount, budgets.maxClientRssPerAttachmentKiB)
      limit('client replay increment', afterReplay.clientRssKiB - afterAttachments.clientRssKiB, budgets.maxReplayClientIncrementKiB)
      limit('daemon threads per Run', (afterRuns.daemon.threads - baseline.daemon.threads) / budgets.runCount, budgets.maxDaemonThreadsPerRun)
      limit('daemon FDs per Run', (afterRuns.daemon.fds - baseline.daemon.fds) / budgets.runCount, budgets.maxDaemonFdsPerRun)
      limit('cleanup RSS drift', afterCleanup.daemon.rssKiB - baseline.daemon.rssKiB, budgets.maxCleanupRssDriftKiB)
      limit('cleanup thread drift', afterCleanup.daemon.threads - baseline.daemon.threads, budgets.maxCleanupThreadDrift)
      limit('cleanup FDs', afterCleanup.daemon.fds, baseline.daemon.fds + budgets.runCount * budgets.maxRetainedHistoricalFdsPerRun)
      limit('FD per attachment', report.deltas.daemonFdsPerAttachment, 1)
      limit('historical FDs per Run', report.deltas.retainedHistoricalFdsPerRun, 2.25)
    }), 0)
  }
)

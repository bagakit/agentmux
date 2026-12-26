import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { git } from './git-index.mjs'

export function benchmarkCatalog(modules) {
  const entries = Object.entries(modules)
  const ids = entries.flatMap(([module, gate]) => Object.keys(gate.benchmarks).map(name => module + ':' + name))
  // File identity joins owners to consumers even when their check names differ.
  // Keep each benchmark's own configuration and samples.
  const shared = {}
  for (const [owner, gate] of entries) {
    for (const name of Object.keys(gate.benchmarks)) {
      const participants = entries.filter(([, other]) => Object.values(other.checks).includes(gate.checks[name]))
      if (participants.length > 1) shared[owner + ':' + name] = participants.map(([module]) => module)
    }
  }
  return {
    shared, moduleCount: entries.length,
    checkCount: entries.reduce((sum, [, gate]) => sum + Object.keys(gate.checks).length, 0),
    benchmarkCount: ids.length,
    modulesWithoutBenchmarks: entries.filter(([, gate]) => !Object.keys(gate.benchmarks).length).map(([module]) => module),
    ids, modules
  }
}

// A test process finishing successfully says nothing about which workloads produced measurements.
export function readSamples(report, file, expected) {
  const [suite] = report.testResults
  if (report.testResults.length !== 1 || resolve(suite.name) !== resolve(file)) throw new Error('Expected one passing suite for ' + file)
  if (!report.success || suite.status !== 'passed') {
    const failure = suite.assertionResults.find(test => test.status === 'failed')
    const detail = failure ? failure.fullName + ': ' + failure.failureMessages[0] : suite.message
    throw new Error((detail || 'Failed suite ' + file).slice(0, 1600))
  }
  const samples = new Map()
  for (const test of suite.assertionResults) {
    if (test.status !== 'passed') throw new Error('Incomplete verification: ' + test.fullName)
    for (const [name, metrics] of Object.entries(test.meta?.benchmark ?? {})) {
      if (!Object.hasOwn(expected, name) || samples.has(name)) throw new Error('Unexpected or duplicate sample ' + name)
      if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics) ||
          !expected[name].every(key => Object.hasOwn(metrics, key)) || !Object.values(metrics).every(Number.isFinite)) {
        throw new Error('Expected numeric measurements for ' + name)
      }
      samples.set(name, metrics)
    }
  }
  for (const name of Object.keys(expected)) if (!samples.has(name)) throw new Error('Missing sample ' + name)
  return { passedTests: suite.assertionResults.length, samples: Object.fromEntries(samples) }
}

function measure(file, { config, samples }) {
  const directory = mkdtempSync(join(tmpdir(), 'amux-benchmark-'))
  const output = join(directory, 'report.json')
  try {
    const vitest = fileURLToPath(import.meta.resolve('vitest/vitest.mjs'))
    const result = spawnSync(process.execPath, [vitest, 'run', '--no-cache', '--maxWorkers=1',
      '--config', config, '--reporter=json', '--outputFile', output, file], { encoding: 'utf8' })
    if (result.error) throw result.error
    if (existsSync(output)) {
      const evidence = readSamples(JSON.parse(readFileSync(output, 'utf8')), file, samples)
      if (result.status === 0) return evidence
    }
    throw new Error('Vitest failed for ' + file + ' (' + (result.signal ?? result.status) + ') ' + result.stderr.slice(-1600))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

export function runBenchmarks({ ids, modules, shared }, requested) {
  const grouped = requested.length === 1 && requested[0] === 'shared'
  const selected = grouped ? Object.keys(shared) : requested.length === 1 && requested[0] === 'all' ? ids : requested
  const participants = {}
  if (grouped) {
    if (!selected.length) throw new Error('No shared benchmarks registered')
    for (const module of new Set(Object.values(shared).flat())) {
      if (!modules[module].reviewed) throw new Error('Stale shared benchmark participant ' + module)
      participants[module] = modules[module].revision
    }
  }
  if (!selected.length || selected.length !== new Set(selected).size) throw new Error('Choose unique benchmark IDs or all')
  for (const id of selected) if (!ids.includes(id)) throw new Error('Unknown benchmark ' + id)
  const head = git(['rev-parse', 'HEAD']).trim()
  const results = {}
  for (const id of selected) {
    const [module, name] = id.split(':')
    const { checks, benchmarks, reviewed, revision } = modules[module]
    try {
      results[id] = { revision, reviewed, ...measure(checks[name], benchmarks[name]) }
    } catch (error) {
      results[id] = { revision, reviewed, error: error.message }
      process.exitCode = 1
    }
  }
  return { head, platform: process.platform, arch: process.arch, node: process.version, ...(grouped && { participants, shared }), results }
}

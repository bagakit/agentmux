import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { matchesGlob, posix } from 'node:path'
import { parseArgs } from 'node:util'
import { parse } from 'yaml'
import { git, nul, readIndex } from './git-index.mjs'
import { benchmarkCatalog, runBenchmarks } from './regression-benchmarks.mjs'

const gateFile = 'quality-gate.json'
const dimensions = ['performance', 'fluency', 'disk', 'memory']
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonempty = value => typeof value === 'string' && value.trim() !== ''
const metricNames = keys => Array.isArray(keys) && keys.length > 0 && keys.every(nonempty) && new Set(keys).size === keys.length

function workingFiles() {
  const { files, skipped } = readIndex()
  const changed = [
    ...nul(git(['diff', '--name-only', '--no-renames', '-z', '--'])),
    ...nul(git(['ls-files', '--others', '--exclude-standard', '-z']))
  ]
  // Reuse Git's index for unchanged files and hash actual working bytes for edits.
  const regular = []
  for (const file of changed) {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    skipped.delete(file)
    if (!stat) { files.delete(file); continue }
    if (stat.isFile()) {
      regular.push([file, stat.mode & 0o100 ? '100755' : '100644'])
    } else if (stat.isSymbolicLink()) {
      const value = readlinkSync(file, { encoding: 'buffer' })
      const algorithm = git(['rev-parse', '--show-object-format']).trim()
      const hash = createHash(algorithm).update('blob ' + value.length + '\0').update(value).digest('hex')
      files.set(file, '120000 ' + hash)
    } else if (!files.get(file)?.startsWith('160000 ')) {
      // Replacing a tracked source with a directory removes that blob. Gitlinks are directories.
      files.delete(file)
    }
  }
  if (regular.length) {
    // Git accepts C-quoted input paths. Hashing without -w leaves the index and object store intact.
    const paths = regular.map(([file]) => file.startsWith('"') || file.includes('\n') ? JSON.stringify(file) : file)
    const hashes = git(['hash-object', '--stdin-paths'], paths.join('\n') + '\n').trimEnd().split('\n')
    for (const [index, [file, mode]] of regular.entries()) files.set(file, mode + ' ' + hashes[index])
  }
  return { files, skipped }
}

function readManifest(path, { files, skipped }, update = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat && skipped.has(path)) {
    if (update) throw new Error('Check out ' + path + ' before updating it')
    return git(['cat-file', 'blob', skipped.get(path)])
  }
  if (!files.has(path) || !stat?.isFile()) throw new Error('Missing regular ' + path)
  return readFileSync(path, 'utf8')
}

function checkReference(file, { files, skipped }) {
  if (!nonempty(file) || !/\.[cm]?[jt]sx?$/.test(file) ||
      (!/(?:^|\/)(?:scripts|tests?)\//.test(file) && !/\.(?:test|spec|proof|node-test)\.[cm]?[jt]sx?$/.test(file))) {
    throw new Error('Declare the repository-relative test or verification script file, got ' + file)
  }
  if (!files.has(file) || !(lstatSync(file, { throwIfNoEntry: false })?.isFile() ?? skipped.has(file))) {
    throw new Error('Missing file ' + file)
  }
  return files.get(file)
}

function explanatoryMarkdown(module, path) {
  if (path.endsWith('.amux.prompt.md')) return false
  // Core's generate-guides.mjs consumes the guides but excludes their navigation README.
  if (module === 'packages/core' && path === 'guides/README.md') return true
  return /^README(?:\.[\w-]+)?\.md$/i.test(path) || (path.startsWith('docs/') && path.endsWith('.md'))
}

function verifyGate(module, snapshot, { update, benchmarks, run }) {
  const { files } = snapshot
  const path = module + '/' + gateFile
  const gate = JSON.parse(readManifest(path, snapshot, update))
  if (!object(gate.checks) || !Object.keys(gate.checks).length) throw new Error('Declare at least one named check')
  if (!object(gate.coverage) || Object.keys(gate.coverage).length !== dimensions.length) {
    throw new Error('Declare performance, fluency, disk and memory coverage')
  }

  const references = Object.entries(gate.checks).map(([name, reference]) => {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error('Invalid check name ' + name)
    return [name, reference, checkReference(reference, snapshot)]
  })
  const missing = []
  for (const dimension of dimensions) {
    const entry = gate.coverage[dimension]
    if (Array.isArray(entry) && entry.length && entry.every(name => nonempty(name) && Object.hasOwn(gate.checks, name))) continue
    if (object(entry) && Object.keys(entry).length === 1) {
      if (nonempty(entry.notApplicable)) continue
      if (nonempty(entry.gap)) { missing.push(dimension); continue }
    }
    throw new Error('Invalid coverage for ' + dimension + '. Name existing checks or state a gap or reason for non-applicability')
  }
  const prefix = module + '/'
  const owned = [...files.keys()].filter(file => file.startsWith(prefix) && file !== path &&
    !explanatoryMarkdown(module, file.slice(prefix.length))).sort()
  const inputs = [owned.map(file => [file, files.get(file)]), references, gate.coverage]
  if (gate.benchmarks !== undefined) {
    if (!object(gate.benchmarks) || !Object.keys(gate.benchmarks).length) throw new Error('Expected named benchmarks')
    for (const [name, entry] of Object.entries(gate.benchmarks)) {
      if (!Object.hasOwn(gate.checks, name)) throw new Error('Unknown benchmark check ' + name)
      if (!object(entry) || ![entry.scenario, entry.invariant, entry.adversary].every(nonempty) ||
          !object(entry.samples) || !Object.keys(entry.samples).length ||
          !Object.entries(entry.samples).every(([key, metrics]) => nonempty(key) && metricNames(metrics))) {
        throw new Error('Declare scenario, invariant, adversary and required sample metrics for ' + name)
      }
      inputs.push([name, entry, checkReference(entry.config, snapshot)])
    }
  }
  const revision = createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
  const reviewed = gate.revision === revision
  if (update) writeFileSync(path, JSON.stringify({ ...gate, revision }, null, 2) + '\n')
  else if (!reviewed && !benchmarks && !run) throw new Error('Stale revision. Review and run pnpm verify:quality-gates --update ' + module)
  return { missing, revision, reviewed, checks: gate.checks, coverage: gate.coverage, benchmarks: gate.benchmarks ?? {} }
}

// Consumers can name the same verification file under different check names.
// Only its owner registers the benchmark. Never join metrics across workloads.
function diskCoverage(gates) {
  const samples = {}, unmeasuredChecks = [], measuredFiles = new Set()
  const metrics = ['writeBytes', 'replayWriteBytes', 'retainedBytes']
  for (const [module, gate] of Object.entries(gates)) {
    for (const [name, benchmark] of Object.entries(gate.benchmarks)) {
      const paired = Object.keys(benchmark.samples).filter(key => metrics.every(field => benchmark.samples[key].includes(field)))
      if (!paired.length) continue
      samples[module + ':' + name] = paired
      measuredFiles.add(gate.checks[name])
    }
  }
  for (const [module, gate] of Object.entries(gates)) {
    const checks = gate.coverage.disk
    if (!Array.isArray(checks)) continue
    const missing = checks.filter(name => !measuredFiles.has(gate.checks[name]))
    if (missing.length) gate.missing.push('disk')
    for (const name of missing) unmeasuredChecks.push(module + ':' + name)
  }
  return { samples, unmeasuredChecks }
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    update: { type: 'string' }, benchmarks: { type: 'boolean' }, run: { type: 'boolean' }
  } })
  if (Object.keys(values).length > 1 || (!values.run && positionals.length)) throw new Error('Choose one quality gate command')
  process.chdir(git(['rev-parse', '--show-toplevel']).trimEnd())
  const snapshot = workingFiles()
  const { files } = snapshot
  const patterns = parse(readManifest('pnpm-workspace.yaml', snapshot)).packages
  if (!Array.isArray(patterns) || !patterns.length) throw new Error('Empty workspace definition')
  const modules = [...files.keys()].filter(file => file.endsWith('/package.json')).map(posix.dirname)
    .filter(module => patterns.some(pattern => !pattern.startsWith('!') && matchesGlob(module, pattern)) &&
      !patterns.some(pattern => pattern.startsWith('!') && matchesGlob(module, pattern.slice(1)))).sort()
  if (!modules.length) throw new Error('No workspace modules found')
  if (values.update && !modules.includes(values.update)) throw new Error('Unknown workspace module ' + values.update)

  let failed = false
  const targeted = values.run && !positionals.some(value => value === 'all' || value === 'shared')
  const selected = values.update ? [values.update] : targeted
    ? modules.filter(module => positionals.some(id => id.startsWith(module + ':'))) : modules
  const gates = {}
  for (const module of selected) {
    try {
      const gate = verifyGate(module, snapshot, values)
      if (values.benchmarks) {
        const manifest = JSON.parse(readManifest(module + '/package.json', snapshot))
        gate.benchmarkScripts = Object.keys(manifest.scripts ?? {}).filter(name => /^benchmark(?::|$)/.test(name))
      }
      gates[module] = gate
    } catch (error) {
      console.error(module + ': ' + error.message)
      failed = true
    }
  }
  if (failed) { process.exitCode = 1; return }
  if (values.run) {
    console.log(JSON.stringify(runBenchmarks(benchmarkCatalog(gates), positionals), null, 2))
    return
  }
  const disk = diskCoverage(gates)
  if (values.benchmarks) {
    const catalog = benchmarkCatalog(gates)
    console.log(JSON.stringify({ ...catalog, disk }, null, 2))
    return
  }
  if (!values.update) for (const [module, gate] of Object.entries(gates)) {
    if (gate.missing.length) console.log(module + ': recorded coverage gaps in ' + gate.missing.join(', '))
  }
  console.log((values.update ? 'Updated ' : 'Verified ') + selected.length +
    (selected.length === 1 ? ' module quality gate' : ' module quality gates'))
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

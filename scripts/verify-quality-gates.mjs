import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { matchesGlob, posix } from 'node:path'
import { parseArgs } from 'node:util'
import { parse } from 'yaml'

const gateFile = 'quality-gate.json'
const dimensions = ['performance', 'fluency', 'disk', 'memory']
const git = (args, input) => execFileSync('git', args, { input, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
const nul = value => value.split('\0').filter(Boolean)
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonempty = value => typeof value === 'string' && value.trim() !== ''

function workingFiles() {
  const files = new Map(nul(git(['ls-files', '--stage', '-z'])).map(entry => {
    const tab = entry.indexOf('\t')
    const [mode, hash, stage] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    if (stage !== '0') throw new Error('Resolve the Git conflict before validating ' + path)
    return [path, mode + ' ' + hash]
  }))
  const changed = [
    ...nul(git(['diff', '--name-only', '--no-renames', '-z', '--'])),
    ...nul(git(['ls-files', '--others', '--exclude-standard', '-z']))
  ]
  // Reuse Git's index for unchanged files and hash actual working bytes for edits.
  const regular = []
  for (const file of changed) {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) { files.delete(file); continue }
    if (stat.isFile()) {
      regular.push([file, stat.mode & 0o100 ? '100755' : '100644'])
    } else if (stat.isSymbolicLink()) {
      const value = readlinkSync(file, { encoding: 'buffer' })
      const algorithm = git(['rev-parse', '--show-object-format']).trim()
      const hash = createHash(algorithm).update('blob ' + value.length + '\0').update(value).digest('hex')
      files.set(file, '120000 ' + hash)
    }
  }
  if (regular.length) {
    // Git accepts C-quoted input paths. Hashing without -w leaves the index and object store intact.
    const paths = regular.map(([file]) => file.startsWith('"') || file.includes('\n') ? JSON.stringify(file) : file)
    const hashes = git(['hash-object', '--stdin-paths'], paths.join('\n') + '\n').trimEnd().split('\n')
    for (const [index, [file, mode]] of regular.entries()) files.set(file, mode + ' ' + hashes[index])
  }
  return files
}

function checkReference(reference, files) {
  if (!nonempty(reference)) throw new Error('Expected a repository-relative file or package script reference')
  const [path, fragment, ...extra] = reference.split('#')
  if (!files.has(path) || !lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error('Missing file ' + path)
  if (fragment === undefined) {
    if (!/\.(?:test|spec|proof|node-test)\.[cm]?[jt]sx?$/.test(path) &&
        !/(?:^|\/)(?:verify|measure|lint|audit)-[^/]+\.[cm]?[jt]s$/.test(path)) {
      throw new Error('Expected a test or verification command entry at ' + path)
    }
    return files.get(path)
  }
  if (extra.length || posix.basename(path) !== 'package.json' || !fragment.startsWith('scripts.')) {
    throw new Error('Expected package.json#scripts.<name> at ' + reference)
  }
  const script = fragment.slice('scripts.'.length)
  const scripts = json(path).scripts
  if (!object(scripts) || !Object.hasOwn(scripts, script) || !nonempty(scripts[script])) {
    throw new Error('Missing package script ' + reference)
  }
  return scripts[script]
}

function verifyGate(module, files, update) {
  const path = module + '/' + gateFile
  if (!files.has(path) || !lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error('Missing regular ' + path)
  const gate = json(path)
  if (!object(gate.checks) || !Object.keys(gate.checks).length) throw new Error('Declare at least one named check')
  if (!object(gate.coverage) || Object.keys(gate.coverage).length !== dimensions.length) {
    throw new Error('Declare performance, fluency, disk and memory coverage')
  }

  const references = Object.entries(gate.checks).map(([name, reference]) => {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error('Invalid check name ' + name)
    return [name, reference, checkReference(reference, files)]
  })
  const missing = []
  for (const dimension of dimensions) {
    const entry = gate.coverage[dimension]
    if (Array.isArray(entry) && entry.length && entry.every(name => Object.hasOwn(gate.checks, name))) continue
    if (object(entry) && Object.keys(entry).length === 1) {
      if (nonempty(entry.notApplicable)) continue
      if (nonempty(entry.gap)) { missing.push(dimension); continue }
    }
    throw new Error('Invalid coverage for ' + dimension + '. Name existing checks or state a gap or reason for non-applicability')
  }
  const owned = [...files.keys()].filter(file => file.startsWith(module + '/') && file !== path).sort()
  const inputs = [owned.map(file => [file, files.get(file)]), references, gate.coverage]
  const revision = createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
  if (update) writeFileSync(path, JSON.stringify({ ...gate, revision }, null, 2) + '\n')
  else if (gate.revision !== revision) throw new Error('Stale revision. Review and run pnpm verify:quality-gates --update ' + module)
  return missing
}

function main() {
  const { values } = parseArgs({ options: { update: { type: 'string' } } })
  process.chdir(git(['rev-parse', '--show-toplevel']).trimEnd())
  const files = workingFiles()
  const patterns = parse(readFileSync('pnpm-workspace.yaml', 'utf8')).packages
  if (!Array.isArray(patterns) || !patterns.length) throw new Error('Empty workspace definition')
  const modules = [...files.keys()].filter(file => file.endsWith('/package.json')).map(posix.dirname)
    .filter(module => patterns.some(pattern => !pattern.startsWith('!') && matchesGlob(module, pattern)) &&
      !patterns.some(pattern => pattern.startsWith('!') && matchesGlob(module, pattern.slice(1)))).sort()
  if (!modules.length) throw new Error('No workspace modules found')
  if (values.update && !modules.includes(values.update)) throw new Error('Unknown workspace module ' + values.update)

  let failed = false
  const selected = values.update ? [values.update] : modules
  for (const module of selected) {
    try {
      const missing = verifyGate(module, files, Boolean(values.update))
      if (missing.length) console.log(module + ': recorded coverage gaps in ' + missing.join(', '))
    } catch (error) {
      console.error(module + ': ' + error.message)
      failed = true
    }
  }
  if (failed) process.exitCode = 1
  else console.log((values.update ? 'Updated ' : 'Verified ') + selected.length +
    (selected.length === 1 ? ' module quality gate' : ' module quality gates'))
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

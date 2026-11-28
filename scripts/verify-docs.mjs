import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { checkDocuments, isMarkdown } from './document-links.mjs'
import { git, nul, readIndex } from './git-index.mjs'

export function checkEntryPoints(pages, platforms, executables) {
  const errors = []
  if (!platforms.length || !executables.length) errors.push('Empty Core platform or executable declaration')
  const editions = ['README.md', 'README.zh-CN.md']
  for (const file of editions) {
    const page = pages.get(file)
    if (!page) { errors.push('Missing ' + file); continue }
    const required = [
      ...editions.filter(other => other !== file), 'packages/core/README.md', 'docs/README.md',
      ...platforms.map(platform => 'packages/core/vendor/ctxmux/' + platform + '/manifest.json')
    ]
    for (const target of required) {
      if (!page.destinations.has(target)) errors.push(file + ': expected link to file ' + target)
    }
    for (const name of executables) {
      if (!page.code.has(name)) errors.push(file + ': missing inline command ' + name)
    }
  }
  return errors
}

function readSparseInputs(skipped, manifests) {
  const inputs = [...skipped].filter(([path]) =>
    (isMarkdown(path) || manifests.includes(path)) && !lstatSync(path, { throwIfNoEntry: false }))
  const contents = new Map()
  if (!inputs.length) return contents

  // Use the index's blob IDs, never HEAD or a path guessed from a checkout.
  // Git frames each blob as a decimal byte length, LF, raw bytes, LF.
  const batch = execFileSync('git', ['cat-file', '--batch=%(objectsize)'], {
    input: inputs.map(([, hash]) => hash + '\n').join(''), maxBuffer: Infinity
  })
  let offset = 0
  for (const [path] of inputs) {
    const end = batch.indexOf(10, offset)
    const size = Number(batch.toString('ascii', offset, end))
    offset = end + 1
    if (end < 0 || !Number.isSafeInteger(size) || batch[offset + size] !== 10) {
      throw new Error('Cannot read indexed document ' + path)
    }
    contents.set(path, batch.toString('utf8', offset, offset + size))
    offset += size + 1
  }
  return contents
}

function verifyRepository() {
  const { files: index, skipped } = readIndex()
  const files = new Set(index.keys())
  for (const file of nul(git(['ls-files', '--others', '--exclude-standard', '-z']))) files.add(file)
  // ls-files --deleted misses a tracked file replaced by a directory.
  for (const deleted of nul(git(['diff', '--no-renames', '--diff-filter=D', '--name-only', '-z', '--']))) files.delete(deleted)
  const corePath = 'packages/core/package.json'
  const contractPath = 'packages/core/src/ctxmux-artifact-contract.json'
  const sparse = readSparseInputs(skipped, [corePath, contractPath])
  const read = file => sparse.get(file) ?? readFileSync(file, 'utf8')
  const core = JSON.parse(read(corePath))
  const contract = JSON.parse(read(contractPath))
  // Published guides link to the compiled modules. A source checkout has no dist.
  const generated = (from, target) => from.startsWith('packages/core/guides/') && core.files.includes('dist') &&
    target.startsWith('packages/core/dist/') && target.endsWith('.js') &&
    files.has(target.replace('/dist/', '/src/').replace(/\.js$/, '.ts'))
  const { pages, references, fragments, errors } = checkDocuments(files, read, generated)
  errors.push(...checkEntryPoints(pages, Object.keys(contract.sources), Object.keys(core.bin)))
  if (!references || !fragments) errors.push('No local links or Markdown fragments checked')
  for (const error of errors) console.error(error)
  console.log(pages.size + ' Markdown files, ' + references + ' local references, ' + fragments + ' fragments, ' + errors.length + ' errors')
  if (errors.length) process.exitCode = 1
}

if (import.meta.main) verifyRepository()

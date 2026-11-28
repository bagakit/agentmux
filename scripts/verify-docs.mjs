import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { checkDocuments } from './document-links.mjs'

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
      if (!page.destinations.has(target)) errors.push(file + ': missing link to ' + target)
    }
    for (const name of executables) {
      if (!page.code.has(name)) errors.push(file + ': missing inline command ' + name)
    }
  }
  return errors
}

function verifyRepository() {
  const list = (...args) => execFileSync('git', ['ls-files', '-z', ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\0').filter(Boolean)
  const files = new Set(list('--cached', '--others', '--exclude-standard'))
  for (const deleted of list('--deleted')) files.delete(deleted)
  const read = file => readFileSync(file, 'utf8')
  const core = JSON.parse(read('packages/core/package.json'))
  const contract = JSON.parse(read('packages/core/src/ctxmux-artifact-contract.json'))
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

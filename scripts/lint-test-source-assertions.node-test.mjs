import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const command = fileURLToPath(new URL('lint-test-source-assertions.mjs', import.meta.url))

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'agentmux-test-source-lint-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  function write(path, body) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), body)
  }
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  function commit() {
    git('add', '--all')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--no-verify', '-qm', 'Fixture')
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet')
  write('.gitignore', 'ignored/\n')
  write('packages/fixture/src/operation.ts', 'export function operation() { return 1 }\n')
  return { cwd, git, write, commit }
}

const sourceAssertion = `import { readFileSync as read } from 'node:fs'
import { expect as check } from 'vitest'
const path = new URL('../src/operation.ts', import.meta.url)
const source = read(path, 'utf8')
function implementation() { return source.slice(0, 80) }
check(implementation()).toContain('return 1')
`

const runtimeAndFixtureAssertions = `import { readFileSync } from 'node:fs'
import { expect } from 'vitest'
import { operation } from '../src/operation.js'
const input = readFileSync(new URL('./fixtures/example.ts', import.meta.url), 'utf8')
const receipt = readFileSync(new URL('../dist/output.js', import.meta.url), 'utf8')
expect(input).toContain('example')
expect(receipt).toMatch(/written/)
expect(String(operation())).toContain('1')
function locallyShadowed() {
  const readFileSync = () => 'example'
  const content = readFileSync(new URL('../src/operation.ts', import.meta.url))
  expect(content).toContain('example')
}
`

function run(cwd, ...args) {
  return spawnSync(process.execPath, [command, ...args], { cwd, encoding: 'utf8' })
}

function warnings(result) {
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  return result.stdout.split('\n').filter(line => line.includes('warning [test-source-assertion]'))
}

test('default scope checks Git changes and keeps source warnings advisory', t => {
  const { cwd, git, write, commit } = repository(t)
  write('packages/fixture/test/old.test.ts', sourceAssertion)
  write('packages/fixture/test/staged.test.ts', runtimeAndFixtureAssertions)
  write('packages/fixture/test/removed.test.ts', sourceAssertion)
  const baseline = commit()
  write('packages/fixture/test/staged.test.ts', sourceAssertion)
  git('add', 'packages/fixture/test/staged.test.ts')
  git('rm', '--quiet', 'packages/fixture/test/removed.test.ts')
  write('packages/fixture/test/with spaces.test.ts', sourceAssertion)
  write('packages/fixture/test/runtime.test.ts', runtimeAndFixtureAssertions)
  write('ignored/test/ignored.test.ts', sourceAssertion)
  const expected = [
    /^packages\/fixture\/test\/staged\.test\.ts:6:\d+:.*packages\/fixture\/src\/operation\.ts/,
    /^packages\/fixture\/test\/with spaces\.test\.ts:6:\d+:.*packages\/fixture\/src\/operation\.ts/
  ]
  const local = warnings(run(join(cwd, 'packages/fixture')))
  assert.equal(local.length, expected.length)
  local.forEach((warning, index) => assert.match(warning, expected[index]))
  commit()
  assert.deepEqual(warnings(run(cwd)), [])
  assert.deepEqual(warnings(run(cwd, '--base', baseline)), local)
  assert.equal(warnings(run(cwd, '--all')).length, 3)
})

test('verification scripts can trace Node assert and fs namespaces', t => {
  const { cwd, write, commit } = repository(t)
  commit()
  const verification = `import * as fs from 'node:fs/promises'
import assert from 'node:assert/strict'
import { fileURLToPath as path } from 'node:url'
const source = await fs.readFile(path(new URL('../src/operation.ts', import.meta.url)), 'utf8')
assert.match(source, /return 1/)
`
  write('packages/fixture/scripts/verify-operation.mjs', verification)
  write('packages/fixture/scripts/prepare-operation.mjs', verification)
  const found = warnings(run(cwd))
  assert.equal(found.length, 2)
  assert.match(found[0], /^packages\/fixture\/scripts\/prepare-operation\.mjs:5:\d+:.*packages\/fixture\/src\/operation\.ts/)
  assert.match(found[1], /^packages\/fixture\/scripts\/verify-operation\.mjs:5:\d+:.*packages\/fixture\/src\/operation\.ts/)
})

test('a bad baseline is a tool failure rather than a successful empty check', t => {
  const { cwd, commit } = repository(t)
  commit()
  const result = run(cwd, '--base', 'missing-ref')
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /missing-ref/)
  assert.equal(run(cwd, '--all', '--base', 'HEAD').status, 2)
})

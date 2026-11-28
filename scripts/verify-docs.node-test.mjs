import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { checkDocuments } from './document-links.mjs'
import { checkEntryPoints } from './verify-docs.mjs'

function check(documents) {
  return checkDocuments(new Set(Object.keys(documents)), path => documents[path])
}

test('resolves reference links, encoded fragments, duplicate headings and source sets', () => {
  const result = check({
    'docs/start.md': [
      '# Read `A` & B', '# Read A & B', '[again](#read-a--b-1)',
      '[target][guide]', '', '[guide]: ../file%20name.md?view=1#%E4%B8%AD%E6%96%87 "guide"',
      '', '<a href="../file%20name.md#custom">custom</a>',
      '<picture><source srcset="a.png 1x, b.png 2x"><img src="c.png"></picture>',
      '<img srcset="a.png, b.png, data:image/png;base64,AA== 2x">'
    ].join('\n'),
    'file name.md': '# 中文！\n\n<a id="custom"></a>',
    'docs/a.png': '', 'docs/b.png': '', 'docs/c.png': ''
  })
  assert.deepEqual(result.errors, [])
  assert.equal(result.fragments, 3)
  assert.equal(result.references, 8)
  assert.deepEqual([...result.pages.get('docs/start.md').destinations], ['docs/start.md', 'file name.md'])
})

test('reports all broken local targets and ignores examples and unused definitions', () => {
  const result = check({
    'guide.md': [
      '`[code](inline)`', '<!-- <img src="comment"> -->', '', '```md', '[code](block)', '```', '',
      '[unused]: missing', '', '[absent](#gone) [case](File.md) [escape](%2e%2e/root) [bad](%zz)',
      '', '<picture><source srcset="gone.png 2x"><img src="fallback.png"></picture>'
    ].join('\n'),
    'file.md': ''
  })
  assert.deepEqual(result.errors.map(error => error.split(' ')[1]), ['#gone', 'File.md', '%2e%2e/root', '%zz', 'gone.png', 'fallback.png'])
})

test('checks mixed-case Markdown extensions without folding paths or fragment names', () => {
  const result = check({
    'index.md': '[ok](Guide.MD#overview) [bad](Guide.MD#Overview) [case](Guide.md)',
    'Guide.MD': '# Overview\n\n[example](missing.ts)'
  })
  assert.equal(result.fragments, 2)
  assert.deepEqual(result.errors, [
    'index.md: Guide.MD#Overview (missing heading or anchor)',
    'index.md: Guide.md (missing file)',
    'Guide.MD: missing.ts (missing file)'
  ])
})

test('a directory or a Markdown page is a link destination but cannot supply an image', () => {
  const result = check({
    'index.md': [
      '# Start', '', '[browse](art/) [jump](#start) ![icon](art/icon.svg#ok)',
      '', '<picture><source srcset="art/ 1x, art/icon.svg 2x"><img src="#start"></picture>',
      '', '![preview](notes.md)'
    ].join('\n'),
    'art/icon.svg': '', 'notes.md': '# Notes'
  })
  assert.deepEqual(result.errors, ['art/', '#start', 'notes.md'].map(url => 'index.md: ' + url + ' (expected an image file)'))
})

test('both editions must expose readable commands and actual navigation to every manifest', () => {
  const manifest = 'packages/core/vendor/ctxmux/example/manifest.json'
  const entry = other => [
    '[language](' + other + ') [docs](docs/README.md) [SDK](packages/core/README.md)',
    '[platform][ref] `amux`', '', '[ref]: ' + manifest
  ].join('\n')
  const docs = {
    'README.md': entry('README.zh-CN.md'), 'README.zh-CN.md': entry('README.md'),
    [manifest]: '', 'docs/README.md': '', 'packages/core/README.md': ''
  }
  const problems = () => checkEntryPoints(check(docs).pages, ['example'], ['amux'])
  assert.deepEqual(problems(), [])
  docs['README.md'] = '```md\n' + docs['README.md'] + '\n```\n\n![image](' + manifest + ')\n<!-- `amux` -->'
  assert.deepEqual(problems(), ['README.zh-CN.md', 'packages/core/README.md', 'docs/README.md', manifest]
    .map(target => 'README.md: expected link to file ' + target).concat('README.md: missing inline command amux'))
})

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'amux-docs-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  function put(file, contents) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), contents)
  }
  const run = () => spawnSync(process.execPath, [join(import.meta.dirname, 'verify-docs.mjs')], { cwd, encoding: 'utf8' })
  const git = (...args) => execFileSync('git', args, { cwd })
  git('init', '-q')
  put('.gitignore', 'packages/core/dist/\nprivate.md\n')
  put('packages/core/package.json', JSON.stringify({ files: ['dist'], bin: { amux: './bin/amux' } }))
  put('packages/core/src/ctxmux-artifact-contract.json', '{"sources":{"example":{}}}')
  put('packages/core/vendor/ctxmux/example/manifest.json', '{}')
  put('packages/core/README.md', '# Core')
  put('packages/core/src/guide.ts', '')
  put('packages/core/guides/modules/help.md', '[command](../../dist/guide.js)')
  put('docs/README.md', '# Start')
  for (const [file, other] of [['README.md', 'README.zh-CN.md'], ['README.zh-CN.md', 'README.md']]) {
    put(file, '[edition](' + other + ') [Core](packages/core/README.md) [docs](docs/README.md#start) ' +
      '[platform](packages/core/vendor/ctxmux/example/manifest.json) `amux`')
  }
  git('add', '.')
  return { cwd, run, put, git }
}

test('the repository command uses current Git inputs, never an ignored build or a deleted target', t => {
  const { cwd, put, run } = repository(t)
  put('private.md', '[missing](ignored.md)')
  put('extra.md', '[new](docs/README.md#start)')
  const valid = run()
  assert.equal(valid.status, 0, valid.stderr)
  put('extra.md', '[private](private.md) [lost](lost.png)')
  put('packages/core/dist/guide.js', 'obsolete')
  rmSync(join(cwd, 'packages/core/src/guide.ts'))
  rmSync(join(cwd, 'docs/README.md'))
  const invalid = run()
  assert.equal(invalid.status, 1)
  for (const target of ['private.md', 'lost.png', '../../dist/guide.js', 'docs/README.md#start']) {
    assert.ok(invalid.stderr.includes(target + ' (missing file)'), invalid.stderr)
  }
  assert.doesNotMatch(invalid.stderr, /ignored\.md/)
})

test('a directory link works for browsing but cannot stand in for a required README file target', t => {
  const { cwd, put, run } = repository(t)
  const manifest = 'packages/core/vendor/ctxmux/example/manifest.json'
  put('browse.md', '[platform files](packages/core/vendor/ctxmux/example/)')
  rmSync(join(cwd, manifest))
  put(manifest + '/other.json', '{}')
  const replaced = run()
  assert.equal(replaced.status, 1, replaced.stdout)
  assert.deepEqual(replaced.stderr.trim().split('\n'), [
    'README.md: expected link to file ' + manifest,
    'README.zh-CN.md: expected link to file ' + manifest
  ])
  rmSync(join(cwd, manifest), { recursive: true })
  put(manifest, '{}')
  const restored = run()
  assert.equal(restored.status, 0, restored.stderr)
})

test('sparse documents use the current index without hiding worktree edits or resurrecting deletions', t => {
  const { cwd, put, git, run } = repository(t)
  const guide = 'docs/原始 guide.MD'
  put(guide, '[开始](README.md#start)')
  git('add', guide)
  const full = run()
  assert.equal(full.status, 0, full.stderr)
  const skipped = [guide, 'packages/core/package.json', 'packages/core/src/ctxmux-artifact-contract.json', 'README.zh-CN.md']
  git('update-index', '--skip-worktree', ...skipped)
  for (const file of skipped) rmSync(join(cwd, file))
  const sparse = run()
  assert.equal(sparse.status, 0, sparse.stderr)
  assert.equal(sparse.stdout, full.stdout)
  for (const file of skipped) assert.equal(existsSync(join(cwd, file)), false)

  put('docs/README.md', '# Renamed')
  rmSync(join(cwd, 'packages/core/README.md'))
  const invalid = run()
  assert.equal(invalid.status, 1)
  assert.ok(invalid.stderr.includes(guide + ': README.md#start (missing heading or anchor)'), invalid.stderr)
  assert.match(invalid.stderr, /README\.zh-CN\.md: packages\/core\/README\.md \(missing file\)/)

  put(guide, '[edit](local-change.md)')
  const edited = run()
  assert.equal(edited.status, 1)
  assert.ok(edited.stderr.includes(guide + ': local-change.md (missing file)'), edited.stderr)
})

// Mutation proof for the README HTML subset: each mutant breaks one real guard in the
// implementation and must turn a behavior assertion red; the restored source must pass.
// Runs the committed owning config in an isolated copy of client-ui/src so the shared tree is never modified.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve, relative } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const parser = 'packages/client-ui/src/lib/markdown-html.ts'
const owner = 'packages/client-ui/src/lib/agent-markdown.ts'
const reading = 'packages/client-ui/src/lib/markdown-reading.ts'
const renderer = 'packages/client-ui/src/components/AgentMarkdown.tsx'
const config = 'packages/client-ui/test/markdown-html.config.mts'
const tests = ['packages/client-ui/test/markdown-html-subset.test.tsx', 'packages/client-ui/test/markdown-html-render.test.tsx', 'packages/client-ui/test/markdown-semantics.test.tsx']
const mutations = [
  { mode: 'blank-pending-image', witness: 'loads a remote HTTPS image lazily',
    path: 'packages/client-ui/src/components/MarkdownRemoteImage.tsx', from: '{!loaded && <span', to: "{state === 'failed' && <span" },
  { mode: 'unknown-element-becomes-element', witness: 'an unknown tag never swallows',
    path: parser, from: "if (!BLOCK.has(name) && !INLINE.has(name)) { emit({ kind: 'literal', source: raw }, start, end); return }", to: "if (false) { emit({ kind: 'literal', source: raw }, start, end); return }" },
  { mode: 'raw-text-script-body-parsed', witness: 'a script block keeps',
    path: parser, from: 'tokenizer.state = rawMode', to: 'rawText = null' },
  { mode: 'width-unvalidated', witness: 'validates attributes',
    path: parser, from: "if (!match) return undefined\n  const amount", to: "if (!match) return value\n  const amount" },
  { mode: 'unclosed-element-repaired', witness: 'never repairs unclosed',
    path: parser, from: "if (item.close === null || PARENT[item.name]) { visibleTags(item).forEach(visit); return }", to: "if (PARENT[item.name]) { visibleTags(item).forEach(visit); return }" },
  { mode: 'picture-ignores-media', witness: 'selects picture variants',
    path: parser, from: "if (scheme && href && !variants[scheme]) variants[scheme] = href", to: "if (href && !variants.dark) variants.dark = href" },
  { mode: 'layout-table-misclassified', witness: 'reads a td-only table',
    path: parser, from: 'const layout = rows.every(candidate => !candidate.head && candidate.cells.every(entry => !entry.header))', to: 'const layout = true' },
  { mode: 'comment-shown', witness: 'hides HTML comments',
    path: parser, from: "if (token.kind === 'comment') continue // GitHub never shows HTML comments.", to: "if (token.kind === 'comment') { top().children.push({ t: 'literal', source: token.source }); continue }" },
  { mode: 'alert-allowed-nested', witness: 'stays an ordinary quote',
    path: owner, from: 'if (!context.alertsAllowed || first?.type', to: 'if (first?.type' },
  { mode: 'alert-same-line-title', witness: 'stays an ordinary quote',
    path: owner, from: "const ALERT_MARKER = /^\\[!(note|tip|important|warning|caution)\\][\\t ]*(?:\\r?\\n|$)/iu", to: "const ALERT_MARKER = /^\\[!(note|tip|important|warning|caution)\\][\\t ]*/iu" },
  { mode: 'alert-without-body', witness: 'stays an ordinary quote',
    path: owner, from: 'if (!body.length) return null', to: 'if (false) return null' },
  { mode: 'html-not-projected', witness: 'projects every whitelisted inline element',
    path: owner, from: "if (nodes.some(node => node.type === 'html')) return htmlInlines(nodes, htmlProjection(context))", to: '' },
  { mode: 'picture-follows-nothing', witness: 'shows the picture variant',
    path: renderer, from: 'return <>{render(node.variants?.[mode] ?? node.href)}</>', to: 'return <>{render(node.href)}</>' },
  { mode: 'author-width-dropped', witness: 'renders alignment',
    path: renderer, from: "return frame ? <span key={key} className=\"md-image-frame\" data-sized=\"\" style={frame}>{content}</span> : <Fragment key={key}>{content}</Fragment>", to: 'return <Fragment key={key}>{content}</Fragment>' },
  { mode: 'alert-label-missing', witness: 'names every alert type',
    path: renderer, from: '<p className="md-alert__title"><Icon size={14} aria-hidden="true" />{label}</p>', to: '<p className="md-alert__title"><Icon size={14} aria-hidden="true" /></p>' },
  { mode: 'fragment-link-escapes-document', witness: 'opens another file for a heading',
    path: renderer, from: 'const fragment = context.documentMode && context.openWorkspaceFile ?', to: 'const fragment = context.openWorkspaceFile ?' },
  { mode: 'fragment-link-skips-root-check', witness: 'opens another file for a heading',
    path: renderer, from: 'const anchored = fragment ? classifyMarkdownLinkHref(fragment[1]!, context.workspaceRoot, context.homeDir, context.sourcePath) : null', to: "const anchored = fragment ? { index: 0, length: fragment[1]!.length, path: fragment[1]! } : null" },
  { mode: 'unclosed-raw-text-swallows-tail', witness: 'an unclosed raw-text start tag',
    path: parser, from: "if ((lastRawTextEnd.get(name) ?? -1) < end) { emit({ kind: 'literal', source: raw, rawText: name }, start, end); return }", to: '' },
  { mode: 'unclosed-raw-text-swallows-siblings', witness: 'an unclosed raw-text start tag',
    path: parser, from: "last.rawText && closedLater(index, last.rawText)", to: 'last.rawText' },
  { mode: 'nested-html-link-kept', witness: 'a link never contains another link',
    path: parser, from: "if (index > 0) { for (const implied of stack.splice(index)) implied.close ??= ''; impliedAnchorEnds++ }", to: '' },
  { mode: 'link-inside-link-label', witness: 'renders an HTML link inside',
    path: renderer, from: 'if (context.inLink) return <Fragment key={key}><Inline nodes={node.children} context={context} /></Fragment>', to: '' },
  { mode: 'link-label-keeps-nested-link', witness: 'a link label keeps only text',
    path: parser, from: 'content = unlink(children())', to: 'content = children()' },
  { mode: 'flattened-heading-in-outline', witness: 'only block-level HTML headings',
    path: parser, from: 'align, inlineDepth === 0)]', to: 'align, true)]' },
  { mode: 'quadratic-trim', witness: 'trims long HTML whitespace',
    path: parser, from: 'function trimEndHtml(text: string): string { let end = text.length; while (end > 0 && isHtmlSpace(text.charCodeAt(end - 1))) end--; return text.slice(0, end) }', to: "function trimEndHtml(text: string): string { return text.replace(/[\\t\\n\\f\\r ]+$/u, '') }" },
  { mode: 'unclosed-raw-block-reflowed', witness: 'an unclosed raw-text tag opening a block',
    path: parser, from: '  const index = nodes.findIndex(opensRawBlock)', to: '  const index = -1' },
  { mode: 'raw-text-node-rescans-suffix', witness: 'searches raw-text endings',
    path: parser, from: 'if ((lastRawTextEnd.get(name) ?? -1) < end)', to: 'if (!new RegExp(`</${name}[\\\\t\\\\n\\\\f\\\\r />]`, \'iu\').test(source.slice(end) + \' \'))' },
  { mode: 'raw-text-siblings-rescan-suffix', witness: 'searches raw-text endings',
    path: parser, from: 'const closedLater = (index: number, name: string) => (lastClosingNode.get(name) ?? -1) > index', to: 'const closedLater = (index: number, name: string) => nodes.slice(index + 1).some(node => node.type === \'html\' && new RegExp(`</${name}[\\\\t\\\\n\\\\f\\\\r />]`, \'iu\').test(node.value + \' \'))' },
  { mode: 'author-height-dropped', witness: 'retains both image dimensions',
    path: renderer, from: "...(node.height ? { height: node.height, '--md-image-height': node.height, '--md-image-width': node.width ? '100%' : 'auto' } : {})", to: '' },
  { mode: 'rejected-link-label-reclassified', witness: 'keeps rejected link labels inert',
    path: renderer, from: "if (target.kind !== 'http') return <Fragment key={key}><Inline nodes={node.children} context={labelContext} /></Fragment>", to: "if (target.kind !== 'http') return <Fragment key={key}><Inline nodes={node.children} context={context} /></Fragment>" },
  { mode: 'rejected-label-missing-from-find', witness: 'keeps rejected link labels in deferred find',
    path: reading, from: "const label = inline(node.children, true)", to: "const label = inline(node.children, false)" },
  { mode: 'rejected-label-enters-gallery', witness: 'keeps rejected link labels in deferred find',
    path: 'packages/client-ui/src/lib/conversation-image-references.ts', from: "inline(node.children, true)", to: "inline(node.children, Boolean(options.readOnlyImages))" },
  { mode: 'table-row-rescanned', witness: 'keeps table width work linear',
    path: renderer, from: "const Cell = cell.header ? 'th' : 'td'", to: "entry.cells.map(entry => entry.width?.endsWith('%') ? Number.parseFloat(entry.width) : NaN).reduce((sum, value) => sum + value, 0); const Cell = cell.header ? 'th' : 'td'" },
  { mode: 'closed-details-searchable', witness: 'offers deferred find only',
    path: reading, from: 'if (node.kind === \'details\') return node.open ? project(node.children) : []', to: "if (node.kind === 'details') return project(node.children)" },
  { mode: 'readme-anchor-inert', witness: 'navigates from README.zh-CN.md',
    path: renderer, from: "navigateWithinMarkdown(event.currentTarget, 'data-md-anchor', target.anchor)", to: 'undefined' },
  { mode: 'readme-file-inert', witness: 'navigates from README.md',
    path: renderer, from: 'openWorkspaceFile(reference.path, referenceRevealLocation(reference), event)', to: 'undefined' },
]

assert.ok(mutations.length > 0, 'No Markdown mutations selected')
await mkdir(join(root, '.tmp'), { recursive: true })
const proof = await mkdtemp(join(root, '.tmp/markdown-html-mutation-'))
const snapshot = join(proof, 'source')
try {
  await cp(join(root, 'packages/client-ui/src'), join(snapshot, 'packages/client-ui/src'), { recursive: true })
  for (const path of [...tests, config, 'package.json', 'packages/client-ui/package.json', 'README.md', 'README.zh-CN.md', 'test/fixture-values.mjs']) {
    await mkdir(join(snapshot, path, '..'), { recursive: true })
    await cp(join(root, path), join(snapshot, path))
  }
  await symlink(join(root, 'node_modules'), join(snapshot, 'node_modules'), 'dir')
  // Freeze the installed Core build once. Another workspace build may replace its dist mid-proof.
  const clientModules = join(snapshot, 'packages/client-ui/node_modules')
  await mkdir(join(clientModules, '@agentmux'), { recursive: true })
  for (const entry of await readdir(join(root, 'packages/client-ui/node_modules'))) {
    if (entry !== '@agentmux') await symlink(join(root, 'packages/client-ui/node_modules', entry), join(clientModules, entry))
  }
  const core = join(clientModules, '@agentmux/core')
  const installed = join(root, 'packages/client-ui/node_modules/@agentmux/core')
  await cp(join(installed, 'package.json'), join(core, 'package.json'))
  await cp(join(installed, 'dist'), join(core, 'dist'), { recursive: true })
  await symlink(join(installed, 'node_modules'), join(core, 'node_modules'), 'dir')

  // Check the actual collection. A passing unrelated file cannot replace a missing owner.
  async function run(mode, witness) {
    const output = join(proof, mode + '.json')
    const args = ['run', '--config', config, '--reporter=json', '--outputFile=' + output]
    if (witness) args.push(witness.file, '--testNamePattern', '^' + RegExp.escape(witness.fullName) + '$')
    const exitCode = await new Promise((done, reject) => {
      const child = spawn(join(root, 'node_modules/.bin/vitest'), args, { cwd: snapshot, stdio: ['ignore', 'ignore', 'inherit'] })
      child.on('error', reject)
      child.on('close', (code, signal) => signal ? reject(new Error(mode + ' terminated by ' + signal)) : done(code))
    })
    const { testResults } = JSON.parse(await readFile(output, 'utf8'))
    assert.deepEqual(testResults.map(file => relative(snapshot, file.name)).sort(), witness ? [witness.file] : tests.toSorted(), mode + ': owning files')
    const cases = testResults.flatMap(file => {
      assert.ok(file.assertionResults.length > 0 && !file.message, mode + ': load ' + file.name + ' ' + file.message)
      return file.assertionResults.map(test => ({ ...test, file: relative(snapshot, file.name) }))
    })
    const selected = cases.filter(test => test.status !== 'skipped')
    if (witness) {
      assert.deepEqual(selected.map(test => [test.file, test.fullName]), [[witness.file, witness.fullName]], mode + ': expected witness')
    } else {
      assert.equal(selected.length, cases.length, mode + ': skipped tests')
      assert.equal(exitCode, 0, mode + ': ' + selected.flatMap(test => test.failureMessages).join('\n'))
      assert.ok(selected.every(test => test.status === 'passed'), mode + ': every test must pass')
    }
    return { exitCode, cases, selected }
  }

  const collection = (run, file) => run.cases.filter(test => !file || test.file === file).map(test => [test.file, test.fullName]).sort()
  const green = await run('green')
  console.log('green:', green.cases.length, 'passed')
  const results = []
  for (const mutation of mutations) {
    const { mode, path, from, to } = mutation
    const matches = green.cases.filter(test => test.title.startsWith(mutation.witness))
    assert.equal(matches.length, 1, mode + ': expected one owning test')
    const [witness] = matches
    const file = join(snapshot, path), original = await readFile(file, 'utf8')
    assert.equal(original.split(from).length - 1, 1, mode + ': mutation anchor must exist exactly once')
    assert.notEqual(from, to)
    try {
      await writeFile(file, original.replace(from, () => to))
      const mutant = await run(mode, witness)
      assert.deepEqual(collection(mutant), collection(green, witness.file), mode + ': test collection changed')
      const [test] = mutant.selected
      const killed = mutant.exitCode === 1 && test.status === 'failed' && test.failureMessages.length > 0 &&
        test.failureMessages.every(message => message.startsWith('AssertionError:'))
      const failure = test.failureMessages[0]?.split('\n')[0]
      results.push({ mode, killed, file: test.file, test: test.fullName, failure })
      console.log(killed ? 'killed' : 'UNPROVEN', mode, failure ?? test.status)
    } finally {
      await writeFile(file, original)
    }
  }
  const restored = await run('restored')
  assert.deepEqual(collection(restored), collection(green), 'Restored test collection changed')
  const receipt = { green: green.cases.length, restored: restored.cases.length, results }
  await writeFile(join(root, '.tmp/markdown-html-mutation-receipt.json'), JSON.stringify(receipt, null, 2))
  assert.deepEqual(results.filter(result => !result.killed).map(result => result.mode), [], 'Missing expected behavior failure')
  console.log('all', results.length, 'mutants killed; restored', receipt.restored, 'passed')
} finally {
  await rm(proof, { recursive: true, force: true })
}

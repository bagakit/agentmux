// Static boundary only. Product tests exercise the actual protocol, including
// independent substitutions of the release label and the supported operations.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

function releasePins(source, filename = 'provider.ts') {
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true)
  const errors = []
  function visit(node) {
    if (ts.isStringLiteralLike(node) || ts.isRegularExpressionLiteral(node) || ts.isTemplateLiteralToken(node)) {
      const value = node.text.replaceAll('\\.', '.')
      // Client/plugin metadata is emitted on the wire. It is not a test of
      // the executable. Persisted protocol IDs and IP addresses stay distinct.
      const metadata = ts.isPropertyAssignment(node.parent) && node.parent.initializer === node &&
        node.parent.name.text === 'version' && /^\d+\.\d+\.\d+$/u.test(value)
      if (!metadata && /(?:^|[\s/^=<>~])v?\d+\.\d+\.\d+(?![\d.])/u.test(value)) {
        const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file))
        errors.push(filename + ':' + (line + 1) + ':' + (character + 1))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return errors
}

test('rejects release tables, comparisons and ranges while accepting protocol discriminants and metadata', () => {
  for (const sample of [
    "new Map([['0.180.0', 'native']])",
    "const blocked = new Set(['0.165.0'])",
    "if (label.trim() !== 'codex-cli 0.165.0') throw unavailable()",
    "if (satisfies(label, '>=1.2.3')) start()",
    "const exact = /^0\\.165\\.0$/u"
  ]) assert.equal(releasePins(sample).length, 1, sample)
  assert.deepEqual(releasePins(`
    // CLI 0.165.0 formerly used this protocol.
    const address = 'ws://127.0.0.1:0', metadata = { version: '1.0.0' }
    const supported = protocolVersion === 2 && methods.has('thread/start')
  `), [])
})

test('Provider implementations keep CLI release pins out of capability policy', () => {
  const errors = []
  for (const root of ['packages/providers/src', 'packages/core/src/providers']) {
    for (const name of readdirSync(root, { recursive: true })) {
      if (!/\.[cm]?[jt]sx?$/u.test(name) || /\.(test|spec|d)\.ts$/u.test(name)) continue
      const filename = join(root, name)
      errors.push(...releasePins(readFileSync(filename, 'utf8'), filename))
    }
  }
  assert.deepEqual(errors, [], 'Use the native operation contract. Move release-specific examples to fixtures.\n' + errors.join('\n'))
})

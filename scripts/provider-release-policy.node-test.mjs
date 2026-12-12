// Static boundary only. Product tests exercise the actual protocol, including
// independent substitutions of the release label and the supported operations.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Recognize standalone version fields and named client/plugin descriptors.
// A table row gets no exemption just for using the same field name.
function metadataField(node) {
  const field = node.parent, object = field.parent
  return (ts.isPropertyAssignment(field) && field.initializer === node || ts.isShorthandPropertyAssignment(field)) &&
    field.name.text === 'version' && (object.properties.length === 1 || object.properties.some(p => p.name?.text === 'name')) &&
    !ts.findAncestor(object.parent, p => ts.isCallExpression(p) ? 'quit' : ts.isArrayLiteralExpression(p))
}

// Extracting the version into a local constant should preserve the exemption
// only when every use still writes metadata.
function metadataOnly(node, file) {
  if (metadataField(node)) return true
  const declaration = node.parent
  if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return false
  let emitted = false
  function otherUse(ref) {
    if (ts.isIdentifier(ref) && ref.text === declaration.name.text) {
      if (metadataField(ref)) emitted = true
      else if (ref.parent.name !== ref) return true
    }
    return ts.forEachChild(ref, otherUse)
  }
  return !otherUse(file) && emitted
}

function releasePins(source, filename = 'provider.ts') {
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true)
  const errors = []
  function visit(node) {
    if (ts.isStringLiteralLike(node) || ts.isRegularExpressionLiteral(node) || ts.isTemplateLiteralToken(node)) {
      const value = node.text.replaceAll('\\.', '.')
      const call = node.parent
      const prefix = ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'startsWith'
      // Exclude dotted IPv4 addresses and two-part protocol IDs.
      const pin = /(?:^|[^\w.])v?\d+\.\d+\.\d*(?![\d.])/u.exec(value)
      const metadata = pin?.[0] === value && ts.isStringLiteralLike(node) && metadataOnly(node, file)
      if (!metadata && (pin || prefix && /(?:^|\s)v?\d+\.\d*$/u.test(value))) {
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
    "new Map([['0.163.0', 'direct']])",
    "if (release === '0.165.0') return { create: false, resume: true }",
    "const table = [{ version: '0.165.0', allowed: true }]; table.find(row => row.version === release)",
    "const table = [{ name, version: '0.165.0' } as const]; table.some(row => row.version === release)",
    "const policy = { version: '0.165.0', allowed: true }; if (policy.version === release) start()",
    "const version = '0.165.0'; const metadata = { version }; if (release === version) start()",
    "if (release.startsWith('0.165.')) start()",
    "if (label.startsWith('codex-cli 0.165')) start()",
    "const blocked = new Set(['0.165.0'])",
    "if (label.trim() !== 'codex-cli 0.165.0') throw unavailable()",
    "if (satisfies(label, '>=1.2.3')) start()",
    "const exact = /^0\\.165\\.0$/u"
  ]) assert.equal(releasePins(sample).length, 1, sample)
  assert.deepEqual(releasePins(`
    // CLI 0.165.0 formerly used this protocol.
    const address = 'ws://127.0.0.1:0', metadata = { version: '1.0.0' }
    const version = '1.0.0', clientInfo = { name, version }
    const pluginVersion = '1.0.0', manifest = { name, version: pluginVersion }
    const wire = { jsonrpc: '2.0', protocolId: 'codex-app-server-v2-0.163' }
    const local = host.startsWith('127.0.0.1') && correlation.startsWith('amux-input-v1.')
    log(clientInfo.version)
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

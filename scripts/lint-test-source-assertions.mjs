import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import ts from 'typescript'

const scriptExtension = /\.[cm]?[jt]sx?$/
const testOrFixture = /(?:^|\/)(?:tests?|__tests__|fixtures|__fixtures__)\/|\.(?:node-test|test|spec)\./
const verificationScript = /(?:^|\/)scripts\/(?:.*\/)?(?:audit|verify|prepare)-[^/]+$/
const repositorySource = /^(?:scripts|(?:apps|packages)\/[^/]+\/(?:src|scripts))\//
const sourceReaders = new Set(['readFile', 'readFileSync'])
const fsModules = new Set(['node:fs', 'node:fs/promises', 'fs', 'fs/promises'])
const textMethods = new Set(['slice', 'substring', 'trim', 'replace', 'replaceAll'])
const expectMatchers = new Set(['toContain', 'toMatch'])
const assertMatchers = new Set(['match', 'doesNotMatch'])

function git(args, cwd = process.cwd()) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: Infinity, stdio: ['ignore', 'pipe', 'pipe'] })
}

function candidateFiles(root, all, base) {
  const tracked = all
    ? git(['ls-files', '--cached', '-z'], root)
    : git(['diff', '--name-only', '--no-renames', '--diff-filter=ACMRT', '-z', base, '--'], root)
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z'], root)
  return [...new Set((tracked + untracked).split('\0'))].filter(file =>
    scriptExtension.test(file) && (testOrFixture.test(file) || verificationScript.test(file))
  ).sort()
}

function scan(root, file, text) {
  if (!text.includes('readFile')) return []
  const syntax = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  // Bind local declarations and import aliases without loading the project's module graph.
  const options = { allowJs: true, noLib: true, noResolve: true }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = name => name === file ? syntax : undefined
  const checker = ts.createProgram([file], options, host).getTypeChecker()
  const declaration = node => checker.getSymbolAtLocation(node)?.declarations?.[0]

  function imported(node) {
    if (ts.isPropertyAccessExpression(node)) {
      const owner = imported(node.expression)
      if (owner?.name === '*' || owner?.name === 'default') return { module: owner.module, name: node.name.text }
    }
    if (!ts.isIdentifier(node)) return undefined
    const binding = declaration(node)
    if (!binding) return undefined
    if (ts.isImportSpecifier(binding)) {
      return { module: binding.parent.parent.parent.moduleSpecifier.text, name: (binding.propertyName ?? binding.name).text }
    }
    if (ts.isNamespaceImport(binding)) return { module: binding.parent.parent.moduleSpecifier.text, name: '*' }
    if (ts.isImportClause(binding)) return { module: binding.parent.moduleSpecifier.text, name: 'default' }
    return undefined
  }

  function constant(node) {
    const binding = ts.isIdentifier(node) && declaration(node)
    if (binding && ts.isVariableDeclaration(binding) && (binding.parent.flags & ts.NodeFlags.Const)) return binding.initializer
    return undefined
  }

  function localSourcePath(node, seen = new Set()) {
    if (!node || seen.has(node)) return undefined
    seen.add(node)
    if (ts.isIdentifier(node)) return localSourcePath(constant(node), seen)
    if (ts.isCallExpression(node)) {
      const callee = imported(node.expression)
      if ((callee?.module === 'node:url' || callee?.module === 'url') && callee.name === 'fileURLToPath') {
        return localSourcePath(node.arguments[0], seen)
      }
    }
    if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 'URL' || declaration(node.expression)) return undefined
    const [path, base] = node.arguments ?? []
    if (!path || !ts.isStringLiteralLike(path) || !base || !ts.isPropertyAccessExpression(base) || base.name.text !== 'url' ||
        !ts.isMetaProperty(base.expression) || base.expression.keywordToken !== ts.SyntaxKind.ImportKeyword) return undefined
    let destination
    try {
      destination = fileURLToPath(new URL(path.text, pathToFileURL(resolve(root, file))))
    } catch {
      return undefined
    }
    const relativePath = relative(root, destination).split(sep).join('/')
    if (!isAbsolute(relativePath) && repositorySource.test(relativePath) && scriptExtension.test(relativePath) && !testOrFixture.test(relativePath)) {
      return relativePath
    }
    return undefined
  }

  function readSource(node, seen = new Set()) {
    if (!node || seen.has(node)) return undefined
    seen.add(node)
    if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node)) return readSource(node.expression, seen)
    if (ts.isIdentifier(node)) return readSource(constant(node), seen)
    if (!ts.isCallExpression(node)) return undefined
    const callee = node.expression
    const binding = imported(callee)
    if (binding && fsModules.has(binding.module) && sourceReaders.has(binding.name)) return localSourcePath(node.arguments[0])
    if (ts.isPropertyAccessExpression(callee) && textMethods.has(callee.name.text)) return readSource(callee.expression, seen)
    const helper = ts.isIdentifier(callee) && declaration(callee)
    if (helper && ts.isFunctionDeclaration(helper) && helper.body) {
      const returns = helper.body.statements.filter(ts.isReturnStatement)
      if (returns.length === 1) return readSource(returns[0].expression, seen)
    }
    return undefined
  }

  const textPattern = node => node && (ts.isStringLiteralLike(node) || ts.isRegularExpressionLiteral(node))
  function assertionSubject(call) {
    const { expression, arguments: args } = call
    const assertion = imported(expression)
    if (assertion && /^(?:node:)?assert(?:\/strict)?$/.test(assertion.module) && assertMatchers.has(assertion.name) && textPattern(args[1])) return args[0]
    if (!ts.isPropertyAccessExpression(expression) || !expectMatchers.has(expression.name.text) || !textPattern(args[0])) return undefined
    let receiver = expression.expression
    if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'not') receiver = receiver.expression
    if (ts.isCallExpression(receiver)) {
      const callee = receiver.expression
      const expectation = imported(callee)
      if (expectation?.module === 'vitest' && expectation.name === 'expect' ||
          ts.isIdentifier(callee) && callee.text === 'expect' && !declaration(callee)) return receiver.arguments[0]
    }
    return undefined
  }

  const warnings = []
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const source = readSource(assertionSubject(node))
      if (source) {
        const { line, character } = syntax.getLineAndCharacterOfPosition(node.getStart(syntax))
        warnings.push(`${file}:${line + 1}:${character + 1}: warning [test-source-assertion] Compares text from ${source}. Review the static contract or verify behavior through the consumer.`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(syntax)
  return warnings
}

function main() {
  const { values } = parseArgs({ options: { all: { type: 'boolean' }, base: { type: 'string' }, help: { type: 'boolean' } } })
  if (values.help) {
    console.log('Usage: pnpm lint:test-source-assertions [--base REF | --all]\nDefault: inspect changed and untracked test or verification files relative to HEAD. Findings are advisory.')
    return
  }
  if (values.all && values.base !== undefined) throw new Error('Choose either --base or --all.')
  const root = git(['rev-parse', '--show-toplevel']).trimEnd()
  const base = values.all ? null : git(['rev-parse', '--verify', '--end-of-options', `${values.base ?? 'HEAD'}^{commit}`], root).trim()
  let scanned = 0
  let warnings = 0
  for (const file of candidateFiles(root, values.all, base)) {
    const path = resolve(root, file)
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue
    scanned++
    for (const warning of scan(root, file, readFileSync(path, 'utf8'))) {
      console.log(warning)
      warnings++
    }
  }
  console.log(`Test source assertions: ${warnings} warning(s) across ${scanned} selected file(s).`)
}

try {
  main()
} catch (error) {
  console.error(`Test source assertions: ${error.message}`)
  process.exitCode = 2
}

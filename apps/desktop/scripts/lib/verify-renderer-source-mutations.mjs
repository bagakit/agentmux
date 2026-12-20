import { fixturePath as _hygiene_fixturePath } from "./fixture-values.mjs"
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'

/** The private run and any consumer of its receipt must bind the same build inputs. */
export function rendererMutationInputs({ tests, sources, owningConfig }) {
  const identity = sources.includes('vitest.config.ts')
    ? ['vitest.dist-freshness.ts', 'scripts/package-build-identity.mjs', 'pnpm-lock.yaml'] : []
  return [...new Set([...tests, ...sources, ...identity, ...(owningConfig ? [owningConfig] : [])])]
}

/** Run exact Renderer tests against private copied sources; never mutate the shared worktree. */
export async function verifyRendererSourceMutations({ name, tests, sources, mutations, evidenceRoot, owningConfig, workspacePackages, desktopSources = true, phaseEnv }) {
  const root = resolve(import.meta.dirname, '../../../..')
  const evidence = evidenceRoot ? join(evidenceRoot, name) : join(root, '.tmp', name)
  const digest = bytes => createHash('sha256').update(bytes).digest('hex')
  const inputs = rendererMutationInputs({ tests, sources, owningConfig })
  const original = new Map(await Promise.all(inputs.map(async file => [file, await readFile(join(root, file))])))
  const hashes = values => Object.fromEntries([...values].map(([file, bytes]) => [file, digest(bytes)]))
  const receipt = { schema: 'agentmux.renderer-source-mutation.v1', passed: false, name,
    sourceBefore: hashes(original), sharedTreeMutations: 0, runtimeControl: [], cases: [] }
  // Explicit evidence reuse verifies the same definitions, exact source/test bytes and real RED/GREEN logs.
  // A changed input rejects reuse; it never substitutes a pass for a new mutation run.
  if (process.env.AGENTMUX_MUTATION_RECEIPTS) {
    const paths = JSON.parse(process.env.AGENTMUX_MUTATION_RECEIPTS)
    assert.ok(Array.isArray(paths) && paths.length > 0)
    const records = await Promise.all(paths.map(async path => ({ path: resolve(path), saved: JSON.parse(await readFile(resolve(path), 'utf8')) })))
    const matching = records.filter(({ saved }) => saved.name === name &&
      JSON.stringify(saved.cases?.map(({ label, file, before, after }) => ({ label, file, before, after }))) === JSON.stringify(mutations))
    assert.equal(matching.length, 1, 'Explicit receipt list must contain exactly one proof for these mutation definitions.')
    const { path, saved } = matching[0]
    assert.equal(saved.schema, receipt.schema); assert.equal(saved.passed, true)
    assert.equal(saved.sharedTreeMutations, 0); assert.deepEqual(saved.runtimeControl, [])
    assert.equal(saved.cleanup?.copyRemoved, true); assert.ok(mutations.length > 0)
    assert.deepEqual(saved.sourceBefore, receipt.sourceBefore)
    assert.deepEqual(saved.sourceAfter, receipt.sourceBefore); assert.deepEqual(saved.copyAfter, receipt.sourceBefore)
    assert.deepEqual(saved.cases.map(({ label, file, before, after }) => ({ label, file, before, after })), mutations)
    const baseline = await readFile(join(dirname(path), 'baseline-green.log'), 'utf8')
    assert.match(baseline, /Tests\s+[1-9]\d* passed/); assert.doesNotMatch(baseline, /Tests\s+[1-9]\d* failed/)
    for (const item of saved.cases) {
      const source = original.get(item.file).toString()
      assert.equal(source.split(item.before).length - 1, 1)
      assert.ok(item.exit > 0); assert.equal(item.restore.exit, 0)
      assert.ok(item.loaded.file?.endsWith(join(sep, item.file)))
      assert.equal(item.restore.loaded.file, item.loaded.file)
      assert.equal(item.loaded.sha256, digest(source.replace(item.before, item.after)))
      assert.equal(item.restore.loaded.sha256, receipt.sourceBefore[item.file])
      const red = await readFile(join(dirname(path), item.log), 'utf8')
      assert.match(red, /AssertionError/); assert.match(red, /Tests\s+[1-9]\d* failed/)
      const green = await readFile(join(dirname(path), item.restore.log), 'utf8')
      assert.match(green, /Tests\s+[1-9]\d* passed/); assert.doesNotMatch(green, /Tests\s+[1-9]\d* failed/)
      const redLoad = JSON.parse(await readFile(join(dirname(path), `${item.label}-red-loaded.json`), 'utf8'))
      const greenLoad = JSON.parse(await readFile(join(dirname(path), `${item.label}-restore-green-loaded.json`), 'utf8'))
      assert.deepEqual(redLoad, item.loaded); assert.deepEqual(greenLoad, item.restore.loaded)
    }
    console.log(JSON.stringify({ passed: true, exactEvidenceReused: true, mutants: mutations.length, receipt: path }))
    return path
  }
  const copy = await realpath(await mkdtemp(_hygiene_fixturePath("tmp/amx-renderer-mutation-")))
  let observedSource = null
  const run = async label => {
    await writeFile(join(copy, 'current-load.json'), JSON.stringify(observedSource ? { file: join(copy, observedSource), load: join(evidence, `${label}-loaded.json`) } : null))
    const args = ['exec', 'vitest', 'run', ...tests, '--config', join(copy, 'vitest.mutation.config.mts'), '--maxWorkers=1']
    const cache = await mkdtemp(join(copy, 'run-cache-'))
    let result
    try {
      result = await new Promise((yes, no) => {
        const child = spawn('pnpm', args, { cwd: copy, env: { ...process.env, ...phaseEnv?.(label, evidence), TMPDIR: cache, TEMP: cache, TMP: cache, pnpm_config_verify_deps_before_run: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] })
        let output = ''
        child.stdout.on('data', bytes => { output += bytes }); child.stderr.on('data', bytes => { output += bytes })
        child.on('error', no); child.on('close', (code, signal) => yes({ code, signal, output }))
      })
    } finally { await rm(cache, { recursive: true, force: true }) }
    await writeFile(join(evidence, `${label}.log`), result.output)
    return { ...result, log: `${label}.log` }
  }
  try {
    await mkdir(evidence, { recursive: true })
    // Request filesystem copy-on-write; private inodes and byte verification stay unchanged.
    for (const file of ['package.json', 'tsconfig.base.json', 'vitest.setup.ts']) await cp(join(root, file), join(copy, file), { mode: fsConstants.COPYFILE_FICLONE })
    await symlink(join(root, 'node_modules'), join(copy, 'node_modules'))
    const packageDirectories = workspacePackages ?? ['packages/core', 'packages/browser', 'packages/layout', 'packages/demand', 'packages/client-ui', 'packages/git',
      'packages/identity', 'packages/relay', 'packages/diagnostic-evidence', 'packages/capsule', 'packages/editor-extensions',
      'packages/providers', 'packages/conversation', 'packages/message-engine', 'packages/connectors', 'packages/terminal-semantics', 'apps/host', 'apps/mobile']
    for (const directory of packageDirectories) {
      const destination = join(copy, directory)
      await mkdir(destination, { recursive: true })
      for (const entry of await readdir(join(root, directory))) {
        if (['node_modules', 'vendor'].includes(entry)) continue
        await cp(join(root, directory, entry), join(destination, entry), { recursive: true, mode: fsConstants.COPYFILE_FICLONE })
      }
      if (directory !== 'apps/host') await symlink(join(root, directory, 'node_modules'), join(destination, 'node_modules'))
    }
    // Host imports must resolve to the same private workspace copies as the Renderer.
    if (packageDirectories.includes('apps/host')) {
      const hostModules = join(copy, 'apps/host/node_modules')
      await mkdir(join(hostModules, '@agentmux'), { recursive: true })
      for (const entry of await readdir(join(root, 'apps/host/node_modules'))) {
        if (entry !== '@agentmux') await symlink(join(root, 'apps/host/node_modules', entry), join(hostModules, entry))
      }
      for (const directory of packageDirectories) await symlink(join(copy, directory), join(hostModules, '@agentmux', directory.split('/')[1]))
    }
    const desktop = join(copy, 'apps/desktop')
    await mkdir(desktop, { recursive: true })
    // Owning configs and real product tests import their original fixtures/helpers.
    // Keep that graph intact rather than making each caller list its transitive imports.
    for (const file of desktopSources ? ['src', 'resources', 'package.json', 'tsconfig.json', 'test', 'scripts/fixtures', 'scripts/lib'] : []) await cp(join(root, 'apps/desktop', file), join(desktop, file), { recursive: true, mode: fsConstants.COPYFILE_FICLONE })
    await mkdir(join(desktop, 'node_modules/@agentmux'), { recursive: true })
    for (const entry of await readdir(join(root, 'apps/desktop/node_modules'))) {
      if (entry !== '@agentmux') await symlink(join(root, 'apps/desktop/node_modules', entry), join(desktop, 'node_modules', entry))
    }
    for (const directory of packageDirectories) await symlink(join(copy, directory), join(desktop, 'node_modules/@agentmux', directory.split('/')[1]))
    for (const [file, bytes] of original) { await mkdir(dirname(join(copy, file)), { recursive: true }); await writeFile(join(copy, file), bytes) }
    await writeFile(join(copy, 'vitest.mutation.config.mts'), `${owningConfig ? `import owning from './${owningConfig}';\n` : 'const owning = {};\n'}import { defineConfig } from 'vitest/config';
import { readFileSync, writeFileSync } from 'node:fs'; import { createHash } from 'node:crypto';
export default defineConfig({ ...owning, resolve: { ...owning.resolve, conditions: ['browser', 'import', 'default'] }, ssr: { ...owning.ssr, noExternal: ['@agentmux/client-ui'], resolve: { conditions: ['browser', 'import', 'default'] } }, define: { ...owning.define, __AGENTMUX_WEB_PREVIEW__: 'true' },
plugins: [...(owning.plugins ?? []), { name: 'actual-private-source-load', enforce: 'pre', transform(source, id) { const target = JSON.parse(readFileSync(${JSON.stringify(join(copy, 'current-load.json'))}, 'utf8')); if (target && id === target.file) writeFileSync(target.load, JSON.stringify({ file: id, sha256: createHash('sha256').update(source).digest('hex') })); } }],
test: { ...owning.test, server: { ...owning.test?.server, sourcemap: false, deps: { inline: ['@agentmux/client-ui'] } }, include: ${JSON.stringify(tests)}, setupFiles: [...new Set([...(Array.isArray(owning.test?.setupFiles) ? owning.test.setupFiles : owning.test?.setupFiles ? [owning.test.setupFiles] : []), ${JSON.stringify(join(copy, 'vitest.setup.ts'))}])] } });\n`)
    assert.ok(mutations.length > 0, 'A mutation verification must select actual cases.')
    const baseline = await run('baseline-green')
    assert.equal(baseline.code, 0, baseline.output)
    for (const { label, file, before, after } of mutations) {
      const source = original.get(file).toString()
      assert.equal(source.split(before).length - 1, 1, `Unique mutation anchor: ${label}`)
      observedSource = file
      try {
        await writeFile(join(copy, file), source.replace(before, after))
        const red = await run(`${label}-red`)
        assert.ok(red.code > 0 && red.signal === null, red.output)
        assert.match(red.output, /AssertionError/)
        assert.match(red.output, /Tests\s+[1-9]\d* failed/)
        const loaded = JSON.parse(await readFile(join(evidence, `${label}-red-loaded.json`), 'utf8'))
        assert.equal(loaded.file, join(copy, file)); assert.equal(loaded.sha256, digest(source.replace(before, after)))
        receipt.cases.push({ label, file, before, after, exit: red.code, log: red.log, loaded })
      } finally { await writeFile(join(copy, file), original.get(file)) }
      const green = await run(`${label}-restore-green`)
      assert.equal(green.code, 0, green.output)
      const loaded = JSON.parse(await readFile(join(evidence, `${label}-restore-green-loaded.json`), 'utf8'))
      assert.equal(loaded.file, join(copy, file)); assert.equal(loaded.sha256, digest(original.get(file)))
      receipt.cases.at(-1).restore = { exit: green.code, log: green.log, loaded }
      console.log(`PASS ${label}: actual loaded AssertionRED -> restoreGREEN`)
    }
    receipt.sourceAfter = hashes(new Map(await Promise.all(inputs.map(async file => [file, await readFile(join(root, file))]))))
    assert.deepEqual(receipt.sourceAfter, receipt.sourceBefore)
    receipt.copyAfter = hashes(new Map(await Promise.all(inputs.map(async file => [file, await readFile(join(copy, file))]))))
    assert.deepEqual(receipt.copyAfter, receipt.sourceBefore)
    receipt.passed = true
  } catch (error) { receipt.failure = { message: error.message, stack: error.stack } }
  finally {
    await rm(copy, { recursive: true, force: true })
    receipt.cleanup = { copyRemoved: true }
    await writeFile(join(evidence, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`)
  }
  assert.equal(receipt.passed, true, receipt.failure?.message)
  const path = join(evidence, 'receipt.json')
  console.log(JSON.stringify({ passed: true, mutants: receipt.cases.length, receipt: path }))
  return path
}

import { resolve } from 'node:path'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { defineConfig } from 'vitest/config'

export const managedHookRuntimeMutants = {
  'cleanup-after-worker-publication': {
    from: 'if (staged) remember(description.workers, destination, staged)',
    to: 'if (staged) remember(description.workers, destination, staged); await rm(temporary, { force: true })',
    test: 'publishes a worker without post-rename cleanup'
  },
  'reuse-masked-worker-address': {
    from: "'worker-v2\\0' + workerMode.toString(8)",
    to: 'workerMode.toString(8)',
    test: 'keeps worker checks local to each root'
  },
  'skip-worker-parent-sync': {
    from: 'await syncDirectory(parent)\n      remember(description.workers',
    to: 'remember(description.workers',
    test: 'confirms cold worker and interpreter parents'
  },
  'skip-interpreter-parent-sync': {
    from: 'await syncDirectory(dirname(directory))\n      remember(interpreter.validated',
    to: 'remember(interpreter.validated',
    test: 'confirms cold worker and interpreter parents'
  },
  'drop-borrowed-admission': {
    from: 'current.cleanupIssue = `The Hook is ready.',
    to: 'throw error; current.cleanupIssue = `The Hook is ready.',
    test: 'keeps a borrowed admission'
  },
  'forget-alternating-root': {
    from: 'if (locations.size > 8)',
    to: 'if (locations.size > 1)',
    test: 'admits warm Runs without scanning unrelated generations'
  },
  'mask-interpreter-links': {
    from: "['-cRp', root.from, join(temporary, root.to)]",
    to: "['-cR', root.from, join(temporary, root.to)]",
    test: 'retains the actual Electron Framework'
  },
  'mask-hook-worker': {
    from: 'await file.chmod(description.workerMode)',
    to: 'void description.workerMode',
    test: 'preserves executable and worker permission modes'
  },
  'leak-unsynced-publication': {
    from: 'await confirmAdmission(parent, publication)',
    to: 'await syncDirectory(parent)',
    test: 'rolls back only a new undispatched reference after joining sync failure'
  },
  'leak-unsynced-admission': {
    from: 'await confirmAdmission(references, directory === destination ? publication : undefined)',
    to: 'await syncDirectory(references)',
    test: 'rolls back only a new undispatched reference after warm sync failure'
  },
  'rediscover-warm-generation': {
    from: 'if (last && managedInterpreterName.test(basename(last.path)))',
    to: 'if (false && last && managedInterpreterName.test(basename(last.path)))',
    test: 'admits warm Runs without scanning unrelated generations'
  },
  'sweep-unrelated-generations': {
    from: 'if (uses.length && !retired.size && !reconcile) return',
    to: 'if (false) return',
    test: 'releases only the confirmed interpreter'
  },
  'source-paths': {
    from: '    return { ...admission, nodePath: join(directory, value.interpreter.executable), runnerPath }',
    to: '    return { nodePath: source!.executablePath, runnerPath: source!.workerPath }',
    test: 'runs the real bundled worker'
  },
  'unretained-worker': {
    from: '    const runnerPath = await sharePublication(workerPublications, join(workers, value.workerIdentity), () => publishWorker(workers, value))',
    to: '    const runnerPath = source!.workerPath',
    test: 'runs the real bundled worker'
  },
  'framework-omitted': {
    from: "for (const framework of frameworks)",
    to: "for (const framework of [...frameworks].filter(name => name !== 'Electron Framework.framework'))",
    test: 'retains the actual Electron Framework'
  },
  'reap-shared-interpreter': {
    from: "if ((error as NodeJS.ErrnoException).code === 'ENOTEMPTY') return",
    to: "if ((error as NodeJS.ErrnoException).code === 'ENOTEMPTY') { await rm(directory, { recursive: true, force: true }); return }",
    test: 'reclaims a shared interpreter'
  },
  'keep-retired-reference': {
    from: 'try { await rmdir(join(references, marker)) }',
    to: 'try { await lstat(join(references, marker)) }',
    test: 'reclaims a shared interpreter'
  },
  'interpreter-per-worker': {
    from: "publishInterpreter(join(root, 'interpreters'), value.interpreter)",
    to: "publishInterpreter(join(root, 'interpreters', value.workerIdentity), value.interpreter)",
    test: 'retains both immutable worker revisions'
  },
  'worker-per-run': {
    from: 'sharePublication(workerPublications, join(workers, value.workerIdentity),',
    to: 'sharePublication(workerPublications, key,',
    test: 'shares cold and warm publication work across 8 independent Runs'
  },
  'rescan-per-run': {
    from: 'const admitted = await admitExistingInterpreter(current.directory, interpreter, use)',
    to: 'interpreter.validated.clear(); const admitted = null',
    test: 'shares cold and warm publication work across 8 independent Runs'
  },
  'borrow-run-admission': {
    from: 'const admitted = await admitExistingInterpreter(current.directory, interpreter, use)',
    to: 'const admitted = current',
    test: 'shares cold and warm publication work across 8 independent Runs'
  },
  'ignore-retired-directory': {
    from: "if ((error as NodeJS.ErrnoException).code === 'EINVAL' &&",
    to: 'if (false &&',
    test: 'retries admission after concurrent removal with EINVAL'
  },
  'skip-cold-publication-lock': {
    from: 'const claim = use && await claimColdPublication(parent, interpreter.identity)',
    to: 'const claim = false ? await claimColdPublication(parent, interpreter.identity) : undefined',
    test: 'publishes one managed generation for two cold processes'
  }
} as const

/** Both the Vitest owner and the independent publisher helper load this same edit. */
export function mutateManagedHookRuntime(source: string, path: string, stage: 'vitest-owner' | 'esbuild-owner'): string {
  const mutation = process.env.AGENTMUX_HOOK_RUNTIME_MUTATION
  let loaded = source
  if (mutation) {
    const edit = managedHookRuntimeMutants[mutation as keyof typeof managedHookRuntimeMutants]
    if (!edit) throw new Error(`Unknown managed Hook runtime mutation: ${mutation}`)
    if (source.split(edit.from).length !== 2) throw new Error(`Missing unique production mutation target: ${mutation}`)
    loaded = source.replace(edit.from, edit.to)
  }
  if (process.env.AGENTMUX_HOOK_RUNTIME_LOADED) {
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    appendFileSync(process.env.AGENTMUX_HOOK_RUNTIME_LOADED, JSON.stringify({ path, stage,
      mutation: mutation ?? null, sourceSHA256: hash(source), loadedSHA256: hash(loaded), bytes: Buffer.byteLength(loaded) }) + '\n')
  }
  return loaded
}

const runtimeOwner = resolve(import.meta.dirname, '../src/managed-hook-runtime.ts')
export default defineConfig({
  root: resolve(import.meta.dirname, '../../..'),
  resolve: { alias: [{ find: /^@agentmux\/identity$/, replacement: resolve(import.meta.dirname, '../../identity/src/index.ts') }] },
  plugins: [{ name: 'managed-hook-runtime-owner', enforce: 'pre', transform(source, id) {
    const path = id.split('?')[0]
    if (path !== runtimeOwner) return
    const code = mutateManagedHookRuntime(source, path, 'vitest-owner')
    return code === source ? undefined : { code, map: null }
  } }],
  test: {
    include: ['packages/core/test/managed-hook-runtime.test.ts'],
    exclude: [],
    passWithNoTests: false,
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 30_000,
    hookTimeout: 30_000
  }
})

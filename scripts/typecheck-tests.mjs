import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { getHeapStatistics } from 'node:v8'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import ts from 'typescript'

const format = diagnostics => ts.formatDiagnostics(diagnostics, {
  getCurrentDirectory: process.cwd, getCanonicalFileName: file => file, getNewLine: () => '\n'
})

function checkBatch({ config, start, declarations }) {
  const parsed = ts.getParsedCommandLineOfConfigFile(config, { noEmit: true }, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic(diagnostic) { throw new Error(format([diagnostic])) }
  })
  if (parsed.errors.length) throw new Error(format(parsed.errors))
  const hash = createHash('sha256').update(JSON.stringify([parsed.fileNames, parsed.options]))
  const host = ts.createCompilerHost(parsed.options)
  const { readFile, fileExists, realpath, directoryExists } = host
  const record = (path, value) => {
    hash.update(JSON.stringify([path, value]))
    return value
  }
  host.readFile = (path, encoding) => {
    const contents = readFile(path, encoding)
    return path.endsWith('/package.json') ? record(path, contents) : contents
  }
  host.fileExists = path => record(path, fileExists(path))
  host.directoryExists = path => record(path, directoryExists(path))
  host.realpath = path => record(path, realpath(path))
  const program = ts.createProgram(parsed.fileNames, parsed.options, host)
  Object.assign(host, { readFile, fileExists, realpath, directoryExists })
  const files = program.getSourceFiles()
  for (const file of files) hash.update(file.fileName).update('\0').update(file.text).update('\0')
  const limit = getHeapStatistics().heap_size_limit * 0.8
  if (process.memoryUsage().heapUsed >= limit) throw new Error('Loading the type graph exhausted the batch budget')
  const diagnostics = declarations || start ? [] : [
    ...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()
  ]
  let next = start
  for (; next < files.length; next++) {
    if (next > start && getHeapStatistics().used_heap_size >= limit) break
    const file = files[next]
    if (declarations) diagnostics.push(...program.getDeclarationDiagnostics(file))
    else diagnostics.push(...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file))
  }
  const results = ts.sortAndDeduplicateDiagnostics(diagnostics)
  return { next, total: files.length, roots: parsed.fileNames.length, input: hash.digest('hex'),
    emitsDeclarations: parsed.options.declaration || parsed.options.composite,
    count: results.length, diagnostics: format(results) }
}

async function check(config) {
  let start = 0, input, declarations = false
  let count = 0
  for (;;) {
    const worker = new Worker(import.meta.filename, {
      workerData: { config, start, declarations }, resourceLimits: { maxOldGenerationSizeMb: 8192 }
    })
    let batch
    worker.once('message', result => { batch = result })
    const [exit] = await once(worker, 'exit')
    if (exit || !batch || batch.next <= start) throw new Error(`Compiler stopped at file ${start}`)
    if (input && input !== batch.input) throw new Error('Typecheck inputs changed between batches')
    input = batch.input
    if (batch.count) process.stderr.write(batch.diagnostics)
    count += batch.count
    console.log(`Checked ${batch.next}/${batch.total} ${declarations ? 'declarations' : 'files'} from ${batch.roots} roots, ${count} diagnostics`)
    start = batch.next
    if (start === batch.total) {
      if (count || declarations || !batch.emitsDeclarations) return count
      declarations = true
      start = 0
    }
  }
}

if (!isMainThread) parentPort.postMessage(checkBatch(workerData))
else if (await check(resolve(process.argv[2]))) process.exitCode = 1

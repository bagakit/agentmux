import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, symlink, unlink, rm, copyFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { relative, resolve, join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const evidence = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(tmpdir(), 'amux-ssh-cold-evidence-'))
await mkdir(evidence, { recursive: true })
const candidate = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const desktop = join(root, 'apps/desktop'), fixture = join(desktop,'scripts/fixtures/file-surface-quality/visual')
const require = createRequire(join(desktop,'package.json'))
const { build } = await import(pathToFileURL(require.resolve('vite')).href)
const { runProbeProcess, listProbeProcesses, signalOwnedProbeProcess } = await import(pathToFileURL(join(desktop,'scripts/probe-process.mjs')).href)
const esbuild = createRequire(require.resolve('vite'))('esbuild')
const temporary = await mkdtemp(join(tmpdir(), 'amux-ssh-cold-'))
const profile = join(temporary,'profile'), original = join(temporary,'original'), replacement = join(temporary,'replacement')
const workspace = join(temporary,'workspace'), outDir = join(temporary,'out')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const main = join(fixture, 'ssh-cold-main.cjs')
const realSsh = process.env.AGENTMUX_REAL_SSH_ROUTE_E2E === '1'
const report = { candidate, completed: false, temporary, sourceHashes:{}, processes:[],
  boundary: 'Private Electron processes, production File Workbench, native WorkbenchUserStateStore SQLite and Core spatial store, production preload and Files owner, private Main bindings.',
  transport: realSsh ? 'Actual loopback OpenSSH with isolated ephemeral credentials' : 'Production SSH command serialization with a local controlled hop' }
const sha = async file => hash(await readFile(file))
let sshFixture
try {
  for (const directory of [profile,original,replacement]) await mkdir(directory,{recursive:true})
  const samples = {
    [original]: {'clean.txt':'Original SSH clean content\n','notes.md':'Original SSH saved text\n'},
    [replacement]: {'clean.txt':'Replacement host clean content\n','notes.md':'Replacement host saved text\n'}
  }
  for (const [directory, values] of Object.entries(samples))
    for (const [name, body] of Object.entries(values)) await writeFile(join(directory,name),body)
  const nativeModule = join(temporary,'native/src/main/files.mjs')
  const source = 'packages/editor-extensions/src/build/pdfjs-viewer-assets.ts'
  const pdfAssets = join(temporary,'pdf-assets.mjs')
  await esbuild.build({entryPoints:[join(root,source)],outfile:pdfAssets,platform:'node',format:'esm',bundle:true,logLevel:'error'})
  const { pdfjsViewerAssets } = await import(pathToFileURL(pdfAssets).href)
  const portOverlay = {
    name: 'bind-private-native-user-state',
    enforce: 'pre',
    transform(code, id) {
      if (id === join(desktop,'src/renderer/src/lib/api.ts')) return code.replaceAll('__AGENTMUX_WEB_PREVIEW__','true')
      if (id !== join(fixture,'entry.tsx')) return
      const anchor = 'api.files = window.agentmux.files'
      assert.equal(code.split(anchor).length,2)
      return code.replace(anchor, anchor + '\nfor (const key of ["readWorkbenchState","importWorkbenchState","writeWorkbenchState","requestStorageFlush"] as const) Object.assign(api.ui, { [key]: window.agentmux.ui[key] })')
    },
    async generateBundle() {
      for (const file of this.getWatchFiles()) if (file.startsWith(root+'/') && !file.includes('/node_modules/') && /\.(?:tsx?|css|html)$/.test(file)) report.sourceHashes[relative(root,file)] = await sha(file)
    }
  }
  const nativeHelper = join(temporary,'native/resources/bin/agentmux-workspace-move')
  await mkdir(dirname(nativeHelper),{recursive:true})
  await copyFile(join(desktop,'resources/bin/agentmux-workspace-move'),nativeHelper)
  const nativeDeps = join(dirname(nativeModule), 'node_modules')
  await mkdir(nativeDeps, { recursive: true })
  const coreRequire = createRequire(join(root, 'packages/core/package.json'))
  await symlink(dirname(coreRequire.resolve('fs-native-extensions')), join(nativeDeps, 'fs-native-extensions'), 'dir')
  const nativeBuild = await esbuild.build({ stdin:{
    contents: "export * from './native-file-owner.ts'; export { WorkbenchUserStateStore } from '../../../../src/main/workbench-user-state.ts'; export { createWorkspaceFileOperations } from '../../../../src/main/workspace-file-operations.ts';",
    resolveDir:fixture, sourcefile:'private-ssh-cold-native.ts', loader:'ts'},outfile:nativeModule,
    bundle:true,format:'esm',platform:'node',external:['@agentmux/core/spatial-state','electron'],metafile:true,logLevel:'error',
    banner:{js:"import { createRequire as probeCreateRequire } from 'node:module'; const require = probeCreateRequire(import.meta.url);"}})
  execFileSync(process.execPath,['--check',nativeModule])
  for (const file of Object.keys(nativeBuild.metafile.inputs)) {
    if (file.endsWith("/private-ssh-cold-native.ts") || file==="private-ssh-cold-native.ts") continue
    const absolute=resolve(file)
    if (absolute.startsWith(root+'/') && !absolute.includes('/node_modules/')) report.sourceHashes[relative(root,absolute)]=await sha(absolute)
  }
  await symlink(join(desktop,'node_modules'),join(temporary,'node_modules'),'dir')
  await build({configFile:false,root:fixture,base:'./',logLevel:'error',plugins:[pdfjsViewerAssets(dirname(require.resolve('pdfjs-dist/package.json'))),portOverlay],
    worker:{format:'es'},define:{__AGENTMUX_WEB_PREVIEW__:'false','process.env.NODE_ENV':'"production"'},esbuild:{jsx:'automatic'},build:{outDir,emptyOutDir:true}})
  await build({configFile:false,logLevel:'error',define:{'process.env.NODE_ENV':'"production"'},build:{outDir:temporary,emptyOutDir:false,minify:false,
    lib:{entry:join(fixture,'preload.ts'),formats:['cjs'],fileName:()=> 'preload.cjs'},rollupOptions:{external:['electron']}}})
  const script = join(temporary,'main.cjs')
  await copyFile(main,script)
  for (const file of [main, fileURLToPath(import.meta.url)]) report.sourceHashes[relative(root, file)] = await sha(file)
  assert.ok(report.sourceHashes['apps/desktop/src/renderer/src/store.ts'])
  assert.ok(report.sourceHashes['apps/desktop/src/main/workspace-file-operations.ts'])
  let originalConnection = { hostname: 'private-original' }
  let replacementConnection = { hostname: 'private-rebound' }
  if (realSsh) {
    const { sshRouteFixture } = await import(pathToFileURL(join(root, 'packages/core/test/helpers/ssh-route-fixture.ts')).href)
    sshFixture = await sshRouteFixture()
    originalConnection = await sshFixture.route()
    replacementConnection = await sshFixture.route()
  }
  const baseHost = { id: 'private-ssh', kind: 'ssh', label: 'Same Host label', ...originalConnection }
  const changedHost = { ...baseHost, ...replacementConnection }
  const aliasHost = {...changedHost,id:'private-same-label'}
  const phases = [['seed',baseHost,original],['same-restart',baseHost,original],['rebound-restart',changedHost,replacement],
    ['same-label-restart',aliasHost,replacement],['recovered-restart',baseHost,original],['legacy-restart',baseHost,original]]
  const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE
  if (sshFixture) env.AMUX_COLD_SSH_CLIENT_CONFIG = join(sshFixture.root, 'client_config')
  for(const [phase,host,directory] of phases) {
    if (phase !== 'seed') await unlink(workspace)
    await symlink(directory,workspace,'dir')
    await writeFile(join(profile,'fixture-host.json'),JSON.stringify({version:9,hosts:[{id:'local',kind:'local',label:'Private local carrier'},host],
      workspaces:[{id:'private-workspace',hostId:host.id,path:workspace,name:'SSH file workface',kind:'folder'}],
      executors:{},appearance:{terminalTheme:'graphite'},browser:{toolbar:{selectElement:true,screenshot:true,devTools:true,viewport:true,saveBookmark:true,more:true}}}))
    const lines = []
    const outcome=await runProbeProcess(require('electron'),[script,join(outDir,'index.html'),profile,evidence,phase,nativeModule],
      {temporaryRoot:temporary,cwd:root,env,timeoutMs:150000,onLine:line=>lines.push(line)})
    await writeFile(join(evidence,phase+'.process.log'),lines.join('\n'))
    const actual = JSON.parse(await readFile(join(evidence,phase+'.json'),'utf8'))
    report.processes.push({ phase,outcome,pid:actual.pid,observations:actual.observations })
    console.log(JSON.stringify({ phase, pid: actual.pid, passed: actual.passed, compliant: actual.observations?.contractSatisfied, failure: actual.failure?.message }))
    assert.equal(outcome.exitCode,0,actual.failure?.message)
    assert.equal(actual.passed,true)
    if (phase !== 'seed') assert.equal(actual.observations?.contractSatisfied, true)
  }
  assert.equal(new Set(report.processes.map(row=>row.pid)).size,phases.length)
  for (const [directory, values] of Object.entries(samples))
    for (const [name, body] of Object.entries(values)) assert.equal(await readFile(join(directory,name),'utf8'),body)
  for (const [file, digest] of Object.entries(report.sourceHashes)) assert.equal(await sha(join(root,file)),digest,file)
  report.zeroWrites = true
  report.completed = true
} catch(error) {
  report.failure = {message:error.message,stack:error.stack}
} finally {
  await sshFixture?.cleanup()
  for (const pid of await listProbeProcesses(-1,temporary)) await signalOwnedProbeProcess(pid,temporary,'SIGKILL')
  report.cleanup = { remaining: await listProbeProcesses(-1,temporary) }
  assert.equal(report.cleanup.remaining.length,0)
  await rm(temporary, { recursive: true, force: true })
  await writeFile(join(evidence,'capture-receipt.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify({completed:report.completed, phases:report.processes.map(p=>p.phase),evidence,failure:report.failure}))
  process.exitCode = report.completed ? 0 : 1
}

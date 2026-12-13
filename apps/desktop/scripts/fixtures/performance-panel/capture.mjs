import { browserSourceBuild } from '../../../../../packages/browser/scripts/source-build.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { isBuiltin } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'

export async function capturePerformancePanel({ root, evidence, captureScope = 'full', cssMutant = 'baseline', fixtureName = 'performance-panel', prepareOnly = false, toolkitScene = 'terminal' }) {
  assert.ok(['full','placement','buttons','toolkit','attribution','agent-cards','epoch-peak','diagnostic'].includes(captureScope),'已知明确 capture scope')
  assert.ok(typeof prepareOnly === 'boolean' && (!prepareOnly || captureScope === 'attribution'), 'Compile preparation is explicit attribution-only, never a full qualification')
  const tuiFixture = fixtureName === 'toolkit-tui'
  assert.ok(toolkitScene === 'terminal' || tuiFixture && ['working-directory','polish','customization'].includes(toolkitScene), 'Explicit Toolkit fixture scene')
  const directoryScene = toolkitScene === 'working-directory'
  const toolkitFixture = fixtureName === 'toolkit-custom-ui' || tuiFixture
  assert.ok(fixtureName === 'performance-panel' && captureScope !== 'toolkit' || toolkitFixture && captureScope === 'toolkit', '明确产品 fixture 与有界 capture scope')
  assert.ok(['baseline','state','focus'].includes(cssMutant)&& (captureScope==='buttons'||cssMutant==='baseline'),'明确有界私有CSS变异')
  const desktop=path.join(root,'apps/desktop'),fixture=path.join(desktop,'scripts/fixtures',fixtureName)
  const toolkitQualification=toolkitFixture&&!tuiFixture&&process.env.AGENTMUX_TOOLKIT_UI_PREPARATION_SCOPE==='qualification'
  const require=createRequire(path.join(desktop,'package.json')),sha=bytes=>createHash('sha256').update(bytes).digest('hex')
  const {build,loadConfigFromFile}=await import(pathToFileURL(require.resolve('vite')).href)
  const viteRequire=createRequire(require.resolve('vite')),esbuild=browserSourceBuild(viteRequire('esbuild')).build
  const {runProbeProcess,listProbeProcesses}=await import(pathToFileURL(path.join(desktop,'scripts/probe-process.mjs')).href)
  const configFile=path.join(desktop,'scripts/lib/vitest-desktop-source.mts')
  const {config}=await loadConfigFromFile({command:'build',mode:'production'},configFile,root)
  const privateRoot=await fs.mkdtemp(path.join(os.tmpdir(),'amx-performance-ui-'))
  await fs.mkdir(evidence,{recursive:true})
  const compiled=path.join(evidence,'compiled'),inputs=new Map(),artifacts=[],cssInputs=[]
  let nativeCleanupConfirmed = !tuiFixture
  const receipt={schema:'agentmux.performance-ui-native.v1',completed:false,captureScope,...(tuiFixture?{toolkitScene}:{}),prepareOnly,cssMutant,evidence,privateRoot,processes:[],frames:[],rawInputs:[],
    actualApp:!prepareOnly,actualSettings:!prepareOnly,actualTerminalView:!prepareOnly&&!directoryScene,contextIsolation:true,officialOwnerQualification:false,aestheticReview:'not-performed',
    boundary:'Actual mounted product Renderer, original TerminalView input handler, ConfigOwner/ConfigStore and product isolated preload/registered Toolkit IPC. Explicit controlled Metrics DTO port and original preview Session facts; not official Toolkit CLI/Native execution or user performance.'}
  if(captureScope==='attribution'||captureScope==='agent-cards'||captureScope==='epoch-peak'||captureScope==='diagnostic'||tuiFixture)await fs.writeFile(path.join(evidence,'capture-start.json'),JSON.stringify({privateRoot,captureScope,prepareOnly,startedAt:Date.now()})+'\n')
  const bind=async file=>{const bytes=await fs.readFile(file),key=path.relative(root,file);if(inputs.has(key))assert.equal(sha(inputs.get(key)),sha(bytes),'实际输入构建漂移: '+key);else inputs.set(key,bytes);return bytes}
  try {
    for(const file of [configFile,path.join(desktop,'electron.vite.config.ts'),path.join(desktop,'scripts/fixtures/performance-panel/capture.mjs'),path.join(root,'package.json'),path.join(root,'pnpm-lock.yaml'),path.join(desktop,'package.json'),path.join(desktop,'scripts/probe-process.mjs'),
      ...['capture.mjs','entry.tsx','main.cjs','preload.cjs','owner-entry.ts','index.html','data.ts'].map(file=>path.join(fixture,file))])await bind(file)
    if(directoryScene)for(const file of [path.join(fixture,'working-directory.cjs'),path.join(desktop,'scripts/capture-toolkit-working-directory.mjs')])await bind(file)
    if(toolkitScene==='customization')for(const file of [path.join(fixture,'customization.cjs'),path.join(fixture,'customization.md'),path.join(desktop,'scripts/capture-toolkit-customization.mjs')])await bind(file)
    if(toolkitScene==='polish')for(const file of [path.join(fixture,'polish.cjs'),path.join(desktop,'scripts/capture-toolkit-tui-polish.mjs')])await bind(file)
    if(toolkitQualification)for(const name of ['health-entry.ts','coordinator.cjs','qualification.cjs'])await bind(path.join(fixture,name))
    if(captureScope==='attribution'||captureScope==='agent-cards'||captureScope==='epoch-peak'||captureScope==='diagnostic')for(const file of [path.join(desktop,`scripts/capture-${captureScope==='agent-cards'?'toolkit-agent-cards':captureScope==='epoch-peak'?'performance-epoch-peak':'performance-attribution'}.mjs`),path.join(fixture,'attribution-owner-entry.ts')])await bind(file)
    if(captureScope==='agent-cards') {
      const customFile=process.env.AGENTMUX_TOOLKIT_AGENT_CARDS_CUSTOM_RESULT
      assert.ok(customFile&&path.isAbsolute(customFile),'Exact confirmed Custom product result is required')
      const bytes=await fs.readFile(customFile),proof=JSON.parse(bytes)
      assert.equal(proof.executionProof.privateChildExited,true)
      receipt.customResult={file:customFile,sha256:sha(bytes),executionProof:proof.executionProof}
      await fs.writeFile(path.join(evidence,'custom-result.json'),bytes)
    }
    if(tuiFixture) {
      // Use the same built public Core modules as Desktop. Bundling the Runtime graph
      // into a fixture changes its asynchronous module initialization boundary.
      const core=path.join(root,'packages/core'), source=await fs.readdir(path.join(core,'src'),{recursive:true,withFileTypes:true})
      const output=await fs.readdir(path.join(core,'dist'),{recursive:true,withFileTypes:true})
      let newestSource=0, oldestOutput=Infinity
      for(const item of source) if(item.isFile()) { const file=path.join(item.parentPath,item.name);await bind(file);newestSource=Math.max(newestSource,(await fs.stat(file)).mtimeMs) }
      for(const item of output) if(item.isFile()) { const file=path.join(item.parentPath,item.name);await bind(file);oldestOutput=Math.min(oldestOutput,(await fs.stat(file)).mtimeMs) }
      assert.ok(oldestOutput>newestSource,'Current Core dist must be rebuilt before the Native TUI capture')
    }
    const aliases=new Map()
    for(const name of ['core','demand','layout','identity','relay','client-ui','diagnostic-evidence','host','browser']){
      const dir=path.join(root,name==='host'?'apps':'packages',name),pkg=JSON.parse(await bind(path.join(dir,'package.json')))
      for(const [key,value]of Object.entries(pkg.exports)){
        const target=typeof value==='string'?value:value.browser??value.import
        aliases.set('@agentmux/'+name+(key==='.'?'':key.slice(1)),path.join(dir,target.replace('./dist/src/','./src/').replace('./dist/','./src/').replace(/\.js$/u,'.ts')))
      }
    }
    const aliasEntries=[...aliases.entries()].sort(([a],[b])=>Number(a.includes('*'))-Number(b.includes('*'))||b.length-a.length)
    const resolveAlias=specifier=>{
      if(aliases.has(specifier))return aliases.get(specifier)
      for(const [name,target]of aliasEntries){if(!name.includes('*'))continue;const [prefix,suffix]=name.split('*')
        if(specifier.startsWith(prefix)&&specifier.endsWith(suffix)&&specifier.length>prefix.length+suffix.length)return target.replace('*',specifier.slice(prefix.length,suffix?-suffix.length:undefined))}
    }
    const asset=path.join(desktop,'resources/toolkit/performance.mjs');await bind(asset)
    // Vite 的 CSS @import 由 PostCSS 内部读取，不经过 JS transform。显式绑定真实层叠输入。
    for (const sheet of ['index.css', 'performance-toolkit.css']) {
      const styles=path.join(desktop,'src/renderer/src/styles',sheet),css=(await bind(styles)).toString()
      const imports=[...css.matchAll(/^\s*@import\s+['"]([^'"]+)['"];\s*$/gm)]
      assert.ok(imports.length>0,'实际CSS入口引用非空')
      assert.equal(imports.length,(css.match(/^\s*@import\s/gm)??[]).length,'所有实际CSS imports均绑定，不静默跳过')
      for(const [,relative]of imports)await bind(relative.startsWith('.')?path.resolve(path.dirname(styles),relative):resolveAlias(relative)??require.resolve(relative))
    }
    const vendor=path.join(root,'packages/core/vendor')
    await fs.symlink(vendor,path.join(evidence,'vendor'),'dir')
    const artifactRoot=path.join(vendor,'ctxmux',`${process.platform}-${process.arch}`)
    const manifest=JSON.parse((await bind(path.join(artifactRoot,'manifest.json'))).toString())
    for(const descriptor of [manifest.sdk.archive,...manifest.binaries])await bind(path.join(artifactRoot,descriptor.path))
    await fs.mkdir(compiled,{recursive:true})
    let fixedSdkEntry
    {
      const sdkDirectory=path.join(compiled,'fixture-sdk'),archive=path.join(artifactRoot,manifest.sdk.archive.path)
      await fs.mkdir(sdkDirectory);await promisify(execFile)('/usr/bin/tar',['-xzf',archive,'-C',sdkDirectory])
      fixedSdkEntry=path.join(sdkDirectory,'package/dist/index.js')
      const sdk=await import(pathToFileURL(fixedSdkEntry).href)
      assert.equal(sdk.PROTOCOL_VERSION,manifest.product.protocol,'The actual private SDK matches the bound native artifact protocol')
      receipt.sdkClosure={archive:path.relative(root,archive),archiveSHA256:sha(await bind(archive)),entry:path.relative(evidence,fixedSdkEntry),entrySHA256:sha(await fs.readFile(fixedSdkEntry)),actualProtocol:sdk.PROTOCOL_VERSION,manifestProtocol:manifest.product.protocol,boundary:tuiFixture?'Native TUI consumes the current public Core dist bundle. The verified private SDK owns only fixture Runtime activation and shutdown; its archive and native binary are hash-bound.':'Only this run uses its bound SDK archive; shared node_modules and product protocol checks remain unchanged.'}
    }
    await fs.symlink(path.join(desktop,'node_modules'),path.join(compiled,'node_modules'),'dir')
    // Core's createRequire(import.meta.url) also needs its native dependencies at runtime.
    // This private ancestor supplies them without changing either shared node_modules directory.
    await fs.symlink(path.join(root,'packages/core/node_modules'),path.join(evidence,'node_modules'),'dir')
    for(const [entry,outfile,format]of [
      [path.join(desktop,'src/preload/index.ts'),path.join(compiled,'product-preload.cjs'),'cjs'],
      [path.join(fixture,'preload.cjs'),path.join(compiled,'fixture-preload.cjs'),'cjs'],
      [path.join(fixture,(captureScope==='attribution'||captureScope==='agent-cards'||captureScope==='epoch-peak'||captureScope==='diagnostic')?'attribution-owner-entry.ts':'owner-entry.ts'),path.join(compiled,'owner.mjs'),'esm'],
      ...(!tuiFixture?[[path.join(root,'packages/core/src/agentmux.ts'),path.join(compiled,'agentmux.mjs'),'esm']]:[]),
      ...(toolkitQualification?[[path.join(fixture,'health-entry.ts'),path.join(compiled,'health.mjs'),'esm']]:[])
    ]) { const built=await esbuild({entryPoints:[entry],outfile,bundle:true,platform:'node',format,target:'node24',packages:format==='cjs'?'bundle':'external',logLevel:'error',metafile:captureScope==='diagnostic'||tuiFixture,
      plugins:[{name:'bind-product-node-source',setup(builder){
        builder.onResolve({filter:/^@agentmux\//},args=>{if(tuiFixture&&format==='esm'&&args.path.startsWith('@agentmux/core'))return {path:fileURLToPath(import.meta.resolve(args.path)),external:true};const target=resolveAlias(args.path);return target?{path:target}:undefined})
        builder.onResolve({filter:/^[^./]/},args=>{
          if(args.path==='electron'||isBuiltin(args.path))return {path:args.path,external:true}
          if((captureScope==='diagnostic'||tuiFixture)&&format==='cjs'&&args.path==='yaml')return {path:path.join(path.dirname(require.resolve('yaml/package.json',{paths:[path.dirname(args.importer),desktop,path.join(root,'packages/core')]})),'browser/index.js'),external:false}
          if(resolveAlias(args.path))return
          if(args.path==='@ctxmux/sdk')return {path:fixedSdkEntry,external:true}
          if(args.path==='node-diff3'&&captureScope==='diagnostic')return {path:require.resolve(args.path,{paths:[path.dirname(args.importer),desktop,path.join(root,'packages/core')]}),external:false}
          return {path:require.resolve(args.path,{paths:[path.dirname(args.importer),desktop,path.join(root,'packages/core')]}),external:format!=='cjs'}
        })
        builder.onLoad({filter:/\.[cm]?tsx?$/},async args=>{
          if(!args.path.startsWith(root+'/apps/')&&!args.path.startsWith(root+'/packages/'))return
          const bytes=await bind(args.path);return{contents:bytes.toString(),loader:args.path.endsWith('tsx')?'tsx':'ts'}
        })
      }}]})
      if((captureScope==='diagnostic'||tuiFixture)&&format==='cjs') {
        const imports=Object.values(built.metafile.outputs).flatMap(output=>output.imports).filter(value=>value.external)
        assert.ok(imports.length>0,'Sandbox preload has an explicit Electron transport')
        assert.ok(imports.every(value=>value.path==='electron'),'Sandbox preload must not externalise Node modules')
        await fs.writeFile(path.join(evidence,path.basename(outfile)+'.sandbox-preflight.json'),JSON.stringify({outfile,sha256:sha(await fs.readFile(outfile)),imports},null,2)+'\n')
      }
    }
    const cssRules=[
      ['agent.css',".surface-navigation button.surface-navigation__slot:not(.surface-navigation__slot--launcher):is([aria-current='page'], [aria-expanded='true'])",'background','state'],
      ['agent.css','.surface-navigation button.surface-navigation__slot:not(.surface-navigation__slot--launcher):focus-visible, .window-status-bar__utility-button:focus-visible','outline','focus'],
      ['performance-toolkit-status.css','.performance-trigger[aria-expanded=true]','background','state'],
      ['performance-toolkit-status.css','.performance-trigger:focus-visible','outline','focus']]
    const cssPlugin={postcssPlugin:'bind-performance-button-owning-css',OnceExit(sheet){
      sheet.walkRules(rule=>{
        const matched=cssRules.find(([file,selector])=>rule.source?.input.file===path.join(desktop,'src/renderer/src/styles',file)&&rule.selector===selector)
        if(!matched)return
        const [file,selector,property,kind]=matched,originalRule=rule.toString(),declarations=rule.nodes.filter(node=>node.type==='decl'&&node.prop===property)
        assert.equal(declarations.length,1,'唯一非空owning CSS属性: '+selector)
        if(cssMutant===kind)declarations[0].value=kind==='state'?'transparent':'none'
        assert.ok(!cssInputs.some(item=>item.selector===selector),'实际owning CSS规则只消费一次: '+selector)
        cssInputs.push({path:'apps/desktop/src/renderer/src/styles/'+file,selector,property,kind,originalRule,consumedRule:rule.toString(),
          originalSHA256:sha(originalRule),consumedSHA256:sha(rule.toString()),mutated:cssMutant===kind})
      })
    }}
    const bindRendererSource=()=>({name:'bind-actual-mounted-renderer-source',enforce:'pre',async transform(_code,id){const file=id.split('?')[0];if(file.startsWith(root+'/')&&!file.includes('/node_modules/')&&!file.includes('/.tmp/'))await bind(file)}})
    await build({configFile:false,root:fixture,base:'./',logLevel:'error',resolve:{...config.resolve,alias:aliasEntries.map(([name,replacement])=>({find:new RegExp('^'+name.split('*').map(part=>part.replace(/[.*+?^$()|[\]\\]/g,'\\$&')).join('(.+)')+'$'),replacement:replacement.replace('*','$1')})).concat(config.resolve.alias??[])},
      esbuild:{jsx:'automatic'},define:{...config.define,'process.env.NODE_ENV':'"production"'},
      ...(captureScope==='buttons'?{css:{postcss:{plugins:[cssPlugin]}}}:{}),
      plugins:[bindRendererSource()],worker:{format:'es',plugins:()=>[bindRendererSource()]},
      build:{target:'esnext',outDir:path.join(compiled,'renderer'),sourcemap:false,emptyOutDir:false}})
    if(captureScope==='buttons'){
      assert.equal(cssInputs.length,4,'实际PostCSS owning规则四个非空唯一')
      assert.equal(cssInputs.filter(item=>item.mutated).length,cssMutant==='baseline'?0:2,'只有实际两处状态或焦点owning声明变异')
      await fs.writeFile(path.join(evidence,'css-input.json'),JSON.stringify(cssInputs,null,2)+'\n')
      receipt.cssInputs=cssInputs
    }
    const env={...process.env,AGENTMUX_PERFORMANCE_PRODUCT_PRELOAD:path.join(compiled,'fixture-preload.cjs'),AGENTMUX_PERFORMANCE_BUTTON_MUTANT:cssMutant,
      AGENTMUX_RUNTIME_DIRECTORY:path.join(privateRoot,'runtime'),AGENTMUX_STATE_DIRECTORY:path.join(privateRoot,'runtime/state'),
      AGENTMUX_MESSAGE_QUEUE_PATH:path.join(privateRoot,'runtime/queue.ndjson'),AGENTMUX_AGENT_SESSION_STORE:path.join(privateRoot,'runtime/sessions.json')};delete env.ELECTRON_RUN_AS_NODE
    if(captureScope==='diagnostic'||tuiFixture) {
      for(const key of Object.keys(env))if(/^(AGENTMUX|AMUX|CODEX|CTXMUX|BAGAKIT|CLAUDE|OPENAI|ANTHROPIC)_/.test(key))delete env[key]
      for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH'])delete env[key]
      const home=path.join(privateRoot,'home');await fs.mkdir(home,{recursive:true});env.HOME=home
      env.AGENTMUX_PERFORMANCE_PRODUCT_PRELOAD=path.join(compiled,'fixture-preload.cjs')
      env.AGENTMUX_RUNTIME_DIRECTORY=path.join(privateRoot,'runtime');env.AGENTMUX_STATE_DIRECTORY=path.join(privateRoot,'runtime/state')
      env.AGENTMUX_MESSAGE_QUEUE_PATH=path.join(privateRoot,'runtime/queue.ndjson');env.AGENTMUX_AGENT_SESSION_STORE=path.join(privateRoot,'runtime/sessions.json')
    }
    for(const phase of prepareOnly?[]:captureScope==='full'?['control','restart','joined']:[captureScope]){
      const guiArgs=[path.join(fixture,'main.cjs'),path.join(compiled,'renderer/index.html'),path.join(compiled,'owner.mjs'),privateRoot,evidence,phase,asset,tuiFixture?path.join(root,'packages/core/dist/agentmux.js'):path.join(compiled,'agentmux.mjs'),...(tuiFixture?[toolkitScene]:[]),...(toolkitQualification?[path.join(fixture,'qualification.cjs')]:[])]
      const executable=toolkitQualification?globalThis.process.execPath:require('electron')
      const args=toolkitQualification?[path.join(fixture,'coordinator.cjs'),require('electron'),path.join(compiled,'health.mjs'),...guiArgs]:guiArgs
      const stderr=[]
      const process=await runProbeProcess(executable,args,
        {temporaryRoot:privateRoot,cwd:root,env,timeoutMs:90000,onLine:line=>stderr.push(line)})
      await fs.writeFile(path.join(evidence,phase+'-stderr.log'),stderr.join('\n')+'\n')
      receipt.processes.push({...process,phase})
      const rawFile=phase+'-render.json',rawBytes=await fs.readFile(path.join(evidence,rawFile));const raw=JSON.parse(rawBytes)
      if(tuiFixture){nativeCleanupConfirmed=raw.native?.shutdown===true;receipt.nativeCleanupConfirmed=nativeCleanupConfirmed;assert.equal(nativeCleanupConfirmed,true,'The original private Native child shutdown must be confirmed')}
      receipt.rawInputs.push({phase,file:rawFile,bytes:rawBytes.length,sha256:sha(rawBytes)})
      receipt.frames.push(...raw.frames)
      assert.equal(process.exitCode,0,phase+': private product Renderer退出必须成功')
      assert.equal(process.timedOut,false);assert.equal(raw.qualified,true,phase+': owning native断言必须通过')
      assert.equal(raw.afterDisposalLeases,0,phase+': 结束registered IPC全部自有lease归零')
      if(phase==='joined'){assert.equal(raw.joined.officialExecution,true);receipt.officialOwnerQualification=true;receipt.joined=raw.joined}
    }
    if(captureScope==='placement')receipt.boundary='仅本次 Settings 左归属修正：实际 App 9 geometry、7 native keyboard、Settings toggle/Escape/snapshot retention、完整 Footer 图；不运行或签原full hidden/restart/joined/T004。'
    if(captureScope==='buttons')receipt.boundary='仅T005底栏七常规按钮actual App样式/几何/原生焦点与原工作面保持；私有CSS输入变异。无旧full hidden/restart/joined、Backend或用户FPS资格。'
    if(captureScope==='toolkit')receipt.boundary=toolkitQualification?'T008 finite actual App/unique ConfigOwner/ToolkitOwner/product preload/compiled CLI/Core Raw actions, original TerminalView input and two ordinary GUI durable restoration. Actual Terminal Session scope; not Agent Provider recovery, user App/Runtime, T004 hidden or aesthetic acceptance.':'T008 actual App准备图：真实ConfigStore/ConfigOwner/ToolkitOwner/registerToolkitIpc及私有Core Raw port；现preview Session transport仍受控，无完整动作/健康Run恢复或Task资格。capture完成不代独立审美。'
    if(tuiFixture)receipt.boundary='Actual App, Toolkit settings/status bar/popover, TerminalView, product preload, ToolkitOwner and RuntimeController with two isolated Native TUI Runs through an explicit private local Core connector. Other App services use preview data. No user App, user Run, installation or aesthetic approval.'
    if(toolkitScene==='polish')receipt.boundary='Actual App Toolkit Settings, status bar, compact terminal header and top-left resize gesture with product preload, ConfigOwner, ToolkitOwner, public CLI and isolated Native TUI executions. Covers authored icon/script save, hover focus, pointer/keyboard resizing, fixed opposite anchor at viewport edges, same-Run input/reopen and an explicit Stop followed by Start. Other App services use preview data. No lifecycle restart, long-running reading performance, user installation or aesthetic approval.'
    if(directoryScene)receipt.boundary='Actual App and Toolkit Settings with product styles, product preload, registered Toolkit IPC, ConfigOwner/ConfigStore/ToolkitOwner and private RuntimeController. Native control input saves directory drafts and verifies authoritative and persisted absolute paths. Other App services use preview data. No terminal interaction, OS folder-dialog visual qualification, user App, user Run, installation or aesthetic approval.'
    if(captureScope==='attribution')receipt.boundary='仅资源归因 actual App/Performance Toolkit/真实 styles：宽窄主题、原生键盘展开、同实例刷新保节点焦点滚动、新实例隔离、工作等待/未知/过期/暂停。私有 sandbox preload 与受控严格 Metrics DTO；不执行 full control/restart/joined/Native，不签用户现场或实际内存归因。'
    if(captureScope==='epoch-peak')receipt.boundary='T003 only: actual App/Toolkit/product styles with controlled recorder-generated peak DTO, native keyboard Current/Previous, retained focus/scroll and two expanded Work and wait captures. No full control/restart/joined/Native/heap/user Run/installed performance claims.'
    if(captureScope==='agent-cards')receipt.boundary='Actual App shared Toolkit cards/Performance totals/Custom result with exact product styles and isolated preload. Controlled Metrics DTO and private ordinary-script confirmed output; no user Runtime or installation claim.'
    if(prepareOnly)receipt.boundary='Attribution actual source compilation preparation only; no mounted App, process, screenshot, native input or behavioral qualification.'
    receipt.completed=true
  } catch(error){receipt.failure={name:error.name,message:error.message,stack:error.stack}}
  finally {
    receipt.inputs={};receipt.changedAfterCapture=[]
    for(const [key,bytes]of [...inputs].sort(([a],[b])=>a.localeCompare(b))){
      receipt.inputs[key]={sha256:sha(bytes),bytes:bytes.length};const output=path.join(evidence,'source',key)
      await fs.mkdir(path.dirname(output),{recursive:true});await fs.writeFile(output,bytes);assert.equal(sha(await fs.readFile(output)),sha(bytes))
      try{if(sha(await fs.readFile(path.join(root,key)))!==sha(bytes))receipt.changedAfterCapture.push(key)}catch{receipt.changedAfterCapture.push(key)}
    }
    receipt.sourceIdentity=sha(JSON.stringify(receipt.inputs))
    receipt.sourceCurrentReadbackExact=receipt.changedAfterCapture.length===0
    if(!receipt.sourceCurrentReadbackExact)receipt.completed=false
    const collect=async directory=>{for(const entry of await fs.readdir(directory,{withFileTypes:true})){if(entry.isSymbolicLink())continue;const file=path.join(directory,entry.name);if(entry.isDirectory())await collect(file);else{const bytes=await fs.readFile(file);artifacts.push({file:path.relative(evidence,file),bytes:bytes.length,sha256:sha(bytes)})}}}
    await collect(compiled).catch(()=>{})
    receipt.compiled=artifacts;receipt.remainingPrivateProcesses=await listProbeProcesses(-1,privateRoot)
    if(receipt.remainingPrivateProcesses.length===0&&nativeCleanupConfirmed){await fs.rm(privateRoot,{recursive:true,force:true});receipt.privateRootRemoved=true}else{receipt.privateRootRemoved=false;receipt.completed=false}
    await fs.writeFile(path.join(evidence,'receipt.json'),JSON.stringify(receipt,null,2)+'\n')
    console.log(JSON.stringify({completed:receipt.completed,evidence,sourceIdentity:receipt.sourceIdentity,frames:receipt.frames.length,failure:receipt.failure,drift:receipt.changedAfterCapture,remainingPrivateProcesses:receipt.remainingPrivateProcesses}))
  }
  return receipt
}

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
assert.ok(args.every(arg => arg === '--mutations'), 'Unsupported connector package proof option')
const repository = resolve(import.meta.dirname, '../../..'), desktop = join(repository, 'apps/desktop')
const connectors = join(repository, 'packages/connectors')
const require = createRequire(join(desktop, 'package.json'))
const { resolveConfig } = await import(pathToFileURL(require.resolve('electron-vite')).href)
const { build } = await import(pathToFileURL(require.resolve('vite')).href)
const sdk = '@larksuiteoapi/node-sdk', discordSdks = ['@discordjs/ws', '@discordjs/rest', 'discord-api-types'], sha = value => createHash('sha256').update(value).digest('hex')
const evidenceRoot = join(repository, '.local/connector-adapter-package')
await mkdir(evidenceRoot, { recursive: true }); await rm(join(evidenceRoot, 'receipt.json'), { force: true })
const configWork = await mkdtemp(join(evidenceRoot, 'config-'))
const isolated = await mkdtemp(join(tmpdir(), 'agentmux-connector-package-')), appResources = join(isolated, 'runtime')
const configPath = join(desktop, 'electron.vite.config.ts'), configSource = await readFile(configPath, 'utf8')
const packagePath = join(desktop, 'scripts/runtime-application-payload.mjs')
const { inspectRuntimeApplicationPayload, copyRuntimePayload } = await import(pathToFileURL(packagePath).href)
async function copyDependencies() {
  const payload = await inspectRuntimeApplicationPayload(repository)
  payload.copies = payload.copies.filter(item => item.target.startsWith('node_modules/'))
  for (const name of [sdk, ...discordSdks]) assert.ok(payload.copies.some(item => item.target.startsWith('node_modules/' + name + '/')), 'The real payload supplies ' + name)
  await copyRuntimePayload(payload, appResources, { commit: 'private-proof', tree: 'private-proof' })
}
const inputPaths = ['apps/desktop/electron.vite.config.ts', 'apps/desktop/scripts/package-macos.mjs', 'apps/desktop/scripts/runtime-application-payload.mjs',
  'apps/desktop/scripts/verify-connector-adapter-package.mjs', 'packages/connectors/package.json',
  'apps/host/src/connection-egress.ts', 'packages/connectors/src/platform-adapters.ts', 'packages/connectors/src/adapters/feishu/index.ts', 'packages/connectors/src/adapters/feishu/publication.ts',
  'packages/connectors/src/adapters/feishu/enrollment.ts', 'packages/connectors/src/adapters/feishu/native-account.ts',
  ...['egress.ts', 'index.ts', 'client.ts', 'api.ts', 'history.ts', 'protocol.ts', 'profile.ts', 'metadata-cache.ts', 'metadata.ts', 'rooms.ts', 'actions.ts', 'render.ts', 'publication.ts'].map(file => 'packages/connectors/src/adapters/discord/' + file),
  'patches/@discordjs__ws@2.0.4.patch', 'packages/core/package.json', 'packages/core/dist/index.js', 'pnpm-lock.yaml']
const evidence = { sourceInputs: Object.fromEntries(await Promise.all(inputPaths.map(async file => [file, sha(await readFile(join(repository, file)))]))),
  boundary: 'Production Main dependency configuration, original built-in Feishu and Discord adapters and original recursive SDK copying call; private compiled runtime, no App, Runtime or platform request started', cases: [], passed: false }
const entry = join(configWork, 'consumer.ts')
await writeFile(entry, `export {createBuiltinConnectionAdapters} from ${JSON.stringify(join(connectors, 'src/platform-adapters.ts'))};\nexport {connectionProxy} from ${JSON.stringify(join(repository, 'apps/host/src/connection-egress.ts'))};\n`)
const runner = join(configWork, 'runner.mjs')
await writeFile(runner, `import assert from 'node:assert/strict';
import {createRequire,syncBuiltinESMExports} from 'node:module';
import {realpath} from 'node:fs/promises';
import {join,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import http from 'node:http';import https from 'node:https';import net from 'node:net';import tls from 'node:tls';
let networkCalls=0;const denied=()=>{networkCalls++;throw Error('Network is forbidden in the package loader proof')};
globalThis.fetch=denied;http.request=http.get=https.request=https.get=net.connect=net.createConnection=tls.connect=denied;syncBuiltinESMExports();
const [consumer,lazy,appResources,discordLazy]=process.argv.slice(2),require=createRequire(pathToFileURL(consumer));
let phase='feishu';
try {
  const {createBuiltinConnectionAdapters,connectionProxy}=await import(pathToFileURL(consumer));
  process.env.https_proxy='http://127.0.0.1:8311';process.env.no_proxy='bypass.invalid';
  assert.equal(connectionProxy(new URL('wss://gateway.invalid/')),process.env.https_proxy);
  assert.equal(connectionProxy(new URL('https://bypass.invalid/')),null);
  const adapters=createBuiltinConnectionAdapters(connectionProxy);
  assert.ok(adapters.find(value=>value.adapterId==='telegram')?.api,'Generic discovery retains Telegram with a missing Discord SDK');
  const adapter=adapters.find(value=>value.adapterId==='feishu');assert.ok(adapter?.enrollment);
  assert.equal(Object.keys(require.cache).some(file=>file.includes('@larksuiteoapi')),false,'Generic discovery must keep the SDK unloaded');
  const signal=AbortSignal.abort();let authorityCalls=0;
  const result=await adapter.enrollment.begin({operationId:'package-original-enrollment',connectionId:'package-original-connection',domain:'open.feishu.cn',label:'Package proof',attemptId:'package-original-attempt',assertCurrent(){authorityCalls++}},signal);
  assert.deepEqual(result,{kind:'unknown',diagnostic:{stage:'request',code:'cancelled'}});assert.equal(authorityCalls,0);assert.equal(networkCalls,0);
  phase='discord';const discord=adapters.find(value=>value.adapterId==='discord');assert.ok(discord?.transport,'The default registry must expose its native Discord transport');
  await assert.rejects(discord.transport.start({config:{connectionId:'package-discord',adapterId:'discord',application:{domain:'discord.com',appId:'100'},label:'Package proof',enabled:true,credentialRef:'private-reference'},credential:'cancelled-private-value',signal,storage(){throw Error('Cancelled transport must not touch storage')},receive(){throw Error('Cancelled transport must not receive')} }),{code:'DISCORD_RECEIVER_CANCELLED'});
  assert.equal(networkCalls,0);
  const resolved=require.resolve(${JSON.stringify(sdk)}),sdkRequire=createRequire(resolved),protobuf=sdkRequire.resolve('protobufjs/minimal');
  const root=await realpath(appResources);for(const file of [resolved,protobuf])assert.ok((await realpath(file)).startsWith(root+sep),'Runtime dependencies must resolve inside the copied application');
  const discordDependencies=[];for(const name of ${JSON.stringify([...discordSdks, 'https-proxy-agent', 'undici', 'koffi', 'proxy-from-env'])}){const file=require.resolve(name==='discord-api-types'?name+'/v10':name);assert.ok((await realpath(file)).startsWith(root+sep),'Discord SDKs resolve inside the copied application');discordDependencies.push(file)}
  console.log(JSON.stringify({passed:true,result,discord:{nativeTransportLoaded:true,cancelledBeforeNetwork:true},networkCalls,authorityCalls,sdk:resolved,protobuf,discordDependencies}));
} catch(error) {
  let cause;try{await import(pathToFileURL(phase==='discord'&&discordLazy?discordLazy:lazy))}catch(original){cause={code:original.code,message:original.message}}
  console.log(JSON.stringify({passed:false,error:{code:error.code,message:error.message},cause,networkCalls}));process.exitCode=1;
}
`)
async function child(file, lazy, appResources, discordLazy) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['NODE_PATH', 'NODE_OPTIONS'].includes(key) && !/^(?:AGENTMUX_|CTXMUX_)/.test(key)))
  return await new Promise((done, reject) => {
    const processChild = spawn(process.execPath, [runner, file, lazy, appResources, discordLazy ?? ''], { cwd: appResources, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = '', expired = false, escalation
    processChild.stdout.on('data', value => { stdout += value }); processChild.stderr.on('data', value => { stderr += value })
    const timer = setTimeout(() => { expired = true; processChild.kill('SIGTERM'); escalation = setTimeout(() => processChild.kill('SIGKILL'), 1000) }, 10000)
    processChild.once('error', error => { clearTimeout(timer); clearTimeout(escalation); reject(error) })
    processChild.once('exit', (code, signal) => { clearTimeout(timer); clearTimeout(escalation)
      expired ? reject(new Error('The exact isolated adapter child timed out and exited')) : done({ code, signal, pid: processChild.pid, stdout, stderr })
    })
  })
}
async function run(label, mutation) {
  let configFile = configPath
  if (mutation === 'external') {
    const anchor = "include: ['@larksuiteoapi/node-sdk', "
    assert.equal(configSource.split(anchor).length - 1, 1, 'Revoke the exact production SDK external choice')
    const modified = configSource.replace(anchor, "include: [").replace(/from (['"])(\.[^'"]+)\1/g, (_match, _quote, path) => 'from ' + JSON.stringify(resolve(desktop, path)))
      .replaceAll('import.meta.dirname', JSON.stringify(desktop))
    configFile = join(configWork, 'electron.revoked.config.ts'); await writeFile(configFile, modified)
  }
  const { config } = await resolveConfig({ configFile, root: desktop, logLevel: 'silent' }, 'build', 'production')
  const main = config.main
  assert.ok(main.plugins.some(plugin => plugin?.name === 'vite:externalize-deps'), 'Consume the original Main dependency plugin')
  const output = join(appResources, 'out/main')
  main.build = { ...main.build, outDir: output, emptyOutDir: true, sourcemap: false,
    rollupOptions: { ...main.build.rollupOptions, input: entry, output: { format: 'es', entryFileNames: 'consumer.mjs' } } }
  let discordMutationLoads = 0
  if (mutation === 'discord-registration') main.plugins.push({ name: 'revoke-original-discord-registration', enforce: 'pre', transform(code, id) {
    if (id !== join(connectors, 'src/platform-adapters.ts')) return
    const anchor = 'return [adapter, discordAdapter'
    assert.equal(code.split(anchor).length, 2)
    discordMutationLoads++
    return code.replace(anchor, 'return [adapter')
  } })
  main.configFile = false; main.logLevel = 'silent'
  const built = await build(main), chunks = (Array.isArray(built) ? built : [built]).flatMap(value => value.output ?? []).filter(value => value.type === 'chunk')
  if (mutation === 'discord-registration') assert.equal(discordMutationLoads, 1, 'The real default registration mutant must be loaded once')
  const lazy = chunks.filter(chunk => Object.keys(chunk.modules).some(file => file === join(connectors, 'src/adapters/feishu/index.ts')))
  assert.equal(lazy.length, 1, 'Load the actual built-in adapter dynamic chunk')
  assert.ok(chunks.some(chunk => chunk.dynamicImports.includes(lazy[0].fileName)), 'The default adapter retains its original lazy load')
  const sdkExternal = chunks.some(chunk => chunk.imports.includes(sdk))
  assert.equal(sdkExternal, mutation !== 'external', 'The actual compiled SDK import follows the production dependency choice')
  await writeFile(join(appResources, 'package.json'), JSON.stringify({ type: 'module' }))
  for (let parent = dirname(appResources); ; parent = dirname(parent)) {
    assert.equal(await stat(join(parent, 'node_modules')).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error }), false, 'The isolated application has no ancestor node_modules')
    if (parent === dirname(parent)) break
  }
  const discordLazy=chunks.find(chunk=>Object.keys(chunk.modules).some(file=>file===join(connectors,'src/adapters/discord/index.ts')));
  // Exercise every loader in its own process. Withhold the exact materialized roots for the removal cases.
  const withheld = mutation === 'materialization' ? [sdk] : mutation === 'discord-materialization' ? discordSdks : []
  const moved = []
  let processResult
  try {
    for (const name of withheld) {
      const source = join(appResources, 'node_modules', name), backup = join(isolated, name.replace('/', '_'))
      await rename(source, backup)
      moved.push({ source, backup })
    }
    processResult = await child(join(output, 'consumer.mjs'), join(output, lazy[0].fileName), appResources, discordLazy ? join(output, discordLazy.fileName) : undefined)
  } finally {
    for (const { source, backup } of moved) await rename(backup, source)
  }
  const row = { label, mutation: mutation ?? null, result: mutation ? 'RED' : 'GREEN', sdkExternal,
    chunks: chunks.map(chunk => ({ file: chunk.fileName, sha256: sha(chunk.code), modules: Object.keys(chunk.modules), imports: chunk.imports })), process: processResult }
  await writeFile(join(evidenceRoot, label + '.json'), JSON.stringify(row, null, 2))
  const result = JSON.parse(processResult.stdout.trim())
  assert.equal(result.networkCalls, 0, 'Neither the source nor its mutations may contact a platform')
  if (mutation) {
    assert.equal(processResult.code, 1, processResult.stderr); assert.equal(result.passed, false)
    if(mutation==='discord-registration')assert.equal(result.error.code,'ERR_ASSERTION');
    else {
      assert.equal(result.error.code, mutation==='discord-materialization' ? 'ERR_ASSERTION' : 'CONNECTION_ADAPTER_UNAVAILABLE')
      if(mutation==='discord-materialization')assert.match(result.error.message,/CONNECTION_ADAPTER_UNAVAILABLE/)
      assert.equal(result.cause.code, mutation === 'external' ? 'MODULE_NOT_FOUND' : 'ERR_MODULE_NOT_FOUND')
      assert.match(result.cause.message, mutation === 'external' ? /protobufjs\/minimal/ : mutation === 'discord-materialization' ? /@discordjs\/ws|@discordjs\/rest|discord-api-types/ : /@larksuiteoapi\/node-sdk/)
    }
  } else { assert.equal(processResult.code, 0, processResult.stderr); assert.equal(result.passed, true) }
  evidence.cases.push({ label, result: row.result, receipt: label + '.json' }); console.log(label + ': ' + (mutation ? 'expected RED' : 'GREEN'))
}
try {
  process.chdir(desktop)
  await copyDependencies()
  await run('source')
  if (args.includes('--mutations')) {
    await run('sdk-external-revoked', 'external')
    await run('sdk-copy-revoked', 'materialization')
    await run('discord-sdk-copy-revoked', 'discord-materialization')
    await run('discord-registration-revoked', 'discord-registration')
    await run('restored-source')
  }
  for (const [file, hash] of Object.entries(evidence.sourceInputs)) assert.equal(sha(await readFile(join(repository, file))), hash, 'Source changed during the bounded package proof: ' + file)
  evidence.passed = true; await writeFile(join(evidenceRoot, 'receipt.json'), JSON.stringify(evidence, null, 2))
} finally { process.chdir(repository); await rm(configWork, { recursive: true, force: true }); await rm(isolated, { recursive: true, force: true }) }

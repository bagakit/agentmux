import { browserSourceBuild } from '../../../../../packages/browser/scripts/source-build.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { listProbeProcesses, runProbeProcess, stopProbeProcesses } from '../../probe-process.mjs'
import { radixOverlayAliases } from '../../../../../packages/client-ui/scripts/radix-overlay-aliases.ts'
const root = path.resolve(import.meta.dirname, '../../../../..')
const externalHistory = process.argv.includes('--external-history')
const navigation = externalHistory || process.argv.includes('--top-navigation')
const advanced = process.argv.includes('--group-management')
const groupThreads = process.argv.includes('--group-threads')
const inboxOrganization = process.argv.includes('--inbox-organization')
const linkedMote = process.argv.includes('--linked-mote')
const handson = process.argv.includes('--handson')
const originalWorkLocations = process.argv.includes('--original-work-locations')
const groups = advanced || groupThreads || inboxOrganization || linkedMote || process.argv.includes('--native-groups')
const direct = process.argv.includes('--direct-threads')
const chatRefinement = process.argv.includes('--chat-refinement')
const mainHistory = process.argv.includes('--main-history')
const fixture = navigation ? path.join(import.meta.dirname, '../mote-thread-navigation') : import.meta.dirname
const require = createRequire(path.join(root, 'apps/desktop/package.json'))
const { build } = browserSourceBuild(createRequire(require.resolve('vite'))('esbuild'))
const directory = path.resolve(process.env.AMUX_DESKTOP_CAPTURE_ROOT ?? path.join(root, '.bagakit/mote-discussion-threads/desktop-ui'), 'capture-' + crypto.randomUUID())
const compiled = path.join(directory, 'compiled')
await fs.mkdir(compiled, { recursive: true }); await fs.mkdir(path.join(directory, 'userData'))
const receipt = { passed: false, captureOnly: true, aestheticReview: 'not-performed', captureSubset: mainHistory ? 'mote-main-history-full-app' : originalWorkLocations ? 'mote-original-work-locations-full-app' : handson ? 'mote-handson-full-app' : linkedMote ? 'mote-linked-base-full-app' : inboxOrganization ? 'mote-inbox-organization-full-app' : chatRefinement ? 'mote-chat-refinement-full-app' : groups ? 'mote-native-groups-full-app' : 'mote-discussion-threads-full-app', source: {}, images: {},
  boundary: 'Original App/PmoTeamsTopicFloatingPanel/MoteSpaceFrame/WorkspaceWorkbench/SessionPane/Composer/Store and CSS in private Electron. Original Core conversation projector/codec consumes controlled typed source pages. Exact private Sessions/Run/Space bindings and finite API/native ports only; no real user App/Run, Provider, model, package, install or native recovery claim.' }
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const mutant = process.env.AMUX_MOTE_GROUP_UI_MUTANT
assert.ok(!mutant || advanced && mutant === 'drop-topic-binding' || groupThreads && mutant === 'drop-thread-speaker-scope' || process.argv.includes('--native-groups') && ['drop-shared-speech-card', 'drop-group-member-disclosure', 'drop-group-reading-anchor', 'separate-club-message-alignment'].includes(mutant), 'Use a mutation from the selected Group scenario')
const chatMutant = process.env.AMUX_MOTE_CHAT_REFINEMENT_MUTANT
const chatMutations = {
  'reading-column': ['apps/desktop/src/renderer/src/styles/mote-workface.css', '.activity-feed[data-mote-conversation="true"] .mote-conversation > .conversation-native-thread', '.activity-feed[data-mote-conversation="true"] > .conversation-native-thread'],
  'quiet-navigation': ['apps/desktop/src/renderer/src/styles/mote-page-navigation.css', 'border-bottom: 0; background: transparent;', 'border-bottom: 1px solid var(--line); background: var(--surface-2);'],
  'agent-list-style': ['packages/client-ui/src/styles/composer-editor-field.css', '.composer-completion-popover .composer__suggestion-group[data-completion-layout="list"] { grid-template-columns: minmax(0, 1fr); }', '.composer-completion-popover .composer__suggestion-group[data-completion-layout="list"] { grid-template-columns: repeat(2, minmax(0, 1fr)); }'],
  'agent-list-hook': ['apps/desktop/src/renderer/src/lib/use-composer-candidates.tsx', "group: 'Agents', layout: 'list',", "group: 'Agents',"]
}
assert.ok(!chatMutant || chatRefinement && chatMutations[chatMutant], 'Only a declared chat refinement probe supports this mutant')
const chatMutation = { name: 'mote-chat-refinement-product-mutation', setup(plugin) {
  plugin.onLoad({ filter: /\/(?:mote-workface\.css|mote-page-navigation\.css|composer-editor-field\.css|use-composer-candidates\.tsx)$/ }, async args => {
    if (!chatMutant) return
    const [file, before, after] = chatMutations[chatMutant]
    if (path.relative(root, args.path) !== file) return
    const original = await fs.readFile(args.path, 'utf8')
    assert.equal(original.split(before).length, 2, 'The current chat refinement source anchor must be unique')
    const changed = original.replace(before, after)
    receipt.mutant = { name: chatMutant, source: file, original: sha(original), loaded: sha(changed) }
    return { contents: changed, loader: file.endsWith('.css') ? 'css' : 'tsx' }
  })
} }
const groupMutation = { name: 'mote-group-product-mutation', setup(plugin) {
  plugin.onLoad({ filter: /MoteGroupConversation\.tsx$/ }, async args => {
    const original = await fs.readFile(args.path, 'utf8')
    const [before, after] = mutant === 'drop-thread-speaker-scope'
      ? ['<ConversationSpeakerScope.Provider value={scope}>{children}</ConversationSpeakerScope.Provider>', '<>{children}</>']
      : mutant === 'drop-shared-speech-card' ? ["ConversationMessageText, ConversationSpeechCard } from './ConversationMessageCard.js'",
        "ConversationMessageText, ConversationSpeechCard as OriginalSpeechCard } from './ConversationMessageCard.js'\nfunction ConversationSpeechCard({ renderBody }: Parameters<typeof OriginalSpeechCard>[0]) { return renderBody() }"]
      : mutant === 'separate-club-message-alignment' ? ['ref={messageSurface} bubble personIdentity alignWithinRow', 'ref={messageSurface} bubble personIdentity']
      : mutant === 'drop-group-member-disclosure' ? ['const [memberViewsOpen, setMemberViewsOpen] = useState(false)', 'const [memberViewsOpen, setMemberViewsOpen] = useState(true)']
      : mutant === 'drop-group-reading-anchor' ? ['data-conversation-layout-key={message.id} tabIndex={-1}', 'tabIndex={-1}']
      : ['...(setup.topic ? { topic: setup.topic } : {})', '...{}']
    assert.equal(original.split(before).length, 2, 'The exact current Group mutation must load once')
    const changed = original.replace(before, after)
    receipt.mutant = { name: mutant, source: path.relative(root, args.path), original: sha(original), loaded: sha(changed) }
    return { contents: changed, loader: 'tsx' }
  })
} }
try {
  const alias = { ...radixOverlayAliases }
  const clientFolder = path.join(root, 'packages/client-ui')
  const clientExports = Object.entries(JSON.parse(await fs.readFile(path.join(clientFolder, 'package.json'), 'utf8')).exports)
    .sort(([a], [b]) => Number(a.includes('*')) - Number(b.includes('*')) || b.length - a.length)
  const clientSources = { name: 'original-client-ui-source', setup(plugin) {
    plugin.onResolve({ filter: /^@agentmux\/client-ui(?:\/.*)?$/ }, args => {
      const subpath = args.path === '@agentmux/client-ui' ? '.' : '.' + args.path.slice('@agentmux/client-ui'.length)
      for (const [key, target] of clientExports) {
        const [prefix, suffix = ''] = key.split('*')
        if (key.includes('*') ? !subpath.startsWith(prefix) || !subpath.endsWith(suffix) : subpath !== key) continue
        const source = typeof target === 'string' ? target : target.browser
        // Brand art ships as files, not source; it resolves to the same file the App bundles.
        if (source?.startsWith('./brand/')) return { path: path.join(clientFolder, source.replace('*', subpath.slice(prefix.length, suffix ? -suffix.length : undefined))) }
        assert.ok(source?.startsWith('./src/'), 'Original browser Source export required')
        return { path: path.join(clientFolder, source.replace('*', subpath.slice(prefix.length, suffix ? -suffix.length : undefined))) }
      }
      throw new Error('Missing actual client-ui Source export: ' + subpath)
    })
  } }
  const workerInputs = {}
  const workers = { name: 'original-monaco-workers', setup(plugin) {
    plugin.onResolve({ filter: /\?raw$/ }, args => ({ path: path.resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'original-raw' }))
    plugin.onLoad({ filter: /.*/, namespace: 'original-raw' }, async args => { workerInputs[args.path] = {}; return { loader: 'js', contents: 'export default ' + JSON.stringify(await fs.readFile(args.path, 'utf8')) } })
    plugin.onResolve({ filter: /\?url$/ }, args => ({ path: require.resolve(args.path.replace(/\?url$/, '')), namespace: 'original-url' }))
    plugin.onLoad({ filter: /.*/, namespace: 'original-url' }, async args => {
      workerInputs[args.path] = {}; return { loader: 'file', contents: await fs.readFile(args.path) }
    })
    plugin.onResolve({ filter: /\?worker$/ }, args => ({ path: require.resolve(args.path.replace(/\?worker$/, '')), namespace: 'original-worker' }))
    plugin.onLoad({ filter: /.*/, namespace: 'original-worker' }, async args => {
      const output = await build({ absWorkingDir: root, entryPoints: [args.path], bundle: true, write: false, platform: 'browser', format: 'iife', target: 'esnext', metafile: true, logLevel: 'error' })
      Object.assign(workerInputs, output.metafile.inputs)
      return { loader: 'js', contents: `export default class OriginalMonacoWorker extends Worker {constructor(){super(URL.createObjectURL(new Blob([${JSON.stringify(output.outputFiles[0].text)}],{type:'text/javascript'})))}}` }
    })
  } }
  for (const name of ['core', 'layout', 'demand', 'identity']) {
    const folder = path.join(root, 'packages', name), manifest = JSON.parse(await fs.readFile(path.join(folder, 'package.json'), 'utf8'))
    for (const [subpath, target] of Object.entries(manifest.exports)) {
      if (subpath.includes('*')) continue
      const source = target.import.replace('./dist/', ['core', 'identity'].includes(name) ? './src/' : './').replace(/\.js$/, '.ts')
      alias['@agentmux/' + name + (subpath === '.' ? '' : subpath.slice(1))] = path.join(folder, source)
    }
  }
  const demandRoot = path.join(root, 'packages/demand/src', 'index.ts')
  const rendererDemand = { name: 'renderer-demand-source', setup(plugin) {
    plugin.onLoad({ filter: /\/demand\/src\/index\.ts$/ }, async args => {
      if (args.path !== demandRoot) return
      const source = await fs.readFile(args.path, 'utf8')
      // Keep the actual domain and validation exports in the renderer bundle.
      // The filesystem owner and its CLI are Node entry points.
      return { contents: source.replace(/^export .* from '\.\/(?:demand-store|cli)\.js'\s*$/gm, ''), loader: 'ts' }
    })
  } }
  for (const [subpath, target] of Object.entries(JSON.parse(await fs.readFile(path.join(root, 'apps/host/package.json'), 'utf8')).exports)) {
    if (subpath.includes('*')) continue
    alias['@agentmux/host' + (subpath === '.' ? '' : subpath.slice(1))] = path.join(root, 'apps/host', target.import.replace('./dist/', './src/').replace(/\.js$/u, '.ts'))
  }
  const built = await build({ absWorkingDir: root, entryPoints: [path.join(fixture, 'entry.tsx')], outdir: compiled, bundle: true,
    format: 'esm', platform: 'browser', conditions: ['browser', 'production'], target: 'esnext', jsx: 'automatic', logLevel: 'error', metafile: true, alias, plugins: [...(mutant ? [groupMutation] : []), ...(chatMutant ? [chatMutation] : []), clientSources, rendererDemand, workers],
    loader: { '.png': 'file', '.jpg': 'file', '.gif': 'file', '.svg': 'file', '.avif': 'file', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' }, define: { __AGENTMUX_WEB_PREVIEW__: 'true', 'process.env.NODE_ENV': '"production"' } })
  for (const file of Object.keys({ ...built.metafile.inputs, ...workerInputs }).filter(file => !file.startsWith('original-worker:') && !file.startsWith('original-url:') && !file.startsWith('original-raw:'))) receipt.source[file] = sha(await fs.readFile(path.resolve(root, file)))
  if (mutant) assert.equal(receipt.mutant?.name, mutant, 'The actual Group product mutation must be loaded')
  if (chatMutant) assert.equal(receipt.mutant?.name, chatMutant, 'The actual product source mutation must be loaded')
  for (const file of [import.meta.filename, path.join(import.meta.dirname, 'thread-category.cjs'), path.join(fixture, 'renderer-main.cjs'), ...navigation ? [] : chatRefinement ? [path.join(fixture, 'chat-refinement.cjs')] : [path.join(fixture, 'thread-discovery.cjs'), ...(groups ? [path.join(fixture, 'native-groups.cjs')] : []), ...(advanced ? [path.join(fixture, 'group-management.cjs')] : [])]]) receipt.source[path.relative(root, file)] = sha(await fs.readFile(file))
  if (inboxOrganization) {
    const scenario = path.join(fixture, 'inbox-organization.cjs')
    receipt.source[path.relative(root, scenario)] = sha(await fs.readFile(scenario))
  }
  if (handson || linkedMote) {
    const scenario = path.join(fixture, handson ? 'handson.cjs' : 'linked-mote.cjs')
    receipt.source[path.relative(root, scenario)] = sha(await fs.readFile(scenario))
  }
  for (const file of ['apps/desktop/src/renderer/src/App.tsx', 'apps/desktop/src/renderer/src/store.ts', 'apps/desktop/src/renderer/src/components/PmoTeamsTopicFloatingPanel.tsx', 'apps/desktop/src/renderer/src/components/MoteSpaceFrame.tsx', 'apps/desktop/src/renderer/src/components/WorkspaceWorkbench.tsx', 'apps/desktop/src/renderer/src/components/SessionPane.tsx', 'apps/desktop/src/renderer/src/components/AgentSessionComposer.tsx', 'apps/desktop/src/renderer/src/components/MoteCooperation.tsx'])
    assert.ok(receipt.source[file], 'Nonempty original product consumer is required: ' + file)
  await fs.writeFile(path.join(compiled, 'index.html'), '<!doctype html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="entry.css"></head><body><div id="root"></div><script>window.closedTabSetup={phase:"module-loading",errors:[]};window.addEventListener("error",e=>window.closedTabSetup.errors.push(String(e.error?.stack||e.message)));window.addEventListener("unhandledrejection",e=>window.closedTabSetup.errors.push(String(e.reason?.stack||e.reason)));</script><script type="module" src="entry.js"></script></body></html>')
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  const logs = []
  const inboxFlags = inboxOrganization ? ['--native-groups', '--inbox-organization'] : []
  const mainFlags = mainHistory ? ['--main-history'] : []
  receipt.process = await runProbeProcess(require('electron'), [path.join(fixture, 'renderer-main.cjs'), path.join(compiled, 'index.html'), directory, directory, ...mainFlags, ...inboxFlags, ...(externalHistory ? ['--external-history'] : []), ...(originalWorkLocations ? ['--original-work-locations'] : []), ...(handson ? ['--handson'] : []), ...(linkedMote ? ['--linked-mote'] : []), ...(process.argv.includes('--notice-only') ? ['--notice-only'] : []), ...(groups && !inboxOrganization ? ['--native-groups'] : []), ...(advanced ? ['--group-management'] : []), ...(groupThreads ? ['--group-threads'] : []), ...(direct ? ['--direct-threads'] : []), ...(chatRefinement ? ['--chat-refinement'] : [])],
    { cwd: root, env, timeoutMs: 90000, onLine: line => logs.push(line) })
  await fs.writeFile(path.join(directory, 'renderer.log'), logs.join('\n'))
  receipt.renderer = JSON.parse(await fs.readFile(path.join(directory, 'renderer-result.json'), 'utf8'))
  assert.equal(receipt.process.exitCode, 0); assert.equal(receipt.renderer.passed, true)
  assert.equal(receipt.renderer.images.length, mainHistory ? 6 : originalWorkLocations ? 2 : handson ? 10 : linkedMote ? 7 : inboxOrganization ? 11 : chatRefinement ? 7 : direct ? 10 : externalHistory ? 3 : navigation ? 20 : advanced ? 16 : groupThreads ? 9 : groups ? 18 : process.argv.includes('--notice-only') ? 2 : 15, 'Every named real product scene must be captured')
  if (navigation && !externalHistory || inboxOrganization || mainHistory) {
    receipt.restartProcess = await runProbeProcess(require('electron'), [path.join(fixture, 'renderer-main.cjs'), path.join(compiled, 'index.html'), directory, directory, '--restore', ...mainFlags, ...inboxFlags], { cwd: root, env, timeoutMs: 45000, onLine: line => logs.push(line) })
    await fs.writeFile(path.join(directory, 'renderer.log'), logs.join('\n'))
    receipt.restart = JSON.parse(await fs.readFile(path.join(directory, 'renderer-restart-result.json'), 'utf8'))
    assert.equal(receipt.restartProcess.exitCode, 0); assert.equal(receipt.restart.passed, true)
    assert.notEqual(receipt.restartProcess.originalPid, receipt.process.originalPid)
    assert.deepEqual(receipt.restart.initial.identities, receipt.renderer.initial.identities)
    if (mainHistory) {
      assert.equal(receipt.restart.images.length, 1)
      const byId = (a, b) => a.id.localeCompare(b.id)
      assert.deepEqual(receipt.restart.initial.runs.toSorted(byId), receipt.renderer.final.runs.toSorted(byId))
    }
    if (inboxOrganization) {
      assert.equal(receipt.restart.images.length, 2)
      assert.deepEqual(receipt.restart.initial.drafts, receipt.renderer.initial.drafts)
    }
    receipt.renderer.images.push(...receipt.restart.images)
  }
  for (const file of receipt.renderer.images) receipt.images[path.relative(root, path.join(directory, file))] = sha(await fs.readFile(path.join(directory, file)))
  receipt.sourceDrift = []
  for (const [file, expected] of Object.entries(receipt.source)) if (sha(await fs.readFile(path.resolve(root, file))) !== expected) receipt.sourceDrift.push(file)
  assert.deepEqual(receipt.sourceDrift, [], 'Renderer inputs changed during capture; the receipt cannot sign a different candidate')
  receipt.passed = true
} catch (error) { receipt.error = { message: error.message, stack: error.stack } }
receipt.compiled = Object.fromEntries(await Promise.all((await fs.readdir(compiled)).map(async file => [file, sha(await fs.readFile(path.join(compiled, file)))])))
const group = receipt.process?.originalPid
if (group && (await listProbeProcesses(group, directory)).length) await stopProbeProcesses(group, directory)
receipt.cleanup = { remaining: group ? await listProbeProcesses(group, directory) : [] }
if (!receipt.cleanup.remaining.length) {
  await fs.rm(path.join(directory, 'userData'), { recursive: true, force: true })
  await fs.rm(path.join(directory, 'sessionData'), { recursive: true, force: true })
  receipt.cleanup.privateProfileRemoved = true
}
await fs.writeFile(path.join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
await fs.writeFile(path.join(directory, 'review.md'), '# Mote visible cooperation — full Renderer images\n\nCapture only; independent aesthetic review has not been performed.\n\n' + receipt.boundary + '\n\n' + Object.keys(receipt.images).map(file => '- [' + path.basename(file) + '](' + path.basename(file) + ')').join('\n') + '\n')
if (receipt.passed) await fs.rm(compiled, { recursive: true, force: true })
console.log(path.relative(root, path.join(directory, 'receipt.json')))
if (receipt.passed) await fs.writeFile(path.join(directory, '..', 'latest.json'), JSON.stringify({ receipt: path.join(directory, 'receipt.json'), capturedAt: new Date().toISOString() }, null, 2) + '\n')
else { console.error(receipt.error); process.exitCode = 1 }

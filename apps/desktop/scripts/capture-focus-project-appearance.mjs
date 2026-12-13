import { browserSourceBuild } from '../../../packages/browser/scripts/source-build.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, relative } from 'node:path'
import { runProbeProcess, listProbeProcesses } from './probe-process.mjs'
import { productInputs, captureInputs } from './fixtures/focus-project-appearance/inputs.mjs'

const root = resolve(import.meta.dirname, '../../..'), desktop = join(root, 'apps/desktop')
const args = process.argv.slice(2), evidenceIndex = args.indexOf('--evidence')
const evidencePath = args[evidenceIndex + 1]
const modes = args.filter((_, index) => index !== evidenceIndex && index !== evidenceIndex + 1)
const [requestedMode] = modes
const combinedPreferences = requestedMode === '--focus-preferences'
const neutralSurfaces = requestedMode === '--neutral-surfaces'
const groupOrganization = requestedMode === '--group-organization' || combinedPreferences
const selectionSettings = requestedMode === '--selection-settings' || combinedPreferences
const containerOrder = requestedMode === '--container-order', compactDiscussion = requestedMode === '--group-compact'
const groupDiscussion = requestedMode === '--group-discussion' || compactDiscussion
const fixedTargetOnly = requestedMode === '--group-discussion' && process.env.AGENTMUX_FOCUS_FIXED_TARGET_ONLY === '1'
const savedInProject = requestedMode === '--saved-in-project'
const takeoverRecipients = requestedMode === '--takeover-recipients'
const topicLauncher = requestedMode === '--topic-launcher'
const savedInputs = requestedMode === '--saved-inputs'
assert.ok(evidenceIndex >= 0 && evidencePath && (modes.length === 0 || modes.length === 1 && (containerOrder || groupDiscussion || neutralSurfaces || groupOrganization || selectionSettings || savedInProject || takeoverRecipients || savedInputs || topicLauncher)), 'Use --evidence <private evidence directory> [--container-order|--group-discussion|--group-compact|--neutral-surfaces|--group-organization|--selection-settings|--focus-preferences|--saved-in-project|--takeover-recipients|--saved-inputs|--topic-launcher]')
const evidence = resolve(evidencePath); await mkdir(evidence, { recursive: true })
const privateRoot = await mkdtemp(join(tmpdir(), 'amux-project-appearance-')), fixture = join(desktop, 'scripts/fixtures/focus-project-appearance')
const require = createRequire(join(desktop, 'package.json')), { build } = browserSourceBuild(createRequire(require.resolve('vite/package.json'))('esbuild'))
const hash = bytes => createHash('sha256').update(bytes).digest('hex'), inputs = new Map(), transformations = [], aliases = [], logs = []
const receipt = { schema: 'agentmux.focus-project-appearance-capture.v1', capturedPass: false, captureOnly: true, aestheticReview: 'not-performed', mode: topicLauncher ? 'topic-launcher' : savedInputs ? 'saved-inputs' : takeoverRecipients ? 'takeover-recipients' : savedInProject ? 'saved-in-project' : combinedPreferences ? 'focus-preferences' : selectionSettings ? 'selection-settings' : groupOrganization ? 'group-organization' : neutralSurfaces ? 'neutral-surfaces' : compactDiscussion ? 'group-compact' : groupDiscussion ? 'group-discussion' : containerOrder ? 'container-order' : 'appearance', userAppRunRuntimeControlled: false,
  boundary: 'Private Electron Renderer with actual App, GlobalFocusSurface, FocusFilters, Store and Workbench; maintained typed preview API. Only PTY/Agent and unused Monaco painting leaves isolated. No live Runtime, native Run proof, installation, user navigation or restart.' }
try {
  assert.ok(!process.env.AGENTMUX_FOCUS_APPEARANCE_STYLE_MUTANT || ['oversized-menu', 'unbounded-menu', 'search-overflow', 'wrapped-footer', 'starved-search', 'preferences-scale', 'selected-frame', 'split-identity', 'split-derive-width'].includes(process.env.AGENTMUX_FOCUS_APPEARANCE_STYLE_MUTANT), 'Known actual style inverse')
  assert.ok(!process.env.AGENTMUX_FOCUS_PROMPT_MUTATION || process.env.AGENTMUX_FOCUS_PROMPT_MUTATION === 'leave-preview', 'Known prompt mutation')
  receipt.sourceResolution = { loadedDist: false, resolution: 'Current workspace public export source aliases; no Desktop build or unrelated dist scan.' }
  const workspaceSource = { name: 'current-workspace-public-sources', setup(builder) {
    // Preserve Vite's asset URL contract for the unused PDF leaf; emit the real
    // installed worker asset rather than treating its module as a default export.
    builder.onResolve({ filter: /\?url$/ }, async args => {
      const result = await builder.resolve(args.path.slice(0, -4), { resolveDir: args.resolveDir, kind: 'import-statement' })
      if (result.errors.length) return { errors: result.errors }
      return { path: result.path, namespace: 'asset-url' }
    })
    builder.onLoad({ filter: /.*/, namespace: 'asset-url' }, async ({ path }) => ({ contents: await readFile(path), loader: 'file' }))
    builder.onResolve({ filter: /^@agentmux\// }, async args => {
      const [scope, name, ...parts] = args.path.split('/'), directory = [join(root, 'packages', name), join(root, 'apps', name)].find(path => existsSync(join(path, 'package.json')))
      assert.ok(directory, 'Known current workspace package ' + args.path)
      const manifestPath = join(directory, 'package.json'), manifestSource = await readFile(manifestPath), manifest = JSON.parse(manifestSource)
      inputs.set(manifestPath, hash(manifestSource))
      const entry = parts.length ? './' + parts.join('/') : '.', declarations = Object.entries(manifest.exports ?? {}).sort(([a], [b]) => Number(a.includes('*')) - Number(b.includes('*')) || b.length - a.length)
      for (const [pattern, value] of declarations) {
        const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\*', '(.*)'), match = new RegExp('^' + escaped + '$').exec(entry)
        if (!match) continue
        const target = typeof value === 'string' ? value : value.browser ?? value.import ?? value.default
        assert.equal(typeof target, 'string', 'Public browser/import export ' + args.path)
        let source = target.replace('./dist/src/', './src/').replace('./dist/', './src/').replace(/\.js$/, '.ts').replace('*', match[1] ?? '')
        if (name === 'identity' && entry === './runtime') source = './src/runtime-entry.ts'
        if (name === 'identity' && entry === './runtime-source') source = target
        const path = [resolve(directory, source), resolve(directory, source.replace(/\.ts$/, '.tsx'))].find(existsSync)
        assert.ok(path, 'Current public source exists ' + args.path + ' → ' + source)
        aliases.push({ specifier: args.path, publicExport: pattern, path: relative(root, path) })
        return { path }
      }
      throw new Error('No current public export for ' + args.path)
    })
    builder.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async ({ path }) => {
      if (!path.startsWith(root + '/') || path.includes('/node_modules/')) return
      const source = await readFile(path, 'utf8'); inputs.set(path, hash(source)); const component = path.slice(path.lastIndexOf('/') + 1)
      if (component === 'AgentTaskAction.tsx' && process.env.AGENTMUX_FOCUS_PROMPT_MUTATION === 'leave-preview') {
        const anchor = '    setEditing(key)'
        assert.equal(source.split(anchor).length, 2, 'Unique original entry to the prompt editor')
        const contents = source.replace(anchor, '    void key')
        transformations.push({ path: relative(root, path), mutant: 'leave-preview', before: hash(source), compiledSource: hash(contents) })
        return { contents, loader: 'tsx' }
      }
      if (component === 'SessionPane.tsx') {
        const code = `import{createElement as h,useEffect}from'react';import{useAppStore}from${JSON.stringify(join(desktop, 'src/renderer/src/store.ts'))};export function SessionPane({sessionId,linkOrigin}){const key=linkOrigin.tabId+'/'+linkOrigin.regionId;useEffect(()=>{window.presentationLeaves.mounts.push(key);return()=>window.presentationLeaves.unmounts.push(key)},[key]);const draft=useAppStore(s=>s.agentComposerDrafts[sessionId]??'');return h('section',{'data-fixture-session':sessionId,'data-owner-tab':linkOrigin.tabId,'data-owner-region':linkOrigin.regionId,style:{display:'flex',flexDirection:'column',height:'100%',minHeight:0,padding:'16px',gap:'12px'}},h('small',{style:{color:'var(--text-muted)'}},'Isolated PTY painting · '+linkOrigin.regionId),h('strong',null,'Original Agent work surface'),h('textarea',{'aria-label':'Original draft '+key,value:draft,readOnly:true,style:{width:'100%',flex:1,minHeight:'80px',resize:'none'}}))}`
        transformations.push({ path: relative(root, path), isolated: 'PTY/Agent painting only', sourceSHA256: hash(source), loadedSHA256: hash(code) }); return { contents: code, loader: 'js' }
      }
      if (component === 'EditorPane.tsx' || component === 'GitBranchDiffPane.tsx') {
        const code = `export function ${component.slice(0, -4)}(){return null}`
        transformations.push({ path: relative(root, path), isolated: 'Unused Monaco painting; no file Region in scene', sourceSHA256: hash(source), loadedSHA256: hash(code) }); return { contents: code, loader: 'js' }
      }
      if (component === 'monaco.ts') {
        const code = 'export {}'
        transformations.push({ path: relative(root, path), isolated: 'Unused Monaco painting initialization; no file Region in scene', sourceSHA256: hash(source), loadedSHA256: hash(code) }); return { contents: code, loader: 'js' }
      }
      return { contents: source, loader: path.endsWith('tsx') ? 'tsx' : path.endsWith('ts') ? 'ts' : 'js' }
    })
    builder.onLoad({ filter: /\.css$/ }, async ({ path }) => {
      if (!path.startsWith(root + '/') || path.includes('/node_modules/')) return
      const source = await readFile(path, 'utf8'); inputs.set(path, hash(source))
      let contents = source
      const mutant = process.env.AGENTMUX_FOCUS_APPEARANCE_STYLE_MUTANT
      if (mutant === 'split-identity' && path.endsWith('/styles/focus-context-card.css')) {
        const before = ':is(.focus-context__avatar--compact-content, .focus-context__position) { visibility: hidden; }'
        assert.equal(source.split(before).length, 2, 'One identity replacement shared by the card and list')
        contents = source.replace(before, '.focus-context__avatar--compact-content { visibility: hidden; }')
        transformations.push({ path: relative(root, path), mutant, before: hash(source), compiledSource: hash(contents) })
      }
      if (mutant === 'split-derive-width' && path.endsWith('/styles/derive-panel.css')) {
        contents += '\n.focus-context-menu:has(> .agent-menu-derive) { inline-size: 30rem; }'
        transformations.push({ path: relative(root, path), mutant, before: hash(source), compiledSource: hash(contents) })
      }
      if (mutant === 'selected-frame' && path.endsWith('/styles/focus-context-card.css')) {
        const anchor = '.focus-context.is-selected { background: var(--focus-selected-surface); color: var(--text); }'
        const previous = '.focus-context.is-selected { background: var(--surface-3); color: var(--text); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--green) 72%, transparent), inset 3px 0 0 var(--green); }'
        assert.equal(source.split(anchor).length, 2, 'One original selected style owner')
        contents = source.replace(anchor, previous)
        transformations.push({ path: relative(root, path), mutant, before: hash(source), compiledSource: hash(contents), inverse: 'Restore only the previous selected green frame and side bar' })
      }
      if (mutant === 'preferences-scale' && path.endsWith('/styles/focus-project-menu.css')) {
        const anchor = ".focus-project-preferences.tab-context-menu[data-state='open'] { animation: none; }"
        assert.equal(source.split(anchor).length, 2, 'One original fixed-descendant host animation override')
        contents = source.replace(anchor, '')
        transformations.push({ path: relative(root, path), mutant, before: hash(source), compiledSource: hash(contents), inverse: 'Restore inherited shared menu-in animation on the exact preferences host' })
      }
      if (['oversized-menu', 'unbounded-menu'].includes(mutant) && path.endsWith('/styles/focus-project-menu.css')) {
        assert.ok(['oversized-menu', 'unbounded-menu'].includes(mutant), 'Known original style inverse')
        const before = mutant === 'oversized-menu' ? 'inline-size: max-content;' : 'max-height: calc(100vh - 16px);'
        const after = mutant === 'oversized-menu' ? 'inline-size: 410px;' : 'max-height: none;'
        assert.equal(source.split(before).length, 2, 'Unique actual style source anchor')
        contents = source.replace(before, after)
        transformations.push({ path: relative(root, path), mutant, before: hash(source), compiledSource: hash(contents) })
      }
      if (mutant === 'wrapped-footer' && path.endsWith('/styles/focus-context.css')) {
        const before = '.focus-zone-tags .focus-context__topic > span { display: block; overflow: hidden; white-space: nowrap;'
        assert.equal(source.split(before).length, 2, 'Unique footer line source anchor')
        contents = source.replace(before, '.focus-zone-tags .focus-context__topic > span { display: block; overflow: hidden; white-space: normal;')
        transformations.push({ path: relative(root, path), mutant, before: hash(source), compiledSource: hash(contents) })
      }
      if (mutant === 'starved-search' && path.endsWith('/styles/focus.css')) {
        const before = '.global-focus-surface .global-focus-main:has(> .focus-search-results) > .global-board-columns { flex-basis: 0; }'
        assert.equal(source.split(before).length, 2, 'Unique search allocation source anchor')
        contents = source.replace(before, '')
        transformations.push({ path: relative(root, path), mutant, before: hash(source), compiledSource: hash(contents) })
      }
      if (mutant === 'search-overflow' && path.endsWith('/styles/focus.css')) {
        const before = '.focus-search-results { display: flex; flex-direction: column; overflow: hidden;'
        assert.equal(source.split(before).length, 2, 'Unique search containment source anchor')
        contents = source.replace(before, '.focus-search-results {')
        transformations.push({ path: relative(root, path), mutant, before: hash(source), compiledSource: hash(contents) })
      }
      return { contents, loader: 'css' }
    })
  } }
  for (const input of captureInputs) { const path = join(root, input); inputs.set(path, hash(await readFile(path))) }
  inputs.set(join(desktop, 'src/main/project-appearance.ts'), hash(await readFile(join(desktop, 'src/main/project-appearance.ts'))))
  await build({ entryPoints: [join(desktop, 'src/main/project-appearance.ts')], outfile: join(privateRoot, 'project-appearance.cjs'), bundle: true, platform: 'node', format: 'cjs', plugins: [workspaceSource], logLevel: 'silent' })
  const iconRoot = 'packages/client-ui/src/assets/agent-icons'
  const icons = groupDiscussion || topicLauncher ? (await readdir(join(root, iconRoot))).filter(file => file.endsWith('.png')).sort()
    : takeoverRecipients ? ['gemini.png'] : []
  const out = icons.length ? join(privateRoot, 'renderer', 'out') : join(privateRoot, 'out')
  await mkdir(out, { recursive: true })
  if (icons.length) {
    // AgentProviderIcon resolves ../../src/assets relative to the Renderer bundle.
    const destination = join(privateRoot, 'src/assets/agent-icons')
    await mkdir(destination, { recursive: true })
    for (const file of icons) {
      const source = join(root, iconRoot, file), bytes = await readFile(source)
      await writeFile(join(destination, file), bytes)
      inputs.set(source, hash(bytes))
    }
  }
  const renderer = join(out, 'app.js'), buildResult = await build({ entryPoints: [join(fixture, 'entry.mjs')], outfile: renderer, bundle: true, platform: 'browser', format: 'esm', target: 'es2022', jsx: 'automatic', metafile: true,
    plugins: [workspaceSource], conditions: ['browser', 'import', 'production', 'default'], logLevel: 'silent', define: { __AGENTMUX_WEB_PREVIEW__: 'true', 'process.env.NODE_ENV': '"production"' }, loader: { '.png': 'file', '.jpg': 'file', '.avif': 'file', '.webp': 'file', '.gif': 'file', '.svg': 'file', '.woff2': 'file', '.woff': 'file', '.ttf': 'file' } })
  receipt.metafile = buildResult.metafile; receipt.aliases = aliases; receipt.inputs = Object.fromEntries([...inputs].map(([path, sha]) => [relative(root, path), sha])); receipt.transformations = transformations
  for (const suffix of ['App.tsx', 'GlobalFocusSurface.tsx', 'FocusFilters.tsx', 'WorkspaceWorkbench.tsx', 'StableWorkbenchView.tsx', 'store.ts', 'focus-lane-origin.ts']) assert.ok([...inputs.keys()].some(path => path.endsWith('/' + suffix)), 'Actual loaded ' + suffix)
  const html = join(out, 'index.html'); await writeFile(html, '<!doctype html><html><meta charset="utf-8"><link rel="stylesheet" href="./app.css"><div id="root"></div><script type="module" src="./app.js"></script></html>')
  receipt.compiled = { renderer: hash(await readFile(renderer)), css: hash(await readFile(join(out, 'app.css'))) }
  const env = { ...process.env, AGENTMUX_DESKTOP_USER_DATA: join(privateRoot, 'user-data'), AGENTMUX_RUNTIME_DIRECTORY: join(privateRoot, 'runtime'), AGENTMUX_STATE_DIRECTORY: join(privateRoot, 'state') }; delete env.ELECTRON_RUN_AS_NODE
  receipt.process = await runProbeProcess(require('electron'), [join(fixture, 'main.cjs'), html, privateRoot, evidence, ...modes], { temporaryRoot: privateRoot, cwd: root, env, timeoutMs: 60000, onLine: line => logs.push(line) })
  receipt.actual = JSON.parse(await readFile(join(evidence, 'actual.json'), 'utf8')); assert.equal(receipt.process.exitCode, 0, receipt.actual.failure?.message); assert.equal(receipt.actual.passed, true)
  receipt.frames = await Promise.all(receipt.actual.frames.map(async frame => ({ ...frame, sha256: hash(await readFile(join(evidence, frame.file))) })))
  if (fixedTargetOnly) {
    receipt.scope = 'fixed-launcher-target'
    for (const file of ['dark-fixed-launcher-target-1440.png', 'light-fixed-launcher-target-420.png'])
      assert.ok(receipt.frames.some(frame => frame.file === file), 'Actual fixed destination frame: ' + file)
  } else assert.ok(receipt.frames.length >= (topicLauncher ? 16 : savedInputs ? 8 : takeoverRecipients ? 14 : savedInProject ? 11 : combinedPreferences ? 14 : selectionSettings || groupOrganization ? 7 : neutralSurfaces ? process.env.AGENTMUX_FOCUS_APPEARANCE_STYLE_MUTANT === 'selected-frame' ? 1 : 4 : compactDiscussion ? 6 : groupDiscussion ? 8 : containerOrder ? 8 : 10), 'Actual complete App frames cover the selected bounded scenario')
  receipt.sourceAfter = Object.fromEntries(await Promise.all([...inputs.keys()].map(async path => {
    try { return [relative(root, path), hash(await readFile(path))] }
    catch (error) { if (error.code === 'ENOENT') return [relative(root, path), null]; throw error }
  })))
  receipt.affectedInputs = [...productInputs, ...captureInputs, ...icons.map(file => join(iconRoot, file))]
  if (topicLauncher) receipt.affectedInputs.push(...[
    'lib/focus-project-launcher.ts', 'lib/focus-workfaces.ts', 'components/FocusWorkfaces.tsx',
    'hooks/useProjectTopicCreation.ts', 'components/FocusProjectLauncher.tsx', 'components/NewTabSurface.tsx',
    'components/LauncherEnvironment.tsx', 'components/LauncherAgentDevice.tsx', 'components/agent-work-mode.css', 'styles/launcher.css',
  ].map(file => 'apps/desktop/src/renderer/src/' + file))
  if (compactDiscussion) receipt.affectedInputs.push(
    'apps/desktop/src/renderer/src/components/AgentMenuContent.tsx',
    'apps/desktop/src/renderer/src/components/FocusContextMenu.tsx',
    'apps/desktop/src/renderer/src/components/WorkbenchMenuHeading.tsx',
    'apps/desktop/src/renderer/src/components/DerivePanel.tsx',
    'apps/desktop/src/renderer/src/styles/derive-panel.css',
    'packages/client-ui/src/theme/icon-authored.ts',
    'packages/client-ui/src/theme/icon-catalog.ts',
  )
  if (takeoverRecipients) receipt.affectedInputs.push(
    'apps/desktop/src/renderer/src/components/AgentOperationFeedback.tsx',
    'apps/desktop/src/renderer/src/components/FocusContextRow.tsx',
    'apps/desktop/src/renderer/src/components/FocusTakeoverRecipients.tsx',
    'apps/desktop/src/renderer/src/components/QuickSwitcher.tsx',
    'apps/desktop/src/renderer/src/lib/focus-takeover-recipients.ts',
    'apps/desktop/src/renderer/src/lib/desktop-agent-presentation.ts',
    'apps/desktop/src/renderer/src/lib/session-presentation.ts',
    'apps/desktop/src/renderer/src/styles/focus-takeover-recipients.css',
    'apps/desktop/src/renderer/src/styles/agent-operation-feedback.css',
    'packages/client-ui/src/components/AvatarGroup.tsx',
    'packages/client-ui/src/styles/avatar-group.css',
  )
  for (const path of receipt.affectedInputs) {
    assert.equal(typeof receipt.inputs[path], 'string', 'Actual loaded affected input ' + path)
    assert.equal(receipt.sourceAfter[path], receipt.inputs[path], 'Affected source stable during capture ' + path)
  }
  receipt.peripheralCaptureDrift = Object.entries(receipt.inputs).filter(([path, sha]) => !receipt.affectedInputs.includes(path) && receipt.sourceAfter[path] !== sha)
    .map(([path, before]) => ({ path, before, after: receipt.sourceAfter[path], gate: 'Peripheral provenance; outside shared affected input scope.' }))
  if (takeoverRecipients || savedInputs) await writeFile(join(evidence, 'review.md'), '# ' + (savedInputs ? 'Input history' : 'Focus takeover destinations') + '\n\n' +
    'Open each complete Electron screenshot in [the capture receipt](receipt.json).\n\n' +
    receipt.frames.map(frame => `- [${frame.file}](${frame.file}) · ${frame.label}`).join('\n') + '\n')
  receipt.capturedPass = true
} catch (error) { receipt.failure = { name: error.name, message: error.message, stack: error.stack, ...(error.errors ? { errors: error.errors } : {}) }; process.exitCode = 1 }
finally {
  await writeFile(join(evidence, 'process.log'), logs.join('\n'))
  const remaining = await listProbeProcesses(-1, privateRoot); receipt.cleanup = { privateRoot, remaining, removed: false, evidencePreserved: true }
  if (!remaining.length) { await rm(privateRoot, { recursive: true }); receipt.cleanup.removed = true }
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log(JSON.stringify({ capturedPass: receipt.capturedPass, evidence, failure: receipt.failure?.message, pendingIndependentVisualReview: true }))
}

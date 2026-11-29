import { exerciseTerminalNeighbor, startTerminalNeighbor } from './terminal-neighbor.mjs'
import { sessionObservationResult } from '../../../src/shared/session-observation-result'
import { sessionInputWriteResult } from '../../../src/shared/session-input-result'
import { THEME_BOOTSTRAP_CHANNEL } from '../../../src/shared/theme-bootstrap'
import type { SessionControl } from '../../../src/shared/contracts'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain } from 'electron'
import { AgentMuxFileAgentSessionStore, AgentMuxControlServer, connectAgentMuxRpc, defaultAgentMuxRuntimeDirectory,
  defaultCtxmuxSocketPath, type AgentMuxClient } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { AgentMuxHostedRuntimeService } from '../../../../../packages/core/dist/hosted-runtime-service.js'
import { RuntimeController } from '../../../src/main/runtime-controller'
import { registerConversationReadIpc } from '../../../src/main/conversation-read-ipc'
import { localRuntimeConnector } from '../../../test/helpers/local-runtime-connector'
import type { AppConfig } from '../../../src/shared/contracts'
import { sceneRows, appendRow, draft, tierGapScene, tierGapRecord, tierGapOriginal } from './scene.mjs'
import { exerciseTieredReading, exerciseProcessGap } from './tiered-reading.mjs'
import { beginAnchorSample, patternWheelStart } from './anchor-sample.mjs'
import { surfaceRows, surfaceCaptured, exerciseSurfaces } from './surfaces.mjs'
import { exerciseIsolation } from './isolation.mjs'
import { integrityCaptured, updateIntegrityCaptured, exerciseIntegrity } from './integrity.mjs'
import { continueReading, currentBodyExpression, visibleRangeRect } from './directional-reading.mjs'
import { adjacentOriginalReply, directionEdge, exerciseDirectionalInput } from './directional-input.mjs'

const [html, privateRoot, phase, preload, evidence, nodeExecutable, scene, mobileExercise, mobilePreload, proofMode] = process.argv.slice(2)
app.on('window-all-closed', () => {})
const bootstrapIsolation = JSON.parse(await fs.readFile(path.join(privateRoot, 'process-' + phase, 'bootstrap-isolation.json'), 'utf8'))
assert.equal(bootstrapIsolation.pid, process.pid); assert.equal(bootstrapIsolation.phase, phase)
const electronPaths = Object.fromEntries(['home', 'appData', 'userData', 'sessionData'].map(name => [name, app.getPath(name as 'home' | 'appData' | 'userData' | 'sessionData')]))
assert.deepEqual(electronPaths, bootstrapIsolation.paths, 'Main consumes the already isolated original Electron paths')
process.stderr.write('Reading fixture modules loaded\n')
const config: AppConfig = { version: 9, hosts: [{ id: 'local', label: 'Private reading proof', kind: 'local' }],
  executors: { codex: { label: 'Controlled native writer', providerId: 'codex', command: nodeExecutable,
    args: [path.join(privateRoot, 'fake-codex-cli.mjs')], env: { AGENTMUX_FAKE_READY_MODE: 'before', AGENTMUX_FAKE_NATIVE_RECORD: '1',
      AGENTMUX_FAKE_NATIVE_RECORD_DIRECTORY: path.join(privateRoot, 'native'), ...(scene === 'surfaces' ? { AGENTMUX_FAKE_PERMISSION_REQUEST: '1' } : {}) }, injectAgentMuxGuide: false } },
  workspaces: [{ id: 'reading-workspace', hostId: 'local', name: 'Conversation reading', kind: 'folder', path: path.join(privateRoot, 'workspace') }],
  appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
let core: AgentMuxClient, win: BrowserWindow, server: AgentMuxControlServer, hosted: AgentMuxHostedRuntimeService, conversationIpc: ReturnType<typeof registerConversationReadIpc>
const storePath = path.join(privateRoot, 'agent-sessions.json')
const store = new AgentMuxFileAgentSessionStore(storePath)
const spatial = new AgentMuxSpatialStateStore(path.join(privateRoot, 'spatial-state.json'))
const unsubscribeSpatial = spatial.subscribe(state => { if (win && !win.isDestroyed()) win.webContents.send('reading-proof:spatial', state) })
const runtime = new RuntimeController(store, async (host, owner) => { core = await localRuntimeConnector(host, owner); return core })
const terminalNeighbor = proofMode === 'terminal-neighbor'
const terminalCalls: Array<{ kind: string; runId?: string; attachmentId?: string; bytes?: number; source?: string }> = []
let privateTerminal: Awaited<ReturnType<typeof startTerminalNeighbor>> | undefined
if (terminalNeighbor) {
  ipcMain.on(THEME_BOOTSTRAP_CHANNEL, event => { event.returnValue = null })
  const trusted = (event: Electron.IpcMainInvokeEvent) => assert.equal(event.sender.id, win.webContents.id)
  ipcMain.handle('sessions:attach', (event, control: SessionControl, after) => sessionObservationResult(async () => {
    trusted(event)
    const receipt = await runtime.attachSession(event.sender.id, control, after, config)
    terminalCalls.push({ kind: 'attach', runId: control.run.runId, attachmentId: receipt.attachmentId,
      bytes: receipt.replay.reduce((total, item) => total + item.dataBytes.byteLength, 0) })
    return receipt
  }))
  ipcMain.handle('sessions:detach', async (event, attachmentId) => {
    trusted(event); terminalCalls.push({ kind: 'detach', attachmentId })
    return runtime.detachSession(event.sender.id, attachmentId)
  })
  ipcMain.handle('sessions:replay', (event, attachmentId, after) => sessionObservationResult(async () => {
    trusted(event); terminalCalls.push({ kind: 'replay', attachmentId })
    return runtime.readSessionReplay(event.sender.id, attachmentId, after)
  }))
  ipcMain.handle('sessions:refreshAttachment', (event, control, attachmentId, after) => sessionObservationResult(async () => {
    trusted(event); terminalCalls.push({ kind: 'refresh', attachmentId })
    return runtime.refreshSessionAttachment(event.sender.id, control, attachmentId, after, config)
  }))
  ipcMain.handle('sessions:resize', async (event, attachmentId, cols, rows) => {
    trusted(event); terminalCalls.push({ kind: 'resize', attachmentId })
    return runtime.resizeSessionAttachment(event.sender.id, attachmentId, cols, rows)
  })
  ipcMain.handle('sessions:write', (event, control: SessionControl, data, source, observation) => sessionInputWriteResult(async () => {
    trusted(event)
    assert.equal(control.run.runId, privateTerminal?.reference.runId)
    assert.equal(source, 'user')
    assert.ok(['z', '组合'].includes(Buffer.from(data).toString()), 'The private proof owns only its bounded declared input')
    terminalCalls.push({ kind: 'write', runId: control.run.runId, bytes: Buffer.byteLength(data), source })
    return runtime.write(control, data, source, observation, { webContentsId: event.sender.id, window: null })
  }))
}
const calls: { operation: string; elapsedMs: number }[] = [], copies: string[] = []
const mobileToken = randomUUID(), ownerInstanceId = randomUUID(), authenticated: string[] = []
const result: Record<string, any> = { passed: false, phase, scene, pid: process.pid, samples: [],
  boundary: 'Actual private Electron App/Store/SessionPane/Activity; production preload/read IPC/JSON-RPC/Core. A repository CLI owns a real Run and native record; transcript body is controlled Provider-format input. Native DOM Range is set by the fixture. No vendor-model, physical-device, installation or aesthetic claim.' }
const stage = (step: string) => process.stderr.write(`Reading fixture waiting for ${step} at ${Math.round(performance.now())}ms\n`)
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const until = async <T>(read: () => T | Promise<T>, description: string, budget = 20000): Promise<T> => {
  const deadline = performance.now() + budget
  do { const observed = await read(); if (observed) return observed; await delay(30) } while (performance.now() < deadline)
  throw new Error(`Reading proof did not settle: ${description}`)
}
const ids = () => fs.readFile(path.join(privateRoot, 'ids.json'), 'utf8').then(JSON.parse)
const append = async (rows: unknown[]) => {
  const original = await ids(), stored = await store.readMetadata(original.sessionId)
  assert.equal(stored?.nativeHandle?.kind, 'provider')
  assert.equal(stored.nativeHandle.sessionId, original.nativeSessionId)
  const startedAt = Date.now()
  await fs.appendFile(stored.nativeHandle.transcriptPath!, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  return { startedAt, completedAt: Date.now() }
}
ipcMain.handle('reading-proof:request', async (event, operation, ...args) => {
  assert.equal(event.sender.id, win.webContents.id, 'Only the private proof renderer owns these operations')
  const started = performance.now()
  try {
    switch (operation) {
      case 'setup': return { config, phase, scene, terminalNeighbor, continuity: proofMode === 'continuity',
        directionInput: proofMode === 'direction-input', ids: phase === 'restore' ? await ids() : null }
      case 'spatial-read': return await spatial.read()
      case 'spatial-commit': return await spatial.commit(args[0])
      case 'providers': return await runtime.providerCatalog(args[0])
      case 'snapshot': {
        const snapshot = await runtime.snapshot(config)
        result.lastRuntimeSnapshot = snapshot
        return snapshot
      }
      case 'seed': {
        assert.equal(phase, 'seed'); assert.equal(args[0], scene)
        stage('isolated Run launch')
        const { session } = await runtime.launchAgent({ hostId: 'local', executorId: 'codex', workspacePath: config.workspaces[0]!.path }, config)
        stage('native handle')
        const stored = await until(async () => { const value = await store.readMetadata(session.id); return value?.nativeHandle?.kind === 'provider' && value.nativeHandle.transcriptPath ? value : null }, 'original native handle')
        if (terminalNeighbor) privateTerminal = await startTerminalNeighbor({ runtime, config, privateRoot, nodeExecutable })
        const value = { sessionId: session.id, runId: session.control.run.runId, nativeSessionId: stored.nativeHandle!.sessionId,
          ...(privateTerminal ? { terminal: privateTerminal.reference } : {}) }
        await fs.writeFile(path.join(privateRoot, 'ids.json'), JSON.stringify(value))
        const seeded = scene === 'surfaces' ? surfaceRows() : sceneRows(scene), preparationStarted = performance.now()
        const lastTurn = seeded.findLast((row: any) => row.type === 'event_msg' && row.payload?.type === 'task_complete') as
          { ordinal: number; payload: { turn_id: string } } | undefined
        result.preparationInput = { original: value, nativeHandle: stored.nativeHandle, lastTurn }
        // The original writer finishes its startup boundary before history is appended.
        // This receipt orders fixture input; it does not assert readiness or completion.
        if (lastTurn) stage('startup writer receipt')
        const startupReceipt = !lastTurn ? null : await until(async () => {
          const current = await store.readMetadata(session.id), receipt = current?.hookReceipt
          return current?.run.runId === value.runId && current.providerId === 'codex' &&
            current.nativeHandle?.kind === 'provider' && current.nativeHandle.providerId === 'codex' &&
            current.nativeHandle.sessionId === value.nativeSessionId && current.nativeHandle.transcriptPath === stored.nativeHandle!.transcriptPath &&
            receipt?.id === `stop-${session.id}-1` && receipt.eventName === 'Stop' &&
            receipt.agentSessionId === session.id && receipt.providerId === 'codex' && receipt.run.runId === value.runId &&
            receipt.subject?.kind === 'main' && receipt.subject.nativeSessionId === value.nativeSessionId ? receipt : null
        }, 'original native startup writer receipt')
        stage('original records append')
        await append(seeded)
        if (scene === 'surfaces') await store.applyTimelineMutation({ type: 'append', agentSessionId: session.id, item: surfaceCaptured(session.id) })
        if (scene === tierGapScene) {
          await store.applyTimelineMutation({ type: 'append', agentSessionId: session.id, item: { id: tierGapRecord, agentSessionId: session.id,
            kind: 'tool_call', source: 'native-hook', title: '过程原文', status: 'complete',
            toolInput: tierGapOriginal + '\n' + ('x'.repeat(256) + '\n').repeat(382), createdAt: 500, updatedAt: 500 } })
          const db = new DatabaseSync(storePath)
          try { assert.equal(db.prepare('DELETE FROM captured_process_headers WHERE session_id=? AND record_id=?').run(session.id, tierGapRecord).changes, 1) }
          finally { db.close() }
        }
        // Seeded completed turns are input preparation, not live work during scrolling.
        // Keep every original observation; wait for its exact durable final projection.
        if (lastTurn) {
          assert.ok(Number.isSafeInteger(lastTurn.ordinal) && typeof lastTurn.payload.turn_id === 'string')
          const turnId = lastTurn.payload.turn_id
          stage('last native turn and activity commit')
          const prepared = await until(async () => {
            const current = await store.readMetadata(session.id), commit = current?.activityCommit
            const scope = current?.nativeTurnEnds, end = scope?.turns[turnId]
            if (current?.run.runId !== value.runId || current.nativeHandle?.kind !== 'provider' || current.nativeHandle.sessionId !== value.nativeSessionId ||
              scope?.run.runId !== value.runId || scope.providerId !== 'codex' || scope.nativeHandle.kind !== 'provider' || scope.nativeHandle.sessionId !== value.nativeSessionId || !end ||
              current.semanticStatus?.source !== 'native-transcript' || current.semanticStatus.nativeTurnId !== turnId || current.semanticStatus.state !== 'done' ||
              !commit?.latestCommitted || commit.latest.id !== JSON.stringify(['activity-state', 'native-transcript', value.runId, end.recordId])) return null
            return { semanticStatus: current.semanticStatus, nativeEnd: end, activity: commit.latest }
          }, 'seeded original native turn and activity committed: ' + turnId, 120000)
          const captured = await store.readCapturedHistory(session.id, { recordId: prepared.activity.id, limit: 1 })
          assert.equal(captured.records.length, 1)
          assert.equal(captured.records[0]!.item.id, prepared.activity.id)
          assert.deepEqual(captured.records[0]!.item.activityState, prepared.activity.activityState)
          result.preparation = { kind: 'native-turn-committed', elapsedMs: performance.now() - preparationStarted,
            original: value, startupReceipt, turnId, ordinal: lastTurn.ordinal, ...prepared,
            captured: { stream: captured.stream, sequence: captured.records[0]!.sequence, revision: captured.records[0]!.revision },
            boundary: 'Original input preparation completed before App rendering and the first conversation read. The fixture removed no source records; Provider gap diagnostics retain their original meaning.' }
        } else {
          // The surfaces input has no turn-end protocol fact. In particular its
          // real pending PermissionRequest must not be guessed into a done state.
          result.preparation = { kind: 'records-appended-without-turn-end', elapsedMs: performance.now() - preparationStarted,
            original: value, turnId: null, rows: seeded.length, boundary: 'No seeded native terminal turn; no completion or semantic convergence is claimed.' }
        }
        if (scene === 'integrity') for (const item of integrityCaptured(session.id))
          await store.applyTimelineMutation({ type: 'append', agentSessionId: session.id, item })
        stage('first App records')
        return value
      }
      case 'attach': return await runtime.attachSession(event.sender.id, args[0], args[1] ?? 0, config)
      case 'detach': return await runtime.detachSession(event.sender.id, args[0])
      case 'replay': return await runtime.readSessionReplay(event.sender.id, args[0], args[1])
      case 'resize': return await runtime.resizeSessionAttachment(event.sender.id, args[0], args[1], args[2])
      case 'terminal-protocol': {
        assert.equal(args[2], 'terminal-protocol', 'Reading has no human terminal input intent')
        return await runtime.write(args[0], args[1], args[2])
      }
      case 'resolve': return await runtime.resolveSession(args[0], config)
      case 'refresh': return await runtime.refresh(args[0], config)
      case 'recover': {
        const original = await ids()
        assert.equal(args[0].agentSessionId, original.sessionId)
        assert.equal(args[0].run.runId, original.runId)
        assert.equal(args[3]?.trigger, 'startup'); assert.equal(args[3]?.input, undefined)
        const recovered = await runtime.recoverSession(args[0], config, args[1], args[2], args[3])
        assert.equal(recovered.kind, 'reattachable', 'A healthy original Run reattaches without a replacement')
        return recovered
      }
      case 'historyPage': return await runtime.sessionHistoryPage(args[0], args[1], config)
      case 'timeline': return await runtime.sessionTimeline(args[0])
      case 'historySource': return await runtime.sessionHistorySource(args[0])
      case 'historySources': return await runtime.sessionHistorySources(args[0])
      case 'historyResource': return await runtime.sessionHistoryResource(args[0], args[1], config)
      case 'readHistory': return await core.readAgentSessionHistory({ ...args[1], hostId: args[0].hostId, agentSessionId: args[0].agentSessionId })
      case 'inputMailbox': return await core.readAgentInputMailbox({ ...args[1], agentSessionId: args[0].agentSessionId })
      case 'copy': copies.push(args[0]); return
      case 'flush': await win.webContents.session.flushStorageData(); return
      default: throw new Error(`Unexpected private reading operation: ${operation}${operation === 'unexpected-control' ? '/' + args[0] : ''}`)
    }
  } catch (error) {
    if (operation === 'seed') {
      try {
        const original = await ids(), current = await store.readMetadata(original.sessionId)
        result.preparationFailure = { original, metadata: current && { providerId: current.providerId, run: current.run,
          nativeHandle: current.nativeHandle, hookReceipt: current.hookReceipt, semanticStatus: current.semanticStatus,
          nativeTurnEnds: current.nativeTurnEnds, activityCommit: current.activityCommit } }
        const handle = result.preparationInput?.nativeHandle
        if (handle?.kind === 'provider' && handle.transcriptPath) {
          const bytes = await fs.readFile(handle.transcriptPath), file = `${scene}-${phase}-preparation-native.jsonl`
          await fs.writeFile(path.join(evidence, file), bytes)
          result.preparationFailure.native = { file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
        }
      } catch (observationError) { result.preparationObservationError = String(observationError) }
    }
    throw error
  } finally { calls.push({ operation, elapsedMs: performance.now() - started }) }
})

app.whenReady().then(async () => {
  process.stderr.write('Reading fixture Electron ready\n')
  const read = (expression: string) => win.webContents.executeJavaScript(expression)
  const ready = (expression: string, description = expression) => until(() => read(expression), description)
  const shot = async (name: string) => {
    await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    await fs.writeFile(path.join(evidence, `${scene}-${phase}-${name}.png`), (await win.webContents.capturePage()).toPNG())
  }
  const click = async (expression: string, horizontalFraction = 0.5) => {
    const action: Record<string, any> = { expression }
    ;(result.clicks ??= []).push(action)
    try {
      await read(`(() => {
        const node=${expression}; if(!node)throw new Error('Missing original click target');
        const panel=node.closest('.composer-mailbox'), events=[];
        const describe=n=>n instanceof Element?{tag:n.tagName,id:n.id,role:n.getAttribute('role'),control:n.getAttribute('aria-controls')}:null;
        const facts=()=>{
          const r=node.getBoundingClientRect(), x=r.x+r.width*${JSON.stringify(horizontalFraction)}, y=r.y+r.height/2;
          const animations=(panel??node).getAnimations({subtree:true}).filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime)&&(a.pending||a.playState==='running'||a.playState==='paused'));
          const surface=panel?{open:panel.matches(':popover-open'),state:panel.dataset.state,inert:panel.inert,opacity:Number(getComputedStyle(panel).opacity),rect:panel.getBoundingClientRect().toJSON(),maxWidth:panel.style.maxWidth,maxHeight:panel.style.maxHeight}:null;
          const actionable=node.isConnected&&node.checkVisibility()&&!node.matches(':disabled')&&!node.closest('[inert]')&&r.width>0&&r.height>0&&!animations.length;
          return {target:describe(node),rect:r.toJSON(),x,y,hit:node.contains(document.elementFromPoint(x,y)),
            canReveal:actionable&&!panel&&node.matches('button'),
            ready:actionable&&x>=0&&y>=0&&x<innerWidth&&y<innerHeight&&(!surface||surface.open&&surface.state==='open'&&!surface.inert&&surface.opacity>=.999),
            surface,animations:animations.map(a=>({state:a.playState,pending:a.pending,time:a.currentTime,end:a.effect.getComputedTiming().endTime})),
            tabs:panel?[...panel.querySelectorAll('[role="tab"]')].map(n=>({id:n.id,selected:n.getAttribute('aria-selected'),control:n.getAttribute('aria-controls')})):[]};
        };
        const observe=event=>{const value={type:event.type,trusted:event.isTrusted,target:describe(event.target),contains:node.contains(event.target),pathIncludesTarget:event.composedPath().includes(node),button:event.button,buttons:event.buttons,x:event.clientX,y:event.clientY};events.push(value);readingProof.mark('native-click-input',value)};
        for(const type of ['pointerdown','pointerup','click'])document.addEventListener(type,observe,{capture:true,passive:true});
        window.readingClick={facts,reveal(){readingProof.mark('native-click-reveal',{target:describe(node),rect:node.getBoundingClientRect().toJSON()});node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})},finish(){for(const type of ['pointerdown','pointerup','click'])document.removeEventListener(type,observe,true);delete window.readingClick;return {events,after:facts()}}};
      })()`)
      const point = () => until(async () => {
        const before = await read('readingClick.facts()')
        if (before.canReveal && (!before.ready || !before.hit)) {
          await read('readingClick.reveal()')
          return null
        }
        if (!before.ready) return null
        await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
        const after = await read('readingClick.facts()')
        return after.ready && after.hit && ['x', 'y', 'width', 'height'].every(key => after.rect[key] === before.rect[key]) ? after : null
      }, 'Original click target has a stable native hit')
      action.beforeHover = await point()
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: action.beforeHover.x, y: action.beforeHover.y })
      action.point = await point()
      for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',
        { type, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, x: action.point.x, y: action.point.y })
      await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
    } finally {
      action.receipt = await read('window.readingClick?.finish()').catch(error => { action.observationError = String(error); return null })
    }
    assert.ok(action.receipt, 'The original native click observation is retained')
    assert.deepEqual(action.receipt.events.map((event: any) => event.type), ['pointerdown', 'pointerup', 'click'])
    assert.ok(action.receipt.events.every((event: any) => event.trusted && event.contains && event.pathIncludesTarget && event.button === 0),
      'One complete trusted native click reaches the exact original target')
    return action.receipt
  }
  const selectOriginal = () => ready(`(() => {
      const feed=document.querySelector('.activity-feed'), bounds=feed.getBoundingClientRect();
      const visible=${visibleRangeRect};
      let body,text,range;
      for(const candidateBody of feed.querySelectorAll('.log-turn__body')){
        const bodyRect=candidateBody.getBoundingClientRect();if(bodyRect.bottom<=bounds.top||bodyRect.top>=bounds.bottom)continue;
        const walker=document.createTreeWalker(candidateBody,NodeFilter.SHOW_TEXT);
        while(text=walker.nextNode()){for(let start=0;start<=text.textContent.length-12;start++){
          const candidate=document.createRange();candidate.setStart(text,start);candidate.setEnd(text,start+12);
          if(candidate.getClientRects().length===1&&visible(feed,text.parentElement,candidate)){range=candidate;body=candidateBody;break}
        }if(range)break}if(range)break;
      }
      if(!range)return null;
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      window.readingSelectedNode=text;window.readingSelectedBody=body;window.readingSelectedRange=range;
      window.readingSelectedOffsets={start:range.startOffset,end:range.endOffset};
      return {text:selection.toString(),top:range.getBoundingClientRect().top,bodyTop:body.getBoundingClientRect().top,
        source:body.closest('[data-message-source-key]')?.dataset.messageSourceKey}; })()`, 'A presented original record offers a visible text range')
  const inspectSelection = () => read(`(() => {
    const selection=getSelection(),range=selection.rangeCount===1?selection.getRangeAt(0):null;
    const node=readingSelectedNode,body=readingSelectedBody,offsets=readingSelectedOffsets;
    return {text:selection.toString(),sameNode:node.isConnected,sameBody:body.isConnected&&body.contains(node),
      sameRange:range===readingSelectedRange&&range.startContainer===node&&range.endContainer===node&&range.startOffset===offsets.start&&range.endOffset===offsets.end,
      visible:!!range&&range.getClientRects().length===1&&!!(${visibleRangeRect})(document.querySelector('.activity-feed'),node.parentElement,range),
      top:range?.getBoundingClientRect().top??null,bodyTop:body.getBoundingClientRect().top};
  })()`)
  const retainsSelection = (before: Awaited<ReturnType<typeof selectOriginal>>, after: Awaited<ReturnType<typeof inspectSelection>>) =>
    after.text === before.text && after.sameRange && after.sameNode && after.sameBody && after.visible &&
      Math.abs(after.top - before.top) <= 2 && Math.abs(after.bodyTop - before.bodyTop) <= 2
  const taskMetrics = async () => {
    const { metrics } = await win.webContents.debugger.sendCommand('Performance.getMetrics')
    const names = ['Timestamp', 'TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration',
      'DevToolsCommandDuration', 'LayoutCount', 'RecalcStyleCount']
    const values = Object.fromEntries(metrics.filter((item: { name: string }) => names.includes(item.name))
      .map((item: { name: string; value: number }) => [item.name, item.value]))
    assert.ok(Number.isFinite(values.TaskDuration) && Number.isFinite(values.Timestamp), 'Original Renderer task timing is available')
    return { timeDomain: 'timeTicks', values, unavailable: names.filter(name => !Object.hasOwn(values, name)),
      boundary: 'Cumulative Renderer task occupancy in wall-clock seconds, including fixture reads and DevTools commands. Subcategories overlap; no overhead is subtracted.' }
  }
  const sample = async (name: string) => result.samples.push({ name,
    ...await read('({at:performance.now(),ui:readingProof.inspect(),reads:readingProof.reads.length,metrics:readingProof.snapshotMetrics()})'),
    taskMetrics: await taskMetrics() })
  const runMobileOnce = async () => {
    if (scene === 'surfaces' || scene === 'integrity' || !mobileExercise || !result.mobileSetup || result.mobileAttempted) return
    result.mobileAttempted = true
    const { runMobile } = await import(pathToFileURL(mobileExercise).href)
    result.mobile = await runMobile({ BrowserWindow, setup: { mobile: result.mobileSetup }, evidence, scene, phase, preload: mobilePreload,
      readingPattern: proofMode === 'reading-pattern', tiered: proofMode === 'tiered-reading',
      appendDuringSelection: async (suffix = phase) => {
        const row = appendRow(scene, `mobile-${suffix}`)
        await append([row])
        return { recordId: row.payload.id }
      } })
  }
  try {
    process.stderr.write('Reading fixture preparing original Runtime\n')
    runtime.commit(await runtime.prepare(config))
    process.stderr.write('Reading fixture original Runtime prepared\n')
    const runtimeIdentityFile = path.join(privateRoot, 'host-runtime-id')
    if (phase === 'seed') await fs.writeFile(runtimeIdentityFile, randomUUID(), { flag: 'wx' })
    const runtimeId = await fs.readFile(runtimeIdentityFile, 'utf8')
    const mobilePortFile = path.join(privateRoot, 'mobile-port')
    const mobilePort = phase === 'seed' ? 0 : Number(await fs.readFile(mobilePortFile, 'utf8'))
    hosted = new AgentMuxHostedRuntimeService(core, null, () => ({ runtimeId, ownerInstanceId, protocolVersion: 2,
      processId: process.pid, availability: 'connected', ctxmux: core.runtimeIdentity() }))
    server = new AgentMuxControlServer({ coreClients: () => [{ hostId: 'local', client: core }], socketPath: path.join(privateRoot, 'reading.sock'),
      hostedRuntime: () => hosted, operationSource: context => context.principal?.id === 'reading-mobile-device'
        ? { hostId: 'local', deviceId: 'reading-mobile-device', name: 'Private Mobile reading' } : undefined,
      http: { host: '127.0.0.1', port: mobilePort, authorize(request) {
        if (request.headers.get('authorization') !== 'Bearer ' + mobileToken) return null
        authenticated.push('reading-mobile-device')
        return { principal: { kind: 'device', id: 'reading-mobile-device' }, assertCurrent() {
          assert.equal(request.headers.get('authorization'), 'Bearer ' + mobileToken)
        } }
      }, async route(request) {
        const url = new URL(request.url)
        if (request.method !== 'GET' || !url.pathname.startsWith('/mobile/')) return null
        const base = path.join(path.dirname(html), 'mobile'), file = path.resolve(base, decodeURIComponent(url.pathname.slice('/mobile/'.length)))
        if (!file.startsWith(base + path.sep)) return new Response('Unknown private asset', { status: 404 })
        const type = file.endsWith('.html') ? 'text/html' : file.endsWith('.css') ? 'text/css' : 'text/javascript'
        return new Response(await fs.readFile(file), { headers: { 'Content-Type': type } })
      } } })
    await server.start()
    if (phase === 'seed') await fs.writeFile(mobilePortFile, String(server.httpAddress!.port), { flag: 'wx' })
    conversationIpc = registerConversationReadIpc({ handle: (channel, listener) => ipcMain.handle(channel, listener),
      trust: (_channel, event) => assert.equal(event.sender.id, win.webContents.id),
      connect: () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }) })
    win = new BrowserWindow({ width: 1280, height: 940, show: false,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, preload } })
    runtime.attach(win.webContents)
    win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) process.stderr.write(`Renderer: ${message}\n`) })
    stage(phase === 'restore' ? 'restored App records' : 'Renderer setup')
    await win.loadFile(html)
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Performance.enable', { timeDomain: 'timeTicks' })
    result.taskMetricsStart = await taskMetrics()
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    await until(() => read('window.readingProof?.inspect().rows.length > 0 && readingProof.reads.length > 0'),
      'original App records after durable input preparation', phase === 'seed' ? 140000 : 20000)
    if (proofMode === 'direction-input') {
      stage('pending caption and original body')
      result.firstReadingPresentation = await read('readingProof.firstReadingPresentation()')
      assert.deepEqual(result.firstReadingPresentation, { pending: true, visible: true },
        'The original first reading frame exposes its pending caption before the read completes')
    }
    result.ids = await ids()
    const nativeMetadata = await store.readMetadata(result.ids.sessionId), diagnostics = await core.runtimeDiagnostics()
    assert.equal(nativeMetadata?.nativeHandle?.kind, 'provider')
    assert.equal(nativeMetadata!.nativeHandle!.sessionId, result.ids.nativeSessionId)
    const nativeTranscript = nativeMetadata!.nativeHandle!.transcriptPath
    assert.ok(nativeTranscript && !path.relative(path.join(privateRoot, 'native'), nativeTranscript).startsWith('..'))
    result.isolationPaths = { sceneRoot: privateRoot, bootstrap: bootstrapIsolation, electron: electronPaths,
      core: { store: store.path, spatial: spatial.path, runtime: defaultAgentMuxRuntimeDirectory(), socket: defaultCtxmuxSocketPath(),
        state: diagnostics.ctxmux.state, queue: core.agentMessageQueuePath() }, native: nativeTranscript, workspace: config.workspaces[0]!.path,
      unusedStorageOwners: 'Only this private folder workspace is configured. ScratchTopics is an unbound helper; no scratch/Notes/Mote/connector storage owner is opened by this fixture.' }
    assert.deepEqual(config.workspaces.map(workspace => ({ kind: workspace.kind, path: workspace.path })), [{ kind: 'folder', path: path.join(privateRoot, 'workspace') }])
    assert.equal(result.isolationPaths.core.store, path.join(privateRoot, 'agent-sessions.json'))
    assert.equal(result.isolationPaths.core.spatial, path.join(privateRoot, 'spatial-state.json'))
    assert.equal(result.isolationPaths.core.runtime, path.join(privateRoot, 'runtime'))
    assert.equal(result.isolationPaths.core.socket, path.join(privateRoot, 'runtime/ctxmux.sock'))
    assert.equal(result.isolationPaths.core.state.configuredDirectory, path.join(privateRoot, 'runtime/state/ctxmux'))
    assert.equal(result.isolationPaths.core.queue, path.join(privateRoot, 'messages.ndjson'))
    result.mobileSetup = { url: `http://127.0.0.1:${server.httpAddress!.port}/`, token: mobileToken, agentSessionId: result.ids.sessionId, runtimeId }
    result.initialState = await read('readingProof.state()')
    assert.equal(result.initialState.drafts[result.ids.sessionId], draft)
    assert.equal(result.initialState.tabs['reading-tab'].regions['reading-region'].sessionId, result.ids.sessionId)
    if (phase === 'restore') {
      assert.deepEqual(result.initialState, JSON.parse(await fs.readFile(path.join(privateRoot, 'expected.json'), 'utf8')), 'Original durable workface and unsent draft survive a separate Electron process')
      assert.equal(calls.filter(call => call.operation === 'seed').length, 0, 'Restart never reseeds the original workface')
    }
    if (proofMode === 'continuity') {
      const latest = await ready('readingProof.latestWitness()')
      const cut = await ready(`(() => {
        const owner = readingProof.consumer();
        const cut = owner?.watch.bound && !owner.inFlight && readingProof.nativeCut();
        if (cut) readingProof.mark('live-append-intent');
        return cut;
      })()`)
      const appended = appendRow(scene, 'continuity')
      const written = await append([appended])
      const live = await ready(`readingProof.nativeReadingWitness(${JSON.stringify(appended.payload.id)},true)`)
      assert.notEqual(live.cut, cut, 'A real native append must advance the accepted cut')
      await read(`readingProof.waitForReadableWindow(${JSON.stringify(live.at)},${JSON.stringify(live.windowId)})`)
      const earlier = await read(`(() => {
        const feed=document.querySelector('.activity-feed'), bounds=feed.getBoundingClientRect();
        return {point:{x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2}, top:feed.scrollTop,
          original:[...feed.querySelectorAll('[data-native-record-id]')].map(row=>row.dataset.nativeRecordId),
          wheelCount:readingProof.events.filter(event=>event.type==='wheel').length};
      })()`)
      assert.ok(earlier.top > 0 && earlier.original.includes(latest.recordId))
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', ...earlier.point, deltaX: 0, deltaY: -earlier.top - 100 })
      const wheel = await ready(`readingProof.events.filter(event=>event.type==='wheel').slice(${earlier.wheelCount}).find(event=>event.detail.trusted&&event.detail.deltaY<0)`)
      const older = await ready(`readingProof.earlierWitness(${JSON.stringify(earlier.original)})`)
      assert.equal(older.windowId, live.windowId, 'Earlier uses the accepted original view')
      assert.ok(older.revision > live.revision && older.at >= wheel.at)
      result.reads = await read('readingProof.reads')
      result.readingMetrics = await read('readingProof.snapshotMetrics()')
      result.taskMetrics = await taskMetrics()
      result.continuity = { latest, live, written, older, wheelAt: wheel.at, electron: process.versions.electron,
        olderReservePx: await read('document.querySelector(".activity-feed").scrollTop') }
      // Keep the original whole-trial sample frozen. The same Renderer has a
      // separate, fixed period to expose work deferred until after Earlier.
      result.phaseObservation = await read(
        `readingProof.observeAfterEarlier(${JSON.stringify(older.at)},${result.readingMetrics.frames.length},${JSON.stringify(older.windowId)})`)
      // Continue only after the original measurements and fixed opportunity
      // have closed. Additional layout and task costs have separate endpoints.
      const before = earlier.original.filter((id: string) => id.startsWith(scene + '-answer-'))
      const after = await read(`[...document.querySelectorAll('[data-workbench-region-id="reading-region"] .activity-feed [data-native-record-id]')].map(row => row.dataset.nativeRecordId)`)
      const adjacent = adjacentOriginalReply(scene, 'older', before, after)
      const passages = sceneRows(scene).find(row => row.payload?.id === adjacent)!.payload.content[0].text.split('\n\n')
      const start = await taskMetrics()
      const next = await continueReading({ read, ready,
        native: (method: string, parameters: Record<string, unknown>) => win.webContents.debugger.sendCommand(method, parameters) },
      adjacent, passages, 'older')
      assert.equal(next.readable.windowId, older.windowId)
      assert.equal(next.readable.cut, older.cut)
      assert.ok(next.readable.revision >= older.revision)
      const frozen = result.readingMetrics.frames.length + result.phaseObservation.frameEnds.length
      const observation = await read(`readingProof.observeAfterEarlier(${next.readable.at},${frozen},${JSON.stringify(older.windowId)})`)
      const end = await taskMetrics()
      result.nextScreen = { before, ...next, observation, counters: { before: start.values, after: end.values },
        reads: await read(`readingProof.reads.slice(${result.reads.length})`) }
      result.passed = true
      return
    }
    const patternFeed = '[data-workbench-region-id="reading-region"] .activity-feed'
    const patternStart = `(${patternWheelStart})(${JSON.stringify(patternFeed)},${JSON.stringify(scene + '-answer-96')})`
    if (proofMode === 'reading-pattern') result.patternStart = await ready(patternStart, 'Original answer at the scrollable reading tail')
    const selectionTrial = (scene === 'dense' || scene === 'longbody') && ['acceptance', 'anchor', 'cost'].includes(proofMode)
    const previousAppends = selectionTrial && phase === 'restore' ? [appendRow(scene, 'desktop-seed'), appendRow(scene, 'mobile-seed')] : []
    const originalTail = previousAppends.at(-1)?.payload.id ?? scene + '-answer-96'
    const currentTail = `(() => {
      const state = readingProof.directionState()
      return state && !state.navigation.newer && readingProof.nativeReadingWitness(${JSON.stringify(originalTail)}, true)
    })()`
    if (selectionTrial) result.initialTail = await ready(currentTail, 'The original latest body is visible before preloading')
    await sample('first-readable')
    if (proofMode !== 'tiered-reading') await shot('current')
    if (terminalNeighbor) {
      assert.ok(privateTerminal)
      result.nativeTerminal = await exerciseTerminalNeighbor({ win, read, ready, until, click, shot, taskMetrics, calls: terminalCalls,
        core, runtime, config, privateTerminal, nodeExecutable, append: () => {
          const row = appendRow(scene, 'terminal-neighbor')
          return append([row]).then(() => row.payload.id)
        } })
      result.passed = true
      return
    }
    if (proofMode === 'reading-pattern') {
      // Capture takes two frames. Recheck the same target immediately before input.
      const before = result.patternWheel = await read(patternStart)
      assert.ok(before && before.windowId === result.patternStart.windowId && before.cut === result.patternStart.cut,
        'The original reading target and native cut must survive the current screenshot')
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', ...before.point, deltaX: 0, deltaY: -250 })
      await ready(`(() => { const feed=document.querySelector(${JSON.stringify(patternFeed)}); return readingProof.events.slice(${before.eventIndex}).some(event => event.type==='wheel' && event.detail.trusted && event.detail.deltaY===-250) && feed.scrollHeight-feed.clientHeight-feed.scrollTop>64 })()`)
      await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      const ordinary = appendRow(scene, 'desktop-anchor-sample'), cut = await read('readingProof.nativeCut()')
      assert.ok(cut, 'The original native frontier is observed before appending')
      const finish = await beginAnchorSample(read, win.webContents.debugger, patternFeed)
      await append([ordinary])
      const accepted = await ready(`readingProof.appendDisposition(${JSON.stringify(cut)},${JSON.stringify(ordinary.payload.id)},false)`)
      await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      result.anchorSample = { ...await finish(), recordId: ordinary.payload.id, acceptedRevision: accepted.accepted.revision }
      await shot('ordinary-append')
      await runMobileOnce()
      assert.equal(result.mobile?.passed, true, 'Mobile also presented its original measured append')
      result.passed = true
      return
    }
    if (proofMode === 'tiered-reading') {
      const exercise = scene === tierGapScene ? exerciseProcessGap : exerciseTieredReading
      result.tiered = await exercise({ read, ready, shot, scene, click: selector => click('document.querySelector(' + JSON.stringify(selector) + ')'),
        feed: '.activity-feed', reads: 'readingProof.reads' })
    } else if (proofMode === 'direction-input') result.directionInput = await exerciseDirectionalInput({ read, ready, shot, scene, phase, append,
      native: (method: string, parameters: Record<string, unknown>) => win.webContents.debugger.sendCommand(method, parameters) })
    else if (scene === 'surfaces') result.surfaces = await exerciseSurfaces({ read, click, shot, until, copies,
      resize: async (width: number) => { win.setContentSize(width, win.getContentSize()[1]); await ready(`innerWidth === ${width}`) } })
    else if (scene === 'integrity') result.integrity = await exerciseIntegrity({ read, click, shot, until, append, appendRow, phase,
      updateCaptured: () => updateIntegrityCaptured(store, core, result.ids.sessionId),
      native: (method: string, parameters: Record<string, unknown>) => win.webContents.debugger.sendCommand(method, parameters) })
    else {
    // A preserve-current preload needs space for its incoming page. Exercise
    // that contract before rapid scrolling can fill the bounded window.
    const earlier = await read(`(async () => {
      const before = readingProof.directionState();
      if (!before?.navigation?.older) throw Error('The settled original window must have earlier history');
      const point = readingProof.prepareDirection('older', false);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const active = readingProof.directionState();
      const pageStarted = readingProof.events.slice(before.eventIndex).some(event => event.type === 'read-start' &&
        event.detail.method === 'readAgentConversation' && event.detail.input.cursor !== undefined);
      if (pageStarted || active?.id !== before.id || active.revision !== before.revision)
        throw Error('Positioning must leave the original window idle without starting an earlier page');
      const edge = (${directionEdge})(document.querySelector('.activity-feed'), 'older');
      if (!edge?.near || edge.distance < 4) throw Error('The wheel needs room before the original earlier boundary');
      readingProof.holdEarlier();
      // Chromium can move the compositor before dispatching the wheel. Leave
      // space for both that movement and the reader's projection of the delta.
      return { x: point.x, y: point.startY, deltaY: -Math.min(32, Math.floor(edge.distance / 4)),
        eventIndex: readingProof.events.length };
    })()`)
    const { eventIndex, ...wheel } = earlier
    await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheel, deltaX: 0 })
    await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => { readingProof.mark("delayed-wheel-painted"); resolve(true) })))')
    await ready('readingProof.heldEarlier()')
    const delayed = await read(`(() => {
      const events = readingProof.events.slice(${eventIndex});
      return { wheels: events.filter(event => event.type === 'wheel'), held: events.find(event => event.type === 'held-earlier-response') };
    })()`)
    assert.equal(delayed.wheels.length, 1)
    assert.deepEqual(delayed.wheels[0].detail, { trusted: true, deltaY: wheel.deltaY })
    assert.ok(delayed.held?.detail.started >= delayed.wheels[0].at, 'The trusted wheel starts the exact held earlier request')
    result.delayedPageSelection = { before: await selectOriginal() }
    await read('readingProof.releaseEarlier()')
    result.delayedPageSelection.disposition = await ready('readingProof.releasedEarlier()')
    await read('new Promise(resolve => {let n=0;function next(){readingProof.mark("delayed-page-frame");if(++n===18)resolve(true);else requestAnimationFrame(next)}requestAnimationFrame(next)})')
    result.delayedPageSelection.after = await inspectSelection()
    result.delayedPageSelection.passed = retainsSelection(result.delayedPageSelection.before, result.delayedPageSelection.after)
    await read('getSelection().removeAllRanges()')
    await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    await ready('readingProof.directionState()', 'The original page settles after releasing the selection')
    for (let n = 0; n < 8; n++) {
      const point = await read('(() => { const r=document.querySelector(".activity-feed").getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()')
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 0, deltaY: -620 })
      await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await sample(`wheel-${n}`)
    }
    result.afterRapidWheel = await read('readingProof.inspect()')
    result.inflightSelection = { before: await selectOriginal() }
    await read('readingProof.mark("inflight-selection")')
    await read('new Promise(resolve => {let frames=0;function next(){readingProof.mark("selected-frame");if(++frames===18)resolve(true);else requestAnimationFrame(next)}requestAnimationFrame(next)})')
    result.inflightSelection.after = await inspectSelection()
    result.inflightSelection.passed = retainsSelection(result.inflightSelection.before, result.inflightSelection.after)
    await read('getSelection().removeAllRanges();readingProof.mark("inflight-selection-cleared")')
    await read(`new Promise((resolve,reject) => {
      let previous='',stable=0,frames=0;
      function check(){const feed=document.querySelector('.activity-feed');
        const value=JSON.stringify([feed.scrollTop,feed.scrollHeight,readingProof.reads.length]);
        stable=value===previous&&!feed.querySelector('[aria-busy="true"]')?stable+1:0;previous=value;
        if(stable>=12)return resolve(true);if(++frames>600)return reject(new Error('Reading viewport did not settle'));
        requestAnimationFrame(check)}requestAnimationFrame(check);
    })`)
    result.earlierClearance = await read(`(() => {
      const feed = document.querySelector('.activity-feed')
      const jump = document.querySelector('.activity-feed__jump')
      return jump && { bottom: feed.getBoundingClientRect().bottom, top: jump.getBoundingClientRect().top }
    })()`)
    assert.ok(result.earlierClearance && result.earlierClearance.bottom <= result.earlierClearance.top,
      'The latest button stays outside the readable viewport while browsing earlier messages')
    await sample('settled-earlier')
    await shot('earlier')
    // Exercise a selection on a retained page and, on restart, one at the live
    // tail. A window that actually moved into history must return before either append.
    const settled = await ready('readingProof.directionState()')
    if (settled.navigation.newer || phase === 'restore') {
      await click('document.querySelector(".activity-feed__jump")')
      result.afterRapidReturn = await ready(currentTail, 'Return from history exposes the original latest body')
      assert.equal(result.afterRapidReturn.cut, result.initialTail.cut)
    }
    result.selected = await selectOriginal()
    const appended = appendRow(scene, `desktop-${phase}`)
    const appendedMounts = () => read(`readingProof.metrics.heavyMounts.filter(mount=>JSON.parse(mount.source).at(-1)===${JSON.stringify(appended.payload.id)}).length`)
    result.appendCost = { recordId: appended.payload.id, before: await appendedMounts() }
    const beforeAppend = await read('readingProof.nativeCut()')
    assert.ok(beforeAppend, 'The original native frontier is observed before appending')
    await append([appended])
    result.appendDisposition = await ready(`readingProof.appendDisposition(${JSON.stringify(beforeAppend)},${JSON.stringify(appended.payload.id)})`)
    await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    result.afterAppend = await inspectSelection()
    result.appendCost.after = await appendedMounts()
    assert.ok(retainsSelection(result.selected, result.afterAppend), 'Appending preserves the exact original selected range and its visible position')
    await shot('selected'); await sample('selected-append')
    result.selectedAtCapture = await inspectSelection()
    assert.ok(retainsSelection(result.selected, result.selectedAtCapture), 'The same selected text is still exposed through the captured frame')
    if (result.afterRapidReturn) {
      // No click or scroll before observing the effect of releasing just the selection.
      await read('getSelection().removeAllRanges()')
      const last = appended.payload.content[0].text.split('\n\n').at(-1)
      result.followedAfterRelease = await ready(currentBodyExpression(appended.payload.id, [last]),
        'Releasing the selection alone resumes following the last line of the original append')
    }
    if (proofMode === 'cost') {
      await read('getSelection().removeAllRanges()')
      result.appendCost.disposition = await ready(`readingProof.appendDisposition(${JSON.stringify(beforeAppend)},${JSON.stringify(appended.payload.id)},false)`)
      await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      result.appendCost.after = await appendedMounts()
    }
    await read(`readingSelectedBody.closest('.log-turn').querySelector('[aria-label="Copy message"]').scrollIntoView({block:'center'})`)
    await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    await click(`readingSelectedBody.closest('.log-turn').querySelector('[aria-label="Copy message"]')`)
    await until(() => copies.length > 0, 'Copy returns its original full text')
    const original = [...sceneRows(scene), ...previousAppends].find(row => row.payload?.id === JSON.parse(result.selected.source).at(-1))
    assert.ok(original, 'The selected copy target is an exact original fixture record')
    assert.equal(copies.at(-1), original.payload.content.map((part: any) => part.text).join('\n'))
    await read('getSelection().removeAllRanges()')
    if (await read('!!document.querySelector(".activity-feed__jump")')) {
      await click('document.querySelector(".activity-feed__jump")')
      await ready('document.querySelector("[data-conversation-reading]")?.dataset.conversationReading === "current"')
      await sample('return-current')
    }
    }
    await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    result.readingMetrics = await read('readingProof.snapshotMetrics()')
    result.taskMetrics = await taskMetrics()
    if (scene !== 'surfaces' && proofMode === 'acceptance') result.isolation = await exerciseIsolation({ runtime, core, store, config, privateRoot,
      phase, read, click, until, appendRow, scene, original: result.ids })
    win.setContentSize(820, 760)
    await ready('innerWidth === 820'); await shot('narrow')
    win.setContentSize(1280, 912)
    await ready('innerWidth === 1280')
    await read('readingProof.flush()')
    result.finalState = await read('readingProof.state()')
    assert.deepEqual(result.finalState, result.initialState)
    if (phase === 'seed') await fs.writeFile(path.join(privateRoot, 'expected.json'), JSON.stringify(result.finalState))
    result.reads = await read('readingProof.reads')
    assert.ok(result.reads.every((entry: any) => entry.input.agentSessionId === result.ids.sessionId), 'Every reading demand keeps the exact original Session')
    assert.equal(calls.filter(call => call.operation === 'unexpected-control').length, 0)
    await runMobileOnce()
    if (proofMode === 'tiered-reading') assert.equal(result.mobile?.passed, true, 'Original Mobile also completes the three reading tiers')
    const running = (await core.listRuns()).filter(run => run.state === 'running').map(run => ({ runId: run.runId, pid: run.pid }))
    result.runs = running.filter(run => run.runId === result.ids.runId)
    result.unrelatedRuns = running.filter(run => run.runId === result.isolation?.unrelated.runId)
    assert.deepEqual(result.runs.map((run: any) => run.runId), [result.ids.runId])
    assert.equal(running.length, 1 + (result.isolation ? 1 : 0), 'Only the exact original and explicitly controlled unrelated Run exist')
    if (proofMode !== 'direction-input' && (scene === 'dense' || scene === 'longbody')) {
      assert.equal(result.inflightSelection.passed, true, 'The selected original anchor survives any in-flight earlier page')
      assert.equal(result.delayedPageSelection.passed, true, 'An actual delayed earlier page cannot move the selected original record')
    }
    result.passed = true
  } catch (error: any) {
    result.failure = { name: error.name, message: error.message, stack: error.stack, ...(error.details ? { details: error.details } : {}) }
    await runMobileOnce().catch(error => { result.mobileFailure = { name: error.name, message: error.message } })
    if (win && !win.isDestroyed()) {
      if (terminalNeighbor) result.terminalFailureState = await read('window.liveTerminalProof?.()').catch(() => null)
      result.atFailure = await read('({state:window.readingProof?.state(),ui:window.readingProof?.inspect(),errors:window.readingProof?.errors,body:document.body.innerText.slice(0,5000)})').catch(() => null)
      await shot('failure').catch(() => {})
    }
  } finally {
    stage('evidence and private process cleanup')
    if (win && !win.isDestroyed()) {
      result.events = await read('readingProof.events').catch(() => [])
      result.inputHistoryReads = await read('readingProof.inputHistoryReads').catch(() => [])
    }
    await fs.writeFile(path.join(evidence, `${scene}-${phase}.json`), JSON.stringify({ ...result, passed: false, stage: 'cleanup' }, null, 2))
    result.calls = calls; result.copies = copies; result.mobileAuthenticatedRequests = authenticated.length
    // Credentials belong only to this private process; the result retains identity, not access.
    if (result.mobileSetup) delete result.mobileSetup.token
    if (win && !win.isDestroyed()) win.destroy()
    await conversationIpc?.dispose(); await server?.stop()
    await hosted?.dispose(); unsubscribeSpatial()
    await runtime.dispose().catch(error => { result.cleanupFailure = String(error); result.passed = false })
    await fs.writeFile(path.join(evidence, `${scene}-${phase}.json`), JSON.stringify(result, null, 2))
    if (win && !win.isDestroyed()) win.destroy()
    // Let Chromium finish shutting down its persistent profile before the independent restore process.
    if (result.passed) app.quit()
    else app.exit(1)
  }
})

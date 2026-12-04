import { mintObjectId } from '@agentmux/core/object-id'
import { ClientIncidentArchive } from '@agentmux/host/client-incident-archive'
import { PerformanceSceneOwner } from './performance-scene.js'
import { AppMemoryEvidenceOwner } from './app-memory-evidence.js'
import { RendererHeapSnapshotOwner } from './renderer-heap-snapshot.js'
import { createDesktopApplicationAccessOwner } from './application-access-owner.js'
import { WorkbenchWindows } from './workbench-windows.js'
import { WorkbenchWindowStore } from './workbench-window-store.js'
import { readLoadedPackageIdentity } from './client-observation.js'
import { checkStartupRuntime } from './startup-native-alignment.js'

import { RendererUpdates } from './renderer-updates.js'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { app, BrowserWindow, crashReporter, dialog, Menu, nativeTheme, shell, webContents } from 'electron'
import { resolveTheme } from '@agentmux/client-ui/theme'
import { AgentMuxFileAgentSessionStore, defaultAgentMuxControlSocketPath, prepareProcessEnvironmentFromLoginShell, loginShellEnvironmentWarning } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { WorkbenchUserStateStore } from './workbench-user-state.js'
import { WorkbenchCloseOwner } from './workbench-close-owner.js'
import { DesktopStorageRecoveryExports } from './storage-recovery-exports.js'
import { recoverWorkbenchBeforeLoad } from './workbench-recovery-bootstrap.js'
import { localRuntimeRecovery } from './local-runtime-recovery.js'
import { localMeshIdentity } from './local-identity-setup.js'
import { applicationMenuTemplate } from './application-menu.js'
import { ZoomCommands } from './zoom-commands.js'
import { installTextEditContextMenu } from './text-edit-context-menu.js'
import { isScratchWorkspaceId } from '../shared/contracts.js'
import { desktopAgentSessionStorePath } from './agent-session-store-path.js'
import { offerSessionDatabaseMigration } from './session-database-migration-prompt.js'
import { CrashLog } from './crash-log.js'
import { crashReporterOptions, registerCrashCapture } from './crash-capture-wiring.js'
import { crashRecordFrom } from './crash-capture.js'
import { registerWorkbenchStartupCapture } from './workbench-startup-capture.js'
import { ConfigStore } from './config-store.js'
import { registerIpc } from './ipc.js'
import { appIconPath } from './app-brand-icon.js'
import { RuntimeController } from './runtime-controller.js'
import { configuredDesktopAgentMuxHost, waitForDesktopHostConnection } from './desktop-host.js'
import { ScratchTopics } from './scratch-topics.js'
import { SCRATCH_WORKSPACE_ID, scratchTopicStorageRoots } from '@agentmux/host/mote-model'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import type { ResourceProbeTerminalReader } from './resource-probe.js'
import { reportStartupFailureAndExit, startupFailureExitIo } from './startup-failure-exit.js'
import { WorkspaceFiles } from './workspace-files.js'
import { registerWindowResizeEvents } from './window-resize-events.js'
import { registerRendererCrashRecovery } from './renderer-crash-recovery.js'
import { WindowGeometryStore } from './window-geometry-store.js'
import { clampGeometryToVisibleArea, windowConstructorGeometry } from './window-geometry.js'
import { liveVisibleAreas } from './window-visible-area.js'
import { persistWindowGeometryForQuit, prepareWindowWorkbenchForQuit, registerWindowCloseCheckpoint, registerWindowStatePersistence, reportWorkbenchQuitFailure } from './window-state-persistence.js'
import { foregroundActionsForSecondInstance, instanceRoleFromLock } from './single-instance.js'
import { singleFlight } from './single-flight.js'
import { runOwnerDisposals } from './owner-disposal.js'
import { reportQuitDisposalFailure } from './quit-disposal-failure.js'
import { SpatialLinkIngress } from './spatial-link-ingress.js'
import { WebFileIngress, registerSystemWebFileEvents } from './web-file-ingress.js'
import { WebUrlIngress, receiveDesktopUrl, receiveDesktopUrlArguments } from './web-url-ingress.js'
import { topFrameOrigin, type TopFrameNavigationEvent } from './top-frame-navigation.js'
import { WorkbenchDocumentSources } from './workbench-document-sources.js'
import { windowSecurityWebPreferences } from './window-security.js'

const startupAttemptId = mintObjectId()
const packagedUserDataPath = join(app.getPath('appData'), 'dev.agentmux.desktop')

// Development launches and packaged launches must address the same durable user-data root. Electron's
// default path is derived from the app name and differs between a Vite dev process and the signed App;
// without this explicit binding each mode creates a separate config, Desktop user state and
// Agent Session store, making a restart look like a clean install.
app.setPath('userData', process.env.AGENTMUX_DESKTOP_USER_DATA ?? packagedUserDataPath)
app.setName('AgentMux')
// 崩溃事后要有痕迹。原生崩溃（含渲染进程）交给 crashReporter 落本地崩溃目录，且恒不上传；主进程
// 层面的四类信号（未捕获异常/拒绝、渲染进程消失、子进程消失）归一成 NDJSON 追加到 userData，体量
// 有硬顶。两者都只落盘、无网络出口。尽可能早挂，才能网住 whenReady 之前就发生的崩溃。
// 致命崩溃（未捕获异常/拒绝）留证后 fail-fast：挂上 process 处理器会抑制 Node 的默认退出，若只记录
// 不退出，主进程会带着半损坏的运行时静默续命。所以致命崩溃走同步落盘（exit 前必须落地）再 app.exit(1)。
if (process.env.AGENTMUX_DISABLE_CRASH_REPORTER !== '1') crashReporter.start(crashReporterOptions())
const crashLog = new CrashLog()
registerCrashCapture({
  app,
  process,
  sink: (record) => crashLog.append(record),
  persistSync: (record) => crashLog.appendSync(record),
  exit: (code) => app.exit(code)
})

// 双开守卫必须在任何运行时/daemon 引导之前。用户双击图标是必然场景：两个实例会各自构造
// RuntimeController、各自 spawn/adopt daemon，在会话存储和运行时状态目录上互相踩。会话存储内部的
// 跨进程 PID 锁只缩小了爆炸半径，没有阻止双实例本身。这里用 Electron 官方的单实例锁：拿不到锁的
// 第二实例立刻退出，把窗口带到前台交给已在运行的主实例——绝不静默退出让用户以为点了没反应。
if (instanceRoleFromLock(app.requestSingleInstanceLock()).role === 'secondary') {
  // 在构造任何运行时 owner 之前退出。晚一步就已经踩上了会话存储和 daemon。退出码 0：这是预期行为
  // （用户又点了一次图标），不是错误。真正的「把窗口抬到前台」由主实例的 second-instance 处理器完成。
  app.quit()
} else {
  startPrimaryInstance()
}

/**
 * 唯一实例的全部引导。只有拿到单实例锁才会走到这里——第二实例在上面就退出了，连 RuntimeController
 * 都不会构造。运行时 owner、窗口、IPC、崩溃后的清理全在这个闭包里，第二实例一样都碰不到。
 */
function startPrimaryInstance(): void {
  const meshIdentity = localMeshIdentity(app.getPath('userData'), app.isPackaged)
  const spatialLinks = new SpatialLinkIngress(), webLinks = new WebUrlIngress(), webFiles = new WebFileIngress()
  registerSystemWebFileEvents(app, webFiles, () => { void app.whenReady().then(async () => {
    const window = workbenchWindow
    if (!window) await createWindow()
    else { if (window.isMinimized()) window.restore(); window.focus() }
  }) })
  // macOS declares its scheme in the packaged Info.plist; development never takes the user's handler.
  if (app.isPackaged && process.platform !== 'darwin') app.setAsDefaultProtocolClient('amux')
  const loadedPackage = readLoadedPackageIdentity(join(import.meta.dirname, '../../package-identity.json'))
  const clientIncidents = new ClientIncidentArchive(join(app.getPath('userData'), 'client-incidents'))
  // One application lifetime owns writes across Window/IPC reconstruction.
  const workbenchUserState = new WorkbenchUserStateStore(join(app.getPath('userData'), 'workbench-user-state.json'))
  const workbenchWindowStore = new WorkbenchWindowStore(join(app.getPath('userData'), 'workbench-windows.json'))
  const workbenchCloseOwner = new WorkbenchCloseOwner(workbenchUserState)
  const storageRecoveryExports = new DesktopStorageRecoveryExports(workbenchUserState.path + '.recovery-exports',
    () => [workbenchUserState.recoverySource(), workbenchWindowStore.recoverySource(), workbenchCloseOwner.recoverySource()], { exclusiveRecoveryOwner: true })
  void storageRecoveryExports.start().catch(() => {})
  // Observe original sources once before any default document/window load.
  const storePath = desktopAgentSessionStorePath()
  const runtimeLocation = { storePath, stateDirectory: dirname(storePath) }
  const runtimeIdentityRecovery = localRuntimeRecovery(runtimeLocation)
  let recoveryBootstrap: Promise<import('./workbench-recovery-bootstrap.js').WorkbenchRecoveryBootstrap> | undefined
  const recoverWorkbench = () => recoveryBootstrap ??= recoverWorkbenchBeforeLoad({
    ...runtimeLocation,
    socketPath: defaultAgentMuxControlSocketPath(), desktopSocketPath: `${defaultAgentMuxControlSocketPath()}.desktop`,
    user: workbenchUserState, windows: workbenchWindowStore, close: workbenchCloseOwner, exports: storageRecoveryExports,
    confirmInstalledForRecovery: connectHost.confirmInstalledForRecovery })
  const performanceScene = new PerformanceSceneOwner(join(app.getPath('userData'), 'performance-scene.json'))
  const appMemory = new AppMemoryEvidenceOwner(join(app.getPath('userData'), 'app-memory-evidence.json'))
  void app.whenReady().then(() => appMemory.start()).catch(error => console.error('Application memory observation failed:', error))
  app.once('will-quit', () => appMemory.dispose())
  app.once('will-quit', () => performanceScene.dispose())
  const performanceHeap = new RendererHeapSnapshotOwner(join(app.getPath('userData'), 'performance-heap'))
  app.once('will-quit', () => performanceHeap.dispose())
  const scratchTopics = new ScratchTopics()
  const configStore = new ConfigStore()
  const sessionStore = new AgentMuxFileAgentSessionStore(storePath)
  const connectHost = configuredDesktopAgentMuxHost(configStore.filePath, process.env.AGENTMUX_DESKTOP_USER_DATA === undefined
    ? join(homedir(), '.agentmux', 'connectors') : join(app.getPath('userData'), 'connectors'), app.isPackaged)
  const runtime = new RuntimeController(
    sessionStore, connectHost, scratchTopics, undefined, runtimeId => workbenchUserState.savedDeviceRoutes(runtimeId)
  )
  const applicationAccess = createDesktopApplicationAccessOwner(runtime, join(app.getPath('userData'), 'application-access.sqlite'))
  const windowGeometryStore = new WindowGeometryStore()
  let disposeIpc: (() => Promise<void>) | null = null
  let ownerDisposal: Promise<void> | null = null
  let rendererUpdates: RendererUpdates | null = null
  let allowingQuit = false
  // Set when a quit is requested; quit runs its own workbench checkpoint before any window closes.
  let quitRequested = false
  let workbenchWindow: BrowserWindow | null = null
  let workbenchWindows: WorkbenchWindows | null = null
  let recoverInterface: (() => Promise<void>) | null = null
  const zoomCommands = new ZoomCommands()
  // Every window entry point shares this read, including a second launch during startup.
  let environmentWarning: string | undefined = 'Shell environment is loading. New Agents and terminals wait for complete exports; existing sessions remain available.'
  const environmentReady = prepareProcessEnvironmentFromLoginShell().then((result) => {
    const warning = loginShellEnvironmentWarning(result)
    environmentWarning = warning
    const contents = workbenchWindow?.webContents
    if (contents && !contents.isDestroyed()) contents.send('ui:environmentWarning', warning ?? null)
    if (warning) process.stderr.write(`${warning}\n`)
    return warning
  })

  void environmentReady

  function disposeOwners(): Promise<void> {
    if (!ownerDisposal) {
      const disposeRegisteredIpc = disposeIpc
      disposeIpc = null
      ownerDisposal = runOwnerDisposals([
        { owner: 'renderer-updates', dispose: () => rendererUpdates?.dispose() },
        { owner: 'workbench-windows', dispose: () => workbenchWindows?.dispose() },
        { owner: 'desktop-ipc', dispose: () => disposeRegisteredIpc?.() },
        { owner: 'storage-recovery-exports', dispose: () => storageRecoveryExports.dispose() },
        { owner: 'application-access', dispose: () => applicationAccess.dispose() },
        { owner: 'runtime', dispose: () => runtime.dispose() }
      ], 'Desktop owner disposal failed')
    }
    return ownerDisposal
  }

  /**
   * 启动失败的收尾：告知用户 → 清理 → 退出。序列本身在 `startup-failure-exit.ts` 里，因为在这个
   * 闭包内它对测试不可达，而不可达的代价是实测过的：在这个函数体第一行插一句早退，整条通知路径
   * 变 no-op 而那一族 11 条全绿（记忆 grep-guard-cannot-see-early-return）。
   *
   * 这里刻意**只有一句表达式**、且每个依赖都是**宿主对象本身**：没有语句可插，那个早退变异无处
   * 落脚；没有实参位置，实参写错的变异也无处落脚。适配（参数顺序、退出码转发、诊断补换行）全在
   * `startupFailureExitIo` 里，由测试真跑一遍钉住——此前它写在这里，于是壳里那三个箭头函数的实参
   * 无人守：实测 `exit: () => app.exit(0)` 让 33 条全绿且 tsc 干净，而症状是启动失败退 0，
   * 打包冒烟脚本把崩溃读成成功。
   *
   * 传 `app` / `dialog` 整个对象而不是 `app.exit` / `dialog.showErrorBox`：那两个是 gin 原生绑定，
   * 摘下来 receiver 就没了，调用时会抛 Illegal invocation——而这条路径抛在这里的结局是既不弹框
   * 也不退出。上面 `registerCrashCapture({ app, process, ... })` 是同一个规矩。
   */
  const exitAfterFailure = (error: unknown): Promise<void> =>
    reportStartupFailureAndExit(error, startupFailureExitIo({
      configPath: configStore.filePath,
      dialog,
      disposeOwners,
      stderr: process.stderr,
      persistDiagnostic: crashLog.appendSync.bind(crashLog),
      attemptId: startupAttemptId,
      appVersion: app.getVersion(),
      pid: process.pid,
      privateSmoke: Boolean(process.env.AGENTMUX_DESKTOP_READY_FILE) && process.env.AGENTMUX_DESKTOP_EXIT_AFTER_READY === '1',
      app
    }))

  async function buildWindow(appReadyAtMs: number = Date.now()): Promise<void> {
    await recoverWorkbench()
    const initialConfig = await configStore.get()
    const windowCreationStartedAtMs = Date.now()
    // The window reopens where it was last left. Only a first launch (or a corrupt record) falls back
    // to the default size — the fixed 1480×940 literal is no longer the every-launch size. A saved
    // position that no live display still covers (an unplugged monitor, a resolution change) is
    // re-homed into the primary work area so the window can never open where the user cannot reach it.
    const loadedGeometry = await windowGeometryStore.load()
    const persistedGeometry = loadedGeometry
      ? clampGeometryToVisibleArea(loadedGeometry, liveVisibleAreas())
      : null
    const window = new BrowserWindow({
      ...windowConstructorGeometry(persistedGeometry),
      minWidth: 980,
      minHeight: 660,
      icon: appIconPath(initialConfig.appearance.appIcon),
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      backgroundColor: resolveTheme(initialConfig.appearance, nativeTheme.shouldUseDarkColors).variant.colors.background,
      webPreferences: windowSecurityWebPreferences(join(import.meta.dirname, '../preload/index.cjs'))
    })
    workbenchWindow = window
    const windows = new WorkbenchWindows(window, workbenchWindowStore, liveVisibleAreas)
    workbenchWindows = windows
    recoverInterface = registerRendererCrashRecovery(window, dialog, () => app.quit(), () => ownerDisposal !== null)
    installTextEditContextMenu(window.webContents, window, { isCurrent: () => workbenchWindow === window })
    window.once('closed', () => { if (workbenchWindow === window) { spatialLinks.unavailable(); webLinks.unavailable(); webFiles.unavailable(); workbenchWindow = null; recoverInterface = null } })
    window.webContents.on('did-start-navigation', (_event, _url, _inPlace, mainFrame) => { if (mainFrame) { spatialLinks.unavailable(); webLinks.unavailable(); webFiles.unavailable() } })
    window.webContents.on('render-process-gone', () => {
      if (workbenchWindow === window) { spatialLinks.unavailable(); webLinks.unavailable(); webFiles.unavailable() }
    })
    // A window persisted while maximized reopens maximized on top of its restored normal bounds, so
    // unmaximize returns to the size the user actually chose rather than the default.
    if (persistedGeometry?.maximized) window.maximize()
    window.webContents.setWindowOpenHandler(details => windows.windowOpen(details, target => { void shell.openExternal(target) }))
    window.webContents.on('did-create-window', (child, details) => windows.createdWindow(child, details))
    // Navigation and ordinary IPC share sources named by this loader. Keep the serving
    // document and one requested load distinct; a Renderer ready failure cannot revoke either.
    const packagedRendererPath = join(import.meta.dirname, '../renderer/index.html')
    let appOrigin = topFrameOrigin({
      rendererDevServerUrl: process.env.ELECTRON_RENDERER_URL,
      packagedRendererFilePath: packagedRendererPath
    })
    const appDocuments = new WorkbenchDocumentSources()
    const commitAppDocument = (_event: unknown, url: string) => appDocuments.committed(url)
    window.webContents.on('did-navigate', commitAppDocument)
    const guardTopFrameNavigation = (event: TopFrameNavigationEvent): void => {
      if (event.isMainFrame && !appDocuments.allows(event.url)) event.preventDefault()
    }
    // Redirects use the same source boundary; Workbench child creation keeps its own owner.
    window.webContents.on('will-navigate', guardTopFrameNavigation)
    window.webContents.on('will-redirect', guardTopFrameNavigation)
    const fileEditingProbe = process.env.AGENTMUX_DESKTOP_FILE_EDITING_REPORT ? await import('./file-editing-probe.js') : undefined
    const fileEditingProbeControl = fileEditingProbe && new fileEditingProbe.WorkspaceFileEditingProbeControl()
    const workspaceFiles = new WorkspaceFiles(
      (id) => runtime.executionHost(id),
      {
        primaryMoteWorkspace: async () => (await configStore.get()).workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID),
        ...(fileEditingProbeControl
        ? {
            beforeWrite: async (input) => await fileEditingProbeControl.beforeWrite(input),
            localWriteFault: () => fileEditingProbeControl.consumeFault(),
            afterLocalMoveCommit: async () => await fileEditingProbeControl.afterLocalMoveCommit(),
            onReadDirectoryStart: (workspace, path) => {
              fileEditingProbeControl.recordDirectoryRead(workspace.id, path)
            }
          }
        : {})
      }
    )
    registerWindowResizeEvents(window)
    registerWindowStatePersistence(window, windowGeometryStore)
    registerWindowCloseCheckpoint(window, () => quitRequested)
    const reportStartupStage = (stage: string) => {
      if (process.env.AGENTMUX_DESKTOP_FILE_EDITING_REPORT) process.stderr.write(`file_editing_startup_stage=${stage}\n`)
    }
    if (process.env.AGENTMUX_DESKTOP_FILE_EDITING_REPORT) {
      // A renderer exception during boot leaves the probe staring at the `loading` shell until it times out,
      // and the failure it prints ("Timed out waiting for …") names the symptom, not the throw. Forward the
      // renderer console here so the probe's own stderr carries the real stack. Probe-only: gated on the
      // report env var, so nothing is forwarded in a normal run.
      window.webContents.on('console-message', (_event, level, message, line, sourceId) => {
        if (level >= 2) process.stderr.write(`file_editing_renderer_console=${JSON.stringify({ level, message, line, sourceId })}\n`)
      })
    }
    let updateReady: { token: string; resolve: () => void } | null = null
    await disposeIpc?.()
    const packageIdentity = await loadedPackage
    const startupCapture = registerWorkbenchStartupCapture({
      contents: window.webContents, preloadPath: join(import.meta.dirname, '../preload/index.cjs'),
      origin: () => appOrigin, activeAttempt: () => updateReady?.token ?? null,
      startupAttemptId, pid: process.pid, appVersion: app.getVersion(), packageIdentity,
      sink: record => crashLog.append(record)
    })
    window.once('closed', () => startupCapture.dispose())
    reportStartupStage('before-ipc')
    let resourceProbeTerminalReader: ResourceProbeTerminalReader | undefined
    disposeIpc = await registerIpc({ window, appDocumentSources: () => appDocuments.read(), workbenchWindows: windows, configStore, initialConfig, runtime, applicationAccess, workbenchUserState, workbenchCloseOwner, storageRecoveryExports, runtimeIdentityRecovery, scratchTopics, workspaceFiles, spatialLinks, webLinks, webFiles, zoomCommands,
      ...(process.env.AGENTMUX_DESKTOP_RESOURCE_WORKFACE
        ? { resourceProbeTerminalReader: (read: ResourceProbeTerminalReader) => { resourceProbeTerminalReader = read } } : {}),
      meshIdentity,
      performanceScene, appMemory, performanceHeap, clientIncidents, loadedAppVersion: app.getVersion(), loadedPackage: packageIdentity, loadedRenderer: () => rendererUpdates?.loadedRenderer() ?? null,
      onRendererStartupFailure: failure => startupCapture.recordRenderer(failure),
      onRendererUpdateReady: (token) => { if (updateReady?.token === token) { startupCapture.ready(token); updateReady.resolve() } }, environmentWarning: () => environmentWarning })
    reportStartupStage('after-ipc')
    if (process.env.ELECTRON_RENDERER_URL) {
      reportStartupStage('before-load-url')
      const finish = appDocuments.begin(appOrigin)
      try { await window.loadURL(process.env.ELECTRON_RENDERER_URL) } finally { finish() }
      reportStartupStage('after-load-url')
    }
    else {
      rendererUpdates?.dispose()
      const probeQuery = process.env.AGENTMUX_DESKTOP_FILE_EDITING_REPORT
        ? { 'agentmux-file-editing-report': '1' }
        : process.env.AGENTMUX_DESKTOP_RESOURCE_REPORT && !process.env.AGENTMUX_DESKTOP_RESOURCE_WORKFACE
          ? { 'agentmux-resource-probe': '1' }
          : undefined
      const loadPackagedRenderer = async (file: string) => {
        const token = mintObjectId()
        let timer: ReturnType<typeof setTimeout> | undefined
        const ready = new Promise<void>((resolve, reject) => {
          updateReady = { token, resolve }
          timer = setTimeout(() => reject(new Error('Interface did not load or respond')), 20_000)
        })
        appOrigin = topFrameOrigin({ rendererDevServerUrl: undefined, packagedRendererFilePath: file })
        const finish = appDocuments.begin(appOrigin)
        const navigation = window.loadFile(file, { query: { ...probeQuery, 'renderer-update': token } }).finally(finish)
        try { await Promise.all([navigation, ready]) }
        finally { clearTimeout(timer); updateReady = null }
      }
      rendererUpdates = new RendererUpdates({
        directory: join(app.getPath('userData'), 'renderer-updates'),
        bundled: join(import.meta.dirname, '../renderer'),
        prepare: async () => {
          await window.webContents.executeJavaScript('window.agentmuxPrepareRendererUpdate()')
          window.webContents.session.flushStorageData()
        },
        load: loadPackagedRenderer,
        report: (error) => {
          const message = error instanceof Error ? error.message : String(error)
          process.stderr.write(`Frontend update: ${message}\n`)
          if (!window.isDestroyed()) void window.webContents.executeJavaScript(
            `window.dispatchEvent(new CustomEvent('agentmux-renderer-update-error', { detail: ${JSON.stringify(message)} }))`
          ).catch(() => {})
        }
      })
      // Packaged smoke verification must exercise the bundled renderer deterministically;
      // a persisted hot-update candidate can otherwise wait for an update-ready token that
      // the isolated verification page never emits.
      if (process.env.AGENTMUX_DESKTOP_READY_FILE) {
        // Smoke uses the bundled release and the same actual Renderer-ready handshake.
        // Normal startup lets RendererUpdates.initialize() perform the one navigation it
        // awaits; loading the bundled file again here would
        // advance the renderer generation and reject healthy Session Attachments that are
        // already in flight, leaving their Regions stuck on Connecting.
        reportStartupStage('before-load-file')
        const recoverySeed = process.env.AGENTMUX_DESKTOP_RECOVERY_REPORT
          ? process.env.AGENTMUX_DESKTOP_RECOVERY_SEED
          : undefined
        const releaseSeed = recoverySeed
          ? await (await import('./recovery-probe.js')).installRecoverySeedBeforeLoad(window.webContents, packagedRendererPath, recoverySeed)
          : undefined
        try { await loadPackagedRenderer(packagedRendererPath) }
        finally { await releaseSeed?.() }
        reportStartupStage('after-load-file')
      } else {
        await rendererUpdates.initialize()
        rendererUpdates.start()
      }
      window.once('closed', () => rendererUpdates?.dispose())
    }
    const rendererLoadedAtMs = Date.now()
    if (process.env.AGENTMUX_DESKTOP_RECOVERY_REPORT) {
      const { summarizeRecoveryStorage, summarizeRecoverySessionStore } = await import('./recovery-probe.js')
      // The explicit private seed entered before the first application script. This report only reads
      // the real hydrated workbench; normal persistence and ordinary exit remain active.
      await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
          const deadline = Date.now() + 20_000
          const check = () => {
            if (document.querySelector('.app-shell')) { requestAnimationFrame(() => resolve(true)); return }
            if (Date.now() >= deadline) { reject(new Error('Recovery probe renderer hydration timed out.')); return }
            setTimeout(check, 50)
          }
          check()
        })`)
      const storage = await workbenchUserState.read().catch(() => null)
      let spatialState: import('@agentmux/core/spatial-graph').AgentMuxSpatialState | null = null
      let spatialUnavailable: { code: string; message: string } | null = null
      try { spatialState = await new AgentMuxSpatialStateStore().read() }
      catch (error) {
        // A failed observation must not close the already loaded workbench or stop a healthy Run.
        spatialUnavailable = {
          code: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'SPATIAL_STATE_READ_UNCONFIRMED',
          message: error instanceof Error ? error.message : String(error)
        }
      }
      const workbenchStructure = spatialState ? {
        tabs: spatialState.graph.tabLayouts,
        layouts: spatialState.graph.layouts
      } : null
      const sessionStore = await readFile(desktopAgentSessionStorePath(), 'utf8').catch(() => null)
      const renderedWorkbench = await window.webContents.executeJavaScript(`(() => {
        const ids = (selector, attribute) => Array.from(document.querySelectorAll(selector))
          .filter((element) => element.getClientRects().length > 0)
          .map((element) => element.getAttribute(attribute)).filter(Boolean).sort()
        return {
          tabIds: ids('.workbench-tab[data-workbench-tab-id]', 'data-workbench-tab-id'),
          regionIds: ids('[data-workbench-region-id]', 'data-workbench-region-id'),
          activeRegionIds: ids('.workbench-region--active[data-workbench-region-id]', 'data-workbench-region-id')
        }
      })()`)
      const report = {
        schema: 'agentmux.desktop-restart-recovery.v1',
        pid: process.pid,
        userData: app.getPath('userData'),
        runtimeDirectory: process.env.AGENTMUX_RUNTIME_DIRECTORY ?? '',
        rendererLoadedAtMs,
        renderedWorkbench,
        workbenchStructure,
        spatialState,
        spatialUnavailable,
        userState: workbenchUserState.observe(),
        workbench: summarizeRecoveryStorage(storage, spatialState),
        sessions: summarizeRecoverySessionStore(sessionStore)
      }
      const reportPath = process.env.AGENTMUX_DESKTOP_RECOVERY_REPORT
      const temporaryReportPath = `${reportPath}.tmp-${process.pid}`
      await writeFile(temporaryReportPath, `${JSON.stringify(report)}\n`, { mode: 0o600 })
      await rename(temporaryReportPath, reportPath)
    }
    if (process.env.AGENTMUX_DESKTOP_READY_FILE) {
      if (process.env.AGENTMUX_DESKTOP_EXIT_AFTER_READY === '1') {
        const clients = runtime.rpcClients()
        if (!clients.some(({ hostId }) => hostId === 'local')) throw new Error('Launch smoke requires the configured local Host.')
        const connectionWait = new AbortController()
        try { await Promise.all(clients.map(({ client }) => waitForDesktopHostConnection(client, connectionWait.signal))) }
        finally { connectionWait.abort() }
      }
      const readyPath = process.env.AGENTMUX_DESKTOP_READY_FILE
      const temporaryReadyPath = `${readyPath}.tmp-${process.pid}`
      let isolation
      if (process.env.AGENTMUX_DESKTOP_RESOURCE_REPORT) {
        // Observe the actual mounted workspaces and owners after renderer startup.
        const localPath = (id: string) => initialConfig.workspaces.find(w => w.id === id && w.hostId === 'local')?.path
        const scratch = localPath(SCRATCH_WORKSPACE_ID)
        const roots = scratch ? scratchTopicStorageRoots(scratch) : undefined
        isolation = {
          pid: process.pid,
          paths: { home: app.getPath('home'), appData: app.getPath('appData'),
            userData: app.getPath('userData'), sessionData: app.getPath('sessionData') },
          store: sessionStore.path, config: configStore.filePath, connectors: connectHost.connectorDirectory,
          scratch, notes: localPath(NOTES_WORKSPACE_ID), motes: roots?.motes, topics: roots?.topics
        }
      }
      await writeFile(temporaryReadyPath, `${JSON.stringify({
        productName: app.name,
        version: app.getVersion(),
        packaged: app.isPackaged,
        executable: process.execPath,
        isolation
      })}\n`, { mode: 0o600 })
      await rename(temporaryReadyPath, readyPath)
      if (process.env.AGENTMUX_DESKTOP_EXIT_AFTER_READY === '1') {
        app.quit()
        return
      }
    }
    if (fileEditingProbe && fileEditingProbeControl) {
      const fileEditingConfig = await configStore.get()
      const startupDom = await window.webContents.executeJavaScript(`(() => ({
        url: location.href,
        ready: document.readyState,
        rows: document.querySelectorAll('.project-rail-row').length,
        body: document.body.innerText.slice(0, 400)
      }))()`).catch((error) => ({ error: String(error) }))
      process.stderr.write(`file_editing_startup_dom=${JSON.stringify(startupDom)}\n`)
      const mountedWorkspaces = fileEditingConfig.workspaces.filter((workspace) => !isScratchWorkspaceId(workspace.id))
      const primaryWorkspace = mountedWorkspaces.find((workspace) => workspace.id === 'workspace-file-editing-e2e')
      const alternateWorkspace = mountedWorkspaces.find((workspace) => workspace.id === 'workspace-file-editing-alternate-e2e')
      if (!primaryWorkspace || !alternateWorkspace) {
        // These two ids must match the ones scripts/file-editing-fixture.mjs writes into the config. They
        // cannot be imported from there — that fixture lives in the scripts build graph, not this bundle —
        // so the coupling is checked here, at startup, by failing loudly and naming where to look.
        throw new Error(
          'Desktop file editing probe requires its primary and alternate mounted workspaces. ' +
            'Their ids must match FILE_EDITING_PRIMARY_WORKSPACE_ID / FILE_EDITING_ALTERNATE_WORKSPACE_ID ' +
            'in apps/desktop/scripts/file-editing-fixture.mjs.'
        )
      }
      if (await fileEditingProbe.runDesktopFileEditingProbe({
        window,
        workspaceId: primaryWorkspace.id,
        workspacePath: primaryWorkspace.path,
        alternateWorkspaceId: alternateWorkspace.id,
        alternateWorkspacePath: alternateWorkspace.path,
        control: fileEditingProbeControl
      })) {
        app.quit()
        return
      }
    }
    if (process.env.AGENTMUX_DESKTOP_RESOURCE_REPORT) {
      // The light probe starts with an already usable launcher. The representative probe activates after restoration.
      if (!process.env.AGENTMUX_DESKTOP_RESOURCE_WORKFACE && !window.isFocused()) {
        if (process.platform === 'darwin') app.focus({ steal: true })
        window.focus()
        window.webContents.focus()
      }
      try {
        const { runDesktopResourceProbe } = await import('./resource-probe.js')
        if (await runDesktopResourceProbe({
          window,
          runtime,
          configStore,
          ...(resourceProbeTerminalReader ? { inspectTerminal: resourceProbeTerminalReader } : {}),
          startup: {
            spawnedAtMs: Number(process.env.AGENTMUX_DESKTOP_SPAWNED_AT_MS),
            appReadyAtMs,
            windowCreationStartedAtMs,
            rendererLoadedAtMs
          }
        })) app.quit()
      } catch (error) {
        console.error('Desktop resource probe failed:', error)
        app.quit()
      }
    }
  }

  // 三处建窗触发点（whenReady 首建、second-instance 用户又双击、activate 全关后点 dock）都可能在
  // 「窗口尚未构造出来」的空档里各自判断「当前没窗口」而并发建窗，开出两个窗口。单飞去重：在途只建
  // 一次，后来的调用复用同一次在途，结算后才允许下一次真正建窗。
  const createWindow = singleFlight(buildWindow)

  // 第二实例来敲门时把已有窗口带到用户眼前。最小化的先还原再聚焦，否则聚焦一个最小化窗口用户还是
  // 看不见；窗口全关了（macOS 上 app 还活着）则新开一个。决策在纯函数里，这里只执行动作。
  app.on('second-instance', (_event, argv) => {
    receiveDesktopUrlArguments(spatialLinks, webLinks, argv)
    const existing = workbenchWindow ?? undefined
    const actions = foregroundActionsForSecondInstance({
      exists: existing !== undefined,
      minimized: existing?.isMinimized() ?? false
    })
    for (const action of actions) {
      if (action === 'create') void createWindow()
      else if (action === 'restore') existing?.restore()
      else if (action === 'focus') existing?.focus()
    }
  })

  app.on('open-url', (event, url) => {
    event.preventDefault()
    receiveDesktopUrl(spatialLinks, webLinks, url)
    void app.whenReady().then(async () => {
      const window = workbenchWindow
      if (!window) await createWindow()
      else { if (window.isMinimized()) window.restore(); window.focus() }
    })
  })
  receiveDesktopUrlArguments(spatialLinks, webLinks, process.argv)

  app.whenReady().then(async () => {
    const appReadyAtMs = Date.now()
    // 换掉默认应用菜单：默认菜单把 Cmd+W 绑到「关闭窗口」，会抢走 Workbench「关闭当前 Region」的
    // 主键位（原生加速键在按键进渲染进程前就被 AppKit 处理，渲染层 preventDefault 拦不住）。这份模板
    // 不含任何绑 Cmd+W 的 role，同时保留 Edit 菜单——终端粘贴走的是原生 Paste role。菜单是应用级、
    // 全窗口共享的，建窗前设一次即可。
    Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate(process.platform === 'darwin', {
      zoom: step => zoomCommands.run(step, webContents.getFocusedWebContents()),
      rollbackFrontend: () => { void rendererUpdates?.rollback().catch((error) => dialog.showErrorBox('Frontend rollback', String(error))) },
      recoverInterface: () => { void recoverInterface?.() }
    })))
    await createWindow(appReadyAtMs)
    void environmentReady.then(async () => checkStartupRuntime(await loadedPackage))
      .catch(error => console.warn('The startup Runtime check did not finish.', error))
    if (app.isPackaged) void workbenchUserState.readSavedMeshRuntimeId().then(runtimeId =>
      runtimeId ? meshIdentity.maintainSelected(runtimeId) : undefined
    ).catch(error => console.warn('The saved Mesh Host could not be checked after installation. Its original connection remains available.', error))
    if (workbenchWindow) void offerSessionDatabaseMigration(workbenchWindow, dialog, sessionStore).catch(error => {
      console.warn('Session database filename inspection was unavailable.', error)
    })
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow()
    })
  }).catch((error) => {
    void exitAfterFailure(error)
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  const prepareQuit = singleFlight(async () => {
    const window = workbenchWindow
    let phase: 'renderer-save' | 'window-save' = 'renderer-save'
    try {
      if (window) await prepareWindowWorkbenchForQuit(window)
      phase = 'window-save'
      await workbenchWindows?.prepareQuit()
    } catch (error) {
      quitRequested = false
      try {
        crashLog.appendSync(crashRecordFrom({ kind: 'quit-save-failure', phase, error, appVersion: app.getVersion(), pid: process.pid }, Date.now()))
      } catch { /* The live workbench still reports the original save failure. */ }
      if (window) reportWorkbenchQuitFailure(window, error)
      return
    }
    try { await disposeOwners() }
    catch (error) {
      reportQuitDisposalFailure(error, {
        persistDiagnostic: crashLog.appendSync.bind(crashLog),
        stderr: process.stderr,
        appVersion: app.getVersion(),
        pid: process.pid
      })
    }
    // Quit is now certain. The process exits right after app.quit(), so the last geometry write ends here.
    await persistWindowGeometryForQuit(window, windowGeometryStore)
    allowingQuit = true
    app.quit()
  })
  app.on('before-quit', (event) => {
    quitRequested = true
    if (allowingQuit) return
    event.preventDefault()
    void prepareQuit()
  })
}

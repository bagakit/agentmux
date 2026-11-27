const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { agentCreationFixture } from './helpers/agent-creation-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
})

import type { AgentLaunchResult, AppConfig, SessionSnapshot } from '../src/shared/contracts.js'
import { api } from '../src/renderer/src/lib/api.js'
import { createWorkspaceLayout } from '@agentmux/layout'
import {
  createWorkbenchTab,
  initialWorkbenchRegionId,
  type WorkbenchTab
} from '../src/renderer/src/lib/workbench-tabs.js'
import { useAppStore } from '../src/renderer/src/store.js'

const initialState = useAppStore.getState()

const config: AppConfig = {
  version: 9,
  hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: {
    codex: { label: 'Codex', providerId: 'codex', command: 'codex', args: [], env: {}, injectAgentMuxGuide: true }
  },
  workspaces: [{ id: 'workspace', name: 'Project', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}

function launcherFixture(): WorkbenchTab {
  const tabId = 'launcher-tab'
  const launcher = createWorkbenchTab(tabId, {
    regionId: initialWorkbenchRegionId(tabId),
    kind: 'launcher',
    workspaceId: 'workspace'
  })
  useAppStore.setState({
    config,
    activeWorkspaceId: 'workspace',
    tabs: { [launcher.id]: launcher },
    layouts: { workspace: createWorkspaceLayout('pane', [launcher.id]) },
    pendingAgentLaunches: {},
    agentComposerDrafts: {},
    error: null
  })
  return launcher
}

function agentSession(id: string): Extract<SessionSnapshot, { kind: 'agent' }> {
  return {
    id,
    kind: 'agent',
    providerId: 'codex',
    executorId: 'codex',
    capabilities: {
      terminal: true, timeline: 'streaming', permission: 'observe',
      providerResume: true, replyCorrelation: 'none'
    },
    hostId: 'local',
    workspacePath: _hygiene_fixturePath("repo"),
    label: 'Codex',
    createdAt: 1,
    updatedAt: 1,
    processState: 'running',
    status: { state: 'running', source: 'run-process', observedAt: 1 },
    latestOutputBytes: 0,
    control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: `run-${id}` } }
  }
}

function launchResult(session: Extract<SessionSnapshot, { kind: 'agent' }>): AgentLaunchResult {
  return { created: agentCreationFixture(session), projectionFailures: [], session, timeline: { agentSessionId: session.id, revision: 0, items: [] } }
}

afterEach(() => {
  vi.restoreAllMocks()
  useAppStore.setState(initialState, true)
})

describe('Launcher prompt survives a failed launch', () => {
  it.each([
    { failure: new Error('Original creation reply lost'), phase: 'unconfirmed' },
    { failure: Object.assign(new Error('Original creation refused'), { controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } }), phase: 'refused' }
  ])('keeps the original Region draft when creation is $phase', async ({ failure, phase }) => {
    const launcher = launcherFixture()
    const regionId = launcher.layout.activeRegionId
    useAppStore.getState().setAgentComposerDraft(regionId, 'the outcome I typed')
    const launch = vi.spyOn(api.sessions, 'launchAgent').mockRejectedValue(failure)
    await expect(useAppStore.getState().launchAgent('codex', 'the outcome I typed', 'pane', {
      tabId: launcher.id, regionId
    })).rejects.toThrow(failure.message)
    expect(launch).toHaveBeenCalledTimes(1)
    const region = useAppStore.getState().tabs[launcher.id]?.regions[regionId]
    if (phase === 'unconfirmed') {
      expect(region).toMatchObject({ kind: 'agent', phase: 'launching', sessionId: launch.mock.calls[0]![0].agentSessionId })
    } else {
      expect(region).toMatchObject({ kind: 'launcher', regionId })
    }
    expect(useAppStore.getState().agentComposerDrafts[regionId]).toBe('the outcome I typed')
  })

  it('clears the draft only after the launch attaches successfully', async () => {
    const launcher = launcherFixture()
    const regionId = launcher.layout.activeRegionId
    useAppStore.getState().setAgentComposerDraft(regionId, 'launch me for real')
    vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async (input) =>
      launchResult(agentSession(input.agentSessionId!))
    )

    await useAppStore.getState().launchAgent('codex', 'launch me for real', 'pane', {
      tabId: launcher.id,
      regionId
    })

    // region 变成 attached agent，草稿已无归属，必须清掉——否则会串到下一个新标签页。
    expect(useAppStore.getState().tabs[launcher.id]?.regions[regionId]).toMatchObject({
      kind: 'agent',
      phase: 'attached'
    })
    expect(useAppStore.getState().agentComposerDrafts[regionId]).toBeUndefined()
  })
})

import { notificationEventRows, notificationTrigger, toggleNotificationCenter, toggleNotificationDetails, selectNotificationView } from './helpers/notification-center'
import { GlobalSystemNotices } from '../src/renderer/src/components/GlobalSystemNotices'
import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement, forwardRef, useImperativeHandle, type ReactNode } from 'react';
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import type { SessionSnapshot, SessionRecoveryResult } from '../src/shared/contracts';
import { api } from '../src/renderer/src/lib/api';
import { useAppStore } from '../src/renderer/src/store';
import { createWorkbenchTab, addWorkbenchRegion } from '../src/renderer/src/lib/workbench-tabs';
import { createWorkspaceLayout } from '@agentmux/layout';
import { isObjectId } from '@agentmux/core/object-id';
// Keep the real Space Workbench/Region/SessionPane restart caller and Store; paint transport alone is isolated.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: ({ session }: {
        session: SessionSnapshot;
    }) => createElement('div', { 'data-test-terminal-paint': session.id }) }));
vi.mock('../src/renderer/src/lib/use-focus-hierarchy', () => ({ useFocusHierarchy: () => ({ facts: { topics: {}, worktrees: [] }, errors: [] }) }));
// Node export does not register browser panels before the production layout effect. Geometry is a separate native qualification.
vi.mock('react-resizable-panels', () => ({ PanelGroup: forwardRef(({ children }: {
        children: ReactNode;
    }, ref) => { useImperativeHandle(ref, () => ({ getLayout: () => [50, 50], setLayout: () => { } })); return createElement('div', null, children); }), Panel: ({ children }: {
        children: ReactNode;
    }) => createElement('div', null, children), PanelResizeHandle: () => createElement('div') }));
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench';
const initial = useAppStore.getState();
let root: Root, container: HTMLDivElement, resolveRecovery: (result: SessionRecoveryResult) => void, recover: MockInstance<typeof api.sessions.recover>, originalTab: ReturnType<typeof createWorkbenchTab>, recovered: SessionSnapshot;
function terminal(id: string): SessionSnapshot { return { id, kind: 'terminal', providerId: null, hostId: 'local', workspacePath: _hygiene_fixturePath("repo"), label: 'Terminal', createdAt: 1, updatedAt: 1, processState: 'running', status: { state: 'running', source: 'run-process', observedAt: 1 }, latestOutputBytes: 0, control: { kind: 'terminal', hostId: 'local', runId: id, run: { runId: id } } }; }
function Notices() { return createElement(GlobalSystemNotices); }
function Fixture() { return createElement('section', null, createElement(Notices), createElement(WorkspaceWorkbench, { workspaceId: 'repo', visible: true })); }
const row = (id: string) => { const r = container.querySelector<HTMLElement>(`[data-test-terminal-paint="${id}"]`); expect(r).not.toBeNull(); return r!; };
const selectedTab = () => useAppStore.getState().layouts.repo!.groups[0]!.activeTabId;
const point = (id: string) => row(id).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const config = await api.config.get(), old = { ...terminal('old'), processState: 'exited' as const, status: { state: 'error' as const, source: 'run-process' as const, observedAt: 2, exitCode: 1, exitReason: 'crashed' as const, detail: 'Exited with code 1' } }, sibling = terminal('sibling'), neighbor = terminal('neighbor');
    recovered = terminal('new');
    originalTab = addWorkbenchRegion(createWorkbenchTab('original-tab', { regionId: 'old-region', kind: 'terminal', phase: 'attached', workspaceId: 'repo', sessionId: 'old' }), 'old-region', 'right', { regionId: 'sibling-region', kind: 'terminal', phase: 'attached', workspaceId: 'repo', sessionId: 'sibling' });
    originalTab = { ...originalTab, name: 'Original work' };
    const neighborTab = { ...createWorkbenchTab('neighbor-tab', { regionId: 'neighbor-region', kind: 'terminal', phase: 'attached', workspaceId: 'repo', sessionId: 'neighbor' }), name: 'Other work' };
    useAppStore.setState({ config: { ...config, workspaces: [{ id: 'repo', kind: 'folder', hostId: 'local', path: _hygiene_fixturePath("repo"), name: 'Repo' }] }, sessions: [old, sibling, neighbor], timelines: {}, providerCatalog: [], agentNames: {}, tabs: { [originalTab.id]: originalTab, [neighborTab.id]: neighborTab }, layouts: { repo: createWorkspaceLayout('original-group', [originalTab.id, neighborTab.id]) }, activeWorkspaceId: 'repo', mainSurface: 'workbench', agentComposerDrafts: { sibling: 'Preserve this draft' }, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } });
    recover = vi.spyOn(api.sessions, 'recover').mockImplementation(() => new Promise<SessionRecoveryResult>(resolve => { resolveRecovery = resolve; }));
    await act(async () => { root.render(createElement(Fixture)); await settle(); });
    await act(async () => { point('old'); await settle(); });
    expect(selectedTab()).toBe('original-tab');
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function clickRestart() {
    const before = useAppStore.getState();
    const original = before.sessions.find(s => s.id === 'old')!;
    const region = container.querySelector<HTMLElement>('[data-workbench-region-id="old-region"]')!;
    const button = region.querySelector<HTMLButtonElement>('.terminal-recovery__actions button')!;
    expect(button.textContent).toContain('Restart terminal');
    expect(button.disabled).toBe(false);
    expect(recover).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(button.disabled).toBe(true);
    const operationId = recover.mock.calls[0]![2]!;
    expect(isObjectId(operationId)).toBe(true);
    expect(recover).toHaveBeenCalledExactlyOnceWith(original.control, original.workspacePath, operationId, { trigger: 'manual' });
    expect(region.contains(row(original.id))).toBe(true);
    expect(useAppStore.getState().tabs['original-tab']!.regions['old-region']).toEqual(originalTab.regions['old-region']);
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts);
    return operationId;
}
it('keeps the restarted Terminal and execution focus in its original Space split and working surface', async () => {
    await clickRestart();
    const before = useAppStore.getState(), layout = before.layouts.repo!, sibling = before.sessions.find(s => s.id === 'sibling')!, neighbor = before.sessions.find(s => s.id === 'neighbor')!, drafts = before.agentComposerDrafts;
    await act(async () => { resolveRecovery({ kind: 'terminal-restarted', session: recovered }); await settle(); });
    const after = useAppStore.getState();
    expect(after.sessions.map(s => s.id).sort()).toEqual(['neighbor', 'new', 'sibling']);
    expect(after.sessions.find(s => s.id === 'new')).toMatchObject({ terminalRecovery: { kind: 'replaced', originalRunId: 'old', interrupted: false } });
    expect(after.sessions.find(s => s.id === 'sibling')).toBe(sibling);
    expect(after.sessions.find(s => s.id === 'neighbor')).toBe(neighbor);
    expect(after.agentComposerDrafts).toBe(drafts);
    expect(after.layouts.repo).toEqual(layout);
    expect.soft(after.tabs['original-tab']!.layout).toEqual(before.tabs['original-tab']!.layout);
    expect(Object.keys(after.tabs['original-tab']!.regions)).toEqual(['old-region', 'sibling-region']);
    expect(after.tabs['original-tab']!.regions['old-region']).toEqual({ ...originalTab.regions['old-region'], sessionId: 'new' });
    expect(after.tabs['neighbor-tab']).toBe(before.tabs['neighbor-tab']);
    expect.soft(after.agentFocus.execution.sessionId).toBe('new');
    expect.soft(String(useAppStore.getState().agentFocus.execution.sessionId === 'new')).toBe('true');
    expect.soft(selectedTab()).toBe('original-tab');
    expect.soft(container.querySelector('[data-test-terminal-paint="new"]')).not.toBeNull();
});
it('does not steal a newer user selection while the original restart is pending', async () => {
    await clickRestart();
    await act(async () => { point('neighbor'); await settle(); });
    const choice = useAppStore.getState().agentFocus;
    await act(async () => { resolveRecovery({ kind: 'terminal-restarted', session: recovered }); await settle(); });
    const after = useAppStore.getState();
    expect(after.agentFocus).toBe(choice);
    expect(after.agentFocus.execution.sessionId).toBe('neighbor');
    expect(String(useAppStore.getState().agentFocus.execution.sessionId === 'neighbor')).toBe('true');
    expect(selectedTab()).toBe('neighbor-tab');
    expect(after.tabs['original-tab']!.regions['old-region']).toEqual({ ...originalTab.regions['old-region'], sessionId: 'new' });
});
it('preserves a later Region selection inside the same original split', async () => {
    await clickRestart();
    const region = container.querySelector<HTMLElement>('[data-workbench-region-id="sibling-region"]');
    expect(region).not.toBeNull();
    await act(async () => { region!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); await settle(); });
    const choice = useAppStore.getState();
    expect(choice.agentFocus.execution.sessionId).toBe('sibling');
    expect(choice.tabs['original-tab']!.layout.activeRegionId).toBe('sibling-region');
    await act(async () => { resolveRecovery({ kind: 'terminal-restarted', session: recovered }); await settle(); });
    const after = useAppStore.getState();
    expect(after.agentFocus).toBe(choice.agentFocus);
    expect(after.tabs['original-tab']!.layout).toBe(choice.tabs['original-tab']!.layout);
    expect(selectedTab()).toBe('original-tab');
    expect(String(useAppStore.getState().agentFocus.execution.sessionId === 'sibling')).toBe('true');
});
it('keeps execution focus cleared during a pending Space Terminal restart', async () => {
    await clickRestart();
    // Execution focus is a semantic reference even when ordinary Terminals stay in Space.
    // The actual Focus close control has its own App caller positive; no Terminal card is invented.
    await act(async () => { useAppStore.getState().focusExecutionSession(null); await settle(); });
    const choice = useAppStore.getState().agentFocus;
    expect(choice.execution.sessionId).toBeNull();
    await act(async () => { resolveRecovery({ kind: 'terminal-restarted', session: recovered }); await settle(); });
    const after = useAppStore.getState();
    expect(after.agentFocus).toBe(choice);
    expect(container.querySelector('.global-focus-surface')).toBeNull();
    expect(container.querySelector('[data-workbench-region-id="old-region"]')).not.toBeNull();
    expect(after.tabs['original-tab']!.regions['old-region']).toEqual({ ...originalTab.regions['old-region'], sessionId: 'new' });
});

it('checks the original pending operation from the same Region without authorizing a second start', async () => {
    const original = useAppStore.getState().sessions.find(session => session.id === 'old')!;
    const operationId = await clickRestart();
    const pending = { kind: 'pending' as const, operationId, expectedRun: original.control.run, runtimeId: 'original-runtime',
        phase: 'dispatched' as const, message: 'Original start unconfirmed' };
    await act(async () => { resolveRecovery({ kind: 'terminal-pending', recovery: pending }); await settle(); });
    const region = container.querySelector<HTMLElement>('[data-workbench-region-id="old-region"]')!;
    expect(region.contains(row(original.id))).toBe(true);
    expect(useAppStore.getState().sessions.find(s => s.id === original.id)).toMatchObject({
        terminalRecovery: { kind: 'pending', operationId, receipt: pending }
    });
    const check = region.querySelector<HTMLButtonElement>('.terminal-recovery-notice .service-disclosure__inline-actions button')!;
    expect(check.textContent).toBe('Check recovery');
    await act(async () => check.click());
    expect(recover).toHaveBeenCalledTimes(2);
    expect(recover).toHaveBeenLastCalledWith(original.control, original.workspacePath, operationId, {
        trigger: 'manual', terminal: { action: 'inspect', runtimeId: pending.runtimeId }
    });
    expect(region.contains(row(original.id))).toBe(true);
    await act(async () => { resolveRecovery({ kind: 'terminal-restarted', session: recovered }); await settle(); });
    expect(region.contains(row(recovered.id))).toBe(true);
    expect(useAppStore.getState().tabs['original-tab']!.regions['old-region']).toEqual({ ...originalTab.regions['old-region'], sessionId: recovered.id });
});

it('keeps the unconfirmed close notice and healthy neighbors without stopping or reopening a late Core recovery', async () => {
    // The preview owner closes this projection, but cannot confirm the durable spatial save.
    const close = vi.spyOn(api.workbenchClose, 'call');
    const before = useAppStore.getState(), sibling = before.sessions.find(session => session.id === 'sibling')!, neighbor = before.sessions.find(session => session.id === 'neighbor')!, neighborTab = before.tabs['neighbor-tab']!, drafts = before.agentComposerDrafts;
    const stop = vi.spyOn(api.sessions, 'stop').mockRejectedValue(new Error('Closing this view did not authorize Stop'));
    const recoveryId = await clickRestart();
    await act(async () => { await useAppStore.getState().closeRegion('repo', 'original-tab', 'old-region');
        expect(useAppStore.getState().tabs['original-tab']!.regions['old-region']).toBeUndefined();
        expect(stop).not.toHaveBeenCalled(); await settle(); });
    const closed = useAppStore.getState();
    const closeRequest = close.mock.calls.find(([method]) => method === 'space.close.apply')![1];
    const closeId = 'operationId' in closeRequest ? closeRequest.operationId : undefined;
    expect(isObjectId(closeId)).toBe(true);
    expect(closeId).not.toBe(recoveryId);
    expect(closed.notificationEvents).toHaveLength(1);
    expect(closed.notificationEvents[0]!.message).toContain('Original close is unknown');
    expect(closed.notificationEvents[0]!.message).toContain(closeId);
    await act(async () => { resolveRecovery({ kind: 'terminal-restarted', session: recovered }); await settle(); });
    const after = useAppStore.getState();
    expect(stop).not.toHaveBeenCalled();
    expect(after.agentFocus).toBe(closed.agentFocus);
    expect(after.tabs).toBe(closed.tabs);
    expect(after.layouts).toBe(closed.layouts);
    expect(after.sessions).toBe(closed.sessions);
    expect(after.sessions.some(session => session.id === recovered.id)).toBe(false);
    expect(after.sessions.find(session => session.id === 'sibling')).toBe(sibling);
    expect(after.sessions.find(session => session.id === 'neighbor')).toBe(neighbor);
    expect(after.tabs['neighbor-tab']).toBe(neighborTab);
    expect(after.tabs['original-tab']!.regions['sibling-region']).toEqual(originalTab.regions['sibling-region']);
    expect(after.agentComposerDrafts).toBe(drafts);
    expect(after.closingWorkbenchViews).toEqual({});
    expect(after.notificationEvents).toBe(closed.notificationEvents);
    expect(container.querySelector('[data-workbench-region-id="old-region"]')).toBeNull();
    expect(container.querySelector('[data-test-terminal-paint="new"]')).toBeNull();
    expect(notificationEventRows(container)).toHaveLength(0);
    await toggleNotificationCenter(container, 'open');
    await selectNotificationView(container, 'history');
    await toggleNotificationDetails(notificationEventRows(container)[0]!);
    const notices = container.querySelectorAll('.notification-item[data-event-id]');
    expect(notices).toHaveLength(1);
    expect(notices[0]!.getAttribute('role')).toBe('status');
    expect(notices[0]!.textContent).toContain('Original close is unknown');
    expect(notices[0]!.textContent).toContain(closeId);
    await toggleNotificationCenter(container, 'open');
    await toggleNotificationCenter(container, 'closed');
    expect(notificationTrigger(container).getAttribute('aria-expanded')).toBe('false');
    expect(notificationEventRows(container)).toHaveLength(0);
    expect(useAppStore.getState().notificationEvents).toHaveLength(1);
    await toggleNotificationCenter(container, 'open');
    await selectNotificationView(container, 'history');
    await toggleNotificationDetails(notificationEventRows(container)[0]!);
    expect(container.querySelector('.notification-item[data-event-id]')!.textContent).toContain(closeId);
    expect(container.querySelector('[data-test-terminal-paint="new"]')).toBeNull();
    expect(container.querySelector('[data-test-terminal-paint="sibling"]')).not.toBeNull();
    expect(useAppStore.getState().sessions.find(session => session.id === 'sibling')).toBe(sibling);

});

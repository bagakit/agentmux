import { contextBridge, ipcRenderer } from 'electron'
import type { ConnectionFailure } from '@agentmux/core/remote-transport-observation'

contextBridge.exposeInMainWorld('amuxRemoteViewOpening', {
  deviceConnected: () => ipcRenderer.invoke('remote-view:device-connected'),
  admitted: (runtimeId: string, link: string, failures: ConnectionFailure<number>[]) => ipcRenderer.invoke('remote-view:admitted', runtimeId, link, failures),
  observeFailures: (failures: ConnectionFailure<number>[]) => ipcRenderer.invoke('remote-view:opening-phases', failures),
  unavailable: (message: string, failures?: ConnectionFailure<number>[]) => ipcRenderer.invoke('remote-view:opening-unavailable', message, failures),
})

contextBridge.exposeInMainWorld('amuxRemoteHostView', {
  ready: (owner: unknown, token?: string, issue?: { message: string; code?: string }) => ipcRenderer.invoke('remote-view:host-ready', owner, token, issue),
  inputAccess: (token: string, owner: unknown) => ipcRenderer.invoke('remote-view:input-access', token, owner),
  request: (token: string, method: string, params: unknown, fence?: unknown) =>
    ipcRenderer.invoke('remote-view:request', token, method, params, fence),
  subscribe: (token: string, method: string, params: unknown, fence?: unknown) =>
    ipcRenderer.invoke('remote-view:subscribe', token, method, params, fence),
  cancel: (token: string) => ipcRenderer.invoke('remote-view:cancel', token),
  onFrame: (receive: (token: string, kind: string, value?: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, token: string, kind: string, value?: unknown) => receive(token, kind, value)
    ipcRenderer.on('remote-view:frame', listener)
    return () => ipcRenderer.removeListener('remote-view:frame', listener)
  },
})

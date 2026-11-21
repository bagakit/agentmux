import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('amuxRemoteViewOpening', {
  admitted: (runtimeId: string, link: string) => ipcRenderer.invoke('remote-view:admitted', runtimeId, link),
  unavailable: (message: string) => ipcRenderer.invoke('remote-view:opening-unavailable', message),
})

contextBridge.exposeInMainWorld('amuxRemoteHostView', {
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

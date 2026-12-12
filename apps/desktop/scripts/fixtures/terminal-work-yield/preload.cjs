const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('wake', delay => ipcRenderer.invoke('fixture:wake', delay))

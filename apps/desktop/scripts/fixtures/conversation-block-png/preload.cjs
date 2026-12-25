const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('blockPngPort', Object.fromEntries(['render','cancel','save','copy','text'].map(key => [key, value => ipcRenderer.invoke('block-png:' + key, value)])))

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('velaDesktop', {
  getNetworkUrl: () => ipcRenderer.invoke('desktop:get-network-url'),
});

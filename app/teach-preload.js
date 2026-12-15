const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("teach", {
  load: () => ipcRenderer.invoke("teach:load"),
  save: (skill) => ipcRenderer.invoke("teach:save", skill),
  describe: (step) => ipcRenderer.invoke("teach:describe", step),
  cancel: () => ipcRenderer.send("teach:cancel"),
});

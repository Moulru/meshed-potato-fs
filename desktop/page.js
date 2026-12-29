const { contextBridge, ipcRenderer } = require("electron");

// All that the page of the files may ask of the app. Main checks it again.
contextBridge.exposeInMainWorld("filesManager", {
  onDownloads: (f) => {
    ipcRenderer.on("downloads", (_, list) => f(list));
    ipcRenderer.send("downloads");
  },
  cancelDownload: (id) => ipcRenderer.send("cancel-download", id),
  showDownload: (id) => ipcRenderer.send("show-download", id),
  openSetup: () => ipcRenderer.send("open-setup"),
});

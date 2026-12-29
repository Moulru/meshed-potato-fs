const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("app", {
  load: () => ipcRenderer.invoke("load"),
  connect: () => ipcRenderer.invoke("connect"),
  chooseFolders: () => ipcRenderer.invoke("choose-folders"),
  openLink: (url) => ipcRenderer.invoke("open-link", url),
  save: (values) => ipcRenderer.invoke("save", values),
  onLink: (f) => ipcRenderer.on("link", (_, url) => f(url)),
});

// The real app with nothing on the screen: no windows, tray icon or notifications.
const { app, BrowserWindow, shell } = require("electron");
const electron = require("electron");
const { EventEmitter } = require("node:events");

for (const f of ["show", "showInactive", "focus", "restore"]) BrowserWindow.prototype[f] = () => {};
shell.showItemInFolder = (file) => { globalThis.shownFile = file; };
shell.openExternal = async (url) => { globalThis.openedPage = url; };
class Nothing extends EventEmitter { show() {} setToolTip() {} setContextMenu() {} }
const Module = require("node:module");
const load = Module._load;
const quiet = new Proxy(electron, { get: (t, k) => (k === "Tray" || k === "Notification" ? Nothing : t[k]) });
Module._load = (name, ...rest) => (name === "electron" ? quiet : load(name, ...rest));
app.on("browser-window-created", (_, w) => w.webContents.setBackgroundThrottling(false));
require("../main.js");

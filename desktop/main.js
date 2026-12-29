const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, shell, Tray } = require("electron");
const programs = require("./programs");
const sharing = require("./sharing");

const mac = process.platform === "darwin";
// The app was called Files Manager up to 0.4.0, and its data stays where it was.
if (app.isPackaged && !app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", path.join(app.getPath("appData"), "Files Manager"));
let tray;
let main = null;
let home = null; // the address of its page
let setup = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => open());
  app.on("activate", () => open());
  app.on("open-settings", () => openSetup());
  app.on("window-all-closed", () => {}); // keeps sharing from the tray
  app.on("before-quit", (e) => {
    if (quitting) return;
    e.preventDefault();
    quitting = true;
    sharing.stop().finally(() => app.quit());
  });
  app.whenReady().then(ready);
}

async function ready() {
  app.setAppUserModelId("cc.eous.files-manager");
  nativeTheme.themeSource = "dark";
  if (!mac) Menu.setApplicationMenu(null);
  const icon = nativeImage.createFromPath(path.join(__dirname, mac ? "trayTemplate.png" : "tray.png"));
  tray = new Tray(mac ? icon : icon.resize({ width: 32, height: 32 }));
  tray.setToolTip("Meshed Potato FS");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "열기", click: () => open() },
      { label: "설정", click: () => app.emit("open-settings") },
      { type: "separator" },
      { label: "종료", click: () => app.quit() },
    ]),
  );
  tray.on("click", () => mac || open());

  const state = await sharing.status().catch(() => null);
  if (!state?.folders) return openSetup();
  sharing.start();
  const hidden = process.argv.includes("--hidden") || (mac && app.getLoginItemSettings().wasOpenedAtLogin);
  if (!hidden) open();
}

function show(win) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow(options) {
  const win = new BrowserWindow({ show: false, backgroundColor: "#1c1c1d", icon: path.join(__dirname, "icon.png"), ...options });
  win.once("ready-to-show", () => show(win));
  if (mac) {
    app.dock.show();
    win.on("closed", () => BrowserWindow.getAllWindows().length === 0 && app.dock.hide());
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  return win;
}

async function open() {
  if (main) return show(main);
  if (setup) return show(setup);
  const state = await sharing.status().catch(() => null);
  if (main || setup) return open();
  if (!state?.folders || !state.url) return openSetup();

  home = new URL(state.url);
  const tailnet = home.hostname.slice(home.hostname.indexOf("."));
  const win = createWindow({
    width: 1120,
    height: 720,
    minWidth: 480,
    minHeight: 360,
    webPreferences: { spellcheck: false, preload: path.join(__dirname, "page.js") },
  });
  main = win;
  win.on("closed", () => { main = null; });
  const own = (url) => {
    const u = new URL(url);
    return u.protocol === "https:" && u.port === home.port && u.hostname.endsWith(tailnet) && u;
  };
  // The page opens the address of a file to have a program show it.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (own(url) && own(url).pathname.startsWith("/files/")) void programs.open(win, url);
    else if (new URL(url).origin === "https://login.tailscale.com") shell.openExternal(url); // approves the shared address
    return { action: "deny" };
  });
  // The window only ever shows the page. Files of other computers become downloads.
  win.webContents.on("will-navigate", (e, url) => {
    const file = own(url) && own(url).pathname === "/api/file";
    if (new URL(url).origin !== home.origin && !file) e.preventDefault();
  });
  // Copied file names go to the clipboard. Nothing else is allowed.
  win.webContents.session.setPermissionRequestHandler((_, permission, answer) => answer(permission === "clipboard-sanitized-write"));
  // The page objects to closing while it sends files. It goes on without a window.
  win.webContents.on("will-prevent-unload", (e) => {
    if (quitting) e.preventDefault();
    else win.hide();
  });
  if (win.webContents.session.listenerCount("will-download") === 0) {
    win.webContents.session.on("will-download", download);
  }

  // The program that serves the page may still be starting.
  for (let tries = 0; ; tries++) {
    try {
      await Promise.race([
        win.loadURL(state.url),
        new Promise((_, fail) => setTimeout(fail, 8000, new Error("no answer"))),
      ]);
      if (await win.webContents.executeJavaScript("!!document.getElementById('root')")) return;
    } catch {
      // Tried again below.
    }
    if (win.isDestroyed()) return;
    win.webContents.stop();
    if (tries === 4) break;
    await new Promise((done) => setTimeout(done, 1000));
    if (win.isDestroyed()) return;
  }
  win.destroy();
  openSetup("open-failed");
}

// The downloads that the page shows, in the order they began.
const downloads = new Map();
let lastDownload = 0;

function tell() {
  main?.webContents.send("downloads", [...downloads].map(([id, { item, state }]) => ({
    id,
    name: path.basename(item.path),
    state,
    bytes: item.bytes,
    total: item.total,
  })));
}

// The page may do these with its own downloads, and nothing else.
function fromPage(channel, f) {
  ipcMain.on(channel, (e, ...args) => {
    if (main && e.sender === main.webContents && e.senderFrame?.origin === home.origin) f(...args);
  });
}
fromPage("downloads", tell);
fromPage("cancel-download", (id) => {
  const d = downloads.get(id);
  if (d?.state === "running") return d.cancel();
  downloads.delete(id);
  tell();
});
fromPage("show-download", (id) => {
  const d = downloads.get(id);
  if (d?.state === "done") shell.showItemInFolder(d.item.path);
});
fromPage("open-setup", () => openSetup());

const active = new Set();

function download(_, item) {
  // A file that is dragged out already has its place.
  if (new URL(item.getURL()).searchParams.has("drag")) return;
  item.setSavePath(freePath(app.getPath("downloads"), item.getFilename()));
  active.add(item);
  const id = ++lastDownload;
  const mine = { state: "running", item: { path: item.getSavePath(), bytes: 0, total: 0 }, cancel: () => item.cancel() };
  downloads.set(id, mine);
  const progress = () => {
    mine.item.bytes = item.getReceivedBytes();
    mine.item.total = item.getTotalBytes();
    tell();
    let done = 0;
    let total = 0;
    for (const i of active) {
      done += i.getReceivedBytes();
      total += i.getTotalBytes();
    }
    main?.setProgressBar(active.size === 0 ? -1 : total ? done / total : 2);
  };
  progress();
  item.on("updated", progress);
  item.once("done", (_e, state) => {
    active.delete(item);
    const ok = state === "completed";
    mine.state = ok ? "done" : "failed";
    if (state === "cancelled") downloads.delete(id);
    // A finished one leaves by itself. A failed one waits to be seen.
    if (ok) setTimeout(() => downloads.delete(id) && tell(), 60_000).unref();
    progress();
    const file = item.getSavePath();
    if (state === "cancelled") return;
    const note = new Notification({ title: ok ? "다운로드 완료" : "다운로드 실패", body: path.basename(file) });
    if (ok) note.on("click", () => shell.showItemInFolder(file));
    note.show();
  });
}

const reserved = new Set();

function freePath(dir, name) {
  const { name: base, ext } = path.parse(name);
  for (let i = 0; ; i++) {
    const file = path.join(dir, i ? `${base} (${i})${ext}` : name);
    if (!reserved.has(file) && !fs.existsSync(file)) {
      reserved.add(file); // two downloads of one name may start together
      return file;
    }
  }
}

function openSetup(problem = "") {
  if (setup) return show(setup);
  setup = createWindow({
    width: 560,
    height: 600,
    title: "Meshed Potato FS 설정",
    maximizable: false,
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  setup.on("closed", () => { setup = null; sharing.stopConnecting(); });
  setup.webContents.on("will-navigate", (e) => e.preventDefault());
  setup.loadFile(path.join(__dirname, "setup.html"), { query: { problem } });
}

const loginOptions = { args: ["--hidden"] };

// Only the settings window, a local page, may use these.
function handle(channel, f) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!setup || e.sender !== setup.webContents) throw new Error("not allowed");
    return f(...args);
  });
}

handle("load", async () => ({
  ...(await sharing.status()),
  startAtLogin: app.getLoginItemSettings(loginOptions).openAtLogin,
}));
handle("connect", () => sharing.connect((link) => shell.openExternal(link)));
handle("choose-folders", async () => {
  const { filePaths } = await dialog.showOpenDialog(setup, { title: "공유할 폴더 선택", properties: ["openDirectory", "multiSelections"] });
  return filePaths;
});
handle("open-link", (url) => {
  if (new URL(url).protocol === "https:") return shell.openExternal(url);
});
handle("save", async ({ name, folders, startAtLogin }) => {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: startAtLogin, ...loginOptions });
  await sharing.setup(name, folders, (link) => setup?.webContents.send("link", link));
  await sharing.stop();
  sharing.start();
  main?.destroy();
  main = null;
  setup?.destroy();
  setup = null;
  open();
});

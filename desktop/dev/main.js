// The real app, as "npm run dev" starts it: it shows a changed page at once,
// and keeps downloads out of the way.
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const downloads = path.join(process.env.SIM, "다운로드");
fs.mkdirSync(downloads, { recursive: true });
app.setPath("downloads", downloads);

let timer;
fs.watch(process.env.SIM_WEB, () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!fs.existsSync(path.join(process.env.SIM_WEB, "index.html"))) return; // the build failed
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.webContents.getURL().startsWith("https://")) w.webContents.reload();
    }
  }, 300);
});

// Only browsers find the pretend computers. Other programs get another address of them.
const programs = require("../programs");
const { open } = programs;
programs.open = (win, url) =>
  open(win, url.replace("https://pc1.sim.localhost:8788", "http://127.0.0.1:8789").replace("https://pc2.sim.localhost:8788", "http://127.0.0.1:8790"));

require("../main.js");

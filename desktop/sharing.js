// Runs the Go program that shares this computer's folders.
const { execFile, spawn } = require("node:child_process");
const path = require("node:path");
const { app } = require("electron");

// "npm run dev" puts pretend computers in its place.
const exe = (!app.isPackaged && process.env.FILES_MANAGER_EXE) || path.join(
  app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "bin", "dev"),
  app.isPackaged ? "bin" : "",
  process.platform === "win32" ? "files-manager.exe" : "files-manager",
);

let child = null;
let wanted = false;
let timer;

function status() {
  return new Promise((resolve, reject) => {
    execFile(exe, ["status"], { windowsHide: true, timeout: 15000 }, (err, out) => {
      if (err) return reject(err);
      try {
        resolve(JSON.parse(out));
      } catch (e) {
        reject(e);
      }
    });
  });
}

// Tailscale prints a link and waits if HTTPS is still off for the account.
function setup(name, folders, onLink) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, ["setup", "--name", name, "--", ...folders], { windowsHide: true });
    let out = "";
    let linked = false;
    const read = (b) => {
      out += b;
      const link = out.match(/https:\/\/login\.tailscale\.com\/\S+/);
      if (link && !linked) {
        linked = true;
        onLink(link[0]);
      }
    };
    p.stdout.on("data", read);
    p.stderr.on("data", read);
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(out.trim()))));
  });
}

// connect starts Tailscale and signs in. It waits for the owner, until stopped.
let connecting = null;
let page = "";
function connect(onLink) {
  if (connecting) {
    if (page) onLink(page); // the browser was closed before
    return connecting.done;
  }
  const p = spawn(exe, ["connect", "--with-app"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  const read = (b) => {
    out += b;
    const link = out.match(/https:\/\/login\.tailscale\.com\/\S+(?=\s)/);
    if (link && !page) onLink(page = link[0]);
  };
  p.stdout.on("data", read);
  p.stderr.on("data", read);
  p.stdin.on("error", () => {});
  const done = new Promise((resolve, reject) => {
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(out.trim()))));
  }).finally(() => { connecting = null; page = ""; });
  connecting = { done, stop: () => p.stdin.end() };
  return done;
}
const stopConnecting = () => connecting?.stop();

function start() {
  wanted = true;
  clearTimeout(timer);
  if (child) return;
  const p = spawn(exe, ["run", "--with-app"], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
  child = p;
  p.stderr.on("data", (b) => console.error(String(b).trimEnd()));
  p.on("error", (e) => console.error(e.message));
  p.on("close", () => {
    if (child === p) child = null;
    if (wanted) timer = setTimeout(start, 3000);
  });
}

function stop() {
  wanted = false;
  clearTimeout(timer);
  const p = child;
  child = null;
  if (!p) return Promise.resolve();
  return new Promise((done) => {
    p.once("close", done);
    p.kill();
  });
}

module.exports = { status, setup, connect, stopConnecting, start, stop };

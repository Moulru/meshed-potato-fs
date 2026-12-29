// "npm run dev": the app with two pretend computers, rebuilt whenever a file is saved.
// A change of the page reloads it. A change of the Go or desktop code restarts the app.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const root = path.resolve(import.meta.dirname, "../..");
const web = path.join(root, "web");
const sim = path.join(root, "bin", "sim");
const exe = path.join(sim, process.platform === "win32" ? "sim.exe" : "sim");
const env = { ...process.env, SIM: sim, SIM_WEB: path.join(web, "dist"), FILES_MANAGER_EXE: exe };
fs.mkdirSync(sim, { recursive: true });
fs.mkdirSync(env.SIM_WEB, { recursive: true });

function findGo() {
  if (spawnSync("go", ["version"]).status === 0) return "go";
  const sdk = path.join(os.homedir(), "sdk");
  const names = fs.existsSync(sdk) ? fs.readdirSync(sdk).sort().reverse() : [];
  for (const n of names) {
    for (const p of [path.join(sdk, n, "go", "bin"), path.join(sdk, n, "bin")]) {
      const go = path.join(p, process.platform === "win32" ? "go.exe" : "go");
      if (fs.existsSync(go)) return go;
    }
  }
  console.error("Go가 필요해요: https://go.dev/dl/");
  process.exit(1);
}
const go = findGo();

let app = null;
let stopping = false;

function start() {
  const electron = createRequire(import.meta.url)("electron");
  const args = [path.join(root, "desktop", "dev", "main.js"), `--user-data-dir=${path.join(sim, "app")}`, "--ignore-certificate-errors", "--no-proxy-server", ...process.argv.slice(2)];
  const p = spawn(electron, args, { env, stdio: ["ignore", "inherit", "inherit"] });
  app = p;
  p.on("exit", () => {
    if (app === p) stop(); // quit from the tray
  });
}

function end() {
  const p = app;
  app = null;
  if (!p || p.exitCode !== null) return Promise.resolve();
  return new Promise((done) => {
    p.once("exit", done);
    p.kill();
  });
}

// The program that runs can't be overwritten, so the new one is built beside it.
function build() {
  const next = path.join(sim, "next.exe");
  const ok = spawnSync(go, ["build", "-o", next, "./desktop/dev/sim"], { cwd: root, stdio: "inherit" }).status === 0;
  return ok && next;
}

async function restart(goChanged) {
  const next = goChanged && build();
  if (goChanged && !next) return console.log("[dev] Go 빌드 실패. 고치고 저장하면 다시 빌드해요.");
  await end();
  if (next) await replace(next);
  start();
  console.log("[dev] 앱을 다시 시작했어요.");
}

async function replace(next) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(next, exe);
    } catch (e) {
      if (i === 40) throw e;
      await new Promise((done) => setTimeout(done, 100)); // the old one is still closing
    }
  }
}

let timer;
let goChanged = false;
let work = Promise.resolve();
function changed(isGo) {
  goChanged ||= isGo;
  clearTimeout(timer);
  timer = setTimeout(() => {
    const g = goChanged;
    goChanged = false;
    work = work.then(() => restart(g)).catch((e) => console.error(e));
  }, 200);
}

const vite = spawn(process.execPath, [path.join(web, "node_modules/vite/bin/vite.js"), "build", "--watch"], { cwd: web, stdio: ["ignore", "inherit", "inherit"] });

async function stop() {
  if (stopping) return;
  stopping = true;
  vite.kill();
  await end();
  process.exit();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const first = build();
if (!first) {
  vite.kill();
  process.exit(1);
}
await replace(first);
for (let i = 0; i < 100 && !fs.existsSync(path.join(env.SIM_WEB, "index.html")); i++) await new Promise((done) => setTimeout(done, 100));
start();

const isGo = (_, f) => f?.endsWith(".go") && !f.endsWith("_test.go") && changed(true);
fs.watch(path.join(root, "internal"), { recursive: true }, isGo);
fs.watch(path.join(root, "desktop", "dev", "sim"), isGo);
fs.watch(path.join(root, "desktop"), (_, f) => /\.(js|html|css)$/.test(f ?? "") && changed(false));

function toggle(name, on, off) {
  const file = path.join(sim, name);
  const was = fs.existsSync(file);
  if (was) fs.rmSync(file);
  else fs.writeFileSync(file, "");
  console.log(`[dev] ${was ? off : on}`);
}
console.log(`[dev] 가상 PC의 파일: ${sim}
[dev] 입력 후 Enter: 2 = PC 2 끄기/켜기, s = 느린 전송 켜기/끄기, q = 끝내기`);
readline.createInterface({ input: process.stdin }).on("line", (l) => {
  if (l.trim() === "2") toggle("off", "PC 2를 껐어요.", "PC 2를 켰어요.");
  if (l.trim() === "s") toggle("slow", "전송이 느려졌어요.", "전송 속도를 되돌렸어요.");
  if (l.trim() === "q") stop();
});

// Drives the real app: first setup, browsing, downloading, the tray and quitting.
// DRAG=1 also drags a file into File Explorer, which takes over the mouse for a while.
// APP is the installed program; without it, the development version runs.
// HIDDEN=1 runs the development version without showing anything on the screen.
const assert = require("node:assert/strict");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { _electron } = require("playwright-core");

const exe = process.platform === "win32" ? ".exe" : "";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "files-manager-"));
const shared = path.join(tmp, "업무 자료");
const downloads = path.join(tmp, "downloads");
const shots = process.env.SHOTS;
const spawned = [];
let app;

const env = {
  ...process.env,
  PATH: tmp + path.delimiter + process.env.PATH,
  HOME: tmp,
  APPDATA: path.join(tmp, "config"),
  XDG_CONFIG_HOME: path.join(tmp, "config"),
};

async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((done) => setTimeout(done, 200));
  }
}

const serving = () =>
  fetch("http://127.0.0.1:8787/", { headers: { "X-Forwarded-For": "x" } }).then(() => true, () => false);

const windowWith = async (part, ms) => {
  try {
    return await until(() => app.windows().find((w) => w.url().includes(part)), `window ${part}`, ms);
  } catch (e) {
    const open = app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => ({ url: w.webContents.getURL(), loading: w.webContents.isLoading(), visible: w.isVisible() })),
    );
    e.message += `; open: ${JSON.stringify(await Promise.race([open, new Promise((done) => setTimeout(done, 3000, "no answer"))]))}`;
    throw e;
  }
};

const choose = (files) =>
  app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ filePaths }); }, files);

async function launch() {
  const args = [
    `--user-data-dir=${path.join(tmp, "app")}`,
    "--host-resolver-rules=MAP md.test.ts.net:8787 127.0.0.1:9443",
    "--ignore-certificate-errors",
    "--no-proxy-server",
  ];
  if (process.platform === "linux") args.push("--no-sandbox");
  app = await _electron.launch(
    process.env.APP
      ? { executablePath: process.env.APP, args, env }
      : { args: [process.env.HIDDEN ? path.join(__dirname, "hidden.js") : path.join(__dirname, ".."), ...args], env },
  );
  app.process().stderr.on("data", (b) => process.stderr.write(b));
}

before(async () => {
  for (const d of [shared, path.join(shared, "회의록"), downloads, env.APPDATA]) fs.mkdirSync(d, { recursive: true });
  for (const n of ["가.txt", "나.txt", "다.txt"]) fs.writeFileSync(path.join(shared, n), n);
  const fake = path.join(tmp, "tailscale" + exe);
  if (process.env.FAKE) fs.copyFileSync(process.env.FAKE, fake);
  else execFileSync("go", ["build", "-o", fake, "./test/fake"], { cwd: path.join(__dirname, "..") });
  spawned.push(spawn(path.join(tmp, "tailscale" + exe), ["front"], { stdio: "inherit" }));

  await launch();
  await app.evaluate(({ app }, dir) => app.setPath("downloads", dir), downloads);
});

after(async () => {
  for (const p of [...spawned, app?.process()]) {
    if (!p?.pid) continue;
    // Windows leaves the programs that a program started.
    if (exe) spawnSync("taskkill", ["/T", "/F", "/PID", String(p.pid)]);
    else p.kill();
  }
});

test("first setup", async () => {
  const w = await windowWith("setup.html");
  await w.getByText("me@github 계정으로 연결됨").waitFor();
  if (process.env.HIDDEN) {
    // Tailscale signs out while the window is open, and the button signs in again.
    fs.writeFileSync(path.join(tmp, "state"), "NeedsLogin");
    await w.getByText("로그인하지 않았어요.").waitFor();
    assert.ok(await w.isDisabled("#save"));
    if (shots) await w.screenshot({ path: path.join(shots, "setup-signed-out.png") });
    await w.getByRole("button", { name: "로그인하기" }).click();
    await until(() => app.evaluate(() => globalThis.openedPage === "https://login.tailscale.com/a/test"), "the sign-in page");
    await w.getByText("브라우저에서 로그인하면").waitFor();
    fs.writeFileSync(path.join(tmp, "signed-in"), "");
    await w.getByText("me@github 계정으로 연결됨").waitFor();
    assert.ok(await w.locator("#connect").isHidden());
  }
  await w.fill("#name", "회사 노트북");
  await choose([shared]);
  await w.click("#add-folder");
  await w.getByText(shared, { exact: true }).waitFor();
  if (shots) await w.screenshot({ path: path.join(shots, "setup.png") });
  await w.uncheck("#login");
  await w.click("#save");
  const page = await windowWith("md.test.ts.net");
  await page.getByRole("link", { name: "업무 자료" }).click();
  await page.getByText("가.txt").waitFor();
});

test("select and download several files", async () => {
  const page = await windowWith("md.test.ts.net");
  await page.getByText("가.txt").click();
  await page.getByText("다.txt").click({ modifiers: ["ControlOrMeta"] });
  await page.getByText("2개 선택").waitFor();
  if (shots) await page.screenshot({ path: path.join(shots, "main.png") });
  await page.getByRole("button", { name: "다운로드" }).click();
  // The app tells its page about them.
  await page.locator(".transfers").getByRole("button", { name: "완료" }).click();
  await page.getByRole("button", { name: "폴더 열기" }).first().waitFor();
  if (process.env.HIDDEN) {
    await page.getByRole("button", { name: "폴더 열기" }).first().click();
    const shown = await until(() => app.evaluate(() => globalThis.shownFile), "the folder");
    assert.equal(path.dirname(shown), downloads);
  }
  for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "닫기", exact: true }).first().click();
  await page.locator(".transfers").waitFor({ state: "detached" });
  const saved = await until(() => fs.readdirSync(downloads).length === 2 && fs.readdirSync(downloads), "two downloads");
  assert.deepEqual(saved.map((n) => n.normalize("NFC")).sort(), ["가.txt", "다.txt"]);
  await until(() => fs.readFileSync(path.join(downloads, saved[0]), "utf8") === saved[0].normalize("NFC"), "file content");
});

test("drag a file into File Explorer", { skip: process.platform !== "win32" || !process.env.DRAG }, async () => {
  const page = await windowWith("md.test.ts.net");
  const target = path.join(tmp, "dropped");
  fs.mkdirSync(target);
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setBounds({ x: 0, y: 0, width: 560, height: 600 });
    w.setAlwaysOnTop(true);
  });
  const inner = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentBounds());
  const box = await page.getByText("가.txt").boundingBox();
  const from = [inner.x + box.x + box.width / 2, inner.y + box.y + box.height / 2].map(Math.round);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.session.on("will-download", (_, item) => {
      console.error("download", item.getURL(), JSON.stringify(item.getSavePath()));
      item.on("updated", (_e, state) => console.error("updated", state, item.getReceivedBytes()));
      item.on("done", (_e, state) => console.error("done", state, item.getSavePath()));
    });
  });
  execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "drag.ps1"), target, ...from.map(String)], { stdio: "inherit", timeout: 40000 });
  await until(() => fs.readdirSync(target).includes("가.txt"), "the dropped file");
  await until(() => fs.readFileSync(path.join(target, "가.txt"), "utf8") === "가.txt", "its content");
});

test("a second download of the same file keeps both", async () => {
  assert.equal(fs.readdirSync(downloads).length, 2); // a drag leaves nothing here
  const page = await windowWith("md.test.ts.net");
  await page.getByText("가.txt").dblclick();
  await until(() => fs.existsSync(path.join(downloads, "가 (1).txt")), "renamed download");
});

test("opens a file in another program", { skip: process.platform === "darwin" }, async () => {
  const page = await windowWith("md.test.ts.net");
  const opened = path.join(tmp, "opened.txt");
  await choose([path.join(tmp, "tailscale" + exe)]);
  for (let i = 0; i < 2; i++) {
    await page.getByRole("link", { name: "가.txt" }).click();
    await page.getByRole("button", { name: "열기", exact: true }).click();
    const url = await until(() => fs.existsSync(opened) && fs.readFileSync(opened, "utf8"), "the program");
    assert.match(url, /^https:\/\/md\.test\.ts\.net:8787\/files\/[0-9a-f]+\/%EA%B0%80\.txt$/);
    assert.equal(await page.evaluate(async (u) => (await fetch(u)).text(), url), "가.txt");
    fs.rmSync(opened);
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = () => { throw new Error("asked again"); }; });
  }
});

test("copy and paste, rename and drop", async () => {
  const page = await windowWith("md.test.ts.net");
  await page.getByText("나.txt").click();
  await page.keyboard.press("ControlOrMeta+c");
  await page.keyboard.press("ControlOrMeta+v");
  await page.getByRole("link", { name: "나 (1).txt" }).click();
  await page.keyboard.press("F2");
  await page.getByRole("textbox", { name: "이름 바꾸기" }).fill("복사본.txt");
  await page.keyboard.press("Enter");
  await page.getByText("복사본.txt").first().dragTo(page.getByText("회의록"));
  await until(() => fs.existsSync(path.join(shared, "회의록", "복사본.txt")), "the moved copy");
  assert.equal(fs.readFileSync(path.join(shared, "회의록", "복사본.txt"), "utf8"), "나.txt");
  fs.rmSync(path.join(shared, "회의록", "복사본.txt"));
});

test("settings of this computer open from the page, which can't change them itself", async () => {
  const page = await windowWith("md.test.ts.net");
  assert.deepEqual(await page.evaluate(() => Object.keys(window.filesManager).sort()), ["cancelDownload", "onDownloads", "openSetup", "showDownload"]);
  await page.getByRole("button", { name: "설정" }).click();
  await page.getByText("회사 노트북").last().waitFor();
  await page.getByRole("button", { name: "관리" }).click();
  const w = await windowWith("setup.html");
  await w.getByText(shared, { exact: true }).waitFor();
  assert.equal(await w.inputValue("#name"), "회사 노트북");
  await w.close();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
});

test("a folder opens with a double click", async () => {
  const page = await windowWith("md.test.ts.net");
  await page.getByText("회의록").dblclick();
  await page.getByText("빈 폴더예요").waitFor();
});

test("closing the window keeps sharing", async () => {
  const page = await windowWith("md.test.ts.net");
  await page.close();
  await new Promise((done) => setTimeout(done, 1000));
  assert.ok(await serving());
});

test("quits completely, and comes back without a new setup", async () => {
  await Promise.all([app.waitForEvent("close"), app.evaluate(({ app }) => setImmediate(() => app.quit()))]);
  await until(async () => !(await serving()), "sharing to stop");
  await launch();
  const page = await windowWith("md.test.ts.net", 45000);
  await page.getByRole("link", { name: "업무 자료" }).waitFor();
  assert.ok(!app.windows().some((w) => w.url().includes("setup.html")));
});

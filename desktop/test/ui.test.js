// Checks the page with two pretend computers, in a browser without a window.
// SHOTS names a folder for pictures of it. Build web first.
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { chromium } = require("playwright-core");

const root = path.join(__dirname, "../..");
const win = process.platform === "win32";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "files-manager-ui-"));
const start = "https://pc1.sim.localhost:8788/";
let sim, browser;

before(async () => {
  const exe = path.join(tmp, win ? "sim.exe" : "sim");
  execFileSync("go", ["build", "-o", exe, "./desktop/dev/sim"], { cwd: root, stdio: "inherit" });
  sim = spawn(exe, ["run"], { env: { ...process.env, SIM: tmp, SIM_WEB: path.join(root, "web/dist") }, stdio: ["pipe", "inherit", "inherit"] });
  sim.on("exit", (code) => code && console.error("the pretend computers stopped. Is npm run dev running?"));
  browser = await chromium.launch({ channel: win ? "msedge" : "chrome", headless: true, args: ["--no-proxy-server"] });
});
after(async () => {
  await browser?.close();
  sim?.stdin.end();
  await new Promise((done) => (sim ? sim.once("exit", done) : done()));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function visit({ phone = false, app = false, width = 1120, height = 720 } = {}) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    serviceWorkers: "block",
    viewport: phone ? { width: 390, height: 780 } : { width, height },
    ...(phone && { isMobile: true, hasTouch: true, deviceScaleFactor: 2 }),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  // iPhones have no CloseWatcher, so this takes the way that needs more care.
  if (phone) await page.addInitScript(() => { delete window.CloseWatcher; });
  if (app) await page.addInitScript(() => {
    window.asked = [];
    window.filesManager = {
      onDownloads: (f) => { window.tell = f; },
      cancelDownload: (id) => window.asked.push(["cancel", id]),
      showDownload: (id) => window.asked.push(["show", id]),
      openSetup: () => window.asked.push(["setup"]),
    };
  });
  for (let i = 0; ; i++) {
    try { await page.goto(start); break; } catch (e) { if (i === 20) throw e; await page.waitForTimeout(250); }
  }
  errors.length = 0;
  await page.getByRole("link", { name: "PC 1", exact: true })[phone ? "tap" : "click"]();
  await page.getByRole("link", { name: "메모.txt" }).waitFor();
  return { page, context, errors };
}

const shot = async (page, name) => {
  if (!process.env.SHOTS) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) });
};
const file = (page, name) => page.getByRole("link", { name });

// tidy fails when buttons touch, are too small for a finger, or something is wider than the window.
async function tidy(page, what, finger = false) {
  await page.waitForTimeout(250);
  const problems = await page.evaluate((finger) => {
    const top = [...document.querySelectorAll("dialog[open]")].at(-1);
    const all = [...(top ?? document).querySelectorAll("button, nav a, .back")].filter((e) => e.checkVisibility() && !e.closest(".toasts"));
    const out = [];
    const boxes = all.map((e) => [e.getAttribute("aria-label") ?? e.textContent, e.getBoundingClientRect(), e]);
    for (const [name, r, e] of boxes) {
      if (finger && r.height < 43.5 && !e.closest("th")) out.push(`${name}: ${r.height}px high`);
      if (r.right > innerWidth + 1 || r.left < -1) out.push(`${name}: outside the window`);
    }
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i][1], boxes[j][1]];
      const dx = Math.max(a.left, b.left) - Math.min(a.right, b.right);
      const dy = Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom);
      if (Math.max(dx, dy) < 2 && boxes[i][2].closest(".float") === boxes[j][2].closest(".float")) out.push(`${boxes[i][0]} touches ${boxes[j][0]}`);
    }
    if (document.documentElement.scrollWidth > innerWidth) out.push("the page is too wide");
    return out;
  }, finger);
  assert.deepEqual(problems, [], what);
}

test("a click outside closes a menu and does nothing else", async () => {
  const { page, context, errors } = await visit();
  await tidy(page, "the list");
  await shot(page, "pc-list");
  await file(page, "메모.txt").click();
  await page.getByText("1개 선택").waitFor();
  await page.getByRole("button", { name: "더 보기" }).click();
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).waitFor();
  await tidy(page, "the menu");
  await shot(page, "pc-menu");
  const other = await page.getByRole("link", { name: "PC 2", exact: true }).boundingBox();
  await page.mouse.click(other.x + 20, other.y + 10);
  await page.getByRole("menu").waitFor({ state: "detached" });
  await page.getByText("1개 선택").waitFor();
  assert.equal(await page.getByRole("heading", { level: 1 }).textContent(), "PC 1");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "더 보기");

  await file(page, "메모.txt").click({ button: "right" });
  await page.getByRole("menu").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });

  // An empty spot clears the selection, and has its own menu.
  await page.mouse.click(700, 560);
  await page.getByText("1개 선택").waitFor({ state: "detached" });
  await page.mouse.click(1080, 560, { button: "right" });
  const menu = await page.getByRole("menu").boundingBox();
  assert.ok(menu.x + menu.width <= 1120 && menu.y + menu.height <= 720, "the menu stays in the window");
  await page.getByRole("menuitem", { name: "새 폴더" }).click();
  const input = page.getByRole("textbox", { name: "새 폴더" });
  await input.waitFor();
  assert.ok(await input.evaluate((e) => e === document.activeElement), "a PC can type at once");
  await shot(page, "pc-question");
  await input.fill("새로 적은 이름");
  await page.mouse.click(20, 700);
  await page.waitForTimeout(250);
  assert.equal(await input.inputValue(), "새로 적은 이름", "typed text is not lost");
  await page.keyboard.press("Enter");
  await file(page, "새로 적은 이름").waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test("an untouched question closes with a click outside", async () => {
  const { page, context } = await visit();
  await file(page, "메모.txt").click();
  await page.keyboard.press("F2");
  await page.getByRole("textbox").waitFor();
  await page.mouse.click(20, 700);
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "이 폴더에서 찾기" }).fill("메모");
  await file(page, "사진").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await file(page, "사진").waitFor();
  await context.close();
});

test("the list follows changes of other programs", async () => {
  const { page, context } = await visit();
  await page.waitForTimeout(300);
  fs.writeFileSync(path.join(tmp, "PC 1", "밖에서 만든 파일.txt"), "");
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await file(page, "밖에서 만든 파일.txt").waitFor();
  await context.close();
});

test("a phone shows its keyboard only when a field is touched", async () => {
  const { page, context, errors } = await visit({ phone: true });
  await tidy(page, "the list", true);
  await shot(page, "phone-list");
  await page.getByRole("button", { name: "추가" }).tap();
  await tidy(page, "the menu", true);
  await shot(page, "phone-menu");
  await page.getByRole("menuitem", { name: "새 폴더" }).tap();
  const input = page.getByRole("textbox", { name: "새 폴더" });
  await input.waitFor();
  await tidy(page, "the question", true);
  const typing = () => page.evaluate(() => document.activeElement.tagName === "INPUT");
  assert.equal(await typing(), false, "opening doesn't start typing");
  await input.tap();
  assert.equal(await typing(), true);
  assert.ok(parseFloat(await input.evaluate((e) => getComputedStyle(e).fontSize)) >= 16, "iPhones don't zoom in");
  await shot(page, "phone-question");
  await page.touchscreen.tap(195, 60);
  await page.waitForTimeout(250);
  assert.equal(await typing(), false, "the first touch outside hides the keyboard");
  assert.ok(await input.isVisible(), "and keeps the question");
  await page.touchscreen.tap(195, 60);
  await input.waitFor({ state: "detached" });

  await page.getByRole("button", { name: "찾기" }).tap();
  const search = page.getByRole("textbox", { name: "이 폴더에서 찾기" });
  assert.equal(await typing(), false);
  await search.tap();
  await search.fill("txt");
  await page.touchscreen.tap(195, 700);
  assert.equal(await typing(), false);
  assert.equal(await search.inputValue(), "txt");
  assert.deepEqual(errors, []);
  await context.close();
});

test("going back on a phone closes what is open, then the folder", async () => {
  const { page, context, errors } = await visit({ phone: true });
  const title = () => page.getByRole("heading", { level: 1 }).textContent();
  await file(page, "문서").tap();
  await file(page, "보고서.txt").tap();
  await page.getByRole("menu").waitFor();
  await shot(page, "phone-file");
  await page.evaluate(() => history.back());
  await page.getByRole("menu").waitFor({ state: "detached" });
  assert.equal(await title(), "문서");
  // Closing it another way leaves no extra step behind.
  await file(page, "보고서.txt").tap();
  await page.touchscreen.tap(195, 60);
  await page.getByRole("menu").waitFor({ state: "detached" });
  await page.waitForTimeout(300);
  await page.evaluate(() => history.back());
  await page.getByRole("link", { name: "메모.txt" }).waitFor();
  assert.equal(await title(), "PC 1");
  // A menu that opens a question, and a folder opened from a menu.
  await file(page, "메모.txt").tap();
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).tap();
  await page.getByRole("textbox").waitFor();
  await page.waitForTimeout(700);
  assert.ok(await page.getByRole("textbox").isVisible(), "the question stays");
  await page.evaluate(() => history.back());
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal(await title(), "PC 1");
  assert.deepEqual(errors, []);
  await context.close();
});

test("holding a finger selects, and a menu can be pulled down", async () => {
  const { page, context } = await visit({ phone: true });
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const box = await file(page, "메모.txt").boundingBox();
  await touch("touchStart", box.x + 60, box.y + 20);
  await page.waitForTimeout(650);
  await touch("touchEnd");
  await page.getByText("1개 선택").waitFor();
  await file(page, "PC 1에만 있는 파일.txt").tap();
  await page.getByText("2개 선택").waitFor();
  assert.equal(await page.getByRole("menu").count(), 0);
  await tidy(page, "the selection", true);
  await shot(page, "phone-selection");
  await page.getByRole("button", { name: "더 보기" }).tap();
  await page.waitForTimeout(300);
  const sheet = await page.getByRole("menu").boundingBox();
  await touch("touchStart", 195, sheet.y - 20);
  for (let i = 1; i <= 6; i++) await touch("touchMove", 195, sheet.y - 20 + i * 25);
  await touch("touchEnd");
  await page.getByRole("menu").waitFor({ state: "detached" });
  await page.getByText("2개 선택").waitFor();
  await context.close();
});

test("the background keeps its shape, stays, and can be removed", async () => {
  const { page, context, errors } = await visit({ app: true });
  await page.getByRole("button", { name: "설정" }).click();
  await tidy(page, "settings");
  await shot(page, "pc-settings");
  await page.getByRole("button", { name: "관리" }).click();
  assert.deepEqual(await page.evaluate(() => window.asked), [["setup"]]);
  await page.getByRole("tab", { name: "배경" }).click();
  // Wide and white: the hardest one to read on.
  const buffer = Buffer.from(await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 3000; c.height = 900;
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, 3000, 900);
    g.fillStyle = "#c33"; g.fillRect(0, 0, 900, 900);
    return c.toDataURL("image/png").split(",")[1];
  }), "base64");
  await page.getByLabel("배경 이미지").setInputFiles({ name: "wide.png", mimeType: "image/png", buffer });
  const image = page.locator("#root > .backdrop img");
  await image.waitFor();
  assert.equal(await image.evaluate((e) => getComputedStyle(e).objectFit), "cover");
  await tidy(page, "the background");
  assert.ok(await page.getByRole("tabpanel").evaluate((e) => e.scrollHeight <= e.clientHeight), "all of it shows");
  const at = () => image.evaluate((e) => parseFloat(getComputedStyle(e).objectPosition));
  const preview = await page.locator(".preview").boundingBox();
  await page.mouse.move(preview.x + 100, preview.y + 80);
  await page.mouse.down();
  await page.mouse.move(preview.x + 140, preview.y + 80);
  await page.mouse.up();
  const moved = await at();
  assert.ok(moved < 50, `moved to ${moved}`);
  await page.getByRole("slider").fill("0");
  await shot(page, "pc-background");
  await page.keyboard.press("Escape");
  await page.reload();
  await image.waitFor();
  assert.equal(await at(), moved);
  await file(page, "메모.txt").waitFor();
  await shot(page, "pc-white");
  await page.getByRole("button", { name: "설정" }).click();
  await page.getByRole("tab", { name: "배경" }).click();
  await page.getByLabel("배경 이미지").setInputFiles({ name: "x.png", mimeType: "image/png", buffer: Buffer.from("no picture") });
  await page.getByText("이미지를 열지 못했어요").waitFor();
  await page.getByRole("button", { name: "기본으로" }).click();
  await image.waitFor({ state: "detached" });
  await page.reload();
  await file(page, "메모.txt").waitFor();
  assert.equal(await image.count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test("everything can be read on a white background", () => {
  const css = fs.readFileSync(path.join(root, "web/src/style.css"), "utf8");
  const hex = (name) => css.match(new RegExp(`--${name}: #(\\w{6})`))[1].match(/../g).map((h) => parseInt(h, 16));
  const over = (top, alpha, under) => top.map((c, i) => c * alpha + under[i] * (1 - alpha));
  const light = (rgb) => rgb.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((n, c, i) => n + c * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const [, r, g, b, alpha] = css.match(/--panel: rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/).map(Number);
  const panel = over([r, g, b], alpha, [255, 255, 255]);
  const places = { panel, hovered: over([255, 255, 255], 0.06, panel), selected: over(hex("accent"), 0.15, panel), solid: hex("solid") };
  for (const [place, back] of Object.entries(places)) {
    for (const color of ["text", "muted", "danger", "accent"]) {
      if (place === "selected" && color !== "text") continue; // only has text
      const c = contrast(hex(color), back);
      assert.ok(c >= 4.5, `${color} on ${place}: ${c.toFixed(1)}`);
    }
  }
  assert.ok(contrast(hex("on-accent"), hex("accent")) >= 4.5);
});

test("downloads of the app show their progress", async () => {
  const { page, context } = await visit({ app: true });
  const tell = (d) => page.evaluate((d) => window.tell(d), d);
  assert.equal(await page.locator(".transfers").count(), 0);
  const d = { id: 7, name: "아주 긴 이름의 영화 파일입니다 2026년 가을 여행 전체 편집본 최종.mp4", state: "running", bytes: 64e6, total: 100e6 };
  await tell([d]);
  await page.getByRole("button", { name: "받는 중 64%" }).click();
  await tidy(page, "transfers");
  await shot(page, "pc-transfers");
  await page.getByRole("button", { name: "취소" }).click();
  await tell([{ ...d, state: "done", bytes: 100e6 }]);
  await page.getByRole("button", { name: "폴더 열기" }).click();
  assert.deepEqual(await page.evaluate(() => window.asked), [["cancel", 7], ["show", 7]]);
  await tell([]);
  await page.locator(".transfers").waitFor({ state: "detached" });
  await tell([d]);
  await page.getByRole("button", { name: "받는 중 64%" }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0, "it doesn't open by itself again");
  await context.close();
});

test("settings and small windows", async () => {
  const { page, context } = await visit({ phone: true });
  await page.getByRole("link", { name: "뒤로" }).tap();
  await page.getByRole("button", { name: "설정" }).tap();
  await tidy(page, "settings", true);
  assert.equal(await page.getByRole("button", { name: "관리" }).count(), 0);
  await page.getByRole("tab", { name: "배경" }).tap();
  await tidy(page, "the background", true);
  await page.getByText("1440 × 3200").waitFor();
  await shot(page, "phone-settings");
  await context.close();
  const small = await visit({ app: true, width: 480, height: 360 });
  await tidy(small.page, "the smallest window");
  await small.page.getByRole("button", { name: "추가" }).click();
  await tidy(small.page, "its menu");
  await shot(small.page, "small");
  await small.context.close();
});

test("one address for all computers", async () => {
  const { page, context, errors } = await visit({ phone: true });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(start);
  await page.getByRole("button", { name: "설정" }).tap();
  await page.getByText("me@github 계정으로 연결됨").waitFor();
  await page.getByText("어느 PC가 켜져 있어도").waitFor();
  await page.getByRole("button", { name: "만들기" }).tap();
  const approve = page.getByRole("link", { name: "승인하기" });
  await approve.waitFor();
  assert.equal(await approve.getAttribute("href"), "https://login.tailscale.com/a/example");
  await shot(page, "address-asking");
  await page.getByText("files.sim.localhost").waitFor();
  await page.getByRole("button", { name: "복사" }).tap();
  await page.getByText("주소를 복사했어요").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "https://files.sim.localhost");
  await shot(page, "address-on");
  assert.equal(await page.getByText("files", { exact: true }).count(), 0); // it isn't a computer
  assert.deepEqual(errors, []);
  await context.close();
});

test("another shared address isn't a computer", async () => {
  fs.writeFileSync(path.join(tmp, "address"), "");
  try {
    const { page, context } = await visit();
    const asked = page.waitForRequest((r) => r.url().startsWith("https://files-1.sim.localhost"));
    await page.reload();
    await asked;
    await page.waitForTimeout(500);
    assert.equal(await page.getByText("files-1").count(), 0);
    await page.getByText("PC 2", { exact: true }).first().waitFor();
    await context.close();
  } finally {
    fs.rmSync(path.join(tmp, "address"));
  }
});

test("copying between the computers", async () => {
  const { page, context } = await visit({ phone: true });
  await file(page, "메모.txt").tap();
  await page.getByRole("menuitem", { name: "복사", exact: true }).tap();
  await file(page, "빈 폴더").tap();
  await page.getByText("빈 폴더예요").waitFor();
  await tidy(page, "a folder to paste in", true);
  await page.getByRole("button", { name: /^붙여넣기 1|^1$/ }).tap();
  await file(page, "메모.txt").waitFor();
  await context.close();
});

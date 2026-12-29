// Opens files of any computer in the programs of this one. A program only gets
// the address of the file, and reads from it what it needs.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { app, dialog, shell } = require("electron");

const mac = process.platform === "darwin";
const file = () => path.join(app.getPath("userData"), "programs.json");

// load returns the program for each kind of file, such as {".mkv": "C:\\…\\vlc.exe"}.
function load() {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8"));
  } catch {
    return {};
  }
}

async function choose(win, kind) {
  const { filePaths } = await dialog.showOpenDialog(win, {
    title: kind ? `${kind} 파일을 열 프로그램 선택` : "파일을 열 프로그램 선택",
    buttonLabel: "이 프로그램으로 열기",
    properties: ["openFile"],
    ...(process.platform === "win32" && {
      // The Start menu has the programs by name.
      defaultPath: path.join(process.env.ProgramData ?? "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"),
      filters: [{ name: "프로그램", extensions: ["exe", "lnk"] }],
    }),
    ...(mac && { defaultPath: "/Applications", filters: [{ name: "프로그램", extensions: ["app"] }] }),
  });
  const program = filePaths[0];
  return program?.toLowerCase().endsWith(".lnk") ? shell.readShortcutLink(program).target : program;
}

function run(program, url) {
  return new Promise((done, fail) => {
    const [command, args] = mac ? ["open", ["-a", program, url]] : [program, [url]];
    const p = spawn(command, args, { detached: true, stdio: "ignore" });
    p.once("error", fail);
    p.once("spawn", () => {
      p.unref(); // goes on after the app quits
      done();
    });
  });
}

// open asks for a program the first time, and remembers it for that kind of file.
async function open(win, address) {
  const url = new URL(address);
  const again = url.searchParams.has("choose");
  url.search = "";
  const kind = path.posix.extname(decodeURIComponent(url.pathname)).toLowerCase();
  const programs = load();
  let program = programs[kind];
  try {
    if (again || !program || !fs.existsSync(program)) {
      program = await choose(win, kind);
      if (!program) return;
    }
    await run(program, url.href);
    if (programs[kind] !== program) fs.writeFileSync(file(), JSON.stringify({ ...load(), [kind]: program }, null, 2));
  } catch (e) {
    console.error(e.message);
    await dialog.showMessageBox(win, { type: "error", message: "프로그램을 실행하지 못했어요.", detail: "우클릭 메뉴의 ‘다른 앱으로 열기’에서 다른 프로그램을 고르세요." });
  }
}

module.exports = { open };

const $ = (id) => document.getElementById(id);
const dns = "https://login.tailscale.com/admin/dns";
// What is missing, and a button that helps: it opens a page, or connects.
const problems = {
  "not-installed": ["내 기기끼리 연결하려면 필요해요. 설치하고 로그인하면 자동으로 이어져요.", "설치하기", "https://tailscale.com/download"],
  "not-running": ["꺼져 있어요.", "켜기"],
  starting: ["연결하는 중이에요."],
  stopped: ["연결이 꺼져 있어요.", "연결하기"],
  "signed-out": ["로그인하지 않았어요.", "로그인하기"],
  unapproved: ["네트워크 관리자가 이 PC를 승인해야 해요.", "승인하러 가기", "https://login.tailscale.com/admin/machines"],
  tagged: ["태그가 붙은 기기예요. Tailscale에 개인 계정으로 다시 로그인하세요."],
  "no-dns": ["MagicDNS를 켜야 해요.", "켜러 가기", dns],
  "no-https": ["연결됐지만, HTTPS를 켜야 다른 기기에서 열 수 있어요.", "HTTPS 켜기", dns],
};
let folders = [];
let link = "";
let saving = false;

function draw() {
  $("folders").replaceChildren(
    ...folders.map((item) => {
      const li = document.createElement("li");
      const text = document.createElement("span");
      text.textContent = item;
      text.title = item;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "빼기";
      button.setAttribute("aria-label", `${item} 빼기`);
      button.addEventListener("click", () => {
        folders = folders.filter((f) => f !== item);
        draw();
      });
      li.append(text, button);
      return li;
    }),
  );
}

let connected = false;
let connecting = false;
let help = "";
function account(state) {
  connected = !state.problem;
  const problem = state.problem || (state.https ? "" : "no-https");
  if (!problem) connecting = false;
  const [text, button, page = ""] = problems[problem] ?? [`${state.owner} 계정으로 연결됨`];
  $("account").textContent = connecting && problem === "signed-out" ? "브라우저에서 로그인하면 자동으로 이어져요." : text;
  $("account").classList.toggle("problem", !!problem && problem !== "starting");
  $("connect").hidden = !button;
  if (button && $("connect").textContent !== button) $("connect").textContent = button;
  help = page;
  $("save").disabled = saving || !connected;
}

// Follows Tailscale being switched on, or to another account, while this is open.
async function follow() {
  try {
    account(await app.load());
  } catch {
    // Tried again below.
  }
  setTimeout(follow, 3000);
}

async function start() {
  const state = await app.load();
  $("name").value = state.name || "";
  folders = state.folders ?? [];
  $("login").checked = state.folders ? state.startAtLogin : true;
  account(state);
  draw();
  if (new URLSearchParams(location.search).get("problem") === "open-failed") {
    $("message").textContent = "파일 화면을 열지 못했어요. Tailscale 연결을 확인하고 다시 저장하세요.";
  }
  setTimeout(follow, 3000);
}

$("add-folder").addEventListener("click", async () => {
  folders = [...new Set([...folders, ...(await app.chooseFolders())])];
  draw();
});
$("connect").addEventListener("click", async () => {
  if (help) return app.openLink(help);
  $("message").textContent = "";
  connecting = true;
  $("account").textContent = "연결하는 중이에요.";
  try {
    await app.connect();
  } catch {
    if (!connected) $("message").textContent = "연결하지 못했어요. Tailscale 앱을 열어 확인해 주세요.";
  }
  connecting = false;
});
$("link").addEventListener("click", () => app.openLink(link));
app.onLink((url) => {
  link = url;
  $("link").hidden = false;
  $("message").textContent = "처음 한 번만 HTTPS를 켜야 해요. 버튼을 눌러 켜면 자동으로 이어져요.";
});

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (folders.length === 0) {
    $("message").textContent = "공유할 폴더를 하나 이상 추가하세요.";
    return;
  }
  saving = true;
  $("save").disabled = true;
  $("save").textContent = "저장하는 중…";
  $("message").textContent = "";
  try {
    await app.save({ name: $("name").value.trim(), folders, startAtLogin: $("login").checked });
  } catch {
    $("message").textContent = "저장하지 못했어요. 폴더가 그대로 있는지, Tailscale이 켜져 있는지 확인하세요.";
  }
  saving = false;
  $("save").disabled = !connected;
  $("save").textContent = "저장하고 열기";
});

start();

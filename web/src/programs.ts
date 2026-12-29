import { fileAddress, type Entry } from "./api";
import { isMedia, kindOf } from "./icons";
import type { Item } from "./Menu";
import { join, type Spot } from "./place";
import { toast } from "./Toast";

// Ways to open a file in a program of this device, which reads it from its address.
const agent = navigator.userAgent;
const inApp = agent.includes("Electron");
const android = agent.includes("Android");
// An iPad says it is a Mac.
const ios = /iPhone|iPad/.test(agent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function visit(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.click();
}

// The subtitles that belong to a video have its name.
function subtitles(name: string, entries: Entry[]): string | undefined {
  const base = name.slice(0, name.lastIndexOf(".") + 1).toLowerCase();
  return entries.find((e) => !e.dir && e.name.toLowerCase().startsWith(base) && /\.(srt|ass|ssa|smi|vtt)$/i.test(e.name))?.name;
}

export function waysToOpen(spot: Spot, name: string, entries: Entry[]): { open: Item[]; copy: Item } {
  const address = (n: string) => fileAddress(spot.url, spot.folder, join(spot.path, n));
  const url = address(name);
  const copy: Item = {
    label: "주소 복사",
    icon: "link",
    run: () => void navigator.clipboard.writeText(url).then(() => toast("주소를 복사했어요"), () => toast("주소를 복사하지 못했어요", true)),
  };
  const open: Item[] = [];
  if (inApp) {
    // The app catches these instead of opening a window.
    open.push(
      { label: "앱으로 열기", icon: "open", run: () => void window.open(url) },
      { label: "다른 앱으로 열기…", icon: "other", run: () => void window.open(url + "?choose=1") },
    );
  } else if (android && isMedia(name)) {
    const intent = `intent://${url.slice("https://".length)}#Intent;scheme=https;action=android.intent.action.VIEW;type=${kindOf(name)}/*;end`;
    open.push({ label: "앱으로 열기", icon: "open", run: () => visit(intent) });
  } else if (ios && isMedia(name)) {
    open.push({ label: "VLC로 열기", icon: "open", run: () => visit(`vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url)}`) });
    if (kindOf(name) === "video") {
      const sub = subtitles(name, entries);
      const more = sub ? `&sub=${encodeURIComponent(address(sub))}` : "";
      open.push({ label: "Infuse로 열기", icon: "other", run: () => visit(`infuse://x-callback-url/play?url=${encodeURIComponent(url)}${more}`) });
    }
  }
  return { open, copy };
}

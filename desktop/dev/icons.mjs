// Draws every icon of the app: node dev/icons.mjs
import path from "node:path";
import { chromium } from "playwright-core";

const [dark, olive, cream, clay] = ["#222224", "#cbd39a", "#efeee8", "#d98a63"];
const defs = `<defs>
  <linearGradient id="b" x2="0" y2="1"><stop stop-color="#343437"/><stop offset="1" stop-color="#1a1a1c"/></linearGradient>
  <linearGradient id="f" x2="0" y2="1"><stop stop-color="#dbe2b0"/><stop offset="1" stop-color="#b9c284"/></linearGradient></defs>`;
const tape = `<path d="M14 26a5 5 0 0 1 5-5h14l6 6h22a5 5 0 0 1 5 5v24a5 5 0 0 1-5 5H19a5 5 0 0 1-5-5z" fill="url(#f)"/>
  <rect x="22" y="36" width="36" height="15" rx="7.5" fill="${dark}"/>
  <circle cx="30" cy="43.500" r="3.800" fill="${cream}"/><circle cx="50" cy="43.500" r="3.800" fill="${cream}"/>
  <rect x="22" y="55" width="12" height="2.500" rx="1.200" fill="${clay}"/>`;
// At the size of a tray only a folder with two reels can be told apart.
const small = (color) => `<path fill-rule="evenodd" fill="${color}" d="M4 20a9 9 0 0 1 9-9h19l8 8h27a9 9 0 0 1 9 9v32a9 9 0 0 1-9 9H13a9 9 0 0 1-9-9zM26 35a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM54 35a9 9 0 1 0 0 18a9 9 0 1 0 0-18z"/>`;
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" width="100%" height="100%" style="display:block">${defs}${body}</svg>`;

const root = path.resolve(import.meta.dirname, "../..");
const icons = [
  ["desktop/icon.png", 512, svg(`<rect x="3" y="3" width="74" height="74" rx="18" fill="url(#b)"/><rect x="3.500" y="3.500" width="73" height="73" rx="17.500" fill="none" stroke="#fff" stroke-opacity=".12"/>${tape}`)],
  // Phones cut their own shape out of this one.
  ["web/public/icon.png", 512, svg(`<rect width="80" height="80" fill="url(#b)"/><g transform="translate(6 6) scale(.85)">${tape}</g>`)],
  ["desktop/tray.png", 64, svg(small(olive))],
  ["desktop/trayTemplate.png", 18, svg(small("#000"))],
  ["desktop/trayTemplate@2x.png", 36, svg(small("#000"))],
];
const browser = await chromium.launch({ headless: true, channel: process.platform === "win32" ? "msedge" : "chrome" });
for (const [file, size, body] of icons) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>*{margin:0}</style>${body}`);
  await page.screenshot({ path: path.join(root, file), omitBackground: true });
  await page.close();
}
await browser.close();

// A mouse selects first, like a file window does. A finger opens at once, and selects by holding.
export const hasMouse = matchMedia("(hover: hover) and (pointer: fine)");

const isField = (e: Element | null) =>
  e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && !["checkbox", "range", "file"].includes(e.type));

let typing = false;
// wasTyping tells whether the last touch found the keyboard open. That touch only closes the keyboard.
export const wasTyping = () => typing && !hasMouse.matches;

const hideKeyboard = () => {
  if (isField(document.activeElement)) (document.activeElement as HTMLElement).blur();
};

// The keyboard of a phone goes away with a touch anywhere else, and with scrolling.
document.addEventListener("pointerdown", (e) => {
  typing = isField(document.activeElement);
  // Hiding it moves the page, so what is being pressed gets its click first.
  if (wasTyping() && !(e.target as Element).closest("input, textarea, label, button, a")) hideKeyboard();
}, true);
document.addEventListener("click", (e) => {
  if (wasTyping() && !isField(e.target as Element) && !(e.target as Element).closest("label")) hideKeyboard();
});
document.addEventListener("touchmove", (e) => {
  if (!hasMouse.matches && !isField(e.target as Element)) hideKeyboard();
}, { passive: true });

// iPhones lay the keyboard over the page. What sits at the bottom moves up by this much.
const view = window.visualViewport;
const measure = () => {
  const covered = view ? Math.max(0, innerHeight - view.height - view.offsetTop) : 0;
  document.documentElement.style.setProperty("--keyboard", `${Math.round(covered)}px`);
};
view?.addEventListener("resize", measure);
view?.addEventListener("scroll", measure);

// Going back closes what is open before it leaves the folder. Android does this
// by itself. Elsewhere on phones, each open layer gets a step in the history.
const steps = () => !hasMouse.matches && !("CloseWatcher" in window);
const layers: { close: () => void }[] = [];
let depth = 0; // steps that are in the history now
let removing = 0; // steps that the browser is taking out, which it does later
let giveUp = 0;
let waiting: (() => void)[] = [];

// sync makes the steps match the layers. A menu that closes for a question
// leaves its step to it, because this runs after both.
function sync() {
  if (removing) return;
  for (; depth < layers.length; depth++) history.pushState({ layer: true }, "");
  if (depth > layers.length) {
    removing = depth - layers.length;
    history.go(-removing);
    clearTimeout(giveUp);
    giveUp = window.setTimeout(removed, 500); // in case the browser refuses
    return;
  }
  waiting.forEach((done) => done());
  waiting = [];
}

function removed() {
  clearTimeout(giveUp);
  if (!removing) return;
  depth -= removing;
  removing = 0;
  sync();
}

export function enterLayer(close: () => void): () => void {
  if (!steps()) return () => {};
  const layer = { close };
  layers.push(layer);
  sync(); // at once, as someone may go back right away
  return () => {
    const i = layers.indexOf(layer);
    if (i < 0) return; // closed by going back
    layers.splice(i, 1);
    setTimeout(sync);
  };
}

addEventListener("popstate", () => {
  if (removing) return removed();
  if (depth === 0) return;
  depth--;
  layers.pop()?.close();
});

// visit goes to another folder, once the steps of closed layers are gone.
export async function visit(hash: string) {
  if (steps()) {
    await new Promise((done) => setTimeout(done));
    await new Promise<void>((done) => { waiting.push(done); sync(); });
  }
  location.hash = hash;
}

import { createStore, remembered } from "./store";

// The picture behind the page stays on this device.
export const picture = createStore<{ url: string; width: number; height: number } | null>(null);
// x and y say which part shows, in percent. The rest is cut off, never squeezed.
export const look = remembered("look", { x: 50, y: 50, dim: 30 });

const longest = 3840;

function files<T>(use: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((done, fail) => {
    const open = indexedDB.open("files-manager", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("files");
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const t = db.transaction("files", "readwrite");
      const r = use(t.objectStore("files"));
      t.oncomplete = () => { db.close(); done(r.result); };
      t.onerror = t.onabort = () => { db.close(); fail(t.error); };
    };
  });
}

async function show(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error("이미지를 열지 못했어요. 다른 파일을 골라 주세요.");
  }
  const old = picture.get();
  picture.set({ url, width: img.naturalWidth, height: img.naturalHeight });
  if (old) URL.revokeObjectURL(old.url);
  return img;
}

export async function setPicture(file: File) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("PNG, JPG, WebP 이미지를 골라 주세요.");
  let kept: Blob = file;
  const img = await show(file);
  look.set({ ...look.get(), x: 50, y: 50 });
  const scale = longest / Math.max(img.naturalWidth, img.naturalHeight);
  if (scale < 1) {
    // Photos of phones are far larger than any screen.
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    kept = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b ?? file), "image/jpeg", 0.9));
    await show(kept);
  }
  try {
    await files((s) => s.put(kept, "background"));
  } catch {
    throw new Error("배경을 저장하지 못했어요. 이 기기의 저장 공간을 확인하세요.");
  }
}

export async function removePicture() {
  // It goes first, or it would come back if the page closed right now.
  await files((s) => s.delete("background")).catch(() => {});
  const old = picture.get();
  picture.set(null);
  if (old) URL.revokeObjectURL(old.url);
}

void files<Blob | undefined>((s) => s.get("background")).then((b) => b && show(b)).catch(() => {});

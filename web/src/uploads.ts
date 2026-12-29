import { useSyncExternalStore } from "react";
import { ApiError, dropUpload, newFolder, sendUpload, startUpload, type Exists } from "./api";
import type { Spot } from "./place";

// A file from this device, or an empty folder, and the path it gets.
export type Local = { path: string; file: File | null };

export type Upload = {
  id: number;
  name: string;
  count: number;
  url: string; // of the computer that gets the files
  state: "running" | "waiting" | "done" | "failed";
  error?: string;
  bytes: number;
  total: number;
};

type Work = { spot: Spot; files: Local[]; exists: Exists; abort: AbortController };

const parallel = 3;
const work = new Map<number, Work>();
const listeners = new Set<() => void>();
let uploads: readonly Upload[] = [];
let lastId = 0;

function set(id: number, change: Partial<Upload>) {
  uploads = uploads.map((u) => (u.id === id ? { ...u, ...change } : u));
  listeners.forEach((l) => l());
}

export const useUploads = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => uploads,
  );

export function startUploads(spot: Spot, files: Local[], exists: Exists) {
  const id = ++lastId;
  work.set(id, { spot, files, exists, abort: new AbortController() });
  const tops = new Set(files.map((f) => f.path.split("/")[0]));
  uploads = [...uploads, { id, name: [...tops][0], count: tops.size, url: spot.url, state: "running", bytes: 0, total: 0 }];
  void run(id);
}

export function retryUpload(id: number) {
  void run(id);
}

// removeUpload cancels an upload, or clears a finished one.
export function removeUpload(id: number) {
  work.get(id)?.abort.abort();
  work.delete(id);
  uploads = uploads.filter((u) => u.id !== id);
  listeners.forEach((l) => l());
}

async function run(id: number) {
  const { spot, files, exists, abort } = work.get(id)!;
  const { signal } = abort;
  const sent = new Map<Local, number>();
  const count = (f: Local, n: number) => {
    sent.set(f, n);
    set(id, { bytes: [...sent.values()].reduce((a, b) => a + b, 0), state: "running" });
  };
  set(id, { state: "running", error: undefined, bytes: 0, total: files.reduce((n, f) => n + (f.file?.size ?? 0), 0) });

  let error = "";
  const left: Local[] = [];
  const queue = [...files];
  const worker = async () => {
    for (let f = queue.shift(); f && !signal.aborted; f = queue.shift()) {
      try {
        await one(spot, f, exists, signal, (n) => count(f, n), () => set(id, { state: "waiting" }));
        count(f, f.file?.size ?? 0);
      } catch (e) {
        error ||= (e as Error).message;
        left.push(f);
      }
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  if (signal.aborted) return;
  if (left.length > 0) {
    work.get(id)!.files = left; // a retry only sends these
    set(id, { state: "failed", error });
    return;
  }
  set(id, { state: "done" });
  setTimeout(() => removeUpload(id), 5_000);
}

async function one(spot: Spot, f: Local, exists: Exists, signal: AbortSignal, onSent: (n: number) => void, onWait: () => void) {
  const path = spot.path ? `${spot.path}/${f.path}` : f.path;
  const { file } = f;
  for (let wait = 2_000; ; wait = Math.min(wait * 2, 30_000)) {
    try {
      if (!file) {
        await newFolder(spot.url, spot.folder, path).catch((e) => {
          if (!(e instanceof ApiError && e.status === 409)) throw e;
        });
        return;
      }
      const { offset, skipped } = await startUpload(spot.url, spot.folder, path, file, exists);
      if (skipped) return;
      onSent(offset);
      if (offset > 0) wait = 2_000; // it got further than before
      await sendUpload(spot.url, spot.folder, path, file, exists, offset, onSent, signal);
      return;
    } catch (e) {
      if (signal.aborted) {
        if (file) await dropUpload(spot.url, spot.folder, path, file).catch(() => {});
        return;
      }
      // 412: an earlier attempt was still being written.
      if (e instanceof ApiError && e.status !== 412 && e.status < 502) throw e;
      if (file) {
        await file.slice(0, 1).arrayBuffer().catch(() => {
          throw new Error("이 기기에서 파일을 읽을 수 없어요.");
        });
      }
    }
    onWait();
    await new Promise((done) => setTimeout(done, wait));
  }
}

// readDrop lists dropped files, with everything in dropped folders. The list
// of items is gone after the event, so it is read before anything else.
export function readDrop(data: DataTransfer): Promise<Local[]> {
  const entries: FileSystemEntry[] = [];
  const out: Local[] = [];
  for (const item of data.items) {
    const entry = item.webkitGetAsEntry();
    const file = item.getAsFile();
    if (entry) entries.push(entry);
    else if (file) out.push({ path: file.name, file });
  }
  const walk = async (e: FileSystemEntry, dir: string): Promise<void> => {
    const path = dir + e.name;
    if (e.isFile) {
      out.push({ path, file: await new Promise<File>((ok, no) => (e as FileSystemFileEntry).file(ok, no)) });
      return;
    }
    const reader = (e as FileSystemDirectoryEntry).createReader();
    let empty = true;
    // It hands out a hundred at a time.
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (some.length === 0) break;
      empty = false;
      for (const s of some) await walk(s, path + "/");
    }
    if (empty) out.push({ path, file: null });
  };
  return Promise.all(entries.map((e) => walk(e, ""))).then(() => out);
}

addEventListener("beforeunload", (e) => {
  if (uploads.some((u) => u.state === "running" || u.state === "waiting")) e.preventDefault();
});

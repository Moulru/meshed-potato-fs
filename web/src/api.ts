export type Folder = { id: string; name: string; path: string };
export type Entry = { name: string; dir: boolean; size: number; modified: string };
export type Member = { host: string; url: string; os: string; online: boolean };
// Programs before 0.4.0 don't tell the owner, the Tailscale account.
export type Node = { name: string; os: string; folders: Folder[]; owner?: string };
// The one address that opens whichever computer is on. Tailscale asks the owner
// once to approve it, with link.
export type Address = {
  state: "off" | "starting" | "asking" | "on";
  url: string;
  link: string;
  problem: "" | "failed" | "other-account";
};
// A copy that a computer makes to itself. It goes on without this page.
export type Job = {
  id: string;
  from: string;
  name: string;
  count: number;
  move: boolean;
  state: "running" | "waiting" | "done" | "failed";
  error?: string;
  failed: number;
  bytes: number;
  total: number;
};
// What to do with files that are there already. "" fails.
export type Exists = "" | "replace" | "skip";
export type JobRequest = {
  from: string;
  fromFolder: string;
  items: { path: string; to: string }[];
  folder: string;
  exists: Exists;
  move: boolean;
};

export class ApiError extends Error {
  constructor(readonly status: number) {
    super(
      status === 400 ? "쓸 수 없는 이름이거나, 폴더를 자기 안으로 옮기려고 했어요."
      : status === 403 ? "접근 권한이 없어요. 그 PC에서 이 폴더를 쓸 수 있는지 확인하세요."
      : status === 404 ? "찾을 수 없어요. 이름이 바뀌었거나 삭제됐을 수 있어요."
      : status === 409 ? "같은 이름이 이미 있어요."
      : status === 423 ? "그 PC의 다른 프로그램이 파일을 쓰고 있어요."
      : status === 507 ? "그 PC의 저장 공간이 부족해요."
      : "문제가 생겼어요. 잠시 후 다시 시도하세요.",
    );
  }
}

export const messageOf = (e: unknown) =>
  e instanceof ApiError ? e.message : "PC와 연결이 끊겼어요. 잠시 후 다시 시도하세요.";

// base is the address of the computer to ask. Tailscale identifies this device
// to it, so there is nothing to sign in with.
async function ask(base: string, path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(base + path, init);
  if (!res.ok) throw new ApiError(res.status);
  return res;
}

const query = (folder: string, path: string, more: Record<string, string> = {}) =>
  new URLSearchParams({ folder, path, ...more }).toString();

export const startAddress = (base: string) => ask(base, "/api/address", { method: "POST" });
export const getList = async (base: string, folder: string, path: string, signal?: AbortSignal): Promise<Entry[]> =>
  (await ask(base, `/api/list?${query(folder, path)}`, { signal })).json();
export const fileUrl = (base: string, folder: string, path: string) => `${base}/api/file?${query(folder, path)}`;
// fileAddress is what other programs open. It ends with the name of the file, which tells them its kind.
export const fileAddress = (base: string, folder: string, path: string) =>
  `${base}/files/${folder}/${path.split("/").map(encodeURIComponent).join("/")}`;
export const newFolder = (base: string, folder: string, path: string) =>
  ask(base, `/api/folder?${query(folder, path)}`, { method: "POST" });
export const move = (base: string, folder: string, path: string, to: string) =>
  ask(base, `/api/move?${query(folder, path, { to })}`, { method: "POST" });
export const remove = (base: string, folder: string, path: string) =>
  ask(fileUrl(base, folder, path), "", { method: "DELETE" });

export const startJob = (base: string, job: JobRequest) =>
  ask(base, "/api/jobs", { method: "POST", body: JSON.stringify(job) });
export const retryJob = (base: string, id: string) => ask(base, `/api/jobs/${id}/retry`, { method: "POST" });
export const removeJob = (base: string, id: string) => ask(base, `/api/jobs/${id}`, { method: "DELETE" });

const uploadUrl = (base: string, folder: string, path: string, file: File, more: Record<string, string>) =>
  `${base}/api/upload?${query(folder, path, { size: String(file.size), modified: String(file.lastModified), ...more })}`;

// startUpload tells how much of the file an earlier attempt left there.
export const startUpload = async (
  base: string, folder: string, path: string, file: File, exists: Exists,
): Promise<{ offset: number; skipped: boolean }> =>
  (await ask(uploadUrl(base, folder, path, file, { exists }), "", { method: "POST", signal: AbortSignal.timeout(15_000) })).json();
export const dropUpload = (base: string, folder: string, path: string, file: File) =>
  ask(uploadUrl(base, folder, path, file, { exists: "replace" }), "", { method: "DELETE" });

// Only XMLHttpRequest tells how much was sent.
export function sendUpload(
  base: string, folder: string, path: string, file: File, exists: Exists, offset: number,
  onSent: (bytes: number) => void, signal: AbortSignal,
): Promise<void> {
  return new Promise((done, fail) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl(base, folder, path, file, { exists, offset: String(offset) }));
    xhr.upload.onprogress = (e) => onSent(offset + e.loaded);
    xhr.onload = () => (xhr.status < 300 ? done() : fail(new ApiError(xhr.status)));
    xhr.onerror = xhr.onabort = () => fail(new Error("connection lost"));
    signal.addEventListener("abort", () => xhr.abort());
    if (signal.aborted) return fail(new Error("cancelled"));
    xhr.send(file.slice(offset));
  });
}

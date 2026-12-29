import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, getList, messageOf, move, newFolder, remove, startJob, type Entry, type Exists } from "./api";
import { bridge } from "./bridge";
import { useDevices } from "./devices";
import { useDialog } from "./Dialog";
import { dropTarget } from "./drag";
import { Files, type Actions } from "./Files";
import { Icon } from "./icons";
import { hasMouse, visit } from "./input";
import { anchorOf, type Anchor } from "./Layer";
import { Menu, type Item } from "./Menu";
import { Notice } from "./Notice";
import { hashOf, join, Names, readPlace, samePlace, type Picked, type Place, type Spot } from "./place";
import { Settings } from "./Settings";
import { clearToast, Toast, toast } from "./Toast";
import { Transfers } from "./Transfers";
import { startUploads, useUploads, type Local } from "./uploads";

type Listing = { entries: Entry[] } | { error: string };

// Where a computer without a trash of its own keeps deleted files.
const ownTrash = "휴지통 (Meshed Potato FS)";
const ownTrashes = [ownTrash, "휴지통 (Files Manager)"]; // the second up to 0.4.0

export function Browser() {
  const { devices, state, address, owner } = useDevices();
  const uploads = useUploads();
  const { ask, dialog } = useDialog();
  const [place, setPlace] = useState(readPlace);
  // Folders opened before show at once, while a fresh copy loads.
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [reload, setReload] = useState(0);
  const [clip, setClip] = useState<(Picked & { move: boolean }) | null>(null);
  const [search, setSearch] = useState<string | null>(null);
  const [adding, setAdding] = useState<Anchor | null>(null);
  const [settings, setSettings] = useState(false);

  useEffect(() => {
    // Other programs change files too, so a look at the page brings the list up to date.
    let last = 0;
    const refresh = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 2_000) return;
      last = Date.now();
      setReload((n) => n + 1);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F5" && bridge) refresh();
      else if ((e.ctrlKey || e.metaKey) && e.code === "KeyF" && !document.querySelector("dialog") && readPlace()) {
        e.preventDefault();
        setSearch((s) => s ?? "");
      }
    };
    addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    document.addEventListener("keydown", onKey);
    return () => {
      removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    const onHash = () => {
      setPlace(readPlace());
      setSearch(null);
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const device = devices.find((d) => d.host === place?.device);
  const folder = device?.folders.find((f) => f.id === place?.folder);
  const url = device?.status === "on" ? device.url : null;
  const spot = useMemo(() => (place && url ? { ...place, url } : null), [place, url]);

  // Shows files as soon as they have arrived.
  const finished = [...uploads.map((u) => ({ ...u, id: String(u.id) })), ...devices.flatMap((d) => d.jobs)]
    .filter((t) => t.state === "done" || t.state === "failed").map((t) => t.id).join();

  useEffect(() => {
    if (!spot) return;
    const abort = new AbortController();
    const save = (l: Listing) => setListings((all) => ({ ...all, [hashOf(spot)]: l }));
    getList(spot.url, spot.folder, spot.path, abort.signal).then(
      (entries) => save({ entries }),
      (e) => {
        if (!abort.signal.aborted) {
          save({ error: e instanceof ApiError ? e.message : "PC와 연결이 끊겼어요. 새로고침해 보세요." });
        }
      },
    );
    return () => abort.abort();
  }, [spot, reload, finished]);

  const attempt = useCallback(async (f: () => Promise<void>) => {
    clearToast();
    try {
      await f();
    } catch (e) {
      toast(messageOf(e), true);
    }
    setReload((n) => n + 1);
  }, []);

  // settle asks what to do with names that are taken at the destination.
  const settle = useCallback(async (names: string[], taken: Names) => {
    const both = () => ({ exists: "" as Exists, to: names.map((n) => taken.free(n)) });
    const same = names.filter(taken.has);
    if (same.length === 0) return both();
    const answer = await ask({
      title: same.length === 1 ? `‘${same[0]}’이(가) 이미 있어요` : `같은 이름이 ${same.length}개 있어요`,
      text: "바꾸면 원래 있던 파일은 되돌릴 수 없어요. 폴더는 내용을 합쳐요.",
      choices: [
        { label: "둘 다 유지", value: "both" },
        { label: "건너뛰기", value: "skip" },
        { label: "바꾸기", value: "replace", danger: true },
      ],
    });
    if (!answer) return null;
    return answer.value === "both" ? both() : { exists: answer.value as Exists, to: names };
  }, [ask]);

  const transfer = useCallback((from: Picked, to: Spot, moving: boolean) => attempt(async () => {
    const here = samePlace(from.spot, to);
    if (here && moving) return;
    const taken = new Names((await getList(to.url, to.folder, to.path)).map((e) => e.name));
    // A copy next to the original always gets a new name.
    const plan = here ? { exists: "" as Exists, to: from.names.map((n) => taken.free(n)) } : await settle(from.names, taken);
    if (!plan) return;
    const items = from.names.map((n, i) => ({ path: join(from.spot.path, n), to: join(to.path, plan.to[i]) }));
    if (moving && plan.exists === "" && from.spot.url === to.url && from.spot.folder === to.folder) {
      for (const it of items) await move(to.url, to.folder, it.path, it.to);
      return;
    }
    await startJob(to.url, {
      from: from.spot.url, fromFolder: from.spot.folder, items, folder: to.folder, exists: plan.exists, move: moving,
    });
  }), [attempt, settle]);

  const upload = useCallback((files: Local[] | Promise<Local[]>, to: Spot) => attempt(async () => {
    const list = await files;
    if (list.length === 0) return;
    const tops = [...new Set(list.map((f) => f.path.split("/")[0]))];
    const plan = await settle(tops, new Names((await getList(to.url, to.folder, to.path)).map((e) => e.name)));
    if (!plan) return;
    const renamed = new Map(tops.map((t, i) => [t, plan.to[i]]));
    startUploads(to, list.map((f) => {
      const [top, ...rest] = f.path.split("/");
      return { ...f, path: [renamed.get(top), ...rest].join("/") };
    }), plan.exists);
  }), [attempt, settle]);

  const drop = useMemo(() => ({ transfer, upload }), [transfer, upload]);

  const actions = useMemo<Actions>(() => ({
    drop,
    copy: (picked, moving) => {
      setClip({ ...picked, move: moving });
      toast(`${picked.names.length.toLocaleString("ko")}개를 ${moving ? "잘라냈어요" : "복사했어요"}. 놓을 폴더에서 붙여넣으세요.`);
      // Files copied in another program before this must not be pasted instead.
      void navigator.clipboard?.writeText(picked.names.join("\n")).catch(() => {});
    },
    rename: async ({ spot, names: [name] }) => {
      const answer = await ask({ title: "이름 바꾸기", input: name, choices: [{ label: "바꾸기", value: "ok" }] });
      if (!answer || answer.input === name) return;
      if (/[/\\]/.test(answer.input)) return toast("이름에 / 와 \\ 는 쓸 수 없어요.", true);
      await attempt(async () => { await move(spot.url, spot.folder, join(spot.path, name), join(spot.path, answer.input)); });
    },
    remove: async ({ spot, names }, device) => {
      const forGood = [spot.path, ...names].some((p) => ownTrashes.includes(p.split("/")[0]));
      const where = device.os === "linux" ? `그 폴더의 ‘${ownTrash}’` : `${device.name}의 휴지통`;
      const answer = await ask({
        title: names.length === 1 ? `‘${names[0]}’을(를) 삭제할까요?` : `${names.length.toLocaleString("ko")}개를 삭제할까요?`,
        text: forGood ? "휴지통에서 지우면 되돌릴 수 없어요." : `${where}으로 옮겨요.`,
        choices: [{ label: "삭제", value: "ok", danger: true }],
      });
      if (!answer) return;
      await attempt(async () => {
        for (const n of names) await remove(spot.url, spot.folder, join(spot.path, n));
      });
    },
  }), [ask, attempt, drop]);

  async function createFolder(at: Spot) {
    const answer = await ask({ title: "새 폴더", input: "새 폴더", choices: [{ label: "만들기", value: "ok" }] });
    if (!answer) return;
    if (/[/\\]/.test(answer.input)) return toast("이름에 / 와 \\ 는 쓸 수 없어요.", true);
    await attempt(async () => { await newFolder(at.url, at.folder, join(at.path, answer.input)); });
  }

  const paste = useCallback(() => {
    if (!clip || !spot) return;
    void transfer(clip, spot, clip.move);
    if (clip.move) setClip(null);
  }, [clip, spot, transfer]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (!spot || (e.target as Element).closest?.("input, dialog")) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length > 0) void upload(files.map((file) => ({ path: file.name, file })), spot);
      else paste();
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [spot, paste, upload]);

  const go = useCallback((p: Place) => void visit(hashOf(p)), []);
  const files = useRef<HTMLInputElement>(null);
  const openAdd = useCallback((at: Anchor) => setAdding(at), []);
  const addItems: Item[] = spot ? [
    ...(clip ? [{ label: clip.move ? "여기로 이동" : "붙여넣기", icon: "paste" as const, run: paste }] : []),
    { label: "파일 올리기", icon: "upload", group: 1, run: () => files.current!.click() },
    { label: "새 폴더", icon: "folder", group: 1, run: () => void createFolder(spot) },
  ] : [];
  const current = place ? listings[hashOf(place)] : undefined;

  return (
    <div className={place ? "app open" : "app"}>
      <nav className="panel" aria-label="PC와 폴더">
        <div className="scroll">
          {devices.map((d) => (
            <section key={d.host} className={d.status}>
              <h2>
                <span className="dot" aria-hidden />
                <span>{d.name}</span>
                {state === "loading" ? <small>확인 중</small> : d.status !== "on" && <small>{d.status === "stopped" ? "프로그램 꺼짐" : "꺼짐"}</small>}
              </h2>
              {d.folders.map((f) => {
                const top = { device: d.host, folder: f.id, path: "", url: d.url };
                return (
                  <a
                    key={f.id}
                    href={hashOf(top)}
                    title={hasMouse.matches ? f.path : undefined}
                    aria-current={place?.device === d.host && place.folder === f.id ? "page" : undefined}
                    draggable={false}
                    {...(d.status === "on" && dropTarget(top, drop, () => go(top)))}
                  >
                    <Icon name="folder" className="folder" />
                    <span>{f.name}</span>
                  </a>
                );
              })}
            </section>
          ))}
          {state === "lost" && (
            <p role="alert" className="lost">켜져 있는 PC를 찾지 못했어요. 이 기기의 Tailscale이 연결돼 있는지 확인하세요.</p>
          )}
          {state === "lost" && bridge && <button className="quiet" onClick={bridge.openSetup}>Tailscale 확인</button>}
        </div>
        <button className="to-settings" onClick={() => setSettings(true)}><Icon name="settings" />설정</button>
      </nav>

      <main {...(spot && dropTarget(spot, drop))}>
        {!place ? (
          <div className="panel files"><Notice title="폴더를 선택하세요" text="켜져 있는 PC의 폴더를 고르면 파일이 보여요." /></div>
        ) : state === "loading" && !url ? (
          <div className="panel files"><Loading text="PC를 찾는 중" /></div>
        ) : !device || !folder ? (
          <div className="panel files">
            <Notice title="더 이상 공유하지 않는 폴더예요" text="다른 폴더를 고르세요.">
              <a className="button quiet back-link" href="#">PC 목록</a>
            </Notice>
          </div>
        ) : (
          <>
            <header className="panel">
              <a className="back" aria-label="뒤로" href={place.path ? hashOf({ ...place, path: place.path.split("/").slice(0, -1).join("/") }) : "#"}>
                <Icon name="back" />
              </a>
              {search === null || !spot ? (
                <Crumbs device={device.name} root={folder.name} place={place} />
              ) : (
                <Search value={search} onChange={setSearch} onClose={() => setSearch(null)} />
              )}
              {spot && (
                <div className="tools">
                  {search === null && <button className="only" aria-label="찾기" onClick={() => setSearch("")}><Icon name="search" /></button>}
                  {clip && (
                    <span className="clip">
                      <button className="quiet" onClick={paste}>
                        <Icon name="paste" />
                        <span>{clip.move ? "여기로 이동" : "붙여넣기"}</span> {clip.names.length.toLocaleString("ko")}
                      </button>
                      <button className="only" aria-label="붙여넣기 취소" onClick={() => setClip(null)}><Icon name="close" /></button>
                    </span>
                  )}
                  <button className="primary" aria-haspopup="menu" onClick={(e) => setAdding(anchorOf(e.currentTarget))}><Icon name="add" /><span>추가</span></button>
                </div>
              )}
            </header>
            {!spot ? (
              <div className="panel files">
                {device.status === "stopped" ? (
                  <Notice title={`${device.name}: 프로그램이 꺼져 있어요`} text="PC는 켜져 있어요. 그 PC에서 Meshed Potato FS를 실행하면 자동으로 열려요." />
                ) : (
                  <Notice title={`${device.name}: 꺼져 있어요`} text="PC가 켜지고 Tailscale에 연결되면 자동으로 열려요." />
                )}
              </div>
            ) : !current ? (
              <div className="panel files"><Loading text="불러오는 중" /></div>
            ) : "error" in current ? (
              <div className="panel files">
                <Notice title="폴더를 열지 못했어요" text={current.error}>
                  <button className="quiet" onClick={() => setReload((n) => n + 1)}>다시 시도</button>
                </Notice>
              </div>
            ) : (
              <Files
                key={hashOf(place)}
                spot={spot}
                os={device.os}
                name={device.name}
                entries={current.entries}
                filter={search ?? ""}
                actions={actions}
                onEmptyMenu={openAdd}
              />
            )}
          </>
        )}
      </main>
      <Transfers devices={devices} />
      <input
        ref={files}
        type="file"
        multiple
        hidden
        aria-label="올릴 파일"
        onChange={(e) => {
          if (spot) void upload([...e.target.files!].map((file) => ({ path: file.name, file })), spot);
          e.target.value = ""; // the same file can be picked again
        }}
      />
      {adding && addItems.length > 0 && <Menu label="추가" anchor={adding} items={addItems} onClose={() => setAdding(null)} />}
      {settings && <Settings devices={devices} address={address} state={state} owner={owner} onClose={() => setSettings(false)} />}
      {dialog}
      <Toast />
    </div>
  );
}

const Loading = ({ text }: { text: string }) => (
  <div className="loading" role="status" aria-label={text}>{[62, 44, 71, 38, 55].map((w) => <span key={w} style={{ width: `${w}%` }} />)}</div>
);

// On a phone the keyboard waits until the field itself is touched.
function Search({ value, onChange, onClose }: { value: string; onChange: (text: string) => void; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (hasMouse.matches) input.current!.focus(); }, []);
  return (
    <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); input.current!.blur(); }}>
      <Icon name="search" />
      <input
        ref={input}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
        onBlur={() => value === "" && onClose()}
        placeholder="이 폴더에서 찾기"
        aria-label="이 폴더에서 찾기"
        enterKeyHint="search"
        autoComplete="off"
      />
      <button type="button" className="only" aria-label="찾기 닫기" onClick={onClose}><Icon name="close" /></button>
    </form>
  );
}

function Crumbs({ device, root, place }: { device: string; root: string; place: Place }) {
  const parts = place.path ? place.path.split("/") : [];
  return (
    <ol className="crumbs" aria-label="현재 위치">
      <li className="on-device">{device}</li>
      {[root, ...parts].map((name, i) => (
        <li key={i}>
          {i === parts.length ? (
            <h1 aria-current="location" title={name}>{name}</h1>
          ) : (
            <a href={hashOf({ ...place, path: parts.slice(0, i).join("/") })}>{name}</a>
          )}
        </li>
      ))}
    </ol>
  );
}

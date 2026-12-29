import { memo, useEffect, useMemo, useRef, useState } from "react";
import { fileUrl, type Entry } from "./api";
import { dropTarget, startDrag, type Drop } from "./drag";
import { dateTime, size } from "./format";
import { Icon, kindOf } from "./icons";
import { hasMouse, visit, wasTyping } from "./input";
import { anchorAt, anchorOf, type Anchor } from "./Layer";
import { Menu, type Item } from "./Menu";
import { Notice } from "./Notice";
import { hashOf, join, type Picked, type Spot } from "./place";
import { waysToOpen } from "./programs";
import { showHidden } from "./store";
import { toast } from "./Toast";

type SortKey = "name" | "size" | "modified";

export type Actions = {
  drop: Drop;
  copy: (picked: Picked, move: boolean) => void;
  rename: (picked: Picked) => void;
  remove: (picked: Picked, device: { name: string; os: string }) => void;
};

const byName = new Intl.Collator("ko", { numeric: true });
const holdFor = 450;
const plain = { shiftKey: false, ctrlKey: false, metaKey: false };

type Props = {
  spot: Spot;
  os: string;
  name: string;
  entries: Entry[];
  filter: string;
  actions: Actions;
  onEmptyMenu: (at: Anchor) => void;
};

// Copying reports progress twice a second, which must not draw a long list again.
export const Files = memo(function Files({ spot, os, name: deviceName, entries, filter, actions, onEmptyMenu }: Props) {
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: "name", down: false });
  const hidden = showHidden.use();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<{ at: Anchor; names: string[]; more?: boolean } | null>(null);
  const anchor = useRef("");
  const table = useRef<HTMLTableElement>(null);
  const press = useRef({ timer: 0, x: 0, y: 0, held: false });

  const rows = useMemo(() => {
    const text = filter.normalize("NFC").toLowerCase();
    return entries
      .filter((e) => (hidden || !e.name.startsWith(".")) && e.name.normalize("NFC").toLowerCase().includes(text))
      .sort((a, b) => {
        if (a.dir !== b.dir) return a.dir ? -1 : 1;
        const names = byName.compare(a.name, b.name);
        const order =
          sort.key === "size" ? a.size - b.size || names
          : sort.key === "modified" ? Date.parse(a.modified) - Date.parse(b.modified) || names
          : names;
        return sort.down ? -order : order;
      });
  }, [entries, sort, filter, hidden]);
  const chosen = rows.filter((e) => selected.has(e.name));
  const bytes = chosen.reduce((n, f) => n + (f.dir ? 0 : f.size), 0);

  const urlOf = (e: Entry) => fileUrl(spot.url, spot.folder, join(spot.path, e.name));
  const go = (path: string) => void visit(hashOf({ ...spot, path }));
  const clear = () => setSelected(new Set());

  function toggle(name: string) {
    anchor.current = name;
    const next = new Set(selected);
    if (!next.delete(name)) next.add(name);
    setSelected(next);
  }

  function select(name: string, ev: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    if (ev.shiftKey && anchor.current) {
      const names = rows.map((r) => r.name);
      const [from, to] = [names.indexOf(anchor.current), names.indexOf(name)].sort((a, b) => a - b);
      setSelected(new Set(names.slice(Math.max(from, 0), to + 1)));
    } else if (ev.ctrlKey || ev.metaKey) {
      toggle(name);
    } else {
      anchor.current = name;
      setSelected(new Set([name]));
    }
  }

  async function download(list: Entry[]) {
    toast(list.length === 1 ? "다운로드를 시작했어요" : `${list.length.toLocaleString("ko")}개 다운로드를 시작했어요`);
    for (const e of list) {
      const a = document.createElement("a");
      a.href = urlOf(e);
      a.download = e.name;
      a.click();
      // Browsers drop downloads that start in the same moment.
      await new Promise((done) => setTimeout(done, 300));
    }
  }

  const open = (e: Entry) => {
    if (e.dir) go(join(spot.path, e.name));
    else void download([e]);
  };

  function drag(e: Entry, ev: React.DragEvent) {
    const names = selected.has(e.name) ? chosen.map((c) => c.name) : [e.name];
    if (!selected.has(e.name)) select(e.name, plain);
    startDrag(ev, { spot, names });
    // Chromium can only drag one file out to another program. A colon in the name would split the value.
    if (names.length === 1 && !e.dir) {
      ev.dataTransfer.setData("DownloadURL", `application/octet-stream:${e.name.replaceAll(":", "_")}:${urlOf(e)}&drag=1`);
    }
  }

  // choicesFor lists what can be done with some files, the most usual first.
  function choicesFor(names: string[]): Item[] {
    const list = rows.filter((e) => names.includes(e.name));
    if (list.length === 0) return [];
    const picked = { spot, names: list.map((e) => e.name) };
    const files = list.filter((e) => !e.dir);
    const one = list.length === 1 ? list[0] : null;
    const ways = one && !one.dir ? waysToOpen(spot, one.name, entries) : null;
    return [
      ...(one?.dir ? [{ label: "열기", icon: "open" as const, run: () => open(one) }] : []),
      ...(ways?.open ?? []),
      ...(files.length > 0 ? [{ label: "다운로드", icon: "download" as const, run: () => void download(files) }] : []),
      ...(ways ? [ways.copy] : []),
      { label: "복사", icon: "copy", group: 1, run: () => actions.copy(picked, false) },
      { label: "잘라내기", icon: "cut", group: 1, run: () => actions.copy(picked, true) },
      ...(one ? [{ label: "이름 바꾸기", icon: "rename" as const, group: 1, run: () => actions.rename(picked) }] : []),
      { label: "삭제", icon: "trash", group: 2, danger: true, run: () => actions.remove(picked, { name: deviceName, os }) },
    ];
  }
  const choices = choicesFor(chosen.map((e) => e.name));
  // The bar only has the two that are used most. The rest is one step away.
  const usual = [choices.find((c) => c.icon === "open"), choices.find((c) => c.icon === "download")].filter((c) => c !== undefined);

  // The keys of a file window.
  const keys = (e: KeyboardEvent) => {
    if ((e.target as Element).closest?.("input:not([type=checkbox]), dialog") || document.querySelector("dialog")) return;
    const mod = e.ctrlKey || e.metaKey;
    const run = (label: string) => {
      const c = choices.find((c) => c.label === label);
      if (!c) return;
      e.preventDefault();
      c.run();
    };
    if (mod && e.code === "KeyA") {
      e.preventDefault();
      setSelected(new Set(rows.map((r) => r.name)));
    } else if (mod && e.code === "KeyC") run("복사");
    else if (mod && e.code === "KeyX") run("잘라내기");
    else if (e.key === "Delete" || (e.metaKey && e.key === "Backspace")) run("삭제");
    else if (e.key === "F2") run("이름 바꾸기");
    else if (e.key === "Backspace" && spot.path) go(spot.path.split("/").slice(0, -1).join("/"));
    else if (e.key === "Escape") clear();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const links = [...(table.current?.querySelectorAll<HTMLElement>("tbody a") ?? [])];
      const i = links.indexOf(e.target as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1);
      if (links[i]) {
        e.preventDefault();
        links[i].focus();
        select(rows[i].name, e);
      }
    }
  };
  const latest = useRef(keys);
  useEffect(() => { latest.current = keys; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => latest.current(e);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Holding a finger on a file starts selecting. Scrolling is not holding.
  const letGo = () => clearTimeout(press.current.timer);
  const holding = (name: string) => ({
    onPointerDown: (ev: React.PointerEvent) => {
      letGo();
      press.current.held = false;
      if (hasMouse.matches || ev.pointerType === "mouse") return;
      press.current.x = ev.clientX;
      press.current.y = ev.clientY;
      press.current.timer = window.setTimeout(() => {
        press.current.held = true;
        navigator.vibrate?.(12);
        toggle(name);
      }, holdFor);
    },
    onPointerMove: (ev: React.PointerEvent) => {
      if (Math.hypot(ev.clientX - press.current.x, ev.clientY - press.current.y) > 10) letGo();
    },
    onPointerUp: letGo,
    onPointerCancel: letGo,
  });

  const head = (key: SortKey, label: string) => (
    <th className={key} aria-sort={sort.key === key ? (sort.down ? "descending" : "ascending") : undefined}>
      <button onClick={() => setSort({ key, down: sort.key === key && !sort.down })}>
        {label}
        {sort.key === key && <span aria-hidden>{sort.down ? "↓" : "↑"}</span>}
      </button>
    </th>
  );

  return (
    <>
      <div
        className="panel files"
        onContextMenu={(ev) => {
          if ((ev.target as Element).closest("tr, dialog")) return;
          ev.preventDefault();
          if (!hasMouse.matches) return;
          clear();
          onEmptyMenu(anchorAt(ev.clientX, ev.clientY));
        }}
        onClick={(ev) => {
          if (!wasTyping() && !(ev.target as Element).closest("tr")) clear();
        }}
      >
        {rows.length === 0 ? (
          <Notice
            title={entries.length === 0 ? "빈 폴더예요" : "보여줄 파일이 없어요"}
            text={
              entries.length > 0 ? (filter ? "다른 이름으로 찾아보세요." : "숨김 파일은 설정에서 표시할 수 있어요.")
              : hasMouse.matches ? "여기로 파일을 끌어다 놓거나 붙여넣을 수 있어요."
              : "위의 추가 버튼으로 파일을 올릴 수 있어요."
            }
          />
        ) : (
          <table ref={table} className={selected.size > 0 ? "scroll selecting" : "scroll"}>
            <thead>
              <tr>
                {head("name", "이름")}
                {head("size", "크기")}
                {head("modified", "수정한 날짜")}
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => {
                const path = join(spot.path, e.name);
                const on = selected.has(e.name);
                return (
                  <tr
                    key={e.name}
                    aria-selected={on}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      if (!hasMouse.matches) return;
                      if (!on) select(e.name, plain);
                      setMenu({ at: anchorAt(ev.clientX, ev.clientY), names: on ? chosen.map((c) => c.name) : [e.name] });
                    }}
                    {...holding(e.name)}
                    {...(e.dir && dropTarget({ ...spot, path }, actions.drop, () => go(path)))}
                  >
                    <td className="name">
                      <a
                        href={e.dir ? hashOf({ ...spot, path }) : urlOf(e)}
                        title={hasMouse.matches ? e.name : undefined}
                        draggable={hasMouse.matches}
                        onDragStart={(ev) => drag(e, ev)}
                        onClick={(ev) => {
                          ev.preventDefault();
                          if (press.current.held) {
                            press.current.held = false;
                            return;
                          }
                          // detail is 0 when Enter was pressed.
                          if (hasMouse.matches && ev.detail > 0) select(e.name, ev);
                          else if (!hasMouse.matches && selected.size > 0) toggle(e.name);
                          else if (!hasMouse.matches && !e.dir) setMenu({ at: anchorOf(ev.currentTarget), names: [e.name] });
                          else open(e);
                        }}
                        onDoubleClick={() => hasMouse.matches && open(e)}
                      >
                        <Icon name={e.dir ? "folder" : kindOf(e.name)} className={e.dir ? "folder" : kindOf(e.name)} />
                        <span>{e.name}</span>
                        <i className="tick" aria-hidden>{on && <Icon name="check" />}</i>
                      </a>
                    </td>
                    <td className="size">{e.dir ? "" : size(e.size)}</td>
                    <td className="modified">{dateTime(e.modified)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {chosen.length > 0 && (
        <div className="float selection" role="toolbar" aria-label="선택한 파일">
          <button className="only" aria-label="선택 해제" onClick={clear}><Icon name="close" /></button>
          <span className="count">{chosen.length.toLocaleString("ko")}개 선택{bytes > 0 && <small> · {size(bytes)}</small>}</span>
          {usual.map((c) => (
            <button key={c.label} onClick={c.run} title={c.label}>
              <Icon name={c.icon} />
              <span>{c.icon === "open" ? "열기" : c.label}</span>
            </button>
          ))}
          <button
            className="only"
            aria-label="더 보기"
            aria-haspopup="menu"
            onClick={(e) => setMenu({ at: anchorOf(e.currentTarget), names: chosen.map((c) => c.name), more: true })}
          >
            <Icon name="more" />
          </button>
        </div>
      )}
      {menu && (
        <Menu
          label="파일 메뉴"
          title={menu.names.length === 1 ? menu.names[0] : `${menu.names.length.toLocaleString("ko")}개`}
          anchor={menu.at}
          items={choicesFor(menu.names).filter((c) => !menu.more || !usual.some((u) => u.label === c.label))}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
});

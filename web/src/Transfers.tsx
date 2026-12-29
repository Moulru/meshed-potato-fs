import { useEffect, useRef, useState } from "react";
import { removeJob, retryJob } from "./api";
import { bridge, downloads } from "./bridge";
import type { Device } from "./devices";
import { duration, size } from "./format";
import { Icon, Tape, type IconName } from "./icons";
import { anchorOf, Layer, type Anchor } from "./Layer";
import { removeUpload, retryUpload, useUploads } from "./uploads";

const reasons: Record<string, string> = {
  changed: "복사하는 동안 원본이 바뀌었어요.",
  missing: "원본을 찾을 수 없어요.",
  exists: "같은 이름이 이미 있어요.",
  full: "저장 공간이 부족해요.",
  "in-use": "다른 프로그램이 파일을 쓰고 있어요.",
  denied: "읽거나 쓸 권한이 없는 파일이 있어요.",
};

type State = "running" | "waiting" | "done" | "failed";
type Row = {
  icon: IconName;
  name: string;
  what: string;
  where: string;
  state: State;
  waitsFor?: string;
  error?: string;
  bytes: number;
  total: number;
  retry?: () => void;
  show?: () => void;
  remove: () => void;
};

const title = (name: string, count: number) => (count > 1 ? `${name} 외 ${count - 1}개` : name);
const percent = (bytes: number, total: number) => (total > 0 ? Math.min(100, Math.floor((bytes / total) * 100)) : 0);
const isActive = (r: Row) => r.state === "running" || r.state === "waiting";

// Transfers shows what is on its way, on every computer that is on. It is one
// small button until it is opened, and gone when there is nothing.
export function Transfers({ devices }: { devices: Device[] }) {
  const uploads = useUploads();
  const saved = downloads.use();
  const [open, setOpen] = useState<Anchor | null>(null);
  const nameOf = (url: string) => devices.find((d) => d.url === url)?.name ?? new URL(url).hostname.split(".")[0];
  const rows: [string, Row][] = [
    ...saved.map((d): [string, Row] => [
      `download ${d.id}`,
      {
        ...d,
        icon: "download",
        what: "다운로드",
        where: "이 PC의 다운로드 폴더",
        error: "내려받지 못했어요. 다시 시도해 보세요.",
        show: () => bridge?.showDownload(d.id),
        remove: () => bridge?.cancelDownload(d.id),
      },
    ]),
    ...uploads.map((u): [string, Row] => [
      `upload ${u.id}`,
      {
        ...u,
        icon: "upload",
        name: title(u.name, u.count),
        what: "올리기",
        where: `이 기기 → ${nameOf(u.url)}`,
        waitsFor: nameOf(u.url),
        retry: () => retryUpload(u.id),
        remove: () => removeUpload(u.id),
      },
    ]),
    ...devices.filter((d) => d.status === "on").flatMap((d) =>
      d.jobs.map((j): [string, Row] => {
        const from = j.from ? nameOf(j.from) : d.name;
        return [
          d.url + j.id,
          {
            ...j,
            icon: j.move ? "cut" : "copy",
            name: title(j.name, j.count),
            what: j.move ? "이동" : "복사",
            where: j.from ? `${from} → ${d.name}` : d.name,
            waitsFor: from,
            error: j.error && reasons[j.error] + (j.failed > 1 ? ` 못 옮긴 파일 ${j.failed.toLocaleString("ko")}개.` : ""),
            retry: () => void retryJob(d.url, j.id).catch(() => {}),
            remove: () => void removeJob(d.url, j.id).catch(() => {}),
          },
        ];
      }),
    ),
  ];
  // The next transfer starts as the small button again.
  const none = rows.length === 0;
  useEffect(() => { if (none) setOpen(null); }, [none]);
  if (none) return null;
  rows.sort(([, a], [, b]) => Number(isActive(b)) - Number(isActive(a)));

  const all = rows.map(([, r]) => r);
  const active = all.filter(isActive);
  const failed = all.filter((r) => r.state === "failed").length;
  const done = percent(active.reduce((n, r) => n + r.bytes, 0), active.reduce((n, r) => n + r.total, 0));
  const waiting = active.length > 0 && active.every((r) => r.state === "waiting");
  const verb = active.every((r) => r.what === active[0].what) ? { 다운로드: "받는 중", 올리기: "올리는 중", 복사: "복사 중", 이동: "이동 중" }[active[0]?.what] : "전송 중";

  return (
    <div className="float transfers">
      <button aria-haspopup="dialog" onClick={(e) => setOpen(anchorOf(e.currentTarget.parentElement!))}>
        <Tape turning={active.length > 0 && !waiting} />
        {waiting ? "연결 기다리는 중" : active.length > 0 ? <>{verb} <b>{done}%</b></> : failed > 0 ? <span className="bad">{failed}개 실패</span> : "완료"}
      </button>
      {open && (
        <Layer label="전송" className="sheet" anchor={open} onClose={() => setOpen(null)}>
          <h2>전송</h2>
          <ul className="scroll">{rows.map(([key, row]) => <Transfer key={key} {...row} />)}</ul>
        </Layer>
      )}
    </div>
  );
}

function Transfer({ icon, name, what, where, state, waitsFor, error, bytes, total, retry, show, remove }: Row) {
  const speed = useSpeed(bytes, state === "running");
  const active = state === "running" || state === "waiting";
  const text =
    state === "done" ? `${what} 완료`
    : state === "failed" ? error
    : state === "waiting" ? `${waitsFor}에 다시 연결되면 이어서 해요`
    : [`${size(bytes)} / ${size(total)}`, speed > 0 && `${size(speed)}/s`, speed > 0 && `${duration((total - bytes) / speed)} 남음`]
        .filter(Boolean).join(" · ");
  return (
    <li className={state}>
      <Icon name={state === "done" ? "check" : icon} />
      <div className="what">
        <strong title={name}>{name}</strong>
        <span>{where}</span>
      </div>
      {active && <b>{percent(bytes, total)}%</b>}
      {active && <progress value={bytes} max={total || 1} aria-label={`${name} ${what}`} />}
      <p>{text}</p>
      <div className="choices">
        {state === "failed" && retry && <button className="quiet" onClick={retry}>다시 시도</button>}
        {state === "done" && show && <button className="quiet" onClick={show}>폴더 열기</button>}
        <button className="quiet" onClick={remove}>{active ? "취소" : "닫기"}</button>
      </div>
    </li>
  );
}

// useSpeed returns bytes per second over the last few seconds.
function useSpeed(bytes: number, running: boolean): number {
  const seen = useRef<[time: number, bytes: number][]>([]);
  if (!running) {
    seen.current = [];
    return 0;
  }
  const now = performance.now();
  const list = seen.current;
  if (list.at(-1)?.[1] !== bytes) list.push([now, bytes]);
  while (list.length > 2 && now - list[0][0] > 5_000) list.shift();
  const [time, from] = list[0];
  return now - time > 900 ? Math.max(0, ((bytes - from) / (now - time)) * 1000) : 0;
}

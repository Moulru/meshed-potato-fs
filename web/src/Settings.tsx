import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { startAddress } from "./api";
import { look, picture, removePicture, setPicture } from "./background";
import { bridge } from "./bridge";
import type { Device, SharedAddress } from "./devices";
import { Icon } from "./icons";
import { hasMouse } from "./input";
import { Layer } from "./Layer";
import { showHidden } from "./store";
import { toast } from "./Toast";

type Known = { devices: Device[]; address: SharedAddress | null; state: "loading" | "ready" | "lost"; owner: string };

export function Settings({ onClose, ...known }: Known & { onClose: () => void }) {
  const [tab, setTab] = useState<"general" | "background">("general");
  return (
    <Layer label="설정" className="settings" onClose={onClose}>
      <header>
        <h2>설정</h2>
        <button className="only" aria-label="닫기" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "general"} onClick={() => setTab("general")}>
          <Icon name={bridge ? "computer" : "settings"} />{bridge ? "이 PC" : "일반"}
        </button>
        <button role="tab" aria-selected={tab === "background"} onClick={() => setTab("background")}><Icon name="image" />배경</button>
      </div>
      <div className="scroll" role="tabpanel">{tab === "general" ? <General {...known} /> : <Background />}</div>
    </Layer>
  );
}

// One address for all computers, for phones and other browsers.
function Everywhere({ address }: { address: SharedAddress }) {
  const { state, url, link, problem } = address;
  const text =
    state === "on" ? url.replace("https://", "")
    : state === "asking" ? "Tailscale에서 승인하면 끝나요. 새 기기 이름은 files예요."
    : state === "starting" ? "준비하는 중…"
    : problem === "other-account" ? "다른 Tailscale 계정으로 승인했어요. 이 PC와 같은 계정으로 다시 해 주세요."
    : problem ? "만들지 못했어요. 잠시 후 다시 시도하세요."
    : "어느 PC가 켜져 있어도 같은 주소로 열어요.";
  const copy = () => navigator.clipboard.writeText(url).then(() => toast("주소를 복사했어요"), () => toast("주소를 복사하지 못했어요", true));
  const start = () => startAddress(address.from).catch(() => toast("PC와 연결이 끊겼어요. 잠시 후 다시 시도하세요.", true));
  return (
    <div className="set" aria-live="polite">
      <div>웹주소<p className="address">{text}</p></div>
      {state === "on" && <button className="quiet" onClick={copy}>복사</button>}
      {state === "asking" && <a className="button primary" href={link} target="_blank" rel="noreferrer">승인하기</a>}
      {state === "off" && <button className="quiet" onClick={start}>{problem ? "다시 하기" : "만들기"}</button>}
    </div>
  );
}

function General({ devices, address, state, owner }: Known) {
  const hidden = showHidden.use();
  const here = bridge && devices.find((d) => d.url === location.origin);
  return (
    <>
      {bridge && (
        <div className="set">
          <div>{here?.name ?? "이 PC"}<p>이름, 공유 폴더 {here ? `${here.folders.length}개, ` : ""}자동 실행</p></div>
          <button className="quiet" onClick={bridge.openSetup}>관리</button>
        </div>
      )}
      <div className="set">
        <div>
          Tailscale
          <p className="address">
            {state === "ready" ? (owner ? `${owner} 계정으로 연결됨` : "연결됨")
              : state === "loading" ? "확인하는 중…"
              : "연결을 확인하지 못했어요. 이 기기의 Tailscale이 켜져 있는지 확인하세요."}
          </p>
        </div>
        {bridge && state === "lost" && <button className="quiet" onClick={bridge.openSetup}>연결하기</button>}
      </div>
      {address && <Everywhere address={address} />}
      <label className="set">
        <span>숨김 파일 표시</span>
        <input type="checkbox" role="switch" checked={hidden} onChange={(e) => showHidden.set(e.target.checked)} />
      </label>
    </>
  );
}

// The picture fills the window in its own proportions, so one side is cut off.
function Background() {
  const pic = picture.use();
  const { x, y, dim } = look.use();
  const [problem, setProblem] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const recommended = hasMouse.matches ? "2560 × 1440" : "1440 × 3200";
  const blurry = pic && Math.min(pic.width / innerWidth, pic.height / innerHeight) < 0.8;

  // The cut-off part follows the pointer one to one.
  function shift(dx: number, dy: number) {
    if (!pic) return;
    const box = preview.current!.getBoundingClientRect();
    const scale = Math.max(box.width / pic.width, box.height / pic.height);
    const part = (at: number, by: number, over: number) => (over > 1 ? Math.min(100, Math.max(0, at - (by / over) * 100)) : 50);
    const now = look.get();
    look.set({ ...now, x: part(now.x, dx, pic.width * scale - box.width), y: part(now.y, dy, pic.height * scale - box.height) });
  }
  const move = {
    tabIndex: 0,
    onPointerDown: (e: PointerEvent) => {
      preview.current!.setPointerCapture(e.pointerId);
      last.current = { x: e.clientX, y: e.clientY };
    },
    onPointerMove: (e: PointerEvent) => {
      if (!last.current) return;
      shift(e.clientX - last.current.x, e.clientY - last.current.y);
      last.current = { x: e.clientX, y: e.clientY };
    },
    onPointerUp: () => { last.current = null; },
    onPointerCancel: () => { last.current = null; },
    onKeyDown: (e: KeyboardEvent) => {
      const by = ({ ArrowLeft: [8, 0], ArrowRight: [-8, 0], ArrowUp: [0, 8], ArrowDown: [0, -8] } as Record<string, [number, number]>)[e.key];
      if (!by) return;
      e.preventDefault();
      shift(...by);
    },
  };

  return (
    <>
      <div
        ref={preview}
        className={pic ? "preview movable" : "preview"}
        style={{ aspectRatio: `${innerWidth} / ${innerHeight}` }}
        role="img"
        aria-label={pic ? "배경 미리보기. 방향키로 위치를 옮길 수 있어요." : "기본 배경"}
        {...(pic && move)}
      >
        <Backdrop />
      </div>
      <div className="set">
        <div>
          이미지
          <p>{!pic ? `권장 크기 ${recommended}` : blurry ? `작은 이미지라 흐릴 수 있어요. 권장 ${recommended}` : "미리보기를 끌어 위치를 옮기세요."}</p>
        </div>
        <div className="choices">
          {pic && <button className="quiet" onClick={() => { setProblem(""); void removePicture(); }}>기본으로</button>}
          <button className="primary" onClick={() => input.current!.click()}>이미지 선택</button>
        </div>
      </div>
      {problem && <p className="problem" role="alert">{problem}</p>}
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        aria-label="배경 이미지"
        onChange={(e) => {
          const file = e.target.files![0];
          e.target.value = "";
          setProblem("");
          if (file) setPicture(file).catch((err: Error) => setProblem(err.message));
        }}
      />
      {pic && (
        <label className="set">
          <span>어둡게</span>
          <input type="range" min={0} max={80} value={dim} onChange={(e) => look.set({ ...look.get(), dim: Number(e.target.value) })} style={{ "--at": `${dim / 0.8}%` } as React.CSSProperties} />
        </label>
      )}
      <span className="visually-hidden" aria-live="polite">{pic ? `가로 ${Math.round(x)}%, 세로 ${Math.round(y)}%` : ""}</span>
    </>
  );
}

// Backdrop is the picture itself, behind the page and in its preview.
export function Backdrop() {
  const pic = picture.use();
  const { x, y, dim } = look.use();
  return (
    <div className="backdrop" aria-hidden>
      {pic && <img src={pic.url} alt="" draggable={false} style={{ objectPosition: `${x}% ${y}%` }} />}
      {pic && <div style={{ background: `rgb(0 0 0 / ${dim}%)` }} />}
    </div>
  );
}

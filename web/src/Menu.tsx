import { Fragment, type KeyboardEvent } from "react";
import { Icon, type IconName } from "./icons";
import { Layer, type Anchor } from "./Layer";

export type Item = { label: string; icon: IconName; danger?: boolean; group?: number; run: () => void };

// Menu shows what can be done. Groups are set apart by a line.
export function Menu({ label, title, anchor, items, onClose }: { label: string; title?: string; anchor: Anchor; items: Item[]; onClose: () => void }) {
  function keys(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...e.currentTarget.querySelectorAll("button")];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[e.key === "ArrowDown" ? (i + 1) % all.length : (i <= 0 ? all.length : i) - 1].focus();
  }
  return (
    <Layer label={label} className="menu" anchor={anchor} onClose={onClose}>
      {title && <p className="menu-title">{title}</p>}
      <div role="menu" aria-label={label} onKeyDown={keys}>
        {items.map((it, i) => (
          <Fragment key={it.label}>
            {i > 0 && it.group !== items[i - 1].group && <hr />}
            <button role="menuitem" className={it.danger ? "danger" : ""} onClick={() => { onClose(); it.run(); }}>
              <Icon name={it.icon} />
              {it.label}
            </button>
          </Fragment>
        ))}
      </div>
    </Layer>
  );
}

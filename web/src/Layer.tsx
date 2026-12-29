import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject, type TouchEvent } from "react";
import { enterLayer, hasMouse, wasTyping } from "./input";

// Where a menu opens: beside a button, or at the mouse.
export type Anchor = { left: number; right: number; top: number; bottom: number };
export const anchorOf = (e: Element): Anchor => e.getBoundingClientRect();
export const anchorAt = (x: number, y: number): Anchor => ({ left: x, right: x, top: y, bottom: y });

type Props = {
  label: string;
  className: string;
  anchor?: Anchor;
  field?: RefObject<HTMLInputElement | null>;
  // keep refuses a touch outside, because something typed would be lost.
  keep?: () => boolean;
  onClose: () => void;
  children: ReactNode;
};

const edge = 8;

// Layer is everything that opens above the page: menus, questions and settings.
// Escape, going back and a click outside close it, and that click does nothing else.
export function Layer({ label, className, anchor, field, keep, onClose, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const latest = useRef({ onClose, keep });
  useEffect(() => { latest.current = { onClose, keep }; });
  const pressedOutside = useRef(false);
  const pull = useRef<number | null>(null);
  const gone = useRef(false);
  const close = () => { if (!gone.current) latest.current.onClose(); };

  function dismiss() {
    const d = ref.current;
    if (!d || d.dataset.closing) return;
    d.dataset.closing = "true";
    setTimeout(close, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 120);
  }

  useLayoutEffect(() => {
    const d = ref.current!;
    // The layer takes the focus itself. A text field would bring up the keyboard of a phone.
    gone.current = false;
    d.setAttribute("autofocus", "");
    d.showModal();
    if (hasMouse.matches && field?.current) field.current.focus();
    else d.focus();
    if (anchor && !matchMedia("(max-width: 700px)").matches) {
      const { offsetWidth: w, offsetHeight: h } = d;
      const left = anchor.left + w + edge <= innerWidth ? anchor.left : anchor.right - w;
      const below = anchor.bottom + edge + h + edge <= innerHeight;
      const top = below ? anchor.bottom + (anchor.top === anchor.bottom ? 0 : edge) : anchor.top - h - (anchor.top === anchor.bottom ? 0 : edge);
      d.style.left = `${Math.max(edge, Math.min(left, innerWidth - w - edge))}px`;
      d.style.top = `${Math.max(edge, Math.min(top, innerHeight - h - edge))}px`;
    }
    const leave = enterLayer(() => latest.current.onClose());
    // The page moves away under a menu.
    const moved = () => anchor && hasMouse.matches && latest.current.onClose();
    addEventListener("resize", moved);
    return () => {
      gone.current = true;
      removeEventListener("resize", moved);
      leave();
      d.close();
    };
  }, []);

  const outside = (e: { target: EventTarget; clientX: number; clientY: number }) => {
    if (e.target !== ref.current) return false;
    const r = ref.current.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  // On a phone, menus come from the bottom and can be pulled down.
  const pulled = (e: TouchEvent) => (pull.current === null ? 0 : Math.max(0, e.changedTouches[0].clientY - pull.current));
  const sheet = {
    onTouchStart: (e: TouchEvent) => {
      const start = e.target as Element;
      const scrolled = start.closest(".scroll")?.scrollTop || ref.current!.scrollTop;
      pull.current = scrolled || start.closest("input, .preview") || !matchMedia("(max-width: 700px)").matches ? null : e.touches[0].clientY;
    },
    onTouchMove: (e: TouchEvent) => { if (pull.current !== null) ref.current!.style.translate = `0 ${pulled(e)}px`; },
    onTouchEnd: (e: TouchEvent) => {
      const far = pulled(e) > 80;
      pull.current = null;
      if (far && !latest.current.keep?.()) latest.current.onClose();
      else ref.current?.style.removeProperty("translate");
    },
    onTouchCancel: () => {
      pull.current = null;
      ref.current?.style.removeProperty("translate");
    },
  };

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={className}
      aria-label={label}
      onCancel={(e) => { if (e.target === ref.current) { e.preventDefault(); dismiss(); } }}
      onClose={(e) => { if (e.target === ref.current) close(); }}
      onPointerDown={(e) => { pressedOutside.current = outside(e); }}
      onMouseDown={(e) => { if (hasMouse.matches && outside(e)) e.preventDefault(); /* typing goes on */ }}
      onClick={(e) => { if (pressedOutside.current && outside(e) && !wasTyping() && !keep?.()) dismiss(); }}
      onContextMenu={(e) => { if (outside(e)) { e.preventDefault(); if (!keep?.()) dismiss(); } }}
      {...sheet}
    >
      <div className="grip" aria-hidden />
      {children}
    </dialog>
  );
}

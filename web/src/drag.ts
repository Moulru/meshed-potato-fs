import type { DragEvent } from "react";
import type { Picked, Spot } from "./place";
import { readDrop, type Local } from "./uploads";

const type = "application/x-files-manager";
const isMac = navigator.platform.startsWith("Mac");
const openAfter = 800;
let dragged: Picked | null = null;
let timer = 0;

export type Drop = {
  transfer: (from: Picked, to: Spot, move: boolean) => void;
  upload: (files: Promise<Local[]>, to: Spot) => void;
};

export function startDrag(e: DragEvent, picked: Picked) {
  dragged = picked;
  e.dataTransfer.clearData(); // a link would drag its address
  e.dataTransfer.setData(type, "");
  e.dataTransfer.effectAllowed = "copyMove";
}

const ours = (e: DragEvent) => dragged !== null && e.dataTransfer.types.includes(type);

// Like in a file window: moves within a computer, copies to another one.
// Ctrl (Option on a Mac) copies, and Shift moves.
function moves(e: DragEvent, to: Spot): boolean {
  if (isMac ? e.altKey : e.ctrlKey) return false;
  return e.shiftKey || dragged!.spot.url === to.url;
}

// dropTarget makes an element take files for a place. Holding them over it for a moment opens it.
export function dropTarget(to: Spot, drop: Drop, open?: () => void) {
  const leave = (e: DragEvent) => {
    e.currentTarget.removeAttribute("data-over");
    if (open) clearTimeout(timer);
  };
  return {
    onDragEnter(e: DragEvent) {
      if (!open || e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      clearTimeout(timer);
      timer = window.setTimeout(open, openAfter);
    },
    onDragOver(e: DragEvent) {
      const mine = ours(e);
      if (!mine && !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = mine && moves(e, to) ? "move" : "copy";
      e.currentTarget.setAttribute("data-over", "");
    },
    onDragLeave(e: DragEvent) {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) leave(e);
    },
    onDrop(e: DragEvent) {
      e.preventDefault();
      e.stopPropagation();
      leave(e);
      if (ours(e)) drop.transfer(dragged!, to, moves(e, to));
      else if (e.dataTransfer.types.includes("Files")) drop.upload(readDrop(e.dataTransfer), to);
    },
  };
}

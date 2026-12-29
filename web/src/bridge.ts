import { createStore } from "./store";

// A file that the app saves on this computer.
export type Download = { id: number; name: string; state: "running" | "done" | "failed"; bytes: number; total: number };

// All that the desktop app lets its page do. Browsers don't have it. What this
// computer shares is only changed in a window of the app itself.
type Bridge = {
  onDownloads: (f: (d: Download[]) => void) => void;
  cancelDownload: (id: number) => void; // or clears a finished one
  showDownload: (id: number) => void;
  openSetup: () => void;
};
declare global {
  interface Window { filesManager?: Bridge }
}
export const bridge = window.filesManager;

export const downloads = createStore<Download[]>([]);
bridge?.onDownloads(downloads.set);
